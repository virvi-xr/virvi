'use client'
// virvi.io/whats-on/<id> (LIV-244): one event, shareable. The server sends this page with the event's own preview tags.
import { useEffect, useState } from 'react'
import { API_URL } from '@/lib/config'
import { useI18n } from '@/lib/i18n/context'
import { eventIcs, eventIdFromPath, isOn, progressOf, spotlightTime, whenLine, woPlatform, type PublicEvent } from '@/lib/whats-on'
import { WhatsOnShell } from './WhatsOnShell'
import { BoardRow } from './BoardRow'
import { ArrowUpRightIcon } from '@/components/icons'
import { safeHttpUrl } from '@/lib/safe-url'
import { Poster, WorldTag } from './Poster'
import { ReportListing } from './ReportListing'

export function WhatsOnEvent() {
  const { locale, t } = useI18n()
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
      const nowMs = Date.now()
      setAlsoOn(((await res.json()).events as PublicEvent[]).filter((e) => e.id !== id && isOn(e, nowMs)).slice(0, 4))
    }).catch(() => {})
    const tick = setInterval(() => setNow(Date.now()), 30_000)
    return () => { alive = false; clearInterval(tick) }
  }, [])

  useEffect(() => {
    if (event && event !== 'missing') document.title = `${event.title} · ${t('nav.whatsOn')}`
  }, [event, t])

  if (event === null) return <WhatsOnShell><p className="py-32 text-center text-gray-400">{t('wo.event.loading')}</p></WhatsOnShell>
  if (event === 'missing') {
    return (
      <WhatsOnShell>
        <section className="mx-auto max-w-6xl px-4 py-24 sm:px-6">
          <h1 className="text-4xl font-semibold tracking-tight text-white">{t('wo.event.missingTitle')}</h1>
          <p className="mt-3 max-w-md text-gray-400">{t('wo.event.missingBody')}</p>
          <a href="/whats-on/" className="clip-corner mt-6 inline-block bg-accent px-6 py-3 text-sm font-semibold text-accent-ink hover:bg-accent-hover">{t('wo.event.seeWhatsOn')}</a>
        </section>
      </WhatsOnShell>
    )
  }

  const e = event
  const p = woPlatform(e.platform, e.platformName)
  const on = isOn(e, now)
  const ended = !on && new Date(e.startsAt).getTime() < now
  const pageUrl = typeof window === 'undefined' ? '' : `${window.location.origin}/whats-on/${e.id}/`
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const joinableLocations = (e.locations ?? []).filter((loc) => !!safeHttpUrl(loc.url))
  const whereSummary =
    e.locations && e.locations.length > 1
      ? e.locations.map((l) => (l.label ? `${l.platformName} (${l.label})` : l.platformName)).join(' · ')
      : e.location ?? p.name
  const worldsSummary =
    e.locations && e.locations.length > 1
      ? [...new Set(e.locations.map((l) => l.platformName))].join(' · ')
      : p.name
  const facts: Array<[string, string]> = [
    [t('wo.event.factWhere'), whereSummary],
    [e.locations && e.locations.length > 1 ? t('wo.event.factWorlds') : t('wo.event.factWorld'), worldsSummary],
    ...(e.organiser ? [[t('wo.event.factHost'), e.organiser] as [string, string]] : []),
    ...(e.attendees ? [[t('wo.event.factGoing'), String(e.attendees)] as [string, string]] : []),
    [t('wo.event.factListedBy'), e.source],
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
      setShared(t('wo.event.linkCopied'))
    } catch { /* cancelled */ }
  }

  return (
    <WhatsOnShell>
      <article className="relative isolate">
        {e.imageUrl && <div className="wo-spill" aria-hidden="true"><img src={e.imageUrl} alt="" referrerPolicy="no-referrer" /></div>}
        <div className="relative z-10 mx-auto max-w-6xl px-4 pb-10 pt-6 sm:px-6">
          <a href="/whats-on/" className="text-sm text-gray-400 hover:text-white">{t('wo.event.backAll')}</a>
          <div className="mt-6 grid gap-8 md:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] md:gap-12">
            <div className="min-w-0">
              <WorldTag platform={e.platform} platformName={e.platformName} locations={e.locations} className="text-sm" />
              <h1 className="mt-3 break-words text-4xl font-semibold leading-[1.05] tracking-tight text-white sm:text-6xl">{e.title}</h1>
              <div className="mt-6">
                {on && <p className="flex items-center gap-2.5 text-sm font-semibold text-white"><span className="wo-live" aria-hidden="true" />{t('wo.liveNow')}</p>}
                <p className="mt-2 text-lg text-gray-100">
                  {whenLine(e, locale)}
                  <span className="block text-sm text-gray-400">
                    {t('wo.event.yourTime', { zone })}
                    {ended ? t('wo.event.finishedSuffix') : `, ${spotlightTime(e, now, locale).toLowerCase()}`}
                  </span>
                </p>
                {on && (
                  <div className="mt-3 h-1 max-w-sm overflow-hidden rounded-full bg-white/10" role="progressbar" aria-label={t('wo.progressAria')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progressOf(e, now) * 100)}>
                    <div className="h-full rounded-full bg-accent" style={{ width: `${progressOf(e, now) * 100}%` }} />
                  </div>
                )}
              </div>
              <div className="mt-8 flex flex-wrap gap-3">
                {!ended && joinableLocations.length > 1 ? (
                  joinableLocations.map((loc, idx) => {
                    const href = safeHttpUrl(loc.url)!
                    const label = t('wo.event.joinIn', { platform: loc.platformName })
                    return (
                      <a
                        key={`${loc.platform}-${idx}`}
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                        className={
                          idx === 0
                            ? 'clip-corner inline-flex items-center gap-2 bg-accent px-6 py-3 font-semibold text-accent-ink hover:bg-accent-hover'
                            : 'inline-flex items-center gap-2 rounded-lg border border-blue-500/60 px-5 py-3 text-sm font-semibold text-blue-200 hover:bg-blue-950 hover:text-white'
                        }
                      >
                        {label} <ArrowUpRightIcon size={15} />
                      </a>
                    )
                  })
                ) : safeHttpUrl(e.url) && !ended ? (
                  <a href={safeHttpUrl(e.url)!} target="_blank" rel="noreferrer" className="clip-corner inline-flex items-center gap-2 bg-accent px-7 py-3 font-semibold text-accent-ink hover:bg-accent-hover">
                    {joinableLocations.length === 1
                      ? t('wo.event.joinIn', { platform: joinableLocations[0].platformName })
                      : on ? t('wo.goThereNow') : t('wo.goThere')}{' '}
                    <ArrowUpRightIcon size={15} />
                  </a>
                ) : null}
                {!ended && <button type="button" onClick={addToCalendar} className="rounded-lg border border-gray-700 px-5 py-3 text-sm font-semibold text-gray-200 hover:border-gray-500 hover:text-white">{t('wo.event.addToCalendar')}</button>}
                <button type="button" onClick={share} className="rounded-lg border border-gray-700 px-5 py-3 text-sm font-semibold text-gray-200 hover:border-gray-500 hover:text-white">{t('wo.event.share')}</button>
                <span role="status" className="self-center text-sm text-gray-400">{shared}</span>
              </div>
              <dl className="mt-10 grid grid-cols-1 gap-x-8 gap-y-4 border-t border-gray-800 pt-6 sm:grid-cols-2">
                {facts.map(([k, v]) => (
                  <div key={k} className="min-w-0"><dt className="text-xs text-gray-500">{k}</dt><dd className="break-words text-gray-100">{v}</dd></div>
                ))}
              </dl>
              {e.description && <p className="mt-8 max-w-2xl whitespace-pre-line break-words leading-relaxed text-gray-300">{e.description}</p>}
              <div className="mt-10"><ReportListing eventId={e.id} /></div>
            </div>
            <div className="order-first self-start md:order-none">
              <div className="relative corner-notch overflow-hidden rounded-xl border border-white/10 bg-gray-900 shadow-[0_30px_80px_-30px_rgb(0_0_0/0.8)]">
                <Poster e={e} eager className="aspect-[2/1] w-full" />
              </div>
            </div>
          </div>
        </div>
      </article>
      {alsoOn.length > 0 && (
        <section aria-labelledby="also-on" className="mx-auto max-w-6xl px-4 pb-6 sm:px-6">
          <h2 id="also-on" className="flex items-center gap-2.5 text-xl font-semibold text-white"><span className="wo-live" aria-hidden="true" />{t('wo.alsoLive')}</h2>
          <ul className="mt-2 border-t border-gray-800">{alsoOn.map((x) => <BoardRow key={x.id} e={x} now={now} />)}</ul>
        </section>
      )}
    </WhatsOnShell>
  )
}
