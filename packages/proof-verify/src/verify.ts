import {
  MAX_PROOF_BYTES,
  PROOF_V1_CHALLENGE_DOMAIN,
  PROOF_V1_EVENT_DOMAIN,
  PROOF_V2_CHALLENGE_DOMAIN,
  PROOF_V2_EVENT_DOMAIN,
  base64UrlToBytes,
  bytesToBase64Url,
  canonicalJson,
  constantTimeEqual,
  sha256,
  sha384Base64Url,
  sha384Hex,
  utf8Decode,
  utf8Encode,
} from './canonical.js'
import { derToRawEcdsa } from './der.js'
import { computePqKeyFingerprint, isAllowedPqAlgorithm, signPqBytes, verifyPqBytes } from './pq.js'
import type {
  AllowedPqAlgorithm,
  AllowedVerificationAlgorithm,
  CredentialAuthStatus,
  ProofErrorCode,
  PublicKeyManifestCredential,
  PublicKeyManifestEvent,
  PublicKeyManifestV1,
  TemporalStatus,
  VerificationResult,
  VerifiedPqLegDetail,
  VerifyProofOptions,
  VirviProofArtifact,
  VirviProofContext,
  VirviProofV1,
  VirviProofV2,
  VirviProofV2PqSignature,
  VirviProofV2SignatureTarget,
  VirviProofV2WebAuthnLeg,
} from './types.js'

const ALLOWED_TOP_LEVEL_KEYS_V1 = new Set([
  'version',
  'mode',
  'issuer',
  'rpId',
  'identity',
  'handle',
  'purpose',
  'proofId',
  'challenge',
  'issuedAt',
  'notBefore',
  'expiresAt',
  'context',
  'credentialId',
  'keyFingerprint',
  'signatureType',
  'assertion',
  'signatures',
])

const ALLOWED_TOP_LEVEL_KEYS_V2 = new Set([
  'version',
  'mode',
  'issuer',
  'rpId',
  'identity',
  'handle',
  'purpose',
  'proofId',
  'challenge',
  'issuedAt',
  'notBefore',
  'expiresAt',
  'context',
  'signatureType',
  'requiredSignatures',
  'webauthn',
  'pqSignatures',
])

const ALLOWED_V2_SIGNATURE_TARGET_KEYS = new Set(['type', 'credentialId', 'algorithm', 'keyFingerprint'])
const ALLOWED_V2_WEBAUTHN_LEG_KEYS = new Set(['credentialId', 'keyFingerprint', 'assertion'])
const ALLOWED_V2_PQ_SIGNATURE_KEYS = new Set(['credentialId', 'algorithm', 'keyFingerprint', 'signature'])
const ALLOWED_CONTEXT_KEYS = new Set([
  'platform',
  'recipient',
  'description',
  'url',
  'contentSha256',
  'contentName',
  'contentType',
  'contentBytes',
])
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i
const ALLOWED_ASSERTION_KEYS = new Set(['authenticatorData', 'clientDataJSON', 'signature', 'userHandle'])
const ALLOWED_ALGORITHMS = new Set<AllowedVerificationAlgorithm>(['ES256', 'ES384', 'EdDSA', 'RS256'])
const IDENTITY_URN_RE = /^urn:virvi:identity:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHA384_HEX_RE = /^[0-9a-f]{96}$/i
const MAX_REQUIRED_SIGNATURES = 4

/**
 * Computes the exact domain-separated SHA-384 WebAuthn challenge bound to all
 * security-relevant claims of a Virvi Proof v1 artifact.
 *
 * Modifying any claim (identity, handle, purpose, timestamps, context, challenge,
 * issuer, rpId, mode, proofId, signatureType) changes this digest and invalidates
 * the WebAuthn signature.
 */
export async function computeProofChallengeV1(claims: {
  version: 1
  mode: 'quick' | 'live'
  issuer: string
  rpId: string
  identity: string
  handle?: string
  purpose: string
  proofId: string
  challenge: string
  issuedAt: number
  notBefore: number
  expiresAt: number
  context?: VirviProofContext
  signatureType: string
}): Promise<string> {
  const canonicalPayload = canonicalJson({
    domain: PROOF_V1_CHALLENGE_DOMAIN,
    version: claims.version,
    mode: claims.mode,
    issuer: claims.issuer,
    rpId: claims.rpId,
    identity: claims.identity,
    handle: claims.handle ?? null,
    purpose: claims.purpose,
    proofId: claims.proofId,
    challenge: claims.challenge,
    issuedAt: claims.issuedAt,
    notBefore: claims.notBefore,
    expiresAt: claims.expiresAt,
    context: claims.context ?? null,
    signatureType: claims.signatureType,
  })
  return sha384Base64Url(canonicalPayload)
}

export interface ProofV2CanonicalPayload {
  /** RFC 8785 canonical JSON string bound to all claims + requiredSignatures. */
  canonicalPayload: string
  /** Base64url SHA-384 digest of canonicalPayload (bound into WebAuthn clientDataJSON.challenge). */
  challenge: string
  /** UTF-8 bytes of canonicalPayload (signed directly by FIPS 204 ML-DSA with context PROOF_V2_CHALLENGE_DOMAIN). */
  signingBytes: Uint8Array<ArrayBuffer>
}

export interface ProofV2ClaimsInput {
  version: 2
  mode: 'quick' | 'live'
  issuer: string
  rpId: string
  identity: string
  handle?: string
  purpose: string
  proofId: string
  challenge: string
  issuedAt: number
  notBefore: number
  expiresAt: number
  context?: VirviProofContext
  signatureType: 'hybrid' | 'pq'
  requiredSignatures: VirviProofV2SignatureTarget[]
}

/**
 * Computes the domain-separated canonical RFC 8785 payload, SHA-384 WebAuthn challenge,
 * and raw UTF-8 signing bytes for a Virvi Proof v2 artifact.
 *
 * Includes `requiredSignatures` so stripping, swapping, or downgrading any signature leg
 * invalidates every remaining signature.
 */
export async function computeProofPayloadV2(claims: ProofV2ClaimsInput): Promise<ProofV2CanonicalPayload> {
  const canonicalPayload = canonicalJson({
    domain: PROOF_V2_CHALLENGE_DOMAIN,
    version: claims.version,
    mode: claims.mode,
    issuer: claims.issuer,
    rpId: claims.rpId,
    identity: claims.identity,
    handle: claims.handle ?? null,
    purpose: claims.purpose,
    proofId: claims.proofId,
    challenge: claims.challenge,
    issuedAt: claims.issuedAt,
    notBefore: claims.notBefore,
    expiresAt: claims.expiresAt,
    context: claims.context ?? null,
    signatureType: claims.signatureType,
    requiredSignatures: claims.requiredSignatures.map((t) => ({
      type: t.type,
      credentialId: t.credentialId,
      algorithm: t.algorithm,
      keyFingerprint: t.keyFingerprint.toLowerCase(),
    })),
  })
  return {
    canonicalPayload,
    challenge: await sha384Base64Url(canonicalPayload),
    signingBytes: utf8Encode(canonicalPayload),
  }
}

export interface PqSigningKeyInput {
  credentialId: string
  algorithm: AllowedPqAlgorithm
  keyFingerprint: string
  secretKey: Uint8Array
}

/**
 * Signs a Virvi Proof v2 claim set with a FIPS 204 ML-DSA secret key using the
 * `virvi-proof:artifact:v2` context domain.
 */
export async function signProofV2WithPq(
  claims: ProofV2ClaimsInput,
  pqKey: PqSigningKeyInput,
): Promise<VirviProofV2PqSignature> {
  const { signingBytes } = await computeProofPayloadV2(claims)
  const sigBytes = signPqBytes(pqKey.algorithm, signingBytes, pqKey.secretKey, PROOF_V2_CHALLENGE_DOMAIN)
  return {
    credentialId: pqKey.credentialId,
    algorithm: pqKey.algorithm,
    keyFingerprint: pqKey.keyFingerprint.toLowerCase(),
    signature: bytesToBase64Url(sigBytes),
  }
}

function computeManifestEventV2SigningBytes(
  identityUrn: string,
  event: Pick<PublicKeyManifestEvent, 'seq' | 'eventType' | 'payload' | 'prevEventHash' | 'eventHash' | 'occurredAt'>,
): Uint8Array<ArrayBuffer> {
  const occurredAtIso = new Date(event.occurredAt).toISOString()
  return utf8Encode(
    canonicalJson({
      domain: PROOF_V2_EVENT_DOMAIN,
      identityUrn,
      seq: event.seq,
      eventType: event.eventType,
      payload: event.payload,
      prevEventHash: event.prevEventHash,
      eventHash: event.eventHash,
      occurredAt: occurredAtIso,
    }),
  )
}

/**
 * Signs a Public Key Manifest continuity log event with a FIPS 204 ML-DSA secret key
 * using the `virvi-proof:event:v2` context domain.
 */
export function signManifestEventWithPq(
  identityUrn: string,
  event: Pick<PublicKeyManifestEvent, 'seq' | 'eventType' | 'payload' | 'prevEventHash' | 'eventHash' | 'occurredAt'>,
  pqKey: PqSigningKeyInput,
): VirviProofV2PqSignature {
  const signingBytes = computeManifestEventV2SigningBytes(identityUrn, event)
  const sigBytes = signPqBytes(pqKey.algorithm, signingBytes, pqKey.secretKey, PROOF_V2_EVENT_DOMAIN)
  return {
    credentialId: pqKey.credentialId,
    algorithm: pqKey.algorithm,
    keyFingerprint: pqKey.keyFingerprint.toLowerCase(),
    signature: bytesToBase64Url(sigBytes),
  }
}

/**
 * Independently verifies a manifest's SHA-384 continuity log chain offline.
 * When `credentials` is provided and an event carries a `pqSignature`, also
 * verifies the FIPS 204 ML-DSA event signature against the matching manifest key.
 */
export async function verifyManifestEventChain(
  identityUrn: string,
  events: PublicKeyManifestEvent[],
  credentials?: PublicKeyManifestCredential[],
): Promise<{ valid: boolean; checkedCount: number; brokenAtSeq: number | null; pqSignedCount: number }> {
  const sorted = [...events].sort((a, b) => a.seq - b.seq)
  let expectedPrev: string | null = null
  let pqSignedCount = 0
  for (let i = 0; i < sorted.length; i++) {
    const ev = sorted[i]
    if (ev.seq !== i + 1 || ev.prevEventHash !== expectedPrev) {
      return { valid: false, checkedCount: i, brokenAtSeq: ev.seq, pqSignedCount }
    }
    const occurredAtMs = Date.parse(ev.occurredAt)
    if (!Number.isFinite(occurredAtMs)) {
      return { valid: false, checkedCount: i, brokenAtSeq: ev.seq, pqSignedCount }
    }
    const occurredAtIso = new Date(occurredAtMs).toISOString()
    const recomputed = await sha384Hex(
      canonicalJson({
        domain: PROOF_V1_EVENT_DOMAIN,
        identityUrn,
        seq: ev.seq,
        eventType: ev.eventType,
        payload: ev.payload,
        prevEventHash: ev.prevEventHash,
        occurredAt: occurredAtIso,
      }),
    )
    if (recomputed !== ev.eventHash) {
      return { valid: false, checkedCount: i, brokenAtSeq: ev.seq, pqSignedCount }
    }
    if (ev.pqSignature && credentials) {
      const sig = ev.pqSignature
      if (!isAllowedPqAlgorithm(sig.algorithm)) {
        return { valid: false, checkedCount: i, brokenAtSeq: ev.seq, pqSignedCount }
      }
      const cred = credentials.find((c) => c.reference === sig.credentialId || c.id === sig.credentialId)
      if (
        !cred ||
        cred.algorithm !== sig.algorithm ||
        !cred.publicKeyRaw ||
        cred.keyFingerprint.toLowerCase() !== sig.keyFingerprint.toLowerCase()
      ) {
        return { valid: false, checkedCount: i, brokenAtSeq: ev.seq, pqSignedCount }
      }
      try {
        const expectedFp = await computePqKeyFingerprint(sig.algorithm, cred.publicKeyRaw)
        if (expectedFp !== cred.keyFingerprint.toLowerCase()) {
          return { valid: false, checkedCount: i, brokenAtSeq: ev.seq, pqSignedCount }
        }
        const pkBytes = base64UrlToBytes(cred.publicKeyRaw)
        const sigBytes = base64UrlToBytes(sig.signature)
        const signingBytes = computeManifestEventV2SigningBytes(identityUrn, ev)
        if (!verifyPqBytes(sig.algorithm, sigBytes, signingBytes, pkBytes, PROOF_V2_EVENT_DOMAIN)) {
          return { valid: false, checkedCount: i, brokenAtSeq: ev.seq, pqSignedCount }
        }
      } catch {
        return { valid: false, checkedCount: i, brokenAtSeq: ev.seq, pqSignedCount }
      }
      pqSignedCount++
    }
    expectedPrev = ev.eventHash
  }
  return { valid: true, checkedCount: sorted.length, brokenAtSeq: null, pqSignedCount }
}

function fail(
  errorCode: ProofErrorCode,
  errorMessage: string,
  proof: VirviProofArtifact | null = null,
): VerificationResult {
  return {
    overallStatus: 'invalid',
    cryptographicallyValid: false,
    securityLevel: null,
    temporalStatus: null,
    credentialStatus: null,
    errorCode,
    errorMessage,
    headline: `Invalid proof · ${errorMessage}`,
    warnings: [],
    proof,
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function hostMatchesRpId(hostname: string, rpId: string): boolean {
  const h = hostname.toLowerCase()
  const r = rpId.toLowerCase()
  return h === r || h.endsWith(`.${r}`)
}

function originOf(raw: string): string | null {
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    return u.origin
  } catch {
    return null
  }
}

function validateCommonClaims(rawObj: Record<string, unknown>): VerificationResult | null {
  if (rawObj.mode !== 'quick' && rawObj.mode !== 'live') {
    return fail('SCHEMA_INVALID', 'Proof mode must be "quick" or "live"')
  }
  if (typeof rawObj.issuer !== 'string' || !originOf(rawObj.issuer)) {
    return fail('SCHEMA_INVALID', 'Proof issuer must be a valid HTTP(S) URL')
  }
  if (typeof rawObj.rpId !== 'string' || !/^[a-z0-9.-]+$/i.test(rawObj.rpId)) {
    return fail('SCHEMA_INVALID', 'Proof rpId is invalid')
  }
  if (typeof rawObj.identity !== 'string' || !IDENTITY_URN_RE.test(rawObj.identity)) {
    return fail('SCHEMA_INVALID', 'Proof identity must be a valid urn:virvi:identity:<uuid>')
  }
  if (rawObj.handle !== undefined && (typeof rawObj.handle !== 'string' || rawObj.handle.length > 64)) {
    return fail('SCHEMA_INVALID', 'Proof handle is invalid')
  }
  if (typeof rawObj.purpose !== 'string' || !rawObj.purpose.trim() || rawObj.purpose.length > 64) {
    return fail('SCHEMA_INVALID', 'Proof purpose is required')
  }
  if (typeof rawObj.proofId !== 'string' || !rawObj.proofId.trim() || rawObj.proofId.length > 128) {
    return fail('SCHEMA_INVALID', 'Proof proofId is required')
  }
  if (typeof rawObj.challenge !== 'string' || rawObj.challenge.length < 32 || rawObj.challenge.length > 256) {
    return fail('SCHEMA_INVALID', 'Proof challenge must contain at least 256 bits of entropy')
  }
  for (const field of ['issuedAt', 'notBefore', 'expiresAt'] as const) {
    const val = rawObj[field]
    if (typeof val !== 'number' || !Number.isInteger(val) || val <= 0) {
      return fail('SCHEMA_INVALID', `Proof ${field} must be a positive Unix timestamp in seconds`)
    }
  }
  if ((rawObj.expiresAt as number) <= (rawObj.notBefore as number)) {
    return fail('SCHEMA_INVALID', 'Proof expiresAt must be after notBefore')
  }
  if (rawObj.context !== undefined) {
    if (!isPlainObject(rawObj.context)) {
      return fail('SCHEMA_INVALID', 'Proof context must be an object')
    }
    for (const ck of Object.keys(rawObj.context)) {
      if (!ALLOWED_CONTEXT_KEYS.has(ck)) {
        return fail('UNSIGNED_EXTRA_CLAIMS', `Proof context contains disallowed field: "${ck}"`)
      }
      const cv = rawObj.context[ck]
      if (cv === undefined) continue
      if (ck === 'contentBytes') {
        if (typeof cv !== 'number' || !Number.isInteger(cv) || cv < 0 || cv > Number.MAX_SAFE_INTEGER) {
          return fail('SCHEMA_INVALID', 'Proof context.contentBytes must be a non-negative integer')
        }
      } else if (ck === 'contentSha256') {
        if (typeof cv !== 'string' || !SHA256_HEX_RE.test(cv)) {
          return fail('SCHEMA_INVALID', 'Proof context.contentSha256 must be a 64-character hex SHA-256 digest')
        }
      } else if (typeof cv !== 'string' || cv.length > 500) {
        return fail('SCHEMA_INVALID', `Proof context.${ck} must be a string <= 500 chars`)
      }
    }
  }
  return null
}

function validateAssertionObject(assertion: unknown, label = 'assertion'): VerificationResult | null {
  if (!isPlainObject(assertion)) {
    return fail('SCHEMA_INVALID', `Proof ${label} must be an object`)
  }
  for (const ak of Object.keys(assertion)) {
    if (!ALLOWED_ASSERTION_KEYS.has(ak)) {
      return fail('UNSIGNED_EXTRA_CLAIMS', `Proof ${label} contains disallowed field: "${ak}"`)
    }
  }
  for (const reqKey of ['authenticatorData', 'clientDataJSON', 'signature'] as const) {
    if (typeof assertion[reqKey] !== 'string' || !assertion[reqKey]) {
      return fail('SCHEMA_INVALID', `Proof ${label}.${reqKey} is required`)
    }
  }
  if (assertion.userHandle !== undefined && typeof assertion.userHandle !== 'string') {
    return fail('SCHEMA_INVALID', `Proof ${label}.userHandle must be a string`)
  }
  return null
}

function parseProofSchemaV1(
  rawObj: Record<string, unknown>,
): { ok: true; proof: VirviProofV1 } | { ok: false; result: VerificationResult } {
  for (const key of Object.keys(rawObj)) {
    if (!ALLOWED_TOP_LEVEL_KEYS_V1.has(key)) {
      return {
        ok: false,
        result: fail('UNSIGNED_EXTRA_CLAIMS', `Proof contains disallowed or unsigned top-level claim: "${key}"`),
      }
    }
  }

  const commonErr = validateCommonClaims(rawObj)
  if (commonErr) return { ok: false, result: commonErr }

  if (typeof rawObj.credentialId !== 'string' || !rawObj.credentialId.trim() || rawObj.credentialId.length > 128) {
    return { ok: false, result: fail('SCHEMA_INVALID', 'Proof credentialId is required') }
  }
  if (typeof rawObj.keyFingerprint !== 'string' || !SHA384_HEX_RE.test(rawObj.keyFingerprint)) {
    return { ok: false, result: fail('SCHEMA_INVALID', 'Proof keyFingerprint must be a 96-char SHA-384 hex digest') }
  }
  if (rawObj.signatureType !== 'webauthn') {
    return {
      ok: false,
      result: fail(
        'UNSUPPORTED_SIGNATURE_TYPE',
        `Signature type "${String(rawObj.signatureType)}" is not supported by Virvi Proof v1`,
      ),
    }
  }
  const assertionErr = validateAssertionObject(rawObj.assertion, 'assertion')
  if (assertionErr) return { ok: false, result: assertionErr }

  return { ok: true, proof: rawObj as unknown as VirviProofV1 }
}

function parseProofSchemaV2(
  rawObj: Record<string, unknown>,
): { ok: true; proof: VirviProofV2 } | { ok: false; result: VerificationResult } {
  for (const key of Object.keys(rawObj)) {
    if (!ALLOWED_TOP_LEVEL_KEYS_V2.has(key)) {
      return {
        ok: false,
        result: fail('UNSIGNED_EXTRA_CLAIMS', `Proof v2 contains disallowed or unsigned top-level claim: "${key}"`),
      }
    }
  }

  const commonErr = validateCommonClaims(rawObj)
  if (commonErr) return { ok: false, result: commonErr }

  if (rawObj.signatureType !== 'hybrid' && rawObj.signatureType !== 'pq') {
    return {
      ok: false,
      result: fail(
        'UNSUPPORTED_SIGNATURE_TYPE',
        `Signature type "${String(rawObj.signatureType)}" is not supported by Virvi Proof v2 (expected "hybrid" or "pq")`,
      ),
    }
  }

  if (
    !Array.isArray(rawObj.requiredSignatures) ||
    rawObj.requiredSignatures.length === 0 ||
    rawObj.requiredSignatures.length > MAX_REQUIRED_SIGNATURES
  ) {
    return {
      ok: false,
      result: fail(
        'SCHEMA_INVALID',
        `Proof v2 requiredSignatures must be an array of 1..${MAX_REQUIRED_SIGNATURES} signature targets`,
      ),
    }
  }

  const seenTargetCreds = new Set<string>()
  const seenTargetFps = new Set<string>()
  const webauthnTargets: VirviProofV2SignatureTarget[] = []
  const pqTargets: VirviProofV2SignatureTarget[] = []

  for (let i = 0; i < rawObj.requiredSignatures.length; i++) {
    const item = rawObj.requiredSignatures[i]
    if (!isPlainObject(item)) {
      return { ok: false, result: fail('SCHEMA_INVALID', `requiredSignatures[${i}] must be an object`) }
    }
    for (const k of Object.keys(item)) {
      if (!ALLOWED_V2_SIGNATURE_TARGET_KEYS.has(k)) {
        return {
          ok: false,
          result: fail('UNSIGNED_EXTRA_CLAIMS', `requiredSignatures[${i}] contains disallowed field: "${k}"`),
        }
      }
    }
    if (item.type !== 'webauthn' && item.type !== 'pq') {
      return { ok: false, result: fail('SCHEMA_INVALID', `requiredSignatures[${i}].type must be "webauthn" or "pq"`) }
    }
    if (typeof item.credentialId !== 'string' || !item.credentialId.trim() || item.credentialId.length > 128) {
      return { ok: false, result: fail('SCHEMA_INVALID', `requiredSignatures[${i}].credentialId is required`) }
    }
    if (typeof item.keyFingerprint !== 'string' || !SHA384_HEX_RE.test(item.keyFingerprint)) {
      return {
        ok: false,
        result: fail('SCHEMA_INVALID', `requiredSignatures[${i}].keyFingerprint must be a 96-char SHA-384 hex digest`),
      }
    }
    if (item.type === 'webauthn') {
      if (typeof item.algorithm !== 'string' || !ALLOWED_ALGORITHMS.has(item.algorithm as AllowedVerificationAlgorithm)) {
        return {
          ok: false,
          result: fail('UNSUPPORTED_ALGORITHM', `Unsupported WebAuthn algorithm "${String(item.algorithm)}" in requiredSignatures[${i}]`),
        }
      }
    } else if (!isAllowedPqAlgorithm(item.algorithm)) {
      return {
        ok: false,
        result: fail('UNSUPPORTED_ALGORITHM', `Unsupported PQ algorithm "${String(item.algorithm)}" in requiredSignatures[${i}]`),
      }
    }

    const credKey = `${item.type}:${item.credentialId}`
    const fpKey = item.keyFingerprint.toLowerCase()
    if (seenTargetCreds.has(credKey) || seenTargetFps.has(fpKey)) {
      return {
        ok: false,
        result: fail('SIGNATURE_SET_MISMATCH', 'Duplicate credentialId or keyFingerprint in requiredSignatures'),
      }
    }
    seenTargetCreds.add(credKey)
    seenTargetFps.add(fpKey)

    const target = item as unknown as VirviProofV2SignatureTarget
    if (target.type === 'webauthn') {
      webauthnTargets.push(target)
    } else {
      pqTargets.push(target)
    }
  }

  // Validate pqSignatures array
  if (
    !Array.isArray(rawObj.pqSignatures) ||
    rawObj.pqSignatures.length === 0 ||
    rawObj.pqSignatures.length > MAX_REQUIRED_SIGNATURES
  ) {
    return {
      ok: false,
      result: fail('SIGNATURE_SET_MISMATCH', 'Proof v2 must contain at least one FIPS 204 ML-DSA signature in pqSignatures'),
    }
  }

  const parsedPqSigs: VirviProofV2PqSignature[] = []
  for (let i = 0; i < rawObj.pqSignatures.length; i++) {
    const item = rawObj.pqSignatures[i]
    if (!isPlainObject(item)) {
      return { ok: false, result: fail('SCHEMA_INVALID', `pqSignatures[${i}] must be an object`) }
    }
    for (const k of Object.keys(item)) {
      if (!ALLOWED_V2_PQ_SIGNATURE_KEYS.has(k)) {
        return {
          ok: false,
          result: fail('UNSIGNED_EXTRA_CLAIMS', `pqSignatures[${i}] contains disallowed field: "${k}"`),
        }
      }
    }
    if (typeof item.credentialId !== 'string' || !item.credentialId.trim() || item.credentialId.length > 128) {
      return { ok: false, result: fail('SCHEMA_INVALID', `pqSignatures[${i}].credentialId is required`) }
    }
    if (!isAllowedPqAlgorithm(item.algorithm)) {
      return {
        ok: false,
        result: fail('UNSUPPORTED_ALGORITHM', `Unsupported PQ algorithm "${String(item.algorithm)}" in pqSignatures[${i}]`),
      }
    }
    if (typeof item.keyFingerprint !== 'string' || !SHA384_HEX_RE.test(item.keyFingerprint)) {
      return {
        ok: false,
        result: fail('SCHEMA_INVALID', `pqSignatures[${i}].keyFingerprint must be a 96-char SHA-384 hex digest`),
      }
    }
    if (typeof item.signature !== 'string' || !item.signature.trim()) {
      return { ok: false, result: fail('SCHEMA_INVALID', `pqSignatures[${i}].signature is required`) }
    }
    parsedPqSigs.push(item as unknown as VirviProofV2PqSignature)
  }

  // Enforce strict anti-downgrade correspondence between signatureType, requiredSignatures, webauthn, and pqSignatures
  if (rawObj.signatureType === 'hybrid') {
    if (webauthnTargets.length !== 1 || pqTargets.length < 1) {
      return {
        ok: false,
        result: fail(
          'SIGNATURE_SET_MISMATCH',
          'Hybrid v2 proof must declare exactly 1 webauthn target and at least 1 pq target in requiredSignatures',
        ),
      }
    }
    if (!isPlainObject(rawObj.webauthn)) {
      return {
        ok: false,
        result: fail('SIGNATURE_SET_MISMATCH', 'Hybrid v2 proof is missing required webauthn signature leg'),
      }
    }
    for (const k of Object.keys(rawObj.webauthn)) {
      if (!ALLOWED_V2_WEBAUTHN_LEG_KEYS.has(k)) {
        return {
          ok: false,
          result: fail('UNSIGNED_EXTRA_CLAIMS', `Proof webauthn leg contains disallowed field: "${k}"`),
        }
      }
    }
    if (
      typeof rawObj.webauthn.credentialId !== 'string' ||
      !rawObj.webauthn.credentialId.trim() ||
      rawObj.webauthn.credentialId.length > 128
    ) {
      return { ok: false, result: fail('SCHEMA_INVALID', 'Proof webauthn.credentialId is required') }
    }
    if (typeof rawObj.webauthn.keyFingerprint !== 'string' || !SHA384_HEX_RE.test(rawObj.webauthn.keyFingerprint)) {
      return {
        ok: false,
        result: fail('SCHEMA_INVALID', 'Proof webauthn.keyFingerprint must be a 96-char SHA-384 hex digest'),
      }
    }
    const assertionErr = validateAssertionObject(rawObj.webauthn.assertion, 'webauthn.assertion')
    if (assertionErr) return { ok: false, result: assertionErr }

    const wt = webauthnTargets[0]
    if (
      rawObj.webauthn.credentialId !== wt.credentialId ||
      rawObj.webauthn.keyFingerprint.toLowerCase() !== wt.keyFingerprint.toLowerCase()
    ) {
      return {
        ok: false,
        result: fail(
          'SIGNATURE_SET_MISMATCH',
          'Proof webauthn leg does not match the webauthn target committed in requiredSignatures',
        ),
      }
    }
  } else {
    // signatureType === 'pq'
    if (webauthnTargets.length !== 0 || pqTargets.length < 1) {
      return {
        ok: false,
        result: fail(
          'SIGNATURE_SET_MISMATCH',
          'Standalone PQ v2 proof must declare only pq targets in requiredSignatures',
        ),
      }
    }
    if (rawObj.webauthn !== undefined) {
      return {
        ok: false,
        result: fail('SIGNATURE_SET_MISMATCH', 'Standalone PQ v2 proof must not include a webauthn leg'),
      }
    }
  }

  // Exact 1-to-1 match between pqTargets and pqSignatures
  if (parsedPqSigs.length !== pqTargets.length) {
    return {
      ok: false,
      result: fail(
        'SIGNATURE_SET_MISMATCH',
        `Expected ${pqTargets.length} PQ signature(s) matching requiredSignatures, got ${parsedPqSigs.length}`,
      ),
    }
  }
  const matchedIndices = new Set<number>()
  for (const target of pqTargets) {
    const idx = parsedPqSigs.findIndex(
      (s, i) =>
        !matchedIndices.has(i) &&
        s.credentialId === target.credentialId &&
        s.algorithm === target.algorithm &&
        s.keyFingerprint.toLowerCase() === target.keyFingerprint.toLowerCase(),
    )
    if (idx === -1) {
      return {
        ok: false,
        result: fail(
          'SIGNATURE_SET_MISMATCH',
          `Missing or mismatched PQ signature for required target "${target.credentialId}" (${target.algorithm})`,
        ),
      }
    }
    matchedIndices.add(idx)
  }

  return { ok: true, proof: rawObj as unknown as VirviProofV2 }
}

function parseProofSchema(
  input: string | VirviProofArtifact,
): { ok: true; proof: VirviProofArtifact } | { ok: false; result: VerificationResult } {
  let rawObj: unknown
  if (typeof input === 'string') {
    if (utf8Encode(input).byteLength > MAX_PROOF_BYTES) {
      return { ok: false, result: fail('PAYLOAD_TOO_LARGE', `Proof exceeds maximum allowed size of ${MAX_PROOF_BYTES} bytes`) }
    }
    try {
      rawObj = JSON.parse(input)
    } catch {
      return { ok: false, result: fail('INVALID_JSON', 'Proof is not valid JSON') }
    }
  } else {
    let serialized: string
    try {
      serialized = JSON.stringify(input)
    } catch {
      return { ok: false, result: fail('INVALID_JSON', 'Proof cannot be serialized as JSON') }
    }
    if (utf8Encode(serialized).byteLength > MAX_PROOF_BYTES) {
      return { ok: false, result: fail('PAYLOAD_TOO_LARGE', `Proof exceeds maximum allowed size of ${MAX_PROOF_BYTES} bytes`) }
    }
    rawObj = input
  }

  if (!isPlainObject(rawObj)) {
    return { ok: false, result: fail('SCHEMA_INVALID', 'Proof must be a JSON object') }
  }

  if (rawObj.version === 1) {
    return parseProofSchemaV1(rawObj)
  }
  if (rawObj.version === 2) {
    return parseProofSchemaV2(rawObj)
  }

  return { ok: false, result: fail('UNSUPPORTED_VERSION', `Unsupported proof version: ${String(rawObj.version)}`) }
}

function parseAuthenticatorData(bytes: Uint8Array) {
  if (bytes.length < 37) {
    throw new Error('WebAuthn authenticatorData is shorter than 37 bytes')
  }
  const rpIdHash = bytes.subarray(0, 32)
  const flagsByte = bytes[32]
  const signCount =
    ((bytes[33] << 24) | (bytes[34] << 16) | (bytes[35] << 8) | bytes[36]) >>> 0
  return {
    rpIdHash,
    signCount,
    flags: {
      userPresent: (flagsByte & 0x01) !== 0,
      userVerified: (flagsByte & 0x04) !== 0,
      backupEligible: (flagsByte & 0x08) !== 0,
      backupState: (flagsByte & 0x10) !== 0,
    },
  }
}

async function verifyWebCryptoSignature(params: {
  algorithm: AllowedVerificationAlgorithm
  jwk: Record<string, unknown>
  signatureBytes: Uint8Array<ArrayBuffer>
  signedData: Uint8Array<ArrayBuffer>
}): Promise<boolean> {
  const { algorithm, jwk, signatureBytes, signedData } = params

  if (algorithm === 'ES256' || algorithm === 'ES384') {
    const namedCurve = algorithm === 'ES256' ? 'P-256' : 'P-384'
    const hash = algorithm === 'ES256' ? 'SHA-256' : 'SHA-384'
    const coordBytes = algorithm === 'ES256' ? 32 : 48
    if (jwk.kty !== 'EC' || jwk.crv !== namedCurve) {
      return false
    }
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      'jwk',
      { kty: 'EC', crv: namedCurve, x: jwk.x as string, y: jwk.y as string },
      { name: 'ECDSA', namedCurve },
      false,
      ['verify'],
    )
    const rawSig = derToRawEcdsa(signatureBytes, coordBytes)
    return globalThis.crypto.subtle.verify({ name: 'ECDSA', hash }, cryptoKey, rawSig, signedData)
  }

  if (algorithm === 'RS256') {
    if (jwk.kty !== 'RSA') return false
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      'jwk',
      { kty: 'RSA', n: jwk.n as string, e: jwk.e as string },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    )
    return globalThis.crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, cryptoKey, signatureBytes, signedData)
  }

  if (algorithm === 'EdDSA') {
    if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519') return false
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      'jwk',
      { kty: 'OKP', crv: 'Ed25519', x: jwk.x as string },
      { name: 'Ed25519' },
      false,
      ['verify'],
    )
    return globalThis.crypto.subtle.verify({ name: 'Ed25519' }, cryptoKey, signatureBytes, signedData)
  }

  return false
}

interface VerifiedWebAuthnLeg {
  algorithm: AllowedVerificationAlgorithm
  origin: string
  signCount: number
  flags: {
    userPresent: boolean
    userVerified: boolean
    backupEligible: boolean
    backupState: boolean
  }
  storageClass: 'device_bound' | 'synced'
  credentialStatus: CredentialAuthStatus
  credentialLabel?: string
  revokedAt: string | null
  revokeReason: string | null
}

async function verifyWebAuthnLeg(params: {
  proof: VirviProofArtifact
  leg: VirviProofV2WebAuthnLeg
  expectedAlgorithm?: AllowedVerificationAlgorithm
  expectedWebAuthnChallenge: string
  options: VerifyProofOptions
}): Promise<{ ok: true; value: VerifiedWebAuthnLeg } | { ok: false; result: VerificationResult }> {
  const { proof, leg, expectedAlgorithm, expectedWebAuthnChallenge, options } = params

  let trustedAlgorithm: AllowedVerificationAlgorithm
  let trustedJwk: Record<string, unknown>
  let credentialStatus: CredentialAuthStatus
  let credentialLabel: string | undefined
  let revokedAt: string | null = null
  let revokeReason: string | null = null

  if (options.manifest) {
    const cred = options.manifest.credentials.find(
      (c) => c.reference === leg.credentialId || c.id === leg.credentialId,
    )
    if (!cred) {
      return {
        ok: false,
        result: fail('CREDENTIAL_NOT_FOUND', `Credential "${leg.credentialId}" is not authorized in this identity's manifest`, proof),
      }
    }
    if (cred.keyFingerprint.toLowerCase() !== leg.keyFingerprint.toLowerCase()) {
      return {
        ok: false,
        result: fail('KEY_FINGERPRINT_MISMATCH', 'Proof keyFingerprint does not match the manifest credential key fingerprint', proof),
      }
    }
    if (!ALLOWED_ALGORITHMS.has(cred.algorithm as AllowedVerificationAlgorithm) || !cred.publicKeyJwk) {
      return {
        ok: false,
        result: fail('UNSUPPORTED_ALGORITHM', `Unsupported or missing JWK for credential algorithm "${cred.algorithm}"`, proof),
      }
    }
    trustedAlgorithm = cred.algorithm as AllowedVerificationAlgorithm
    if (expectedAlgorithm && trustedAlgorithm !== expectedAlgorithm) {
      return {
        ok: false,
        result: fail(
          'SIGNATURE_SET_MISMATCH',
          `WebAuthn credential algorithm "${trustedAlgorithm}" does not match requiredSignatures algorithm "${expectedAlgorithm}"`,
          proof,
        ),
      }
    }
    trustedJwk = cred.publicKeyJwk
    credentialLabel = cred.label
    revokedAt = cred.revokedAt ?? null
    revokeReason = cred.revokeReason ?? null

    if (cred.status === 'revoked' || cred.revokedAt) {
      const revokedMs = cred.revokedAt ? Date.parse(cred.revokedAt) : Number.NaN
      const revokedSec = Number.isFinite(revokedMs) ? Math.floor(revokedMs / 1000) : null
      if (revokedSec === null || revokedSec <= proof.issuedAt) {
        return {
          ok: false,
          result: fail(
            'CREDENTIAL_REVOKED_BEFORE_ISSUANCE',
            'Signing credential was already revoked before this proof was issued',
            proof,
          ),
        }
      }
      credentialStatus = 'revoked_after_issuance'
    } else {
      credentialStatus = 'active'
    }
  } else if (options.pinnedKey) {
    const pinned = options.pinnedKey
    if (pinned.identity.toLowerCase() !== proof.identity.toLowerCase()) {
      return { ok: false, result: fail('IDENTITY_MISMATCH', 'Proof identity URN does not match the pinned identity', proof) }
    }
    if (pinned.credentialId !== leg.credentialId) {
      return { ok: false, result: fail('CREDENTIAL_NOT_FOUND', 'Proof credentialId does not match the pinned credential', proof) }
    }
    if (pinned.keyFingerprint.toLowerCase() !== leg.keyFingerprint.toLowerCase()) {
      return { ok: false, result: fail('KEY_FINGERPRINT_MISMATCH', 'Proof keyFingerprint does not match the pinned key', proof) }
    }
    if (!ALLOWED_ALGORITHMS.has(pinned.algorithm)) {
      return { ok: false, result: fail('UNSUPPORTED_ALGORITHM', `Unsupported pinned key algorithm "${pinned.algorithm}"`, proof) }
    }
    if (expectedAlgorithm && pinned.algorithm !== expectedAlgorithm) {
      return {
        ok: false,
        result: fail(
          'SIGNATURE_SET_MISMATCH',
          `Pinned key algorithm "${pinned.algorithm}" does not match requiredSignatures algorithm "${expectedAlgorithm}"`,
          proof,
        ),
      }
    }
    trustedAlgorithm = pinned.algorithm
    trustedJwk = pinned.publicKeyJwk
    credentialStatus = 'pinned_key'
  } else {
    return {
      ok: false,
      result: fail(
        'TRUST_ANCHOR_REQUIRED',
        'Verification of WebAuthn leg requires a trusted Public Key Manifest or pinnedKey',
        proof,
      ),
    }
  }

  // Decode WebAuthn assertion components
  let authDataBytes: Uint8Array<ArrayBuffer>
  let clientDataBytes: Uint8Array<ArrayBuffer>
  let signatureBytes: Uint8Array<ArrayBuffer>
  try {
    authDataBytes = base64UrlToBytes(leg.assertion.authenticatorData)
    clientDataBytes = base64UrlToBytes(leg.assertion.clientDataJSON)
    signatureBytes = base64UrlToBytes(leg.assertion.signature)
  } catch {
    return { ok: false, result: fail('SCHEMA_INVALID', 'Malformed base64url encoding in WebAuthn assertion', proof) }
  }

  // Parse and verify clientDataJSON
  let parsedClientData: unknown
  try {
    parsedClientData = JSON.parse(utf8Decode(clientDataBytes))
  } catch {
    return { ok: false, result: fail('SCHEMA_INVALID', 'Malformed clientDataJSON in WebAuthn assertion', proof) }
  }
  if (!isPlainObject(parsedClientData)) {
    return { ok: false, result: fail('SCHEMA_INVALID', 'Malformed clientDataJSON in WebAuthn assertion', proof) }
  }
  const clientData = parsedClientData as { type?: unknown; challenge?: unknown; origin?: unknown }

  if (clientData.type !== 'webauthn.get') {
    return {
      ok: false,
      result: fail('CEREMONY_TYPE_INVALID', `Expected WebAuthn ceremony type "webauthn.get", got "${String(clientData.type)}"`, proof),
    }
  }

  if (
    typeof clientData.challenge !== 'string' ||
    !constantTimeEqual(utf8Encode(clientData.challenge), utf8Encode(expectedWebAuthnChallenge))
  ) {
    return {
      ok: false,
      result: fail(
        'CHALLENGE_MISMATCH',
        'WebAuthn challenge does not match canonical SHA-384 digest of proof claims (claims may have been modified)',
        proof,
      ),
    }
  }

  if (typeof clientData.origin !== 'string') {
    return { ok: false, result: fail('ORIGIN_MISMATCH', 'Missing origin in WebAuthn clientDataJSON', proof) }
  }
  const actualOrigin = originOf(clientData.origin)
  if (!actualOrigin) {
    return { ok: false, result: fail('ORIGIN_MISMATCH', 'Invalid origin URL in WebAuthn clientDataJSON', proof) }
  }
  const allowedOrigins =
    options.expectedOrigins && options.expectedOrigins.length > 0
      ? options.expectedOrigins.map((o) => originOf(o)).filter((o): o is string => Boolean(o))
      : [originOf(proof.issuer)!]

  if (!allowedOrigins.includes(actualOrigin)) {
    return { ok: false, result: fail('ORIGIN_MISMATCH', `WebAuthn origin "${actualOrigin}" is not in allowed origins`, proof) }
  }
  if (!hostMatchesRpId(new URL(actualOrigin).hostname, proof.rpId)) {
    return { ok: false, result: fail('ORIGIN_MISMATCH', `WebAuthn origin "${actualOrigin}" does not match rpId "${proof.rpId}"`, proof) }
  }

  // Parse and verify authenticatorData
  let parsedAuthData: ReturnType<typeof parseAuthenticatorData>
  try {
    parsedAuthData = parseAuthenticatorData(authDataBytes)
  } catch (err) {
    return {
      ok: false,
      result: fail('SCHEMA_INVALID', err instanceof Error ? err.message : 'Malformed authenticatorData', proof),
    }
  }

  const expectedRpIdHash = await sha256(proof.rpId)
  if (!constantTimeEqual(parsedAuthData.rpIdHash, expectedRpIdHash)) {
    return { ok: false, result: fail('RP_ID_HASH_MISMATCH', 'WebAuthn authenticatorData rpIdHash does not match proof rpId', proof) }
  }
  if (!parsedAuthData.flags.userPresent) {
    return { ok: false, result: fail('USER_PRESENCE_MISSING', 'Authenticator did not assert User Presence (UP=false)', proof) }
  }
  if (!parsedAuthData.flags.userVerified) {
    return { ok: false, result: fail('USER_VERIFICATION_MISSING', 'Authenticator did not assert fresh User Verification (UV=false)', proof) }
  }

  // Cryptographically verify WebAuthn signature: sign(authenticatorData || SHA-256(clientDataJSON))
  const clientDataHash = await sha256(clientDataBytes)
  const signedData = new Uint8Array(new ArrayBuffer(authDataBytes.byteLength + clientDataHash.byteLength))
  signedData.set(authDataBytes, 0)
  signedData.set(clientDataHash, authDataBytes.byteLength)

  let sigValid = false
  try {
    sigValid = await verifyWebCryptoSignature({
      algorithm: trustedAlgorithm,
      jwk: trustedJwk,
      signatureBytes,
      signedData,
    })
  } catch {
    sigValid = false
  }

  if (!sigValid) {
    return { ok: false, result: fail('SIGNATURE_INVALID', 'Cryptographic signature verification failed', proof) }
  }

  const storageClass =
    parsedAuthData.flags.backupEligible || parsedAuthData.flags.backupState
      ? 'synced'
      : 'device_bound'

  return {
    ok: true,
    value: {
      algorithm: trustedAlgorithm,
      origin: actualOrigin,
      signCount: parsedAuthData.signCount,
      flags: parsedAuthData.flags,
      storageClass,
      credentialStatus,
      credentialLabel,
      revokedAt,
      revokeReason,
    },
  }
}

async function verifyPqLeg(params: {
  proof: VirviProofV2
  pqSig: VirviProofV2PqSignature
  signingBytes: Uint8Array<ArrayBuffer>
  options: VerifyProofOptions
}): Promise<{ ok: true; value: VerifiedPqLegDetail } | { ok: false; result: VerificationResult }> {
  const { proof, pqSig, signingBytes, options } = params

  let trustedPublicKeyRaw: string
  let trustedFingerprint: string
  let credentialStatus: CredentialAuthStatus
  let credentialLabel: string | undefined
  let revokedAt: string | null = null
  let revokeReason: string | null = null

  if (options.manifest) {
    const cred = options.manifest.credentials.find(
      (c) => c.reference === pqSig.credentialId || c.id === pqSig.credentialId,
    )
    if (!cred) {
      return {
        ok: false,
        result: fail('CREDENTIAL_NOT_FOUND', `PQ credential "${pqSig.credentialId}" is not authorized in this identity's manifest`, proof),
      }
    }
    if (cred.keyFingerprint.toLowerCase() !== pqSig.keyFingerprint.toLowerCase()) {
      return {
        ok: false,
        result: fail('KEY_FINGERPRINT_MISMATCH', `PQ credential "${pqSig.credentialId}" keyFingerprint does not match manifest`, proof),
      }
    }
    if (!isAllowedPqAlgorithm(cred.algorithm) || cred.algorithm !== pqSig.algorithm) {
      return {
        ok: false,
        result: fail(
          'UNSUPPORTED_ALGORITHM',
          `PQ credential "${pqSig.credentialId}" algorithm "${cred.algorithm}" does not match "${pqSig.algorithm}"`,
          proof,
        ),
      }
    }
    if (typeof cred.publicKeyRaw !== 'string' || !cred.publicKeyRaw.trim()) {
      return {
        ok: false,
        result: fail('PQ_KEY_INVALID', `PQ credential "${pqSig.credentialId}" is missing publicKeyRaw in manifest`, proof),
      }
    }
    trustedPublicKeyRaw = cred.publicKeyRaw
    trustedFingerprint = cred.keyFingerprint.toLowerCase()
    credentialLabel = cred.label
    revokedAt = cred.revokedAt ?? null
    revokeReason = cred.revokeReason ?? null

    if (cred.status === 'revoked' || cred.revokedAt) {
      const revokedMs = cred.revokedAt ? Date.parse(cred.revokedAt) : Number.NaN
      const revokedSec = Number.isFinite(revokedMs) ? Math.floor(revokedMs / 1000) : null
      if (revokedSec === null || revokedSec <= proof.issuedAt) {
        return {
          ok: false,
          result: fail(
            'CREDENTIAL_REVOKED_BEFORE_ISSUANCE',
            `PQ signing credential "${pqSig.credentialId}" was already revoked before this proof was issued`,
            proof,
          ),
        }
      }
      credentialStatus = 'revoked_after_issuance'
    } else {
      credentialStatus = 'active'
    }
  } else if (options.pinnedPqKeys && options.pinnedPqKeys.length > 0) {
    const pinned = options.pinnedPqKeys.find((k) => k.credentialId === pqSig.credentialId)
    if (!pinned) {
      return {
        ok: false,
        result: fail('CREDENTIAL_NOT_FOUND', `PQ credential "${pqSig.credentialId}" is not in pinnedPqKeys`, proof),
      }
    }
    if (pinned.identity.toLowerCase() !== proof.identity.toLowerCase()) {
      return {
        ok: false,
        result: fail('IDENTITY_MISMATCH', 'Proof identity URN does not match the pinned PQ key identity', proof),
      }
    }
    if (pinned.keyFingerprint.toLowerCase() !== pqSig.keyFingerprint.toLowerCase()) {
      return {
        ok: false,
        result: fail('KEY_FINGERPRINT_MISMATCH', `PQ credential "${pqSig.credentialId}" keyFingerprint does not match pinned PQ key`, proof),
      }
    }
    if (!isAllowedPqAlgorithm(pinned.algorithm) || pinned.algorithm !== pqSig.algorithm) {
      return {
        ok: false,
        result: fail(
          'UNSUPPORTED_ALGORITHM',
          `Pinned PQ key algorithm "${pinned.algorithm}" does not match "${pqSig.algorithm}"`,
          proof,
        ),
      }
    }
    trustedPublicKeyRaw = pinned.publicKeyRaw
    trustedFingerprint = pinned.keyFingerprint.toLowerCase()
    credentialStatus = 'pinned_key'
  } else {
    return {
      ok: false,
      result: fail(
        'TRUST_ANCHOR_REQUIRED',
        'Verification of post-quantum signatures requires a trusted Public Key Manifest or pinnedPqKeys',
        proof,
      ),
    }
  }

  // Re-verify raw PQ public key byte length & canonical SHA-384 fingerprint binding
  let pkBytes: Uint8Array<ArrayBuffer>
  try {
    const recomputedFp = await computePqKeyFingerprint(pqSig.algorithm, trustedPublicKeyRaw)
    if (recomputedFp !== trustedFingerprint) {
      return {
        ok: false,
        result: fail(
          'PQ_KEY_INVALID',
          `PQ public key bytes for "${pqSig.credentialId}" do not match canonical SHA-384 keyFingerprint`,
          proof,
        ),
      }
    }
    pkBytes = base64UrlToBytes(trustedPublicKeyRaw)
  } catch (err) {
    return {
      ok: false,
      result: fail(
        'PQ_KEY_INVALID',
        err instanceof Error ? err.message : `Invalid ${pqSig.algorithm} public key bytes`,
        proof,
      ),
    }
  }

  // Decode and verify FIPS 204 ML-DSA signature with explicit v2 context domain
  let sigBytes: Uint8Array<ArrayBuffer>
  try {
    sigBytes = base64UrlToBytes(pqSig.signature)
  } catch {
    return {
      ok: false,
      result: fail('PQ_SIGNATURE_INVALID', `Malformed base64url encoding in ${pqSig.algorithm} signature`, proof),
    }
  }

  const pqValid = verifyPqBytes(pqSig.algorithm, sigBytes, signingBytes, pkBytes, PROOF_V2_CHALLENGE_DOMAIN)
  if (!pqValid) {
    return {
      ok: false,
      result: fail(
        'PQ_SIGNATURE_INVALID',
        `Post-quantum ${pqSig.algorithm} signature verification failed for credential "${pqSig.credentialId}"`,
        proof,
      ),
    }
  }

  return {
    ok: true,
    value: {
      credentialId: pqSig.credentialId,
      algorithm: pqSig.algorithm,
      keyFingerprint: trustedFingerprint,
      credentialStatus,
      credentialLabel,
      revokedAt,
      revokeReason,
    },
  }
}

function evaluateTemporalStatus(
  proof: Pick<VirviProofArtifact, 'notBefore' | 'expiresAt'>,
  options: VerifyProofOptions,
): TemporalStatus {
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000)
  const skew = options.clockSkewSeconds ?? 30
  if (!Number.isFinite(now) || !Number.isFinite(skew) || skew < 0) return 'expired'
  if (now + skew < proof.notBefore) return 'not_yet_valid'
  if (now - skew > proof.expiresAt) return 'expired'
  return 'valid'
}

async function verifyManifestHeader(
  proof: VirviProofArtifact,
  manifest: PublicKeyManifestV1,
): Promise<{ ok: true; manifestChainValid: boolean | null } | { ok: false; result: VerificationResult }> {
  if (manifest.identity.urn.toLowerCase() !== proof.identity.toLowerCase()) {
    return {
      ok: false,
      result: fail('IDENTITY_MISMATCH', 'Proof identity URN does not match the supplied Public Key Manifest', proof),
    }
  }
  let manifestChainValid: boolean | null = null
  if (manifest.continuityLog && manifest.continuityLog.length > 0) {
    const chain = await verifyManifestEventChain(
      manifest.identity.urn,
      manifest.continuityLog,
      manifest.credentials,
    )
    manifestChainValid = chain.valid
    if (!chain.valid) {
      return {
        ok: false,
        result: fail(
          'MANIFEST_CHAIN_INVALID',
          `Public Key Manifest continuity log SHA-384 chain is broken at event #${chain.brokenAtSeq}`,
          proof,
        ),
      }
    }
  }
  return { ok: true, manifestChainValid }
}

/**
 * Independently verifies a Virvi Proof v1 (classical WebAuthn) or v2 (hybrid WebAuthn + FIPS 204 ML-DSA
 * or standalone FIPS 204 ML-DSA) artifact offline.
 *
 * Requires a trusted Public Key Manifest or explicitly pinned key(s) — NEVER accepts
 * attacker-supplied unanchored keys. Separates cryptographic validity from temporal
 * expiration and live credential revocation status.
 */
export async function verifyProof(
  input: string | VirviProofArtifact,
  options: VerifyProofOptions,
): Promise<VerificationResult> {
  const parsed = parseProofSchema(input)
  if (!parsed.ok) return parsed.result
  const proof = parsed.proof

  if (options.requirePostQuantum && proof.version === 1) {
    return fail(
      'POST_QUANTUM_REQUIRED',
      'Verifier policy requires a Virvi Proof v2 post-quantum or hybrid proof',
      proof,
    )
  }

  if (options.expectedIdentity && proof.identity.toLowerCase() !== options.expectedIdentity.toLowerCase()) {
    return fail('IDENTITY_MISMATCH', 'Proof identity URN does not match expected identity', proof)
  }

  if (options.expectedRpId && proof.rpId.toLowerCase() !== options.expectedRpId.toLowerCase()) {
    return fail('RP_ID_HASH_MISMATCH', `Proof rpId "${proof.rpId}" does not match expected "${options.expectedRpId}"`, proof)
  }

  if (
    (options.nowSeconds !== undefined && !Number.isFinite(options.nowSeconds)) ||
    (options.clockSkewSeconds !== undefined && (!Number.isFinite(options.clockSkewSeconds) || options.clockSkewSeconds < 0))
  ) {
    return fail('SCHEMA_INVALID', 'nowSeconds must be finite and clockSkewSeconds must be a non-negative finite number', proof)
  }

  if (
    options.expectedChallenge &&
    !constantTimeEqual(utf8Encode(proof.challenge), utf8Encode(options.expectedChallenge))
  ) {
    return fail('CHALLENGE_MISMATCH', 'Proof challenge nonce does not match the expected live challenge', proof)
  }

  if (options.expectedContentSha256) {
    const want = options.expectedContentSha256.trim().toLowerCase()
    const got = proof.context?.contentSha256?.toLowerCase() ?? ''
    if (!SHA256_HEX_RE.test(want) || !got || !constantTimeEqual(utf8Encode(got), utf8Encode(want))) {
      return fail(
        'CONTENT_HASH_MISMATCH',
        'Proof contentSha256 does not match the expected artifact SHA-256 hash',
        proof,
      )
    }
  }

  // Validate trust anchor presence up-front
  if (proof.version === 1) {
    if (!options.manifest && !options.pinnedKey) {
      return fail(
        'TRUST_ANCHOR_REQUIRED',
        'Verification requires a trusted Public Key Manifest or an explicitly pinned public key',
        proof,
      )
    }
  } else {
    const hasPinnedHybrid = Boolean(options.pinnedKey && options.pinnedPqKeys && options.pinnedPqKeys.length > 0)
    const hasPinnedPq = Boolean(options.pinnedPqKeys && options.pinnedPqKeys.length > 0)
    if (!options.manifest && !(proof.signatureType === 'hybrid' ? hasPinnedHybrid : hasPinnedPq)) {
      return fail(
        'TRUST_ANCHOR_REQUIRED',
        proof.signatureType === 'hybrid'
          ? 'Hybrid v2 verification requires a trusted Public Key Manifest or both pinnedKey and pinnedPqKeys'
          : 'Post-quantum v2 verification requires a trusted Public Key Manifest or pinnedPqKeys',
        proof,
      )
    }
  }

  let manifestChainValid: boolean | null = null
  if (options.manifest) {
    const manifestCheck = await verifyManifestHeader(proof, options.manifest)
    if (!manifestCheck.ok) return manifestCheck.result
    manifestChainValid = manifestCheck.manifestChainValid
  }

  // ── Virvi Proof v1 (Classical WebAuthn) ─────────────────────────────────────
  if (proof.version === 1) {
    const expectedWebAuthnChallenge = await computeProofChallengeV1({
      version: proof.version,
      mode: proof.mode,
      issuer: proof.issuer,
      rpId: proof.rpId,
      identity: proof.identity,
      handle: proof.handle,
      purpose: proof.purpose,
      proofId: proof.proofId,
      challenge: proof.challenge,
      issuedAt: proof.issuedAt,
      notBefore: proof.notBefore,
      expiresAt: proof.expiresAt,
      context: proof.context,
      signatureType: proof.signatureType,
    })

    const legRes = await verifyWebAuthnLeg({
      proof,
      leg: {
        credentialId: proof.credentialId,
        keyFingerprint: proof.keyFingerprint,
        assertion: proof.assertion,
      },
      expectedWebAuthnChallenge,
      options,
    })
    if (!legRes.ok) return legRes.result
    const leg = legRes.value

    const temporalStatus = evaluateTemporalStatus(proof, options)
    const warnings: string[] = []
    if (proof.mode === 'quick') {
      warnings.push(
        'Quick Proofs are replayable during their validity window. For real-time confirmation with a specific person, request a Live Challenge Proof.',
      )
    }
    if (leg.storageClass === 'synced') {
      warnings.push(
        'Signed by a synced passkey (backup-eligible across devices). Synced devices are not independent hardware factors.',
      )
    }

    let overallStatus: VerificationResult['overallStatus'] = 'valid'
    let headline = 'Authentic signature · Valid & active'

    if (leg.credentialStatus === 'revoked_after_issuance') {
      overallStatus = 'valid_credential_revoked'
      headline = 'Authentic signature · Signing credential has since been revoked'
      warnings.push(
        `This proof was cryptographically valid when issued, but the signing credential was later revoked${leg.revokedAt ? ` on ${leg.revokedAt}` : ''}${leg.revokeReason ? ` (${leg.revokeReason})` : ''}.`,
      )
    } else if (temporalStatus === 'expired') {
      overallStatus = 'valid_expired'
      headline = 'Authentic signature · Expired'
    } else if (temporalStatus === 'not_yet_valid') {
      overallStatus = 'valid_not_yet_valid'
      headline = 'Authentic signature · Not yet valid'
    }

    return {
      overallStatus,
      cryptographicallyValid: true,
      securityLevel: 'classical',
      temporalStatus,
      credentialStatus: leg.credentialStatus,
      errorCode: null,
      errorMessage: null,
      headline,
      warnings,
      proof,
      details: {
        canonicalChallenge: expectedWebAuthnChallenge,
        origin: leg.origin,
        rpId: proof.rpId,
        signCount: leg.signCount,
        flags: leg.flags,
        storageClass: leg.storageClass,
        algorithm: leg.algorithm,
        manifestChainValid,
        credentialLabel: leg.credentialLabel,
        revokedAt: leg.revokedAt,
        revokeReason: leg.revokeReason,
      },
    }
  }

  // ── Virvi Proof v2 (Hybrid WebAuthn + FIPS 204 ML-DSA OR Standalone ML-DSA) ──
  const payload = await computeProofPayloadV2({
    version: proof.version,
    mode: proof.mode,
    issuer: proof.issuer,
    rpId: proof.rpId,
    identity: proof.identity,
    handle: proof.handle,
    purpose: proof.purpose,
    proofId: proof.proofId,
    challenge: proof.challenge,
    issuedAt: proof.issuedAt,
    notBefore: proof.notBefore,
    expiresAt: proof.expiresAt,
    context: proof.context,
    signatureType: proof.signatureType,
    requiredSignatures: proof.requiredSignatures,
  })

  // 1. If hybrid, strictly verify classical hardware WebAuthn leg first
  let webauthnLeg: VerifiedWebAuthnLeg | null = null
  if (proof.signatureType === 'hybrid') {
    const webauthnTarget = proof.requiredSignatures.find((t) => t.type === 'webauthn')!
    const legRes = await verifyWebAuthnLeg({
      proof,
      leg: proof.webauthn!,
      expectedAlgorithm: webauthnTarget.algorithm as AllowedVerificationAlgorithm,
      expectedWebAuthnChallenge: payload.challenge,
      options,
    })
    if (!legRes.ok) return legRes.result
    webauthnLeg = legRes.value
  }

  // 2. Strictly verify EVERY FIPS 204 ML-DSA post-quantum signature leg (AND semantics)
  const pqDetails: VerifiedPqLegDetail[] = []
  for (const pqSig of proof.pqSignatures) {
    const pqRes = await verifyPqLeg({
      proof,
      pqSig,
      signingBytes: payload.signingBytes,
      options,
    })
    if (!pqRes.ok) return pqRes.result
    pqDetails.push(pqRes.value)
  }

  // 3. All cryptographic legs verified! Evaluate temporal status & aggregate revocation across all legs.
  const temporalStatus = evaluateTemporalStatus(proof, options)
  const warnings: string[] = []
  if (proof.mode === 'quick') {
    warnings.push(
      'Quick Proofs are replayable during their validity window. For real-time confirmation with a specific person, request a Live Challenge Proof.',
    )
  }
  if (webauthnLeg?.storageClass === 'synced') {
    warnings.push(
      'Signed by a synced passkey (backup-eligible across devices). Synced devices are not independent hardware factors.',
    )
  }

  const revokedLegs: Array<{ label: string; revokedAt: string | null; revokeReason: string | null }> = []
  if (webauthnLeg && webauthnLeg.credentialStatus === 'revoked_after_issuance') {
    revokedLegs.push({
      label: webauthnLeg.credentialLabel ?? proof.webauthn!.credentialId,
      revokedAt: webauthnLeg.revokedAt,
      revokeReason: webauthnLeg.revokeReason,
    })
  }
  for (const pq of pqDetails) {
    if (pq.credentialStatus === 'revoked_after_issuance') {
      revokedLegs.push({
        label: pq.credentialLabel ?? pq.credentialId,
        revokedAt: pq.revokedAt ?? null,
        revokeReason: pq.revokeReason ?? null,
      })
    }
  }

  const credentialStatus: CredentialAuthStatus =
    revokedLegs.length > 0
      ? 'revoked_after_issuance'
      : options.manifest
        ? 'active'
        : 'pinned_key'

  const primaryRevoked = revokedLegs[0] ?? null
  const headlinePrefix =
    proof.signatureType === 'hybrid'
      ? 'Authentic hybrid post-quantum signature'
      : 'Authentic post-quantum signature'

  let overallStatus: VerificationResult['overallStatus'] = 'valid'
  let headline = `${headlinePrefix} · Valid & active`

  if (credentialStatus === 'revoked_after_issuance') {
    overallStatus = 'valid_credential_revoked'
    headline = `${headlinePrefix} · Signing credential has since been revoked`
    for (const rl of revokedLegs) {
      warnings.push(
        `This proof was cryptographically valid when issued, but signing credential "${rl.label}" was later revoked${rl.revokedAt ? ` on ${rl.revokedAt}` : ''}${rl.revokeReason ? ` (${rl.revokeReason})` : ''}.`,
      )
    }
  } else if (temporalStatus === 'expired') {
    overallStatus = 'valid_expired'
    headline = `${headlinePrefix} · Expired`
  } else if (temporalStatus === 'not_yet_valid') {
    overallStatus = 'valid_not_yet_valid'
    headline = `${headlinePrefix} · Not yet valid`
  }

  return {
    overallStatus,
    cryptographicallyValid: true,
    securityLevel: proof.signatureType === 'hybrid' ? 'hybrid_pq' : 'pq_only',
    temporalStatus,
    credentialStatus,
    errorCode: null,
    errorMessage: null,
    headline,
    warnings,
    proof,
    details: {
      canonicalChallenge: payload.challenge,
      origin: webauthnLeg?.origin,
      rpId: proof.rpId,
      signCount: webauthnLeg?.signCount,
      flags: webauthnLeg?.flags,
      storageClass: webauthnLeg?.storageClass,
      algorithm: webauthnLeg ? webauthnLeg.algorithm : pqDetails[0].algorithm,
      manifestChainValid,
      credentialLabel: webauthnLeg?.credentialLabel ?? pqDetails[0]?.credentialLabel,
      revokedAt: primaryRevoked?.revokedAt ?? null,
      revokeReason: primaryRevoked?.revokeReason ?? null,
      pqSignatures: pqDetails,
    },
  }
}

/** Encodes a VirviProof v1 or v2 JSON artifact for self-contained `#proof=` URL fragments (never sent to servers). */
export function encodeProofFragment(proof: VirviProofArtifact): string {
  return bytesToBase64Url(utf8Encode(JSON.stringify(proof)))
}

/** Decodes a self-contained `#proof=` URL fragment back into a JSON string (enforcing size cap). */
export function decodeProofFragment(fragmentValue: string): string {
  const raw = fragmentValue.replace(/^#?proof=/, '').trim()
  if (!raw || raw.length > MAX_PROOF_BYTES * 2) {
    throw new Error('Proof URL fragment is missing or exceeds size limit')
  }
  const bytes = base64UrlToBytes(raw)
  if (bytes.byteLength > MAX_PROOF_BYTES) {
    throw new Error('Decoded proof exceeds maximum allowed size')
  }
  return utf8Decode(bytes)
}
