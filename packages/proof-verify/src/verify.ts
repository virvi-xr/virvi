import {
  MAX_PROOF_BYTES,
  PROOF_V1_CHALLENGE_DOMAIN,
  PROOF_V1_EVENT_DOMAIN,
  base64UrlToBytes,
  canonicalJson,
  constantTimeEqual,
  sha256,
  sha384Base64Url,
  sha384Hex,
  utf8Decode,
  utf8Encode,
} from './canonical.js'
import { derToRawEcdsa } from './der.js'
import type {
  AllowedVerificationAlgorithm,
  CredentialAuthStatus,
  ProofErrorCode,
  PublicKeyManifestEvent,
  PublicKeyManifestV1,
  TemporalStatus,
  VerificationResult,
  VerifyProofOptions,
  VirviProofContext,
  VirviProofV1,
} from './types.js'

const ALLOWED_TOP_LEVEL_KEYS = new Set([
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

const ALLOWED_CONTEXT_KEYS = new Set(['platform', 'recipient', 'description', 'url'])
const ALLOWED_ASSERTION_KEYS = new Set(['authenticatorData', 'clientDataJSON', 'signature', 'userHandle'])
const ALLOWED_ALGORITHMS = new Set<AllowedVerificationAlgorithm>(['ES256', 'ES384', 'EdDSA', 'RS256'])
const IDENTITY_URN_RE = /^urn:virvi:identity:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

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

/** Independently verifies a manifest's SHA-384 continuity log chain offline. */
export async function verifyManifestEventChain(
  identityUrn: string,
  events: PublicKeyManifestEvent[],
): Promise<{ valid: boolean; checkedCount: number; brokenAtSeq: number | null }> {
  const sorted = [...events].sort((a, b) => a.seq - b.seq)
  let expectedPrev: string | null = null
  for (let i = 0; i < sorted.length; i++) {
    const ev = sorted[i]
    if (ev.seq !== i + 1 || ev.prevEventHash !== expectedPrev) {
      return { valid: false, checkedCount: i, brokenAtSeq: ev.seq }
    }
    const occurredAtIso = new Date(ev.occurredAt).toISOString()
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
      return { valid: false, checkedCount: i, brokenAtSeq: ev.seq }
    }
    expectedPrev = ev.eventHash
  }
  return { valid: true, checkedCount: sorted.length, brokenAtSeq: null }
}

function fail(
  errorCode: ProofErrorCode,
  errorMessage: string,
  proof: VirviProofV1 | null = null,
): VerificationResult {
  return {
    overallStatus: 'invalid',
    cryptographicallyValid: false,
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

function parseProofSchema(input: string | VirviProofV1): { ok: true; proof: VirviProofV1 } | { ok: false; result: VerificationResult } {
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

  // Reject any unknown top-level properties (zero unsigned claims)
  for (const key of Object.keys(rawObj)) {
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
      return {
        ok: false,
        result: fail('UNSIGNED_EXTRA_CLAIMS', `Proof contains disallowed or unsigned top-level claim: "${key}"`),
      }
    }
  }

  if (rawObj.version !== 1) {
    return { ok: false, result: fail('UNSUPPORTED_VERSION', `Unsupported proof version: ${String(rawObj.version)}`) }
  }
  if (rawObj.mode !== 'quick' && rawObj.mode !== 'live') {
    return { ok: false, result: fail('SCHEMA_INVALID', 'Proof mode must be "quick" or "live"') }
  }
  if (typeof rawObj.issuer !== 'string' || !originOf(rawObj.issuer)) {
    return { ok: false, result: fail('SCHEMA_INVALID', 'Proof issuer must be a valid HTTP(S) URL') }
  }
  if (typeof rawObj.rpId !== 'string' || !/^[a-z0-9.-]+$/i.test(rawObj.rpId)) {
    return { ok: false, result: fail('SCHEMA_INVALID', 'Proof rpId is invalid') }
  }
  if (typeof rawObj.identity !== 'string' || !IDENTITY_URN_RE.test(rawObj.identity)) {
    return { ok: false, result: fail('SCHEMA_INVALID', 'Proof identity must be a valid urn:virvi:identity:<uuid>') }
  }
  if (rawObj.handle !== undefined && (typeof rawObj.handle !== 'string' || rawObj.handle.length > 64)) {
    return { ok: false, result: fail('SCHEMA_INVALID', 'Proof handle is invalid') }
  }
  if (typeof rawObj.purpose !== 'string' || !rawObj.purpose.trim() || rawObj.purpose.length > 64) {
    return { ok: false, result: fail('SCHEMA_INVALID', 'Proof purpose is required') }
  }
  if (typeof rawObj.proofId !== 'string' || !rawObj.proofId.trim() || rawObj.proofId.length > 128) {
    return { ok: false, result: fail('SCHEMA_INVALID', 'Proof proofId is required') }
  }
  if (typeof rawObj.challenge !== 'string' || rawObj.challenge.length < 32 || rawObj.challenge.length > 256) {
    return { ok: false, result: fail('SCHEMA_INVALID', 'Proof challenge must contain at least 256 bits of entropy') }
  }
  for (const field of ['issuedAt', 'notBefore', 'expiresAt'] as const) {
    const val = rawObj[field]
    if (typeof val !== 'number' || !Number.isInteger(val) || val <= 0) {
      return { ok: false, result: fail('SCHEMA_INVALID', `Proof ${field} must be a positive Unix timestamp in seconds`) }
    }
  }
  if ((rawObj.expiresAt as number) <= (rawObj.notBefore as number)) {
    return { ok: false, result: fail('SCHEMA_INVALID', 'Proof expiresAt must be after notBefore') }
  }
  if (rawObj.context !== undefined) {
    if (!isPlainObject(rawObj.context)) {
      return { ok: false, result: fail('SCHEMA_INVALID', 'Proof context must be an object') }
    }
    for (const ck of Object.keys(rawObj.context)) {
      if (!ALLOWED_CONTEXT_KEYS.has(ck)) {
        return { ok: false, result: fail('UNSIGNED_EXTRA_CLAIMS', `Proof context contains disallowed field: "${ck}"`) }
      }
      const cv = rawObj.context[ck]
      if (cv !== undefined && (typeof cv !== 'string' || cv.length > 500)) {
        return { ok: false, result: fail('SCHEMA_INVALID', `Proof context.${ck} must be a string <= 500 chars`) }
      }
    }
  }
  if (typeof rawObj.credentialId !== 'string' || !rawObj.credentialId.trim() || rawObj.credentialId.length > 128) {
    return { ok: false, result: fail('SCHEMA_INVALID', 'Proof credentialId is required') }
  }
  if (typeof rawObj.keyFingerprint !== 'string' || !/^[0-9a-f]{96}$/i.test(rawObj.keyFingerprint)) {
    return { ok: false, result: fail('SCHEMA_INVALID', 'Proof keyFingerprint must be a 96-char SHA-384 hex digest') }
  }
  if (rawObj.signatureType !== 'webauthn') {
    return {
      ok: false,
      result: fail(
        'UNSUPPORTED_SIGNATURE_TYPE',
        `Signature type "${String(rawObj.signatureType)}" is not supported by this verifier version`,
      ),
    }
  }
  if (!isPlainObject(rawObj.assertion)) {
    return { ok: false, result: fail('SCHEMA_INVALID', 'Proof assertion must be an object') }
  }
  for (const ak of Object.keys(rawObj.assertion)) {
    if (!ALLOWED_ASSERTION_KEYS.has(ak)) {
      return { ok: false, result: fail('UNSIGNED_EXTRA_CLAIMS', `Proof assertion contains disallowed field: "${ak}"`) }
    }
  }
  for (const reqKey of ['authenticatorData', 'clientDataJSON', 'signature'] as const) {
    if (typeof rawObj.assertion[reqKey] !== 'string' || !rawObj.assertion[reqKey]) {
      return { ok: false, result: fail('SCHEMA_INVALID', `Proof assertion.${reqKey} is required`) }
    }
  }

  return { ok: true, proof: rawObj as unknown as VirviProofV1 }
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

/**
 * Independently verifies a Virvi Proof v1 artifact offline using Web Crypto.
 *
 * Requires a trusted Public Key Manifest or explicitly pinned key — NEVER accepts
 * attacker-supplied unanchored keys. Separates cryptographic validity from temporal
 * expiration and live credential revocation status.
 */
export async function verifyProof(
  input: string | VirviProofV1,
  options: VerifyProofOptions,
): Promise<VerificationResult> {
  const parsed = parseProofSchema(input)
  if (!parsed.ok) return parsed.result
  const proof = parsed.proof

  if (!options.manifest && !options.pinnedKey) {
    return fail(
      'TRUST_ANCHOR_REQUIRED',
      'Verification requires a trusted Public Key Manifest or an explicitly pinned public key',
      proof,
    )
  }

  if (options.expectedIdentity && proof.identity.toLowerCase() !== options.expectedIdentity.toLowerCase()) {
    return fail('IDENTITY_MISMATCH', 'Proof identity URN does not match expected identity', proof)
  }

  if (options.expectedRpId && proof.rpId.toLowerCase() !== options.expectedRpId.toLowerCase()) {
    return fail('RP_ID_HASH_MISMATCH', `Proof rpId "${proof.rpId}" does not match expected "${options.expectedRpId}"`, proof)
  }

  if (options.expectedChallenge && proof.challenge !== options.expectedChallenge) {
    return fail('CHALLENGE_MISMATCH', 'Proof challenge nonce does not match the expected live challenge', proof)
  }

  // Resolve public key strictly from trusted manifest or pinned key
  let trustedAlgorithm: AllowedVerificationAlgorithm
  let trustedJwk: Record<string, unknown>
  let credentialStatus: CredentialAuthStatus
  let credentialLabel: string | undefined
  let revokedAt: string | null = null
  let revokeReason: string | null = null
  let manifestChainValid: boolean | null = null

  if (options.manifest) {
    const manifest: PublicKeyManifestV1 = options.manifest
    if (manifest.identity.urn.toLowerCase() !== proof.identity.toLowerCase()) {
      return fail('IDENTITY_MISMATCH', 'Proof identity URN does not match the supplied Public Key Manifest', proof)
    }
    if (manifest.continuityLog && manifest.continuityLog.length > 0) {
      const chain = await verifyManifestEventChain(manifest.identity.urn, manifest.continuityLog)
      manifestChainValid = chain.valid
      if (!chain.valid) {
        return fail(
          'MANIFEST_CHAIN_INVALID',
          `Public Key Manifest continuity log SHA-384 chain is broken at event #${chain.brokenAtSeq}`,
          proof,
        )
      }
    }
    const cred = manifest.credentials.find(
      (c) => c.reference === proof.credentialId || c.id === proof.credentialId,
    )
    if (!cred) {
      return fail('CREDENTIAL_NOT_FOUND', `Credential "${proof.credentialId}" is not authorized in this identity's manifest`, proof)
    }
    if (cred.keyFingerprint.toLowerCase() !== proof.keyFingerprint.toLowerCase()) {
      return fail('KEY_FINGERPRINT_MISMATCH', 'Proof keyFingerprint does not match the manifest credential key fingerprint', proof)
    }
    if (!ALLOWED_ALGORITHMS.has(cred.algorithm as AllowedVerificationAlgorithm) || !cred.publicKeyJwk) {
      return fail('UNSUPPORTED_ALGORITHM', `Unsupported or missing JWK for credential algorithm "${cred.algorithm}"`, proof)
    }
    trustedAlgorithm = cred.algorithm as AllowedVerificationAlgorithm
    trustedJwk = cred.publicKeyJwk
    credentialLabel = cred.label
    revokedAt = cred.revokedAt ?? null
    revokeReason = cred.revokeReason ?? null

    if (cred.status === 'revoked') {
      const revokedSec = cred.revokedAt ? Math.floor(new Date(cred.revokedAt).getTime() / 1000) : 0
      if (revokedSec > 0 && revokedSec <= proof.issuedAt) {
        return fail(
          'CREDENTIAL_REVOKED_BEFORE_ISSUANCE',
          'Signing credential was already revoked before this proof was issued',
          proof,
        )
      }
      credentialStatus = 'revoked_after_issuance'
    } else {
      credentialStatus = 'active'
    }
  } else {
    const pinned = options.pinnedKey!
    if (pinned.identity.toLowerCase() !== proof.identity.toLowerCase()) {
      return fail('IDENTITY_MISMATCH', 'Proof identity URN does not match the pinned identity', proof)
    }
    if (pinned.credentialId !== proof.credentialId) {
      return fail('CREDENTIAL_NOT_FOUND', 'Proof credentialId does not match the pinned credential', proof)
    }
    if (pinned.keyFingerprint.toLowerCase() !== proof.keyFingerprint.toLowerCase()) {
      return fail('KEY_FINGERPRINT_MISMATCH', 'Proof keyFingerprint does not match the pinned key', proof)
    }
    if (!ALLOWED_ALGORITHMS.has(pinned.algorithm)) {
      return fail('UNSUPPORTED_ALGORITHM', `Unsupported pinned key algorithm "${pinned.algorithm}"`, proof)
    }
    trustedAlgorithm = pinned.algorithm
    trustedJwk = pinned.publicKeyJwk
    credentialStatus = 'pinned_key'
  }

  // Compute canonical SHA-384 challenge over ALL security-relevant claims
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

  // Decode WebAuthn assertion components
  let authDataBytes: Uint8Array<ArrayBuffer>
  let clientDataBytes: Uint8Array<ArrayBuffer>
  let signatureBytes: Uint8Array<ArrayBuffer>
  try {
    authDataBytes = base64UrlToBytes(proof.assertion.authenticatorData)
    clientDataBytes = base64UrlToBytes(proof.assertion.clientDataJSON)
    signatureBytes = base64UrlToBytes(proof.assertion.signature)
  } catch {
    return fail('SCHEMA_INVALID', 'Malformed base64url encoding in WebAuthn assertion', proof)
  }

  // Parse and verify clientDataJSON
  let clientData: { type?: unknown; challenge?: unknown; origin?: unknown }
  try {
    clientData = JSON.parse(utf8Decode(clientDataBytes))
  } catch {
    return fail('SCHEMA_INVALID', 'Malformed clientDataJSON in WebAuthn assertion', proof)
  }

  if (clientData.type !== 'webauthn.get') {
    return fail('CEREMONY_TYPE_INVALID', `Expected WebAuthn ceremony type "webauthn.get", got "${String(clientData.type)}"`, proof)
  }

  if (
    typeof clientData.challenge !== 'string' ||
    !constantTimeEqual(utf8Encode(clientData.challenge), utf8Encode(expectedWebAuthnChallenge))
  ) {
    return fail(
      'CHALLENGE_MISMATCH',
      'WebAuthn challenge does not match canonical SHA-384 digest of proof claims (claims may have been modified)',
      proof,
    )
  }

  if (typeof clientData.origin !== 'string') {
    return fail('ORIGIN_MISMATCH', 'Missing origin in WebAuthn clientDataJSON', proof)
  }
  const actualOrigin = originOf(clientData.origin)
  if (!actualOrigin) {
    return fail('ORIGIN_MISMATCH', 'Invalid origin URL in WebAuthn clientDataJSON', proof)
  }
  const allowedOrigins =
    options.expectedOrigins && options.expectedOrigins.length > 0
      ? options.expectedOrigins.map((o) => originOf(o)).filter((o): o is string => Boolean(o))
      : [originOf(proof.issuer)!]

  if (!allowedOrigins.includes(actualOrigin)) {
    return fail('ORIGIN_MISMATCH', `WebAuthn origin "${actualOrigin}" is not in allowed origins`, proof)
  }
  if (!hostMatchesRpId(new URL(actualOrigin).hostname, proof.rpId)) {
    return fail('ORIGIN_MISMATCH', `WebAuthn origin "${actualOrigin}" does not match rpId "${proof.rpId}"`, proof)
  }

  // Parse and verify authenticatorData
  let parsedAuthData: ReturnType<typeof parseAuthenticatorData>
  try {
    parsedAuthData = parseAuthenticatorData(authDataBytes)
  } catch (err) {
    return fail('SCHEMA_INVALID', err instanceof Error ? err.message : 'Malformed authenticatorData', proof)
  }

  const expectedRpIdHash = await sha256(proof.rpId)
  if (!constantTimeEqual(parsedAuthData.rpIdHash, expectedRpIdHash)) {
    return fail('RP_ID_HASH_MISMATCH', 'WebAuthn authenticatorData rpIdHash does not match proof rpId', proof)
  }
  if (!parsedAuthData.flags.userPresent) {
    return fail('USER_PRESENCE_MISSING', 'Authenticator did not assert User Presence (UP=false)', proof)
  }
  if (!parsedAuthData.flags.userVerified) {
    return fail('USER_VERIFICATION_MISSING', 'Authenticator did not assert fresh User Verification (UV=false)', proof)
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
    return fail('SIGNATURE_INVALID', 'Cryptographic signature verification failed', proof)
  }

  // Signature is mathematically authentic! Now evaluate temporal validity & revocation cleanly.
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000)
  const skew = options.clockSkewSeconds ?? 30
  let temporalStatus: TemporalStatus = 'valid'
  if (now + skew < proof.notBefore) {
    temporalStatus = 'not_yet_valid'
  } else if (now - skew > proof.expiresAt) {
    temporalStatus = 'expired'
  }

  const storageClass =
    parsedAuthData.flags.backupEligible || parsedAuthData.flags.backupState
      ? 'synced'
      : 'device_bound'

  const warnings: string[] = []
  if (proof.mode === 'quick') {
    warnings.push(
      'Quick Proofs are replayable during their validity window. For real-time confirmation with a specific person, request a Live Challenge Proof.',
    )
  }
  if (storageClass === 'synced') {
    warnings.push(
      'Signed by a synced passkey (backup-eligible across devices). Synced devices are not independent hardware factors.',
    )
  }

  let overallStatus: VerificationResult['overallStatus'] = 'valid'
  let headline = 'Authentic signature · Valid & active'

  if (credentialStatus === 'revoked_after_issuance') {
    overallStatus = 'valid_credential_revoked'
    headline = 'Authentic signature · Signing credential has since been revoked'
    warnings.push(
      `This proof was cryptographically valid when issued, but the signing credential was later revoked${revokedAt ? ` on ${revokedAt}` : ''}${revokeReason ? ` (${revokeReason})` : ''}.`,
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
    temporalStatus,
    credentialStatus,
    errorCode: null,
    errorMessage: null,
    headline,
    warnings,
    proof,
    details: {
      canonicalChallenge: expectedWebAuthnChallenge,
      origin: actualOrigin,
      rpId: proof.rpId,
      signCount: parsedAuthData.signCount,
      flags: parsedAuthData.flags,
      storageClass,
      algorithm: trustedAlgorithm,
      manifestChainValid,
      credentialLabel,
      revokedAt,
      revokeReason,
    },
  }
}

/** Encodes a VirviProofV1 JSON artifact for self-contained `#proof=` URL fragments (never sent to servers). */
export function encodeProofFragment(proof: VirviProofV1): string {
  const bytes = utf8Encode(JSON.stringify(proof))
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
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
