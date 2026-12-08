'use client'
// virvi.io/whats-on (LIV-244): what's happening across metaverse worlds now and in the next two weeks, for anyone.
import { useEffect, useMemo, useState } from 'react'
import { API_URL } from '@/lib/config'
import { boardSections, filterEvents, isOn, spotlightOf, woPlatform, type PublicEvent } from '@/lib/whats-on'
import { WhatsOnShell } from './WhatsOnShell'
import { BoardRow } from './BoardRow'
import { Spotlight } from './Spotlight'

const PREFERRED_ORDER = ['decentraland', 'hyperfy', 'secondlife', 'vrchat', 'virvi-ar']

export function WhatsOnBoard() {
  const [events, setEvents] = useState<PublicEvent[] | null>(null)
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [platformNames, setPlatformNames] = useState<Record<string, string>>({})
  const [failed, setFailed] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [q, setQ] = useState('')
  const [platform, setPlatform] = useState('')

  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const res = await fetch(`${API_URL}/api/public/events`)
        if (!res.ok) throw new Error(String(res.status))
        const body = await res.json()
        if (!alive) return
        setEvents(body.events)
        setCounts(body.platforms ?? {})
        setPlatformNames(body.platformNames ?? {})
        setFailed(false)
      } catch {
        if (alive) { setFailed(true); setEvents((e) => e ?? []) }
      }
    }
    void load()
    const refresh = setInterval(load, 5 * 60_000)
    const tick = setInterval(() => setNow(Date.now()), 30_000)
    return () => { alive = false; clearInterval(refresh); clearInterval(tick) }
  }, [])

  const shown = useMemo(() => filterEvents(events ?? [], { q, platform }), [events, q, platform])
  const spot = useMemo(() => spotlightOf(shown, now), [shown, now])
  // The spotlight shows everything live, so the timetable starts with what's next
  const sections = useMemo(() => boardSections(shown, now).filter((s) => s.id !== 'on-now'), [shown, now])
  const onNow = (events ?? []).filter((e) => isOn(e, now))
  const worlds = new Set(onNow.flatMap((e) => (e.locations?.length ? e.locations.map((l) => l.platform) : [e.platform]))).size
  const platforms = useMemo(() => {
    const active = Object.keys(counts).filter((p) => (counts[p] ?? 0) > 0)
    const preferred = PREFERRED_ORDER.filter((p) => active.includes(p))
    const rest = active
      .filter((p) => !PREFERRED_ORDER.includes(p) && p !== 'other')
      .sort((a, b) => (counts[b] ?? 0) - (counts[a] ?? 0) || a.localeCompare(b))
    const other = active.includes('other') ? ['other'] : []
    return [...preferred, ...rest, ...other]
  }, [counts])
  const filtered = !!(q || platform)
  const heading = (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-4xl font-semibold tracking-tight text-white sm:text-5xl">What's on in the metaverse</h1>
        <p className="mt-3 flex items-center gap-2.5 text-gray-300">
          {events === null ? 'Checking the worlds…'
            : onNow.length ? <><span className="wo-live" aria-hidden="true" />{onNow.length} {onNow.length === 1 ? 'event is' : 'events are'} live now in {worlds === 1 ? 'one world' : `${worlds} worlds`}, with more coming up.</>
              : 'Events across Decentraland, Second Life and more, in your time.'}
        </p>
      </div>
      <a
        href="/whats-on/submit/"
        className="clip-corner shrink-0 bg-accent px-4 py-2.5 text-sm font-semibold text-accent-ink hover:bg-accent-hover"
      >
        + Submit an event
      </a>
    </div>
  )

  return (
    <WhatsOnShell>
      {events !== null && spot.events.length > 0
        ? <Spotlight key={`${q}|${platform}`} live={spot.live} events={spot.events} now={now} heading={heading} />
        : <section className="mx-auto max-w-6xl px-4 pt-8 sm:px-6 sm:pt-10">{heading}</section>}

      <section aria-label="Filters" className="sticky top-0 z-20 mt-4 border-y border-gray-800/80 bg-gray-950/85 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1">
            {['', ...platforms].map((p) => {
              const chosen = platform === p
              const name = p ? woPlatform(p, platformNames[p]).name : 'Every world'
              return (
                <button key={p || 'all'} type="button" aria-pressed={chosen} onClick={() => setPlatform(p)}
                  className={`shrink-0 rounded-lg border px-3.5 py-1.5 text-sm font-medium ${chosen ? 'border-accent bg-accent text-accent-ink' : 'border-gray-700 text-gray-200 hover:border-gray-500 hover:text-white'}`}>
                  {name}{p ? <span className={chosen ? 'ml-1.5' : 'ml-1.5 text-gray-500'}>{counts[p]}</span> : null}
                </button>
              )
            })}
          </div>
          <label className="block sm:w-72">
            <span className="sr-only">Search events, hosts or places</span>
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search events, hosts, places"
              className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3.5 py-2 text-sm text-gray-100 placeholder:text-gray-500 outline-none focus:border-accent" />
          </label>
        </div>
      </section>

      <div className="mx-auto max-w-6xl px-4 pb-6 pt-8 sm:px-6">
        {failed && <p role="alert" className="mb-4 text-sm text-red-300">Couldn't reach the listings just now. The page tries again in a few minutes.</p>}
        {events === null ? (
          <p className="py-16 text-center text-gray-400">Loading what's on…</p>
        ) : sections.length === 0 && spot.events.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-2xl font-semibold text-white">{filtered ? 'Nothing matches' : 'A quiet moment'}</p>
            <p className="mt-2 text-gray-400">{filtered ? 'Try another word or another world.' : 'Nothing is listed for the next two weeks yet. Check back soon.'}</p>
            {filtered && <button type="button" onClick={() => { setQ(''); setPlatform('') }} className="mt-4 text-sm font-semibold text-blue-300 underline underline-offset-4 hover:text-blue-200">Show everything</button>}
          </div>
        ) : sections.map((s) => (
          <section key={s.id} aria-labelledby={s.id} className="mt-10 first:mt-0">
            <h2 id={s.id} className="flex items-baseline gap-3 text-xl font-semibold text-white">
              {s.title}<span className="text-sm font-normal text-gray-500">{s.events.length} {s.events.length === 1 ? 'event' : 'events'}</span>
            </h2>
            <ul className="mt-2 border-t border-gray-800">{s.events.map((e) => <BoardRow key={e.id} e={e} now={now} />)}</ul>
          </section>
        ))}
      </div>
    </WhatsOnShell>
  )
}
