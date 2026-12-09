'use client'
// Community streams waiting for review (LIV-163): new submissions, and edits to approved ones.
import { useCallback, useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { pendingFields, ratingLabel, type QueuedCommunityStream } from '@/lib/community-streams'
import { useI18n } from '@/lib/i18n/context'

export default function CommunityStreamsReview() {
  const api = useApi()
  const { t } = useI18n()
  const [queue, setQueue] = useState<QueuedCommunityStream[] | null>(null)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => {
    try { setQueue((await api.getCommunityQueue()).queue); setError(null) } catch (e: any) { setError(e?.body?.message ?? t('admin.csLoadErr')) }
  }, [api, t])
  useEffect(() => { void load() }, [load])

  const decide = async (id: string, action: 'approve' | 'reject' | 'changes' | 'suspend') => {
    setBusy(id); setError(null)
    try { await api.reviewCommunityStream(id, action, notes[id] ?? ''); await load() } catch (e: any) { setError(e?.body?.message ?? t('admin.somethingWrong')) } finally { setBusy(null) }
  }

  return (
    <section className="mt-8 rounded-lg border border-gray-800 bg-gray-900 p-5" aria-labelledby="community-review-heading">
      <h2 id="community-review-heading" className="text-sm font-medium text-white">{t('admin.csHeading')}</h2>
      {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}
      {queue && queue.length === 0 && <p className="mt-2 text-sm text-gray-400">{t('admin.csEmpty')}</p>}
      <ul className="mt-3 space-y-4">
        {queue?.map((s) => {
          const edit = s.status === 'approved' && !!s.pendingChanges
          const shown = { ...s, ...(edit ? s.pendingChanges : {}) } as QueuedCommunityStream
          return (
            <li key={s.id} className="rounded-md border border-gray-800 p-4 text-sm">
              <p className="text-white">{shown.name} <span className="text-gray-400">{t('admin.modByOwner', { name: s.ownerName ?? t('admin.modDeletedAcct') })} · {ratingLabel(shown.rating)} · {s.kind === 'virvi' ? t('admin.csVirviStream') : t('admin.csOutsideLink')}</span></p>
              {edit && <p className="mt-1 text-xs text-amber-300">{t('admin.csEditNote', { fields: pendingFields(s.pendingChanges) })}</p>}
              {shown.description && <p className="mt-1 text-gray-200">{shown.description}</p>}
              {shown.schedule && <p className="mt-1 text-gray-400">{t('admin.csUsually', { schedule: shown.schedule })}</p>}
              {s.streamUrl && <p className="mt-1 break-all font-mono text-xs text-gray-400">{(edit && typeof s.pendingChanges?.url === 'string' ? s.pendingChanges.url : s.streamUrl)}</p>}
              {shown.thumbnailUrl && <img src={shown.thumbnailUrl} alt="" className="mt-2 h-20 w-36 rounded object-cover" />}
              <label className="mt-3 block text-xs text-gray-300">{t('admin.csNoteLabel')}
                <input value={notes[s.id] ?? ''} maxLength={500} onChange={(e) => setNotes({ ...notes, [s.id]: e.target.value })}
                  className="mt-1 w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400" />
              </label>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" disabled={busy === s.id} onClick={() => decide(s.id, 'approve')} className="rounded-md bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50">{t('admin.approve')}</button>
                {(['changes', 'reject', 'suspend'] as const).filter((a) => !(edit && a === 'suspend')).map((a) => (
                  <button key={a} type="button" disabled={busy === s.id || !(notes[s.id] ?? '').trim()} onClick={() => decide(s.id, a)}
                    className="rounded-md border border-gray-700 px-3 py-1 text-xs hover:border-gray-500 disabled:opacity-50">
                    {a === 'changes' ? t('admin.csAskChanges') : a === 'reject' ? t('admin.modTurnDown') : t('admin.suspend')}
                  </button>
                ))}
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
