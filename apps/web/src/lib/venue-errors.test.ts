import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { venueErrorMessage, venueErrorText } from './venue-errors'
import { roleKey } from './venue-crew'

const t = (key: string, params?: Record<string, string | number>) => (params ? `${key}:${JSON.stringify(params)}` : key)

describe('venue API errors in the reader\'s language (LIV-340)', () => {
  it('maps the messages a renter or crew member can meet', () => {
    expect(venueErrorMessage('That time overlaps another booking at this venue')).toEqual({ key: 'cities.valOverlap' })
    expect(venueErrorMessage('Booking must start in the future')).toEqual({ key: 'cities.valStartPast' })
    expect(venueErrorMessage('Verify your account to book a venue')).toEqual({ key: 'cities.errVerify' })
    expect(venueErrorMessage('That wallet already has access to this booking')).toEqual({ key: 'crew.errAlready' })
    expect(venueErrorMessage('Booking is already canceled')).toEqual({ key: 'cities.errBookingClosed' })
    expect(venueErrorMessage('Booking is ended')).toEqual({ key: 'cities.errBookingClosed' })
  })

  it('carries the venue\'s hours into the duration message', () => {
    expect(venueErrorMessage('Bookings at this venue must be 1–6 hours')).toEqual({ key: 'cities.valDuration', params: { min: 1, max: 6 } })
  })

  it('does not know other messages, or inherited object keys', () => {
    expect(venueErrorMessage('Something new')).toBeNull()
    expect(venueErrorMessage('constructor')).toBeNull()
    expect(venueErrorMessage(undefined)).toBeNull()
  })

  it('shows the translation, else the server\'s words, else the fallback', () => {
    expect(venueErrorText({ body: { error: 'Booking must start in the future' } }, t as never, 'cities.bookingErrorFallback')).toBe('cities.valStartPast')
    expect(venueErrorText({ message: 'Something new' }, t as never, 'cities.bookingErrorFallback')).toBe('Something new')
    expect(venueErrorText(null, t as never, 'cities.bookingErrorFallback')).toBe('cities.bookingErrorFallback')
  })

  it('every mapped message is one the server still sends', () => {
    const server = join(__dirname, '../../../server/src')
    const sent = ['venues/service.ts', 'routes/venues.ts', 'routes/public-venues.ts'].map((f) => readFileSync(join(server, f), 'utf8')).join('\n')
    const source = readFileSync(join(__dirname, 'venue-errors.ts'), 'utf8')
    const table = source.slice(source.indexOf('const ERROR_KEYS'), source.indexOf('export interface'))
    const mapped = [...table.matchAll(/^  (?:'([^']+)'|(\w+)): '/gm)].map((m) => m[1] ?? m[2])
    expect(mapped.length).toBeGreaterThan(15)
    for (const message of mapped) {
      if (/^(startsAt|endsAt) must be an ISO date$/.test(message)) continue // built from a field name
      expect(sent, message).toContain(`'${message}'`)
    }
    expect(sent).toContain('must be an ISO date')
  })

  it('labels known roles and leaves unknown ones alone', () => {
    expect(roleKey('cohost')).toBe('crew.roleCohost')
    expect(roleKey('janitor')).toBeNull()
    expect(roleKey('toString')).toBeNull()
  })
})
