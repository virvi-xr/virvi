/**
 * Venue API errors in the reader's language (LIV-340). The server answers in English; this maps the messages a renter,
 * crew member or venue owner can meet to message keys. A message this build doesn't know is shown as the server sent it.
 */
import type { MessageKey } from '@/lib/i18n/messages'

const ERROR_KEYS: Record<string, MessageKey> = {
  'That time overlaps another booking at this venue': 'cities.valOverlap',
  'Booking must start in the future': 'cities.valStartPast',
  'Booking has already ended': 'cities.valEnded',
  'endsAt must be after startsAt': 'cities.valEndBeforeStart',
  'title is required': 'cities.valNeedTitle',
  'startsAt must be an ISO date': 'cities.valInvalidTimes',
  'endsAt must be an ISO date': 'cities.valInvalidTimes',
  'timezone must be a valid timezone name': 'cities.errTimezone',
  'Verify your account to book a venue': 'cities.errVerify',
  'Venue not found': 'cities.errVenueGone',
  'Booking not found': 'cities.errBookingGone',
  Forbidden: 'cities.errForbidden',
  forbidden: 'cities.errForbidden',
  'That wallet already has access to this booking': 'crew.errAlready',
  'You cannot manage crew for this booking': 'crew.errNotAllowed',
  'Only the host can change the host': 'crew.errNotAllowed',
  'Grant has been revoked': 'crew.errGone',
  'Grant not found': 'crew.errGone',
  'Cancel the booking to remove the host': 'crew.errHost',
  'walletAddress must be 0x followed by 40 hex characters': 'crew.walletInvalid',
}

export interface VenueErrorMessage {
  key: MessageKey
  params?: Record<string, string | number>
}

/** The message key (and its values) for a venue API error message; null when this build doesn't know the message. */
export function venueErrorMessage(message: unknown): VenueErrorMessage | null {
  if (typeof message !== 'string') return null
  if (Object.hasOwn(ERROR_KEYS, message)) return { key: ERROR_KEYS[message] }
  const hours = /^Bookings at this venue must be (\d+(?:\.\d+)?)–(\d+(?:\.\d+)?) hours$/.exec(message)
  if (hours) return { key: 'cities.valDuration', params: { min: Number(hours[1]), max: Number(hours[2]) } }
  if (/^Booking is (already )?(pending|confirmed|live|ended|canceled)$/.test(message)) return { key: 'cities.errBookingClosed' }
  return null
}

type Translate = (key: MessageKey, params?: Record<string, string | number>) => string

/** What to show for a failed venue API call: the translated message, else the server's own words, else the fallback. */
export function venueErrorText(err: unknown, t: Translate, fallback: MessageKey): string {
  const e = err as { body?: { error?: unknown }; message?: unknown } | null
  const raw = e?.body?.error ?? e?.message
  const known = venueErrorMessage(raw)
  if (known) return t(known.key, known.params)
  return typeof raw === 'string' && raw ? raw : t(fallback)
}
