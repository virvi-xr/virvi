'use client'
// LIV-36: delete what Virvi recorded about you as a visitor in scenes, from Settings (it was an API call only).
import { useState } from 'react'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { ConfirmAction } from '@/components/ui'
import { deletedSummary } from '@/lib/visitor-data'

export function DeleteVisitorData() {
  const { t } = useI18n()
  const api = useApi()
  const { user, scenePass } = useAuth()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!user || user.trial || scenePass) return null
  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      setResult(deletedSummary((await api.deleteVisitorData()).deleted))
    } catch (err: any) {
      setError(err?.status === 429 ? t('settings.visitorRateLimit') : err?.body?.error === 'Sign in with your wallet to delete your visitor data'
        ? t('settings.visitorNeedWallet') : err?.body?.message ?? t('settings.genericErr'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-sm font-medium text-gray-300">{t('settings.visitorTitle')}</h3>
          <p className="mt-1 text-sm text-gray-500">
            {t('settings.visitorDesc')}{' '}
            <a href="/privacy/#deleting-your-data" className="underline underline-offset-2 hover:text-gray-300">{t('settings.visitorPrivacyLink')}</a>
          </p>
          {result && <p role="status" className="mt-2 text-sm text-green-300">{result}</p>}
          {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}
        </div>
        <ConfirmAction prompt={t('settings.visitorConfirmPrompt')} confirmLabel={t('settings.delete')} onConfirm={() => void run()} disabled={busy}
          className="mt-1 shrink-0 rounded-md border border-gray-700 px-3 py-1.5 text-sm text-gray-200 hover:border-red-500 hover:text-red-200 disabled:opacity-50">
          {busy ? t('settings.deletingEllipsis') : t('settings.delete')}
        </ConfirmAction>
      </div>
    </div>
  )
}
