'use client'
import { useState } from 'react'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { saveBlob } from '../studio/[designId]/PaidRevisions'

/** LIV-249: download everything the account owns, as JSON and CSV, without asking anyone. */
export function ExportData() {
  const { t } = useI18n()
  const api = useApi()
  const { user, scenePass } = useAuth()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!user || scenePass) return null
  const download = async () => {
    setBusy(true)
    setError(null)
    try {
      const { blob, filename } = await api.downloadAccountExport()
      saveBlob(blob, filename)
    } catch (err: any) {
      setError(err?.status === 429 ? t('settings.exportRateLimit') : t('settings.exportErr'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-sm font-medium text-gray-300">{t('settings.exportTitle')}</h3>
          <p className="mt-1 text-sm text-gray-500">
            {t('settings.exportDesc')}{' '}
            <a href="/docs/dashboard/export-your-data/" target="_blank" rel="noopener" className="underline underline-offset-2 hover:text-gray-300">{t('settings.exportWhatsInIt')}</a>
          </p>
          {error && <p role="alert" className="mt-2 text-xs text-red-400">{error}</p>}
        </div>
        <button type="button" disabled={busy} onClick={download}
          className="mt-1 shrink-0 rounded-md border border-gray-700 px-3 py-1.5 text-sm text-gray-200 hover:border-gray-500 disabled:opacity-50">
          {busy ? t('settings.preparing') : t('settings.download')}
        </button>
      </div>
    </div>
  )
}
