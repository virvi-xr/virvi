import { describe, expect, it } from 'vitest'
import { dclChangedSummary, dclListingLine, dclModerationNotice, dclPublishedLine, dclSignedHeaders, dclSignedPatchHeaders } from './dcl-events'

describe('publishing to Decentraland (LIV-90)', () => {
  it('signs method, path, timestamp and metadata, and lays the chain out as headers', () => {
    let signed = ''
    const h = dclSignedHeaders((payload) => { signed = payload; return [{ type: 'SIGNER', payload: '0xabc' }, { type: 'ECDSA_SIGNED_ENTITY', payload }] }, 1700000000000)
    expect(signed).toBe('post:/api/events:1700000000000:{}')
    expect(h).toEqual({
      'x-identity-timestamp': '1700000000000', 'x-identity-metadata': '{}',
      'x-identity-auth-chain-0': JSON.stringify({ type: 'SIGNER', payload: '0xabc' }),
      'x-identity-auth-chain-1': JSON.stringify({ type: 'ECDSA_SIGNED_ENTITY', payload: signed }),
    })

    let patchSigned = ''
    dclSignedPatchHeaders('11111111-2222-3333-4444-555555555555', (payload) => { patchSigned = payload; return [{ type: 'SIGNER', payload: '0xabc' }] }, 1700000000000)
    expect(patchSigned).toBe('patch:/api/events/11111111-2222-3333-4444-555555555555:1700000000000:{}')
  })
  it('describes the listing, where it stands, and update moderation notices', () => {
    expect(dclListingLine({ listing: { name: 'x', start_at: '2026-12-05T20:00:00Z', duration: 2 * 3_600_000, x: 52, y: -20 }, where: '52,-20', problems: [], published: null }, 'en-US', 'UTC')).toBe('Sat, Dec 5, 20:00 for 2 h, at 52,-20')
    expect(dclListingLine({ listing: { name: 'x', start_at: '2026-12-05T20:00:00Z', duration: 90 * 60_000, x: 0, y: 0, world: true, server: 'v.dcl.eth' }, where: 'v.dcl.eth', problems: [], published: null }, 'en-US', 'UTC')).toBe('Sat, Dec 5, 20:00 for 1 h 30 min, at v.dcl.eth')
    expect(dclPublishedLine({ externalId: 'a', status: 'pending', url: null })).toMatch(/waiting for its moderators/)
    expect(dclPublishedLine({ externalId: 'a', status: 'active', url: null })).toBe("Listed on Decentraland's events calendar.")
    expect(dclChangedSummary({ changedFields: [], needsModeration: false, problems: [] })).toBeNull()
    expect(dclChangedSummary({ changedFields: ['name', 'time'], needsModeration: true, problems: [] })).toBe('Changed since publishing: name, time.')
    expect(dclModerationNotice({ changedFields: ['time'], needsModeration: false, problems: [] })).toMatch(/keep your Decentraland approval/)
    expect(dclModerationNotice({ changedFields: ['name'], needsModeration: true, problems: [] })).toMatch(/review this again/)
  })
})
