import { describe, it, expect } from 'vitest'
import type { ManagedProofIdentity } from './proof'
import { evaluateIdentityHardening } from './proof-hardening'

function makeIdentity(overrides: Partial<ManagedProofIdentity> = {}): ManagedProofIdentity {
  return {
    id: 'id-1',
    urn: 'urn:virvi:identity:11111111-2222-4333-8444-555555555555',
    handle: 'alice',
    displayName: 'Alice',
    bio: '',
    avatarUrl: null,
    genesisFingerprint: 'a'.repeat(96),
    shortGenesisFingerprint: 'aaaa…aaaa',
    status: 'active',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    credentials: [
      {
        id: 'c1',
        reference: 'cred_c1',
        label: 'MacBook Touch ID',
        kind: 'webauthn',
        algorithm: 'ES256',
        publicKeyCose: '',
        publicKeyJwk: null,
        keyFingerprint: 'b'.repeat(96),
        shortKeyFingerprint: 'bbbb…bbbb',
        aaguid: '00000000-0000-0000-0000-000000000000',
        backupEligible: true,
        backupState: true,
        storageClass: 'synced',
        attestationType: 'none',
        transports: ['internal'],
        status: 'active',
        isGenesis: true,
        authorizedByCredentialId: null,
        revokedAt: null,
        revokeReason: null,
        revokedByCredentialId: null,
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ],
    bindings: [],
    recoveryMethods: [],
    continuityLog: [],
    chainIntegrity: { valid: true, checkedCount: 1, brokenAtSeq: null },
    factorIndependence: {
      independentFactorCount: 1,
      activeCredentialCount: 1,
      activeRecoveryMethodCount: 0,
      deviceBoundCredentialCount: 0,
      syncedCredentialCount: 1,
      hasDeviceBoundKey: false,
      hasOfflineRecoveryKit: false,
      canEnableMultiFactor: false,
      collapsedSyncedWarning: null,
      bootstrapRecommendation: null,
      buckets: [],
    },
    ...overrides,
  }
}

describe('Virvi Proof 5-stage hardening coach evaluator', () => {
  it('starts at Stage 1 (Getting Started) recommending account linking for a brand-new identity', () => {
    const res = evaluateIdentityHardening(makeIdentity())
    expect(res.stage).toBe(1)
    expect(res.stageLabel).toBe('Getting Started')
    expect(res.completedCoreCount).toBe(0)
    expect(res.nextStep?.id).toBe('accounts')
    expect(res.nextStep?.targetTab).toBe('accounts')
  })

  it('progresses sequentially through recovery phrase, 2nd independent factor, and Post-Quantum', () => {
    const withBinding = makeIdentity({
      bindings: [
        {
          id: 'b1',
          kind: 'ethereum',
          externalId: '0x123',
          displayLabel: '0x123',
          status: 'active',
          verifiedAt: '2026-12-02T00:00:00.000Z',
          revokedAt: null,
          createdAt: '2026-12-02T00:00:00.000Z',
        } as unknown as NonNullable<ManagedProofIdentity['bindings']>[number],
      ],
    })
    const step2 = evaluateIdentityHardening(withBinding)
    expect(step2.completedCoreCount).toBe(1)
    expect(step2.stageLabel).toBe('Anchored')
    expect(step2.nextStep?.id).toBe('recovery_phrase')
    expect(step2.nextStep?.targetTab).toBe('recovery')

    const withRecoveryAndFactor = makeIdentity({
      ...withBinding,
      recoveryMethods: [
        {
          id: 'rm1',
          kind: 'offline_root_key',
          label: '24-Word Phrase',
          algorithm: 'Ed25519',
          publicKeyJwk: { kty: 'OKP', crv: 'Ed25519', x: 'abc' },
          pqAlgorithm: 'ML-DSA-87',
          pqPublicKey: 'pqabc',
          keyFingerprint: 'c'.repeat(96),
          shortKeyFingerprint: 'cccc…cccc',
          status: 'active',
          lastUsedAt: null,
          revokedAt: null,
          revokeReason: null,
          createdAt: '2026-12-03T00:00:00.000Z',
        },
      ],
      factorIndependence: {
        ...withBinding.factorIndependence!,
        independentFactorCount: 2,
        hasOfflineRecoveryKit: true,
        canEnableMultiFactor: true,
      },
    })
    const step4 = evaluateIdentityHardening(withRecoveryAndFactor)
    expect(step4.completedCoreCount).toBe(3)
    expect(step4.stageLabel).toBe('Multi-Factor')
    expect(step4.nextStep?.id).toBe('post_quantum')

    const hardened = makeIdentity({
      ...withRecoveryAndFactor,
      credentials: [
        ...withRecoveryAndFactor.credentials,
        {
          ...withRecoveryAndFactor.credentials[0],
          id: 'pq1',
          reference: 'pq_pq1',
          kind: 'pq_mldsa',
          algorithm: 'ML-DSA-65',
          label: 'ML-DSA-65 Key',
        },
      ],
    })
    const done = evaluateIdentityHardening(hardened)
    expect(done.stage).toBe(5)
    expect(done.stageLabel).toBe('Hardened Vault')
    expect(done.progressPct).toBe(100)
    expect(done.nextStep).toBeNull()
  })
})
