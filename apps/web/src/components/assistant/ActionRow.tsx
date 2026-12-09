'use client'
import { useState } from 'react'
import type { AssistantActionView, AssistantActionStatus } from '@virvixr/shared'
import { Badge } from '@/components/ui'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

const STATUS: Record<AssistantActionStatus, { labelKey: MessageKey; tone: 'neutral' | 'success' | 'warning' | 'danger' | 'info' }> = {
  planned: { labelKey: 'assistant.statusPlanned', tone: 'neutral' },
  awaiting_confirmation: { labelKey: 'assistant.statusWaiting', tone: 'warning' },
  running: { labelKey: 'assistant.statusWorking', tone: 'info' },
  done: { labelKey: 'assistant.statusDone', tone: 'success' },
  failed: { labelKey: 'assistant.statusFailed', tone: 'danger' },
  undone: { labelKey: 'assistant.statusUndone', tone: 'neutral' },
  cancelled: { labelKey: 'assistant.statusCancelled', tone: 'neutral' },
}

/** What a refused call says: the server's own message when it sent one. */
export function refusalMessage(err: unknown, fallback = 'Something went wrong.'): string {
  const e = err as { body?: { message?: string }; message?: string }
  return e?.body?.message || e?.message || fallback
}

/**
 * One change the assistant made (or tried): label, organisation, a card's detail (the design, cost and what is sent),
 * an optional `note` line (the date in Settings), status, and Undo while it can be undone.
 */
export function ActionRow({ action, number, note, onUndo }: { action: AssistantActionView; number?: number; note?: string | null; onUndo?: (id: string) => Promise<void> }) {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const s = STATUS[action.status] ?? STATUS.planned
  const undo = async () => {
    if (!onUndo) return
    setBusy(true)
    setError(null)
    try {
      await onUndo(action.id)
    } catch (err) {
      setError(refusalMessage(err, t('assistant.somethingWentWrong')))
    } finally {
      setBusy(false)
    }
  }
  return (
    <li className="rounded-md border border-gray-800 bg-gray-900/60 px-3 py-2">
      <div className="flex items-start gap-2">
        {number !== undefined && <span className="mt-0.5 w-5 shrink-0 text-xs text-gray-500">{number}.</span>}
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm text-gray-100">{action.label}</p>
          {action.orgName && <p className="text-xs text-gray-500">{action.orgName}</p>}
          {action.detail && <p className="mt-0.5 whitespace-pre-line break-words text-xs text-gray-400">{action.detail}</p>}
          {note && <p className="mt-0.5 text-xs text-gray-400">{note}</p>}
          {action.status === 'failed' && action.error && <p className="mt-1 text-xs text-red-300">{action.error}</p>}
        </div>
        <Badge tone={s.tone}>{t(s.labelKey)}</Badge>
        {action.canUndo && onUndo && (
          <button type="button" onClick={undo} disabled={busy}
            className="shrink-0 rounded border border-gray-700 px-2 py-0.5 text-xs text-gray-300 hover:text-white disabled:opacity-50">
            {busy ? t('assistant.undoing') : t('assistant.undo')}
          </button>
        )}
      </div>
      {error && <p className="mt-1.5 text-xs text-red-300" role="alert">{error}</p>}
    </li>
  )
}
