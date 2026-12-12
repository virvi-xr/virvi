import { describe, expect, it } from 'vitest'
import { DEFAULT_VENUE_RULES } from '@virvixr/shared'
import { translate } from '@/lib/i18n/messages'
import {
  bookingStatusKey,
  defaultBookingWindow,
  formatSlotRange,
  parseCityQuery,
  showcaseCityHref,
  validateBookingWindow,
  venuePageHref,
  venueSlugFromPath,
} from './virvi-city'

const now = new Date('2026-12-02T12:00:00Z')
const H = 3_600_000

describe('Virvi City showcase & booking helpers (IA-6 / LIV-265)', () => {
  it('round-trips Design Studio showcase handoff query params', () => {
    expect(showcaseCityHref('')).toBe('/virvi-cities')
    const href = showcaseCityHref('  Neon Tower  ')
    expect(href).toBe('/virvi-cities?showcase=Neon+Tower')
    expect(parseCityQuery(new URLSearchParams(href.split('?')[1]))).toEqual({
      showcaseName: 'Neon Tower',
      venueId: '',
    })
    expect(parseCityQuery(new URLSearchParams('venue=v-123&showcase=Art'))).toEqual({
      showcaseName: 'Art',
      venueId: 'v-123',
    })
  })

  it('suggests a valid default booking window honoring minHours', () => {
    const win = defaultBookingWindow(now, 3)
    const diffH = (Date.parse(win.endsAt) - Date.parse(win.startsAt)) / H
    expect(diffH).toBe(3)
  })

  it('validates duration rules and detects buffer-padded overlaps', () => {
    const existing = [
      {
        startsAt: new Date(now.getTime() + 10 * H).toISOString(),
        endsAt: new Date(now.getTime() + 12 * H).toISOString(),
        status: 'confirmed' as const,
      },
    ]

    // Valid non-overlapping slot
    expect(
      validateBookingWindow({
        title: 'Opening Night',
        startsAtIso: new Date(now.getTime() + 2 * H).toISOString(),
        endsAtIso: new Date(now.getTime() + 4 * H).toISOString(),
        rules: DEFAULT_VENUE_RULES,
        bookedSlots: existing,
        now,
      }),
    ).toBeNull()

    // Missing title
    expect(
      validateBookingWindow({
        title: '   ',
        startsAtIso: new Date(now.getTime() + 2 * H).toISOString(),
        endsAtIso: new Date(now.getTime() + 4 * H).toISOString(),
        rules: DEFAULT_VENUE_RULES,
        bookedSlots: [],
        now,
      }),
    ).toContain('title')

    // Too short
    expect(
      validateBookingWindow({
        title: 'Quick',
        startsAtIso: new Date(now.getTime() + 2 * H).toISOString(),
        endsAtIso: new Date(now.getTime() + 2.5 * H).toISOString(),
        rules: DEFAULT_VENUE_RULES,
        bookedSlots: [],
        now,
      }),
    ).toContain('1–12 hours')

    // Overlaps existing booking's setup/buffer window (ends at +9.5h while existing starts at +10h with 60m setup + 15m buffer)
    expect(
      validateBookingWindow({
        title: 'Too Close',
        startsAtIso: new Date(now.getTime() + 7.5 * H).toISOString(),
        endsAtIso: new Date(now.getTime() + 9.5 * H).toISOString(),
        rules: DEFAULT_VENUE_RULES,
        bookedSlots: existing,
        now,
      }),
    ).toContain('overlaps')
  })

  it('formats slot ranges with an explicit timezone', () => {
    const label = formatSlotRange('2026-12-03T18:00:00Z', '2026-12-03T20:00:00Z', 'UTC')
    expect(label).toContain('–')
  })
})

describe("a venue's public booking page link", () => {
  it('builds /venues/<link name>/ and reads the link name back', () => {
    expect(venuePageHref('neon-hall')).toBe('/venues/neon-hall/')
    expect(venueSlugFromPath(venuePageHref('neon-hall'))).toBe('neon-hall')
    expect(venueSlugFromPath('/venues/neon-hall')).toBe('neon-hall')
  })
  it('lowercases a link name typed in capitals', () => {
    expect(venueSlugFromPath('/venues/Neon-Hall/')).toBe('neon-hall')
  })
  it('finds no link name in the exported placeholder page, other paths or bad names', () => {
    for (const path of ['/venues/_/', '/venues/', '/venues', '/cities/', '/venues/a/b/', '/venues/-bad-/', '/venues/has%20space/', '/venues/%E0%A4%A/']) {
      expect(venueSlugFromPath(path), path).toBe('')
    }
  })
})

describe('booking fixes', () => {
  it('refuses a booking that has already started but not ended (LIV-337)', () => {
    expect(validateBookingWindow({
      title: 'Late',
      startsAtIso: new Date(now.getTime() - H).toISOString(),
      endsAtIso: new Date(now.getTime() + 2 * H).toISOString(),
      rules: DEFAULT_VENUE_RULES,
      bookedSlots: [],
      now,
    })).toBe('That start time has already passed.')
  })
  it('gives every booking status a label key, and none for an unknown status (LIV-340)', () => {
    for (const status of ['pending', 'confirmed', 'live', 'ended', 'canceled']) {
      expect(translate('en', bookingStatusKey(status)!), status).not.toBe('')
    }
    expect(translate('en', bookingStatusKey('canceled')!)).toBe('Canceled')
    expect(bookingStatusKey('toString')).toBeNull()
    expect(bookingStatusKey('archived')).toBeNull()
  })
})
