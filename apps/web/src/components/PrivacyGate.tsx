'use client'
import { useState } from 'react'
import type { PrivacyDecision } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { privacyDecisionError, privacyPromptOpen, setPrivacyStatus, usePrivacyStatus } from '@/lib/privacy'
import { useDialog } from '@/lib/use-dialog'

/**
 * The dashboard privacy notice (GDPR notice): once per PRIVACY_NOTICE_VERSION, for the accounts the Terms prompt asks,
 * and only after the Terms are agreed (the layout mounts it then), never on top of them. Accept or Decline; the
 * choice can be changed in Settings. As with the Terms, Sign out is always there, so a decision the server won't take
 * (offline, an error) never locks the dashboard.
 */
export function PrivacyGate({ userId, onSignOut }: { userId: string; onSignOut: () => void }) {
  const { t } = useI18n()
  const api = useApi()
  const status = usePrivacyStatus(userId, () => api.getPrivacyStatus())
  const [busy, setBusy] = useState<PrivacyDecision | null>(null)
  const [error, setError] = useState('')
  const open = privacyPromptOpen(status)
  // No Escape: the notice is answered (it has no default)
  const dialog = useDialog(open, undefined, false)
  if (!open) return null

  const decide = async (decision: PrivacyDecision) => {
    setBusy(decision)
    setError('')
    try {
      setPrivacyStatus(userId, await api.decidePrivacy(decision, 'prompt'))
    } catch (err) {
      setError(privacyDecisionError(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4">
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="privacy-gate-title" className="w-full max-w-md rounded-xl bg-gray-900 p-6">
        <h2 id="privacy-gate-title" className="text-lg font-semibold text-white">{t('privacy.gate.title')}</h2>
        <p className="mt-2 text-sm text-gray-400">
          {t('privacy.gate.bodyBeforeLink')}{' '}
          <a href="/privacy/" target="_blank" rel="noopener" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">{t('terms.privacyLink')}</a>
          {t('privacy.gate.bodyAfterLink')}
        </p>
        {error && <p className="mt-3 text-sm text-red-400" role="alert">{error}</p>}
        <div className="mt-5 flex items-center justify-end gap-3">
          <button type="button" onClick={onSignOut} className="mr-auto text-sm text-gray-400 hover:text-white">{t('auth.signOut')}</button>
          <button type="button" onClick={() => decide('decline')} disabled={!!busy}
            className="rounded-lg border border-gray-700 px-4 py-2 text-sm font-medium text-gray-200 hover:border-gray-500 disabled:opacity-50">
            {busy === 'decline' ? '...' : t('privacy.gate.decline')}
          </button>
          <button type="button" onClick={() => decide('accept')} disabled={!!busy}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            {busy === 'accept' ? '...' : t('privacy.gate.accept')}
          </button>
        </div>
      </div>
    </div>
  )
}
