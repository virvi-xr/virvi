'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useAuth } from '@/lib/auth'
import { useApi, type PreviewRequestInfo } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { shortWallet } from '@/lib/preview-editing'
import { PrimaryButton } from '@/components/ui'

function readCodeFromPath(): string {
  if (typeof window === 'undefined') return ''
  const parts = window.location.pathname.split('/').filter(Boolean)
  const raw = parts[parts.length - 1] ?? ''
  return raw === '_' ? '' : decodeURIComponent(raw)
}

/** Approval page for letting a local Decentraland preview edit one scene for 24 hours. */
export default function PreviewPairClient() {
  const { t } = useI18n()
  const { user, loading: authLoading } = useAuth()
  const api = useApi()
  const [code, setCode] = useState('')
  const [info, setInfo] = useState<PreviewRequestInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [cancelled, setCancelled] = useState(false)
  const signedIn = !!user && !user.trial
  // useApi() returns new functions every render: the focus listener reads the latest one
  const apiRef = useRef(api)
  apiRef.current = api

  useEffect(() => {
    setCode(readCodeFromPath())
  }, [])

  const load = useCallback(async (): Promise<void> => {
    try {
      const res = await apiRef.current.preview.request(code)
      setInfo(res)
      setError(null)
    } catch (err: any) {
      setError(err?.status === 404 ? t('pair.preview.notFound') : t('pair.preview.failed'))
    }
  }, [code, t])

  useEffect(() => {
    if (!code || authLoading || !signedIn) return
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, authLoading, user?.id])

  // After linking a wallet in another tab, coming back here checks again
  const needsWallet = info?.reason === 'wallet_not_linked' && !done
  useEffect(() => {
    if (!needsWallet) return
    const onFocus = () => { void load() }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [needsWallet, load])

  const allow = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.preview.approve(code)
      setDone(true)
    } catch (err: any) {
      if (err?.message === 'no_access' || err?.message === 'wallet_not_linked') {
        // The situation changed since the page loaded: show the right explanation
        await load()
      } else {
        setError(err?.status === 404 ? t('pair.preview.notFound') : t('pair.preview.failed'))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-950 px-4 py-12">
      <div className="w-full max-w-md rounded-xl border border-gray-800 bg-gray-900 p-6 shadow-xl">
        <p className="text-xs font-semibold uppercase tracking-wider text-blue-400">{t('pair.preview.eyebrow')}</p>
        <h1 className="mt-1 text-xl font-semibold text-white">{t('pair.preview.title')}</h1>

        {authLoading ? (
          <p className="mt-4 text-sm text-gray-400">{t('pair.preview.checkingSession')}</p>
        ) : !signedIn ? (
          <div className="mt-4 space-y-3 text-sm text-gray-300">
            <p>{t('pair.preview.signInPrompt')}</p>
            <Link
              href={`/signin?next=${encodeURIComponent(`/pair/preview/${code}`)}`}
              className="inline-block rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
            >
              {t('pair.preview.signInCta')}
            </Link>
          </div>
        ) : error ? (
          <div role="alert" className="mt-4 rounded-lg border border-red-800 bg-red-950/40 p-3 text-sm text-red-200">
            {error}
          </div>
        ) : !info ? (
          <p className="mt-4 text-sm text-gray-400">{t('pair.preview.loading')}</p>
        ) : done ? (
          <div role="status" className="mt-4 rounded-lg border border-emerald-700/60 bg-emerald-950/30 p-4 text-sm font-medium text-white">
            {t('pair.preview.done')}
          </div>
        ) : cancelled ? (
          <p role="status" className="mt-4 text-sm text-gray-300">{t('pair.preview.cancelled')}</p>
        ) : (
          <div className="mt-4 space-y-4 text-sm text-gray-300">
            <div className="space-y-1 rounded-lg border border-gray-800 bg-gray-950 p-3">
              <p><span className="text-gray-500">{t('pair.preview.sceneLabel')}</span> <strong className="text-white">{info.scene.name}</strong></p>
              {/* The label is text the preview reported (a folder name): plain text only, never a link or HTML */}
              <p className="break-words">{t('pair.preview.reportedBy', { label: info.label })}</p>
              <p><span className="text-gray-500">{t('pair.preview.walletLabel')}</span> <span className="font-mono text-xs text-white" title={info.wallet}>{shortWallet(info.wallet)}</span></p>
            </div>
            {info.reason === 'no_access' && (
              <p role="alert" className="text-amber-300">{t('pair.preview.noAccess')}</p>
            )}
            {info.reason === 'wallet_not_linked' && (
              <div role="alert" className="space-y-2 text-amber-300">
                <p>{t('pair.preview.walletNotLinked')}</p>
                <a href="/settings?tab=wallets" target="_blank" rel="noopener" className="inline-block rounded-md bg-gray-800 px-3 py-1.5 text-gray-100 hover:bg-gray-700">
                  {t('pair.preview.linkWallet')}
                </a>
                <p className="text-xs text-gray-400">{t('pair.preview.linkWalletHint')}</p>
              </div>
            )}
            {info.canApprove && (
              <>
                <p>{t('pair.preview.explainer')}</p>
                <div className="flex gap-2">
                  <PrimaryButton type="button" disabled={busy} onClick={allow} className="flex-1 justify-center">
                    {busy ? t('pair.preview.allowing') : t('pair.preview.allow')}
                  </PrimaryButton>
                  <button type="button" disabled={busy} onClick={() => setCancelled(true)} className="rounded-md bg-gray-800 px-4 py-2 text-sm hover:bg-gray-700">
                    {t('pair.preview.cancel')}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </main>
  )
}
