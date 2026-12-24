import { ed25519 } from '@noble/curves/ed25519'
import { hkdf } from '@noble/hashes/hkdf'
import { sha384 } from '@noble/hashes/sha512'
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from '@scure/bip39'
import { wordlist as englishWordlist } from '@scure/bip39/wordlists/english'
import QRCode from 'qrcode'
import {
  bytesToBase64Url,
  canonicalJson,
  generatePqKeyPair,
  sha384Hex,
  signPqBytes,
  utf8Encode,
  zeroizeBytes,
} from '@virvixr/proof-verify'
import { PROOF_V2_RECOVERY_DOMAIN } from './proof-pq'

export const RECOVERY_PHRASE_KDF_SALT = 'virvi-proof-recovery-v3'
export const RECOVERY_PQ_DOMAIN = PROOF_V2_RECOVERY_DOMAIN

export interface DerivedHybridRecoveryMaterial {
  algorithm: 'Ed25519'
  publicKeyJwk: { kty: 'OKP'; crv: 'Ed25519'; x: string }
  pqAlgorithm: 'ML-DSA-87'
  pqPublicKey: string
  /** Exact server-matching 96-hex-char SHA-384 fingerprint. */
  keyFingerprint: string
}

export interface PaperRecoveryQrPayload {
  v: 3
  h: string
  m?: string
  e: string
}

/** Normalizes user-entered mnemonic words (lowercase, collapsed single spaces). */
export function normalizeRecoveryMnemonic(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
}

/** Generates a fresh 256-bit (24-word) BIP-39 English recovery phrase strictly in-browser. */
export function generateRecoveryMnemonic(): string {
  const entropy = new Uint8Array(32)
  globalThis.crypto.getRandomValues(entropy)
  try {
    return entropyToMnemonic(entropy, englishWordlist)
  } finally {
    zeroizeBytes(entropy)
  }
}

export function isValidRecoveryMnemonic(raw: string): boolean {
  const norm = normalizeRecoveryMnemonic(raw)
  const words = norm.split(' ').filter(Boolean)
  if (words.length !== 24) return false
  return validateMnemonic(norm, englishWordlist)
}

/**
 * Deterministically derives BOTH the Ed25519 and FIPS 204 ML-DSA-87 public keys and
 * canonical SHA-384 fingerprint from a 24-word BIP-39 mnemonic. Zeroizes all secret bytes before returning.
 */
export async function derivePublicRecoveryFromMnemonic(
  rawMnemonic: string,
): Promise<DerivedHybridRecoveryMaterial> {
  const norm = normalizeRecoveryMnemonic(rawMnemonic)
  if (!isValidRecoveryMnemonic(norm)) {
    throw new Error('Recovery phrase must be a valid 24-word BIP-39 phrase.')
  }
  const entropy = mnemonicToEntropy(norm, englishWordlist)
  const salt = utf8Encode(RECOVERY_PHRASE_KDF_SALT)
  const edSeed = hkdf(sha384, entropy, salt, utf8Encode('ed25519'), 32)
  const pqSeed = hkdf(sha384, entropy, salt, utf8Encode('ml-dsa-87'), 32)

  let pqSecretKey: Uint8Array | null = null
  let pqKpSeed: Uint8Array | null = null
  try {
    const edPub = ed25519.getPublicKey(edSeed)
    const publicKeyJwk = { kty: 'OKP' as const, crv: 'Ed25519' as const, x: bytesToBase64Url(edPub) }
    const pqKp = await generatePqKeyPair('ML-DSA-87', pqSeed)
    pqSecretKey = pqKp.secretKey
    pqKpSeed = pqKp.seed
    const pqPublicKey = pqKp.publicKeyRaw
    const keyFingerprint = await sha384Hex(
      canonicalJson({
        algorithm: 'Ed25519',
        publicKeyJwk,
        pqAlgorithm: 'ML-DSA-87',
        pqPublicKey,
      }),
    )
    return {
      algorithm: 'Ed25519',
      publicKeyJwk,
      pqAlgorithm: 'ML-DSA-87',
      pqPublicKey,
      keyFingerprint,
    }
  } finally {
    zeroizeBytes(entropy)
    zeroizeBytes(edSeed)
    zeroizeBytes(pqSeed)
    if (pqSecretKey) zeroizeBytes(pqSecretKey)
    if (pqKpSeed) zeroizeBytes(pqKpSeed)
  }
}

/**
 * Deterministically derives the Ed25519 + ML-DSA-87 secret keys from the 24-word phrase,
 * signs the RFC 8785 canonical recovery envelope with BOTH algorithms, and immediately zeroizes
 * all secret material in a finally block.
 */
export async function signRecoveryEnvelopeWithMnemonic(
  rawMnemonic: string,
  envelope: Record<string, unknown>,
): Promise<{
  signature: string
  pqSignature: string
  material: DerivedHybridRecoveryMaterial
}> {
  const norm = normalizeRecoveryMnemonic(rawMnemonic)
  if (!isValidRecoveryMnemonic(norm)) {
    throw new Error('Recovery phrase must be a valid 24-word BIP-39 phrase.')
  }
  const entropy = mnemonicToEntropy(norm, englishWordlist)
  const salt = utf8Encode(RECOVERY_PHRASE_KDF_SALT)
  const edSeed = hkdf(sha384, entropy, salt, utf8Encode('ed25519'), 32)
  const pqSeed = hkdf(sha384, entropy, salt, utf8Encode('ml-dsa-87'), 32)

  let pqSecretKey: Uint8Array | null = null
  let pqKpSeed: Uint8Array | null = null
  try {
    const edPub = ed25519.getPublicKey(edSeed)
    const publicKeyJwk = { kty: 'OKP' as const, crv: 'Ed25519' as const, x: bytesToBase64Url(edPub) }
    const pqKp = await generatePqKeyPair('ML-DSA-87', pqSeed)
    pqSecretKey = pqKp.secretKey
    pqKpSeed = pqKp.seed
    const pqPublicKey = pqKp.publicKeyRaw
    const keyFingerprint = await sha384Hex(
      canonicalJson({
        algorithm: 'Ed25519',
        publicKeyJwk,
        pqAlgorithm: 'ML-DSA-87',
        pqPublicKey,
      }),
    )

    const bytes = utf8Encode(canonicalJson(envelope))
    const edSig = ed25519.sign(bytes, edSeed)
    const pqSig = signPqBytes('ML-DSA-87', bytes, pqKp.secretKey, RECOVERY_PQ_DOMAIN)

    return {
      signature: bytesToBase64Url(edSig),
      pqSignature: bytesToBase64Url(pqSig),
      material: {
        algorithm: 'Ed25519',
        publicKeyJwk,
        pqAlgorithm: 'ML-DSA-87',
        pqPublicKey,
        keyFingerprint,
      },
    }
  } finally {
    zeroizeBytes(entropy)
    zeroizeBytes(edSeed)
    zeroizeBytes(pqSeed)
    if (pqSecretKey) zeroizeBytes(pqSecretKey)
    if (pqKpSeed) zeroizeBytes(pqKpSeed)
  }
}

/** Encodes a compact JSON string for the optional opt-in QR on the printable paper recovery card. */
export function buildPaperRecoveryQrString(params: {
  handle: string
  recoveryMethodId?: string
  mnemonic: string
}): string {
  const norm = normalizeRecoveryMnemonic(params.mnemonic)
  const entropy = mnemonicToEntropy(norm, englishWordlist)
  try {
    const payload: PaperRecoveryQrPayload = {
      v: 3,
      h: params.handle,
      ...(params.recoveryMethodId ? { m: params.recoveryMethodId } : {}),
      e: bytesToBase64Url(entropy),
    }
    return JSON.stringify(payload)
  } finally {
    zeroizeBytes(entropy)
  }
}

/** Generates an inline SVG QR code string for the printable paper recovery sheet. */
export async function renderPaperRecoveryQrSvg(qrText: string): Promise<string> {
  return QRCode.toString(qrText, {
    type: 'svg',
    margin: 2,
    width: 180,
    errorCorrectionLevel: 'M',
  })
}

/** Picks 2 distinct 1-based word indices (1..24) for the confirmation quiz before saving. */
export function pickVerificationWordIndices(): [number, number] {
  const buf = new Uint8Array(2)
  globalThis.crypto.getRandomValues(buf)
  const first = (buf[0] % 24) + 1
  let second = (buf[1] % 23) + 1
  if (second >= first) second += 1
  return first < second ? [first, second] : [second, first]
}
