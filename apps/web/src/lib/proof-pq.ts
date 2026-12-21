'use client'

import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser'
import {
  base64UrlToBytes,
  bytesToBase64Url,
  canonicalJson,
  generatePqKeyPair,
  signPqBytes,
  utf8Encode,
  zeroizeBytes,
  type AllowedPqAlgorithm,
} from '@virvixr/proof-verify'

export const PROOF_V2_PQ_ENROLL_DOMAIN = 'virvi-proof:pq-enroll:v2'
export const PROOF_V2_RECOVERY_DOMAIN = 'virvi-proof:recovery:v2'
const PRF_HKDF_INFO = 'virvi-proof:pq-seed-wrap:v1'
const DEFAULT_PBKDF2_ITERATIONS = 600_000
const LOCAL_VAULT_STORAGE_PREFIX = 'virvi_proof_pq_local_vault_v1:'

export interface PqEncryptedSeedVault {
  version: 1
  kdf: 'webauthn-prf-hkdf-sha384' | 'pbkdf2-sha384'
  cipher: 'aes-256-gcm'
  salt: string
  iv: string
  ciphertext: string
  wrappingCredentialId?: string
  iterations?: number
}

function assertWebCrypto(): SubtleCrypto {
  if (typeof window === 'undefined' || !window.crypto?.subtle) {
    throw new Error('Browser Web Crypto API is required for post-quantum key operations')
  }
  return window.crypto.subtle
}

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const buf = new Uint8Array(new ArrayBuffer(length))
  window.crypto.getRandomValues(buf)
  return buf
}

function toArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(bytes.byteLength))
  out.set(bytes)
  return out
}

async function deriveAesKeyFromPrfOutput(prfOutput: Uint8Array, salt: Uint8Array): Promise<CryptoKey> {
  const subtle = assertWebCrypto()
  const baseKey = await subtle.importKey('raw', toArrayBufferView(prfOutput), 'HKDF', false, ['deriveKey'])
  return subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-384',
      salt: toArrayBufferView(salt),
      info: utf8Encode(PRF_HKDF_INFO),
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

async function deriveAesKeyFromPassphrase(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const subtle = assertWebCrypto()
  const baseKey = await subtle.importKey('raw', utf8Encode(passphrase), 'PBKDF2', false, ['deriveKey'])
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      hash: 'SHA-384',
      salt: toArrayBufferView(salt),
      iterations,
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/** Encrypts a 32-byte ML-DSA seed client-side using WebAuthn PRF output (HKDF-SHA-384 -> AES-256-GCM). */
export async function wrapSeedWithPrf(params: {
  seed: Uint8Array
  prfOutput: Uint8Array
  salt: Uint8Array
  wrappingCredentialId?: string
}): Promise<PqEncryptedSeedVault> {
  const subtle = assertWebCrypto()
  const iv = randomBytes(12)
  const aesKey = await deriveAesKeyFromPrfOutput(params.prfOutput, params.salt)
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, toArrayBufferView(params.seed))
  return {
    version: 1,
    kdf: 'webauthn-prf-hkdf-sha384',
    cipher: 'aes-256-gcm',
    salt: bytesToBase64Url(params.salt),
    iv: bytesToBase64Url(iv),
    ciphertext: bytesToBase64Url(new Uint8Array(ct)),
    ...(params.wrappingCredentialId ? { wrappingCredentialId: params.wrappingCredentialId } : {}),
  }
}

/** Encrypts a 32-byte ML-DSA seed client-side using PBKDF2-SHA-384 (600k iterations) + AES-256-GCM. */
export async function wrapSeedWithPassphrase(params: {
  seed: Uint8Array
  passphrase: string
  iterations?: number
}): Promise<PqEncryptedSeedVault> {
  const subtle = assertWebCrypto()
  if (params.passphrase.length < 8) {
    throw new Error('Passphrase must be at least 8 characters to protect your post-quantum seed')
  }
  const iterations = params.iterations ?? DEFAULT_PBKDF2_ITERATIONS
  const salt = randomBytes(32)
  const iv = randomBytes(12)
  const aesKey = await deriveAesKeyFromPassphrase(params.passphrase, salt, iterations)
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, toArrayBufferView(params.seed))
  return {
    version: 1,
    kdf: 'pbkdf2-sha384',
    cipher: 'aes-256-gcm',
    salt: bytesToBase64Url(salt),
    iv: bytesToBase64Url(iv),
    ciphertext: bytesToBase64Url(new Uint8Array(ct)),
    iterations,
  }
}

/** Unwraps a 32-byte ML-DSA seed from a PRF-wrapped vault. Caller MUST zeroize the returned buffer after signing! */
export async function unwrapSeedWithPrf(vault: PqEncryptedSeedVault, prfOutput: Uint8Array): Promise<Uint8Array> {
  const subtle = assertWebCrypto()
  const salt = base64UrlToBytes(vault.salt)
  const iv = base64UrlToBytes(vault.iv)
  const ct = base64UrlToBytes(vault.ciphertext)
  const aesKey = await deriveAesKeyFromPrfOutput(prfOutput, salt)
  try {
    const plain = await subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBufferView(iv) },
      aesKey,
      toArrayBufferView(ct),
    )
    const seed = new Uint8Array(plain)
    if (seed.byteLength !== 32) {
      zeroizeBytes(seed)
      throw new Error('Decrypted seed has invalid length')
    }
    return seed
  } catch {
    throw new Error('Could not unwrap post-quantum seed with this passkey PRF output. Ensure you used the same passkey.')
  }
}

/** Unwraps a 32-byte ML-DSA seed from a passphrase-wrapped vault. Caller MUST zeroize the returned buffer after signing! */
export async function unwrapSeedWithPassphrase(vault: PqEncryptedSeedVault, passphrase: string): Promise<Uint8Array> {
  const subtle = assertWebCrypto()
  const salt = base64UrlToBytes(vault.salt)
  const iv = base64UrlToBytes(vault.iv)
  const ct = base64UrlToBytes(vault.ciphertext)
  const iterations = vault.iterations ?? DEFAULT_PBKDF2_ITERATIONS
  const aesKey = await deriveAesKeyFromPassphrase(passphrase, salt, iterations)
  try {
    const plain = await subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBufferView(iv) },
      aesKey,
      toArrayBufferView(ct),
    )
    const seed = new Uint8Array(plain)
    if (seed.byteLength !== 32) {
      zeroizeBytes(seed)
      throw new Error('Decrypted seed has invalid length')
    }
    return seed
  } catch {
    throw new Error('Incorrect post-quantum vault passphrase or corrupted vault.')
  }
}

/**
 * Checks whether a PRF vault's `wrappingCredentialId` is present in the server's `allowCredentials` list.
 * - `'unpinned'`: no `wrappingCredentialId` saved on the vault, or server sent an empty/absent `allowCredentials` list.
 * - `'present'`: the wrapping passkey is active and present in `allowCredentials` (and can be pinned).
 * - `'missing'`: `allowCredentials` is non-empty but does NOT include `wrappingCredentialId` (e.g. passkey was revoked).
 */
export function findWrappingCredentialInOptions(
  options: PublicKeyCredentialRequestOptionsJSON,
  wrappingCredentialId?: string,
): 'unpinned' | 'present' | 'missing' {
  if (!wrappingCredentialId || !options.allowCredentials?.length) return 'unpinned'
  return options.allowCredentials.some((c) => c.id === wrappingCredentialId) ? 'present' : 'missing'
}

/**
 * Attaches the WebAuthn PRF `eval.first` salt extension to a WebAuthn authentication request.
 *
 * When `wrappingCredentialId` is supplied and present in `options.allowCredentials`, narrows
 * `allowCredentials` to that single passkey so browsers/OS pickers with multiple passkeys always
 * evaluate PRF against the exact passkey that wrapped the post-quantum seed.
 *
 * `@simplewebauthn/browser` spreads `optionsJSON` directly into `navigator.credentials.get({ publicKey })` without
 * decoding `extensions.prf.eval.first`, while the WebAuthn WebIDL requires `BufferSource` (`ArrayBuffer` or
 * `ArrayBufferView`), not a base64url string.
 */
export function withPrfEvalExtension(
  options: PublicKeyCredentialRequestOptionsJSON,
  saltBase64Url: string,
  wrappingCredentialId?: string,
): PublicKeyCredentialRequestOptionsJSON {
  const existingExt = (options.extensions ?? {}) as Record<string, unknown>
  const first = toArrayBufferView(base64UrlToBytes(saltBase64Url))
  const pinnedAllowCredentials =
    wrappingCredentialId && options.allowCredentials?.length
      ? options.allowCredentials.filter((c) => c.id === wrappingCredentialId)
      : null
  return {
    ...options,
    ...(pinnedAllowCredentials && pinnedAllowCredentials.length > 0
      ? { allowCredentials: pinnedAllowCredentials }
      : {}),
    extensions: {
      ...existingExt,
      prf: {
        eval: {
          first,
        },
      },
    } as unknown as PublicKeyCredentialRequestOptionsJSON['extensions'],
  }
}

/**
 * Attaches `extensions.prf = {}` to WebAuthn passkey registration options so authenticators that require
 * `hmac-secret` at credential creation time (such as hardware security keys) enable PRF.
 */
export function withPrfRegistrationExtension(
  options: PublicKeyCredentialCreationOptionsJSON,
): PublicKeyCredentialCreationOptionsJSON {
  const existingExt = (options.extensions ?? {}) as Record<string, unknown>
  return {
    ...options,
    extensions: {
      ...existingExt,
      prf: {},
    } as unknown as PublicKeyCredentialCreationOptionsJSON['extensions'],
  }
}

/** Removes raw PRF results from `clientExtensionResults` before sending an assertion to the server. */
export function stripPrfFromAssertion(assertion: AuthenticationResponseJSON): AuthenticationResponseJSON {
  const ext = assertion.clientExtensionResults as Record<string, unknown> | undefined
  if (!ext || !('prf' in ext)) return assertion
  const { prf: _prf, ...rest } = ext
  return {
    ...assertion,
    clientExtensionResults: rest as AuthenticationResponseJSON['clientExtensionResults'],
  }
}

/** Extracts the 32-byte PRF output from a `@simplewebauthn/browser` authentication response if the authenticator supported PRF. */
export function extractPrfOutputFromAssertion(assertion: AuthenticationResponseJSON): Uint8Array | null {
  const ext = assertion.clientExtensionResults as unknown as {
    prf?: { enabled?: boolean; results?: { first?: unknown } }
  }
  const first = ext?.prf?.results?.first
  if (!first) return null
  if (typeof first === 'string' && first.length > 0) {
    try {
      return base64UrlToBytes(first)
    } catch {
      return null
    }
  }
  if (first instanceof Uint8Array) return new Uint8Array(first)
  if (first instanceof ArrayBuffer) return new Uint8Array(first)
  if (ArrayBuffer.isView(first)) return new Uint8Array(first.buffer, first.byteOffset, first.byteLength)
  return null
}

/** Stores an encrypted PQ seed vault locally in this browser (used when user opts out of server-side encrypted sync). */
export function saveLocalPqVault(keyFingerprint: string, vault: PqEncryptedSeedVault): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(`${LOCAL_VAULT_STORAGE_PREFIX}${keyFingerprint.toLowerCase()}`, JSON.stringify(vault))
}

export function loadLocalPqVault(keyFingerprint: string): PqEncryptedSeedVault | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(`${LOCAL_VAULT_STORAGE_PREFIX}${keyFingerprint.toLowerCase()}`)
    if (!raw) return null
    return JSON.parse(raw) as PqEncryptedSeedVault
  } catch {
    return null
  }
}

/** Builds the FIPS 204 ML-DSA Proof-of-Possession signature required by `/credentials/pq/verify`. */
export function signPqEnrollmentProofOfPossession(params: {
  algorithm: AllowedPqAlgorithm
  secretKey: Uint8Array
  identityUrn: string
  genesisFingerprint: string
  challenge: string
  keyFingerprint: string
}): string {
  const signingBytes = utf8Encode(
    canonicalJson({
      domain: PROOF_V2_PQ_ENROLL_DOMAIN,
      action: 'enroll_pq_credential',
      identityUrn: params.identityUrn,
      genesisFingerprint: params.genesisFingerprint,
      challenge: params.challenge,
      algorithm: params.algorithm,
      keyFingerprint: params.keyFingerprint,
    }),
  )
  const sig = signPqBytes(params.algorithm, signingBytes, params.secretKey, PROOF_V2_PQ_ENROLL_DOMAIN)
  return bytesToBase64Url(sig)
}

/**
 * Generates a fresh 32-byte random salt (base64url) for WebAuthn PRF evaluation.
 */
export function generatePrfSalt(): { saltBytes: Uint8Array<ArrayBuffer>; saltBase64Url: string } {
  const saltBytes = randomBytes(32)
  return { saltBytes, saltBase64Url: bytesToBase64Url(saltBytes) }
}

/**
 * Runs a callback with a deterministically derived ML-DSA keypair from a 32-byte seed,
 * guaranteeing that both `seed` and `secretKey` are overwritten with zeros before returning.
 */
export async function withEphemeralPqKeyPair<T>(
  algorithm: AllowedPqAlgorithm,
  seed: Uint8Array,
  fn: (kp: Awaited<ReturnType<typeof generatePqKeyPair>>) => Promise<T> | T,
): Promise<T> {
  const kp = await generatePqKeyPair(algorithm, seed)
  try {
    return await fn(kp)
  } finally {
    zeroizeBytes(seed)
    zeroizeBytes(kp.seed)
    zeroizeBytes(kp.secretKey)
  }
}
