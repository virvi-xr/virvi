'use client'
import { useEffect, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import Link from 'next/link'
import { formatPairingCode, type ArDeviceKind } from '@virvixr/shared'
import { useAuth } from '@/lib/auth'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { signinPath } from '@/lib/landing-route'
import { headsetErrorMessage, headsetPairingCodeFromPath, headsetPairView, headsetSignInPrompt, pairPageHref } from '@/lib/pairing'
import { pairChoices } from '@/lib/trial-scene'

type Phase = 'loading' | 'ready' | 'approving' | 'done' | 'error'

const CHOICES: { kind: ArDeviceKind; titleKey: MessageKey; detailKey: MessageKey }[] = [
  { kind: 'personal', titleKey: 'pair.builder.personalTitle', detailKey: 'pair.builder.personalDetail' },
  { kind: 'shared', titleKey: 'pair.builder.sharedTitle', detailKey: 'pair.builder.sharedDetail' },
]

/** Opened from the link or QR a headset shows: a signed-in user approves it as personal or shared; a trial (LIV-91),
 *  whose session counts as signed in here, as personal only. */
export default function HeadsetPairClient() {
  const { t } = useI18n()
  const { user, loading: authLoading, scenePass, token } = useAuth()
  const api = useApi()
  const router = useRouter()
  const params = useParams()
  const [code, setCode] = useState<string | null | undefined>(undefined)
  const [deviceName, setDeviceName] = useState<string | null>(null)
  const [phase, setPhase] = useState<Phase>('loading')
  const [error, setError] = useState('')
  const trial = !!user?.trial
  const choices = CHOICES.filter(c => pairChoices(trial).includes(c.kind))

  useEffect(() => {
    setCode(headsetPairingCodeFromPath(window.location.pathname, params.code as string | undefined))
  }, [params.code])

  // Signed-in accounts and trials only: others go to sign-in and come back here.
  useEffect(() => {
    if (!authLoading && (!user || scenePass)) router.push(signinPath(window.location.pathname + window.location.search))
  }, [authLoading, user, scenePass, router])

  useEffect(() => {
    if (code === undefined || authLoading || !user || scenePass) return
    if (code === null) {
      setError(t('pair.codeNotFound'))
      setPhase('error')
      return
    }
    let cancelled = false
    api.getHeadsetPairingInfo(code)
      .then(i => {
        if (cancelled) return
        // A visitor headset signs in as the approver: it gets its own plain confirmation, never this personal/shared picker
        if (headsetPairView(i.purpose) === 'visitor') { router.replace(pairPageHref(code)); return }
        setDeviceName(i.deviceName)
        setPhase('ready')
      })
      .catch(err => { if (!cancelled) { setError(headsetErrorMessage(err)); setPhase('error') } })
    return () => { cancelled = true }
    // useApi() returns new functions every render; refetch only when the code or session changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, authLoading, user, scenePass, token])

  const approve = async (kind: ArDeviceKind) => {
    if (!code) return
    setPhase('approving')
    try {
      await api.approveHeadsetPairing(code, kind)
      setPhase('done')
    } catch (err) {
      setError(headsetErrorMessage(err))
      setPhase('error')
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md items-center px-4">
      <div className="w-full rounded-xl border border-gray-800 bg-gray-900 p-6">
        <h1 className="text-lg font-semibold text-gray-100 mb-1">{t('pair.builder.title')}</h1>
        {code && <p className="mb-4 font-mono text-sm text-gray-400">{formatPairingCode(code)}</p>}
        {phase === 'loading' && <p className="text-sm text-gray-500">{t('common.loading')}</p>}
        {phase === 'error' && (
          <div className="rounded-lg bg-red-900/50 border border-red-700 px-4 py-2 text-sm text-red-300">{error}</div>
        )}
        {(phase === 'ready' || phase === 'approving') && (
          <>
            <p className="mb-4 text-sm text-gray-200">
              {headsetSignInPrompt(deviceName, trial)} {t('pair.builder.whatKind')}
            </p>
            <div className="space-y-3">
              {choices.map(c => (
                <button
                  key={c.kind}
                  type="button"
                  onClick={() => approve(c.kind)}
                  disabled={phase === 'approving'}
                  className="block w-full rounded-lg border border-gray-700 bg-gray-800 px-4 py-4 text-left hover:border-orange-500 disabled:opacity-50 transition-colors"
                >
                  <span className="block text-base font-medium text-gray-100">{t(c.titleKey)}</span>
                  <span className="block text-sm text-gray-400">{t(c.detailKey)}</span>
                </button>
              ))}
            </div>
            {phase === 'approving' && <p className="mt-3 text-sm text-gray-500">{t('pair.approving')}</p>}
          </>
        )}
        {phase === 'done' && (
          <>
            <p className="mb-3 text-sm text-green-300">{t('pair.builder.done')}</p>
            {/* Settings is account-only: a trial's headset moves into the account it becomes */}
            {!trial && (
              <p className="text-xs text-gray-500">
                {t('pair.builder.manageBefore')} <Link className="underline" href="/settings/">{t('nav.settings')}</Link>.
              </p>
            )}
          </>
        )}
      </div>
    </main>
  )
}
