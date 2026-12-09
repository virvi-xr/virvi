'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useApi, type AdminModeration } from '@/lib/api'
import { logLine } from '@/lib/moderation'
import { useI18n } from '@/lib/i18n/context'

type ContentReportItem = Awaited<ReturnType<ReturnType<typeof useApi>['getAdminContentReports']>>['reports'][number]

/** Unified admin moderation queue: scene/ad/auto-flagged-media reports, takedown appeals, and full moderation log (LIV-34). */
export default function Moderation() {
  const api = useApi()
  const { t } = useI18n()
  const apiRef = useRef(api)
  apiRef.current = api
  const [data, setData] = useState<AdminModeration | null>(null)
  const [contentReports, setContentReports] = useState<ContentReportItem[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [replies, setReplies] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState<Record<string, string>>({})

  const load = useCallback(async () => {
    try {
      const [mod, cr] = await Promise.all([
        apiRef.current.getAdminModeration(),
        apiRef.current.getAdminContentReports(),
      ])
      setData(mod)
      setContentReports(cr.reports)
      setError(null)
    } catch (e: any) {
      setError(e?.message ?? t('admin.modLoadErr'))
    }
  }, [t])
  useEffect(() => { void load() }, [load])

  const decide = async (id: string, decision: 'restore' | 'reject') => {
    setBusy(id); setError(null)
    try { await api.decideAppeal(id, decision, replies[id] ?? ''); await load() } catch (e: any) { setError(e?.message ?? t('admin.somethingWrong')) } finally { setBusy(null) }
  }

  const resolveReport = async (id: string, decision: 'dismiss' | 'hide' | 'remove' | 'warn') => {
    setBusy(id); setError(null)
    try {
      await api.resolveAdminContentReport(id, { decision, note: notes[id] })
      await load()
    } catch (e: any) {
      setError(e?.message ?? t('admin.modResolveErr'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="mt-8 rounded-lg border border-gray-800 bg-gray-900 p-5" aria-labelledby="moderation-heading">
      <h2 id="moderation-heading" className="text-sm font-medium text-white">{t('admin.modReportsHeading', { count: contentReports.length })}</h2>
      {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}
      {contentReports.length === 0 ? (
        <p className="mt-2 text-sm text-gray-400">{t('admin.modNoReports')}</p>
      ) : (
        <ul className="mt-3 space-y-4">
          {contentReports.map((r) => (
            <li key={r.id} className="rounded-md border border-gray-800 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-white">
                  <span className="mr-2 rounded bg-gray-800 px-1.5 py-0.5 text-[11px] uppercase text-gray-300">{r.targetType}</span>
                  {r.targetName || r.targetId}
                  <span className="text-gray-400">{t('admin.modOwnerSuffix', { name: r.ownerName ?? t('admin.modUnknown') })}</span>
                </p>
                <span className={`rounded px-2 py-0.5 text-xs ${r.source === 'automated' ? 'bg-amber-950 text-amber-200' : 'bg-gray-800 text-gray-300'}`}>
                  {r.source === 'automated' ? t('admin.modAutoFlagged') : t('admin.modReportedBy', { name: r.reporterName ?? '' })}
                </span>
              </div>
              <p className="mt-1 text-xs text-gray-400">{t('admin.modReasonPrefix', { reason: r.reason })}</p>
              {r.details && <p className="mt-2 whitespace-pre-wrap text-sm text-gray-200">{r.details}</p>}
              <label className="mt-3 block text-xs text-gray-300">
                {t('admin.modNoteLabel')}
                <input
                  value={notes[r.id] ?? ''}
                  maxLength={1000}
                  onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })}
                  className="mt-1 w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400"
                />
              </label>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" disabled={busy === r.id} onClick={() => resolveReport(r.id, 'dismiss')}
                  className="rounded-md border border-gray-700 px-3 py-1 text-xs text-gray-200 hover:border-gray-500 disabled:opacity-50">
                  {t('admin.modApproveDismiss')}
                </button>
                <button type="button" disabled={busy === r.id} onClick={() => resolveReport(r.id, 'hide')}
                  className="rounded-md bg-amber-700 px-3 py-1 text-xs font-medium text-white hover:bg-amber-600 disabled:opacity-50">
                  {t('admin.modHide')}
                </button>
                <button type="button" disabled={busy === r.id} onClick={() => resolveReport(r.id, 'remove')}
                  className="rounded-md bg-red-700 px-3 py-1 text-xs font-medium text-white hover:bg-red-600 disabled:opacity-50">
                  {t('admin.modRemove')}
                </button>
                {r.ownerId && (
                  <button type="button" disabled={busy === r.id} onClick={() => resolveReport(r.id, 'warn')}
                    className="rounded-md bg-blue-700 px-3 py-1 text-xs font-medium text-white hover:bg-blue-600 disabled:opacity-50">
                    {t('admin.modWarnOwner')}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <h2 className="mt-8 text-sm font-medium text-white">{t('admin.modAppealsHeading')}</h2>
      {data && data.appeals.length === 0 && <p className="mt-2 text-sm text-gray-400">{t('admin.modNoAppeals')}</p>}
      <ul className="mt-3 space-y-4">
        {data?.appeals.map((a) => (
          <li key={a.id} className="rounded-md border border-gray-800 p-4">
            <p className="text-sm text-white">{a.asset.name} <span className="text-gray-400">{t('admin.modByOwner', { name: a.owner?.displayName ?? t('admin.modDeletedAcct') })}</span></p>
            <p className="mt-1 text-xs text-gray-400">{t('admin.modTakenDown', { reason: a.asset.takedownReason ?? t('admin.modNoReason') })}</p>
            <p className="mt-2 whitespace-pre-wrap text-sm text-gray-200">{a.message}</p>
            <label className="mt-3 block text-xs text-gray-300">{t('admin.modReplyLabel')}
              <input value={replies[a.id] ?? ''} maxLength={1000} onChange={(e) => setReplies({ ...replies, [a.id]: e.target.value })}
                className="mt-1 w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400" />
            </label>
            <div className="mt-2 flex gap-2">
              <button type="button" disabled={busy === a.id} onClick={() => decide(a.id, 'restore')} className="rounded-md bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50">{t('admin.modRestore')}</button>
              <button type="button" disabled={busy === a.id || !(replies[a.id] ?? '').trim()} onClick={() => decide(a.id, 'reject')} className="rounded-md border border-gray-700 px-3 py-1 text-xs hover:border-gray-500 disabled:opacity-50">{t('admin.modTurnDown')}</button>
            </div>
          </li>
        ))}
      </ul>

      <h2 className="mt-8 text-sm font-medium text-white">{t('admin.modLogHeading')}</h2>
      {data && data.log.length === 0 && <p className="mt-2 text-sm text-gray-400">{t('admin.modNoDecisions')}</p>}
      <ol className="mt-3 divide-y divide-gray-800 text-sm">
        {data?.log.map((l) => (
          <li key={l.id} className="flex flex-wrap justify-between gap-x-4 py-2">
            <span className="text-gray-200">{logLine(l)}{l.reason ? <span className="text-gray-400">: {l.reason}</span> : null}</span>
            <span className="text-xs text-gray-400">{l.actor ?? t('admin.modAnAdmin')}, <time dateTime={l.createdAt}>{new Date(l.createdAt).toLocaleString()}</time></span>
          </li>
        ))}
      </ol>
    </section>
  )
}
