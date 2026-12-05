import { describe, it, expect } from 'vitest'
import {
  formatHostVerificationLine,
  normalizeProofTargetInput,
  securityLevelShortLabel,
} from './proof-host-check'

describe('proof-host-check', () => {
  it('normalizes handles, @mentions, profile URLs, and identity URNs', () => {
    expect(normalizeProofTargetInput('  @dj-nova  ')).toBe('dj-nova')
    expect(normalizeProofTargetInput('alice')).toBe('alice')
    expect(normalizeProofTargetInput('https://virvi.io/proof/alice/')).toBe('alice')
    expect(normalizeProofTargetInput('https://virvi.io/proof/%40bob?ref=1')).toBe('bob')
    expect(normalizeProofTargetInput('urn:virvi:identity:11111111-2222-4333-8444-555555555555')).toBe(
      'urn:virvi:identity:11111111-2222-4333-8444-555555555555',
    )
    expect(normalizeProofTargetInput('   ')).toBe('')
  })

  it('formats concise audit lines with cryptographic security tier', () => {
    expect(securityLevelShortLabel('hybrid_pq')).toBe('Hybrid Post-Quantum v2')
    expect(securityLevelShortLabel('pq_only')).toBe('Post-Quantum v2')
    expect(securityLevelShortLabel('classical')).toBe('Classical WebAuthn v1')

    expect(
      formatHostVerificationLine({
        handle: 'dj-nova',
        urn: 'urn:virvi:identity:11111111-2222-4333-8444-555555555555',
        displayName: 'DJ Nova',
        overallStatus: 'valid',
        securityLevel: 'hybrid_pq',
        verifiedAt: '2026-12-05T18:00:00.000Z',
      }),
    ).toBe('Verified DJ Nova (@dj-nova) via Hybrid Post-Quantum v2 (urn:virvi:identity:11111111-2222-4333-8444-555555555555)')
  })
})
