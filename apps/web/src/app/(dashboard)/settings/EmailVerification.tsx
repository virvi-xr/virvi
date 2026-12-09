'use client'
import { useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { resendWaitSec, waitLabel, type EmailStatus } from '@/lib/email-verification'

/** The account's email and whether it's confirmed, with "Send a new link" (LIV-161). */
export function EmailVerification() {
  const { t } = useI18n()
  const api = useApi()
  const [status, setStatus] = useState<EmailStatus | null>(null)
  const [sending, setSending] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now())
  useEffect(() => { api.getEmailStatus().then(setStatus, () => {}) }, [api])
  const wait = resendWaitSec(status, now)
  // Tick while the button is waiting, so it comes back on its own
  useEffect(() => {
    if (!wait) return
    const timer = setTimeout(() => setNow(Date.now()), 1000)
    return () => clearTimeout(timer)
  }, [wait, now])
  if (!status?.email) return null

  const resend = async () => {
    setSending(true)
    setNote(null)
    try {
      setStatus(await api.resendEmailVerification())
      setNow(Date.now())
      setNote(t('settings.emailSent', { email: status.email ?? '' }))
    } catch (e) {
      const body = (e as { body?: { message?: string } }).body
      setNote(body?.message ?? t('settings.emailSendErr'))
      api.getEmailStatus().then(setStatus, () => {})
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-6">
      <h3 className="text-sm font-medium text-gray-300 mb-3">{t('settings.emailTitle')}</h3>
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-white">{status.email}</span>
        {status.verified
          ? <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-300">{t('settings.emailConfirmed')}</span>
          : <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs text-amber-300">{t('settings.emailNotConfirmed')}</span>}
      </div>
      {!status.verified && (
        <>
          <p className="mt-2 text-sm text-gray-500">{t('settings.emailUnverifiedDesc')}</p>
          <button type="button" onClick={resend} disabled={sending || wait > 0}
            className="mt-3 rounded-md border border-gray-700 px-4 py-2 text-sm text-gray-200 hover:bg-white/[0.05] disabled:opacity-50">
            {sending ? t('settings.sending') : wait > 0 ? t('settings.sendNewLinkWait', { wait: waitLabel(wait) }) : t('settings.sendNewLink')}
          </button>
        </>
      )}
      {note && <p className="mt-2 text-sm text-gray-400" role="status">{note}</p>}
    </div>
  )
}
