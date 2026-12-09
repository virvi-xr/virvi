'use client'
import { useSearchParams } from 'next/navigation'
import { safeNextPath } from '@/lib/next-path'
import { API_URL } from '@/lib/config'
import { noteMovedHeadsets, takeTrialHandover } from '@/lib/trial'
import { tokenUserId } from '@/lib/session'
import { adoptDraft } from '@/lib/wizard/draft'
import { callbackBackToLogin, callbackErrorMessage, takeOAuthState } from '@/lib/auth-callback'
import { useI18n } from '@/lib/i18n/context'
import { useEffect, useState, Suspense } from 'react'

function CallbackHandler() {
  const { t } = useI18n()
  const searchParams = useSearchParams()
  const [error, setError] = useState<string | null>(null)
  const [backHref, setBackHref] = useState('/signin/')

  useEffect(() => {
    const code = searchParams.get('code')
    const state = searchParams.get('state')

    // Whatever happens, a trial hand-over and the sign-in's state waiting in this tab are only for this callback
    let handover: ReturnType<typeof takeTrialHandover> = null
    try { handover = takeTrialHandover(sessionStorage, state, Date.now()) } catch {}
    let ours = false
    try { ours = takeOAuthState(sessionStorage, state) } catch {}

    const fail = (message: string) => {
      // Back to login keeps where the person was going (the sign-in page stored it before leaving)
      try { setBackHref(callbackBackToLogin(sessionStorage.getItem('vlm_next'))) } catch {}
      setError(message)
    }
    if (!code) return fail(callbackErrorMessage(searchParams.get('error')))
    // A sign-in this tab didn't start (a link someone sent, or a stale tab) never signs anyone in
    if (!ours) return fail(callbackErrorMessage('state_mismatch'))

    // The server sent a single-use code, never the session: trade it for the session here
    fetch(`${API_URL}/api/auth/handoff/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    })
      .then(async (res) => {
        if (!res.ok) return fail(callbackErrorMessage('oauth_failed'))
        const session = await res.json() as { accessToken?: string; refreshToken?: string; user?: { id: string; displayName?: string; email?: string | null; role?: string } }
        const token = session.accessToken
        const refresh = session.refreshToken
        if (!token || !refresh || !session.user?.id) return fail(callbackErrorMessage('oauth_failed'))
        // Never `trial`: a session saved here is an account, so it is never handed over as a trial
        const user = {
          id: session.user.id,
          displayName: session.user.displayName ?? '',
          email: session.user.email ?? null,
          role: session.user.role ?? 'user',
        }
        localStorage.setItem('virvi_auth', JSON.stringify({ token, refresh, user }))

        let dest = '/scenes'
        try {
          dest = safeNextPath(sessionStorage.getItem('vlm_next')) ?? '/scenes'
          sessionStorage.removeItem('vlm_next')
        } catch {}
        // Started from a trial in this tab: move the trial's designs into the account before going on
        const moved = handover
          ? fetch(`${API_URL}/api/auth/trial/adopt`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify(handover),
            })
              .then((res) => {
                // The trial moved in: its wizard draft goes with it
                const trialId = tokenUserId(handover.trialToken)
                if (res.ok && trialId && user.id) adoptDraft(trialId, user.id)
                // A paired headset moved too: the dashboard says so once
                return res.ok ? res.json().then((body) => noteMovedHeadsets(localStorage, body)).catch(() => {}).then(() => res) : res
              })
              .catch(() => null)
          : Promise.resolve(null)
        return moved.finally(() => { window.location.href = dest })
      })
      .catch(() => fail(callbackErrorMessage('oauth_failed')))
  }, [searchParams])

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="w-full max-w-md rounded-xl bg-gray-900 p-8 text-center">
          <p className="mb-4 text-red-400">{error}</p>
          <a href={backHref} className="text-blue-400 underline underline-offset-2 hover:text-blue-300">
            {t('auth.backToLogin')}
          </a>
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-h-screen items-center justify-center">
      <p className="text-gray-400">{t('auth.signingIn')}</p>
    </div>
  )
}

function CallbackFallback() {
  const { t } = useI18n()
  return (
    <div className="flex min-h-screen items-center justify-center">
      <p className="text-gray-400">{t('auth.signingIn')}</p>
    </div>
  )
}

export default function AuthCallbackPage() {
  return (
    <Suspense fallback={<CallbackFallback />}>
      <CallbackHandler />
    </Suspense>
  )
}
