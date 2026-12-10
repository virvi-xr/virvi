'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { useAuth } from '@/lib/auth'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { signinPath } from '@/lib/landing-route'

type WorldInfo = {
  id: string
  name: string
  slug: string | null
  address: string | null
  sceneName: string
  authPolicy: 'open' | 'virvi_required'
}

type Params = {
  world: string
  redirectUri: string
  codeChallenge: string
  state: string
}

type Phase = 'loading' | 'ready' | 'authorizing' | 'redirecting' | 'error'

/**
 * Opened by a hosted Hyperfy world when a visitor clicks "Sign in with Virvi" (LIV-306).
 * Validates the target world and PKCE challenge, prompts sign-in if needed, and redirects
 * back to the world's `/virvi-auth/callback` with a short-lived single-use authorization code.
 */
export default function WorldLoginPage() {
  const { t } = useI18n()
  const { user, loading: authLoading, scenePass, token } = useAuth()
  const api = useApi()
  const router = useRouter()
  const [params, setParams] = useState<Params | null | undefined>(undefined)
  const [info, setInfo] = useState<WorldInfo | null>(null)
  const [phase, setPhase] = useState<Phase>('loading')
  const [error, setError] = useState('')

  useEffect(() => {
    const qs = new URLSearchParams(window.location.search)
    const world = qs.get('world')?.trim() ?? ''
    const redirectUri = qs.get('redirect_uri')?.trim() ?? ''
    const codeChallenge = qs.get('code_challenge')?.trim() ?? ''
    const state = qs.get('state')?.trim() ?? ''
    if (!world || !redirectUri || !codeChallenge) {
      setParams(null)
      setError(t('worldLogin.invalidRequest'))
      setPhase('error')
      return
    }
    setParams({ world, redirectUri, codeChallenge, state })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Require a full Virvi account session (passkey, wallet, or email); bounce back here after sign-in.
  useEffect(() => {
    if (!authLoading && (!user || scenePass)) {
      router.push(signinPath(window.location.pathname + window.location.search))
    }
  }, [authLoading, user, scenePass, router])

  useEffect(() => {
    if (!params || authLoading || !user || scenePass) return
    let cancelled = false
    api
      .getHyperfyWorldAuthInfo({
        world: params.world,
        redirectUri: params.redirectUri,
        codeChallenge: params.codeChallenge,
        state: params.state || undefined,
      })
      .then((res) => {
        if (!cancelled) {
          setInfo(res.world)
          setPhase('ready')
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError(t('worldLogin.invalidRequest'))
          setPhase('error')
        }
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, authLoading, user, scenePass, token])

  const approve = async () => {
    if (!params) return
    setPhase('authorizing')
    setError('')
    try {
      const res = await api.authorizeHyperfyWorldLogin({
        world: params.world,
        redirectUri: params.redirectUri,
        codeChallenge: params.codeChallenge,
        state: params.state || undefined,
      })
      setPhase('redirecting')
      window.location.assign(res.redirectUrl)
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('worldLogin.signInError'))
      setPhase('error')
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md items-center px-4">
      <div className="w-full rounded-xl border border-gray-800 bg-gray-900 p-6">
        <p className="mb-1 text-xs font-medium uppercase tracking-wider text-orange-400">
          {t('worldLogin.eyebrow')}
        </p>
        <h1 className="mb-2 text-lg font-semibold text-gray-100">
          {info ? t('worldLogin.title', { world: info.name }) : t('worldLogin.fallbackTitle')}
        </h1>

        {phase === 'loading' && <p className="text-sm text-gray-400">{t('common.loading')}</p>}

        {phase === 'error' && (
          <div role="alert" className="rounded-lg border border-red-700 bg-red-900/50 px-4 py-2 text-sm text-red-300">
            {error}
          </div>
        )}

        {(phase === 'ready' || phase === 'authorizing') && info && user && (
          <div className="space-y-4">
            <dl className="space-y-1 rounded-lg border border-gray-800 bg-gray-950/70 px-3 py-2.5 text-sm">
              <div className="flex justify-between gap-2">
                <dt className="text-gray-400">{t('worldLogin.worldLabel')}</dt>
                <dd className="truncate font-mono text-xs text-gray-200">{info.address ?? info.name}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-gray-400">{t('worldLogin.sceneLabel')}</dt>
                <dd className="truncate text-gray-200">{info.sceneName}</dd>
              </div>
            </dl>
            <p className="text-sm text-gray-300">{t('worldLogin.prompt')}</p>
            <button
              type="button"
              onClick={approve}
              disabled={phase === 'authorizing'}
              className="w-full rounded-lg bg-orange-700 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-orange-800 disabled:opacity-50"
            >
              {phase === 'authorizing'
                ? t('worldLogin.continuing')
                : t('worldLogin.continueAs', { name: user.displayName })}
            </button>
            <p className="text-center text-xs text-gray-400">
              <Link
                href={signinPath(typeof window !== 'undefined' ? window.location.pathname + window.location.search : '/auth/world-login')}
                className="underline hover:text-gray-200"
              >
                {t('worldLogin.switchAccount')}
              </Link>
            </p>
          </div>
        )}

        {phase === 'redirecting' && (
          <p role="status" className="text-sm text-green-300">
            {t('worldLogin.redirecting')}
          </p>
        )}
      </div>
    </main>
  )
}
