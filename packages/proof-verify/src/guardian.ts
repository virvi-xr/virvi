/**
 * Virvi Proof Phase 2 — M-of-N Guardian Recovery Protocol (LIV-274).
 *
 * Allows an identity holder to designate established Virvi Proof identities
 * (e.g., 3-of-5) to approve a specific recovery request targeting ONE named
 * proposed replacement credential, with cryptographic protections against:
 *
 * 1. Domain isolation: guardian sets, approvals, and owner objections use
 *    dedicated signing domains and `kind` tags and can NEVER be accepted by
 *    `verifyProof()` as normal human identity proofs.
 * 2. Guardian collusion: threshold M MUST be >= 2 (no 1-of-N takeover), every
 *    guardian set enforces a mandatory owner objection hold window (>= 48h),
 *    and a single valid owner objection unconditionally vetoes recovery even
 *    against an N-of-N colluding guardian set.
 * 3. Credential substitution: every guardian approval cryptographically binds
 *    to `recoveryRequestId`, `guardianSetHash`, `challengeNonce`, and the
 *    exact `proposedCredential` (`credentialId`, `algorithm`, `keyFingerprint`).
 * 4. Duplicate & Sybil counting: guardians are deduplicated by BOTH identity
 *    URN and immutable SHA-384 `guardianGenesisFingerprint`.
 * 5. DoS resistance: forged, expired, or non-guardian approvals are safely
 *    discarded into `rejectedApprovals` without blocking an honest M-of-N
 *    quorum.
 * 6. Conflicting requests: competing recovery approvals targeting different
 *    proposed credentials for the same subject trigger fail-closed
 *    `CONFLICTING_RECOVERY_REQUESTS`.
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

export const PROOF_GUARDIAN_SET_DOMAIN = 'virvi-proof:guardian-set:v1'
export const PROOF_GUARDIAN_APPROVAL_DOMAIN = 'virvi-proof:guardian-approval:v1'
export const PROOF_GUARDIAN_OBJECTION_DOMAIN = 'virvi-proof:guardian-objection:v1'

export const MIN_GUARDIAN_THRESHOLD = 2
export const MAX_GUARDIANS = 15
export const MIN_GUARDIAN_HOLD_HOURS = 48
export const MAX_GUARDIAN_APPROVAL_TTL_SECONDS = 7 * 86_400 // 7 days hard cap

const IDENTITY_URN_RE = /^urn:virvi:identity:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHA384_HEX_RE = /^[0-9a-f]{96}$/i

export interface GuardianPqSignature {
  credentialId: string
  algorithm: AllowedPqAlgorithm
  keyFingerprint: string
  signature: string
}

export interface GuardianDesignation {
  guardianIdentity: string
  guardianGenesisFingerprint: string
  label?: string
}

export interface GuardianSetCommitmentClaims {
  version: 1
  kind: 'guardian_set_commitment'
  setId: string
  policyVersion: number
  subjectIdentity: string
  subjectGenesisFingerprint: string
  threshold: number
  guardians: GuardianDesignation[]
  minHoldHours: number
  issuedAt: number
}

export interface GuardianSetCommitment extends GuardianSetCommitmentClaims {
  subjectSignature: GuardianPqSignature
}

export interface ProposedRecoveryCredential {
  credentialId: string
  algorithm: string
  keyFingerprint: string
}

export interface GuardianRecoveryApprovalClaims {
  version: 1
  kind: 'guardian_recovery_approval'
  approvalId: string
  recoveryRequestId: string
  guardianSetId: string
  guardianSetHash: string
  subjectIdentity: string
  subjectGenesisFingerprint: string
  guardianIdentity: string
  guardianGenesisFingerprint: string
  proposedCredential: ProposedRecoveryCredential
  challengeNonce: string
  issuedAt: number
  expiresAt: number
}

export interface GuardianRecoveryApproval extends GuardianRecoveryApprovalClaims {
  guardianSignature: GuardianPqSignature
}

export interface GuardianRecoveryObjectionClaims {
  version: 1
  kind: 'guardian_recovery_objection'
  objectionId: string
  recoveryRequestId: string
  subjectIdentity: string
  reason: string
  issuedAt: number
}

export interface GuardianRecoveryObjection extends GuardianRecoveryObjectionClaims {
  subjectSignature: GuardianPqSignature
}

export type GuardianRecoveryErrorCode =
  | 'SCHEMA_INVALID'
  | 'GUARDIAN_THRESHOLD_TOO_LOW'
  | 'GUARDIAN_THRESHOLD_INVALID'
  | 'GUARDIAN_HOLD_TOO_SHORT'
  | 'SUBJECT_CANNOT_BE_GUARDIAN'
  | 'DUPLICATE_GUARDIAN_FORBIDDEN'
  | 'POLICY_VERSION_STALE'
  | 'TRUST_ANCHOR_REQUIRED'
  | 'SUBJECT_MANIFEST_MISMATCH'
  | 'SUBJECT_CREDENTIAL_NOT_FOUND'
  | 'SUBJECT_CREDENTIAL_REVOKED'
  | 'SUBJECT_SIGNATURE_INVALID'
  | 'GUARDIAN_APPROVAL_TTL_EXCEEDED'
  | 'GUARDIAN_NOT_DESIGNATED'
  | 'GUARDIAN_MANIFEST_MISSING'
  | 'GUARDIAN_MANIFEST_MISMATCH'
  | 'GUARDIAN_CREDENTIAL_NOT_FOUND'
  | 'GUARDIAN_CREDENTIAL_REVOKED'
  | 'GUARDIAN_SIGNATURE_INVALID'
  | 'GUARDIAN_APPROVAL_EXPIRED'
  | 'GUARDIAN_APPROVAL_NOT_YET_VALID'
  | 'RECOVERY_REQUEST_MISMATCH'
  | 'PROPOSED_CREDENTIAL_MISMATCH'
  | 'GUARDIAN_SET_MISMATCH'
  | 'CHALLENGE_NONCE_MISMATCH'
  | 'DUPLICATE_GUARDIAN_APPROVAL'
  | 'QUORUM_NOT_MET'
  | 'HOLD_WINDOW_ACTIVE'
  | 'RECOVERY_OBJECTED_BY_OWNER'
  | 'CONFLICTING_RECOVERY_REQUESTS'

export interface RejectedGuardianApproval {
  approvalId: string | null
  guardianIdentity: string | null
  errorCode: GuardianRecoveryErrorCode
  errorMessage: string
}

export interface AcceptedGuardianApproval {
  approvalId: string
  guardianIdentity: string
  guardianGenesisFingerprint: string
  issuedAt: number
  expiresAt: number
}

export interface VerifyGuardianRecoveryOptions {
  /** Protected subject's public key manifest. */
  subjectManifest?: PublicKeyManifestV1
  /** Optional pinned PQ keys for the subject (alternative to subjectManifest). */
  subjectPinnedPqKeys?: PinnedPqKey[]
  /** Map from lowercase guardian identity URN to that guardian's public key manifest. */
  guardianManifests: Record<string, PublicKeyManifestV1> | Map<string, PublicKeyManifestV1>
  /** Expected recovery request ID. */
  recoveryRequestId: string
  /** Exact proposed replacement credential being recovered into. */
  proposedCredential: ProposedRecoveryCredential
  /** Challenge nonce bound to this recovery request. */
  challengeNonce: string
  /** Optional minimum acceptable policyVersion to prevent stale-guardian-set rollback. */
  minPolicyVersion?: number
  /** Owner objections submitted during the hold window (any valid one vetoes recovery). */
  objections?: GuardianRecoveryObjection[]
  /**
   * Other active recovery approvals targeting the same subject (e.g., from concurrent requests).
   * If any valid approval targets a different `proposedCredential.keyFingerprint`, recovery
   * fails closed with `CONFLICTING_RECOVERY_REQUESTS`.
   */
  concurrentApprovals?: GuardianRecoveryApproval[]
  nowSeconds?: number
  clockSkewSeconds?: number
}

export type GuardianQuorumStatus =
  | 'executable'
  | 'pending_hold'
  | 'quorum_not_met'
  | 'objected_by_owner'
  | 'conflicting_requests'
  | 'invalid'

export interface GuardianRecoveryQuorumResult {
  /** True ONLY when M-of-N quorum is valid, no valid objection exists, no conflicts exist, AND hold window elapsed. */
  valid: boolean
  executable: boolean
  status: GuardianQuorumStatus
  /** Explicitly false: guardians can NEVER issue normal identity proofs. */
  canIssueNormalIdentityProof: false
  /** Explicitly false: guardians can NEVER bypass the owner hold window. */
  canBypassHoldWindow: false
  errorCode: GuardianRecoveryErrorCode | null
  errorMessage: string | null
  headline: string
  guardianSetHash: string | null
  threshold: number | null
  totalGuardians: number | null
  validApprovalCount: number
  acceptedApprovals: AcceptedGuardianApproval[]
  rejectedApprovals: RejectedGuardianApproval[]
  quorumReachedAt: number | null
  executableAt: number | null
  objectedByOwner: boolean
}

function normalizeGuardianSetClaims(claims: GuardianSetCommitmentClaims): GuardianSetCommitmentClaims {
  return {
    version: 1,
    kind: 'guardian_set_commitment',
    setId: claims.setId,
    policyVersion: claims.policyVersion,
    subjectIdentity: claims.subjectIdentity,
    subjectGenesisFingerprint: claims.subjectGenesisFingerprint.toLowerCase(),
    threshold: claims.threshold,
    guardians: claims.guardians.map((g) => {
      const entry: GuardianDesignation = {
        guardianIdentity: g.guardianIdentity,
        guardianGenesisFingerprint: g.guardianGenesisFingerprint.toLowerCase(),
      }
      if (g.label !== undefined) entry.label = g.label
      return entry
    }),
    minHoldHours: claims.minHoldHours,
    issuedAt: claims.issuedAt,
  }
}

function normalizeApprovalClaims(claims: GuardianRecoveryApprovalClaims): GuardianRecoveryApprovalClaims {
  return {
    version: 1,
    kind: 'guardian_recovery_approval',
    approvalId: claims.approvalId,
    recoveryRequestId: claims.recoveryRequestId,
    guardianSetId: claims.guardianSetId,
    guardianSetHash: claims.guardianSetHash.toLowerCase(),
    subjectIdentity: claims.subjectIdentity,
    subjectGenesisFingerprint: claims.subjectGenesisFingerprint.toLowerCase(),
    guardianIdentity: claims.guardianIdentity,
    guardianGenesisFingerprint: claims.guardianGenesisFingerprint.toLowerCase(),
    proposedCredential: {
      credentialId: claims.proposedCredential.credentialId,
      algorithm: claims.proposedCredential.algorithm,
      keyFingerprint: claims.proposedCredential.keyFingerprint.toLowerCase(),
    },
    challengeNonce: claims.challengeNonce,
    issuedAt: claims.issuedAt,
    expiresAt: claims.expiresAt,
  }
}

function normalizeObjectionClaims(claims: GuardianRecoveryObjectionClaims): GuardianRecoveryObjectionClaims {
  return {
    version: 1,
    kind: 'guardian_recovery_objection',
    objectionId: claims.objectionId,
    recoveryRequestId: claims.recoveryRequestId,
    subjectIdentity: claims.subjectIdentity,
    reason: claims.reason,
    issuedAt: claims.issuedAt,
  }
}

export function buildGuardianSetCanonicalBytes(claims: GuardianSetCommitmentClaims): Uint8Array<ArrayBuffer> {
  return utf8Encode(
    `${PROOF_GUARDIAN_SET_DOMAIN}\n${canonicalJson(normalizeGuardianSetClaims(claims))}`,
  ) as Uint8Array<ArrayBuffer>
}

export async function computeGuardianSetHash(claims: GuardianSetCommitmentClaims): Promise<string> {
  return sha384Hex(buildGuardianSetCanonicalBytes(claims))
}

export function buildGuardianApprovalCanonicalBytes(claims: GuardianRecoveryApprovalClaims): Uint8Array<ArrayBuffer> {
  return utf8Encode(
    `${PROOF_GUARDIAN_APPROVAL_DOMAIN}\n${canonicalJson(normalizeApprovalClaims(claims))}`,
  ) as Uint8Array<ArrayBuffer>
}

export function buildGuardianObjectionCanonicalBytes(claims: GuardianRecoveryObjectionClaims): Uint8Array<ArrayBuffer> {
  return utf8Encode(
    `${PROOF_GUARDIAN_OBJECTION_DOMAIN}\n${canonicalJson(normalizeObjectionClaims(claims))}`,
  ) as Uint8Array<ArrayBuffer>
}

function validateGuardianSetClaims(
  input: unknown,
): { ok: true; claims: GuardianSetCommitmentClaims } | { ok: false; code: GuardianRecoveryErrorCode; message: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'Guardian set commitment must be an object' }
  }
  const c = input as Record<string, unknown>
  if (c.version !== 1 || c.kind !== 'guardian_set_commitment') {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'Unsupported guardian set commitment version or kind' }
  }
  if (typeof c.setId !== 'string' || c.setId.trim().length === 0 || c.setId.length > 128) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'setId must be a non-empty string (<= 128 chars)' }
  }
  if (typeof c.policyVersion !== 'number' || !Number.isInteger(c.policyVersion) || c.policyVersion < 1) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'policyVersion must be an integer >= 1' }
  }
  if (typeof c.subjectIdentity !== 'string' || !IDENTITY_URN_RE.test(c.subjectIdentity)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'subjectIdentity must be a valid urn:virvi:identity:<uuid>' }
  }
  if (typeof c.subjectGenesisFingerprint !== 'string' || !SHA384_HEX_RE.test(c.subjectGenesisFingerprint)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'subjectGenesisFingerprint must be 96-char SHA-384 hex' }
  }
  if (!Array.isArray(c.guardians) || c.guardians.length < MIN_GUARDIAN_THRESHOLD || c.guardians.length > MAX_GUARDIANS) {
    return {
      ok: false,
      code: 'GUARDIAN_THRESHOLD_INVALID',
      message: `guardians must contain between ${MIN_GUARDIAN_THRESHOLD} and ${MAX_GUARDIANS} entries`,
    }
  }
  if (typeof c.threshold !== 'number' || !Number.isInteger(c.threshold)) {
    return { ok: false, code: 'GUARDIAN_THRESHOLD_INVALID', message: 'threshold must be an integer' }
  }
  if (c.threshold < MIN_GUARDIAN_THRESHOLD) {
    return {
      ok: false,
      code: 'GUARDIAN_THRESHOLD_TOO_LOW',
      message: `Guardian threshold M must be at least ${MIN_GUARDIAN_THRESHOLD} to prevent single-guardian takeover`,
    }
  }
  if (c.threshold > c.guardians.length) {
    return {
      ok: false,
      code: 'GUARDIAN_THRESHOLD_INVALID',
      message: 'Guardian threshold M cannot exceed total designated guardians N',
    }
  }
  if (typeof c.minHoldHours !== 'number' || !Number.isInteger(c.minHoldHours) || c.minHoldHours < MIN_GUARDIAN_HOLD_HOURS) {
    return {
      ok: false,
      code: 'GUARDIAN_HOLD_TOO_SHORT',
      message: `minHoldHours must be an integer >= ${MIN_GUARDIAN_HOLD_HOURS} hours`,
    }
  }
  if (typeof c.issuedAt !== 'number' || !Number.isInteger(c.issuedAt) || c.issuedAt <= 0) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'issuedAt must be a positive integer Unix timestamp' }
  }

  const subjectUrnLower = c.subjectIdentity.toLowerCase()
  const subjectFpLower = c.subjectGenesisFingerprint.toLowerCase()
  const seenUrns = new Set<string>()
  const seenFps = new Set<string>()
  const guardians: GuardianDesignation[] = []

  for (const item of c.guardians) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, code: 'SCHEMA_INVALID', message: 'Every guardian entry must be an object' }
    }
    const g = item as Record<string, unknown>
    if (typeof g.guardianIdentity !== 'string' || !IDENTITY_URN_RE.test(g.guardianIdentity)) {
      return { ok: false, code: 'SCHEMA_INVALID', message: 'guardianIdentity must be a valid urn:virvi:identity:<uuid>' }
    }
    if (typeof g.guardianGenesisFingerprint !== 'string' || !SHA384_HEX_RE.test(g.guardianGenesisFingerprint)) {
      return { ok: false, code: 'SCHEMA_INVALID', message: 'guardianGenesisFingerprint must be 96-char SHA-384 hex' }
    }
    if (g.label !== undefined && (typeof g.label !== 'string' || g.label.length > 64)) {
      return { ok: false, code: 'SCHEMA_INVALID', message: 'guardian label must be <= 64 chars' }
    }
    const gUrn = g.guardianIdentity.toLowerCase()
    const gFp = g.guardianGenesisFingerprint.toLowerCase()
    if (gUrn === subjectUrnLower || gFp === subjectFpLower) {
      return {
        ok: false,
        code: 'SUBJECT_CANNOT_BE_GUARDIAN',
        message: 'Subject identity cannot designate itself as a guardian',
      }
    }
    if (seenUrns.has(gUrn) || seenFps.has(gFp)) {
      return {
        ok: false,
        code: 'DUPLICATE_GUARDIAN_FORBIDDEN',
        message: 'Duplicate guardian identity or genesis fingerprint in guardian set',
      }
    }
    seenUrns.add(gUrn)
    seenFps.add(gFp)
    guardians.push({
      guardianIdentity: g.guardianIdentity,
      guardianGenesisFingerprint: gFp,
      ...(g.label !== undefined ? { label: g.label as string } : {}),
    })
  }

  return {
    ok: true,
    claims: normalizeGuardianSetClaims({
      version: 1,
      kind: 'guardian_set_commitment',
      setId: c.setId,
      policyVersion: c.policyVersion,
      subjectIdentity: c.subjectIdentity,
      subjectGenesisFingerprint: c.subjectGenesisFingerprint,
      threshold: c.threshold,
      guardians,
      minHoldHours: c.minHoldHours,
      issuedAt: c.issuedAt,
    }),
  }
}

function validateApprovalClaims(
  input: unknown,
): { ok: true; claims: GuardianRecoveryApprovalClaims } | { ok: false; code: GuardianRecoveryErrorCode; message: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'Guardian approval must be an object' }
  }
  const c = input as Record<string, unknown>
  if (c.version !== 1 || c.kind !== 'guardian_recovery_approval') {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'Unsupported guardian approval version or kind' }
  }
  if (typeof c.approvalId !== 'string' || c.approvalId.trim().length === 0 || c.approvalId.length > 128) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'approvalId must be a non-empty string' }
  }
  if (typeof c.recoveryRequestId !== 'string' || c.recoveryRequestId.trim().length === 0 || c.recoveryRequestId.length > 128) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'recoveryRequestId must be a non-empty string' }
  }
  if (typeof c.guardianSetId !== 'string' || c.guardianSetId.trim().length === 0 || c.guardianSetId.length > 128) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'guardianSetId must be a non-empty string' }
  }
  if (typeof c.guardianSetHash !== 'string' || !SHA384_HEX_RE.test(c.guardianSetHash)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'guardianSetHash must be 96-char SHA-384 hex' }
  }
  if (typeof c.subjectIdentity !== 'string' || !IDENTITY_URN_RE.test(c.subjectIdentity)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'subjectIdentity must be a valid URN' }
  }
  if (typeof c.subjectGenesisFingerprint !== 'string' || !SHA384_HEX_RE.test(c.subjectGenesisFingerprint)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'subjectGenesisFingerprint must be 96-char SHA-384 hex' }
  }
  if (typeof c.guardianIdentity !== 'string' || !IDENTITY_URN_RE.test(c.guardianIdentity)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'guardianIdentity must be a valid URN' }
  }
  if (typeof c.guardianGenesisFingerprint !== 'string' || !SHA384_HEX_RE.test(c.guardianGenesisFingerprint)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'guardianGenesisFingerprint must be 96-char SHA-384 hex' }
  }
  if (
    c.guardianIdentity.toLowerCase() === c.subjectIdentity.toLowerCase() ||
    c.guardianGenesisFingerprint.toLowerCase() === c.subjectGenesisFingerprint.toLowerCase()
  ) {
    return { ok: false, code: 'SUBJECT_CANNOT_BE_GUARDIAN', message: 'Subject cannot approve its own guardian recovery' }
  }
  const pc = c.proposedCredential as Record<string, unknown> | undefined
  if (
    !pc ||
    typeof pc !== 'object' ||
    typeof pc.credentialId !== 'string' ||
    pc.credentialId.trim().length === 0 ||
    typeof pc.algorithm !== 'string' ||
    pc.algorithm.trim().length === 0 ||
    typeof pc.keyFingerprint !== 'string' ||
    !SHA384_HEX_RE.test(pc.keyFingerprint)
  ) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'proposedCredential must specify credentialId, algorithm, and SHA-384 keyFingerprint' }
  }
  if (typeof c.challengeNonce !== 'string' || c.challengeNonce.trim().length < 16 || c.challengeNonce.length > 256) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'challengeNonce must be 16-256 chars' }
  }
  if (
    typeof c.issuedAt !== 'number' ||
    !Number.isInteger(c.issuedAt) ||
    c.issuedAt <= 0 ||
    typeof c.expiresAt !== 'number' ||
    !Number.isInteger(c.expiresAt) ||
    c.expiresAt <= c.issuedAt
  ) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'issuedAt and expiresAt must be valid integers with expiresAt > issuedAt' }
  }
  if (c.expiresAt - c.issuedAt > MAX_GUARDIAN_APPROVAL_TTL_SECONDS) {
    return {
      ok: false,
      code: 'GUARDIAN_APPROVAL_TTL_EXCEEDED',
      message: `Guardian approval TTL exceeds hard cap of ${MAX_GUARDIAN_APPROVAL_TTL_SECONDS} seconds`,
    }
  }

  return {
    ok: true,
    claims: normalizeApprovalClaims({
      version: 1,
      kind: 'guardian_recovery_approval',
      approvalId: c.approvalId,
      recoveryRequestId: c.recoveryRequestId,
      guardianSetId: c.guardianSetId,
      guardianSetHash: c.guardianSetHash,
      subjectIdentity: c.subjectIdentity,
      subjectGenesisFingerprint: c.subjectGenesisFingerprint,
      guardianIdentity: c.guardianIdentity,
      guardianGenesisFingerprint: c.guardianGenesisFingerprint,
      proposedCredential: {
        credentialId: pc.credentialId,
        algorithm: pc.algorithm,
        keyFingerprint: pc.keyFingerprint,
      },
      challengeNonce: c.challengeNonce,
      issuedAt: c.issuedAt,
      expiresAt: c.expiresAt,
    }),
  }
}

function validateObjectionClaims(
  input: unknown,
): { ok: true; claims: GuardianRecoveryObjectionClaims } | { ok: false; code: GuardianRecoveryErrorCode; message: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'Owner objection must be an object' }
  }
  const c = input as Record<string, unknown>
  if (c.version !== 1 || c.kind !== 'guardian_recovery_objection') {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'Unsupported objection version or kind' }
  }
  if (typeof c.objectionId !== 'string' || c.objectionId.trim().length === 0 || c.objectionId.length > 128) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'objectionId must be non-empty' }
  }
  if (typeof c.recoveryRequestId !== 'string' || c.recoveryRequestId.trim().length === 0 || c.recoveryRequestId.length > 128) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'recoveryRequestId must be non-empty' }
  }
  if (typeof c.subjectIdentity !== 'string' || !IDENTITY_URN_RE.test(c.subjectIdentity)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'subjectIdentity must be a valid URN' }
  }
  if (typeof c.reason !== 'string' || c.reason.trim().length === 0 || c.reason.length > 500) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'reason must be a non-empty string (<= 500 chars)' }
  }
  if (typeof c.issuedAt !== 'number' || !Number.isInteger(c.issuedAt) || c.issuedAt <= 0) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'issuedAt must be a positive integer' }
  }

  return {
    ok: true,
    claims: normalizeObjectionClaims({
      version: 1,
      kind: 'guardian_recovery_objection',
      objectionId: c.objectionId,
      recoveryRequestId: c.recoveryRequestId,
      subjectIdentity: c.subjectIdentity,
      reason: c.reason,
      issuedAt: c.issuedAt,
    }),
  }
}

function isValidPqSignatureShape(sig: unknown): sig is GuardianPqSignature {
  if (!sig || typeof sig !== 'object' || Array.isArray(sig)) return false
  const s = sig as Record<string, unknown>
  return (
    typeof s.credentialId === 'string' &&
    s.credentialId.trim().length > 0 &&
    s.credentialId.length <= 256 &&
    isAllowedPqAlgorithm(s.algorithm) &&
    typeof s.keyFingerprint === 'string' &&
    SHA384_HEX_RE.test(s.keyFingerprint) &&
    typeof s.signature === 'string' &&
    s.signature.length > 0 &&
    s.signature.length <= 16_384
  )
}

function parseIsoSeconds(iso: string | null | undefined): number | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null
}

async function verifyPqSignatureAgainstManifestOrPinned(params: {
  sig: GuardianPqSignature
  expectedIdentityUrn: string
  expectedGenesisFingerprint?: string
  canonicalBytes: Uint8Array<ArrayBuffer>
  domain: string
  issuedAt: number
  manifest?: PublicKeyManifestV1
  pinnedPqKeys?: PinnedPqKey[]
  requireActiveCredentialNow?: boolean
  kind: 'subject' | 'guardian'
}): Promise<{ ok: true } | { ok: false; code: GuardianRecoveryErrorCode; message: string }> {
  const { sig, expectedIdentityUrn, expectedGenesisFingerprint, canonicalBytes, domain, issuedAt, manifest, pinnedPqKeys, kind } = params
  let pubKeyBase64Url: string | null = null

  if (manifest) {
    if (
      !manifest.identity ||
      typeof manifest.identity.urn !== 'string' ||
      typeof manifest.identity.genesisFingerprint !== 'string' ||
      !Array.isArray(manifest.credentials)
    ) {
      return {
        ok: false,
        code: kind === 'subject' ? 'SUBJECT_MANIFEST_MISMATCH' : 'GUARDIAN_MANIFEST_MISMATCH',
        message: `${kind} manifest is malformed`,
      }
    }
    if (manifest.identity.urn.toLowerCase() !== expectedIdentityUrn.toLowerCase()) {
      return {
        ok: false,
        code: kind === 'subject' ? 'SUBJECT_MANIFEST_MISMATCH' : 'GUARDIAN_MANIFEST_MISMATCH',
        message: `${kind} manifest URN does not match expected identity`,
      }
    }
    if (
      expectedGenesisFingerprint &&
      manifest.identity.genesisFingerprint.toLowerCase() !== expectedGenesisFingerprint.toLowerCase()
    ) {
      return {
        ok: false,
        code: kind === 'subject' ? 'SUBJECT_MANIFEST_MISMATCH' : 'GUARDIAN_MANIFEST_MISMATCH',
        message: `${kind} manifest genesis fingerprint does not match commitment`,
      }
    }
    const cred = manifest.credentials.find(
      (c) => c.id === sig.credentialId || c.reference === sig.credentialId,
    )
    if (!cred) {
      return {
        ok: false,
        code: kind === 'subject' ? 'SUBJECT_CREDENTIAL_NOT_FOUND' : 'GUARDIAN_CREDENTIAL_NOT_FOUND',
        message: `${kind} credential ${sig.credentialId} not found in manifest`,
      }
    }
    if (cred.algorithm !== sig.algorithm || !cred.publicKeyRaw) {
      return {
        ok: false,
        code: kind === 'subject' ? 'SUBJECT_SIGNATURE_INVALID' : 'GUARDIAN_SIGNATURE_INVALID',
        message: `${kind} credential algorithm or raw PQ key mismatch`,
      }
    }
    if (!constantTimeEqual(utf8Encode(cred.keyFingerprint.toLowerCase()), utf8Encode(sig.keyFingerprint.toLowerCase()))) {
      return {
        ok: false,
        code: kind === 'subject' ? 'SUBJECT_SIGNATURE_INVALID' : 'GUARDIAN_SIGNATURE_INVALID',
        message: `${kind} key fingerprint mismatch`,
      }
    }
    if (cred.status === 'revoked' || cred.revokedAt) {
      const revSec = parseIsoSeconds(cred.revokedAt)
      if (params.requireActiveCredentialNow || revSec === null || revSec <= issuedAt) {
        return {
          ok: false,
          code: kind === 'subject' ? 'SUBJECT_CREDENTIAL_REVOKED' : 'GUARDIAN_CREDENTIAL_REVOKED',
          message: `${kind} signing credential is revoked`,
        }
      }
    }
    pubKeyBase64Url = cred.publicKeyRaw
  } else if (pinnedPqKeys && pinnedPqKeys.length > 0) {
    const pinned = pinnedPqKeys.find(
      (k) =>
        k.algorithm === sig.algorithm &&
        (!k.credentialId || k.credentialId === sig.credentialId) &&
        (!k.keyFingerprint || k.keyFingerprint.toLowerCase() === sig.keyFingerprint.toLowerCase()),
    )
    if (!pinned) {
      return {
        ok: false,
        code: kind === 'subject' ? 'SUBJECT_CREDENTIAL_NOT_FOUND' : 'GUARDIAN_CREDENTIAL_NOT_FOUND',
        message: `No matching pinned PQ key for ${kind}`,
      }
    }
    pubKeyBase64Url = pinned.publicKeyRaw
  } else {
    return {
      ok: false,
      code: kind === 'subject' ? 'TRUST_ANCHOR_REQUIRED' : 'GUARDIAN_MANIFEST_MISSING',
      message: `Missing manifest/trust anchor for ${kind}`,
    }
  }

  let derivedFp: string
  try {
    derivedFp = await computePqKeyFingerprint(sig.algorithm, pubKeyBase64Url)
  } catch {
    return {
      ok: false,
      code: kind === 'subject' ? 'SUBJECT_SIGNATURE_INVALID' : 'GUARDIAN_SIGNATURE_INVALID',
      message: `Malformed or wrong-length ${kind} PQ public key`,
    }
  }
  if (!constantTimeEqual(utf8Encode(derivedFp), utf8Encode(sig.keyFingerprint.toLowerCase()))) {
    return {
      ok: false,
      code: kind === 'subject' ? 'SUBJECT_SIGNATURE_INVALID' : 'GUARDIAN_SIGNATURE_INVALID',
      message: `Derived ${kind} key fingerprint does not match signature`,
    }
  }

  let sigBytes: Uint8Array
  let pubKeyBytes: Uint8Array
  try {
    sigBytes = base64UrlToBytes(sig.signature)
    pubKeyBytes = base64UrlToBytes(pubKeyBase64Url)
  } catch {
    return {
      ok: false,
      code: kind === 'subject' ? 'SUBJECT_SIGNATURE_INVALID' : 'GUARDIAN_SIGNATURE_INVALID',
      message: `Malformed base64url signature or public key for ${kind}`,
    }
  }

  const ok = await verifyPqBytes(sig.algorithm, sigBytes, canonicalBytes, pubKeyBytes, domain)
  if (!ok) {
    return {
      ok: false,
      code: kind === 'subject' ? 'SUBJECT_SIGNATURE_INVALID' : 'GUARDIAN_SIGNATURE_INVALID',
      message: `${kind} PQ signature verification failed`,
    }
  }
  return { ok: true }
}

export async function signGuardianSetCommitment(
  claims: GuardianSetCommitmentClaims,
  signer: {
    credentialId: string
    algorithm: AllowedPqAlgorithm
    publicKeyBase64Url: string
    secretKey: Uint8Array
  },
): Promise<GuardianSetCommitment> {
  const validated = validateGuardianSetClaims(claims)
  if (!validated.ok) throw new Error(`${validated.code}: ${validated.message}`)
  if (!isAllowedPqAlgorithm(signer.algorithm)) {
    throw new Error(`Unsupported PQ algorithm: ${String(signer.algorithm)}`)
  }
  const canonicalBytes = buildGuardianSetCanonicalBytes(validated.claims)
  const keyFingerprint = await computePqKeyFingerprint(signer.algorithm, signer.publicKeyBase64Url)
  const sigBytes = await signPqBytes(signer.algorithm, canonicalBytes, signer.secretKey, PROOF_GUARDIAN_SET_DOMAIN)
  return {
    ...validated.claims,
    subjectSignature: {
      credentialId: signer.credentialId,
      algorithm: signer.algorithm,
      keyFingerprint,
      signature: bytesToBase64Url(sigBytes),
    },
  }
}

export async function signGuardianRecoveryApproval(
  claims: GuardianRecoveryApprovalClaims,
  signer: {
    credentialId: string
    algorithm: AllowedPqAlgorithm
    publicKeyBase64Url: string
    secretKey: Uint8Array
  },
): Promise<GuardianRecoveryApproval> {
  const validated = validateApprovalClaims(claims)
  if (!validated.ok) throw new Error(`${validated.code}: ${validated.message}`)
  if (!isAllowedPqAlgorithm(signer.algorithm)) {
    throw new Error(`Unsupported PQ algorithm: ${String(signer.algorithm)}`)
  }
  const canonicalBytes = buildGuardianApprovalCanonicalBytes(validated.claims)
  const keyFingerprint = await computePqKeyFingerprint(signer.algorithm, signer.publicKeyBase64Url)
  const sigBytes = await signPqBytes(signer.algorithm, canonicalBytes, signer.secretKey, PROOF_GUARDIAN_APPROVAL_DOMAIN)
  return {
    ...validated.claims,
    guardianSignature: {
      credentialId: signer.credentialId,
      algorithm: signer.algorithm,
      keyFingerprint,
      signature: bytesToBase64Url(sigBytes),
    },
  }
}

export async function signGuardianRecoveryObjection(
  claims: GuardianRecoveryObjectionClaims,
  signer: {
    credentialId: string
    algorithm: AllowedPqAlgorithm
    publicKeyBase64Url: string
    secretKey: Uint8Array
  },
): Promise<GuardianRecoveryObjection> {
  const validated = validateObjectionClaims(claims)
  if (!validated.ok) throw new Error(`${validated.code}: ${validated.message}`)
  if (!isAllowedPqAlgorithm(signer.algorithm)) {
    throw new Error(`Unsupported PQ algorithm: ${String(signer.algorithm)}`)
  }
  const canonicalBytes = buildGuardianObjectionCanonicalBytes(validated.claims)
  const keyFingerprint = await computePqKeyFingerprint(signer.algorithm, signer.publicKeyBase64Url)
  const sigBytes = await signPqBytes(signer.algorithm, canonicalBytes, signer.secretKey, PROOF_GUARDIAN_OBJECTION_DOMAIN)
  return {
    ...validated.claims,
    subjectSignature: {
      credentialId: signer.credentialId,
      algorithm: signer.algorithm,
      keyFingerprint,
      signature: bytesToBase64Url(sigBytes),
    },
  }
}

function getGuardianManifest(
  manifests: VerifyGuardianRecoveryOptions['guardianManifests'],
  urn: string,
): PublicKeyManifestV1 | undefined {
  if (!manifests || typeof manifests !== 'object') return undefined
  const lower = urn.toLowerCase()
  if (manifests instanceof Map) {
    return manifests.get(urn) ?? manifests.get(lower)
  }
  if (Object.prototype.hasOwnProperty.call(manifests, urn)) return manifests[urn]
  if (Object.prototype.hasOwnProperty.call(manifests, lower)) return manifests[lower]
  for (const [k, v] of Object.entries(manifests)) {
    if (k.toLowerCase() === lower) return v
  }
  return undefined
}

function makeQuorumResult(
  partial: Partial<GuardianRecoveryQuorumResult> & {
    status: GuardianQuorumStatus
    headline: string
  },
): GuardianRecoveryQuorumResult {
  return {
    valid: false,
    executable: false,
    canIssueNormalIdentityProof: false,
    canBypassHoldWindow: false,
    errorCode: null,
    errorMessage: null,
    guardianSetHash: null,
    threshold: null,
    totalGuardians: null,
    validApprovalCount: 0,
    acceptedApprovals: [],
    rejectedApprovals: [],
    quorumReachedAt: null,
    executableAt: null,
    objectedByOwner: false,
    ...partial,
  }
}

export async function verifyGuardianRecoveryQuorum(
  guardianSet: unknown,
  approvals: unknown[],
  options: VerifyGuardianRecoveryOptions,
): Promise<GuardianRecoveryQuorumResult> {
  if (!Array.isArray(approvals)) {
    return makeQuorumResult({
      status: 'invalid',
      errorCode: 'SCHEMA_INVALID',
      errorMessage: 'Guardian approvals must be an array',
      headline: 'Invalid guardian recovery inputs (SCHEMA_INVALID)',
    })
  }
  if (
    !options ||
    !options.proposedCredential ||
    typeof options.proposedCredential.keyFingerprint !== 'string' ||
    typeof options.proposedCredential.credentialId !== 'string' ||
    typeof options.proposedCredential.algorithm !== 'string'
  ) {
    return makeQuorumResult({
      status: 'invalid',
      errorCode: 'SCHEMA_INVALID',
      errorMessage: 'proposedCredential must be provided with credentialId, algorithm, and keyFingerprint',
      headline: 'Invalid guardian recovery inputs (SCHEMA_INVALID)',
    })
  }
  const setValidated = validateGuardianSetClaims(guardianSet)
  if (!setValidated.ok) {
    return makeQuorumResult({
      status: 'invalid',
      errorCode: setValidated.code,
      errorMessage: setValidated.message,
      headline: `Invalid guardian set (${setValidated.code})`,
    })
  }
  const setClaims = setValidated.claims
  const rawSet = guardianSet as Record<string, unknown>
  if (!isValidPqSignatureShape(rawSet.subjectSignature)) {
    return makeQuorumResult({
      status: 'invalid',
      errorCode: 'SCHEMA_INVALID',
      errorMessage: 'Guardian set commitment missing valid subjectSignature',
      headline: 'Invalid guardian set (SCHEMA_INVALID)',
    })
  }
  if (
    options.minPolicyVersion !== undefined &&
    (!Number.isInteger(options.minPolicyVersion) || setClaims.policyVersion < options.minPolicyVersion)
  ) {
    return makeQuorumResult({
      status: 'invalid',
      errorCode: 'POLICY_VERSION_STALE',
      errorMessage: `Guardian set policyVersion ${setClaims.policyVersion} is older than required ${options.minPolicyVersion}`,
      headline: 'Guardian set policy version is stale',
    })
  }

  const setCanonicalBytes = buildGuardianSetCanonicalBytes(setClaims)
  const guardianSetHash = await sha384Hex(setCanonicalBytes)

  const setSigCheck = await verifyPqSignatureAgainstManifestOrPinned({
    sig: rawSet.subjectSignature,
    expectedIdentityUrn: setClaims.subjectIdentity,
    expectedGenesisFingerprint: setClaims.subjectGenesisFingerprint,
    canonicalBytes: setCanonicalBytes,
    domain: PROOF_GUARDIAN_SET_DOMAIN,
    issuedAt: setClaims.issuedAt,
    manifest: options.subjectManifest,
    pinnedPqKeys: options.subjectPinnedPqKeys,
    kind: 'subject',
  })
  if (!setSigCheck.ok) {
    return makeQuorumResult({
      status: 'invalid',
      errorCode: setSigCheck.code,
      errorMessage: setSigCheck.message,
      headline: `Guardian set verification failed (${setSigCheck.code})`,
      guardianSetHash,
      threshold: setClaims.threshold,
      totalGuardians: setClaims.guardians.length,
    })
  }

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000)
  const skew = options.clockSkewSeconds ?? 60
  if (!Number.isFinite(now) || !Number.isFinite(skew) || skew < 0) {
    return makeQuorumResult({
      status: 'invalid',
      errorCode: 'SCHEMA_INVALID',
      errorMessage: 'nowSeconds must be finite and clockSkewSeconds must be a non-negative finite number',
      headline: 'Invalid verification clock options (SCHEMA_INVALID)',
      guardianSetHash,
      threshold: setClaims.threshold,
      totalGuardians: setClaims.guardians.length,
    })
  }

  // 1. Check owner objections FIRST — a single valid active-credential objection vetoes recovery unconditionally
  if (options.objections && options.objections.length > 0) {
    for (const obj of options.objections) {
      const objVal = validateObjectionClaims(obj)
      if (!objVal.ok) continue
      const objRaw = obj as unknown as Record<string, unknown>
      if (!isValidPqSignatureShape(objRaw.subjectSignature)) continue
      if (
        objVal.claims.recoveryRequestId !== options.recoveryRequestId ||
        objVal.claims.subjectIdentity.toLowerCase() !== setClaims.subjectIdentity.toLowerCase()
      ) {
        continue
      }
      const objCheck = await verifyPqSignatureAgainstManifestOrPinned({
        sig: objRaw.subjectSignature,
        expectedIdentityUrn: setClaims.subjectIdentity,
        expectedGenesisFingerprint: setClaims.subjectGenesisFingerprint,
        canonicalBytes: buildGuardianObjectionCanonicalBytes(objVal.claims),
        domain: PROOF_GUARDIAN_OBJECTION_DOMAIN,
        issuedAt: objVal.claims.issuedAt,
        manifest: options.subjectManifest,
        pinnedPqKeys: options.subjectPinnedPqKeys,
        requireActiveCredentialNow: true,
        kind: 'subject',
      })
      if (objCheck.ok) {
        return makeQuorumResult({
          status: 'objected_by_owner',
          errorCode: 'RECOVERY_OBJECTED_BY_OWNER',
          errorMessage: `Owner objected to recovery request: ${objVal.claims.reason}`,
          headline: 'Recovery vetoed by legitimate identity owner',
          guardianSetHash,
          threshold: setClaims.threshold,
          totalGuardians: setClaims.guardians.length,
          objectedByOwner: true,
        })
      }
    }
  }

  // Build designated guardian lookup tables (by URN and genesis fingerprint)
  const designatedByUrn = new Map<string, GuardianDesignation>()
  for (const g of setClaims.guardians) {
    designatedByUrn.set(g.guardianIdentity.toLowerCase(), g)
  }

  const expectedProposedFp = options.proposedCredential.keyFingerprint.toLowerCase()

  // 2. Detect conflicting recovery requests (valid designated-guardian approvals targeting a different proposed key)
  if (options.concurrentApprovals && options.concurrentApprovals.length > 0) {
    for (const other of options.concurrentApprovals) {
      const val = validateApprovalClaims(other)
      if (!val.ok) continue
      const raw = other as unknown as Record<string, unknown>
      if (!isValidPqSignatureShape(raw.guardianSignature)) continue
      const ac = val.claims
      if (
        ac.subjectIdentity.toLowerCase() !== setClaims.subjectIdentity.toLowerCase() ||
        ac.guardianSetId !== setClaims.setId ||
        ac.guardianSetHash !== guardianSetHash
      ) {
        continue
      }
      if (ac.proposedCredential.keyFingerprint === expectedProposedFp) continue
      if (now - skew >= ac.expiresAt) continue
      const des = designatedByUrn.get(ac.guardianIdentity.toLowerCase())
      if (!des || des.guardianGenesisFingerprint !== ac.guardianGenesisFingerprint) continue
      const gManifest = getGuardianManifest(options.guardianManifests, ac.guardianIdentity)
      if (!gManifest) continue
      const sigOk = await verifyPqSignatureAgainstManifestOrPinned({
        sig: raw.guardianSignature,
        expectedIdentityUrn: ac.guardianIdentity,
        expectedGenesisFingerprint: ac.guardianGenesisFingerprint,
        canonicalBytes: buildGuardianApprovalCanonicalBytes(ac),
        domain: PROOF_GUARDIAN_APPROVAL_DOMAIN,
        issuedAt: ac.issuedAt,
        manifest: gManifest,
        kind: 'guardian',
      })
      if (sigOk.ok) {
        return makeQuorumResult({
          status: 'conflicting_requests',
          errorCode: 'CONFLICTING_RECOVERY_REQUESTS',
          errorMessage: 'Conflicting active guardian approval targets a different proposed credential',
          headline: 'Recovery halted: conflicting recovery requests detected',
          guardianSetHash,
          threshold: setClaims.threshold,
          totalGuardians: setClaims.guardians.length,
        })
      }
    }
  }

  // 3. Evaluate all approvals (DoS-resilient: invalid approvals are recorded in rejectedApprovals without aborting)
  const acceptedApprovals: AcceptedGuardianApproval[] = []
  const rejectedApprovals: RejectedGuardianApproval[] = []
  const seenGuardianUrns = new Set<string>()
  const seenGuardianFps = new Set<string>()

  for (const item of approvals) {
    const rawObj = item && typeof item === 'object' ? (item as Record<string, unknown>) : null
    const rawApprovalId = rawObj && typeof rawObj.approvalId === 'string' ? rawObj.approvalId : null
    const rawGuardianUrn = rawObj && typeof rawObj.guardianIdentity === 'string' ? rawObj.guardianIdentity : null

    const val = validateApprovalClaims(item)
    if (!val.ok) {
      rejectedApprovals.push({
        approvalId: rawApprovalId,
        guardianIdentity: rawGuardianUrn,
        errorCode: val.code,
        errorMessage: val.message,
      })
      continue
    }
    const ac = val.claims
    if (!rawObj || !isValidPqSignatureShape(rawObj.guardianSignature)) {
      rejectedApprovals.push({
        approvalId: ac.approvalId,
        guardianIdentity: ac.guardianIdentity,
        errorCode: 'SCHEMA_INVALID',
        errorMessage: 'Missing or invalid guardianSignature',
      })
      continue
    }
    if (ac.guardianSetId !== setClaims.setId || ac.guardianSetHash !== guardianSetHash) {
      rejectedApprovals.push({
        approvalId: ac.approvalId,
        guardianIdentity: ac.guardianIdentity,
        errorCode: 'GUARDIAN_SET_MISMATCH',
        errorMessage: 'Approval references a different guardian set or hash',
      })
      continue
    }
    if (ac.recoveryRequestId !== options.recoveryRequestId) {
      rejectedApprovals.push({
        approvalId: ac.approvalId,
        guardianIdentity: ac.guardianIdentity,
        errorCode: 'RECOVERY_REQUEST_MISMATCH',
        errorMessage: 'Approval recoveryRequestId does not match expected request',
      })
      continue
    }
    if (
      ac.subjectIdentity.toLowerCase() !== setClaims.subjectIdentity.toLowerCase() ||
      ac.subjectGenesisFingerprint !== setClaims.subjectGenesisFingerprint
    ) {
      rejectedApprovals.push({
        approvalId: ac.approvalId,
        guardianIdentity: ac.guardianIdentity,
        errorCode: 'RECOVERY_REQUEST_MISMATCH',
        errorMessage: 'Approval subject does not match guardian set subject',
      })
      continue
    }
    if (
      ac.proposedCredential.credentialId !== options.proposedCredential.credentialId ||
      ac.proposedCredential.algorithm !== options.proposedCredential.algorithm ||
      ac.proposedCredential.keyFingerprint !== expectedProposedFp
    ) {
      rejectedApprovals.push({
        approvalId: ac.approvalId,
        guardianIdentity: ac.guardianIdentity,
        errorCode: 'PROPOSED_CREDENTIAL_MISMATCH',
        errorMessage: 'Approval targets a different proposed replacement credential',
      })
      continue
    }
    if (ac.challengeNonce !== options.challengeNonce) {
      rejectedApprovals.push({
        approvalId: ac.approvalId,
        guardianIdentity: ac.guardianIdentity,
        errorCode: 'CHALLENGE_NONCE_MISMATCH',
        errorMessage: 'Approval challengeNonce does not match recovery request',
      })
      continue
    }

    const designated = designatedByUrn.get(ac.guardianIdentity.toLowerCase())
    if (!designated || designated.guardianGenesisFingerprint !== ac.guardianGenesisFingerprint) {
      rejectedApprovals.push({
        approvalId: ac.approvalId,
        guardianIdentity: ac.guardianIdentity,
        errorCode: 'GUARDIAN_NOT_DESIGNATED',
        errorMessage: 'Approver is not a designated guardian in this guardian set',
      })
      continue
    }

    if (now + skew < ac.issuedAt) {
      rejectedApprovals.push({
        approvalId: ac.approvalId,
        guardianIdentity: ac.guardianIdentity,
        errorCode: 'GUARDIAN_APPROVAL_NOT_YET_VALID',
        errorMessage: 'Guardian approval issuedAt is in the future',
      })
      continue
    }
    if (now - skew >= ac.expiresAt) {
      rejectedApprovals.push({
        approvalId: ac.approvalId,
        guardianIdentity: ac.guardianIdentity,
        errorCode: 'GUARDIAN_APPROVAL_EXPIRED',
        errorMessage: 'Guardian approval has expired',
      })
      continue
    }

    const gManifest = getGuardianManifest(options.guardianManifests, ac.guardianIdentity)
    const sigCheck = await verifyPqSignatureAgainstManifestOrPinned({
      sig: rawObj.guardianSignature,
      expectedIdentityUrn: ac.guardianIdentity,
      expectedGenesisFingerprint: ac.guardianGenesisFingerprint,
      canonicalBytes: buildGuardianApprovalCanonicalBytes(ac),
      domain: PROOF_GUARDIAN_APPROVAL_DOMAIN,
      issuedAt: ac.issuedAt,
      manifest: gManifest,
      kind: 'guardian',
    })
    if (!sigCheck.ok) {
      rejectedApprovals.push({
        approvalId: ac.approvalId,
        guardianIdentity: ac.guardianIdentity,
        errorCode: sigCheck.code,
        errorMessage: sigCheck.message,
      })
      continue
    }

    // Deduplicate strictly by BOTH guardian URN and genesis fingerprint
    const gUrnLower = ac.guardianIdentity.toLowerCase()
    const gFpLower = ac.guardianGenesisFingerprint.toLowerCase()
    if (seenGuardianUrns.has(gUrnLower) || seenGuardianFps.has(gFpLower)) {
      rejectedApprovals.push({
        approvalId: ac.approvalId,
        guardianIdentity: ac.guardianIdentity,
        errorCode: 'DUPLICATE_GUARDIAN_APPROVAL',
        errorMessage: 'Guardian has already approved this recovery request',
      })
      continue
    }

    seenGuardianUrns.add(gUrnLower)
    seenGuardianFps.add(gFpLower)
    acceptedApprovals.push({
      approvalId: ac.approvalId,
      guardianIdentity: ac.guardianIdentity,
      guardianGenesisFingerprint: gFpLower,
      issuedAt: ac.issuedAt,
      expiresAt: ac.expiresAt,
    })
  }

  // 4. Evaluate M-of-N threshold and mandatory hold window
  if (acceptedApprovals.length < setClaims.threshold) {
    return makeQuorumResult({
      status: 'quorum_not_met',
      errorCode: 'QUORUM_NOT_MET',
      errorMessage: `Only ${acceptedApprovals.length} of ${setClaims.threshold} required guardian approvals verified`,
      headline: `Guardian quorum not met (${acceptedApprovals.length}/${setClaims.threshold})`,
      guardianSetHash,
      threshold: setClaims.threshold,
      totalGuardians: setClaims.guardians.length,
      validApprovalCount: acceptedApprovals.length,
      acceptedApprovals,
      rejectedApprovals,
    })
  }

  // Quorum is reached at the M-th earliest valid approval timestamp
  const sortedIssuedAt = acceptedApprovals.map((a) => a.issuedAt).sort((a, b) => a - b)
  const quorumReachedAt = sortedIssuedAt[setClaims.threshold - 1]!
  const executableAt = quorumReachedAt + setClaims.minHoldHours * 3_600

  if (now < executableAt) {
    return makeQuorumResult({
      status: 'pending_hold',
      errorCode: 'HOLD_WINDOW_ACTIVE',
      errorMessage: `Quorum reached (${acceptedApprovals.length}/${setClaims.threshold}); mandatory ${setClaims.minHoldHours}h owner objection hold ends at ${executableAt}`,
      headline: `Guardian quorum met (${acceptedApprovals.length}/${setClaims.threshold}); waiting for ${setClaims.minHoldHours}h hold window`,
      guardianSetHash,
      threshold: setClaims.threshold,
      totalGuardians: setClaims.guardians.length,
      validApprovalCount: acceptedApprovals.length,
      acceptedApprovals,
      rejectedApprovals,
      quorumReachedAt,
      executableAt,
    })
  }

  return makeQuorumResult({
    valid: true,
    executable: true,
    status: 'executable',
    headline: `Guardian recovery quorum verified (${acceptedApprovals.length}/${setClaims.threshold}) and ${setClaims.minHoldHours}h hold window elapsed`,
    guardianSetHash,
    threshold: setClaims.threshold,
    totalGuardians: setClaims.guardians.length,
    validApprovalCount: acceptedApprovals.length,
    acceptedApprovals,
    rejectedApprovals,
    quorumReachedAt,
    executableAt,
  })
}
