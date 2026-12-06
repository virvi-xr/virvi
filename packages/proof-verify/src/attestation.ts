/**
 * Virvi Proof Phase 2 — Community Peer Attestations (LIV-274).
 *
 * Specific, signed, revocable, optionally expiring peer vouches between two
 * Virvi Proof identities.
 *
 * Security invariants enforced offline without trusting any remote server:
 * 1. Domain & schema separation: signed under `virvi-proof:peer-attestation:v1`
 *    with `kind: 'peer_attestation'` — can NEVER be accepted as a human identity
 *    proof by `verifyProof()` or as an AI agent delegation grant/statement.
 * 2. Specific claims, never a social-credit score: only explicit allowlisted
 *    claim categories are accepted (`met_in_person`, `collaborated_with`,
 *    `verified_creator`, `trusted_host`, `key_continuity_witness`) alongside a
 *    concrete human-readable statement.
 * 3. No self-attestation: attester URN and genesis fingerprint MUST differ from
 *    subject URN and genesis fingerprint (`SELF_ATTESTATION_FORBIDDEN`).
 * 4. Genesis-key binding: every attestation binds to the subject's immutable
 *    SHA-384 `subjectGenesisFingerprint` so directory handle swaps cannot
 *    silently redirect a vouch to another identity.
 * 5. Mandatory revocability & optional expiration: every attestation carries a
 *    `revocationHandle` and supports explicit `expiresAt` (or `null` for
 *    non-expiring claims) plus fail-closed credential revocation checks.
 */

import {
  base64UrlToBytes,
  bytesToBase64Url,
  canonicalJson,
  constantTimeEqual,
  sha384Hex,
  utf8Encode,
} from './canonical.js'
import { computePqKeyFingerprint, isAllowedPqAlgorithm, signPqBytes, verifyPqBytes } from './pq.js'
import type {
  AllowedPqAlgorithm,
  PinnedPqKey,
  PublicKeyManifestV1,
} from './types.js'

export const PROOF_PEER_ATTESTATION_DOMAIN = 'virvi-proof:peer-attestation:v1'
export const MAX_ATTESTATION_STATEMENT_CHARS = 500
export const MAX_ATTESTATION_CONTEXT_CHARS = 256

export const ALLOWED_PEER_ATTESTATION_CATEGORIES = [
  'met_in_person',
  'collaborated_with',
  'verified_creator',
  'trusted_host',
  'key_continuity_witness',
] as const

export type PeerAttestationCategory = (typeof ALLOWED_PEER_ATTESTATION_CATEGORIES)[number]

const ALLOWED_CATEGORY_SET = new Set<string>(ALLOWED_PEER_ATTESTATION_CATEGORIES)
const IDENTITY_URN_RE = /^urn:virvi:identity:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHA384_HEX_RE = /^[0-9a-f]{96}$/i
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i

export interface PeerAttestationClaims {
  version: 1
  kind: 'peer_attestation'
  attestationId: string
  attesterIdentity: string
  attesterHandle?: string
  attesterGenesisFingerprint?: string
  subjectIdentity: string
  subjectHandle?: string
  subjectGenesisFingerprint: string
  category: PeerAttestationCategory
  statement: string
  context?: string
  contentSha256?: string
  issuedAt: number
  /** Optional Unix-second expiration timestamp, or `null` for non-expiring attestations. */
  expiresAt: number | null
  revocationHandle: string
}

export interface PeerAttestation extends PeerAttestationClaims {
  attesterSignature: {
    credentialId: string
    algorithm: AllowedPqAlgorithm
    keyFingerprint: string
    signature: string
  }
}

export type PeerAttestationErrorCode =
  | 'SCHEMA_INVALID'
  | 'ATTESTATION_CATEGORY_FORBIDDEN'
  | 'SELF_ATTESTATION_FORBIDDEN'
  | 'ATTESTATION_REVOKED'
  | 'ATTESTATION_EXPIRED'
  | 'ATTESTATION_NOT_YET_VALID'
  | 'TRUST_ANCHOR_REQUIRED'
  | 'ATTESTER_MANIFEST_MISMATCH'
  | 'SUBJECT_MANIFEST_MISMATCH'
  | 'ATTESTER_CREDENTIAL_NOT_FOUND'
  | 'ATTESTER_CREDENTIAL_REVOKED_BEFORE_ISSUE'
  | 'ATTESTER_CREDENTIAL_REVOKED_AFTER_ISSUE'
  | 'ATTESTER_SIGNATURE_INVALID'
  | 'ATTESTER_MISMATCH'
  | 'SUBJECT_MISMATCH'
  | 'CATEGORY_MISMATCH'
  | 'CONTENT_HASH_MISMATCH'

export type PeerAttestationTemporalStatus = 'active' | 'expired' | 'not_yet_valid' | 'revoked'
export type PeerAttesterCredentialStatus =
  | 'active'
  | 'revoked_after_issue'
  | 'revoked_before_issue'
  | 'pinned_key'
  | 'unknown'

export interface VerifyPeerAttestationOptions {
  /** Attester's Virvi Proof Public Key Manifest (v1 or v2). */
  attesterManifest?: PublicKeyManifestV1
  /** Optional subject manifest to cross-check URN and genesis fingerprint binding. */
  subjectManifest?: PublicKeyManifestV1
  /** Optional pinned PQ public keys for offline verification without a manifest. */
  pinnedPqKeys?: PinnedPqKey[]
  expectedAttesterIdentity?: string
  expectedSubjectIdentity?: string
  expectedSubjectGenesisFingerprint?: string
  expectedCategory?: PeerAttestationCategory
  expectedContentSha256?: string
  /** Revoked attestation IDs or revocation handles. */
  revokedAttestationIds?: Iterable<string>
  /** When true, fail closed even if the attester's credential was revoked AFTER `issuedAt`. */
  rejectRevokedAttesterCredential?: boolean
  nowSeconds?: number
  clockSkewSeconds?: number
}

export interface PeerAttestationVerificationResult {
  valid: boolean
  /** True when the attester's signature verified against a trusted key (even if later expired/revoked). */
  cryptographicallyAuthentic: boolean
  /** Explicitly false: peer attestations are specific claims, never a numeric social-credit score. */
  isReputationScore: false
  /** Explicitly false: a peer attestation can never substitute for a subject's own identity proof. */
  canAuthorizeHumanIdentity: false
  temporalStatus: PeerAttestationTemporalStatus
  attesterCredentialStatus: PeerAttesterCredentialStatus
  errorCode: PeerAttestationErrorCode | null
  errorMessage: string | null
  headline: string
  attestationHash: string | null
  attestationId: string | null
  attesterIdentity: string | null
  subjectIdentity: string | null
  subjectGenesisFingerprint: string | null
  category: PeerAttestationCategory | null
  statement: string | null
  issuedAt: number | null
  expiresAt: number | null
}

export function isAllowedPeerAttestationCategory(value: unknown): value is PeerAttestationCategory {
  return typeof value === 'string' && ALLOWED_CATEGORY_SET.has(value)
}

function normalizeClaims(claims: PeerAttestationClaims): PeerAttestationClaims {
  const normalized: PeerAttestationClaims = {
    version: 1,
    kind: 'peer_attestation',
    attestationId: claims.attestationId,
    attesterIdentity: claims.attesterIdentity,
    subjectIdentity: claims.subjectIdentity,
    subjectGenesisFingerprint: claims.subjectGenesisFingerprint.toLowerCase(),
    category: claims.category,
    statement: claims.statement,
    issuedAt: claims.issuedAt,
    expiresAt: claims.expiresAt === undefined ? null : claims.expiresAt,
    revocationHandle: claims.revocationHandle,
  }
  if (claims.attesterHandle !== undefined) normalized.attesterHandle = claims.attesterHandle
  if (claims.attesterGenesisFingerprint !== undefined) {
    normalized.attesterGenesisFingerprint = claims.attesterGenesisFingerprint.toLowerCase()
  }
  if (claims.subjectHandle !== undefined) normalized.subjectHandle = claims.subjectHandle
  if (claims.context !== undefined) normalized.context = claims.context
  if (claims.contentSha256 !== undefined) normalized.contentSha256 = claims.contentSha256.toLowerCase()
  return normalized
}

export function buildPeerAttestationCanonicalBytes(claims: PeerAttestationClaims): Uint8Array<ArrayBuffer> {
  return utf8Encode(`${PROOF_PEER_ATTESTATION_DOMAIN}\n${canonicalJson(normalizeClaims(claims))}`) as Uint8Array<ArrayBuffer>
}

function validateAttestationClaims(
  claims: unknown,
): { ok: true; claims: PeerAttestationClaims } | { ok: false; code: PeerAttestationErrorCode; message: string } {
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'Peer attestation must be an object' }
  }
  const c = claims as Record<string, unknown>
  if (c.version !== 1 || c.kind !== 'peer_attestation') {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'Unsupported peer attestation version or kind' }
  }
  if (typeof c.attestationId !== 'string' || c.attestationId.trim().length === 0 || c.attestationId.length > 128) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'attestationId must be a non-empty string (<= 128 chars)' }
  }
  if (typeof c.attesterIdentity !== 'string' || !IDENTITY_URN_RE.test(c.attesterIdentity)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'attesterIdentity must be a valid urn:virvi:identity:<uuid>' }
  }
  if (typeof c.subjectIdentity !== 'string' || !IDENTITY_URN_RE.test(c.subjectIdentity)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'subjectIdentity must be a valid urn:virvi:identity:<uuid>' }
  }
  if (c.attesterIdentity.toLowerCase() === c.subjectIdentity.toLowerCase()) {
    return {
      ok: false,
      code: 'SELF_ATTESTATION_FORBIDDEN',
      message: 'An identity cannot issue a peer attestation about itself',
    }
  }
  if (
    c.attesterHandle !== undefined &&
    (typeof c.attesterHandle !== 'string' || c.attesterHandle.trim().length === 0 || c.attesterHandle.length > 64)
  ) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'attesterHandle must be a non-empty string (<= 64 chars)' }
  }
  if (
    c.subjectHandle !== undefined &&
    (typeof c.subjectHandle !== 'string' || c.subjectHandle.trim().length === 0 || c.subjectHandle.length > 64)
  ) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'subjectHandle must be a non-empty string (<= 64 chars)' }
  }
  if (typeof c.subjectGenesisFingerprint !== 'string' || !SHA384_HEX_RE.test(c.subjectGenesisFingerprint)) {
    return {
      ok: false,
      code: 'SCHEMA_INVALID',
      message: 'subjectGenesisFingerprint must be a 96-character SHA-384 hex string',
    }
  }
  if (c.attesterGenesisFingerprint !== undefined) {
    if (typeof c.attesterGenesisFingerprint !== 'string' || !SHA384_HEX_RE.test(c.attesterGenesisFingerprint)) {
      return {
        ok: false,
        code: 'SCHEMA_INVALID',
        message: 'attesterGenesisFingerprint must be a 96-character SHA-384 hex string',
      }
    }
    if (c.attesterGenesisFingerprint.toLowerCase() === c.subjectGenesisFingerprint.toLowerCase()) {
      return {
        ok: false,
        code: 'SELF_ATTESTATION_FORBIDDEN',
        message: 'Attester and subject share the same genesis key fingerprint',
      }
    }
  }
  if (!isAllowedPeerAttestationCategory(c.category)) {
    return {
      ok: false,
      code: 'ATTESTATION_CATEGORY_FORBIDDEN',
      message: `Category "${String(c.category)}" is not an allowed Virvi Proof peer attestation category`,
    }
  }
  if (
    typeof c.statement !== 'string' ||
    c.statement.trim().length === 0 ||
    c.statement.length > MAX_ATTESTATION_STATEMENT_CHARS
  ) {
    return {
      ok: false,
      code: 'SCHEMA_INVALID',
      message: `statement must be a non-empty string (<= ${MAX_ATTESTATION_STATEMENT_CHARS} chars)`,
    }
  }
  if (
    c.context !== undefined &&
    (typeof c.context !== 'string' || c.context.trim().length === 0 || c.context.length > MAX_ATTESTATION_CONTEXT_CHARS)
  ) {
    return {
      ok: false,
      code: 'SCHEMA_INVALID',
      message: `context must be a non-empty string (<= ${MAX_ATTESTATION_CONTEXT_CHARS} chars)`,
    }
  }
  if (c.contentSha256 !== undefined && (typeof c.contentSha256 !== 'string' || !SHA256_HEX_RE.test(c.contentSha256))) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'contentSha256 must be a 64-character SHA-256 hex string' }
  }
  if (typeof c.issuedAt !== 'number' || !Number.isInteger(c.issuedAt) || c.issuedAt <= 0) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'issuedAt must be a positive integer Unix timestamp' }
  }
  if (c.expiresAt !== null && c.expiresAt !== undefined) {
    if (typeof c.expiresAt !== 'number' || !Number.isInteger(c.expiresAt) || c.expiresAt <= c.issuedAt) {
      return { ok: false, code: 'SCHEMA_INVALID', message: 'expiresAt must be null or an integer strictly after issuedAt' }
    }
  }
  if (
    typeof c.revocationHandle !== 'string' ||
    c.revocationHandle.trim().length === 0 ||
    c.revocationHandle.length > 256
  ) {
    return {
      ok: false,
      code: 'SCHEMA_INVALID',
      message: 'revocationHandle must be a non-empty string (<= 256 chars)',
    }
  }

  return {
    ok: true,
    claims: normalizeClaims({
      version: 1,
      kind: 'peer_attestation',
      attestationId: c.attestationId,
      attesterIdentity: c.attesterIdentity,
      attesterHandle: c.attesterHandle as string | undefined,
      attesterGenesisFingerprint: c.attesterGenesisFingerprint as string | undefined,
      subjectIdentity: c.subjectIdentity,
      subjectHandle: c.subjectHandle as string | undefined,
      subjectGenesisFingerprint: c.subjectGenesisFingerprint,
      category: c.category,
      statement: c.statement,
      context: c.context as string | undefined,
      contentSha256: c.contentSha256 as string | undefined,
      issuedAt: c.issuedAt,
      expiresAt: (c.expiresAt ?? null) as number | null,
      revocationHandle: c.revocationHandle,
    }),
  }
}

export async function signPeerAttestation(
  claims: PeerAttestationClaims,
  signer: {
    credentialId: string
    algorithm: AllowedPqAlgorithm
    publicKeyBase64Url: string
    secretKey: Uint8Array
  },
): Promise<PeerAttestation> {
  const validated = validateAttestationClaims(claims)
  if (!validated.ok) {
    throw new Error(`${validated.code}: ${validated.message}`)
  }
  if (!isAllowedPqAlgorithm(signer.algorithm)) {
    throw new Error(`Unsupported attester PQ algorithm: ${String(signer.algorithm)}`)
  }
  const canonicalBytes = buildPeerAttestationCanonicalBytes(validated.claims)
  const keyFingerprint = await computePqKeyFingerprint(signer.algorithm, signer.publicKeyBase64Url)
  const sigBytes = await signPqBytes(
    signer.algorithm,
    canonicalBytes,
    signer.secretKey,
    PROOF_PEER_ATTESTATION_DOMAIN,
  )
  return {
    ...validated.claims,
    attesterSignature: {
      credentialId: signer.credentialId,
      algorithm: signer.algorithm,
      keyFingerprint,
      signature: bytesToBase64Url(sigBytes),
    },
  }
}

function makeFailResult(
  code: PeerAttestationErrorCode,
  message: string,
  partial?: Partial<PeerAttestationVerificationResult>,
): PeerAttestationVerificationResult {
  return {
    valid: false,
    cryptographicallyAuthentic: false,
    isReputationScore: false,
    canAuthorizeHumanIdentity: false,
    temporalStatus: 'active',
    attesterCredentialStatus: 'unknown',
    errorCode: code,
    errorMessage: message,
    headline: `Peer attestation invalid (${code})`,
    attestationHash: null,
    attestationId: null,
    attesterIdentity: null,
    subjectIdentity: null,
    subjectGenesisFingerprint: null,
    category: null,
    statement: null,
    issuedAt: null,
    expiresAt: null,
    ...partial,
  }
}

function parseIsoToUnixSeconds(iso: string | null | undefined): number | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null
}

function resolveAttesterPqKey(
  sig: PeerAttestation['attesterSignature'],
  attesterIdentity: string,
  issuedAt: number,
  options: VerifyPeerAttestationOptions,
):
  | {
      ok: true
      publicKeyBase64Url: string
      credentialStatus: PeerAttesterCredentialStatus
      manifestGenesisFingerprint: string | null
    }
  | { ok: false; code: PeerAttestationErrorCode; message: string; credentialStatus?: PeerAttesterCredentialStatus } {
  const { attesterManifest, pinnedPqKeys } = options
  if (!attesterManifest && (!pinnedPqKeys || pinnedPqKeys.length === 0)) {
    return {
      ok: false,
      code: 'TRUST_ANCHOR_REQUIRED',
      message: 'Provide attesterManifest or pinnedPqKeys to verify a peer attestation offline',
    }
  }

  if (attesterManifest) {
    if (
      !attesterManifest.identity ||
      typeof attesterManifest.identity.urn !== 'string' ||
      typeof attesterManifest.identity.genesisFingerprint !== 'string' ||
      !Array.isArray(attesterManifest.credentials)
    ) {
      return {
        ok: false,
        code: 'ATTESTER_MANIFEST_MISMATCH',
        message: 'Attester manifest is malformed',
      }
    }
    if (attesterManifest.identity.urn.toLowerCase() !== attesterIdentity.toLowerCase()) {
      return {
        ok: false,
        code: 'ATTESTER_MANIFEST_MISMATCH',
        message: 'Attester manifest identity URN does not match attesterIdentity',
      }
    }
    const cred = attesterManifest.credentials.find(
      (c) => c.id === sig.credentialId || c.reference === sig.credentialId,
    )
    if (!cred) {
      return {
        ok: false,
        code: 'ATTESTER_CREDENTIAL_NOT_FOUND',
        message: `Attester credential ${sig.credentialId} not found in manifest`,
      }
    }
    if (cred.algorithm !== sig.algorithm || !cred.publicKeyRaw) {
      return {
        ok: false,
        code: 'ATTESTER_SIGNATURE_INVALID',
        message: 'Attester credential algorithm or raw PQ public key does not match signature metadata',
      }
    }
    if (!constantTimeEqual(utf8Encode(cred.keyFingerprint.toLowerCase()), utf8Encode(sig.keyFingerprint.toLowerCase()))) {
      return {
        ok: false,
        code: 'ATTESTER_SIGNATURE_INVALID',
        message: 'Attester key fingerprint mismatch',
      }
    }

    let credentialStatus: PeerAttesterCredentialStatus = 'active'
    if (cred.status === 'revoked' || cred.revokedAt) {
      const revokedSec = parseIsoToUnixSeconds(cred.revokedAt)
      // Fail closed if revokedAt is missing or revoked at/before issuedAt
      if (revokedSec === null || revokedSec <= issuedAt) {
        return {
          ok: false,
          code: 'ATTESTER_CREDENTIAL_REVOKED_BEFORE_ISSUE',
          message: 'Attester credential was revoked on or before the attestation issue time',
          credentialStatus: 'revoked_before_issue',
        }
      }
      credentialStatus = 'revoked_after_issue'
    }

    return {
      ok: true,
      publicKeyBase64Url: cred.publicKeyRaw,
      credentialStatus,
      manifestGenesisFingerprint: attesterManifest.identity.genesisFingerprint.toLowerCase(),
    }
  }

  const pinned = pinnedPqKeys!.find(
    (k) =>
      k.algorithm === sig.algorithm &&
      (!k.credentialId || k.credentialId === sig.credentialId) &&
      (!k.keyFingerprint || k.keyFingerprint.toLowerCase() === sig.keyFingerprint.toLowerCase()),
  )
  if (!pinned) {
    return {
      ok: false,
      code: 'ATTESTER_CREDENTIAL_NOT_FOUND',
      message: 'No matching pinned PQ key found for attester signature',
    }
  }

  return {
    ok: true,
    publicKeyBase64Url: pinned.publicKeyRaw,
    credentialStatus: 'pinned_key',
    manifestGenesisFingerprint: null,
  }
}

export async function verifyPeerAttestation(
  attestation: unknown,
  options: VerifyPeerAttestationOptions,
): Promise<PeerAttestationVerificationResult> {
  const validated = validateAttestationClaims(attestation)
  if (!validated.ok) {
    return makeFailResult(validated.code, validated.message)
  }
  const claims = validated.claims
  const raw = attestation as Record<string, unknown>
  const sig = raw.attesterSignature as PeerAttestation['attesterSignature'] | undefined
  if (
    !sig ||
    typeof sig !== 'object' ||
    Array.isArray(sig) ||
    typeof sig.credentialId !== 'string' ||
    sig.credentialId.trim().length === 0 ||
    sig.credentialId.length > 256 ||
    !isAllowedPqAlgorithm(sig.algorithm) ||
    typeof sig.keyFingerprint !== 'string' ||
    !SHA384_HEX_RE.test(sig.keyFingerprint) ||
    typeof sig.signature !== 'string' ||
    sig.signature.length === 0 ||
    sig.signature.length > 16_384
  ) {
    return makeFailResult('SCHEMA_INVALID', 'Invalid or missing attesterSignature metadata')
  }

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000)
  const skew = options.clockSkewSeconds ?? 60
  if (!Number.isFinite(now) || !Number.isFinite(skew) || skew < 0) {
    return makeFailResult('SCHEMA_INVALID', 'nowSeconds must be finite and clockSkewSeconds must be a non-negative finite number')
  }

  const canonicalBytes = buildPeerAttestationCanonicalBytes(claims)
  const attestationHash = await sha384Hex(canonicalBytes)

  const baseMeta = {
    attestationHash,
    attestationId: claims.attestationId,
    attesterIdentity: claims.attesterIdentity,
    subjectIdentity: claims.subjectIdentity,
    subjectGenesisFingerprint: claims.subjectGenesisFingerprint,
    category: claims.category,
    statement: claims.statement,
    issuedAt: claims.issuedAt,
    expiresAt: claims.expiresAt,
  }

  // Cross-check caller expectations before or alongside crypto verification
  if (
    options.expectedAttesterIdentity &&
    claims.attesterIdentity.toLowerCase() !== options.expectedAttesterIdentity.toLowerCase()
  ) {
    return makeFailResult('ATTESTER_MISMATCH', 'Attester identity does not match expectedAttesterIdentity', baseMeta)
  }
  if (
    options.expectedSubjectIdentity &&
    claims.subjectIdentity.toLowerCase() !== options.expectedSubjectIdentity.toLowerCase()
  ) {
    return makeFailResult('SUBJECT_MISMATCH', 'Subject identity does not match expectedSubjectIdentity', baseMeta)
  }
  if (
    options.expectedSubjectGenesisFingerprint &&
    claims.subjectGenesisFingerprint !== options.expectedSubjectGenesisFingerprint.toLowerCase()
  ) {
    return makeFailResult(
      'SUBJECT_MISMATCH',
      'Subject genesis fingerprint does not match expectedSubjectGenesisFingerprint',
      baseMeta,
    )
  }
  if (options.expectedCategory && claims.category !== options.expectedCategory) {
    return makeFailResult(
      'CATEGORY_MISMATCH',
      `Attestation category "${claims.category}" does not match expected "${options.expectedCategory}"`,
      baseMeta,
    )
  }
  if (options.expectedContentSha256) {
    if (!claims.contentSha256 || claims.contentSha256 !== options.expectedContentSha256.toLowerCase()) {
      return makeFailResult(
        'CONTENT_HASH_MISMATCH',
        'Attestation contentSha256 is missing or does not match expectedContentSha256',
        baseMeta,
      )
    }
  }

  // Optional subject manifest binding check
  if (options.subjectManifest) {
    if (
      !options.subjectManifest.identity ||
      typeof options.subjectManifest.identity.urn !== 'string' ||
      typeof options.subjectManifest.identity.genesisFingerprint !== 'string' ||
      options.subjectManifest.identity.urn.toLowerCase() !== claims.subjectIdentity.toLowerCase() ||
      options.subjectManifest.identity.genesisFingerprint.toLowerCase() !== claims.subjectGenesisFingerprint
    ) {
      return makeFailResult(
        'SUBJECT_MANIFEST_MISMATCH',
        'Attestation subject URN or genesis fingerprint does not match subjectManifest',
        baseMeta,
      )
    }
  }

  const keyResolution = resolveAttesterPqKey(sig, claims.attesterIdentity, claims.issuedAt, options)
  if (!keyResolution.ok) {
    return makeFailResult(keyResolution.code, keyResolution.message, {
      ...baseMeta,
      attesterCredentialStatus: keyResolution.credentialStatus ?? 'unknown',
    })
  }

  // Enforce non-self genesis fingerprint against the attester manifest as well
  if (keyResolution.manifestGenesisFingerprint) {
    if (
      claims.attesterGenesisFingerprint &&
      claims.attesterGenesisFingerprint !== keyResolution.manifestGenesisFingerprint
    ) {
      return makeFailResult(
        'ATTESTER_MANIFEST_MISMATCH',
        'Attestation attesterGenesisFingerprint does not match attesterManifest',
        { ...baseMeta, attesterCredentialStatus: keyResolution.credentialStatus },
      )
    }
    if (keyResolution.manifestGenesisFingerprint === claims.subjectGenesisFingerprint) {
      return makeFailResult(
        'SELF_ATTESTATION_FORBIDDEN',
        'Attester manifest genesis fingerprint matches subjectGenesisFingerprint',
        { ...baseMeta, attesterCredentialStatus: keyResolution.credentialStatus },
      )
    }
  }

  // Verify pinned/manifest key fingerprint matches raw public key bytes
  let derivedFp: string
  try {
    derivedFp = await computePqKeyFingerprint(sig.algorithm, keyResolution.publicKeyBase64Url)
  } catch {
    return makeFailResult('ATTESTER_SIGNATURE_INVALID', 'Malformed or wrong-length attester PQ public key', {
      ...baseMeta,
      attesterCredentialStatus: keyResolution.credentialStatus,
    })
  }
  if (!constantTimeEqual(utf8Encode(derivedFp), utf8Encode(sig.keyFingerprint.toLowerCase()))) {
    return makeFailResult('ATTESTER_SIGNATURE_INVALID', 'Derived attester key fingerprint does not match signature', {
      ...baseMeta,
      attesterCredentialStatus: keyResolution.credentialStatus,
    })
  }

  let sigBytes: Uint8Array
  let pubKeyBytes: Uint8Array
  try {
    sigBytes = base64UrlToBytes(sig.signature)
    pubKeyBytes = base64UrlToBytes(keyResolution.publicKeyBase64Url)
  } catch {
    return makeFailResult('ATTESTER_SIGNATURE_INVALID', 'Malformed base64url signature or public key', {
      ...baseMeta,
      attesterCredentialStatus: keyResolution.credentialStatus,
    })
  }

  const sigValid = await verifyPqBytes(
    sig.algorithm,
    sigBytes,
    canonicalBytes,
    pubKeyBytes,
    PROOF_PEER_ATTESTATION_DOMAIN,
  )
  if (!sigValid) {
    return makeFailResult('ATTESTER_SIGNATURE_INVALID', 'Attester PQ signature verification failed', {
      ...baseMeta,
      attesterCredentialStatus: keyResolution.credentialStatus,
    })
  }

  // Signature is cryptographically authentic from here onward
  if (options.revokedAttestationIds) {
    const revokedSet = new Set(options.revokedAttestationIds)
    if (revokedSet.has(claims.attestationId) || revokedSet.has(claims.revocationHandle)) {
      return makeFailResult('ATTESTATION_REVOKED', 'Peer attestation has been revoked', {
        ...baseMeta,
        cryptographicallyAuthentic: true,
        temporalStatus: 'revoked',
        attesterCredentialStatus: keyResolution.credentialStatus,
      })
    }
  }

  if (options.rejectRevokedAttesterCredential && keyResolution.credentialStatus === 'revoked_after_issue') {
    return makeFailResult(
      'ATTESTER_CREDENTIAL_REVOKED_AFTER_ISSUE',
      'Attester credential was revoked after this attestation was issued',
      {
        ...baseMeta,
        cryptographicallyAuthentic: true,
        temporalStatus: 'active',
        attesterCredentialStatus: 'revoked_after_issue',
      },
    )
  }

  if (now + skew < claims.issuedAt) {
    return makeFailResult('ATTESTATION_NOT_YET_VALID', 'Peer attestation issuedAt is in the future', {
      ...baseMeta,
      cryptographicallyAuthentic: true,
      temporalStatus: 'not_yet_valid',
      attesterCredentialStatus: keyResolution.credentialStatus,
    })
  }
  if (claims.expiresAt !== null && now - skew >= claims.expiresAt) {
    return makeFailResult('ATTESTATION_EXPIRED', 'Peer attestation has expired', {
      ...baseMeta,
      cryptographicallyAuthentic: true,
      temporalStatus: 'expired',
      attesterCredentialStatus: keyResolution.credentialStatus,
    })
  }

  const subjectDisplay = claims.subjectHandle ? `@${claims.subjectHandle}` : claims.subjectIdentity
  const attesterDisplay = claims.attesterHandle ? `@${claims.attesterHandle}` : claims.attesterIdentity
  return {
    valid: true,
    cryptographicallyAuthentic: true,
    isReputationScore: false,
    canAuthorizeHumanIdentity: false,
    temporalStatus: 'active',
    attesterCredentialStatus: keyResolution.credentialStatus,
    errorCode: null,
    errorMessage: null,
    headline: `Verified peer attestation (${claims.category}): ${attesterDisplay} vouched for ${subjectDisplay}`,
    ...baseMeta,
  }
}
