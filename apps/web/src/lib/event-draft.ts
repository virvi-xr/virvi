/**
 * Helpers for Create Event & Public Event Submission drafts (LIV-292):
 * - Browser-default local IANA timezone + curated common timezone options
 * - Auto-filling end time (+2 hours) from a `datetime-local` input
 * - Saving/restoring a signed-out event draft across `/signin` in sessionStorage
 */
import type { ExplicitLocationDraft, MetaversePlatformCategory } from './event-locations'

export const EVENT_SUBMIT_DRAFT_KEY = 'virvi.eventSubmitDraft.v1'
const MAX_COVER_DATA_URL_CHARS = 2_400_000 // ~1.8 MB image safe for sessionStorage

export const COMMON_TIMEZONES: readonly string[] = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Anchorage',
  'Pacific/Honolulu',
  'America/Toronto',
  'America/Sao_Paulo',
  'America/Argentina/Buenos_Aires',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Europe/Madrid',
  'Europe/Amsterdam',
  'Europe/Stockholm',
  'Europe/Athens',
  'Africa/Johannesburg',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Bangkok',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Asia/Seoul',
  'Australia/Sydney',
  'Pacific/Auckland',
]

export function defaultLocalTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (tz && typeof tz === 'string' && tz.length <= 100) return tz
  } catch {
    // Fallback below
  }
  return 'UTC'
}

export function timezoneOptions(current?: string): string[] {
  const local = defaultLocalTimezone()
  const out: string[] = []
  const push = (tz: string | undefined) => {
    if (!tz) return
    if (!out.includes(tz)) out.push(tz)
  }
  push(current)
  push(local)
  for (const tz of COMMON_TIMEZONES) push(tz)
  return out
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/** Adds `hours` to a `YYYY-MM-DDTHH:mm` local input string and returns the same format, or '' if invalid. */
export function addHoursLocal(datetimeLocal: string, hours = 2): string {
  if (!datetimeLocal) return ''
  const d = new Date(datetimeLocal)
  if (Number.isNaN(d.getTime())) return ''
  d.setTime(d.getTime() + hours * 3_600_000)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export interface PendingCustomPlatform {
  name: string
  homepageUrl: string
  category: MetaversePlatformCategory
  joinHint: string
}

export interface EventSubmitDraft {
  name: string
  description: string
  startTime: string
  endTime: string
  timezone: string
  listOnWhatsOn: boolean
  locations: ExplicitLocationDraft[]
  /** Cropped 2:1 cover image data URL when uploaded before signing in. */
  coverDataUrl?: string | null
  /** Optional custom worlds the signed-out visitor added before creating an account. */
  pendingPlatforms?: PendingCustomPlatform[]
  savedAt: number
}

const DRAFT_TTL_MS = 2 * 3_600_000

export function saveEventSubmitDraft(
  draft: Omit<EventSubmitDraft, 'savedAt'>,
  storage: Pick<Storage, 'setItem'> | null = typeof window !== 'undefined' ? window.sessionStorage : null,
): { saved: boolean; coverDropped: boolean } {
  if (!storage) return { saved: false, coverDropped: false }
  let coverDataUrl = draft.coverDataUrl ?? null
  let coverDropped = false
  if (coverDataUrl && coverDataUrl.length > MAX_COVER_DATA_URL_CHARS) {
    coverDataUrl = null
    coverDropped = true
  }
  const payload: EventSubmitDraft = { ...draft, coverDataUrl, savedAt: Date.now() }
  try {
    storage.setItem(EVENT_SUBMIT_DRAFT_KEY, JSON.stringify(payload))
    return { saved: true, coverDropped }
  } catch {
    // Retry without the cover image if sessionStorage quota was tight
    if (coverDataUrl) {
      try {
        storage.setItem(EVENT_SUBMIT_DRAFT_KEY, JSON.stringify({ ...payload, coverDataUrl: null }))
        return { saved: true, coverDropped: true }
      } catch {
        return { saved: false, coverDropped: true }
      }
    }
    return { saved: false, coverDropped }
  }
}

export function loadEventSubmitDraft(
  storage: Pick<Storage, 'getItem' | 'removeItem'> | null = typeof window !== 'undefined' ? window.sessionStorage : null,
  now = Date.now(),
): EventSubmitDraft | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(EVENT_SUBMIT_DRAFT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<EventSubmitDraft>
    if (!parsed || typeof parsed.savedAt !== 'number' || now - parsed.savedAt > DRAFT_TTL_MS) {
      storage.removeItem(EVENT_SUBMIT_DRAFT_KEY)
      return null
    }
    return {
      name: typeof parsed.name === 'string' ? parsed.name : '',
      description: typeof parsed.description === 'string' ? parsed.description : '',
      startTime: typeof parsed.startTime === 'string' ? parsed.startTime : '',
      endTime: typeof parsed.endTime === 'string' ? parsed.endTime : '',
      timezone: typeof parsed.timezone === 'string' && parsed.timezone ? parsed.timezone : defaultLocalTimezone(),
      listOnWhatsOn: parsed.listOnWhatsOn !== false,
      locations: Array.isArray(parsed.locations) ? parsed.locations : [],
      coverDataUrl: typeof parsed.coverDataUrl === 'string' ? parsed.coverDataUrl : null,
      pendingPlatforms: Array.isArray(parsed.pendingPlatforms) ? parsed.pendingPlatforms : [],
      savedAt: parsed.savedAt,
    }
  } catch {
    return null
  }
}

export function clearEventSubmitDraft(
  storage: Pick<Storage, 'removeItem'> | null = typeof window !== 'undefined' ? window.sessionStorage : null,
): void {
  if (!storage) return
  try {
    storage.removeItem(EVENT_SUBMIT_DRAFT_KEY)
  } catch {
    // ignore
  }
}
