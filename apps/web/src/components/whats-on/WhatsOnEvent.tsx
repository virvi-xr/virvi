'use client'
// virvi.io/whats-on/<id> (LIV-244): one event, shareable. The server sends this page with the event's own preview tags.
import { useEffect, useState } from 'react'
import { API_URL } from '@/lib/config'
import { boardTime, eventIcs, eventIdFromPath, isOn, whenLine, woPlatform, type PublicEvent } from '@/lib/whats-on'
import { WhatsOnShell } from './WhatsOnShell'
import { BoardRow } from './BoardRow'
import { ArrowUpRightIcon } from '@/components/icons'

export function WhatsOnEvent() {
  const [event, setEvent] = useState<PublicEvent | null | 'missing'>(null)
  const [alsoOn, setAlsoOn] = useState<PublicEvent[]>([])
  const [now, setNow] = useState(() => Date.now())
  const [shared, setShared] = useState<string | null>(null)

  useEffect(() => {
    const id = eventIdFromPath(window.location.pathname)
    if (!id) return setEvent('missing')
    let alive = true
    fetch(`${API_URL}/api/public/events/${id}`).then(async (res) => {
      if (!alive) return
      setEvent(res.ok ? (await res.json()).event : 'missing')
    }).catch(() => alive && setEvent('missing'))
    fetch(`${API_URL}/api/public/events`).then(async (res) => {
      if (!res.ok || !alive) return
      const t = Date.now()
      setAlsoOn(((await res.json()).events as PublicEvent[]).filter((e) => e.id !== id && isOn(e, t)).slice(0, 4))
    }).catch(() => {})
    const tick = setInterval(() => setNow(Date.now()), 30_000)
    return () => { alive = false; clearInterval(tick) }
  }, [])

  useEffect(() => {
    if (event && event !== 'missing') document.title = `${event.title} · What's on`
  }, [event])

  if (event === null) return <WhatsOnShell><p className="py-32 text-center text-[var(--wo-mist)]">Loading the event…</p></WhatsOnShell>
  if (event === 'missing') {
    return (
      <WhatsOnShell>
        <section className="mx-auto max-w-5xl px-4 py-24 sm:px-6">
          <h1 className="wo-display text-5xl font-extrabold">This one has gone</h1>
          <p className="mt-3 max-w-md text-[var(--wo-mist)]">The event isn't listed any more: it may have finished, or its host took it down.</p>
          <a href="/whats-on/" className="mt-6 inline-block rounded-full bg-[var(--wo-amber)] px-6 py-3 text-sm font-semibold text-[var(--wo-ink)]">See what's on</a>
        </section>
      </WhatsOnShell>
    )
  }

  const e = event
  const p = woPlatform(e.platform)
  const t = boardTime(e, now)
  const on = isOn(e, now)
  const ended = !on && new Date(e.startsAt).getTime() < now
  const pageUrl = typeof window === 'undefined' ? '' : `${window.location.origin}/whats-on/${e.id}/`
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const facts: Array<[string, string]> = [
    ['Where', e.location ?? p.name],
    ['World', p.name],
    ...(e.organiser ? [['Host', e.organiser] as [string, string]] : []),
    ...(e.attendees ? [['Going', String(e.attendees)] as [string, string]] : []),
    ['Listed by', e.source],
  ]

  const addToCalendar = () => {
    const blob = new Blob([eventIcs(e, pageUrl)], { type: 'text/calendar' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${e.title.replace(/[^\w-]+/g, '-').slice(0, 40) || 'event'}.ics`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  const share = async () => {
    try {
      if (navigator.share) { await navigator.share({ title: e.title, url: pageUrl }); return }
      await navigator.clipboard.writeText(pageUrl)
      setShared('Link copied.')
    } catch { /* cancelled */ }
  }

  return (
    <WhatsOnShell>
      <article className="mx-auto max-w-5xl px-4 pb-10 pt-2 sm:px-6">
        <a href="/whats-on/" className="text-sm text-[var(--wo-mist)] hover:text-[var(--wo-paper)]">← Everything on</a>
        <div className={`mt-6 grid gap-8 ${e.imageUrl ? 'md:grid-cols-[1fr_22rem]' : ''}`}>
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-sm font-medium" style={{ color: p.tone }}>
              <span aria-hidden="true" className="inline-block h-2 w-6 rounded-full" style={{ background: p.tone }} />{p.name}
            </p>
            <h1 className="wo-display mt-3 break-words text-[clamp(2.6rem,8vw,5.5rem)] font-extrabold leading-[0.9] tracking-tight">{e.title}</h1>
            <div className="mt-6 flex flex-wrap items-center gap-4">
              <div className="wo-flap px-4 py-3">
                <span className={`wo-display block text-4xl font-bold leading-none ${on ? 'text-[var(--wo-amber)]' : ''}`}>{ended ? 'Over' : t.big}</span>
                {!ended && t.small && <span className="mt-1 block text-xs text-[var(--wo-mist)]">{t.small}</span>}
              </div>
              <p className="text-[var(--wo-paper)]">{whenLine(e)}<span className="block text-sm text-[var(--wo-mist)]">Your time ({zone})</span></p>
            </div>
            <div className="mt-8 flex flex-wrap gap-3">
              {e.url && !ended && (
                <a href={e.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-full bg-[var(--wo-amber)] px-7 py-3 font-semibold text-[var(--wo-ink)] hover:brightness-110">
                  Go there <ArrowUpRightIcon size={15} />
                </a>
              )}
              {!ended && <button type="button" onClick={addToCalendar} className="rounded-full border border-[var(--wo-rule)] px-5 py-3 text-sm font-semibold hover:border-[var(--wo-mist)]">Add to calendar</button>}
              <button type="button" onClick={share} className="rounded-full border border-[var(--wo-rule)] px-5 py-3 text-sm font-semibold hover:border-[var(--wo-mist)]">Share</button>
              <span role="status" className="self-center text-sm text-[var(--wo-mist)]">{shared}</span>
            </div>
            <dl className="mt-10 grid grid-cols-1 gap-x-8 gap-y-3 border-t border-[var(--wo-rule)] pt-6 sm:grid-cols-2">
              {facts.map(([k, v]) => (
                <div key={k} className="min-w-0"><dt className="text-xs text-[var(--wo-mist)]">{k}</dt><dd className="break-words">{v}</dd></div>
              ))}
            </dl>
            {e.description && <p className="mt-8 max-w-2xl whitespace-pre-line break-words leading-relaxed text-[var(--wo-paper)]">{e.description}</p>}
          </div>
          {e.imageUrl && (
            <div className="self-start overflow-hidden rounded-lg border border-[var(--wo-rule)] bg-[var(--wo-panel)] p-2">
              <img src={e.imageUrl} alt="" referrerPolicy="no-referrer" className="w-full rounded object-cover" />
            </div>
          )}
        </div>
      </article>
      {alsoOn.length > 0 && (
        <section aria-labelledby="also-on" className="mx-auto max-w-5xl px-4 pb-10 sm:px-6">
          <h2 id="also-on" className="wo-display flex items-center gap-3 border-b-2 border-[var(--wo-paper)] pb-2 text-2xl font-bold"><span className="wo-on" aria-hidden="true" />Also on now</h2>
          <ul>{alsoOn.map((x, i) => <BoardRow key={x.id} e={x} now={now} i={i} />)}</ul>
        </section>
      )}
    </WhatsOnShell>
  )
}
