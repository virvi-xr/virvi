import { describe, it, expect } from 'vitest'
import {
  bytesToHex,
  computeMerkleRoot,
  computeTransparencyLeafHash,
  generateConsistencyProof,
  generateInclusionProof,
  merkleLeafHash,
  sha384Hex,
} from '@virvixr/proof-verify'
import {
  auditCheckpointWithWitness,
  verifyInclusionPayloadLocally,
  type TransparencyCheckpoint,
} from './proof-transparency'

async function makeCp(leaves: string[], size: number): Promise<TransparencyCheckpoint> {
  return {
    origin: 'https://virvi.io',
    algorithm: 'SHA-384-RFC6962',
    treeSize: size,
    rootHash: await computeMerkleRoot(leaves.slice(0, size)),
    latestOccurredAt: size > 0 ? '2026-12-05T19:00:00.000Z' : null,
    issuedAt: '2026-12-05T19:00:00.000Z',
  }
}

describe('proof-transparency browser witness', () => {
  it('pins initial checkpoint, accepts unchanged root, and verifies append-only extension locally', async () => {
    const leaves = await Promise.all(
      Array.from({ length: 7 }, async (_, i) => bytesToHex(await merkleLeafHash(`ev-${i}`))),
    )
    const cp3 = await makeCp(leaves, 3)
    const cp7 = await makeCp(leaves, 7)

    const first = await auditCheckpointWithWitness({
      current: cp3,
      previous: null,
      fetchConsistency: async () => { throw new Error('should not fetch') },
    })
    expect(first.status).toBe('first_seen')
    expect(first.shouldAdvancePin).toBe(true)

    const same = await auditCheckpointWithWitness({
      current: cp3,
      previous: cp3,
      fetchConsistency: async () => { throw new Error('should not fetch') },
    })
    expect(same.status).toBe('unchanged')
    expect(same.shouldAdvancePin).toBe(false)

    const extended = await auditCheckpointWithWitness({
      current: cp7,
      previous: cp3,
      fetchConsistency: async (m, n) => generateConsistencyProof(leaves.slice(0, n), m),
    })
    expect(extended.status).toBe('consistent_extended')
    expect(extended.shouldAdvancePin).toBe(true)
    expect(extended.proofLength).toBeGreaterThan(0)
  })

  it('detects rollback, split-view equivocation, and retroactive history rewrites without advancing the pin', async () => {
    const leaves = await Promise.all(
      Array.from({ length: 6 }, async (_, i) => bytesToHex(await merkleLeafHash(`ev-${i}`))),
    )
    const cp2 = await makeCp(leaves, 2)
    const cp4 = await makeCp(leaves, 4)

    // Rollback: server shrinks tree from 4 -> 2
    const rollback = await auditCheckpointWithWitness({
      current: cp2,
      previous: cp4,
      fetchConsistency: async () => { throw new Error('should not fetch') },
    })
    expect(rollback.status).toBe('rollback_alert')
    expect(rollback.shouldAdvancePin).toBe(false)

    // Equivocation: server returns different root for same tree size 4
    const forgedLeaves = [...leaves]
    forgedLeaves[1] = bytesToHex(await merkleLeafHash('FORGED-ev-1'))
    const forgedCp4 = await makeCp(forgedLeaves, 4)
    const equiv = await auditCheckpointWithWitness({
      current: forgedCp4,
      previous: cp4,
      fetchConsistency: async () => { throw new Error('should not fetch') },
    })
    expect(equiv.status).toBe('equivocation_alert')
    expect(equiv.shouldAdvancePin).toBe(false)

    // History rewrite across growth (4 -> 6): forged consistency proof fails against pinned cp4
    const forgedCp6 = await makeCp(forgedLeaves, 6)
    const rewrite = await auditCheckpointWithWitness({
      current: forgedCp6,
      previous: cp4,
      fetchConsistency: async (m, n) => generateConsistencyProof(forgedLeaves.slice(0, n), m),
    })
    expect(rewrite.status).toBe('consistency_failed')
    expect(rewrite.shouldAdvancePin).toBe(false)
  })

  it('verifies event inclusion payloads locally and rejects tampered entries', async () => {
    const entry = {
      eventId: '11111111-2222-4333-8444-555555555555',
      identityUrn: 'urn:virvi:identity:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      seq: 1,
      eventType: 'identity_created',
      prevEventHash: null,
      eventHash: await sha384Hex('genesis'),
      occurredAt: '2026-12-05T19:00:00.000Z',
    }
    const leaf0 = await computeTransparencyLeafHash(entry)
    const leaf1 = bytesToHex(await merkleLeafHash('other-event'))
    const proof = await generateInclusionProof([leaf0, leaf1], 0)

    const ok = await verifyInclusionPayloadLocally({ entry, proof })
    expect(ok.ok).toBe(true)

    const tampered = await verifyInclusionPayloadLocally({
      entry: { ...entry, eventType: 'credential_revoked' },
      proof,
    })
    expect(tampered.ok).toBe(false)
  })
})
