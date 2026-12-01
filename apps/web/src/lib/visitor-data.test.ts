import { describe, it, expect } from 'vitest'
import { deletedSummary } from './visitor-data'

describe('visitor data deletion (LIV-36)', () => {
  it('says what went, or that there was nothing', () => {
    expect(deletedSummary({ sessions: 3, events: 1, positions: 40, raffleEntries: 0, beatClaims: 1, adViews: 2 })).toBe('Deleted 3 visits, 1 recorded action, 1 BEAT claim, 2 ad views.')
    expect(deletedSummary({ sessions: 0 })).toBe('There was nothing to delete.')
  })
})
