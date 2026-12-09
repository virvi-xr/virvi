'use client'

import { useState } from 'react'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

const REASONS: ReadonlyArray<{ value: string; labelKey: MessageKey }> = [
  { value: 'inappropriate', labelKey: 'reportContent.reason.inappropriate' },
  { value: 'spam', labelKey: 'reportContent.reason.spam' },
  { value: 'harassment', labelKey: 'reportContent.reason.harassment' },
  { value: 'copyright', labelKey: 'reportContent.reason.copyright' },
  { value: 'misleading', labelKey: 'reportContent.reason.misleading' },
  { value: 'illegal', labelKey: 'reportContent.reason.illegal' },
  { value: 'other', labelKey: 'reportContent.reason.other' },
]

/** Accessible inline report control for scenes and ads (LIV-34). */
export function ReportContentButton({
  targetType,
  targetId,
  label,
}: {
  targetType: 'scene' | 'ad'
  targetId: string
  label?: string
}) {
  const { t } = useI18n()
  const api = useApi()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState<string>('inappropriate')
  const [details, setDetails] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      if (targetType === 'scene') await api.reportScene(targetId, { reason, details: details.trim() || undefined })
      else await api.reportAd(targetId, { reason, details: details.trim() || undefined })
      setDone(true)
      setOpen(false)
    } catch (err: any) {
      setError(err?.message ?? t('reportContent.sendError'))
    } finally {
      setBusy(false)
    }
  }

  if (done) {
    return <span role="status" className="text-xs text-emerald-400">{t('reportContent.reported')}</span>
  }

  return (
    <div className="inline-block">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="text-xs text-gray-400 underline hover:text-white"
      >
        {label ?? t('common.report')}
      </button>
      {open && (
        <form onSubmit={submit} className="mt-2 space-y-2 rounded-lg border border-gray-800 bg-gray-950 p-3 text-left">
          <label className="block text-xs text-gray-300">
            {t('reportContent.reason')}
            <select
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="mt-1 w-full rounded border border-gray-800 bg-gray-900 px-2 py-1 text-xs text-white"
            >
              {REASONS.map((r) => (
                <option key={r.value} value={r.value}>{t(r.labelKey)}</option>
              ))}
            </select>
          </label>
          <label className="block text-xs text-gray-300">
            {t('reportContent.details')}
            <input
              type="text"
              maxLength={400}
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              placeholder={t('reportContent.detailsPlaceholder')}
              className="mt-1 w-full rounded border border-gray-800 bg-gray-900 px-2 py-1 text-xs text-white"
            />
          </label>
          {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busy}
              className="rounded bg-red-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-600 disabled:opacity-50"
            >
              {busy ? t('common.sending') : t('reportContent.submit')}
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded border border-gray-700 px-2.5 py-1 text-xs text-gray-300 hover:border-gray-500"
            >
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
    </div>
  )
}
