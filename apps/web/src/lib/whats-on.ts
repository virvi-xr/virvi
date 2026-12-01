/** What's on (LIV-244): the public events board. Pure helpers, so the board's wording and grouping are tested. */
export interface PublicEvent {
  id: string
  platform: string
  title: string
  description: string
  startsAt: string
  endsAt: string | null
  imageUrl: string | null
  location: string | null
  url: string | null
  organiser: string | null
  categories: string[]
  attendees: number | null
  source: string
}

export const WO_PLATFORMS: Record<string, { name: string; tone: string }> = {
  decentraland: { name: 'Decentraland', tone: 'var(--wo-dcl)' },
  secondlife: { name: 'Second Life', tone: 'var(--wo-sl)' },
  hyperfy: { name: 'Hyperfy', tone: 'var(--wo-hf)' },
  vrchat: { name: 'VRChat', tone: 'var(--wo-vrc)' },
  other: { name: 'Other worlds', tone: 'var(--wo-other)' },
}
export const woPlatform = (p: string) => WO_PLATFORMS[p] ?? WO_PLATFORMS.other

const DEFAULT_MS = 2 * 3_600_000
export const endOf = (e: Pick<PublicEvent, 'startsAt' | 'endsAt'>) => (e.endsAt ? new Date(e.endsAt).getTime() : new Date(e.startsAt).getTime() + DEFAULT_MS)
export const isOn = (e: Pick<PublicEvent, 'startsAt' | 'endsAt'>, now: number) => new Date(e.startsAt).getTime() <= now && endOf(e) > now

/** Events matching the search (title, organiser, place) and platform. */
export function filterEvents(events: PublicEvent[], f: { q: string; platform: string }): PublicEvent[] {
  const q = f.q.trim().toLowerCase()
  return events.filter((e) => (!f.platform || e.platform === f.platform)
    && (!q || [e.title, e.organiser, e.location].some((s) => s?.toLowerCase().includes(q))))
}

const dayKey = (d: Date, timeZone?: string) => d.toLocaleDateString('en-CA', { timeZone })

/**
 * The board's sections: on now (most going first), then one per day, soonest first. Days are named in the viewer's
 * time zone: "Later today", "Tomorrow", then "Thursday, Dec 3".
 */
export function boardSections(events: PublicEvent[], now: number, locale?: string, timeZone?: string): Array<{ id: string; title: string; events: PublicEvent[] }> {
  const on = events.filter((e) => isOn(e, now)).sort((a, b) => (b.attendees ?? 0) - (a.attendees ?? 0) || a.startsAt.localeCompare(b.startsAt))
  const later = events.filter((e) => new Date(e.startsAt).getTime() > now).sort((a, b) => a.startsAt.localeCompare(b.startsAt))
  const today = dayKey(new Date(now), timeZone)
  const tomorrow = dayKey(new Date(now + 86_400_000), timeZone)
  const days = new Map<string, PublicEvent[]>()
  for (const e of later) {
    const k = dayKey(new Date(e.startsAt), timeZone)
    days.set(k, [...(days.get(k) ?? []), e])
  }
  const out: Array<{ id: string; title: string; events: PublicEvent[] }> = []
  if (on.length) out.push({ id: 'on-now', title: 'On now', events: on })
  for (const [k, list] of days) {
    const title = k === today ? 'Later today' : k === tomorrow ? 'Tomorrow'
      : new Date(list[0].startsAt).toLocaleDateString(locale, { weekday: 'long', month: 'short', day: 'numeric', timeZone })
    out.push({ id: `day-${k}`, title, events: list })
  }
  return out
}

/** The board's time column: "20:00", or for an event on now, how long it has left. */
export function boardTime(e: Pick<PublicEvent, 'startsAt' | 'endsAt'>, now: number, locale?: string, timeZone?: string): { big: string; small: string } {
  const hm = (ms: number) => new Date(ms).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone })
  if (isOn(e, now)) {
    const left = Math.max(1, Math.round((endOf(e) - now) / 60_000))
    return { big: 'Now', small: left >= 60 ? `until ${hm(endOf(e))}` : `${left} min left` }
  }
  const start = new Date(e.startsAt).getTime()
  const mins = Math.round((start - now) / 60_000)
  return { big: hm(start), small: mins < 60 ? `in ${mins} min` : mins < 24 * 60 ? `in ${Math.round(mins / 60)} h` : '' }
}

/** The detail page's when line: "Sat, Dec 5, 20:00–22:00". */
export function whenLine(e: Pick<PublicEvent, 'startsAt' | 'endsAt'>, locale?: string, timeZone?: string): string {
  const start = new Date(e.startsAt)
  const day = start.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric', timeZone })
  const hm = (d: Date) => d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone })
  return e.endsAt ? `${day}, ${hm(start)}–${hm(new Date(e.endsAt))}` : `${day}, ${hm(start)}`
}

/** An .ics file for "Add to calendar": one event, with its Go there link. */
export function eventIcs(e: PublicEvent, pageUrl: string, stamp = new Date()): string {
  const t = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1')
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Virvi//What\'s on//EN', 'BEGIN:VEVENT',
    `UID:${e.id}@virvi.io`, `DTSTAMP:${t(stamp.getTime())}`, `DTSTART:${t(new Date(e.startsAt).getTime())}`, `DTEND:${t(endOf(e))}`,
    `SUMMARY:${esc(e.title)}`,
    `DESCRIPTION:${esc(`${e.description ? `${e.description}\n\n` : ''}${woPlatform(e.platform).name}${e.url ? `: ${e.url}` : ''}\n${pageUrl}`)}`,
    ...(e.location ? [`LOCATION:${esc(e.location)}`] : []),
    `URL:${e.url ?? pageUrl}`, 'END:VEVENT', 'END:VCALENDAR',
  ]
  return lines.join('\r\n')
}

/** The event id from /whats-on/<id>/ (the static export serves one page for every id). */
export function eventIdFromPath(path: string): string | null {
  const m = /^\/whats-on\/([0-9a-f-]{36})\/?$/i.exec(path)
  return m ? m[1].toLowerCase() : null
}

/** A Virvi event's listing on What's on (GET/PUT /api/events/:id/listing). */
export interface EventListing {
  listed: boolean
  goUrl: string | null
  place: { platform: string; location: string | null; url: string | null }
  problems: string[]
  publicUrl: string | null
}

/** "Listed as Hyperfy, at Club World. Go there opens https://club.virvi.world/." */
export function listingWhere(place: EventListing['place']): string {
  const world = place.platform === 'other' ? 'somewhere else' : woPlatform(place.platform).name
  const at = place.location ? `, at ${place.location}` : ''
  return `Listed as ${world}${at}. ${place.url ? `Go there opens ${place.url}.` : 'There is no Go there link yet.'}`
}

/** How far through an event is, 0 to 1 (0 before it starts, 1 once it's over). */
export function progressOf(e: Pick<PublicEvent, 'startsAt' | 'endsAt'>, now: number): number {
  const start = new Date(e.startsAt).getTime()
  const end = endOf(e)
  if (now <= start) return 0
  if (now >= end || end <= start) return 1
  return (now - start) / (end - start)
}

/**
 * What the spotlight shows: everything on now, the busiest first (an event with a picture before one without), or when
 * nothing is on, the next to start. `live` says which it is.
 */
export function spotlightOf(events: PublicEvent[], now: number): { live: boolean; events: PublicEvent[] } {
  const on = events.filter((e) => isOn(e, now))
    .sort((a, b) => (b.attendees ?? 0) - (a.attendees ?? 0) || Number(!!b.imageUrl) - Number(!!a.imageUrl) || a.startsAt.localeCompare(b.startsAt))
  if (on.length) return { live: true, events: on }
  const next = events.filter((e) => new Date(e.startsAt).getTime() > now).sort((a, b) => a.startsAt.localeCompare(b.startsAt))
  return { live: false, events: next.slice(0, 1) }
}

/** The spotlight's time line: "1 h 20 min left", "Ends in 5 min", "Starts in 25 min", "Starts tomorrow at 20:00". */
export function spotlightTime(e: Pick<PublicEvent, 'startsAt' | 'endsAt'>, now: number, locale?: string, timeZone?: string): string {
  const span = (ms: number) => {
    const m = Math.max(1, Math.round(ms / 60_000))
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
  }
  if (isOn(e, now)) {
    const left = endOf(e) - now
    return left < 15 * 60_000 ? `Ends in ${span(left)}` : `${span(left)} left`
  }
  const start = new Date(e.startsAt).getTime()
  if (start - now < 12 * 3_600_000) return `Starts in ${span(start - now)}`
  const hm = new Date(start).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone })
  const day = dayKey(new Date(start), timeZone) === dayKey(new Date(now + 86_400_000), timeZone) ? 'tomorrow'
    : new Date(start).toLocaleDateString(locale, { weekday: 'long', timeZone })
  return `Starts ${day} at ${hm}`
}

/** The facts under an event's title: "Club Neon, by DJ Ali, 12 going" (whichever are known). */
export function eventMeta(e: Pick<PublicEvent, 'location' | 'organiser' | 'attendees'>): string {
  return [e.location, e.organiser && `by ${e.organiser}`, e.attendees ? `${e.attendees} going` : null].filter(Boolean).join(', ')
}

/** LIV-34: why someone reports a listing, as the report form and the admin queue name them. */
export const LISTING_REPORT_REASONS: ReadonlyArray<[string, string]> = [
  ['offensive', 'Offensive or hateful'],
  ['spam', 'Spam or a scam'],
  ['misleading', "Misleading: it isn't what it says"],
  ['private_info', "Someone's private information"],
  ['copyright', 'Uses someone else’s work without permission'],
  ['other', 'Something else'],
]
export const listingReasonLabel = (key: string) => LISTING_REPORT_REASONS.find(([k]) => k === key)?.[1] ?? key
