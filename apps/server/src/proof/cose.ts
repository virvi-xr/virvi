import { cose, decodeCredentialPublicKey, isoBase64URL } from '@simplewebauthn/server/helpers'

/**
 * Explicit COSE algorithm allowlist, COSE → RFC 7517 JWK conversion, and honest
 * authenticator property classification for Virvi Proof (LIV-268).
 */

export const ALLOWED_COSE_ALGS = [-7, -35, -8, -257] as const

const COSE_ALG_NAMES: Record<number, string> = {
  [-7]: 'ES256',
  [-35]: 'ES384',
  [-8]: 'EdDSA',
  [-257]: 'RS256',
}

const EC_CURVE_NAMES: Record<number, string> = {
  1: 'P-256',
  2: 'P-384',
  3: 'P-521',
}

const OKP_CURVE_NAMES: Record<number, string> = {
  6: 'Ed25519',
  7: 'Ed448',
}

export interface ParsedCosePublicKey {
  algorithm: string
  coseAlgId: number
  jwk: Record<string, unknown>
}

export function parseCosePublicKey(publicKeyBytes: Uint8Array): ParsedCosePublicKey {
  const bytes = new Uint8Array(publicKeyBytes)
  const decoded = decodeCredentialPublicKey(bytes)
  const alg = decoded.get(cose.COSEKEYS.alg)
  if (typeof alg !== 'number' || !(alg in COSE_ALG_NAMES)) {
    throw new Error(`Unsupported or disallowed WebAuthn COSE algorithm: ${String(alg)}`)
  }
  const algorithm = COSE_ALG_NAMES[alg]

  if (cose.isCOSEPublicKeyEC2(decoded)) {
    if (alg !== -7 && alg !== -35) {
      throw new Error(`COSE algorithm ${algorithm} does not match EC2 key type`)
    }
    const crvNum = decoded.get(cose.COSEKEYS.crv)
    const crv = typeof crvNum === 'number' ? EC_CURVE_NAMES[crvNum] : undefined
    const expectedCrv = alg === -7 ? 'P-256' : 'P-384'
    const x = decoded.get(cose.COSEKEYS.x)
    const y = decoded.get(cose.COSEKEYS.y)
    if (!crv || crv !== expectedCrv || !x || !y) throw new Error('Malformed EC2 COSE public key')
    return {
      algorithm,
      coseAlgId: alg,
      jwk: {
        kty: 'EC',
        crv,
        x: isoBase64URL.fromBuffer(x),
        y: isoBase64URL.fromBuffer(y),
        alg: algorithm,
        use: 'sig',
      },
    }
  }

  if (cose.isCOSEPublicKeyOKP(decoded)) {
    if (alg !== -8) {
      throw new Error(`COSE algorithm ${algorithm} does not match OKP key type`)
    }
    const crvNum = decoded.get(cose.COSEKEYS.crv)
    const crv = typeof crvNum === 'number' ? OKP_CURVE_NAMES[crvNum] : undefined
    const x = decoded.get(cose.COSEKEYS.x)
    if (!crv || !x) throw new Error('Malformed OKP COSE public key')
    return {
      algorithm,
      coseAlgId: alg,
      jwk: {
        kty: 'OKP',
        crv,
        x: isoBase64URL.fromBuffer(x),
        alg: algorithm,
        use: 'sig',
      },
    }
  }

  if (cose.isCOSEPublicKeyRSA(decoded)) {
    if (alg !== -257) {
      throw new Error(`COSE algorithm ${algorithm} does not match RSA key type`)
    }
    const n = decoded.get(cose.COSEKEYS.n)
    const e = decoded.get(cose.COSEKEYS.e)
    if (!n || !e) throw new Error('Malformed RSA COSE public key')
    return {
      algorithm,
      coseAlgId: alg,
      jwk: {
        kty: 'RSA',
        n: isoBase64URL.fromBuffer(n),
        e: isoBase64URL.fromBuffer(e),
        alg: algorithm,
        use: 'sig',
      },
    }
  }

  throw new Error('Unsupported WebAuthn COSE key type')
}

export type CredentialStorageClass = 'device_bound' | 'synced' | 'unknown'
export type CredentialAttestationType = 'none' | 'self' | 'basic' | 'attca' | 'hardware_verified' | 'unknown'

/**
 * Classifies credential portability strictly from WebAuthn authenticator flags (BE / BS).
 * Never claims a credential is device-bound if it is backup-eligible (`BE === true`),
 * because backup-eligible passkeys can sync across devices and are not single-device factors.
 */
export function classifyStorageClass(params: {
  credentialDeviceType: 'singleDevice' | 'multiDevice'
  credentialBackedUp: boolean
}): {
  backupEligible: boolean
  backupState: boolean
  storageClass: CredentialStorageClass
} {
  const backupEligible = params.credentialDeviceType === 'multiDevice'
  const backupState = Boolean(params.credentialBackedUp)
  if (backupEligible || backupState) {
    return { backupEligible, backupState, storageClass: 'synced' }
  }
  return { backupEligible: false, backupState: false, storageClass: 'device_bound' }
}

/**
 * Maps WebAuthn attestation format without overclaiming hardware verification.
 * We only mark `hardware_verified` when an authenticator chain is independently validated
 * against FIDO MDS roots (not yet enabled in PR-1).
 */
export function classifyAttestationType(fmt: string | undefined): CredentialAttestationType {
  switch (fmt) {
    case 'none':
      return 'none'
    case 'packed':
    case 'fido-u2f':
    case 'apple':
    case 'tpm':
    case 'android-key':
    case 'android-safetynet':
      return 'basic'
    default:
      return 'unknown'
  }
}

/**
 * Validates WebAuthn signature counters without breaking synced passkeys.
 * Synced passkeys legitimately emit `counter === 0`; device-bound keys with active
 * monotonic counters (> 0) must strictly advance.
 */
export function validateSignCount(params: {
  storageClass: CredentialStorageClass
  previousCount: number
  newCount: number
}): { ok: true; nextCount: number } | { ok: false; error: string } {
  if (params.storageClass === 'synced') {
    return { ok: true, nextCount: Math.max(params.previousCount, params.newCount) }
  }
  if (params.previousCount > 0 && params.newCount <= params.previousCount) {
    return { ok: false, error: 'Authenticator signature counter did not advance (possible cloned credential)' }
  }
  return { ok: true, nextCount: Math.max(params.previousCount, params.newCount) }
}
