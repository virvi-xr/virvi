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
