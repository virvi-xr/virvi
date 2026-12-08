import { describe, expect, it } from 'vitest'
import {
  EVENT_SUBMIT_DRAFT_KEY,
  addHoursLocal,
  clearEventSubmitDraft,
  loadEventSubmitDraft,
  saveEventSubmitDraft,
  timezoneOptions,
} from './event-draft'

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v) },
    removeItem: (k: string) => { map.delete(k) },
  }
}

describe('event-draft helpers (LIV-292)', () => {
  it('adds hours cleanly to a datetime-local string', () => {
    expect(addHoursLocal('2026-12-10T18:30', 2)).toBe('2026-12-10T20:30')
    expect(addHoursLocal('2026-12-10T23:00', 2)).toBe('2026-12-11T01:00')
    expect(addHoursLocal('')).toBe('')
    expect(addHoursLocal('not-a-date')).toBe('')
  })

  it('includes custom and UTC timezones without duplicates', () => {
    const opts = timezoneOptions('America/Phoenix')
    expect(opts[0]).toBe('America/Phoenix')
    expect(opts).toContain('UTC')
    expect(new Set(opts).size).toBe(opts.length)
  })

  it('round-trips a signed-out event submission draft and expires stale drafts', () => {
    const store = memoryStorage()
    const res = saveEventSubmitDraft(
      {
        name: 'Winter Open Mic',
        description: 'Live sets across worlds',
        startTime: '2026-12-15T20:00',
        endTime: '2026-12-15T22:00',
        timezone: 'America/New_York',
        listOnWhatsOn: true,
        locations: [
          {
            platformId: null,
            platformSlug: 'decentraland',
            platformName: 'Decentraland',
            accentColor: '#ff2d55',
            customPlatformName: null,
            label: 'Genesis Plaza',
            joinUrl: 'https://decentraland.org/play/?position=0,0',
            metadata: { kind: 'parcels', x: 0, y: 0 },
            isPrimary: true,
          },
        ],
        coverDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
      },
      store,
    )
    expect(res).toEqual({ saved: true, coverDropped: false })

    const loaded = loadEventSubmitDraft(store)
    expect(loaded).not.toBeNull()
    expect(loaded?.name).toBe('Winter Open Mic')
    expect(loaded?.locations).toHaveLength(1)
    expect(loaded?.coverDataUrl).toBe('data:image/jpeg;base64,/9j/4AAQ')

    // Expired after 2 hours
    expect(loadEventSubmitDraft(store, (loaded?.savedAt ?? 0) + 3 * 3_600_000)).toBeNull()
    expect(store.getItem(EVENT_SUBMIT_DRAFT_KEY)).toBeNull()
  })

  it('drops oversized cover data URLs safely while preserving form fields', () => {
    const store = memoryStorage()
    const huge = 'data:image/png;base64,' + 'A'.repeat(2_500_000)
    const res = saveEventSubmitDraft(
      {
        name: 'Big Cover Event',
        description: '',
        startTime: '',
        endTime: '',
        timezone: 'UTC',
        listOnWhatsOn: true,
        locations: [],
        coverDataUrl: huge,
      },
      store,
    )
    expect(res).toEqual({ saved: true, coverDropped: true })
    expect(loadEventSubmitDraft(store)?.coverDataUrl).toBeNull()
    clearEventSubmitDraft(store)
    expect(loadEventSubmitDraft(store)).toBeNull()
  })
})
