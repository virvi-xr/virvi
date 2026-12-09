/** What's on (LIV-244 + LIV-289): the public events board. Pure helpers, so the board's wording and grouping are tested. */
export interface PublicEventLocation {
  platform: string
  platformName: string
  accentColor?: string | null
  label: string | null
  url: string | null
  source?: 'scene' | 'manual'
  sceneName?: string | null
}

export interface PublicEvent {
  id: string
  platform: string
  platformName?: string | null
  title: string
  description: string
  startsAt: string
  endsAt: string | null
  imageUrl: string | null
  imageVerticalUrl?: string | null
  location: string | null
  url: string | null
  locations?: PublicEventLocation[]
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
  'virvi-ar': { name: 'Virvi AR / In-Person', tone: '#34d399' },
  spatial: { name: 'Spatial', tone: '#818cf8' },
  voxels: { name: 'Voxels', tone: '#f59e0b' },
  resonite: { name: 'Resonite', tone: '#c084fc' },
  roblox: { name: 'Roblox', tone: '#e2e8f0' },
  twitch: { name: 'Twitch', tone: '#a855f7' },
  'youtube-live': { name: 'YouTube Live', tone: '#ef4444' },
  gather: { name: 'Gather', tone: '#818cf8' },
  other: { name: 'Other worlds', tone: 'var(--wo-other)' },
}

export const woPlatform = (p: string, customName?: string | null, accentColor?: string | null): { name: string; tone: string } => {
  const known = WO_PLATFORMS[p]
  if (known) return { name: customName || known.name, tone: accentColor || known.tone }
  if (customName) return { name: customName, tone: accentColor || WO_PLATFORMS.other.tone }
  if (p && p !== 'other') {
    const label = p.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
    return { name: label, tone: accentColor || WO_PLATFORMS.other.tone }
  }
  return WO_PLATFORMS.other
}

/** Unique platform badges for an event (supports multi-location / simulcast events). */
export function eventWorldBadges(e: Pick<PublicEvent, 'platform' | 'platformName' | 'locations'>): Array<{ slug: string; name: string; tone: string }> {
  if (e.locations && e.locations.length > 0) {
    const seen = new Set<string>()
    const out: Array<{ slug: string; name: string; tone: string }> = []
    for (const loc of e.locations) {
      if (seen.has(loc.platform)) continue
      seen.add(loc.platform)
      const info = woPlatform(loc.platform, loc.platformName, loc.accentColor)
      out.push({ slug: loc.platform, name: info.name, tone: info.tone })
    }
    return out
  }
  const info = woPlatform(e.platform, e.platformName)
  return [{ slug: e.platform, name: info.name, tone: info.tone }]
}

const DEFAULT_MS = 2 * 3_600_000
export const endOf = (e: Pick<PublicEvent, 'startsAt' | 'endsAt'>) => (e.endsAt ? new Date(e.endsAt).getTime() : new Date(e.startsAt).getTime() + DEFAULT_MS)
export const isOn = (e: Pick<PublicEvent, 'startsAt' | 'endsAt'>, now: number) => new Date(e.startsAt).getTime() <= now && endOf(e) > now

/** Events matching the search (title, organiser, place, worlds) and platform. */
export function filterEvents(events: PublicEvent[], f: { q: string; platform: string }): PublicEvent[] {
  const q = f.q.trim().toLowerCase()
  return events.filter((e) => {
    const platformMatch =
      !f.platform ||
      e.platform === f.platform ||
      !!e.locations?.some((l) => l.platform === f.platform)
    if (!platformMatch) return false
    if (!q) return true
    const fields = [
      e.title,
      e.organiser,
      e.location,
      e.platformName,
      ...(e.locations ?? []).flatMap((l) => [l.platformName, l.label]),
    ]
    return fields.some((s) => s?.toLowerCase().includes(q))
  })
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
  const isEs = !!locale && locale.toLowerCase().startsWith('es')
  const out: Array<{ id: string; title: string; events: PublicEvent[] }> = []
  if (on.length) out.push({ id: 'on-now', title: isEs ? 'En vivo ahora' : 'On now', events: on })
  for (const [k, list] of days) {
    const title = k === today ? (isEs ? 'Más tarde hoy' : 'Later today') : k === tomorrow ? (isEs ? 'Mañana' : 'Tomorrow')
      : new Date(list[0].startsAt).toLocaleDateString(locale, { weekday: 'long', month: 'short', day: 'numeric', timeZone })
    out.push({ id: `day-${k}`, title, events: list })
  }
  return out
}

/** The board's time column: "20:00", or for an event on now, how long it has left. */
export function boardTime(e: Pick<PublicEvent, 'startsAt' | 'endsAt'>, now: number, locale?: string, timeZone?: string): { big: string; small: string } {
  const isEs = !!locale && locale.toLowerCase().startsWith('es')
  const hm = (ms: number) => new Date(ms).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone })
  if (isOn(e, now)) {
    const left = Math.max(1, Math.round((endOf(e) - now) / 60_000))
    return {
      big: isEs ? 'Ahora' : 'Now',
      small: left >= 60 ? `${isEs ? 'hasta' : 'until'} ${hm(endOf(e))}` : isEs ? `quedan ${left} min` : `${left} min left`,
    }
  }
  const start = new Date(e.startsAt).getTime()
  const mins = Math.round((start - now) / 60_000)
  const prefix = isEs ? 'en' : 'in'
  return { big: hm(start), small: mins < 60 ? `${prefix} ${mins} min` : mins < 24 * 60 ? `${prefix} ${Math.round(mins / 60)} h` : '' }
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
  place: { platform: string; platformName?: string | null; location: string | null; url: string | null; locations?: PublicEventLocation[] }
  problems: string[]
  publicUrl: string | null
}

/** "Listed as Hyperfy, at Club World. Go there opens https://club.virvi.world/." */
export function listingWhere(place: EventListing['place']): string {
  const world = place.platform === 'other' ? 'somewhere else' : woPlatform(place.platform, place.platformName).name
  const at = place.location ? `, at ${place.location}` : ''
  const extraCount = (place.locations?.length ?? 0) > 1 ? ` (+${place.locations!.length - 1} more ${place.locations!.length - 1 === 1 ? 'place' : 'places'})` : ''
  return `Listed as ${world}${at}${extraCount}. ${place.url ? `Go there opens ${place.url}.` : 'There is no Go there link yet.'}`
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
  const isEs = !!locale && locale.toLowerCase().startsWith('es')
  const span = (ms: number) => {
    const m = Math.max(1, Math.round(ms / 60_000))
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
  }
  if (isOn(e, now)) {
    const left = endOf(e) - now
    if (isEs) return left < 15 * 60_000 ? `Termina en ${span(left)}` : `Quedan ${span(left)}`
    return left < 15 * 60_000 ? `Ends in ${span(left)}` : `${span(left)} left`
  }
  const start = new Date(e.startsAt).getTime()
  if (start - now < 12 * 3_600_000) return isEs ? `Empieza en ${span(start - now)}` : `Starts in ${span(start - now)}`
  const hm = new Date(start).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone })
  const day = dayKey(new Date(start), timeZone) === dayKey(new Date(now + 86_400_000), timeZone) ? (isEs ? 'mañana' : 'tomorrow')
    : new Date(start).toLocaleDateString(locale, { weekday: 'long', timeZone })
  return isEs ? `Empieza ${day} a las ${hm}` : `Starts ${day} at ${hm}`
}

/** The facts under an event's title: "Club Neon, by DJ Ali, 12 going" (whichever are known). */
export function eventMeta(e: Pick<PublicEvent, 'location' | 'organiser' | 'attendees'>, locale?: string): string {
  const isEs = !!locale && locale.toLowerCase().startsWith('es')
  return [
    e.location,
    e.organiser && (isEs ? `por ${e.organiser}` : `by ${e.organiser}`),
    e.attendees ? (isEs ? `${e.attendees} asisten` : `${e.attendees} going`) : null,
  ].filter(Boolean).join(', ')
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
