/**
 * Pure Virvi City rentable showcase & booking helpers (IA-6 / LIV-265).
 * Kept React-free so timezone-aware validation, overlap checks, and Studio handoff URLs test in Node.
 */
import type { VenueRules } from '@virvixr/shared'

export type ScenePlaceKind = 'dcl_world' | 'dcl_parcels' | 'hyperfy' | 'ar'

export interface SceneLivePlace {
  kind: ScenePlaceKind
  label: string
  detail: string | null
  url: string | null
}

export interface PublicBookedSlot {
  startsAt: string
  endsAt: string
  status: 'confirmed' | 'live'
}

export interface PublicVenue {
  id: string
  sceneId: string
  name: string
  slug: string
  description: string | null
  kind: 'permanent' | 'popup'
  timezone: string
  rules: VenueRules
  thumbnailUrl: string | null
  places: SceneLivePlace[]
  platforms: string[]
  upcomingBooked: PublicBookedSlot[]
}

export interface SceneVenueRecord {
  id: string
  sceneId: string
  name: string
  slug: string
  description: string | null
  kind: 'permanent' | 'popup'
  defaultPresetId: string
  timezone: string
  rules: VenueRules
  rentableElementIds: string[]
  isListed: boolean
}

export interface SceneVenueOverview {
  venue: SceneVenueRecord | null
  places: SceneLivePlace[]
  defaultPreset: { id: string; name: string } | null
  rentableCandidates: Array<{ id: string; name: string; type: 'video' | 'image' | 'sound' }>
  upcomingBookings: Array<{ id: string; title: string; startsAt: string; endsAt: string; status: string }>
  hasActiveBookings: boolean
}

/** Converts a venue name into a URL-safe lowercase link name (slug). */
export function slugifyVenueName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
}

/** Short human-readable platform label for a live scene place. */
export function placeKindLabel(kind: ScenePlaceKind): string {
  switch (kind) {
    case 'dcl_world':
      return 'Decentraland World'
    case 'dcl_parcels':
      return 'Genesis City'
    case 'hyperfy':
      return 'Hyperfy'
    case 'ar':
      return 'AR Space'
  }
}

export interface MyVenueBooking {
  id: string
  venueId: string
  title: string
  startsAt: string
  endsAt: string
  status: string
  role: string
  scopes: string[]
  /** The signed-in person's own grant on this booking. */
  grantId?: string
  venue?: {
    id: string
    sceneId: string
    name: string
    slug: string
    timezone: string
  }
}

/** Link from Design Studio finalized builds/emotes straight into Virvi City booking. */
export function showcaseCityHref(designName?: string): string {
  const clean = designName?.trim().slice(0, 100)
  if (!clean) return '/virvi-cities'
  return `/virvi-cities?${new URLSearchParams({ showcase: clean }).toString()}`
}

/** Read `?showcase=...&venue=...` on `/virvi-cities`. */
export function parseCityQuery(params: Pick<URLSearchParams, 'get'>): {
  showcaseName: string
  venueId: string
} {
  return {
    showcaseName: (params.get('showcase') ?? '').trim().slice(0, 100),
    venueId: (params.get('venue') ?? '').trim(),
  }
}

const BOOKING_STATUS_KEYS = {
  pending: 'cities.statusPending',
  confirmed: 'cities.statusConfirmed',
  live: 'cities.statusLive',
  ended: 'cities.statusEnded',
  canceled: 'cities.statusCanceled',
} as const

/** The message key for a booking status's label; null for a status this build doesn't know (show it as it is). */
export function bookingStatusKey(status: string): (typeof BOOKING_STATUS_KEYS)[keyof typeof BOOKING_STATUS_KEYS] | null {
  return Object.hasOwn(BOOKING_STATUS_KEYS, status) ? BOOKING_STATUS_KEYS[status as keyof typeof BOOKING_STATUS_KEYS] : null
}

/** A venue's public booking page: `/venues/<link name>/`. */
export function venuePageHref(slug: string): string {
  return `/venues/${encodeURIComponent(slug)}/`
}

/** The venue link name in a `/venues/<link name>/` path, lowercased; '' when there is none (or it is the export's `_` placeholder). */
export function venueSlugFromPath(pathname: string): string {
  const match = /^\/venues\/([^/]+)\/?$/.exec(pathname)
  if (!match) return ''
  let slug = match[1]
  try {
    slug = decodeURIComponent(slug)
  } catch {
    return ''
  }
  slug = slug.trim().toLowerCase()
  return /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/.test(slug) ? slug : ''
}

/** Format a Date as a local `YYYY-MM-DDTHH:MM` string for `<input type="datetime-local">`. */
export function toDateTimeLocal(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Suggest a default booking window starting at the next clean hour >= 2h from now. */
export function defaultBookingWindow(now = new Date(), minHours = 1): { startsAt: string; endsAt: string } {
  const start = new Date(now.getTime() + 2 * 3_600_000)
  start.setMinutes(0, 0, 0)
  if (start.getTime() <= now.getTime() + 3_600_000) start.setTime(start.getTime() + 3_600_000)
  const durationHours = Math.max(2, Math.ceil(minHours))
  const end = new Date(start.getTime() + durationHours * 3_600_000)
  return { startsAt: toDateTimeLocal(start), endsAt: toDateTimeLocal(end) }
}

/**
 * Validate a proposed booking window against venue rules and existing booked slots
 * (including setup lead, grace, and buffer minutes matching Postgres's exclusion range).
 */
export function validateBookingWindow(input: {
  title: string
  startsAtIso: string
  endsAtIso: string
  rules: VenueRules
  bookedSlots: PublicBookedSlot[]
  now?: Date
}): string | null {
  if (!input.title.trim()) return 'Add a title for your booking.'
  const startMs = Date.parse(input.startsAtIso)
  const endMs = Date.parse(input.endsAtIso)
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return 'Choose a valid start and end time.'
  if (endMs <= startMs) return 'End time must be after start time.'
  const nowMs = (input.now ?? new Date()).getTime()
  if (endMs <= nowMs) return 'That time slot has already ended.'
  if (startMs <= nowMs) return 'That start time has already passed.'

  const hours = (endMs - startMs) / 3_600_000
  if (hours < input.rules.minHours || hours > input.rules.maxHours) {
    return `Bookings here must be ${input.rules.minHours}–${input.rules.maxHours} hours.`
  }

  const leadPad = (input.rules.setupLeadMinutes + input.rules.bufferMinutes) * 60_000
  const tailPad = (input.rules.graceMinutes + input.rules.bufferMinutes) * 60_000
  const myFrom = startMs - leadPad
  const myTo = endMs + tailPad

  for (const slot of input.bookedSlots) {
    const slotFrom = Date.parse(slot.startsAt) - leadPad
    const slotTo = Date.parse(slot.endsAt) + tailPad
    if (!Number.isNaN(slotFrom) && !Number.isNaN(slotTo) && myFrom < slotTo && slotFrom < myTo) {
      return 'That window overlaps an existing booking (including setup and turnover buffer).'
    }
  }
  return null
}

/** Format a booked slot range cleanly in a target IANA timezone (falls back to browser local). */
export function formatSlotRange(startsAt: string, endsAt: string, timeZone?: string): string {
  const s = new Date(startsAt)
  const e = new Date(endsAt)
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return 'Scheduled'
  try {
    const dateFmt = new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
      ...(timeZone ? { timeZone } : {}),
    })
    const timeFmt = new Intl.DateTimeFormat(undefined, {
      timeStyle: 'short',
      ...(timeZone ? { timeZone } : {}),
    })
    return `${dateFmt.format(s)} – ${timeFmt.format(e)}`
  } catch {
    return `${s.toLocaleString()} – ${e.toLocaleTimeString()}`
  }
}
