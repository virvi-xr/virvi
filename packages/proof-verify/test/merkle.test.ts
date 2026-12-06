import { describe, it, expect } from 'vitest'
import {
  bytesToHex,
  computeMerkleRoot,
  computeTransparencyLeafHash,
  generateConsistencyProof,
  generateInclusionProof,
  merkleLeafHash,
  merkleNodeHash,
  sha384Hex,
  verifyConsistencyProof,
  verifyInclusionProof,
} from '../src/index.js'

function flipHexChar(hex: string): string {
  const first = hex[0] === 'a' ? 'b' : 'a'
  return first + hex.slice(1)
}

describe('RFC 6962 / SHA-384 Merkle Transparency Log (@virvixr/proof-verify)', () => {
  it('computes RFC 6962 empty tree root and enforces 0x00 vs 0x01 domain separation', async () => {
    expect(await computeMerkleRoot([])).toBe(await sha384Hex(''))

    const left = await merkleLeafHash('left-leaf')
    const right = await merkleLeafHash('right-leaf')
    const interior = await merkleNodeHash(left, right)
    const combined = new Uint8Array(left.byteLength + right.byteLength)
    combined.set(left, 0)
    combined.set(right, left.byteLength)
    const leafOfInterior = await merkleLeafHash(combined)

    // Second-preimage attack prevention: an internal node hash can never collide with a leaf hash
    expect(bytesToHex(interior)).not.toBe(bytesToHex(leafOfInterior))
  })

  it('generates and verifies ALL inclusion proofs for tree sizes 1..17 and rejects tampering', async () => {
    const allLeaves: string[] = []
    for (let i = 0; i < 17; i++) {
      allLeaves.push(
        await computeTransparencyLeafHash({
          eventId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
          identityUrn: 'urn:virvi:identity:11111111-2222-4333-8444-555555555555',
          seq: i + 1,
          eventType: i === 0 ? 'identity_created' : 'credential_enrolled',
          prevEventHash: i === 0 ? null : '0'.repeat(96),
          eventHash: await sha384Hex(`ev-${i}`),
          occurredAt: new Date(1_796_500_000_000 + i * 1000).toISOString(),
        }),
      )
    }

    for (let size = 1; size <= 17; size++) {
      const subset = allLeaves.slice(0, size)
      const root = await computeMerkleRoot(subset)
      for (let idx = 0; idx < size; idx++) {
        const proof = await generateInclusionProof(subset, idx)
        expect(proof.rootHash).toBe(root)
        expect(await verifyInclusionProof(proof)).toBe(true)
      }
    }

    // Adversarial tampering on a non-power-of-2 tree (size 11, leaf 6)
    const proof = await generateInclusionProof(allLeaves.slice(0, 11), 6)
    expect(await verifyInclusionProof({ ...proof, leafHash: flipHexChar(proof.leafHash) })).toBe(false)
    expect(await verifyInclusionProof({ ...proof, rootHash: flipHexChar(proof.rootHash) })).toBe(false)
    expect(
      await verifyInclusionProof({
        ...proof,
        auditPath: [flipHexChar(proof.auditPath[0]), ...proof.auditPath.slice(1)],
      }),
    ).toBe(false)
    expect(await verifyInclusionProof({ ...proof, auditPath: [...proof.auditPath, '0'.repeat(96)] })).toBe(false)
    expect(await verifyInclusionProof({ ...proof, leafIndex: 5 })).toBe(false)
  })

  it('generates and verifies ALL append-only consistency proofs for 1 <= m <= n <= 16 and detects history rewrites', async () => {
    const leaves: string[] = []
    for (let i = 0; i < 16; i++) {
      leaves.push(bytesToHex(await merkleLeafHash(`event-${i}`)))
    }

    for (let n = 1; n <= 16; n++) {
      const slice = leaves.slice(0, n)
      for (let m = 1; m <= n; m++) {
        const cp = await generateConsistencyProof(slice, m)
        expect(await verifyConsistencyProof(cp)).toBe(true)
      }
    }

    // Adversarial test: a compromised server rewrites leaf 2 between checkpoint m=5 and n=11
    const honestM = await computeMerkleRoot(leaves.slice(0, 5))
    const rewritten = [...leaves.slice(0, 11)]
    rewritten[2] = bytesToHex(await merkleLeafHash('REWRITTEN-event-2'))
    const forgedProof = await generateConsistencyProof(rewritten, 5)
    // Forged proof is internally consistent with the rewritten prefix, NOT the previously witnessed honestM!
    expect(forgedProof.firstRoot).not.toBe(honestM)
    expect(await verifyConsistencyProof({ ...forgedProof, firstRoot: honestM })).toBe(false)

    // Extra trailing sibling node must be rejected
    const legit = await generateConsistencyProof(leaves.slice(0, 11), 5)
    expect(await verifyConsistencyProof({ ...legit, proofPath: [...legit.proofPath, 'a'.repeat(96)] })).toBe(false)
    expect(await verifyConsistencyProof({ ...legit, secondRoot: flipHexChar(legit.secondRoot) })).toBe(false)
  })

  it('handles >32-bit tree sizes safely without bitwise wraparound or infinite loops', async () => {
    const h = 'a'.repeat(96)
    // Previously firstSize = 2**32 caused an infinite loop via signed 32-bit (-1 >> 1 === -1)
    expect(
      await verifyConsistencyProof({
        algorithm: 'SHA-384-RFC6962',
        firstSize: 0x1_0000_0000,
        secondSize: 0x1_0000_0001,
        firstRoot: h,
        secondRoot: h,
        proofPath: [h],
      }),
    ).toBe(false)
    // Previously treeSize = 2**32 + 1 wrapped sn >>= 1 to 0 after 1 step
    expect(
      await verifyInclusionProof({
        algorithm: 'SHA-384-RFC6962',
        leafIndex: 0,
        treeSize: 0x1_0000_0001,
        leafHash: h,
        rootHash: h,
        auditPath: [h],
      }),
    ).toBe(false)
    // Reject oversized proof paths (>64)
    expect(
      await verifyInclusionProof({
        algorithm: 'SHA-384-RFC6962',
        leafIndex: 0,
        treeSize: 2,
        leafHash: h,
        rootHash: h,
        auditPath: Array(65).fill(h),
      }),
    ).toBe(false)
  })
})
