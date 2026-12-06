import { createPublicKey, verify as cryptoVerify } from 'node:crypto'
import { zipSync, strToU8 } from 'fflate'
import { PQ_ALGORITHM_LENGTHS, base64UrlToBytes, isAllowedPqAlgorithm, type AllowedPqAlgorithm } from '@virvixr/proof-verify'
import { canonicalJson, sha384Hex } from './canonical.js'
import { notify } from '../notifications/notifications.js'
import { sendEmail } from '../services/email.js'

export type RecoveryKeyAlgorithm = 'Ed25519' | 'ES384' | 'ES256'

export const ALLOWED_RECOVERY_ALGORITHMS = new Set<RecoveryKeyAlgorithm>(['Ed25519', 'ES384', 'ES256'])
export const ALLOWED_PQ_ALGORITHMS = new Set<AllowedPqAlgorithm>(['ML-DSA-87', 'ML-DSA-65'])

export const MIN_RECOVERY_HOLD_HOURS = 24
export const DEFAULT_RECOVERY_HOLD_HOURS = 48
export const MAX_RECOVERY_HOLD_HOURS = 168

const ZERO_AAGUID = '00000000-0000-0000-0000-000000000000'

export interface FactorCredentialInput {
  id: string
  label: string
  kind?: string
  status: 'active' | 'revoked'
  storageClass: 'device_bound' | 'synced' | 'unknown'
  aaguid: string
  backupEligible: boolean
}

export interface FactorRecoveryInput {
  id: string
  label: string
  status: 'active' | 'revoked'
  algorithm: string
  keyFingerprint: string
}

export interface IndependentFactorBucket {
  bucketId: string
  kind: 'device_bound_key' | 'synced_ecosystem' | 'offline_recovery_kit'
  label: string
  credentialIds: string[]
  warning: string | null
}

export interface FactorIndependenceSummary {
  independentFactorCount: number
  activeCredentialCount: number
  activePqCredentialCount: number
  activeRecoveryMethodCount: number
  deviceBoundCredentialCount: number
  syncedCredentialCount: number
  hasDeviceBoundKey: boolean
  hasPostQuantumKey: boolean
  hasOfflineRecoveryKit: boolean
  canEnableMultiFactor: boolean
  collapsedSyncedWarning: string | null
  bootstrapRecommendation: string | null
  buckets: IndependentFactorBucket[]
}

/**
 * Computes the strict independence bucket for a WebAuthn signing credential.
 *
 * Security rule (Virvi Proof §2 & §14):
 * - A device-bound credential (`storageClass === 'device_bound'` and `!backupEligible`)
 *   is bound to a single physical authenticator → its own independent factor.
 * - Synced passkeys sharing the same provider AAGUID (or unknown/zero AAGUID) are
 *   backed by the same cloud sync vault (e.g., iCloud Keychain or Google Password Manager).
 *   Two devices using the same synced vault MUST collapse into ONE bucket and NEVER count
 *   as two independent security factors.
 */
export function credentialIndependenceBucket(cred: Pick<FactorCredentialInput, 'id' | 'storageClass' | 'aaguid' | 'backupEligible'>): string {
  if (cred.storageClass === 'device_bound' && !cred.backupEligible) {
    return `device:${cred.id}`
  }
  const normalizedAaguid = (cred.aaguid || ZERO_AAGUID).trim().toLowerCase()
  if (normalizedAaguid && normalizedAaguid !== ZERO_AAGUID) {
    return `synced_aaguid:${normalizedAaguid}`
  }
  return 'synced_unknown_provider'
}

export function areCredentialsIndependent(
  a: Pick<FactorCredentialInput, 'id' | 'storageClass' | 'aaguid' | 'backupEligible'>,
  b: Pick<FactorCredentialInput, 'id' | 'storageClass' | 'aaguid' | 'backupEligible'>,
): boolean {
  if (a.id === b.id) return false
  return credentialIndependenceBucket(a) !== credentialIndependenceBucket(b)
}

export function analyzeIndependentFactors(
  credentials: FactorCredentialInput[],
  recoveryMethods: FactorRecoveryInput[],
): FactorIndependenceSummary {
  // Only WebAuthn hardware/passkey credentials count toward independent WebAuthn step-up factor buckets.
  // PQ companion keys (kind === 'pq_mldsa') provide post-quantum cryptographic strength rather than a second
  // independent WebAuthn authentication factor.
  const activeCreds = credentials.filter((c) => c.status === 'active' && (!c.kind || c.kind === 'webauthn'))
  const activePqCreds = credentials.filter((c) => c.status === 'active' && c.kind === 'pq_mldsa')
  const activeRecovery = recoveryMethods.filter((r) => r.status === 'active')

  const bucketMap = new Map<string, IndependentFactorBucket>()

  for (const cred of activeCreds) {
    const bucketId = credentialIndependenceBucket(cred)
    const isDeviceBound = cred.storageClass === 'device_bound' && !cred.backupEligible
    const existing = bucketMap.get(bucketId)
    if (existing) {
      existing.credentialIds.push(cred.id)
      existing.warning =
        'Multiple synced passkeys from the same provider/AAGUID share one cloud vault and count as 1 factor, not independent factors.'
    } else {
      bucketMap.set(bucketId, {
        bucketId,
        kind: isDeviceBound ? 'device_bound_key' : 'synced_ecosystem',
        label: isDeviceBound
          ? `Device-bound key (${cred.label})`
          : bucketId === 'synced_unknown_provider'
            ? `Synced/unattested passkey group (${cred.label})`
            : `Synced passkey ecosystem (${cred.aaguid.slice(0, 8)}…)`,
        credentialIds: [cred.id],
        warning: null,
      })
    }
  }

  for (const kit of activeRecovery) {
    const bucketId = `offline_root:${kit.id}`
    bucketMap.set(bucketId, {
      bucketId,
      kind: 'offline_recovery_kit',
      label: `Offline Recovery Kit (${kit.label} · ${kit.algorithm})`,
      credentialIds: [kit.id],
      warning: null,
    })
  }

  const buckets = Array.from(bucketMap.values())
  const deviceBoundCount = activeCreds.filter((c) => c.storageClass === 'device_bound' && !c.backupEligible).length
  const syncedCount = activeCreds.length - deviceBoundCount
  const collapsedBucket = buckets.find((b) => b.kind === 'synced_ecosystem' && b.credentialIds.length > 1)

  const independentFactorCount = buckets.length
  const hasOfflineRecoveryKit = activeRecovery.length > 0
  const hasDeviceBoundKey = deviceBoundCount > 0

  let bootstrapRecommendation: string | null = null
  if (activeCreds.length === 1 && !hasOfflineRecoveryKit) {
    bootstrapRecommendation =
      'You currently have 1 signing credential and no Offline Recovery Kit. Enroll a second independent device/security key or generate an Offline Recovery Kit so losing this authenticator does not permanently end identity continuity.'
  } else if (!hasOfflineRecoveryKit) {
    bootstrapRecommendation =
      'Generate a domain-independent Offline Recovery Kit stored safely offline to protect continuity even if you lose all WebAuthn authenticators or migrate off virvi.io.'
  } else if (independentFactorCount < 2) {
    bootstrapRecommendation =
      'Add a device-bound security key or passkey from a different sync ecosystem to reach 2 independent signing factors.'
  }

  // Note: Multi-factor approval for policy changes requires >=2 independent ACTIVE WebAuthn signing buckets
  // so the user can actually perform two distinct WebAuthn step-up ceremonies without locking themselves out!
  const independentSigningBuckets = buckets.filter((b) => b.kind !== 'offline_recovery_kit').length

  return {
    independentFactorCount,
    activeCredentialCount: activeCreds.length,
    activePqCredentialCount: activePqCreds.length,
    activeRecoveryMethodCount: activeRecovery.length,
    deviceBoundCredentialCount: deviceBoundCount,
    syncedCredentialCount: syncedCount,
    hasDeviceBoundKey,
    hasPostQuantumKey: activePqCreds.length > 0,
    hasOfflineRecoveryKit,
    canEnableMultiFactor: independentSigningBuckets >= 2,
    collapsedSyncedWarning: collapsedBucket
      ? `${collapsedBucket.credentialIds.length} synced passkeys share the same provider/AAGUID and count as only 1 independent factor.`
      : null,
    bootstrapRecommendation,
    buckets,
  }
}

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/
const FORBIDDEN_PRIVATE_JWK_KEYS = new Set(['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'])
const MAX_JWK_COORD_B64_CHARS = 128
const MAX_PQ_PUBLIC_KEY_B64_CHARS = 4096

function decodeJwkCoord(value: unknown, expectedBytes: number, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_JWK_COORD_B64_CHARS || !BASE64URL_RE.test(value)) {
    throw new Error(`${label} must be valid base64url`)
  }
  let bytes: Uint8Array
  try {
    bytes = base64UrlToBytes(value)
  } catch {
    throw new Error(`${label} must be valid base64url`)
  }
  if (bytes.byteLength !== expectedBytes) {
    throw new Error(`${label} must be exactly ${expectedBytes} bytes`)
  }
  return value
}

/**
 * Validates that a user-supplied public key JWK is strictly PUBLIC (never contains private key parameter `d`),
 * matches the declared algorithm allowlist, and can be parsed by Node's `createPublicKey`.
 */
export function validateRecoveryPublicKeyJwk(params: {
  algorithm: unknown
  publicKeyJwk: unknown
  pqAlgorithm?: unknown
  pqPublicKey?: unknown
}): {
  algorithm: RecoveryKeyAlgorithm
  publicKeyJwk: Record<string, unknown>
  pqAlgorithm: string | null
  pqPublicKey: string | null
  keyFingerprint: string
} {
  if (typeof params.algorithm !== 'string' || !ALLOWED_RECOVERY_ALGORITHMS.has(params.algorithm as RecoveryKeyAlgorithm)) {
    throw new Error('Recovery key algorithm must be one of: Ed25519, ES384, ES256')
  }
  const algorithm = params.algorithm as RecoveryKeyAlgorithm

  if (!params.publicKeyJwk || typeof params.publicKeyJwk !== 'object' || Array.isArray(params.publicKeyJwk)) {
    throw new Error('publicKeyJwk must be a valid JWK object')
  }
  const raw = params.publicKeyJwk as Record<string, unknown>

  // Security critical: reject private key material if a buggy client accidentally sends `d`!
  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_PRIVATE_JWK_KEYS.has(key.toLowerCase())) {
      throw new Error('Private key material must NEVER be sent to Virvi; submit only the public JWK')
    }
  }

  let sanitizedJwk: Record<string, unknown>
  if (algorithm === 'Ed25519') {
    if (raw.kty !== 'OKP' || raw.crv !== 'Ed25519') {
      throw new Error('Ed25519 publicKeyJwk requires kty="OKP", crv="Ed25519", and base64url x')
    }
    const x = decodeJwkCoord(raw.x, 32, 'Ed25519 publicKeyJwk.x')
    sanitizedJwk = { kty: 'OKP', crv: 'Ed25519', x }
  } else {
    const expectedCrv = algorithm === 'ES384' ? 'P-384' : 'P-256'
    const coordBytes = algorithm === 'ES384' ? 48 : 32
    if (raw.kty !== 'EC' || raw.crv !== expectedCrv) {
      throw new Error(`${algorithm} publicKeyJwk requires kty="EC", crv="${expectedCrv}", and base64url x/y`)
    }
    const x = decodeJwkCoord(raw.x, coordBytes, `${algorithm} publicKeyJwk.x`)
    const y = decodeJwkCoord(raw.y, coordBytes, `${algorithm} publicKeyJwk.y`)
    sanitizedJwk = { kty: 'EC', crv: expectedCrv, x, y }
  }

  // Verify Node crypto actually parses this exact public JWK without error
  try {
    createPublicKey({ key: sanitizedJwk as any, format: 'jwk' })
  } catch {
    throw new Error('publicKeyJwk could not be parsed as a valid cryptographic public key')
  }

  let pqAlgorithm: AllowedPqAlgorithm | null = null
  let pqPublicKey: string | null = null
  const hasPqAlg = params.pqAlgorithm !== undefined && params.pqAlgorithm !== null && params.pqAlgorithm !== ''
  const hasPqKey = params.pqPublicKey !== undefined && params.pqPublicKey !== null && params.pqPublicKey !== ''
  if (!hasPqAlg && hasPqKey) {
    throw new Error('pqAlgorithm is required when pqPublicKey is provided')
  }
  if (hasPqAlg) {
    if (!isAllowedPqAlgorithm(params.pqAlgorithm)) {
      throw new Error('pqAlgorithm must be ML-DSA-87 or ML-DSA-65 when provided')
    }
    if (typeof params.pqPublicKey !== 'string' || !params.pqPublicKey.trim() || params.pqPublicKey.length > MAX_PQ_PUBLIC_KEY_B64_CHARS) {
      throw new Error('pqPublicKey must be valid base64url FIPS 204 key material when pqAlgorithm is set')
    }
    const trimmedPq = params.pqPublicKey.trim()
    let pqBytes: Uint8Array
    try {
      pqBytes = base64UrlToBytes(trimmedPq)
    } catch {
      throw new Error('pqPublicKey must be valid base64url key material when pqAlgorithm is set')
    }
    const expectedPqLen = PQ_ALGORITHM_LENGTHS[params.pqAlgorithm].publicKey
    if (pqBytes.byteLength !== expectedPqLen) {
      throw new Error(`${params.pqAlgorithm} pqPublicKey must be exactly ${expectedPqLen} bytes (got ${pqBytes.byteLength})`)
    }
    pqAlgorithm = params.pqAlgorithm
    pqPublicKey = trimmedPq
  }

  const keyFingerprint = sha384Hex(
    canonicalJson({
      algorithm,
      publicKeyJwk: sanitizedJwk,
      ...(pqAlgorithm ? { pqAlgorithm, pqPublicKey } : {}),
    }),
  )

  return { algorithm, publicKeyJwk: sanitizedJwk, pqAlgorithm, pqPublicKey, keyFingerprint }
}

export interface RecoverySigningEnvelope {
  domain: 'virvi-proof:recovery:v1'
  action: 'register_recovery_kit' | 'initiate_recovery' | 'complete_recovery'
  identityUrn: string
  genesisFingerprint: string
  challenge: string
  recoveryMethodId?: string
  recoveryRequestId?: string
  reason?: string
}

export function buildRecoverySigningBytes(envelope: RecoverySigningEnvelope): Buffer {
  return Buffer.from(canonicalJson(envelope), 'utf8')
}

/**
 * Verifies a signature produced by a domain-independent Offline Recovery Root Key
 * (`Ed25519`, `ES384`, or `ES256`) over the canonical RFC 8785 recovery envelope.
 *
 * Accepts either IEEE P1363 raw `r||s` (Web Crypto `crypto.subtle.sign` default) or DER for ECDSA.
 */
export function verifyRecoveryKeySignature(params: {
  algorithm: RecoveryKeyAlgorithm
  publicKeyJwk: Record<string, unknown>
  envelope: RecoverySigningEnvelope
  signatureBase64Url: string
}): boolean {
  if (
    typeof params.signatureBase64Url !== 'string' ||
    params.signatureBase64Url.length < 32 ||
    params.signatureBase64Url.length > 2048 ||
    !BASE64URL_RE.test(params.signatureBase64Url)
  ) {
    return false
  }
  const jwk = params.publicKeyJwk
  if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk)) return false
  if (params.algorithm === 'Ed25519') {
    if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519') return false
  } else {
    const expectedCrv = params.algorithm === 'ES384' ? 'P-384' : 'P-256'
    if (jwk.kty !== 'EC' || jwk.crv !== expectedCrv) return false
  }
  let sigBytes: Buffer
  try {
    sigBytes = Buffer.from(base64UrlToBytes(params.signatureBase64Url))
  } catch {
    return false
  }
  if (sigBytes.length < 32) return false

  let keyObj: ReturnType<typeof createPublicKey>
  try {
    keyObj = createPublicKey({ key: jwk as any, format: 'jwk' })
  } catch {
    return false
  }

  const data = buildRecoverySigningBytes(params.envelope)

  try {
    if (params.algorithm === 'Ed25519') {
      if (sigBytes.length !== 64) return false
      return cryptoVerify(null, data, keyObj, sigBytes)
    }
    const hashAlg = params.algorithm === 'ES384' ? 'sha384' : 'sha256'
    const rawLen = params.algorithm === 'ES384' ? 96 : 64
    if (sigBytes.length === rawLen) {
      return cryptoVerify(hashAlg, data, { key: keyObj, dsaEncoding: 'ieee-p1363' }, sigBytes)
    }
    return cryptoVerify(hashAlg, data, { key: keyObj, dsaEncoding: 'der' }, sigBytes)
  } catch {
    return false
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Sends immediate security alerts via both Virvi's unmutable in-app notification channel
 * (`proof_security_alert`) and email (when SMTP and a user email exist).
 */
export async function dispatchProofSecurityAlert(params: {
  userId: string
  userEmail: string | null
  identityUrn: string
  handle: string
  event: 'recovery_initiated' | 'recovery_objected' | 'recovery_completed' | 'policy_updated' | 'recovery_method_added' | 'recovery_method_revoked'
  headline: string
  detail: string
  manageUrl: string
}): Promise<void> {
  try {
    await notify(params.userId, 'proof_security_alert', {
      identityUrn: params.identityUrn,
      handle: params.handle,
      event: params.event,
      headline: params.headline,
      detail: params.detail,
    })
  } catch {
    // Non-fatal: never block a security action if in-app notification bus is unavailable
  }

  if (params.userEmail) {
    try {
      const safeSubject = `[Virvi Proof Security Alert] ${params.headline} (@${params.handle})`.replace(/[\r\n\x00-\x1f\x7f]+/g, ' ').slice(0, 200)
      const safeManageUrl = /^https?:\/\/[^\s\x00-\x1f\x7f]+$/i.test(params.manageUrl)
        ? params.manageUrl
        : 'https://virvi.io/proof'
      await sendEmail(
        params.userEmail,
        safeSubject,
        `
          <h2>Virvi Proof Security Alert</h2>
          <p><strong>${escapeHtml(params.headline)}</strong></p>
          <p>Identity: <code>${escapeHtml(params.identityUrn)}</code> (@${escapeHtml(params.handle)})</p>
          <p>${escapeHtml(params.detail)}</p>
          <p>If you did NOT authorize this action, sign in immediately and freeze or revoke unauthorized activity using your existing passkey or hardware security key:</p>
          <p><a href="${escapeHtml(safeManageUrl)}" style="background:#dc2626;color:white;padding:10px 20px;border-radius:8px;text-decoration:none;display:inline-block">Open Virvi Proof Security Console</a></p>
          <p style="color:#666;font-size:12px">Virvi support cannot override cryptographic recovery holds or transfer identity control.</p>
        `,
      )
    } catch {
      // Non-fatal if SMTP is unconfigured or transiently unavailable
    }
  }
}

export interface IdentityExportBundleInput {
  exportedAt: string
  issuer: string
  profile: Record<string, unknown>
  manifest: Record<string, unknown>
  securityEvents: Array<Record<string, unknown>>
  bindings: Array<Record<string, unknown>>
  recoveryMethods: Array<Record<string, unknown>>
  recoveryRequests: Array<Record<string, unknown>>
  proofs: Array<{ proofId: string; mode: string; artifact: Record<string, unknown> }>
}

/**
 * Builds a deterministic, self-contained Virvi Proof portability & offboarding ZIP archive
 * verifiable 100% offline with `@virvixr/proof-verify` and zero Virvi API calls.
 */
export function buildIdentityExportZip(input: IdentityExportBundleInput): Buffer {
  const files: Record<string, Uint8Array> = {}
  const checksums: Record<string, string> = {}

  const addFile = (path: string, content: string) => {
    const bytes = strToU8(content)
    files[path] = bytes
    checksums[path] = sha384Hex(content)
  }

  const readme = [
    'Virvi Proof — Identity Portability & Offboarding Export Bundle',
    '==============================================================',
    '',
    `Exported At: ${input.exportedAt}`,
    `Issuer:      ${input.issuer}`,
    '',
    'Contents:',
    '  - manifest.json              Public Key Manifest v1 (SHA-384 hash-chained continuity log)',
    '  - profile.json               Identity profile, policy, factor independence summary & credentials',
    '  - security-events.json       Complete signed SHA-384 continuity event log + preserved assertions',
    '  - bindings.json              Complete external account & domain binding history (never deleted)',
    '  - recovery-methods.json      Registered domain-independent Offline Recovery Root Keys (PUBLIC keys only)',
    '  - recovery-requests.json     Historical & active time-delayed recovery requests',
    '  - proofs/*.virviproof.json   Retained signed Virvi Proof v1 JSON artifacts',
    '  - bundle-checksums.sha384.json  SHA-384 digests of every file in this archive',
    '',
    'Offline Verification (Zero Network Requests):',
    '  1. Install or run `@virvixr/proof-verify` (or open https://virvi.io/proof/verify/ in Offline Mode).',
    '  2. Pass `manifest.json` as the trusted manifest and any `proofs/*.virviproof.json` artifact.',
    '  3. Note: Private signing keys and Offline Recovery Kit private keys are NEVER stored by Virvi',
    '     and are intentionally absent from this export.',
    '',
  ].join('\n')

  addFile('README.txt', readme)
  addFile('manifest.json', JSON.stringify(input.manifest, null, 2) + '\n')
  addFile('profile.json', JSON.stringify(input.profile, null, 2) + '\n')
  addFile('security-events.json', JSON.stringify(input.securityEvents, null, 2) + '\n')
  addFile('bindings.json', JSON.stringify(input.bindings, null, 2) + '\n')
  addFile('recovery-methods.json', JSON.stringify(input.recoveryMethods, null, 2) + '\n')
  addFile('recovery-requests.json', JSON.stringify(input.recoveryRequests, null, 2) + '\n')

  const usedIds = new Set<string>()
  for (const p of input.proofs) {
    const baseId = p.proofId.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '') || 'proof'
    let safeId = baseId
    let suffix = 2
    while (usedIds.has(safeId)) {
      safeId = `${baseId}_${suffix++}`
    }
    usedIds.add(safeId)
    addFile(`proofs/${safeId}.virviproof.json`, JSON.stringify(p.artifact, null, 2) + '\n')
  }

  files['bundle-checksums.sha384.json'] = strToU8(
    JSON.stringify(
      {
        version: 1,
        hashAlgorithm: 'SHA-384',
        exportedAt: input.exportedAt,
        files: checksums,
      },
      null,
      2,
    ) + '\n',
  )

  return Buffer.from(zipSync(files, { level: 6 }))
}
