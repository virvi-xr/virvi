import { describe, expect, it } from 'vitest'
import { dclKeyLine, dclStreamLine, type DclStreamState } from './dcl-stream'

const NOW = Date.parse('2026-12-03T20:00:00Z')
const s = (over: Partial<DclStreamState>): DclStreamState => ({ known: true, live: true, liveSince: null, endsBy: null, keyEndsAt: null, lastReportAt: null, ...over })

describe("Decentraland stream status (LIV-245)", () => {
  it('says whether it is on, for how long and when Decentraland stops it', () => {
    expect(dclStreamLine(s({ liveSince: '2026-12-03T17:50:00Z', endsBy: '2026-12-03T21:50:00Z' }), NOW, 'en-GB', 'UTC')).toBe('Live for 2 h 10 min. Decentraland stops it at 21:50.')
    expect(dclStreamLine(s({ live: false }), NOW)).toMatch(/^Off/)
    expect(dclStreamLine(s({ live: null }), NOW)).toMatch(/nobody has been there/)
    expect(dclStreamLine(null, NOW)).toMatch(/nobody has been there/)
  })
  it('says when the key expires', () => {
    expect(dclKeyLine(s({ keyEndsAt: '2026-12-04T14:00:00Z' }), NOW, 'en-US', 'UTC')).toBe('Stream key expires Fri, Dec 4, 14:00.')
    expect(dclKeyLine(s({ keyEndsAt: '2026-12-02T14:00:00Z' }), NOW)).toMatch(/has expired/)
    expect(dclKeyLine(s({}), NOW)).toBeNull()
  })
})
