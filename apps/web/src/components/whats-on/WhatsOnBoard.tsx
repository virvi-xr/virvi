'use client'
// virvi.io/whats-on (LIV-244): what's happening across metaverse worlds now and in the next two weeks, for anyone.
import { useEffect, useMemo, useState } from 'react'
import { API_URL } from '@/lib/config'
import { boardSections, filterEvents, isOn, WO_PLATFORMS, type PublicEvent } from '@/lib/whats-on'
import { WhatsOnShell } from './WhatsOnShell'
import { BoardRow } from './BoardRow'

const ORDER = ['decentraland', 'hyperfy', 'secondlife', 'vrchat', 'other']

export function WhatsOnBoard() {
  const [events, setEvents] = useState<PublicEvent[] | null>(null)
  const [counts, setCounts] = useState<Record<string, number>>({})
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
  const sections = useMemo(() => boardSections(shown, now), [shown, now])
  const onNow = (events ?? []).filter((e) => isOn(e, now))
  const worlds = new Set(onNow.map((e) => e.platform)).size
  const platforms = ORDER.filter((p) => (counts[p] ?? 0) > 0)
  let row = 0

  return (
    <WhatsOnShell>
      <section className="mx-auto max-w-5xl px-4 pb-8 pt-6 sm:px-6 sm:pt-12">
        <h1 className="wo-display text-[clamp(3.2rem,12vw,8rem)] font-extrabold leading-[0.85] tracking-tight">Where to go<br />tonight.</h1>
        <p className="mt-5 max-w-xl text-lg text-[var(--wo-mist)]">
          {events === null ? 'Checking the worlds…'
            : onNow.length ? <><span className="wo-on mr-2 inline-block align-middle" aria-hidden="true" />{onNow.length} {onNow.length === 1 ? 'event is' : 'events are'} on right now in {worlds === 1 ? 'one world' : `${worlds} worlds`}, and more coming up.</>
              : 'Events across Decentraland, Second Life and more, coming up in your time.'}
        </p>
      </section>

      <section aria-label="Filters" className="mx-auto max-w-5xl px-4 sm:px-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-2">
            {['', ...platforms].map((p) => {
              const chosen = platform === p
              const name = p ? WO_PLATFORMS[p]?.name ?? p : 'Everywhere'
              return (
                <button key={p || 'all'} type="button" aria-pressed={chosen} onClick={() => setPlatform(p)}
                  className={`rounded-full border px-4 py-1.5 text-sm font-medium ${chosen ? 'border-[var(--wo-amber)] bg-[var(--wo-amber)] text-[var(--wo-ink)]' : 'border-[var(--wo-rule)] text-[var(--wo-paper)] hover:border-[var(--wo-mist)]'}`}>
                  {name}{p ? <span className={chosen ? '' : 'text-[var(--wo-mist)]'}> {counts[p]}</span> : null}
                </button>
              )
            })}
          </div>
          <label className="block sm:w-72">
            <span className="sr-only">Search events, organisers or places</span>
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search events, hosts, places"
              className="w-full rounded-full border border-[var(--wo-rule)] bg-[var(--wo-panel)] px-4 py-2 text-sm text-[var(--wo-paper)] placeholder:text-[var(--wo-mist)] outline-none focus:border-[var(--wo-amber)]" />
          </label>
        </div>
      </section>

      <div className="mx-auto max-w-5xl px-4 pb-16 pt-6 sm:px-6">
        {failed && <p role="alert" className="mb-4 text-sm text-[var(--wo-dcl)]">Couldn't reach the board just now. It tries again in a few minutes.</p>}
        {events === null ? (
          <p className="py-16 text-center text-[var(--wo-mist)]">Loading the board…</p>
        ) : sections.length === 0 ? (
          <div className="py-16 text-center">
            <p className="wo-display text-3xl font-bold">{q || platform ? 'Nothing matches' : 'A quiet moment'}</p>
            <p className="mt-2 text-[var(--wo-mist)]">{q || platform ? 'Try another word or another world.' : 'Nothing is listed for the next two weeks yet. Check back soon.'}</p>
            {(q || platform) && <button type="button" onClick={() => { setQ(''); setPlatform('') }} className="mt-4 text-sm font-semibold text-[var(--wo-amber)] underline-offset-4 hover:underline">Show everything</button>}
          </div>
        ) : sections.map((s) => (
          <section key={s.id} aria-labelledby={s.id} className="mt-8 first:mt-0">
            <h2 id={s.id} className="wo-display flex items-center gap-3 border-b-2 border-[var(--wo-paper)] pb-2 text-2xl font-bold">
              {s.id === 'on-now' && <span className="wo-on" aria-hidden="true" />}{s.title}
              <span className="text-base font-medium text-[var(--wo-mist)]">{s.events.length}</span>
            </h2>
            <ul>{s.events.map((e) => <BoardRow key={e.id} e={e} now={now} i={row++} />)}</ul>
          </section>
        ))}
      </div>
    </WhatsOnShell>
  )
}
