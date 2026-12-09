'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useApi } from '@/lib/api'
import { Skeleton } from '@/components/ui'
import { listingReasonLabel } from '@/lib/whats-on'
import { useI18n } from '@/lib/i18n/context'

type Queue = Awaited<ReturnType<ReturnType<typeof useApi>['getListingReports']>>

/**
 * LIV-34: reports of What's on listings. Hide takes the listing off What's on (a Virvi event's owner is told the reason);
 * Dismiss closes the report and leaves it listed. Hidden listings can be put back.
 */
export default function ListingReports() {
  const api = useApi()
  const { t } = useI18n()
  const apiRef = useRef(api)
  apiRef.current = api
  const [q, setQ] = useState<Queue | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [hiding, setHiding] = useState<string | null>(null)
  const [why, setWhy] = useState('')

  const load = useCallback(async () => {
    try { setQ(await apiRef.current.getListingReports()) } catch (e: any) { setError(e?.body?.message ?? t('admin.whatsOnLoadErr')) }
  }, [t])
  useEffect(() => { void load() }, [load])

  const act = async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id)
    setError(null)
    try { await fn(); setHiding(null); setWhy(''); await load() } catch (e: any) { setError(e?.body?.message ?? t('admin.didntWork')) } finally { setBusy(null) }
  }

  return (
    <div className="space-y-3 rounded-lg border border-gray-800 bg-gray-900 p-4">
      <h2 className="text-lg font-semibold">{t('admin.whatsOnTitle', { count: q && q.reports.length > 0 ? ` (${q.reports.length})` : '' })}</h2>
      {error && <p className="text-sm text-red-400" role="alert">{error}</p>}
      {!q ? (error ? null : <Skeleton rows={1} className="h-12" />) : q.reports.length === 0 ? (
        <p className="text-sm text-gray-400">{t('admin.noWhatsOnReports')}</p>
      ) : (
        <ul className="space-y-3">
          {q.reports.map((r) => (
            <li key={r.id} className="rounded-md border border-gray-800 p-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium"><a href={`/whats-on/${r.listingId}/`} target="_blank" rel="noopener" className="underline underline-offset-2">{r.title}</a></p>
                  <p className="text-sm text-gray-300">{listingReasonLabel(r.reason)} <span className="text-gray-500">({new Date(r.createdAt).toLocaleString()})</span></p>
                  {r.details && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-gray-400">{r.details}</p>}
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  <button type="button" disabled={busy === r.id} onClick={() => setHiding(hiding === r.id ? null : r.id)}
                    className="rounded-md bg-red-900/40 px-3 py-1.5 text-sm text-red-300 hover:bg-red-900/60 disabled:opacity-50">{t('admin.hideFromWhatsOn')}</button>
                  <button type="button" disabled={busy === r.id} onClick={() => act(r.id, () => api.dismissListingReport(r.id))}
                    className="rounded-md bg-gray-800 px-3 py-1.5 text-sm hover:bg-gray-700 disabled:opacity-50">{t('admin.dismiss')}</button>
                </div>
              </div>
              {hiding === r.id && (
                <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void act(r.id, () => api.hideListing(r.id, why.trim())) }}>
                  <input type="text" value={why} maxLength={500} onChange={(e) => setWhy(e.target.value)} aria-label={t('admin.whyHiddenAria')}
                    placeholder={t('admin.whyEventOwnerSees')} className="min-w-0 flex-1 rounded-md border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm outline-none focus:border-blue-400" />
                  <button type="submit" disabled={!why.trim() || busy === r.id} className="rounded-md bg-red-700 px-3 py-1.5 text-sm text-white hover:bg-red-600 disabled:opacity-50">
                    {busy === r.id ? t('admin.hiding') : t('admin.hideIt')}
                  </button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
      {q && q.hidden.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-gray-400">{t('admin.hiddenListings', { count: q.hidden.length })}</summary>
          <ul className="mt-2 space-y-2">
            {q.hidden.map((h) => (
              <li key={h.listingId} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-gray-800 p-2">
                <span className="min-w-0"><span className="text-gray-200">{h.title}</span> <span className="text-gray-500">({h.reason})</span></span>
                <button type="button" disabled={busy === h.listingId} onClick={() => act(h.listingId, () => api.unhideListing(h.listingId))}
                  className="rounded-md bg-gray-800 px-3 py-1 text-sm hover:bg-gray-700 disabled:opacity-50">{t('admin.putBack')}</button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
