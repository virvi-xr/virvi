import {
  PQ_ALGORITHM_LENGTHS,
  base64UrlToBytes,
  canonicalJson,
  computePqKeyFingerprint,
  isAllowedPqAlgorithm,
  utf8Encode,
  verifyPqBytes,
  type AllowedPqAlgorithm,
} from '@virvixr/proof-verify'
import type { PqEncryptedSeedVault } from '../db/schema.js'

export const PROOF_V2_PQ_ENROLL_DOMAIN = 'virvi-proof:pq-enroll:v2'
export const PROOF_V2_RECOVERY_DOMAIN = 'virvi-proof:recovery:v2'

const ALLOWED_VAULT_KEYS = new Set([
  'version',
  'kdf',
  'cipher',
  'salt',
  'iv',
  'ciphertext',
  'wrappingCredentialId',
  'iterations',
])

const FORBIDDEN_SECRET_KEYS = new Set([
  'seed',
  'secretkey',
  'secret_key',
  'privatekey',
  'private_key',
  'plaintext',
  'passphrase',
  'password',
  'mnemonic',
])

const MAX_PQ_PUBLIC_KEY_B64_CHARS = 4096
const MAX_PQ_SIGNATURE_B64_CHARS = 8192
const MAX_VAULT_FIELD_B64_CHARS = 512

export interface PqEnrollmentEnvelope {
  domain: typeof PROOF_V2_PQ_ENROLL_DOMAIN
  action: 'enroll_pq_credential'
  identityUrn: string
  genesisFingerprint: string
  challenge: string
  algorithm: AllowedPqAlgorithm
  keyFingerprint: string
}

export function buildPqEnrollmentSigningBytes(envelope: PqEnrollmentEnvelope): Uint8Array<ArrayBuffer> {
  return utf8Encode(canonicalJson(envelope))
}

/**
 * Strictly validates an optional opaque client-encrypted PQ seed backup blob.
 *
 * Security invariants:
 * - Virvi NEVER receives, derives, or stores plaintext ML-DSA seeds or secret keys.
 * - Rejects any unknown fields or forbidden secret field names.
 * - Enforces AES-256-GCM 12-byte IV, 16-64B salt, 48-256B ciphertext, and >=310,000 PBKDF2 iterations.
 */
export function validateEncryptedSeedVault(raw: unknown): PqEncryptedSeedVault | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('encryptedSeedVault must be an object or null')
  }
  const obj = raw as Record<string, unknown>

  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_SECRET_KEYS.has(key.toLowerCase())) {
      throw new Error(`Plaintext secret field "${key}" must NEVER be sent to Virvi; wrap the seed client-side`)
    }
    if (!ALLOWED_VAULT_KEYS.has(key)) {
      throw new Error(`encryptedSeedVault contains unsupported field "${key}"`)
    }
  }

  if (obj.version !== 1) {
    throw new Error('encryptedSeedVault.version must be 1')
  }
  if (obj.kdf !== 'webauthn-prf-hkdf-sha384' && obj.kdf !== 'pbkdf2-sha384') {
    throw new Error('encryptedSeedVault.kdf must be "webauthn-prf-hkdf-sha384" or "pbkdf2-sha384"')
  }
  if (obj.cipher !== 'aes-256-gcm') {
    throw new Error('encryptedSeedVault.cipher must be "aes-256-gcm"')
  }

  let saltBytes: Uint8Array
  let ivBytes: Uint8Array
  let ctBytes: Uint8Array
  try {
    if (typeof obj.salt !== 'string' || obj.salt.length > MAX_VAULT_FIELD_B64_CHARS) throw new Error('salt')
    saltBytes = base64UrlToBytes(obj.salt)
    if (typeof obj.iv !== 'string' || obj.iv.length > MAX_VAULT_FIELD_B64_CHARS) throw new Error('iv')
    ivBytes = base64UrlToBytes(obj.iv)
    if (typeof obj.ciphertext !== 'string' || obj.ciphertext.length > MAX_VAULT_FIELD_B64_CHARS) throw new Error('ciphertext')
    ctBytes = base64UrlToBytes(obj.ciphertext)
  } catch {
    throw new Error('encryptedSeedVault salt, iv, and ciphertext must be valid base64url strings')
  }

  if (saltBytes.byteLength < 16 || saltBytes.byteLength > 64) {
    throw new Error('encryptedSeedVault.salt must decode to 16..64 bytes')
  }
  if (ivBytes.byteLength !== 12) {
    throw new Error('encryptedSeedVault.iv must decode to exactly 12 bytes (AES-GCM nonce)')
  }
  if (ctBytes.byteLength < 48 || ctBytes.byteLength > 256) {
    throw new Error('encryptedSeedVault.ciphertext must decode to 48..256 bytes')
  }

  const sanitized: PqEncryptedSeedVault = {
    version: 1,
    kdf: obj.kdf,
    cipher: 'aes-256-gcm',
    salt: obj.salt as string,
    iv: obj.iv as string,
    ciphertext: obj.ciphertext as string,
  }

  if (obj.wrappingCredentialId !== undefined) {
    if (
      typeof obj.wrappingCredentialId !== 'string' ||
      !obj.wrappingCredentialId.trim() ||
      obj.wrappingCredentialId.length > 256
    ) {
      throw new Error('encryptedSeedVault.wrappingCredentialId must be a non-empty string <= 256 chars')
    }
    sanitized.wrappingCredentialId = obj.wrappingCredentialId.trim()
  }

  if (obj.kdf === 'pbkdf2-sha384') {
    if (
      typeof obj.iterations !== 'number' ||
      !Number.isInteger(obj.iterations) ||
      obj.iterations < 310_000 ||
      obj.iterations > 5_000_000
    ) {
      throw new Error('encryptedSeedVault.iterations must be an integer between 310000 and 5000000 for pbkdf2-sha384')
    }
    sanitized.iterations = obj.iterations
  } else if (obj.iterations !== undefined) {
    throw new Error('encryptedSeedVault.iterations is only valid for pbkdf2-sha384')
  }

  return sanitized
}

/**
 * Validates a FIPS 204 ML-DSA public key and verifies its cryptographic Proof-of-Possession
 * signature bound to the identity URN, genesis fingerprint, and one-time server challenge.
 */
export async function validatePqPublicKeyAndProofOfPossession(params: {
  algorithm: unknown
  publicKeyRaw: unknown
  proofOfPossessionSignature: unknown
  identityUrn: string
  genesisFingerprint: string
  challenge: string
}): Promise<{
  algorithm: AllowedPqAlgorithm
  publicKeyRaw: string
  keyFingerprint: string
}> {
  if (!isAllowedPqAlgorithm(params.algorithm)) {
    throw new Error('PQ algorithm must be "ML-DSA-65" or "ML-DSA-87"')
  }
  const algorithm = params.algorithm

  if (typeof params.publicKeyRaw !== 'string' || !params.publicKeyRaw.trim() || params.publicKeyRaw.length > MAX_PQ_PUBLIC_KEY_B64_CHARS) {
    throw new Error('publicKeyRaw is required')
  }
  const publicKeyRaw = params.publicKeyRaw.trim()

  let pkBytes: Uint8Array<ArrayBuffer>
  let keyFingerprint: string
  try {
    pkBytes = base64UrlToBytes(publicKeyRaw)
    const expectedLen = PQ_ALGORITHM_LENGTHS[algorithm].publicKey
    if (pkBytes.byteLength !== expectedLen) {
      throw new Error(`${algorithm} public key must be exactly ${expectedLen} bytes (got ${pkBytes.byteLength})`)
    }
    keyFingerprint = await computePqKeyFingerprint(algorithm, publicKeyRaw)
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : `Invalid ${algorithm} public key`)
  }

  if (
    typeof params.proofOfPossessionSignature !== 'string' ||
    !params.proofOfPossessionSignature.trim() ||
    params.proofOfPossessionSignature.length > MAX_PQ_SIGNATURE_B64_CHARS
  ) {
    throw new Error('proofOfPossessionSignature is required')
  }

  let sigBytes: Uint8Array<ArrayBuffer>
  try {
    sigBytes = base64UrlToBytes(params.proofOfPossessionSignature.trim())
  } catch {
    throw new Error('proofOfPossessionSignature must be valid base64url')
  }
  const expectedSigLen = PQ_ALGORITHM_LENGTHS[algorithm].signature
  if (sigBytes.byteLength !== expectedSigLen) {
    throw new Error(`${algorithm} proofOfPossessionSignature must be exactly ${expectedSigLen} bytes`)
  }

  const envelope: PqEnrollmentEnvelope = {
    domain: PROOF_V2_PQ_ENROLL_DOMAIN,
    action: 'enroll_pq_credential',
    identityUrn: params.identityUrn,
    genesisFingerprint: params.genesisFingerprint,
    challenge: params.challenge,
    algorithm,
    keyFingerprint,
  }
  const signingBytes = buildPqEnrollmentSigningBytes(envelope)

  const ok = verifyPqBytes(algorithm, sigBytes, signingBytes, pkBytes, PROOF_V2_PQ_ENROLL_DOMAIN)
  if (!ok) {
    throw new Error(`Invalid ${algorithm} proof-of-possession signature`)
  }

  return { algorithm, publicKeyRaw, keyFingerprint }
}

/**
 * Verifies a FIPS 204 ML-DSA signature over a recovery envelope (`virvi-proof:recovery:v2` context).
 */
export function verifyPqRecoverySignature(params: {
  pqAlgorithm: AllowedPqAlgorithm
  pqPublicKey: string
  signingBytes: Uint8Array
  pqSignatureBase64Url: string
}): boolean {
  if (
    typeof params.pqPublicKey !== 'string' ||
    params.pqPublicKey.length > MAX_PQ_PUBLIC_KEY_B64_CHARS ||
    typeof params.pqSignatureBase64Url !== 'string' ||
    params.pqSignatureBase64Url.length > MAX_PQ_SIGNATURE_B64_CHARS
  ) {
    return false
  }
  try {
    const pkBytes = base64UrlToBytes(params.pqPublicKey)
    const sigBytes = base64UrlToBytes(params.pqSignatureBase64Url)
    return verifyPqBytes(params.pqAlgorithm, sigBytes, params.signingBytes, pkBytes, PROOF_V2_RECOVERY_DOMAIN)
  } catch {
    return false
  }
}
