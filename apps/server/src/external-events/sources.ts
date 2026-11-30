import { fetch as undiciFetch } from 'undici'
import { assertPublicHttpUrl } from '../net/public-url.js'
import { guardedAgent } from '../net/public-agent.js'
import { isTimeZone, zonedToUtc } from '../scenes/schedule-time.js'

/**
 * Event sources for Discover (LIV-90): each lists upcoming events, normalised. Decentraland's public events API, and any
 * iCal (.ics) feed. Pure parsing is exported for tests; fetching goes through hooks the tests replace.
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
const httpsOrNull = (s: unknown): string | null => (typeof s === 'string' && /^https:\/\/\S+$/.test(s.trim()) ? s.trim().slice(0, 1000) : null)
const dateOrNull = (s: unknown): Date | null => {
  if (typeof s !== 'string') return null
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d
}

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

/** VEVENTs of an iCal feed. Cancelled ones are left out; a repeating event keeps its first occurrence (DTSTART). */
export function parseIcal(text: string): NormalEvent[] {
  const lines = unfold(text)
  const out: NormalEvent[] = []
  let cur: Record<string, { value: string; params: Record<string, string> }> | null = null
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue }
    if (line === 'END:VEVENT') {
      if (cur) {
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
    const params = Object.fromEntries(rawParams.map((p) => { const i = p.indexOf('='); return [p.slice(0, i).toUpperCase(), p.slice(i + 1)] }))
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

export async function listIcal(url: string): Promise<NormalEvent[]> {
  const text = await fetchText(url)
  if (!/BEGIN:VCALENDAR/.test(text)) throw new Error('not an iCal feed')
  return parseIcal(text)
}
