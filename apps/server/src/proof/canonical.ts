import { createHash } from 'node:crypto'

/**
 * Deterministic RFC 8785 (JSON Canonicalization Scheme) serialization + SHA-384 hashing
 * for Virvi Proof (LIV-268).
 *
 * Uses SHA-384 throughout for CNSA 2.0 / post-quantum hash strength (192-bit collision
 * resistance against Grover's algorithm).
 */

export function canonicalJson(value: unknown): string {
  if (value === null) return 'null'
  const t = typeof value
  if (t === 'boolean') return value ? 'true' : 'false'
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('Cannot canonically serialize non-finite number')
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value)
  }
  if (t === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`
  }
  if (t === 'object') {
    const obj = value as Record<string, unknown>
    // RFC 8785 §3.2.3: sort property names by UTF-16 code units (standard JS `<` / `>`)
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`
  }
  throw new Error(`Unsupported canonical JSON type: ${t}`)
}

export function sha384Hex(input: string | Uint8Array): string {
  return createHash('sha384').update(input).digest('hex')
}

export function sha384Base64Url(input: string | Uint8Array): string {
  return createHash('sha384').update(input).digest('base64url')
}

/**
 * Short, human-comparable fingerprint derived from the leading 64 bits of a SHA-384 hex digest
 * (always presented alongside the full SHA-384 hex in API responses & manifests).
 */
export function formatShortFingerprint(sha384HexDigest: string): string {
  const clean = sha384HexDigest.replace(/[^0-9a-fA-F]/g, '').toUpperCase().slice(0, 16)
  const groups = clean.match(/.{1,4}/g) ?? []
  return `VP-${groups.join('-')}`
}

export const GENESIS_DOMAIN = 'virvi-proof:genesis:v1'
export const EVENT_DOMAIN = 'virvi-proof:event:v1'
export const STEP_UP_DOMAIN = 'virvi-proof:step-up:v1'
export const CREATE_DOMAIN = 'virvi-proof:create:v1'
export const ENROLL_DOMAIN = 'virvi-proof:enroll:v1'

export function computeGenesisFingerprint(input: {
  urn: string
  genesisPublicKeyCose: string
  createdAtIso: string
}): string {
  return sha384Hex(
    canonicalJson({
      domain: GENESIS_DOMAIN,
      urn: input.urn,
      genesisPublicKeyCose: input.genesisPublicKeyCose,
      createdAt: input.createdAtIso,
    }),
  )
}

export function computeEventHash(input: {
  identityUrn: string
  seq: number
  eventType: string
  payload: Record<string, unknown>
  prevEventHash: string | null
  occurredAtIso: string
}): string {
  return sha384Hex(
    canonicalJson({
      domain: EVENT_DOMAIN,
      identityUrn: input.identityUrn,
      seq: input.seq,
      eventType: input.eventType,
      payload: input.payload,
      prevEventHash: input.prevEventHash,
      occurredAt: input.occurredAtIso,
    }),
  )
}

export interface ChainEventLike {
  seq: number
  eventType: string
  payload: Record<string, unknown>
  prevEventHash: string | null
  eventHash: string
  occurredAt: Date | string
}

export function verifyEventChain(
  identityUrn: string,
  events: ChainEventLike[],
): { valid: boolean; checkedCount: number; brokenAtSeq: number | null } {
  const sorted = [...events].sort((a, b) => a.seq - b.seq)
  let expectedPrev: string | null = null
  for (let i = 0; i < sorted.length; i++) {
    const ev = sorted[i]
    const expectedSeq = i + 1
    if (ev.seq !== expectedSeq) {
      return { valid: false, checkedCount: i, brokenAtSeq: ev.seq }
    }
    if (ev.prevEventHash !== expectedPrev) {
      return { valid: false, checkedCount: i, brokenAtSeq: ev.seq }
    }
    const occurredAtIso =
      ev.occurredAt instanceof Date ? ev.occurredAt.toISOString() : new Date(ev.occurredAt).toISOString()
    const recomputed = computeEventHash({
      identityUrn,
      seq: ev.seq,
      eventType: ev.eventType,
      payload: ev.payload,
      prevEventHash: ev.prevEventHash,
      occurredAtIso,
    })
    if (recomputed !== ev.eventHash) {
      return { valid: false, checkedCount: i, brokenAtSeq: ev.seq }
    }
    expectedPrev = ev.eventHash
  }
  return { valid: true, checkedCount: sorted.length, brokenAtSeq: null }
}
