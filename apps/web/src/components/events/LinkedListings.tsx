'use client'
// Listings elsewhere (LIV-90 part 2): the event's links to events on other platforms, what changed, and linking more.
import { useCallback, useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { discoverWhen, listingChangeLine, platformLabel, type DiscoverEvent, type ListingLink } from '@/lib/discover'
import { safeHttpUrl } from '@/lib/safe-url'
import { Badge } from '@/components/ui'
import { ArrowUpRightIcon } from '@/components/icons'

export function LinkedListings({ eventId, refreshKey = 0, onEventChanged }: { eventId: string; refreshKey?: number; onEventChanged: () => void }) {
  const { t } = useI18n()
  const api = useApi()
  const [links, setLinks] = useState<ListingLink[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [results, setResults] = useState<DiscoverEvent[]>([])
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try { setLinks((await api.getEventListings(eventId)).links) } catch { setLinks([]) }
  }, [api, eventId])
  useEffect(() => { void load() }, [load, refreshKey])
  useEffect(() => {
    if (q.trim().length < 2) { setResults([]); return }
    const timer = setTimeout(() => { api.getExternalEvents(`?q=${encodeURIComponent(q.trim())}`).then((r) => setResults(r.events.slice(0, 6))).catch(() => setResults([])) }, 300)
    return () => clearTimeout(timer)
  }, [api, q])

  const act = async (fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(true)
    setError(null)
    try { await fn(); await load(); after?.() } catch (e: any) { setError(e?.body?.message ?? t('linkedListings.genericError')) } finally { setBusy(false) }
  }
  const linked = new Set((links ?? []).map((l) => l.listing.id))

  return (
    <section aria-labelledby="listings-heading" className="rounded-lg border border-gray-800 bg-gray-900 p-4 text-sm">
      <h2 id="listings-heading" className="mb-1 text-lg font-semibold">{t('linkedListings.title')}</h2>
      <p className="mb-3 text-gray-400">{t('linkedListings.subtitle')}</p>
      {error && <p role="alert" className="mb-2 text-red-300">{error}</p>}
      {links && links.length === 0 && <p className="mb-2 text-gray-500">{t('linkedListings.empty')}</p>}
      <ul className="space-y-2">
        {links?.map((l) => {
          const change = listingChangeLine(l)
          const listingHref = safeHttpUrl(l.listing.url)
          return (
            <li key={l.id} className="rounded-md border border-gray-800 bg-gray-950 p-3">
              <p className="flex flex-wrap items-center gap-2">
                <Badge tone="info">{platformLabel(l.listing.platform)}</Badge>
                <span className="font-medium text-white">{l.listing.title}</span>
                <span className="text-xs text-gray-400">{discoverWhen({ startsAt: String(l.listing.startsAt), endsAt: l.listing.endsAt ? String(l.listing.endsAt) : null, live: false })}</span>
              </p>
              {change && (
                <div role="status" className="mt-2 rounded-md border border-amber-700 bg-amber-900/30 p-2 text-amber-100">
                  <p>{change}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {!l.changed.cancelled && <button type="button" disabled={busy} onClick={() => act(() => api.matchEventListing(eventId, l.id), onEventChanged)} className="rounded-md bg-amber-700 px-3 py-1 text-white hover:bg-amber-600 disabled:opacity-50">{t('linkedListings.updateToMatch')}</button>}
                    <button type="button" disabled={busy} onClick={() => act(() => api.keepEventListing(eventId, l.id))} className="rounded-md bg-gray-800 px-3 py-1 text-gray-100 hover:bg-gray-700 disabled:opacity-50">{t('linkedListings.keepMine')}</button>
                  </div>
                </div>
              )}
              <div className="mt-2 flex flex-wrap gap-3">
                {listingHref && <a href={listingHref} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-blue-300 underline underline-offset-2">{t('linkedListings.goThere')} <ArrowUpRightIcon size={12} /></a>}
                <button type="button" disabled={busy} onClick={() => act(() => api.unlinkEventListing(eventId, l.id))} aria-label={t('linkedListings.unlinkAria', { title: l.listing.title })} className="text-red-400 hover:text-red-300">{t('linkedListings.unlink')}</button>
              </div>
            </li>
          )
        })}
      </ul>
      <label className="mt-3 block">
        <span className="mb-1 block text-xs text-gray-400">{t('linkedListings.linkLabel')}</span>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('linkedListings.searchPlaceholder')} className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-white outline-none focus:border-blue-400" />
      </label>
      {results.length > 0 && (
        <ul className="mt-2 space-y-1">
          {results.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-gray-200">{r.title} <span className="text-gray-400">· {platformLabel(r.platform)} · {discoverWhen(r)}</span></span>
              <button type="button" disabled={busy || linked.has(r.id)} onClick={() => act(() => api.linkEventListing(eventId, { externalEventId: r.id }), () => setQ(''))}
                className="rounded-md bg-gray-800 px-3 py-1 text-gray-100 hover:bg-gray-700 disabled:opacity-50">{linked.has(r.id) ? t('linkedListings.linked') : t('linkedListings.link')}</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
