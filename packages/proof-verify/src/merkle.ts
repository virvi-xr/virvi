/**
 * RFC 6962 / RFC 9162 Cryptographic Merkle Transparency Log primitives using SHA-384 (LIV-274).
 *
 * Domain separation prevents second-preimage / leaf-vs-internal-node confusion attacks:
 *   - Leaf hash:     SHA-384(0x00 || leafBytes)
 *   - Interior hash: SHA-384(0x01 || leftHash || rightHash)
 *   - Empty root:    SHA-384("")
 *
 * Zero external dependencies — runs identically in modern browsers and Node 20+.
 */

import { bytesToHex, canonicalJson, constantTimeEqual, sha384, utf8Encode } from './canonical.js'

export const PROOF_TRANSPARENCY_LEAF_DOMAIN = 'virvi-proof:transparency-leaf:v1'
export const TRANSPARENCY_TREE_ALGORITHM = 'SHA-384-RFC6962' as const

const SHA384_HEX_RE = /^[0-9a-f]{96}$/i

export interface TransparencyLeafEntry {
  eventId: string
  identityUrn: string
  seq: number
  eventType: string
  prevEventHash: string | null
  eventHash: string
  occurredAt: string
}

export interface MerkleInclusionProof {
  algorithm: typeof TRANSPARENCY_TREE_ALGORITHM
  leafIndex: number
  treeSize: number
  leafHash: string
  rootHash: string
  auditPath: string[]
}

export interface MerkleConsistencyProof {
  algorithm: typeof TRANSPARENCY_TREE_ALGORITHM
  firstSize: number
  secondSize: number
  firstRoot: string
  secondRoot: string
  proofPath: string[]
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  if (typeof hex !== 'string' || !SHA384_HEX_RE.test(hex)) {
    throw new Error('Expected 96-character hex SHA-384 digest')
  }
  const out = new Uint8Array(new ArrayBuffer(48))
  for (let i = 0; i < 48; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

function concatPrefix(prefix: number, ...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = 1 + parts.reduce((sum, p) => sum + p.byteLength, 0)
  const out = new Uint8Array(new ArrayBuffer(total))
  out[0] = prefix
  let offset = 1
  for (const p of parts) {
    out.set(p, offset)
    offset += p.byteLength
  }
  return out
}

/** Largest power of 2 strictly less than `n` (for n >= 2). */
function largestPowerOfTwoLessThan(n: number): number {
  let k = 1
  while (k * 2 < n) {
    k *= 2
  }
  return k
}

/** RFC 6962 domain-separated leaf hash: SHA-384(0x00 || data). */
export async function merkleLeafHash(data: Uint8Array | string): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = typeof data === 'string' ? utf8Encode(data) : data
  return sha384(concatPrefix(0x00, bytes))
}

/** RFC 6962 domain-separated internal node hash: SHA-384(0x01 || left || right). */
export async function merkleNodeHash(
  left: Uint8Array,
  right: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  return sha384(concatPrefix(0x01, left, right))
}

/** Computes the canonical SHA-384 transparency leaf hash for a Virvi Proof security event. */
export async function computeTransparencyLeafHash(entry: TransparencyLeafEntry): Promise<string> {
  const canonical = canonicalJson({
    domain: PROOF_TRANSPARENCY_LEAF_DOMAIN,
    eventId: entry.eventId,
    identityUrn: entry.identityUrn,
    seq: entry.seq,
    eventType: entry.eventType,
    prevEventHash: entry.prevEventHash,
    eventHash: entry.eventHash.toLowerCase(),
    occurredAt: entry.occurredAt,
  })
  return bytesToHex(await merkleLeafHash(canonical))
}

async function mth(leaves: Uint8Array<ArrayBuffer>[]): Promise<Uint8Array<ArrayBuffer>> {
  const n = leaves.length
  if (n === 0) return sha384(new Uint8Array(new ArrayBuffer(0)))
  if (n === 1) return leaves[0]
  const k = largestPowerOfTwoLessThan(n)
  const [left, right] = await Promise.all([mth(leaves.slice(0, k)), mth(leaves.slice(k))])
  return merkleNodeHash(left, right)
}

/** Computes the RFC 6962 SHA-384 Merkle Tree Head (root hash) over an ordered list of leaf hashes. */
export async function computeMerkleRoot(leafHashesHex: string[]): Promise<string> {
  const leaves = leafHashesHex.map(hexToBytes)
  return bytesToHex(await mth(leaves))
}

async function buildAuditPath(
  leaves: Uint8Array<ArrayBuffer>[],
  index: number,
): Promise<Uint8Array<ArrayBuffer>[]> {
  const n = leaves.length
  if (n <= 1) return []
  const k = largestPowerOfTwoLessThan(n)
  if (index < k) {
    const [sub, rightRoot] = await Promise.all([
      buildAuditPath(leaves.slice(0, k), index),
      mth(leaves.slice(k)),
    ])
    return [...sub, rightRoot]
  }
  const [sub, leftRoot] = await Promise.all([
    buildAuditPath(leaves.slice(k), index - k),
    mth(leaves.slice(0, k)),
  ])
  return [...sub, leftRoot]
}

/** Generates an RFC 6962 Merkle inclusion proof for `leafIndex` in `leafHashesHex`. */
export async function generateInclusionProof(
  leafHashesHex: string[],
  leafIndex: number,
): Promise<MerkleInclusionProof> {
  if (!Number.isInteger(leafIndex) || leafIndex < 0 || leafIndex >= leafHashesHex.length) {
    throw new Error('leafIndex out of range')
  }
  const leaves = leafHashesHex.map(hexToBytes)
  const [root, path] = await Promise.all([mth(leaves), buildAuditPath(leaves, leafIndex)])
  return {
    algorithm: TRANSPARENCY_TREE_ALGORITHM,
    leafIndex,
    treeSize: leaves.length,
    leafHash: leafHashesHex[leafIndex].toLowerCase(),
    rootHash: bytesToHex(root),
    auditPath: path.map(bytesToHex),
  }
}

/** Verifies an RFC 6962 SHA-384 Merkle inclusion proof 100% offline. */
export async function verifyInclusionProof(proof: MerkleInclusionProof): Promise<boolean> {
  if (!proof || proof.algorithm !== TRANSPARENCY_TREE_ALGORITHM) return false
  const { leafIndex, treeSize, leafHash, rootHash, auditPath } = proof
  if (
    !Number.isSafeInteger(leafIndex) ||
    !Number.isSafeInteger(treeSize) ||
    treeSize < 1 ||
    leafIndex < 0 ||
    leafIndex >= treeSize ||
    !Array.isArray(auditPath) ||
    auditPath.length > 64
  ) {
    return false
  }
  let hash: Uint8Array<ArrayBuffer>
  let expectedRoot: Uint8Array<ArrayBuffer>
  let pathBytes: Uint8Array<ArrayBuffer>[]
  try {
    hash = hexToBytes(leafHash)
    expectedRoot = hexToBytes(rootHash)
    pathBytes = auditPath.map(hexToBytes)
  } catch {
    return false
  }

  let fn = BigInt(leafIndex)
  let sn = BigInt(treeSize - 1)
  for (const sibling of pathBytes) {
    if (sn === 0n) return false
    if ((fn & 1n) === 1n || fn === sn) {
      hash = await merkleNodeHash(sibling, hash)
      while (fn !== 0n && (fn & 1n) === 0n) {
        fn >>= 1n
        sn >>= 1n
      }
    } else {
      hash = await merkleNodeHash(hash, sibling)
    }
    fn >>= 1n
    sn >>= 1n
  }
  return sn === 0n && constantTimeEqual(hash, expectedRoot)
}

async function subproof(
  m: number,
  leaves: Uint8Array<ArrayBuffer>[],
  completeSubtree: boolean,
): Promise<Uint8Array<ArrayBuffer>[]> {
  const n = leaves.length
  if (m === n) {
    return completeSubtree ? [] : [await mth(leaves)]
  }
  const k = largestPowerOfTwoLessThan(n)
  if (m <= k) {
    const [sub, rightRoot] = await Promise.all([
      subproof(m, leaves.slice(0, k), completeSubtree),
      mth(leaves.slice(k)),
    ])
    return [...sub, rightRoot]
  }
  const [sub, leftRoot] = await Promise.all([
    subproof(m - k, leaves.slice(k), false),
    mth(leaves.slice(0, k)),
  ])
  return [...sub, leftRoot]
}

/**
 * Generates an RFC 6962 §2.1.2 append-only consistency proof showing that the tree of size `leafHashesHex.length`
 * is a strict append-only extension of the historical tree of size `firstSize`.
 */
export async function generateConsistencyProof(
  leafHashesHex: string[],
  firstSize: number,
): Promise<MerkleConsistencyProof> {
  const secondSize = leafHashesHex.length
  if (!Number.isInteger(firstSize) || firstSize < 1 || firstSize > secondSize) {
    throw new Error('firstSize must be an integer between 1 and treeSize')
  }
  const leaves = leafHashesHex.map(hexToBytes)
  const [firstRoot, secondRoot, path] = await Promise.all([
    mth(leaves.slice(0, firstSize)),
    mth(leaves),
    subproof(firstSize, leaves, true),
  ])
  return {
    algorithm: TRANSPARENCY_TREE_ALGORITHM,
    firstSize,
    secondSize,
    firstRoot: bytesToHex(firstRoot),
    secondRoot: bytesToHex(secondRoot),
    proofPath: path.map(bytesToHex),
  }
}

/**
 * Verifies an RFC 9162 §2.1.4.2 append-only consistency proof 100% offline.
 * Returns true iff `secondRoot` (size `secondSize`) strictly extends `firstRoot` (size `firstSize`)
 * without altering or deleting any prior leaf.
 */
export async function verifyConsistencyProof(proof: MerkleConsistencyProof): Promise<boolean> {
  if (!proof || proof.algorithm !== TRANSPARENCY_TREE_ALGORITHM) return false
  const { firstSize, secondSize, firstRoot, secondRoot, proofPath } = proof
  if (
    !Number.isSafeInteger(firstSize) ||
    !Number.isSafeInteger(secondSize) ||
    firstSize < 1 ||
    firstSize > secondSize ||
    !Array.isArray(proofPath) ||
    proofPath.length > 64
  ) {
    return false
  }
  let firstRootBytes: Uint8Array<ArrayBuffer>
  let secondRootBytes: Uint8Array<ArrayBuffer>
  let pathBytes: Uint8Array<ArrayBuffer>[]
  try {
    firstRootBytes = hexToBytes(firstRoot)
    secondRootBytes = hexToBytes(secondRoot)
    pathBytes = proofPath.map(hexToBytes)
  } catch {
    return false
  }

  if (firstSize === secondSize) {
    return pathBytes.length === 0 && constantTimeEqual(firstRootBytes, secondRootBytes)
  }
  if (pathBytes.length === 0) return false

  const firstBi = BigInt(firstSize)
  const secondBi = BigInt(secondSize)
  const isPowerOfTwo = (firstBi & (firstBi - 1n)) === 0n
  const nodes = isPowerOfTwo ? [firstRootBytes, ...pathBytes] : pathBytes

  let fn = firstBi - 1n
  let sn = secondBi - 1n
  while ((fn & 1n) === 1n) {
    fn >>= 1n
    sn >>= 1n
  }

  let fr = nodes[0]
  let sr = nodes[0]
  for (const c of nodes.slice(1)) {
    if (sn === 0n) return false
    if ((fn & 1n) === 1n || fn === sn) {
      fr = await merkleNodeHash(c, fr)
      sr = await merkleNodeHash(c, sr)
      while (fn !== 0n && (fn & 1n) === 0n) {
        fn >>= 1n
        sn >>= 1n
      }
    } else {
      sr = await merkleNodeHash(sr, c)
    }
    fn >>= 1n
    sn >>= 1n
  }
  return sn === 0n && constantTimeEqual(fr, firstRootBytes) && constantTimeEqual(sr, secondRootBytes)
}
