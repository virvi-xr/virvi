import { asc, eq } from 'drizzle-orm'
import {
  TRANSPARENCY_TREE_ALGORITHM,
  computeMerkleRoot,
  computeTransparencyLeafHash,
  generateConsistencyProof,
  generateInclusionProof,
  type MerkleConsistencyProof,
  type MerkleInclusionProof,
  type TransparencyLeafEntry,
} from '@virvixr/proof-verify'
import { db } from '../db/connection.js'
import { identities, identitySecurityEvents } from '../db/schema.js'
import { config } from '../config.js'

interface LoadedTransparencyLog {
  entries: TransparencyLeafEntry[]
  leafHashes: string[]
}

async function loadTransparencyLog(): Promise<LoadedTransparencyLog> {
  const rows = await db
    .select({
      eventId: identitySecurityEvents.id,
      identityUrn: identities.urn,
      seq: identitySecurityEvents.seq,
      eventType: identitySecurityEvents.eventType,
      prevEventHash: identitySecurityEvents.prevEventHash,
      eventHash: identitySecurityEvents.eventHash,
      occurredAt: identitySecurityEvents.occurredAt,
    })
    .from(identitySecurityEvents)
    .innerJoin(identities, eq(identities.id, identitySecurityEvents.identityId))
    .orderBy(asc(identitySecurityEvents.occurredAt), asc(identitySecurityEvents.seq), asc(identitySecurityEvents.id))

  const entries: TransparencyLeafEntry[] = rows.map((r) => ({
    eventId: r.eventId,
    identityUrn: r.identityUrn,
    seq: r.seq,
    eventType: r.eventType,
    prevEventHash: r.prevEventHash,
    eventHash: r.eventHash,
    occurredAt: r.occurredAt.toISOString(),
  }))
  const leafHashes = await Promise.all(entries.map(computeTransparencyLeafHash))
  return { entries, leafHashes }
}

export async function getTransparencyCheckpoint() {
  const { entries, leafHashes } = await loadTransparencyLog()
  const rootHash = await computeMerkleRoot(leafHashes)
  return {
    origin: config.proof.issuer,
    algorithm: TRANSPARENCY_TREE_ALGORITHM,
    treeSize: entries.length,
    rootHash,
    latestOccurredAt: entries.length > 0 ? entries[entries.length - 1].occurredAt : null,
    issuedAt: new Date().toISOString(),
  }
}

export async function getTransparencyInclusionProof(eventId: string): Promise<{
  origin: string
  entry: TransparencyLeafEntry
  proof: MerkleInclusionProof
} | null> {
  const { entries, leafHashes } = await loadTransparencyLog()
  const idx = entries.findIndex((e) => e.eventId === eventId)
  if (idx < 0) return null
  const proof = await generateInclusionProof(leafHashes, idx)
  return {
    origin: config.proof.issuer,
    entry: entries[idx],
    proof,
  }
}

export async function getTransparencyConsistencyProof(params: {
  firstSize: number
  secondSize?: number
}): Promise<{
  origin: string
  proof: MerkleConsistencyProof
} | { error: string; status: number }> {
  const { leafHashes } = await loadTransparencyLog()
  const total = leafHashes.length
  const second = params.secondSize ?? total
  if (!Number.isInteger(params.firstSize) || params.firstSize < 1) {
    return { status: 400, error: 'first must be an integer >= 1' }
  }
  if (!Number.isInteger(second) || second < params.firstSize || second > total) {
    return { status: 400, error: `second must be an integer between ${params.firstSize} and ${total}` }
  }
  const proof = await generateConsistencyProof(leafHashes.slice(0, second), params.firstSize)
  return {
    origin: config.proof.issuer,
    proof,
  }
}
