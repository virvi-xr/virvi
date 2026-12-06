import { ml_dsa65, ml_dsa87 } from '@noble/post-quantum/ml-dsa.js'
import {
  PROOF_V2_CHALLENGE_DOMAIN,
  PROOF_V2_PQ_KEY_DOMAIN,
  base64UrlToBytes,
  bytesToBase64Url,
  canonicalJson,
  sha384Hex,
  utf8Encode,
} from './canonical.js'
import type { AllowedPqAlgorithm } from './types.js'

/**
 * NIST FIPS 204 Post-Quantum Signature primitives (ML-DSA-65 & ML-DSA-87) for Virvi Proof v2.
 * Pure TypeScript via @noble/post-quantum — runs identically offline in browsers and Node 20+.
 */

export const ALLOWED_PQ_ALGORITHMS: readonly AllowedPqAlgorithm[] = ['ML-DSA-65', 'ML-DSA-87'] as const

export const PQ_ALGORITHM_LENGTHS: Record<
  AllowedPqAlgorithm,
  { publicKey: number; secretKey: number; signature: number; seed: number; nistLevel: 3 | 5 }
> = {
  'ML-DSA-65': { publicKey: 1952, secretKey: 4032, signature: 3309, seed: 32, nistLevel: 3 },
  'ML-DSA-87': { publicKey: 2592, secretKey: 4896, signature: 4627, seed: 32, nistLevel: 5 },
}

export function isAllowedPqAlgorithm(value: unknown): value is AllowedPqAlgorithm {
  return value === 'ML-DSA-65' || value === 'ML-DSA-87'
}

function dsaFor(algorithm: AllowedPqAlgorithm) {
  return algorithm === 'ML-DSA-87' ? ml_dsa87 : ml_dsa65
}

/**
 * Computes the canonical 96-hex-char SHA-384 fingerprint of a FIPS 204 ML-DSA public key.
 * Enforces exact raw public key byte length before hashing.
 */
export async function computePqKeyFingerprint(
  algorithm: AllowedPqAlgorithm,
  publicKeyRaw: string,
): Promise<string> {
  if (!isAllowedPqAlgorithm(algorithm)) {
    throw new Error(`Unsupported PQ algorithm: ${String(algorithm)}`)
  }
  const bytes = base64UrlToBytes(publicKeyRaw)
  const expected = PQ_ALGORITHM_LENGTHS[algorithm].publicKey
  if (bytes.byteLength !== expected) {
    throw new Error(`${algorithm} public key must be exactly ${expected} bytes (got ${bytes.byteLength})`)
  }
  const normalizedRaw = bytesToBase64Url(bytes)
  return sha384Hex(
    canonicalJson({
      domain: PROOF_V2_PQ_KEY_DOMAIN,
      algorithm,
      publicKeyRaw: normalizedRaw,
    }),
  )
}

export interface GeneratedPqKeyPair {
  algorithm: AllowedPqAlgorithm
  /** 32-byte deterministic seed (suitable for WebAuthn PRF AES-GCM wrapping or recovery mnemonic). */
  seed: Uint8Array
  publicKey: Uint8Array
  /** Base64url-encoded raw FIPS 204 public key bytes for manifest registration. */
  publicKeyRaw: string
  secretKey: Uint8Array
  /** Canonical 96-hex-char SHA-384 fingerprint bound to algorithm + publicKeyRaw. */
  keyFingerprint: string
}

/**
 * Generates (or deterministically derives from a 32-byte seed) a FIPS 204 ML-DSA keypair.
 * Call `zeroizeBytes(kp.secretKey)` and `zeroizeBytes(kp.seed)` as soon as signing completes.
 */
export async function generatePqKeyPair(
  algorithm: AllowedPqAlgorithm = 'ML-DSA-65',
  seed?: Uint8Array,
): Promise<GeneratedPqKeyPair> {
  if (!isAllowedPqAlgorithm(algorithm)) {
    throw new Error(`Unsupported PQ algorithm: ${String(algorithm)}`)
  }
  const spec = PQ_ALGORITHM_LENGTHS[algorithm]
  let effectiveSeed: Uint8Array
  if (seed !== undefined) {
    if (seed.byteLength !== spec.seed) {
      throw new Error(`${algorithm} seed must be exactly ${spec.seed} bytes`)
    }
    effectiveSeed = new Uint8Array(seed)
  } else {
    effectiveSeed = new Uint8Array(spec.seed)
    globalThis.crypto.getRandomValues(effectiveSeed)
  }
  const { publicKey, secretKey } = dsaFor(algorithm).keygen(effectiveSeed)
  const publicKeyRaw = bytesToBase64Url(publicKey)
  const keyFingerprint = await computePqKeyFingerprint(algorithm, publicKeyRaw)
  return {
    algorithm,
    seed: effectiveSeed,
    publicKey,
    publicKeyRaw,
    secretKey,
    keyFingerprint,
  }
}

/** Signs raw message bytes using FIPS 204 ML-DSA with explicit domain-separation context. */
export function signPqBytes(
  algorithm: AllowedPqAlgorithm,
  message: Uint8Array,
  secretKey: Uint8Array,
  contextDomain: string = PROOF_V2_CHALLENGE_DOMAIN,
): Uint8Array {
  if (!isAllowedPqAlgorithm(algorithm)) {
    throw new Error(`Unsupported PQ algorithm: ${String(algorithm)}`)
  }
  const spec = PQ_ALGORITHM_LENGTHS[algorithm]
  if (secretKey.byteLength !== spec.secretKey) {
    throw new Error(`${algorithm} secret key must be exactly ${spec.secretKey} bytes`)
  }
  return dsaFor(algorithm).sign(message, secretKey, { context: utf8Encode(contextDomain) })
}

/** Verifies a FIPS 204 ML-DSA signature with strict key/signature length checks and context domain binding. */
export function verifyPqBytes(
  algorithm: AllowedPqAlgorithm,
  signatureBytes: Uint8Array,
  message: Uint8Array,
  publicKeyBytes: Uint8Array,
  contextDomain: string = PROOF_V2_CHALLENGE_DOMAIN,
): boolean {
  if (
    !isAllowedPqAlgorithm(algorithm) ||
    !(signatureBytes instanceof Uint8Array) ||
    !(message instanceof Uint8Array) ||
    !(publicKeyBytes instanceof Uint8Array)
  ) {
    return false
  }
  const spec = PQ_ALGORITHM_LENGTHS[algorithm]
  if (publicKeyBytes.byteLength !== spec.publicKey || signatureBytes.byteLength !== spec.signature) {
    return false
  }
  try {
    return dsaFor(algorithm).verify(signatureBytes, message, publicKeyBytes, {
      context: utf8Encode(contextDomain),
    })
  } catch {
    return false
  }
}

/** Overwrites sensitive key material (seed or secretKey) in memory with zeros. */
export function zeroizeBytes(buf: Uint8Array): void {
  buf.fill(0)
}
