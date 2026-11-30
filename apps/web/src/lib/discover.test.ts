import { describe, expect, it } from 'vitest'
import { discoverQuery, discoverWhen, platformLabel } from './discover'

describe('Discover (LIV-90)', () => {
  it('says when, builds the filter query and names platforms', () => {
    expect(discoverWhen({ startsAt: '2026-12-05T20:00:00Z', endsAt: null, live: false }, 'en-US', 'UTC')).toBe('Sat, Dec 5, 20:00')
    expect(discoverWhen({ startsAt: '2026-12-05T20:00:00Z', endsAt: '2026-12-05T23:30:00Z', live: true }, 'en-US', 'UTC')).toBe('Live now · until 23:30')
    expect(discoverQuery({ q: ' club ', platform: 'vrchat', live: true })).toBe('?q=club&platform=vrchat&live=true')
    expect(discoverQuery({ q: '', platform: '', live: false })).toBe('')
    expect(platformLabel('secondlife')).toBe('Second Life')
    expect(platformLabel('mystery')).toBe('Other')
  })
})

describe('linked listings (LIV-90 part 2)', () => {
  it('says what changed', async () => {
    const { listingChangeLine } = await import('./discover')
    const base = { id: 'l', relation: 'mirrors' as const, listing: { id: 'x', platform: 'decentraland', title: 'Rush', startsAt: '2026-12-06T20:00:00Z', endsAt: null, url: null, location: null, status: 'active' as const } }
    expect(listingChangeLine({ ...base, changed: { times: false, cancelled: false, wasStartsAt: '2026-12-06T20:00:00Z', wasEndsAt: null } })).toBeNull()
    expect(listingChangeLine({ ...base, changed: { times: true, cancelled: false, wasStartsAt: '2026-12-05T20:00:00Z', wasEndsAt: null } }, 'en-US', 'UTC'))
      .toBe("It moved on Decentraland: now Sun, Dec 6, 20:00 (was Sat, Dec 5, 20:00). Your event hasn't changed.")
    expect(listingChangeLine({ ...base, changed: { times: false, cancelled: true, wasStartsAt: '', wasEndsAt: null } })).toBe("This event was cancelled on Decentraland. Your event hasn't changed.")
  })
})

describe('platform filter and empty states', () => {
  it('offers only platforms with events, keeping the chosen one', async () => {
    const { platformOptions } = await import('./discover')
    expect(platformOptions({ decentraland: 3, secondlife: 2 }, '').map((o) => o.value)).toEqual(['decentraland', 'secondlife'])
    expect(platformOptions({ decentraland: 3 }, 'vrchat').map((o) => o.value)).toEqual(['decentraland', 'vrchat'])
    expect(platformOptions(undefined, '')).toEqual([])
  })
  it('says how to see more', async () => {
    const { discoverEmpty } = await import('./discover')
    expect(discoverEmpty({ q: '', platform: 'vrchat', live: false }).body).toMatch(/VRChat group's calendar link/)
    expect(discoverEmpty({ q: 'jazz', platform: '', live: false }).title).toBe('No events match')
    expect(discoverEmpty({ q: '', platform: '', live: true }).title).toBe('Nothing live right now')
    expect(discoverEmpty({ q: '', platform: 'secondlife', live: false }).title).toBe('No Second Life events coming up')
  })
})
