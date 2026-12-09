'use client'
// Discover (LIV-90): upcoming events on other metaverse platforms, and the calendars they come from.
import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { discoverEmpty, discoverQuery, discoverWhen, platformLabel, platformOptions, type DiscoverEvent, type EventFeed } from '@/lib/discover'
import { Badge, EmptyState, SearchField, SelectField, Skeleton } from '@/components/ui'
import { ArrowUpRightIcon, CalendarIcon } from '@/components/icons'
import { safeHttpUrl } from '@/lib/safe-url'

const field = 'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

export function Discover() {
  const { t } = useI18n()
  const api = useApi()
  const { user } = useAuth()
  const admin = user?.role === 'admin'
  const [q, setQ] = useState('')
  const [platform, setPlatform] = useState('')
  const [live, setLive] = useState(false)
  const [events, setEvents] = useState<DiscoverEvent[] | null>(null)
  const [counts, setCounts] = useState<Record<string, number> | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [feeds, setFeeds] = useState<EventFeed[]>([])
  const [adding, setAdding] = useState(false)
  const router = useRouter()
  /** A Virvi event made from a listing (LIV-90 part 2), opened so scenes and giveaways can be connected. */
  const makeEvent = async (id: string) => {
    try {
      const { event } = await api.createEventFromListing(id)
      router.push(`/events?id=${event.id}`)
    } catch (err: any) {
      setError(err?.body?.message ?? t('discover.makeEventError'))
    }
  }

  const load = useCallback(async () => {
    try {
      setError(null)
      const got = await api.getExternalEvents(discoverQuery({ q, platform, live }))
      setEvents(got.events)
      setCounts(got.platforms)
    } catch {
      setError(t('discover.loadError'))
      setEvents([])
    }
  }, [api, q, platform, live, t])
  const loadFeeds = useCallback(async () => {
    try { setFeeds((await api.getEventFeeds()).feeds) } catch { /* the list still works */ }
  }, [api])
  useEffect(() => {
    const timer = setTimeout(() => void load(), 250)
    return () => clearTimeout(timer)
  }, [load])
  useEffect(() => { void loadFeeds() }, [loadFeeds])

  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-400">
        {t('discover.introBefore')}<a href="/whats-on/" className="text-blue-300 underline underline-offset-2">{t('listWhatsOn.descLink')}</a>.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <SearchField value={q} onChange={setQ} placeholder={t('discover.searchPlaceholder')} label={t('discover.searchLabel')} />
        <SelectField value={platform} onChange={setPlatform} label={t('discover.platformLabel')} className="w-44">
          <option value="">{t('discover.allPlatforms')}</option>
          {platformOptions(counts, platform).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </SelectField>
        <label className="flex items-center gap-2 text-sm text-gray-300">
          <input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} /> {t('discover.liveNow')}
        </label>
      </div>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {events === null ? <Skeleton /> : events.length === 0 ? (
        <EmptyState icon={<CalendarIcon size={28} />} {...discoverEmpty({ q, platform, live })} />
      ) : (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {events.map((e) => (
            <li key={e.id} className="flex gap-3 rounded-lg border border-gray-800 bg-gray-900 p-3 text-sm">
              {e.imageUrl ? <img src={e.imageUrl} alt="" className="h-20 w-32 shrink-0 rounded object-cover" /> : <div className="h-20 w-32 shrink-0 rounded border border-dashed border-gray-700" aria-hidden="true" />}
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2">
                  <Badge tone="info">{platformLabel(e.platform)}</Badge>
                  {e.live && <Badge tone="danger">{t('discover.liveBadge')}</Badge>}
                  <span className="text-xs text-gray-400">{discoverWhen(e)}</span>
                </p>
                <p className="mt-1 font-medium text-white">{e.title}</p>
                <p className="truncate text-xs text-gray-400">{[e.organiser, e.location, e.attendees ? t('discover.going', { count: e.attendees }) : null].filter(Boolean).join(' · ')}</p>
                <p className="mt-1 text-xs text-gray-500">{t('discover.fromSource', { source: e.source })}</p>
                <div className="mt-1 flex flex-wrap items-center gap-3">
                  {safeHttpUrl(e.url) && (
                    <a href={safeHttpUrl(e.url)!} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-blue-300 underline underline-offset-2">
                      {t('linkedListings.goThere')} <ArrowUpRightIcon size={12} />
                    </a>
                  )}
                  <button type="button" onClick={() => makeEvent(e.id)} className="text-xs text-gray-300 underline underline-offset-2 hover:text-white">{t('discover.createFromThis')}</button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      <section aria-labelledby="calendars-heading" className="rounded-lg border border-gray-800 bg-gray-900 p-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="calendars-heading" className="font-medium text-white">{t('discover.calendarsTitle')}</h2>
          <button type="button" onClick={() => setAdding((a) => !a)} aria-expanded={adding} className="rounded-md bg-gray-800 px-3 py-1.5 text-gray-100 hover:bg-gray-700">{adding ? t('discover.cancel') : t('discover.addCalendarBtn')}</button>
        </div>
        <p className="mt-1 text-gray-400">{t('discover.calendarsNote')}</p>
        {adding && <AddFeed onAdded={() => { setAdding(false); void loadFeeds(); void load() }} />}
        {feeds.length > 0 && (
          <ul className="mt-3 space-y-2">
            {feeds.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center gap-2">
                <span className="text-gray-200">{f.name}</span>
                <span className="text-xs text-gray-400">{platformLabel(f.platform)}{f.public ? t('discover.sharedEveryone') : ''}{f.mine ? '' : t('discover.addedByVirvi')}</span>
                {f.lastError && <span className="text-xs text-amber-300">{t('discover.lastSyncFailed', { error: f.lastError })}</span>}
                {admin && (
                  <button type="button" onClick={async () => { await api.setEventFeedPublic(f.id, !f.public); void loadFeeds() }} className="rounded px-2 py-0.5 text-xs text-gray-300 hover:text-white">
                    {f.public ? t('discover.stopSharing') : t('discover.shareEveryone')}
                  </button>
                )}
                {(f.mine || admin) && (
                  <button type="button" onClick={async () => { await api.deleteEventFeed(f.id); void loadFeeds(); void load() }} aria-label={t('discover.removeAria', { name: f.name })} className="rounded px-2 py-0.5 text-xs text-red-400 hover:bg-red-500/10">{t('discover.remove')}</button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

function AddFeed({ onAdded }: { onAdded: () => void }) {
  const { t } = useI18n()
  const api = useApi()
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [platform, setPlatform] = useState('vrchat')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api.addEventFeed({ name, url, platform })
      onAdded()
    } catch (err: any) {
      setError(err?.body?.message ?? t('discover.addErr'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit} className="mt-3 grid gap-2 sm:grid-cols-3">
      <label className="block"><span className="mb-1 block text-xs text-gray-400">{t('discover.nameLabel')}</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required className={field} /></label>
      <label className="block sm:col-span-2"><span className="mb-1 block text-xs text-gray-400">{t('discover.calendarLinkLabel')}</span><input value={url} onChange={(e) => setUrl(e.target.value)} required placeholder="https://…/calendar.ics" className={field} /></label>
      <label className="block"><span className="mb-1 block text-xs text-gray-400">{t('discover.platformLabel')}</span>
        <select value={platform} onChange={(e) => setPlatform(e.target.value)} className={field}>
          <option value="vrchat">VRChat</option>
          <option value="secondlife">Second Life</option>
          <option value="decentraland">Decentraland</option>
          <option value="other">{t('discover.platformOther')}</option>
        </select>
      </label>
      {error && <p role="alert" className="text-xs text-red-300 sm:col-span-3">{error}</p>}
      <div className="sm:col-span-3"><button type="submit" disabled={busy} className="rounded-md bg-blue-600 px-3 py-1.5 text-white hover:bg-blue-700 disabled:opacity-50">{busy ? t('discover.reading') : t('discover.addCalendarSubmit')}</button></div>
    </form>
  )
}
