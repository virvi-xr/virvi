'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useAuth } from '@/lib/auth'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { PrimaryButton } from '@/components/ui'

type SlPairingInfo = Awaited<ReturnType<ReturnType<typeof useApi>['getSlPairingForCode']>>['pairing']

function readCodeFromPath(): string {
  if (typeof window === 'undefined') return ''
  const parts = window.location.pathname.split('/').filter(Boolean)
  const raw = parts[parts.length - 1] ?? ''
  return raw === '_' ? '' : decodeURIComponent(raw)
}

/** Approval page for pairing a Second Life in-world Virvi HUD to a Virvi scene (LIV-199). */
export default function SlPairClient() {
  const { t } = useI18n()
  const { user, loading: authLoading } = useAuth()
  const api = useApi()
  const [code, setCode] = useState('')
  const [info, setInfo] = useState<SlPairingInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [approved, setApproved] = useState(false)

  useEffect(() => {
    setCode(readCodeFromPath())
  }, [])

  useEffect(() => {
    if (!code || authLoading || !user || user.trial) return
    let live = true
    setError(null)
    api.getSlPairingForCode(code)
      .then((res) => {
        if (!live) return
        setInfo(res.pairing)
        if (res.pairing.approved) setApproved(true)
      })
      .catch((err: any) => {
        if (live) setError(err?.message ?? t('pair.sl.invalidCode'))
      })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, authLoading, user?.id])

  const approve = async () => {
    if (!code) return
    setBusy(true)
    setError(null)
    try {
      await api.approveSlPairing(code)
      setApproved(true)
    } catch (err: any) {
      setError(err?.message ?? t('pair.sl.approveFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-950 px-4 py-12">
      <div className="w-full max-w-md rounded-xl border border-gray-800 bg-gray-900 p-6 shadow-xl">
        <p className="text-xs font-semibold uppercase tracking-wider text-blue-400">{t('pair.sl.eyebrow')}</p>
        <h1 className="mt-1 text-xl font-semibold text-white">{t('pair.sl.title')}</h1>

        {authLoading ? (
          <p className="mt-4 text-sm text-gray-400">{t('pair.sl.checkingSession')}</p>
        ) : !user || user.trial ? (
          <div className="mt-4 space-y-3 text-sm text-gray-300">
            <p>{t('pair.sl.signInPrompt')} <strong className="text-white">{code || '—'}</strong>.</p>
            <Link
              href={`/signin?next=${encodeURIComponent(`/pair/sl/${code}`)}`}
              className="inline-block rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
            >
              {t('pair.sl.signInCta')}
            </Link>
          </div>
        ) : error ? (
          <div role="alert" className="mt-4 rounded-lg border border-red-800 bg-red-950/40 p-3 text-sm text-red-200">
            {error}
          </div>
        ) : !info ? (
          <p className="mt-4 text-sm text-gray-400">{t('pair.sl.loadingDetails')}</p>
        ) : approved ? (
          <div role="status" className="mt-4 space-y-3 rounded-lg border border-emerald-700/60 bg-emerald-950/30 p-4 text-sm text-emerald-200">
            <p className="font-medium text-white">{t('pair.sl.doneTitle')}</p>
            <p>{t('pair.sl.doneBody', { avatar: info.avatarName, scene: info.sceneName, role: info.role ?? 'editor' })}</p>
          </div>
        ) : (
          <div className="mt-4 space-y-4 text-sm text-gray-300">
            <div className="rounded-lg border border-gray-800 bg-gray-950 p-3 space-y-1">
              <p><span className="text-gray-500">{t('pair.sl.sceneLabel')}</span> <strong className="text-white">{info.sceneName}</strong></p>
              <p><span className="text-gray-500">{t('pair.sl.residentLabel')}</span> <strong className="text-white">{info.avatarName}</strong></p>
              <p className="font-mono text-xs text-gray-500">{info.avatarKey}</p>
              <p><span className="text-gray-500">{t('pair.sl.accessLabel')}</span> <strong className="text-white">{info.role ?? t('pair.sl.noAccess')}</strong></p>
            </div>
            {!info.canApprove ? (
              <p role="alert" className="text-xs text-amber-300">
                {t('pair.sl.cannotApprove')}
              </p>
            ) : (
              <PrimaryButton type="button" disabled={busy} onClick={approve} className="w-full justify-center">
                {busy ? t('pair.approving') : t('pair.sl.approveCta')}
              </PrimaryButton>
            )}
          </div>
        )}
      </div>
    </main>
  )
}
