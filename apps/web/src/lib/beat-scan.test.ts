import { describe, it, expect } from 'vitest'
import { scanOutcome } from './beat-scan'

describe('scan attendees wording (LIV-181)', () => {
  it('says what happened, plainly', () => {
    expect(scanOutcome({ result: 'claimed', wallet: '0x12ab…9f3e' }, null)).toMatchObject({ tone: 'ok', title: 'Claimed', detail: 'Their BEAT is on its way to 0x12ab…9f3e.' })
    expect(scanOutcome(null, { code: 'already_claimed' }).tone).toBe('warn')
    expect(scanOutcome(null, { code: 'all_claimed' }).title).toBe('Sold out')
    expect(scanOutcome(null, { code: 'lost' }).title).toBe('No connection')
    expect(scanOutcome({ result: 'claimed', wallet: null, waiting: true }, null).detail).toMatch(/until they link a wallet/)
    expect(scanOutcome(null, { code: 'pass_expired' }).tone).toBe('warn')
    expect(scanOutcome({ result: 'claimed', wallet: '0x12ab…9f3e', name: 'steve.eth' }, null).detail).toBe('Their BEAT is on its way to steve.eth (0x12ab…9f3e).')
    expect(scanOutcome(null, { code: 'name_not_found', message: 'nobody.eth does not point to a wallet.' })).toMatchObject({ tone: 'bad', title: 'Name not found', detail: 'nobody.eth does not point to a wallet.' })
    expect(scanOutcome(null, { code: 'ens_unavailable' }).title).toBe("Couldn't look up that name")
    expect(scanOutcome(null, { code: 'weird', message: 'Server says no' }).detail).toBe('Server says no')
  })
})
