import { fetch as undiciFetch } from 'undici'
import { assertPublicHttpUrl } from '../net/public-url.js'
import { guardedAgent } from '../net/public-agent.js'
import { isTimeZone, zonedToUtc } from '../scenes/schedule-time.js'

/**
 * Event sources for Discover (LIV-90): each lists upcoming events, normalised. Decentraland's public events API, Second
 * Life's public events list, and any iCal (.ics) feed. Pure parsing is exported for tests; fetching goes through hooks the tests replace.
 */
export interface NormalEvent {
  externalId: string
  title: string
  description: string
  startsAt: Date
  endsAt: Date | null
  imageUrl: string | null
  location: string | null
  url: string | null
  organiser: string | null
  categories: string[]
  attendees: number | null
}

const MAX_TEXT = { title: 200, description: 4000, other: 500 }
const clip = (s: unknown, n: number): string => (typeof s === 'string' ? s.trim().slice(0, n) : '')
const httpsOrNull = (s: unknown): string | null => {
  if (typeof s !== 'string') return null
  const t = s.trim()
  if (!t || t.length > 1000 || /[\x00-\x1f\x7f\s]/.test(t) || !t.startsWith('https://')) return null
  try {
    const u = new URL(t)
    if (u.protocol !== 'https:' || u.username || u.password) return null
    return t
  } catch {
    return null
  }
}
const dateOrNull = (s: unknown): Date | null => {
  if (typeof s !== 'string') return null
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d
}

/** Sources Virvi reads itself, shown to everyone. */
export const BUILT_IN_SOURCES = ['decentraland', 'secondlife'] as const
export const BUILT_IN_LABELS: Record<string, string> = { decentraland: 'Decentraland events', secondlife: 'Second Life events' }

// ── Decentraland ────────────────────────────────────────────────────────────────────────────────────────────────────
export const DCL_EVENTS_URL = 'https://events.decentraland.org/api/events'

/**
 * Decentraland's listing: approved, not rejected or deleted. A recurring event is its next occurrence
 * (next_start_at / next_finish_at). "Go there" jumps to the parcel, or to the world by name.
 */
export function normaliseDecentraland(body: unknown): NormalEvent[] {
  const data = (body as { data?: unknown })?.data
  if (!Array.isArray(data)) return []
  const out: NormalEvent[] = []
  for (const e of data as Array<Record<string, unknown>>) {
    if (typeof e.id !== 'string' || e.approved !== true || e.rejected === true || e.deleted_at || e.deleted_by_user || e.deleted_by_admin) continue
    const startsAt = dateOrNull(e.next_start_at) ?? dateOrNull(e.start_at)
    if (!startsAt) continue
    const endsAt = dateOrNull(e.next_finish_at) ?? dateOrNull(e.finish_at)
    const world = e.world === true && typeof e.server === 'string' && e.server ? e.server : null
    const coords = Number.isInteger(e.x) && Number.isInteger(e.y) ? `${e.x},${e.y}` : null
    out.push({
      externalId: e.id,
      title: clip(e.name, MAX_TEXT.title) || 'Untitled event',
      description: clip(e.description, MAX_TEXT.description),
      startsAt,
      endsAt,
      imageUrl: httpsOrNull(e.image),
      location: world ?? (typeof e.scene_name === 'string' && e.scene_name ? `${clip(e.scene_name, 100)} (${coords ?? '?'})` : coords),
      url: httpsOrNull(e.url) ?? (coords ? `https://decentraland.org/jump/?position=${encodeURIComponent(coords)}` : null),
      organiser: clip(e.user_name, 100) || null,
      categories: Array.isArray(e.categories) ? e.categories.filter((c): c is string => typeof c === 'string').slice(0, 8) : [],
      attendees: typeof e.total_attendees === 'number' ? e.total_attendees : null,
    })
  }
  return out
}

// ── Second Life ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** The public list secondlife.com/events loads, one day at a time (no sign-in). Times are SL time (US Pacific). */
export const SL_EVENTS_URL = 'https://secondlife.com/events/upcoming.php?lang=en-US&per_page=200&date='
export const SL_DAYS = 3
/** Until an event's details are read, it counts as an hour long (the list gives no lengths). */
const SL_LENGTH_MS = 3_600_000
/** Each event's details (picture, length, host, description), read once when Virvi first sees it. */
export const SL_DETAIL_URL = 'https://secondlife.com/events/embedEvent.php?id='
/** New events whose details are read per sync, one at a time: the first sync reads a few dozen, later ones a handful. */
export const SL_DETAILS_PER_SYNC = 40
const SL_CATEGORIES: Record<string, string> = {
  '18': 'Discussion', '19': 'Sports', '20': 'Live Music', '22': 'Commercial', '23': 'Nightlife/Entertainment', '24': 'Games/Contests',
  '25': 'Pageants', '26': 'Education', '27': 'Arts and Culture', '28': 'Charity/Support Groups', '29': 'Miscellaneous', '30': 'Live DJ', '31': 'Spirituality',
}
const entities = (s: string) => s.replace(/<[^>]*>/g, '').replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()

/** A region link (secondlife:///app/region/Name/x/y/z) as the https SLurl that opens it in the viewer. */
export function slurlOf(href: string): string | null {
  const m = /^secondlife:\/\/\/app\/region\/([^/"?#\\\s\x00-\x1f\x7f]+)\/(\d+)\/(\d+)\/(\d+)/.exec(href)
  if (!m || m[1] === '.' || m[1] === '..' || m[1].includes('..')) return null
  return `https://maps.secondlife.com/secondlife/${m[1]}/${m[2]}/${m[3]}/${m[4]}`
}

/** One day's list. `day` (YYYY-MM-DD, SL time) gives the year the rows leave out. */
export function parseSecondLife(html: string, day: string): NormalEvent[] {
  const [year, month, dayOfMonth] = day.split('-').map(Number)
  const out: NormalEvent[] = []
  const rows = html.split(/<tr\s+data-event-id=/).slice(1)
  for (const row of rows) {
    const id = /^"(\d+)"/.exec(row)?.[1]
    const when = /class="event_date">\s*(\d{2})\/(\d{2}) (\d{2}):(\d{2}) ([AP]M)/.exec(row)
    const title = /class="event-link"[^>]*>([\s\S]*?)<\/(?:a|td)>/.exec(row)?.[1]
    if (!id || !when || !title) continue
    const [, mm, dd, hh, min, ap] = when
    let h = Number(hh) % 12
    if (ap === 'PM') h += 12
    // The rows leave out the year: the one that puts the row nearest the day asked for (a December list's January rows)
    const at = (y: number) => zonedToUtc(`${y}-${mm}-${dd}`, `${String(h).padStart(2, '0')}:${min}`, 'America/Los_Angeles')
    const asked = Date.UTC(year, month - 1, dayOfMonth)
    const startsAt = [year - 1, year, year + 1].map(at).reduce((a, b) => (Math.abs(b.getTime() - asked) < Math.abs(a.getTime() - asked) ? b : a))
    if (Number.isNaN(startsAt.getTime())) continue
    const place = /<a href="(secondlife:[^"]+)">([\s\S]*?)<\/a>/.exec(row)
    const category = SL_CATEGORIES[/data-category-id="(\d+)"/.exec(row)?.[1] ?? '']
    out.push({
      externalId: id,
      title: clip(entities(title), MAX_TEXT.title) || 'Untitled event',
      description: '',
      startsAt,
      endsAt: new Date(startsAt.getTime() + SL_LENGTH_MS),
      imageUrl: null,
      location: place ? clip(entities(place[2]), MAX_TEXT.other) || null : null,
      url: (place && slurlOf(place[1])) ?? `https://secondlife.com/my/community/events/event.php?id=${id}`,
      organiser: null,
      categories: category ? [category] : [],
      attendees: null,
    })
  }
  return out
}

export interface SlDetails { imageUrl: string | null; lengthMs: number | null; organiser: string | null; description: string }

/** One event's detail fragment: its picture (Second Life's picture service only), length, host and description. */
export function parseSecondLifeDetail(html: string): SlDetails {
  const img = /<div class="event-image">\s*<img src="(https:\/\/picture-service\.secondlife\.com\/[0-9a-f-]{36}\/\d+x\d+\.jpg)"/.exec(html)?.[1] ?? null
  const quiet = /<div class="quiet">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? ''
  const len = /(?:(\d+)\s*hours?)?\s*(?:(\d+)\s*minutes?)?\s+at\s/.exec(entities(quiet).replace(/^\S+ \S+ [AP]M/, ''))
  const lengthMs = len && (len[1] || len[2]) ? (Number(len[1] ?? 0) * 60 + Number(len[2] ?? 0)) * 60_000 : null
  const host = /Hosted by\s*<a[^>]*>([\s\S]*?)<\/a>/.exec(quiet)?.[1]
  const desc = /<div class="event_desc">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? ''
  return {
    imageUrl: img,
    lengthMs: lengthMs && lengthMs > 0 && lengthMs <= 7 * 86_400_000 ? lengthMs : null,
    organiser: host ? clip(entities(host), 100) || null : null,
    description: clip(desc.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/[ \t]+/g, ' ').trim(), MAX_TEXT.description),
  }
}

/** The SL-time dates from today: Second Life's clock is US Pacific. */
export function slDays(now: Date, n = SL_DAYS): string[] {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' })
  return Array.from({ length: n }, (_, i) => fmt.format(new Date(now.getTime() + i * 86_400_000)))
}

// ── iCal ────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Lines unfolded (a line starting with a space or tab continues the one before). */
function unfold(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n')
}
const unescape = (v: string) => v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1')

/** A DTSTART/DTEND value: UTC (…Z), a TZID local time, a floating local time (read as UTC), or a date (all day). */
export function icalTime(value: string, params: Record<string, string>): Date | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim())
  if (!m) return null
  const [, y, mo, d, h, mi, s, z] = m
  const date = `${y}-${mo}-${d}`
  if (h === undefined) return new Date(`${date}T00:00:00Z`)
  const time = `${h}:${mi}`
  if (z) return new Date(`${date}T${time}:${s ?? '00'}Z`)
  const tz = params.TZID?.replace(/^"|"$/g, '')
  if (tz && isTimeZone(tz)) return zonedToUtc(date, time, tz)
  return new Date(`${date}T${time}:${s ?? '00'}Z`)
}

const MAX_ICAL_EVENTS = 10_000

/** VEVENTs of an iCal feed. Cancelled ones are left out; a repeating event keeps its first occurrence (DTSTART). */
export function parseIcal(text: string): NormalEvent[] {
  const lines = unfold(text)
  const out: NormalEvent[] = []
  let cur: Record<string, { value: string; params: Record<string, string> }> | null = null
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = Object.create(null); continue }
    if (line === 'END:VEVENT') {
      if (cur && out.length < MAX_ICAL_EVENTS) {
        const uid = cur.UID?.value
        const startsAt = cur.DTSTART ? icalTime(cur.DTSTART.value, cur.DTSTART.params) : null
        if (uid && startsAt && cur.STATUS?.value.toUpperCase() !== 'CANCELLED') {
          out.push({
            externalId: uid.slice(0, 300),
            title: clip(unescape(cur.SUMMARY?.value ?? ''), MAX_TEXT.title) || 'Untitled event',
            description: clip(unescape(cur.DESCRIPTION?.value ?? ''), MAX_TEXT.description),
            startsAt,
            endsAt: cur.DTEND ? icalTime(cur.DTEND.value, cur.DTEND.params) : null,
            imageUrl: httpsOrNull(cur.IMAGE?.value ?? cur.ATTACH?.value),
            location: clip(unescape(cur.LOCATION?.value ?? ''), MAX_TEXT.other) || null,
            url: httpsOrNull(cur.URL?.value),
            organiser: clip((cur.ORGANIZER?.params.CN ?? '').replace(/^"|"$/g, ''), 100) || null,
            categories: (cur.CATEGORIES?.value ?? '').split(',').map((c) => unescape(c).trim()).filter(Boolean).slice(0, 8),
            attendees: null,
          })
        }
      }
      cur = null
      continue
    }
    if (!cur) continue
    const colon = line.indexOf(':')
    if (colon < 0) continue
    const [name, ...rawParams] = line.slice(0, colon).split(';')
    const params: Record<string, string> = Object.create(null)
    for (const p of rawParams) {
      const i = p.indexOf('=')
      if (i > 0) params[p.slice(0, i).toUpperCase()] = p.slice(i + 1)
    }
    cur[name.toUpperCase()] = { value: line.slice(colon + 1), params }
  }
  return out
}

// ── Fetching (replaced in tests) ────────────────────────────────────────────────────────────────────────────────────
const agent = guardedAgent()
/** Text from a public https URL, no redirects, up to `max` bytes, 10 s. Throws with a short reason. */
export async function fetchPublicText(url: string, max = 2_000_000): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10_000)
  try {
    await assertPublicHttpUrl(url)
    const res = await undiciFetch(url, { signal: controller.signal, redirect: 'manual', dispatcher: agent, headers: { accept: 'text/calendar, application/json, */*', 'user-agent': 'Virvi events (https://virvi.io)' } })
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => {})
      throw new Error(`HTTP ${res.status}`)
    }
    const lenHeader = res.headers.get('content-length')
    if (lenHeader !== null) {
      const declared = Number(lenHeader.trim())
      if (Number.isFinite(declared) && declared > max) {
        await res.body.cancel().catch(() => {})
        throw new Error('too large')
      }
    }
    const reader = res.body.getReader()
    const chunks: Buffer[] = []
    let size = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > max) {
        await reader.cancel().catch(() => {})
        throw new Error('too large')
      }
      chunks.push(Buffer.from(value))
    }
    return Buffer.concat(chunks).toString('utf8')
  } finally {
    clearTimeout(timer)
  }
}
export type TextFetch = (url: string) => Promise<string>
let fetchText: TextFetch = fetchPublicText
/** Test hook. */
export function setEventFetch(f: TextFetch | null): void {
  fetchText = f ?? fetchPublicText
}

export async function listDecentraland(): Promise<NormalEvent[]> {
  return normaliseDecentraland(JSON.parse(await fetchText(DCL_EVENTS_URL)))
}

/**
 * The next days' events. `known` is the details already read for events Virvi has (by Second Life's id): those are
 * reused, and up to SL_DETAILS_PER_SYNC new ones are read. A detail that fails to load leaves the event as the list has it.
 */
export async function listSecondLife(now = new Date(), known: Map<string, SlDetails> = new Map()): Promise<NormalEvent[]> {
  const seen = new Map<string, NormalEvent>()
  for (const day of slDays(now)) {
    const html = await fetchText(SL_EVENTS_URL + day)
    if (!/event_date|event-results/.test(html)) throw new Error('not the events list')
    for (const e of parseSecondLife(html, day)) seen.set(e.externalId, e)
  }
  let reads = 0
  for (const e of seen.values()) {
    let d = known.get(e.externalId)
    if (!d && reads < SL_DETAILS_PER_SYNC) {
      reads++
      d = await fetchText(SL_DETAIL_URL + e.externalId).then(parseSecondLifeDetail).catch(() => undefined)
    }
    if (!d) continue
    e.imageUrl = d.imageUrl
    e.organiser = d.organiser
    e.description = d.description
    if (d.lengthMs) e.endsAt = new Date(e.startsAt.getTime() + d.lengthMs)
  }
  return [...seen.values()]
}

export async function listIcal(url: string): Promise<NormalEvent[]> {
  const text = await fetchText(url)
  if (!/BEGIN:VCALENDAR/.test(text)) throw new Error('not an iCal feed')
  return parseIcal(text)
}
