import {
  computeTransparencyLeafHash,
  verifyConsistencyProof,
  verifyInclusionProof,
  type MerkleConsistencyProof,
  type MerkleInclusionProof,
  type TransparencyLeafEntry,
} from '@virvixr/proof-verify'

export interface TransparencyCheckpoint {
  origin: string
  algorithm: 'SHA-384-RFC6962'
  treeSize: number
  rootHash: string
  latestOccurredAt: string | null
  issuedAt: string
}

export type WitnessAuditStatus =
  | 'first_seen'
  | 'unchanged'
  | 'consistent_extended'
  | 'rollback_alert'
  | 'equivocation_alert'
  | 'consistency_failed'

export interface WitnessAuditResult {
  status: WitnessAuditStatus
  checkpoint: TransparencyCheckpoint
  previous: TransparencyCheckpoint | null
  proofLength?: number
  message: string
  /** True only when it is cryptographically safe to advance the browser's pinned checkpoint. */
  shouldAdvancePin: boolean
}

const CHECKPOINT_STORAGE_KEY = 'virvi_proof_transparency_checkpoint_v1'

export function loadPinnedCheckpoint(): TransparencyCheckpoint | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(CHECKPOINT_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<TransparencyCheckpoint>
    if (
      typeof parsed.treeSize === 'number' &&
      Number.isInteger(parsed.treeSize) &&
      parsed.treeSize >= 0 &&
      typeof parsed.rootHash === 'string' &&
      /^[0-9a-f]{96}$/i.test(parsed.rootHash)
    ) {
      return parsed as TransparencyCheckpoint
    }
    return null
  } catch {
    return null
  }
}

export function savePinnedCheckpoint(cp: TransparencyCheckpoint): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(CHECKPOINT_STORAGE_KEY, JSON.stringify(cp))
  } catch {
    // Non-fatal in private browsing / restricted storage
  }
}

export function clearPinnedCheckpoint(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(CHECKPOINT_STORAGE_KEY)
  } catch {
    // ignore
  }
}

/**
 * Compares the live server Merkle checkpoint against this browser's previously pinned checkpoint,
 * verifying RFC 6962 append-only consistency locally via `@virvixr/proof-verify` before advancing the pin.
 */
export async function auditCheckpointWithWitness(params: {
  current: TransparencyCheckpoint
  previous: TransparencyCheckpoint | null
  fetchConsistency: (firstSize: number, secondSize: number) => Promise<MerkleConsistencyProof>
}): Promise<WitnessAuditResult> {
  const { current, previous, fetchConsistency } = params
  if (!previous) {
    return {
      status: 'first_seen',
      checkpoint: current,
      previous: null,
      shouldAdvancePin: true,
      message: `Pinned initial Merkle checkpoint (tree size ${current.treeSize}). Future visits will cryptographically verify append-only growth.`,
    }
  }

  if (current.treeSize < previous.treeSize) {
    return {
      status: 'rollback_alert',
      checkpoint: current,
      previous,
      shouldAdvancePin: false,
      message: `ALERT: Transparency tree shrank from ${previous.treeSize} to ${current.treeSize} events. Possible history rollback or split-view detected; pinned checkpoint was NOT overwritten.`,
    }
  }

  if (current.treeSize === previous.treeSize) {
    if (current.rootHash.toLowerCase() === previous.rootHash.toLowerCase()) {
      return {
        status: 'unchanged',
        checkpoint: current,
        previous,
        shouldAdvancePin: false,
        message: `Matches this browser's pinned SHA-384 Merkle root at tree size ${current.treeSize}.`,
      }
    }
    return {
      status: 'equivocation_alert',
      checkpoint: current,
      previous,
      shouldAdvancePin: false,
      message: `ALERT: Server returned a DIFFERENT Merkle root for the same tree size (${current.treeSize}). Possible split-view equivocation; pinned checkpoint was NOT overwritten.`,
    }
  }

  // Tree grew from previous.treeSize -> current.treeSize
  if (previous.treeSize === 0) {
    return {
      status: 'consistent_extended',
      checkpoint: current,
      previous,
      proofLength: 0,
      shouldAdvancePin: true,
      message: `Log grew from empty tree (0) to ${current.treeSize} event(s); pinned checkpoint updated.`,
    }
  }

  try {
    const proof = await fetchConsistency(previous.treeSize, current.treeSize)
    const rootsMatch =
      proof.firstSize === previous.treeSize &&
      proof.secondSize === current.treeSize &&
      proof.firstRoot.toLowerCase() === previous.rootHash.toLowerCase() &&
      proof.secondRoot.toLowerCase() === current.rootHash.toLowerCase()
    const valid = rootsMatch && (await verifyConsistencyProof(proof))
    if (!valid) {
      return {
        status: 'consistency_failed',
        checkpoint: current,
        previous,
        shouldAdvancePin: false,
        message: `ALERT: Append-only RFC 6962 consistency proof from size ${previous.treeSize} to ${current.treeSize} FAILED verification. Historical identity events may have been rewritten; pinned checkpoint was NOT overwritten.`,
      }
    }
    return {
      status: 'consistent_extended',
      checkpoint: current,
      previous,
      proofLength: proof.proofPath.length,
      shouldAdvancePin: true,
      message: `Append-only consistency verified locally (${previous.treeSize} → ${current.treeSize} events, ${proof.proofPath.length} sibling hash${proof.proofPath.length === 1 ? '' : 'es'}). No prior history was altered.`,
    }
  } catch {
    return {
      status: 'consistency_failed',
      checkpoint: current,
      previous,
      shouldAdvancePin: false,
      message: `ALERT: Could not obtain a valid consistency proof from size ${previous.treeSize} to ${current.treeSize}. Pinned checkpoint was NOT overwritten.`,
    }
  }
}

export async function verifyInclusionPayloadLocally(payload: {
  entry: TransparencyLeafEntry
  proof: MerkleInclusionProof
}): Promise<{ ok: boolean; reason: string }> {
  const computedLeaf = await computeTransparencyLeafHash(payload.entry)
  if (computedLeaf.toLowerCase() !== payload.proof.leafHash.toLowerCase()) {
    return { ok: false, reason: 'Leaf SHA-384 digest does not match the event payload.' }
  }
  const included = await verifyInclusionProof(payload.proof)
  if (!included) {
    return { ok: false, reason: 'RFC 6962 Merkle audit path failed root verification.' }
  }
  return {
    ok: true,
    reason: `Verified locally: event #${payload.entry.seq} (${payload.entry.eventType}) is committed at leaf index ${payload.proof.leafIndex} of ${payload.proof.treeSize}.`,
  }
}
