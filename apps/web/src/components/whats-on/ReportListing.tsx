'use client'
// LIV-34: anyone can report a What's on listing; Virvi's team reviews it.
import { useState } from 'react'
import { API_URL } from '@/lib/config'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { LISTING_REPORT_REASONS } from '@/lib/whats-on'

const REASON_KEYS: Record<string, MessageKey> = {
  offensive: 'wo.report.reason.offensive',
  spam: 'wo.report.reason.spam',
  misleading: 'wo.report.reason.misleading',
  private_info: 'wo.report.reason.private_info',
  copyright: 'wo.report.reason.copyright',
  other: 'wo.report.reason.other',
}

export function ReportListing({ eventId }: { eventId: string }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [details, setDetails] = useState('')
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle')
  const [error, setError] = useState<string | null>(null)

  if (state === 'sent') return <p role="status" className="text-sm text-gray-400">{t('wo.report.sent')}</p>
  if (!open) {
    return <button type="button" onClick={() => setOpen(true)} className="text-sm text-gray-500 underline underline-offset-2 hover:text-gray-300">{t('wo.report.button')}</button>
  }
  const send = async (e: React.FormEvent) => {
    e.preventDefault()
    setState('sending')
    setError(null)
    try {
      const res = await fetch(`${API_URL}/api/public/events/${eventId}/report`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason, details }) })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(res.status === 429 ? t('wo.report.rateLimited') : body.message ?? t('wo.report.failed'))
      setState('sent')
    } catch (err: any) {
      setError(err.message)
      setState('idle')
    }
  }
  return (
    <form onSubmit={send} className="max-w-md rounded-lg border border-gray-800 bg-gray-900 p-4">
      <h2 className="text-sm font-semibold text-white">{t('wo.report.button')}</h2>
      <label className="mt-3 block text-sm text-gray-300">{t('wo.report.question')}
        <select required value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-gray-100 focus:border-blue-400 focus:outline-none">
          <option value="" disabled>{t('wo.report.chooseReason')}</option>
          {LISTING_REPORT_REASONS.map(([k, label]) => <option key={k} value={k}>{REASON_KEYS[k] ? t(REASON_KEYS[k]) : label}</option>)}
        </select>
      </label>
      <label className="mt-3 block text-sm text-gray-300">{t('wo.report.details')} <span className="text-gray-500">{reason === 'other' ? '' : t('wo.report.optional')}</span>
        <textarea value={details} required={reason === 'other'} maxLength={1000} rows={3} onChange={(e) => setDetails(e.target.value)}
          className="mt-1 w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-gray-100 focus:border-blue-400 focus:outline-none" />
      </label>
      {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}
      <div className="mt-3 flex gap-2">
        <button type="submit" disabled={state === 'sending' || !reason} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
          {state === 'sending' ? t('common.sending') : t('wo.report.submit')}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="rounded-md bg-gray-800 px-4 py-2 text-sm text-gray-300 hover:bg-gray-700">{t('common.cancel')}</button>
      </div>
    </form>
  )
}
