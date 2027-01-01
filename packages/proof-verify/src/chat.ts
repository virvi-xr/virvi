import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'
import {
  base64UrlToBytes,
  bytesToBase64Url,
  canonicalJson,
  sha256Hex,
  utf8Encode,
} from './canonical.js'
import type { PublicKeyManifestV1, VerificationResult, VirviProofArtifact } from './types.js'
import { verifyProof } from './verify.js'

/**
 * Virvi Proof Encrypted Chat Protocol v1 (LIV-358):
 * - NIST FIPS 203 ML-KEM-768 post-quantum key encapsulation helpers (for hybrid X25519 + ML-KEM-768 PQXDH).
 * - Canonical signed prekey bundle verification anchored to a peer's Virvi Proof `PublicKeyManifestV1`.
 * - Canonical Proof-signed chat message digest binding (`conversationId`, `messageId`, sender/recipient URNs,
 *   timestamp, plaintext body, and attachment SHA-256 hashes) to prevent cross-thread replay or tampering.
 */

export const PROOF_CHAT_PREKEY_DOMAIN = 'virvi-proof:chat:prekey:v1'
export const PROOF_CHAT_MESSAGE_DOMAIN = 'virvi-proof:chat:message:v1'

export const ML_KEM_768_LENGTHS = {
  publicKey: 1184,
  secretKey: 2400,
  cipherText: 1088,
  sharedSecret: 32,
  seed: 64,
} as const

export const X25519_PUBLIC_KEY_BYTES = 32

export interface GeneratedMlKem768KeyPair {
  /** 64-byte deterministic FIPS 203 seed (d || z). */
  seed: Uint8Array
  publicKey: Uint8Array
  publicKeyBase64Url: string
  secretKey: Uint8Array
  secretKeyBase64Url: string
}

/** Generates (or deterministically derives from a 64-byte seed) a NIST FIPS 203 ML-KEM-768 keypair. */
export function generateMlKem768KeyPair(seed?: Uint8Array): GeneratedMlKem768KeyPair {
  let effectiveSeed: Uint8Array
  if (seed !== undefined) {
    if (seed.byteLength !== ML_KEM_768_LENGTHS.seed) {
      throw new Error(`ML-KEM-768 seed must be exactly ${ML_KEM_768_LENGTHS.seed} bytes`)
    }
    effectiveSeed = new Uint8Array(seed)
  } else {
    effectiveSeed = new Uint8Array(ML_KEM_768_LENGTHS.seed)
    globalThis.crypto.getRandomValues(effectiveSeed)
  }
  const { publicKey, secretKey } = ml_kem768.keygen(effectiveSeed)
  return {
    seed: effectiveSeed,
    publicKey,
    publicKeyBase64Url: bytesToBase64Url(publicKey),
    secretKey,
    secretKeyBase64Url: bytesToBase64Url(secretKey),
  }
}

/** Encapsulates a fresh 32-byte post-quantum shared secret against a peer's ML-KEM-768 public key. */
export function mlKem768Encapsulate(publicKey: Uint8Array | string): {
  cipherText: Uint8Array
  cipherTextBase64Url: string
  sharedSecret: Uint8Array
} {
  const pk = typeof publicKey === 'string' ? base64UrlToBytes(publicKey) : publicKey
  if (pk.byteLength !== ML_KEM_768_LENGTHS.publicKey) {
    throw new Error(`ML-KEM-768 public key must be ${ML_KEM_768_LENGTHS.publicKey} bytes (got ${pk.byteLength})`)
  }
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(pk)
  return {
    cipherText,
    cipherTextBase64Url: bytesToBase64Url(cipherText),
    sharedSecret,
  }
}

/** Decapsulates a 32-byte post-quantum shared secret using the local device's ML-KEM-768 secret key. */
export function mlKem768Decapsulate(
  cipherText: Uint8Array | string,
  secretKey: Uint8Array | string,
): Uint8Array {
  const ct = typeof cipherText === 'string' ? base64UrlToBytes(cipherText) : cipherText
  const sk = typeof secretKey === 'string' ? base64UrlToBytes(secretKey) : secretKey
  if (ct.byteLength !== ML_KEM_768_LENGTHS.cipherText) {
    throw new Error(`ML-KEM-768 ciphertext must be ${ML_KEM_768_LENGTHS.cipherText} bytes (got ${ct.byteLength})`)
  }
  if (sk.byteLength !== ML_KEM_768_LENGTHS.secretKey) {
    throw new Error(`ML-KEM-768 secret key must be ${ML_KEM_768_LENGTHS.secretKey} bytes (got ${sk.byteLength})`)
  }
  return ml_kem768.decapsulate(ct, sk)
}

export interface ChatDevicePrekeyBundle {
  version: 1
  identityUrn: string
  genesisFingerprint: string
  deviceId: string
  deviceLabel: string
  /** Base64url-encoded 32-byte X25519 long-term device identity key. */
  x25519IdentityKey: string
  /** Base64url-encoded 32-byte X25519 signed prekey. */
  x25519SignedPrekey: string
  x25519SignedPrekeyId: number
  /** Base64url-encoded 1184-byte FIPS 203 ML-KEM-768 public key for hybrid PQ key exchange. */
  mlKem768PublicKey: string
  mlKem768PrekeyId: number
  issuedAt: string
  expiresAt: string
}

/** Validates key byte lengths and structural invariants of a `ChatDevicePrekeyBundle`. */
export function validateChatPrekeyBundleShape(bundle: unknown): { ok: true; bundle: ChatDevicePrekeyBundle } | { ok: false; error: string } {
  if (!bundle || typeof bundle !== 'object') return { ok: false, error: 'Prekey bundle must be an object' }
  const b = bundle as Partial<ChatDevicePrekeyBundle>
  if (b.version !== 1) return { ok: false, error: 'Unsupported prekey bundle version' }
  if (typeof b.identityUrn !== 'string' || !b.identityUrn.startsWith('urn:virvi:identity:')) {
    return { ok: false, error: 'Invalid identityUrn' }
  }
  if (typeof b.genesisFingerprint !== 'string' || b.genesisFingerprint.length < 32) {
    return { ok: false, error: 'Invalid genesisFingerprint' }
  }
  if (typeof b.deviceId !== 'string' || !b.deviceId.trim()) {
    return { ok: false, error: 'Invalid deviceId' }
  }
  if (typeof b.deviceLabel !== 'string' || !b.deviceLabel.trim() || b.deviceLabel.length > 80) {
    return { ok: false, error: 'Invalid deviceLabel' }
  }
  if (!Number.isInteger(b.x25519SignedPrekeyId) || (b.x25519SignedPrekeyId ?? -1) < 0) {
    return { ok: false, error: 'Invalid x25519SignedPrekeyId' }
  }
  if (!Number.isInteger(b.mlKem768PrekeyId) || (b.mlKem768PrekeyId ?? -1) < 0) {
    return { ok: false, error: 'Invalid mlKem768PrekeyId' }
  }
  try {
    if (typeof b.x25519IdentityKey !== 'string' || base64UrlToBytes(b.x25519IdentityKey).byteLength !== X25519_PUBLIC_KEY_BYTES) {
      return { ok: false, error: 'x25519IdentityKey must be 32 bytes' }
    }
    if (typeof b.x25519SignedPrekey !== 'string' || base64UrlToBytes(b.x25519SignedPrekey).byteLength !== X25519_PUBLIC_KEY_BYTES) {
      return { ok: false, error: 'x25519SignedPrekey must be 32 bytes' }
    }
    if (typeof b.mlKem768PublicKey !== 'string' || base64UrlToBytes(b.mlKem768PublicKey).byteLength !== ML_KEM_768_LENGTHS.publicKey) {
      return { ok: false, error: `mlKem768PublicKey must be ${ML_KEM_768_LENGTHS.publicKey} bytes` }
    }
  } catch {
    return { ok: false, error: 'Malformed base64url key in prekey bundle' }
  }
  if (typeof b.issuedAt !== 'string' || Number.isNaN(Date.parse(b.issuedAt))) {
    return { ok: false, error: 'Invalid issuedAt timestamp' }
  }
  if (typeof b.expiresAt !== 'string' || Number.isNaN(Date.parse(b.expiresAt))) {
    return { ok: false, error: 'Invalid expiresAt timestamp' }
  }
  if (Date.parse(b.expiresAt) <= Date.parse(b.issuedAt)) {
    return { ok: false, error: 'expiresAt must be after issuedAt' }
  }
  return { ok: true, bundle: b as ChatDevicePrekeyBundle }
}

/** Deterministic SHA-256 hex digest of a chat device prekey bundle (bound as `context.contentHash` in the authorizing Virvi Proof). */
export async function computeChatPrekeyBundleHash(bundle: ChatDevicePrekeyBundle): Promise<string> {
  const canonical = canonicalJson({
    domain: PROOF_CHAT_PREKEY_DOMAIN,
    version: bundle.version,
    identityUrn: bundle.identityUrn,
    genesisFingerprint: bundle.genesisFingerprint.toLowerCase(),
    deviceId: bundle.deviceId,
    deviceLabel: bundle.deviceLabel,
    x25519IdentityKey: bundle.x25519IdentityKey,
    x25519SignedPrekey: bundle.x25519SignedPrekey,
    x25519SignedPrekeyId: bundle.x25519SignedPrekeyId,
    mlKem768PublicKey: bundle.mlKem768PublicKey,
    mlKem768PrekeyId: bundle.mlKem768PrekeyId,
    issuedAt: bundle.issuedAt,
    expiresAt: bundle.expiresAt,
  })
  return sha256Hex(utf8Encode(canonical))
}

export interface ChatPrekeyBindingVerificationResult {
  valid: boolean
  bundleHash: string | null
  error: string | null
  proofVerification: VerificationResult | null
}

/**
 * Cryptographically verifies that a peer's `ChatDevicePrekeyBundle` (X25519 + ML-KEM-768 keys) was
 * authorized by their real Virvi Proof identity credential against their `PublicKeyManifestV1`.
 * Rejects tampered keys, mismatched identity URNs, expired bundles, or invalid signatures.
 */
export async function verifyChatPrekeyBundleBinding(
  bundle: ChatDevicePrekeyBundle,
  bindingProof: VirviProofArtifact,
  manifest: PublicKeyManifestV1,
  opts: { now?: Date; allowExpiredProof?: boolean } = {},
): Promise<ChatPrekeyBindingVerificationResult> {
  const shape = validateChatPrekeyBundleShape(bundle)
  if (!shape.ok) {
    return { valid: false, bundleHash: null, error: shape.error, proofVerification: null }
  }

  const now = opts.now ?? new Date()
  if (Date.parse(bundle.expiresAt) < now.getTime()) {
    return { valid: false, bundleHash: null, error: 'Chat device prekey bundle has expired', proofVerification: null }
  }

  if (bundle.identityUrn.toLowerCase() !== manifest.identity.urn.toLowerCase()) {
    return { valid: false, bundleHash: null, error: 'Prekey bundle identity URN does not match manifest', proofVerification: null }
  }
  if (bundle.genesisFingerprint.toLowerCase() !== manifest.identity.genesisFingerprint.toLowerCase()) {
    return { valid: false, bundleHash: null, error: 'Prekey bundle genesis fingerprint does not match manifest', proofVerification: null }
  }

  const bundleHash = await computeChatPrekeyBundleHash(bundle)
  const proofRes = await verifyProof(bindingProof, {
    manifest,
    expectedIdentity: bundle.identityUrn,
    expectedContentSha256: bundleHash,
    nowSeconds: Math.floor(now.getTime() / 1000),
  })

  // A prekey binding proof stays valid for the lifetime of the bundle (up to 90d), even after the short quick-proof TTL passes,
  // provided every cryptographic signature, genesis link, and credential status check passed cleanly.
  const acceptedStatus =
    proofRes.cryptographicallyValid &&
    (proofRes.overallStatus === 'valid' ||
      (opts.allowExpiredProof !== false && proofRes.overallStatus === 'valid_expired'))

  if (!acceptedStatus) {
    return {
      valid: false,
      bundleHash,
      error: proofRes.errorMessage ?? proofRes.headline ?? 'Prekey bundle Virvi Proof verification failed',
      proofVerification: proofRes,
    }
  }

  return { valid: true, bundleHash, error: null, proofVerification: proofRes }
}

export interface ChatAttachmentHash {
  name: string
  sha256: string
  bytes: number
  type?: string
}

export interface ChatProofMessageDigestInput {
  version: 1
  conversationId: string
  messageId: string
  senderIdentityUrn: string
  recipientIdentityUrn: string
  sentAt: string
  body: string
  attachmentHashes?: ChatAttachmentHash[]
}

/**
 * Computes the canonical SHA-256 hex digest bound to a Proof-signed encrypted chat message.
 * Binds conversation ID, message ID, sender & recipient URNs, timestamp, plaintext body, and
 * file-hash attachments so a signed message cannot be altered or replayed into another thread.
 */
export async function computeChatMessageContentHash(input: ChatProofMessageDigestInput): Promise<string> {
  const normalizedAttachments = (input.attachmentHashes ?? []).map((a) => ({
    name: a.name,
    sha256: a.sha256.trim().toLowerCase(),
    bytes: a.bytes,
    ...(a.type ? { type: a.type } : {}),
  }))
  const canonical = canonicalJson({
    domain: PROOF_CHAT_MESSAGE_DOMAIN,
    version: input.version,
    conversationId: input.conversationId,
    messageId: input.messageId,
    senderIdentityUrn: input.senderIdentityUrn.toLowerCase(),
    recipientIdentityUrn: input.recipientIdentityUrn.toLowerCase(),
    sentAt: input.sentAt,
    body: input.body,
    attachmentHashes: normalizedAttachments,
  })
  return sha256Hex(utf8Encode(canonical))
}

export interface ChatMessageProofVerificationResult {
  valid: boolean
  expectedContentHash: string
  error: string | null
  proofVerification: VerificationResult | null
}

/**
 * Verifies an inline Virvi Proof signature attached inside a decrypted chat message against
 * the sender's `PublicKeyManifestV1` and exact thread/message metadata.
 */
export async function verifyChatMessageProof(
  message: ChatProofMessageDigestInput,
  proofArtifact: VirviProofArtifact,
  senderManifest: PublicKeyManifestV1,
  opts: { now?: Date } = {},
): Promise<ChatMessageProofVerificationResult> {
  const expectedContentHash = await computeChatMessageContentHash(message)

  const proofRes = await verifyProof(proofArtifact, {
    manifest: senderManifest,
    expectedIdentity: message.senderIdentityUrn,
    expectedContentSha256: expectedContentHash,
    ...(opts.now ? { nowSeconds: Math.floor(opts.now.getTime() / 1000) } : {}),
  })

  // Signed chat messages remain historically verifiable after their short online proof TTL passes,
  // provided all cryptographic signatures & credential validity at signing time passed cleanly.
  const acceptedStatus =
    proofRes.cryptographicallyValid &&
    (proofRes.overallStatus === 'valid' ||
      proofRes.overallStatus === 'valid_expired' ||
      proofRes.overallStatus === 'valid_credential_revoked')

  if (!acceptedStatus) {
    return {
      valid: false,
      expectedContentHash,
      error: proofRes.errorMessage ?? proofRes.headline ?? 'Message Virvi Proof signature verification failed',
      proofVerification: proofRes,
    }
  }

  return {
    valid: true,
    expectedContentHash,
    error: null,
    proofVerification: proofRes,
  }
}
