'use client'

import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser'
import { ed25519 } from '@noble/curves/ed25519'
import {
  bytesToBase64Url,
  canonicalJson,
  computeDelegateKeyFingerprint,
  generatePqKeyPair,
  sha384Hex,
  signAgentDelegationGrant,
  signGuardianRecoveryApproval,
  signGuardianRecoveryObjection,
  signGuardianSetCommitment,
  signPqBytes,
  signProofV2WithPq,
  utf8Encode,
  zeroizeBytes,
  type AgentDelegateAlgorithm,
  type AgentDelegationGrant,
  type AgentDelegationScope,
  type AllowedPqAlgorithm,
  type GuardianDesignation,
  type GuardianSetCommitment,
  type ProofSecurityLevel,
  type ProposedRecoveryCredential,
  type PublicKeyManifestV1,
  type VirviProofArtifact,
  type VirviProofV1,
  type VirviProofV2PqSignature,
} from '@virvixr/proof-verify'
import {
  derivePublicRecoveryFromMnemonic,
  isValidRecoveryMnemonic,
  signRecoveryEnvelopeWithMnemonic,
} from './proof-mnemonic'
import { API_URL } from './config'
import { safeApiPath } from './safe-url'
import {
  PROOF_V2_RECOVERY_DOMAIN,
  extractPrfOutputFromAssertion,
  findWrappingCredentialInOptions,
  generatePrfSalt,
  loadLocalPqVault,
  saveLocalPqVault,
  signPqEnrollmentProofOfPossession,
  stripPrfFromAssertion,
  unwrapSeedWithPassphrase,
  unwrapSeedWithPrf,
  withEphemeralPqKeyPair,
  withPrfEvalExtension,
  withPrfRegistrationExtension,
  wrapSeedWithPassphrase,
  wrapSeedWithPrf,
  type PqEncryptedSeedVault,
} from './proof-pq'

export type { PqEncryptedSeedVault } from './proof-pq'

export type CredentialStorageClass = 'device_bound' | 'synced' | 'unknown'
export type CredentialAttestationType = 'none' | 'self' | 'basic' | 'attca' | 'hardware_verified' | 'unknown'

export interface PublicProofCredential {
  id: string
  reference: string
  label: string
  kind: string
  algorithm: string
  publicKeyCose: string
  publicKeyJwk: Record<string, unknown> | null
  publicKeyRaw?: string | null
  hasEncryptedSeedVault?: boolean
  vaultKdf?: PqEncryptedSeedVault['kdf'] | null
  vaultWrappingCredentialId?: string | null
  keyFingerprint: string
  shortKeyFingerprint: string
  aaguid: string
  backupEligible: boolean
  backupState: boolean
  storageClass: CredentialStorageClass
  attestationType: CredentialAttestationType
  transports: string[]
  status: 'active' | 'revoked'
  isGenesis: boolean
  authorizedByCredentialId: string | null
  revokedAt: string | null
  revokeReason: string | null
  revokeCategory?: 'device_upgrade' | 'device_lost' | 'compromised' | 'other' | null
  revokedByCredentialId: string | null
  archivedAt?: string | null
  linkedLoginPasskeyId?: string | null
  createdAt: string
}

export interface LinkableAccountPasskey {
  id: string
  label: string
  deviceType: 'singleDevice' | 'multiDevice'
  backedUp: boolean
  transports: string[]
  lastUsedAt: string | null
  createdAt: string
  alreadyInProof: { identityId: string; handle: string; status: string } | null
}

export type BindingKind = 'ethereum' | 'dns' | 'website' | 'github' | 'discord' | 'x'

export interface PublicProofBinding {
  id: string
  kind: BindingKind
  externalId: string
  displayLabel: string
  status: 'active' | 'revoked' | 'compromised' | 'disputed'
  verificationMethod: string
  anchorsGenesisFingerprint: boolean
  disputeReason: string | null
  disputedAgainstBindingId: string | null
  authorizedByCredentialId: string | null
  verifiedAt: string
  revokedAt: string | null
  compromisedAt: string | null
  compromiseNote: string | null
  archivedAt?: string | null
  linkedLoginPasskeyId?: string | null
  createdAt: string
}

export interface LinkableAccountPasskey {
  id: string
  label: string
  deviceType: 'singleDevice' | 'multiDevice'
  backedUp: boolean
  transports: string[]
  lastUsedAt: string | null
  createdAt: string
  alreadyInProof: { identityId: string; handle: string; status: string } | null
}

/**
 * Splits an identity's bindings for the management workspace:
 * - `visible`: active, disputed, compromised, and unarchived revoked bindings shown in the main list.
 * - `archived`: archived revoked bindings that are NOT superseded by an active binding for the same
 *   `(kind, externalId)`, collapsed into an optional "Archived connections" disclosure.
 * - Archived revoked bindings that HAVE been superseded by an active binding for the same `(kind, externalId)`
 *   (e.g. a resolved dispute that was archived and re-bound cleanly) are omitted from the workspace list while
 *   remaining intact in the immutable audit log and archive export.
 */
export function partitionManagedBindings(bindings: readonly PublicProofBinding[] | undefined | null): {
  visible: PublicProofBinding[]
  archived: PublicProofBinding[]
} {
  const list = bindings ?? []
  const activeKeys = new Set(
    list
      .filter((b) => b.status === 'active')
      .map((b) => `${b.kind}:${b.externalId.toLowerCase()}`),
  )
  const visible: PublicProofBinding[] = []
  const archived: PublicProofBinding[] = []
  for (const b of list) {
    if (b.status === 'revoked' && b.archivedAt) {
      if (activeKeys.has(`${b.kind}:${b.externalId.toLowerCase()}`)) {
        continue
      }
      archived.push(b)
    } else {
      visible.push(b)
    }
  }
  return { visible, archived }
}

export interface IdentitySecurityPolicy {
  requireMultiFactorForPolicyChanges: boolean
  requireMultiFactorForHighAssurance: boolean
  recoveryHoldHours: number
  notifyOnSecurityEvents: boolean
  requirePostQuantumProofs?: boolean
  updatedAt: string | null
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
  activePqCredentialCount?: number
  activeRecoveryMethodCount: number
  deviceBoundCredentialCount: number
  syncedCredentialCount: number
  hasDeviceBoundKey: boolean
  hasPostQuantumKey?: boolean
  hasOfflineRecoveryKit: boolean
  canEnableMultiFactor: boolean
  collapsedSyncedWarning: string | null
  bootstrapRecommendation: string | null
  buckets: IndependentFactorBucket[]
}

export interface PublicRecoveryMethod {
  id: string
  kind: 'offline_root_key'
  label: string
  algorithm: 'Ed25519' | 'ES384' | 'ES256'
  publicKeyJwk: Record<string, unknown>
  keyFingerprint: string
  shortKeyFingerprint: string
  pqAlgorithm: string | null
  pqPublicKey: string | null
  status: 'active' | 'revoked'
  lastUsedAt: string | null
  revokedAt: string | null
  revokeReason: string | null
  createdAt: string
}

export interface PublicRecoveryRequest {
  id: string
  recoveryMethodId: string
  status: 'pending_hold' | 'frozen_objected' | 'completed' | 'cancelled' | 'expired'
  reason: string
  holdHours: number
  executableAt: string
  expiresAt: string
  objectedAt: string | null
  objectionReason: string | null
  completedAt: string | null
  enrolledCredentialId: string | null
  createdAt: string
}

export interface OfflineRecoveryKitFile {
  format: 'virvi-proof-offline-recovery-kit-v1' | 'virvi-proof-offline-recovery-kit-v2'
  warning: string
  identityUrn: string
  handle: string
  genesisFingerprint: string
  recoveryMethodId: string
  label: string
  algorithm: 'ES384' | 'ES256' | 'Ed25519'
  keyFingerprint: string
  createdAt: string
  publicKeyJwk: Record<string, unknown>
  privateKeyJwk: Record<string, unknown>
  /** Optional FIPS 204 ML-DSA-87 post-quantum companion recovery key (v2 kits; pqSeed never leaves browser). */
  pqAlgorithm?: AllowedPqAlgorithm
  pqPublicKey?: string
  pqSeed?: string
}

export interface PublicProofEvent {
  id: string
  seq: number
  eventType:
    | 'identity_created'
    | 'credential_enrolled'
    | 'credential_revoked'
    | 'profile_updated'
    | 'incident_notice'
    | 'binding_added'
    | 'binding_revoked'
    | 'binding_compromised'
    | 'binding_disputed'
    | 'policy_updated'
    | 'recovery_method_added'
    | 'recovery_method_revoked'
    | 'recovery_initiated'
    | 'recovery_objected'
    | 'recovery_completed'
    | 'delegation_created'
    | 'delegation_revoked'
    | 'attestation_issued'
    | 'attestation_revoked'
    | 'guardian_set_updated'
    | 'guardian_recovery_approved'
    | 'guardian_recovery_objected'
    | 'org_member_authorized'
    | 'org_member_revoked'
  actorCredentialId: string | null
  targetCredentialId: string | null
  payload: Record<string, unknown>
  prevEventHash: string | null
  eventHash: string
  occurredAt: string
  hasAssertion: boolean
}

export interface PublicProofProfile {
  issuer: string
  rpId: string
  identity: {
    urn: string
    handle: string
    displayName: string
    bio: string
    avatarUrl: string | null
    bannerUrl?: string | null
    genesisFingerprint: string
    shortGenesisFingerprint: string
    status: 'active' | 'locked' | 'retired'
    createdAt: string
  }
  policy?: IdentitySecurityPolicy
  factorIndependence?: FactorIndependenceSummary
  pendingRecoveryHold?: PublicRecoveryRequest | null
  continuity: {
    hashAlgorithm: string
    eventCount: number
    chainValid: boolean
    brokenAtSeq: number | null
    activeCredentialCount: number
    activePqCredentialCount?: number
    postQuantumReady?: boolean
    deviceBoundCredentialCount: number
    syncedCredentialCount: number
    independentFactorCount?: number
    hasOfflineRecoveryKit?: boolean
    revokedCredentialCount: number
    routineUpgradeCount?: number
    incidentCount?: number
    disputedBindingCount?: number
    compromisedBindingCount?: number
  }
  credentials: PublicProofCredential[]
  bindings?: PublicProofBinding[]
  recoveryMethods?: PublicRecoveryMethod[]
  publicDelegations?: Array<{
    delegationId: string
    delegateLabel: string
    delegateAlgorithm: string
    delegateKeyFingerprint: string
    scopes: string[]
    audience: string
    notBefore: string
    expiresAt: string
    createdAt: string
  }>
  continuityLog: PublicProofEvent[]
  manifestUrl: string
}

export interface PendingProofBinding {
  ceremonyId: string
  kind: BindingKind
  externalId: string
  displayLabel: string
  createdAt: string
  expiresAt: string
  instructions: Record<string, unknown>
}

export interface ManagedProofIdentity {
  id: string
  urn: string
  handle: string
  displayName: string
  bio: string
  avatarUrl: string | null
  bannerUrl?: string | null
  genesisFingerprint: string
  shortGenesisFingerprint: string
  status: 'active' | 'locked' | 'retired'
  createdAt: string
  updatedAt: string
  policy?: IdentitySecurityPolicy
  factorIndependence?: FactorIndependenceSummary
  credentials: PublicProofCredential[]
  bindings?: PublicProofBinding[]
  pendingBindings?: PendingProofBinding[]
  recoveryMethods?: PublicRecoveryMethod[]
  recoveryRequests?: PublicRecoveryRequest[]
  continuityLog: PublicProofEvent[]
  chainIntegrity: { valid: boolean; checkedCount: number; brokenAtSeq: number | null }
}

export interface PinnedIdentity {
  urn: string
  handle: string
  displayName: string
  genesisFingerprint: string
  shortGenesisFingerprint: string
  knownKeyFingerprints?: string[]
  lastEventCount?: number
  pinnedAt: string
}

export interface TrustBookAlert {
  severity: 'critical' | 'warning'
  code: 'genesis_mismatch' | 'lookalike_handle' | 'new_keys_detected'
  message: string
}

export interface DuressEmergencyContact {
  email: string
  label?: string
}

export interface DuressConfigDto {
  enabled: boolean
  duressCredentialId: string | null
  hasSecretPhrase: boolean
  emergencyContacts: DuressEmergencyContact[]
  notifyGuardians: boolean
  hasWebhook: boolean
  webhookUrlMasked: string | null
  customInstructions: string | null
  includeLocation: boolean
  softLockOnTrigger: boolean
  activeEventCount: number
  lastTriggeredAt: string | null
  updatedAt: string | null
}

export interface DuressRecipientAlertDto {
  eventId: string
  status: 'active' | 'resolved'
  handle: string
  displayName: string
  triggeredAt: string
  resolvedAt: string | null
  customInstructions: string | null
  locationSummary: string | null
  mapsUrl: string | null
  proofSummary: {
    mode?: string
    purpose?: string
    recipient?: string
    platform?: string
    description?: string
  }
}

export interface ClientGeoPayload {
  lat: number
  lon: number
  accuracyM?: number
}

export interface LiveChallengeData {
  challengeCode: string
  status: 'pending' | 'fulfilled' | 'expired'
  requirePostQuantum?: boolean
  duressAlert?: DuressRecipientAlertDto
  target: {
    id?: string
    urn: string
    handle: string
    displayName: string
    genesisFingerprint: string
    shortGenesisFingerprint: string
  }
  purpose: string
  nonce: string
  context: {
    platform?: string
    recipient?: string
    description?: string
    url?: string
  }
  expiresAt: string
  createdAt: string
  fulfilledAt?: string | null
  challengeUrl?: string
  pollUrl?: string
  proof?: VirviProofArtifact | null
  proofShortCode?: string | null
  fragmentUrl?: string | null
  verifyUrl?: string | null
}

export interface ServerAssistedVerifyResponse {
  checkedAt: string
  registryFreshness: 'live' | 'unrecognized_identity'
  verification: import('@virvixr/proof-verify').VerificationResult
  recipientMatch: 'matched' | 'mismatch' | 'not_checked'
  challengeMatch: 'matched' | 'mismatch' | 'not_checked'
  contentHashMatch?: 'matched' | 'mismatch' | 'not_checked'
  identity: {
    urn: string
    handle: string
    displayName: string
    genesisFingerprint: string
    shortGenesisFingerprint: string
    status: string
    createdAt: string
    continuityChainValid: boolean
    eventCount: number
    incidentCount: number
    disputedBindingCount?: number
    compromisedBindingCount?: number
  } | null
}

const PINNED_STORAGE_KEY = 'virvi_proof_pinned_identities_v1'

export function loadPinnedIdentities(): PinnedIdentity[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(PINNED_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function savePinnedIdentities(items: PinnedIdentity[]): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify(items))
  } catch {
    // Ignore storage quota errors
  }
}

export function pinIdentity(item: Omit<PinnedIdentity, 'pinnedAt'>): PinnedIdentity[] {
  const existing = loadPinnedIdentities().filter((p) => p.urn !== item.urn)
  const next = [{ ...item, pinnedAt: new Date().toISOString() }, ...existing]
  savePinnedIdentities(next)
  return next
}

export function unpinIdentity(urn: string): PinnedIdentity[] {
  const next = loadPinnedIdentities().filter((p) => p.urn !== urn)
  savePinnedIdentities(next)
  return next
}

export function exportTrustBookJson(): string {
  return JSON.stringify(
    {
      format: 'virvi-proof-trust-book-v1',
      exportedAt: new Date().toISOString(),
      pinnedIdentities: loadPinnedIdentities(),
    },
    null,
    2,
  )
}

export function importTrustBookJson(raw: string): PinnedIdentity[] {
  const parsed = JSON.parse(raw) as { pinnedIdentities?: unknown }
  const list = Array.isArray(parsed) ? parsed : parsed?.pinnedIdentities
  if (!Array.isArray(list)) {
    throw new Error('Invalid Trust Book JSON format')
  }
  const existing = loadPinnedIdentities()
  const byUrn = new Map<string, PinnedIdentity>(existing.map((p) => [p.urn, p]))
  for (const item of list) {
    if (
      item &&
      typeof item === 'object' &&
      typeof (item as PinnedIdentity).urn === 'string' &&
      typeof (item as PinnedIdentity).genesisFingerprint === 'string'
    ) {
      const p = item as PinnedIdentity
      byUrn.set(p.urn, {
        urn: p.urn,
        handle: String(p.handle || ''),
        displayName: String(p.displayName || p.handle || p.urn),
        genesisFingerprint: p.genesisFingerprint,
        shortGenesisFingerprint: p.shortGenesisFingerprint || p.genesisFingerprint.slice(0, 16),
        knownKeyFingerprints: Array.isArray(p.knownKeyFingerprints) ? p.knownKeyFingerprints : undefined,
        lastEventCount: typeof p.lastEventCount === 'number' ? p.lastEventCount : undefined,
        pinnedAt: typeof p.pinnedAt === 'string' ? p.pinnedAt : new Date().toISOString(),
      })
    }
  }
  const merged = Array.from(byUrn.values())
  savePinnedIdentities(merged)
  return merged
}

/**
 * Checks a live identity / manifest against the user's browser-local Trust Book.
 * Flags genesis mismatches, lookalike handle collisions (same handle, different URN),
 * and unexpected newly enrolled keys since the identity was pinned.
 */
export function evaluateTrustBook(input: {
  urn: string
  handle: string
  genesisFingerprint: string
  activeKeyFingerprints?: string[]
}): { pinned: PinnedIdentity | null; alerts: TrustBookAlert[] } {
  const list = loadPinnedIdentities()
  const alerts: TrustBookAlert[] = []
  const byUrn = list.find((p) => p.urn.toLowerCase() === input.urn.toLowerCase()) ?? null
  const byHandle = list.find(
    (p) =>
      p.handle.toLowerCase() === input.handle.toLowerCase() &&
      p.urn.toLowerCase() !== input.urn.toLowerCase(),
  )

  if (byHandle) {
    alerts.push({
      severity: 'critical',
      code: 'lookalike_handle',
      message: `Handle "@${input.handle}" is pinned in your Trust Book under a DIFFERENT persistent identity (${byHandle.urn}, ${byHandle.shortGenesisFingerprint}). Possible handle transfer or impersonation!`,
    })
  }

  if (byUrn) {
    if (byUrn.genesisFingerprint.toLowerCase() !== input.genesisFingerprint.toLowerCase()) {
      alerts.push({
        severity: 'critical',
        code: 'genesis_mismatch',
        message: 'Genesis Fingerprint does NOT match your pinned Trust Book record for this URN!',
      })
    }
    if (byUrn.knownKeyFingerprints && input.activeKeyFingerprints) {
      const knownSet = new Set(byUrn.knownKeyFingerprints)
      const unseen = input.activeKeyFingerprints.filter((fp) => !knownSet.has(fp))
      if (unseen.length > 0) {
        alerts.push({
          severity: 'warning',
          code: 'new_keys_detected',
          message: `${unseen.length} active signing key(s) were added since you pinned this identity. Review the continuity log and re-pin if expected.`,
        })
      }
    }
  }

  return { pinned: byUrn, alerts }
}

async function proofJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data.message || data.error || `Request failed (${res.status})`)
  }
  return data as T
}

function authHeader(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` }
}

export function fetchPublicProfile(handleOrUrn: string): Promise<PublicProofProfile> {
  return proofJson<PublicProofProfile>(`/api/proof/profiles/${encodeURIComponent(handleOrUrn)}`)
}

export function fetchPublicManifest(handleOrUrn: string): Promise<PublicKeyManifestV1> {
  return proofJson<PublicKeyManifestV1>(`/api/proof/profiles/${encodeURIComponent(handleOrUrn)}/manifest.json`)
}

export function fetchProofArtifactByShortCode(
  shortCode: string,
  token?: string | null,
): Promise<{
  shortCode: string
  mode: 'quick' | 'live'
  proof: VirviProofArtifact
  createdAt: string
  retainUntil: string
  duressAlert?: DuressRecipientAlertDto
}> {
  return proofJson(
    `/api/proof/artifacts/${encodeURIComponent(shortCode)}`,
    token ? { headers: authHeader(token) } : undefined,
  )
}

export function createLiveChallenge(input: {
  target: string
  purpose?: string
  platform?: string
  recipient?: string
  description?: string
  ttlSeconds?: number
  requirePostQuantum?: boolean
}): Promise<LiveChallengeData> {
  return proofJson('/api/proof/challenges', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function fetchLiveChallenge(
  challengeCode: string,
  token?: string | null,
): Promise<LiveChallengeData> {
  return proofJson(
    `/api/proof/challenges/${encodeURIComponent(challengeCode)}`,
    token ? { headers: authHeader(token) } : undefined,
  )
}

/**
 * Reads browser GPS coordinates ONLY if geolocation permission is ALREADY `granted`.
 * Never prompts the user, ensuring zero suspicious browser popups during duress signing.
 */
export async function getPreAuthorizedGpsSilently(): Promise<ClientGeoPayload | null> {
  if (typeof navigator === 'undefined' || !navigator.geolocation || !navigator.permissions?.query) {
    return null
  }
  try {
    const status = await navigator.permissions.query({ name: 'geolocation' as PermissionName })
    if (status.state !== 'granted') return null
    return await new Promise<ClientGeoPayload | null>((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) =>
          resolve({
            lat: pos.coords.latitude,
            lon: pos.coords.longitude,
            ...(Number.isFinite(pos.coords.accuracy) ? { accuracyM: Math.round(pos.coords.accuracy) } : {}),
          }),
        () => resolve(null),
        { timeout: 1500, maximumAge: 60_000, enableHighAccuracy: true },
      )
    })
  } catch {
    return null
  }
}

export function fetchPqCredentialVault(
  token: string,
  identityId: string,
  credentialId: string,
): Promise<{
  credentialId: string
  reference: string
  label: string
  algorithm: AllowedPqAlgorithm
  keyFingerprint: string
  status: 'active' | 'revoked'
  encryptedSeedVault: PqEncryptedSeedVault | null
}> {
  return proofJson(
    `/api/proof/identities/${encodeURIComponent(identityId)}/credentials/${encodeURIComponent(credentialId)}/vault`,
    { headers: authHeader(token) },
  )
}

interface StartedV2OrV1Ceremony {
  ceremonyId: string
  proofVersion?: 1 | 2
  signatureType?: 'hybrid' | 'pq'
  proofPreview: Record<string, unknown>
  pqCredential?: {
    id: string
    reference: string
    label: string
    algorithm: AllowedPqAlgorithm
    keyFingerprint: string
    hasEncryptedSeedVault: boolean
  }
  options: PublicKeyCredentialRequestOptionsJSON | null
}

async function resolveVaultForPqCredential(params: {
  token: string
  identityId: string
  pqCredential: NonNullable<StartedV2OrV1Ceremony['pqCredential']>
}): Promise<PqEncryptedSeedVault> {
  const local = loadLocalPqVault(params.pqCredential.keyFingerprint)
  if (params.pqCredential.hasEncryptedSeedVault) {
    const remote = await fetchPqCredentialVault(params.token, params.identityId, params.pqCredential.id)
    if (remote.encryptedSeedVault) return remote.encryptedSeedVault
  }
  if (local) return local
  throw new Error(
    `Encrypted seed vault for "${params.pqCredential.label}" was not found on this browser or server. Enroll a new post-quantum key or switch to the browser where it was created.`,
  )
}

async function completeV2SigningClientSide(params: {
  token: string
  identityId: string
  started: StartedV2OrV1Ceremony
  pqPassphrase?: string
}): Promise<{
  assertion?: Awaited<ReturnType<typeof startAuthentication>>
  pqSignatures: VirviProofV2PqSignature[]
}> {
  const pqCred = params.started.pqCredential
  if (!pqCred) {
    throw new Error('Server did not return a post-quantum credential for Virvi Proof v2 signing')
  }
  const vault = await resolveVaultForPqCredential({
    token: params.token,
    identityId: params.identityId,
    pqCredential: pqCred,
  })

  let assertion: Awaited<ReturnType<typeof startAuthentication>> | undefined
  let prfOutput: Uint8Array | null = null

  if (params.started.signatureType !== 'pq') {
    if (!params.started.options) {
      throw new Error('Server did not return WebAuthn authentication options for hybrid signing')
    }
    // 1-tap hybrid UX: if the PQ vault is PRF-wrapped, pin allowCredentials to the exact wrapping passkey
    // so multi-passkey identities never accidentally evaluate PRF against a different passkey.
    if (
      vault.kdf === 'webauthn-prf-hkdf-sha384' &&
      findWrappingCredentialInOptions(params.started.options, vault.wrappingCredentialId) === 'missing'
    ) {
      throw new Error(
        'The passkey that originally protected this post-quantum key is no longer active on this identity. Revoke this post-quantum key and enroll a new one (or use Passphrase protection so any passkey can sign).',
      )
    }
    const requestOptions =
      vault.kdf === 'webauthn-prf-hkdf-sha384'
        ? withPrfEvalExtension(params.started.options, vault.salt, vault.wrappingCredentialId)
        : params.started.options
    assertion = await startAuthentication({ optionsJSON: requestOptions })
    if (vault.kdf === 'webauthn-prf-hkdf-sha384') {
      if (vault.wrappingCredentialId && assertion.id !== vault.wrappingCredentialId) {
        throw new Error(
          'A different passkey was used than the one that wrapped this post-quantum key. Use the original passkey, or enroll a new post-quantum key (use Passphrase protection to sign across multiple passkeys/devices).',
        )
      }
      prfOutput = extractPrfOutputFromAssertion(assertion)
      assertion = stripPrfFromAssertion(assertion)
    }
  } else if (vault.kdf === 'webauthn-prf-hkdf-sha384') {
    throw new Error(
      'This PQ key is wrapped with WebAuthn PRF and requires Hybrid signing mode (passkey + ML-DSA). Select Hybrid v2 mode.',
    )
  }

  let seed: Uint8Array
  if (vault.kdf === 'webauthn-prf-hkdf-sha384') {
    if (!prfOutput) {
      throw new Error(
        'Your authenticator did not return WebAuthn PRF output to unwrap the post-quantum key. Try enrolling a passphrase-wrapped PQ key on this device.',
      )
    }
    seed = await unwrapSeedWithPrf(vault, prfOutput)
    zeroizeBytes(prfOutput)
  } else {
    if (!params.pqPassphrase) {
      throw new Error('Enter your post-quantum vault passphrase to unlock and sign with your ML-DSA key.')
    }
    seed = await unwrapSeedWithPassphrase(vault, params.pqPassphrase)
  }

  const pqSig = await withEphemeralPqKeyPair(pqCred.algorithm, seed, async (kp) => {
    if (kp.keyFingerprint.toLowerCase() !== pqCred.keyFingerprint.toLowerCase()) {
      throw new Error('Unwrapped post-quantum seed does not match the registered ML-DSA key fingerprint')
    }
    return signProofV2WithPq(params.started.proofPreview as unknown as Parameters<typeof signProofV2WithPq>[0], {
      credentialId: pqCred.reference,
      algorithm: pqCred.algorithm,
      keyFingerprint: kp.keyFingerprint,
      secretKey: kp.secretKey,
    })
  })

  return { assertion, pqSignatures: [pqSig] }
}

export async function respondToLiveChallenge(
  token: string,
  challengeCode: string,
  opts?: {
    identityId?: string
    version?: 1 | 2
    signatureType?: 'hybrid' | 'pq'
    pqCredentialId?: string
    pqPassphrase?: string
  },
): Promise<{
  challengeCode: string
  status: 'fulfilled'
  proof: VirviProofArtifact
  securityLevel?: ProofSecurityLevel | null
  shortCode: string
  fragmentUrl: string
  verifyUrl: string
}> {
  const started = await proofJson<StartedV2OrV1Ceremony>(
    `/api/proof/challenges/${encodeURIComponent(challengeCode)}/options`,
    {
      method: 'POST',
      headers: authHeader(token),
      body: JSON.stringify({
        ...(opts?.version ? { version: opts.version } : {}),
        ...(opts?.signatureType ? { signatureType: opts.signatureType } : {}),
        ...(opts?.pqCredentialId ? { pqCredentialId: opts.pqCredentialId } : {}),
      }),
    },
  )

  if (started.proofVersion === 2) {
    let identityId = opts?.identityId
    if (!identityId) {
      const challengeData = await fetchLiveChallenge(challengeCode)
      identityId = challengeData.target.id
    }
    if (!identityId) {
      throw new Error('Unable to resolve identity ID for post-quantum vault lookup')
    }
    const [{ assertion, pqSignatures }, clientGeo] = await Promise.all([
      completeV2SigningClientSide({
        token,
        identityId,
        started,
        pqPassphrase: opts?.pqPassphrase,
      }),
      getPreAuthorizedGpsSilently(),
    ])
    return proofJson(`/api/proof/challenges/${encodeURIComponent(challengeCode)}/respond`, {
      method: 'POST',
      headers: authHeader(token),
      body: JSON.stringify({
        ceremonyId: started.ceremonyId,
        ...(assertion ? { response: assertion } : {}),
        pqSignatures,
        ...(clientGeo ? { clientGeo } : {}),
      }),
    })
  }

  const [assertion, clientGeo] = await Promise.all([
    startAuthentication({ optionsJSON: started.options! }),
    getPreAuthorizedGpsSilently(),
  ])

  return proofJson(`/api/proof/challenges/${encodeURIComponent(challengeCode)}/respond`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({
      ceremonyId: started.ceremonyId,
      response: assertion,
      ...(clientGeo ? { clientGeo } : {}),
    }),
  })
}

export function verifyProofWithServer(input: {
  proof: string | VirviProofArtifact
  expectedChallenge?: string
  expectedIdentity?: string
  expectedRecipient?: string
  requirePostQuantum?: boolean
}): Promise<ServerAssistedVerifyResponse> {
  return proofJson('/api/proof/proofs/verify', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export async function hashBlobSha256Hex(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer()
  const digest = await crypto.subtle.digest('SHA-256', buf)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export async function hashFileSha256Hex(file: File): Promise<string> {
  return hashBlobSha256Hex(file)
}

export async function hashTextSha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const copy = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(copy).set(bytes)
  const digest = await crypto.subtle.digest('SHA-256', copy)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export async function generateQuickProof(
  token: string,
  input: {
    identityId: string
    purpose?: string
    platform?: string
    recipient?: string
    description?: string
    contentSha256?: string
    contentName?: string
    contentType?: string
    contentBytes?: number
    ttlSeconds?: number
    createShortLink?: boolean
    version?: 1 | 2
    signatureType?: 'hybrid' | 'pq'
    pqCredentialId?: string
    pqPassphrase?: string
  },
): Promise<{
  proof: VirviProofArtifact
  securityLevel?: ProofSecurityLevel | null
  fragmentUrl: string
  shortCode: string | null
  shareUrl: string | null
  replayNotice: string
}> {
  const { pqPassphrase, ...serverInput } = input
  const started = await proofJson<StartedV2OrV1Ceremony>('/api/proof/quick/options', {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify(serverInput),
  })

  if (started.proofVersion === 2) {
    const [{ assertion, pqSignatures }, clientGeo] = await Promise.all([
      completeV2SigningClientSide({
        token,
        identityId: input.identityId,
        started,
        pqPassphrase,
      }),
      getPreAuthorizedGpsSilently(),
    ])
    return proofJson('/api/proof/quick/complete', {
      method: 'POST',
      headers: authHeader(token),
      body: JSON.stringify({
        ceremonyId: started.ceremonyId,
        ...(assertion ? { response: assertion } : {}),
        pqSignatures,
        ...(clientGeo ? { clientGeo } : {}),
      }),
    })
  }

  const [assertion, clientGeo] = await Promise.all([
    startAuthentication({ optionsJSON: started.options! }),
    getPreAuthorizedGpsSilently(),
  ])

  return proofJson('/api/proof/quick/complete', {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({
      ceremonyId: started.ceremonyId,
      response: assertion,
      ...(clientGeo ? { clientGeo } : {}),
    }),
  })
}

export function checkHandleAvailability(handle: string): Promise<{
  available: boolean
  valid: boolean
  handle?: string
  reason: string | null
}> {
  return proofJson(`/api/proof/handle-available?handle=${encodeURIComponent(handle)}`)
}

export function publicManifestDownloadUrl(handleOrUrn: string): string {
  return `${API_URL}/api/proof/profiles/${encodeURIComponent(handleOrUrn)}/manifest.json?download=1`
}

export function listMyIdentities(token: string): Promise<{
  identities: ManagedProofIdentity[]
  accountPasskeys?: LinkableAccountPasskey[]
}> {
  return proofJson('/api/proof/me/identities', { headers: authHeader(token) })
}

export type AuthenticatorPreference = 'any' | 'security_key' | 'platform'

export async function createIdentityWithWebAuthn(
  token: string,
  input: {
    handle: string
    displayName: string
    bio?: string
    credentialLabel?: string
    authenticatorPreference?: AuthenticatorPreference
    existingPasskeyId?: string
    enableForLogin?: boolean
  },
) {
  const started = await proofJson<{
    ceremonyId: string
    ceremonyMode?: 'existing_passkey' | 'new_passkey'
    options: PublicKeyCredentialCreationOptionsJSON | PublicKeyCredentialRequestOptionsJSON
  }>('/api/proof/identities/create/options', {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify(input),
  })

  const response =
    started.ceremonyMode === 'existing_passkey'
      ? await startAuthentication({ optionsJSON: started.options as PublicKeyCredentialRequestOptionsJSON })
      : await startRegistration({
          optionsJSON: withPrfRegistrationExtension(started.options as PublicKeyCredentialCreationOptionsJSON),
        })

  return proofJson<{
    identity: ManagedProofIdentity
    credential: PublicProofCredential
    alsoEnabledForLogin?: boolean
  }>('/api/proof/identities/create/verify', {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({ ceremonyId: started.ceremonyId, response }),
  })
}

export async function performStepUp(
  token: string,
  identityId: string,
  action:
    | 'credential_enroll'
    | 'credential_revoke'
    | 'profile_update'
    | 'binding_add'
    | 'binding_revoke'
    | 'binding_compromise'
    | 'policy_update'
    | 'recovery_method_add'
    | 'recovery_method_revoke'
    | 'recovery_object'
    | 'incident_publish'
    | 'duress_update'
    | 'duress_disarm',
  targetId?: string,
  targetKind: 'credential' | 'binding' | 'recovery_method' | 'recovery_request' = 'credential',
  excludeCredentialId?: string,
): Promise<{ stepUpToken: string; credentialId: string; expiresAt: string }> {
  const started = await proofJson<{
    ceremonyId: string
    options: PublicKeyCredentialRequestOptionsJSON
  }>(`/api/proof/identities/${encodeURIComponent(identityId)}/step-up/options`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({
      action,
      ...(targetId && targetKind === 'credential' ? { targetCredentialId: targetId } : {}),
      ...(targetId && targetKind === 'binding' ? { targetBindingId: targetId } : {}),
      ...(targetId && targetKind === 'recovery_method' ? { targetRecoveryMethodId: targetId } : {}),
      ...(targetId && targetKind === 'recovery_request' ? { targetRecoveryRequestId: targetId } : {}),
      ...(excludeCredentialId ? { excludeCredentialId } : {}),
    }),
  })

  const assertion = await startAuthentication({ optionsJSON: started.options })

  return proofJson<{ stepUpToken: string; credentialId: string; expiresAt: string }>(
    `/api/proof/identities/${encodeURIComponent(identityId)}/step-up/verify`,
    {
      method: 'POST',
      headers: authHeader(token),
      body: JSON.stringify({ ceremonyId: started.ceremonyId, response: assertion }),
    },
  )
}

export async function startExternalBindingWithStepUp(
  token: string,
  identityId: string,
  kind: BindingKind,
  target: string,
): Promise<{
  stepUpToken: string
  ceremonyId: string
  kind: BindingKind
  externalId: string
  displayLabel: string
  nonce: string
  expiresAt: string
  instructions: Record<string, unknown>
}> {
  const stepUp = await performStepUp(token, identityId, 'binding_add')
  const started = await proofJson<{
    ceremonyId: string
    kind: BindingKind
    externalId: string
    displayLabel: string
    nonce: string
    expiresAt: string
    instructions: Record<string, unknown>
  }>(`/api/proof/identities/${encodeURIComponent(identityId)}/bindings/start`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({ stepUpToken: stepUp.stepUpToken, kind, target }),
  })
  return { ...started, stepUpToken: stepUp.stepUpToken }
}

export function fetchLinkedOAuthAccounts(token: string): Promise<{
  discord: { id: string; username: string | null } | null
  google: { email: string | null } | null
  apple: boolean
  providers: { discord: boolean; google: boolean; apple: boolean }
}> {
  return proofJson('/api/auth/linked-accounts', { headers: authHeader(token) })
}

export async function startDiscordOAuthLink(token: string, returnTo = '/proof/manage/'): Promise<string> {
  const res = await proofJson<{ url: string }>('/api/auth/discord/link/start', {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({ returnTo }),
  })
  return `${API_URL}${safeApiPath(res.url)}`
}

export function completeExternalBinding(
  token: string,
  identityId: string,
  input: { ceremonyId?: string; stepUpToken: string; signature?: string; message?: string; proofUrl?: string },
): Promise<{ binding: PublicProofBinding; event: PublicProofEvent; disputed: boolean }> {
  return proofJson(`/api/proof/identities/${encodeURIComponent(identityId)}/bindings/complete`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify(input),
  })
}

/**
 * Completes an external binding (either a pending ceremonyId or an already-published X post URL).
 * Uses `stepUpToken` directly when provided and still valid, and seamlessly prompts for a fresh
 * WebAuthn `binding_add` step-up if the user returned in a later session or after the 5-minute token expired.
 */
export async function completeExternalBindingWithAutoStepUp(
  token: string,
  identityId: string,
  input: { ceremonyId?: string; stepUpToken?: string; signature?: string; message?: string; proofUrl?: string },
): Promise<{ binding: PublicProofBinding; event: PublicProofEvent; disputed: boolean }> {
  if (input.stepUpToken) {
    try {
      return await completeExternalBinding(token, identityId, {
        ...input,
        stepUpToken: input.stepUpToken,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message.toLowerCase() : ''
      if (!msg.includes('step-up') && !msg.includes('step_up')) {
        throw err
      }
    }
  }
  const freshStepUp = await performStepUp(token, identityId, 'binding_add')
  return completeExternalBinding(token, identityId, {
    ...input,
    stepUpToken: freshStepUp.stepUpToken,
  })
}

export async function revokeBindingWithStepUp(
  token: string,
  identityId: string,
  bindingId: string,
  reason: string,
  archive = false,
) {
  const stepUp = await performStepUp(token, identityId, 'binding_revoke', bindingId, 'binding')
  return proofJson(`/api/proof/identities/${encodeURIComponent(identityId)}/bindings/${encodeURIComponent(bindingId)}/revoke`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({ stepUpToken: stepUp.stepUpToken, reason, archive }),
  })
}

export async function setBindingArchived(
  token: string,
  identityId: string,
  bindingId: string,
  archived: boolean,
) {
  return proofJson<{ binding: PublicProofBinding }>(
    `/api/proof/identities/${encodeURIComponent(identityId)}/bindings/${encodeURIComponent(bindingId)}/archive`,
    {
      method: 'PATCH',
      headers: authHeader(token),
      body: JSON.stringify({ archived }),
    },
  )
}

export async function reportCompromisedBindingWithStepUp(
  token: string,
  identityId: string,
  bindingId: string,
  note: string,
  beatReissueRequestId?: string,
) {
  const stepUp = await performStepUp(token, identityId, 'binding_compromise', bindingId, 'binding')
  return proofJson(`/api/proof/identities/${encodeURIComponent(identityId)}/bindings/${encodeURIComponent(bindingId)}/compromise`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({
      stepUpToken: stepUp.stepUpToken,
      note,
      ...(beatReissueRequestId ? { beatReissueRequestId } : {}),
    }),
  })
}

export async function enrollPqCredentialWithStepUp(
  token: string,
  identityId: string,
  input: {
    algorithm: AllowedPqAlgorithm
    label: string
    wrapMode: 'prf' | 'passphrase'
    passphrase?: string
    storeVaultOnServer: boolean
  },
): Promise<{
  credential: PublicProofCredential
  event: PublicProofEvent
  usedKdf: PqEncryptedSeedVault['kdf']
}> {
  if (input.wrapMode === 'passphrase' && (!input.passphrase || input.passphrase.length < 8)) {
    throw new Error('Passphrase must be at least 8 characters to encrypt your post-quantum seed')
  }

  // 1. Perform step-up for credential_enroll — if PRF mode, request PRF eval on the same WebAuthn tap!
  const prfSalt = input.wrapMode === 'prf' ? generatePrfSalt() : null
  const stepUpStarted = await proofJson<{
    ceremonyId: string
    options: PublicKeyCredentialRequestOptionsJSON
  }>(`/api/proof/identities/${encodeURIComponent(identityId)}/step-up/options`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({ action: 'credential_enroll' }),
  })

  const stepUpOptions = prfSalt
    ? withPrfEvalExtension(stepUpStarted.options, prfSalt.saltBase64Url)
    : stepUpStarted.options
  const rawAssertion = await startAuthentication({ optionsJSON: stepUpOptions })
  const prfOutput = prfSalt ? extractPrfOutputFromAssertion(rawAssertion) : null
  const assertion = stripPrfFromAssertion(rawAssertion)

  const stepUp = await proofJson<{ stepUpToken: string; credentialId: string; expiresAt: string }>(
    `/api/proof/identities/${encodeURIComponent(identityId)}/step-up/verify`,
    {
      method: 'POST',
      headers: authHeader(token),
      body: JSON.stringify({ ceremonyId: stepUpStarted.ceremonyId, response: assertion }),
    },
  )

  if (input.wrapMode === 'prf' && !prfOutput && (!input.passphrase || input.passphrase.length < 8)) {
    throw new Error(
      'This browser/authenticator did not return WebAuthn PRF output. Switch to "Passphrase" protection (or enter a fallback passphrase) to enroll your ML-DSA key.',
    )
  }

  // 2. Request PQ proof-of-possession challenge from server
  const pqOptions = await proofJson<{
    ceremonyId: string
    algorithm: AllowedPqAlgorithm
    challenge: string
    identityUrn: string
    genesisFingerprint: string
  }>(`/api/proof/identities/${encodeURIComponent(identityId)}/credentials/pq/options`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({
      stepUpToken: stepUp.stepUpToken,
      algorithm: input.algorithm,
      label: input.label,
    }),
  })

  // 3. Generate FIPS 204 ML-DSA keypair locally in browser, wrap 32-byte seed client-side, sign PoP, zeroize immediately!
  const kp = await generatePqKeyPair(input.algorithm)
  let vault: PqEncryptedSeedVault
  let popSig: string
  try {
    if (prfOutput && prfSalt) {
      vault = await wrapSeedWithPrf({
        seed: kp.seed,
        prfOutput,
        salt: prfSalt.saltBytes,
        wrappingCredentialId: assertion.id,
      })
    } else {
      vault = await wrapSeedWithPassphrase({
        seed: kp.seed,
        passphrase: input.passphrase!,
      })
    }
    popSig = signPqEnrollmentProofOfPossession({
      algorithm: input.algorithm,
      secretKey: kp.secretKey,
      identityUrn: pqOptions.identityUrn,
      genesisFingerprint: pqOptions.genesisFingerprint,
      challenge: pqOptions.challenge,
      keyFingerprint: kp.keyFingerprint,
    })
  } finally {
    zeroizeBytes(kp.seed)
    zeroizeBytes(kp.secretKey)
    if (prfOutput) zeroizeBytes(prfOutput)
  }

  // Always cache the encrypted vault locally as well (contains zero plaintext!)
  saveLocalPqVault(kp.keyFingerprint, vault)

  const res = await proofJson<{ credential: PublicProofCredential; event: PublicProofEvent }>(
    `/api/proof/identities/${encodeURIComponent(identityId)}/credentials/pq/verify`,
    {
      method: 'POST',
      headers: authHeader(token),
      body: JSON.stringify({
        ceremonyId: pqOptions.ceremonyId,
        stepUpToken: stepUp.stepUpToken,
        algorithm: input.algorithm,
        label: input.label,
        publicKeyRaw: kp.publicKeyRaw,
        proofOfPossessionSignature: popSig,
        ...(input.storeVaultOnServer ? { encryptedSeedVault: vault } : {}),
      }),
    },
  )

  return {
    credential: res.credential,
    event: res.event,
    usedKdf: vault.kdf,
  }
}

export async function enrollAdditionalCredential(
  token: string,
  identityId: string,
  label: string,
  authenticatorPreference: AuthenticatorPreference = 'security_key',
  opts?: { existingPasskeyId?: string; enableForLogin?: boolean },
) {
  const stepUp = await performStepUp(token, identityId, 'credential_enroll')

  const started = await proofJson<{
    ceremonyId: string
    ceremonyMode?: 'existing_passkey' | 'new_passkey'
    options: PublicKeyCredentialCreationOptionsJSON | PublicKeyCredentialRequestOptionsJSON
  }>(`/api/proof/identities/${encodeURIComponent(identityId)}/credentials/enroll/options`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({
      stepUpToken: stepUp.stepUpToken,
      label,
      authenticatorPreference,
      ...(opts?.existingPasskeyId ? { existingPasskeyId: opts.existingPasskeyId } : {}),
      ...(typeof opts?.enableForLogin === 'boolean' ? { enableForLogin: opts.enableForLogin } : {}),
    }),
  })

  const response =
    started.ceremonyMode === 'existing_passkey'
      ? await startAuthentication({ optionsJSON: started.options as PublicKeyCredentialRequestOptionsJSON })
      : await startRegistration({
          optionsJSON: withPrfRegistrationExtension(started.options as PublicKeyCredentialCreationOptionsJSON),
        })

  return proofJson<{ credential: PublicProofCredential; event: PublicProofEvent; alsoEnabledForLogin?: boolean }>(
    `/api/proof/identities/${encodeURIComponent(identityId)}/credentials/enroll/verify`,
    {
      method: 'POST',
      headers: authHeader(token),
      body: JSON.stringify({
        ceremonyId: started.ceremonyId,
        stepUpToken: stepUp.stepUpToken,
        response,
      }),
    },
  )
}

export async function enableProofCredentialForLogin(
  token: string,
  identityId: string,
  credentialId: string,
) {
  return proofJson<{ loginPasskeyId: string; alreadyEnabled: boolean }>(
    `/api/proof/identities/${encodeURIComponent(identityId)}/credentials/${encodeURIComponent(credentialId)}/enable-login`,
    {
      method: 'POST',
      headers: authHeader(token),
    },
  )
}

export type CredentialRevokeCategory = 'device_upgrade' | 'device_lost' | 'compromised' | 'other'

export async function revokeCredentialWithStepUp(
  token: string,
  identityId: string,
  credentialId: string,
  reason: string,
  archive = false,
  category: CredentialRevokeCategory = 'other',
  alsoRevokeLoginPasskey = false,
) {
  const stepUp = await performStepUp(token, identityId, 'credential_revoke', credentialId)

  return proofJson<{
    credential: PublicProofCredential
    event: PublicProofEvent
    loginPasskeyRevoked?: boolean
    loginPasskeyRevokeSkippedReason?: 'last_sign_in_method'
  }>(`/api/proof/identities/${encodeURIComponent(identityId)}/credentials/${encodeURIComponent(credentialId)}/revoke`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({
      stepUpToken: stepUp.stepUpToken,
      reason,
      category,
      archive,
      alsoRevokeLoginPasskey,
    }),
  })
}

export async function setCredentialArchived(
  token: string,
  identityId: string,
  credentialId: string,
  archived: boolean,
) {
  return proofJson<{ credential: PublicProofCredential }>(
    `/api/proof/identities/${encodeURIComponent(identityId)}/credentials/${encodeURIComponent(credentialId)}/archive`,
    {
      method: 'PATCH',
      headers: authHeader(token),
      body: JSON.stringify({ archived }),
    },
  )
}

export async function updateIdentityProfileWithStepUp(
  token: string,
  identityId: string,
  updates: { displayName: string; bio: string; avatarUrl?: string | null; bannerUrl?: string | null },
) {
  const stepUp = await performStepUp(token, identityId, 'profile_update')

  return proofJson<{ identity: ManagedProofIdentity; event: PublicProofEvent }>(
    `/api/proof/identities/${encodeURIComponent(identityId)}`,
    {
      method: 'PATCH',
      headers: authHeader(token),
      body: JSON.stringify({ stepUpToken: stepUp.stepUpToken, ...updates }),
    },
  )
}

export async function uploadIdentityMedia(
  token: string,
  identityId: string,
  kind: 'avatar' | 'banner',
  file: File,
): Promise<{ url: string; kind: 'avatar' | 'banner'; width: number; height: number; bytes: number }> {
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('Image must be 5 MB or smaller')
  }
  const fileData = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('Could not read image file'))
    reader.readAsDataURL(file)
  })
  return proofJson(`/api/proof/identities/${encodeURIComponent(identityId)}/media`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({ kind, fileData }),
  })
}

export function storageClassLabel(sc: CredentialStorageClass): string {
  switch (sc) {
    case 'device_bound':
      return 'Device-Bound Key'
    case 'synced':
      return 'Synced Passkey'
    default:
      return 'Unknown Storage'
  }
}

export function attestationLabel(att: CredentialAttestationType): string {
  switch (att) {
    case 'hardware_verified':
      return 'Hardware Attested (MDS Verified)'
    case 'basic':
      return 'Self / Basic Attestation (Unvalidated)'
    case 'self':
      return 'Self Attestation'
    case 'none':
      return 'No Hardware Attestation'
    default:
      return 'Unknown Attestation'
  }
}

export function eventLabel(eventType: PublicProofEvent['eventType']): string {
  switch (eventType) {
    case 'identity_created':
      return 'Identity created with genesis key'
    case 'credential_enrolled':
      return 'Signing credential enrolled'
    case 'credential_revoked':
      return 'Signing credential revoked'
    case 'profile_updated':
      return 'Profile metadata updated'
    case 'incident_notice':
      return 'Security incident notice recorded'
    case 'binding_added':
      return 'External account bound'
    case 'binding_revoked':
      return 'External account unbound / revoked'
    case 'binding_compromised':
      return 'Compromised external account reported'
    case 'binding_disputed':
      return 'Disputed external account claim logged'
    case 'policy_updated':
      return 'Security policy updated'
    case 'recovery_method_added':
      return 'Offline Recovery Kit registered'
    case 'recovery_method_revoked':
      return 'Offline Recovery Kit revoked'
    case 'recovery_initiated':
      return 'Time-delayed recovery initiated'
    case 'recovery_objected':
      return 'Recovery request frozen / objected'
    case 'recovery_completed':
      return 'Time-delayed recovery completed'
    case 'delegation_created':
      return 'AI agent scoped delegation granted'
    case 'delegation_revoked':
      return 'AI agent scoped delegation revoked'
    case 'attestation_issued':
      return 'Community peer attestation signed'
    case 'attestation_revoked':
      return 'Community peer attestation revoked'
    case 'guardian_set_updated':
      return 'M-of-N guardian recovery set updated'
    case 'guardian_recovery_approved':
      return 'Guardian approved recovery request'
    case 'guardian_recovery_objected':
      return 'Owner vetoed guardian recovery request'
    case 'org_member_authorized':
      return 'Organization member role authorized'
    case 'org_member_revoked':
      return 'Organization member authorization revoked'
  }
}

export function bindingKindLabel(kind: BindingKind): string {
  switch (kind) {
    case 'ethereum':
      return 'Ethereum Wallet (SIWE)'
    case 'dns':
      return 'Domain DNS TXT'
    case 'website':
      return 'Website .well-known'
    case 'github':
      return 'GitHub'
    case 'discord':
      return 'Discord'
    case 'x':
      return 'X (Twitter)'
  }
}

// ── PR-5: Security Policies, Offline Recovery Kit (Web Crypto), Recovery Hold & Portability Export ──

async function signRecoveryEnvelopeLocally(
  algorithm: 'ES384' | 'ES256' | 'Ed25519',
  privateKeyJwk: Record<string, unknown>,
  envelope: Record<string, unknown>,
): Promise<string> {
  if (typeof window === 'undefined' || !window.crypto?.subtle) {
    throw new Error('Browser Web Crypto API is required to sign with an Offline Recovery Kit locally')
  }
  const data = new TextEncoder().encode(canonicalJson(envelope))
  if (algorithm === 'Ed25519') {
    const key = await window.crypto.subtle.importKey('jwk', privateKeyJwk as JsonWebKey, { name: 'Ed25519' }, false, ['sign'])
    const sig = await window.crypto.subtle.sign('Ed25519', key, data)
    return bytesToBase64Url(new Uint8Array(sig))
  }
  const namedCurve = algorithm === 'ES384' ? 'P-384' : 'P-256'
  const hash = algorithm === 'ES384' ? 'SHA-384' : 'SHA-256'
  const key = await window.crypto.subtle.importKey(
    'jwk',
    privateKeyJwk as JsonWebKey,
    { name: 'ECDSA', namedCurve },
    false,
    ['sign'],
  )
  const sig = await window.crypto.subtle.sign({ name: 'ECDSA', hash }, key, data)
  return bytesToBase64Url(new Uint8Array(sig))
}

export async function updateSecurityPolicyWithStepUp(
  token: string,
  identity: ManagedProofIdentity,
  updates: {
    requireMultiFactorForPolicyChanges?: boolean
    requireMultiFactorForHighAssurance?: boolean
    recoveryHoldHours?: number
    notifyOnSecurityEvents?: boolean
    requirePostQuantumProofs?: boolean
  },
) {
  const first = await performStepUp(token, identity.id, 'policy_update')
  let secondStepUpToken: string | undefined
  if (identity.policy?.requireMultiFactorForPolicyChanges) {
    const second = await performStepUp(token, identity.id, 'policy_update', undefined, 'credential', first.credentialId)
    secondStepUpToken = second.stepUpToken
  }
  return proofJson<{ policy: IdentitySecurityPolicy; factorIndependence: FactorIndependenceSummary }>(
    `/api/proof/identities/${encodeURIComponent(identity.id)}/policy`,
    {
      method: 'PATCH',
      headers: authHeader(token),
      body: JSON.stringify({
        stepUpToken: first.stepUpToken,
        ...(secondStepUpToken ? { secondStepUpToken } : {}),
        ...updates,
      }),
    },
  )
}

export async function generateAndRegisterOfflineRecoveryKit(
  token: string,
  identity: ManagedProofIdentity,
  label: string,
): Promise<{ recoveryMethod: PublicRecoveryMethod; kitFile: OfflineRecoveryKitFile }> {
  if (typeof window === 'undefined' || !window.crypto?.subtle) {
    throw new Error('Browser Web Crypto API is required to generate an Offline Recovery Kit')
  }
  // Generate ECDSA P-384 + NIST FIPS 204 ML-DSA-87 (CNSA 2.0 hybrid post-quantum recovery kit) locally in browser
  const keyPair = await window.crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-384' },
    true,
    ['sign', 'verify'],
  )
  const rawPub = (await window.crypto.subtle.exportKey('jwk', keyPair.publicKey)) as JsonWebKey
  const rawPriv = (await window.crypto.subtle.exportKey('jwk', keyPair.privateKey)) as JsonWebKey
  const publicKeyJwk: Record<string, unknown> = { kty: rawPub.kty, crv: rawPub.crv, x: rawPub.x, y: rawPub.y }
  const privateKeyJwk: Record<string, unknown> = {
    kty: rawPriv.kty,
    crv: rawPriv.crv,
    x: rawPriv.x,
    y: rawPriv.y,
    d: rawPriv.d,
  }
  const pqKp = await generatePqKeyPair('ML-DSA-87')
  const pqSeedB64 = bytesToBase64Url(pqKp.seed)

  let pqSignature: string
  let res: { recoveryMethod: PublicRecoveryMethod; event: PublicProofEvent }
  try {
    const first = await performStepUp(token, identity.id, 'recovery_method_add')
    const started = await proofJson<{
      ceremonyId: string
      challenge: string
      envelope: Record<string, unknown>
      expiresAt: string
    }>(`/api/proof/identities/${encodeURIComponent(identity.id)}/recovery-methods/start`, {
      method: 'POST',
      headers: authHeader(token),
      body: JSON.stringify({ stepUpToken: first.stepUpToken }),
    })

    // Sign proof-of-possession locally in browser with BOTH P-384 and ML-DSA-87; private keys NEVER leave browser!
    const signature = await signRecoveryEnvelopeLocally('ES384', privateKeyJwk, started.envelope)
    pqSignature = bytesToBase64Url(
      signPqBytes('ML-DSA-87', utf8Encode(canonicalJson(started.envelope)), pqKp.secretKey, PROOF_V2_RECOVERY_DOMAIN),
    )

    let secondStepUpToken: string | undefined
    if (identity.policy?.requireMultiFactorForPolicyChanges) {
      const second = await performStepUp(
        token,
        identity.id,
        'recovery_method_add',
        undefined,
        'credential',
        first.credentialId,
      )
      secondStepUpToken = second.stepUpToken
    }

    res = await proofJson<{ recoveryMethod: PublicRecoveryMethod; event: PublicProofEvent }>(
      `/api/proof/identities/${encodeURIComponent(identity.id)}/recovery-methods/complete`,
      {
        method: 'POST',
        headers: authHeader(token),
        body: JSON.stringify({
          ceremonyId: started.ceremonyId,
          stepUpToken: first.stepUpToken,
          ...(secondStepUpToken ? { secondStepUpToken } : {}),
          label,
          algorithm: 'ES384',
          publicKeyJwk,
          signature,
          pqAlgorithm: 'ML-DSA-87',
          pqPublicKey: pqKp.publicKeyRaw,
          pqSignature,
        }),
      },
    )
  } finally {
    zeroizeBytes(pqKp.seed)
    zeroizeBytes(pqKp.secretKey)
  }

  const kitFile: OfflineRecoveryKitFile = {
    format: 'virvi-proof-offline-recovery-kit-v2',
    warning:
      'KEEP THIS FILE OFFLINE AND SECRET. Virvi NEVER stores privateKeyJwk or pqSeed. Anyone holding this file can initiate a time-delayed recovery of your Virvi Proof identity; losing all WebAuthn credentials AND this file permanently ends identity continuity.',
    identityUrn: identity.urn,
    handle: identity.handle,
    genesisFingerprint: identity.genesisFingerprint,
    recoveryMethodId: res.recoveryMethod.id,
    label: res.recoveryMethod.label,
    algorithm: 'ES384',
    keyFingerprint: res.recoveryMethod.keyFingerprint,
    createdAt: res.recoveryMethod.createdAt,
    publicKeyJwk,
    privateKeyJwk,
    pqAlgorithm: 'ML-DSA-87',
    pqPublicKey: pqKp.publicKeyRaw,
    pqSeed: pqSeedB64,
  }

  return { recoveryMethod: res.recoveryMethod, kitFile }
}

export async function revokeRecoveryMethodWithStepUp(
  token: string,
  identity: ManagedProofIdentity,
  methodId: string,
  reason: string,
) {
  const first = await performStepUp(token, identity.id, 'recovery_method_revoke', methodId, 'recovery_method')
  let secondStepUpToken: string | undefined
  if (identity.policy?.requireMultiFactorForPolicyChanges) {
    const second = await performStepUp(
      token,
      identity.id,
      'recovery_method_revoke',
      methodId,
      'recovery_method',
      first.credentialId,
    )
    secondStepUpToken = second.stepUpToken
  }
  return proofJson<{ recoveryMethod: PublicRecoveryMethod; event: PublicProofEvent }>(
    `/api/proof/identities/${encodeURIComponent(identity.id)}/recovery-methods/${encodeURIComponent(methodId)}/revoke`,
    {
      method: 'POST',
      headers: authHeader(token),
      body: JSON.stringify({
        stepUpToken: first.stepUpToken,
        ...(secondStepUpToken ? { secondStepUpToken } : {}),
        reason,
      }),
    },
  )
}

export async function initiateTimeDelayedRecoveryWithKit(
  token: string,
  identityId: string,
  kit: OfflineRecoveryKitFile,
  reason: string,
) {
  const chal = await proofJson<{
    ceremonyId: string
    recoveryMethodId: string
    algorithm: 'Ed25519' | 'ES384' | 'ES256'
    challenge: string
    identityUrn: string
    genesisFingerprint: string
  }>(`/api/proof/identities/${encodeURIComponent(identityId)}/recovery/challenge`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({ recoveryMethodId: kit.recoveryMethodId }),
  })

  const cleanReason = reason.trim() || 'Lost access to existing signing credentials'
  const envelope = {
    domain: 'virvi-proof:recovery:v1',
    action: 'initiate_recovery',
    identityUrn: chal.identityUrn,
    genesisFingerprint: chal.genesisFingerprint,
    challenge: chal.challenge,
    recoveryMethodId: chal.recoveryMethodId,
    reason: cleanReason,
  }
  const signature = await signRecoveryEnvelopeLocally(chal.algorithm, kit.privateKeyJwk, envelope)
  let pqSignature: string | undefined
  if (kit.pqAlgorithm && kit.pqSeed) {
    const { base64UrlToBytes } = await import('@virvixr/proof-verify')
    const seedBytes = base64UrlToBytes(kit.pqSeed)
    pqSignature = await withEphemeralPqKeyPair(kit.pqAlgorithm, seedBytes, (kp) =>
      bytesToBase64Url(
        signPqBytes(kit.pqAlgorithm!, utf8Encode(canonicalJson(envelope)), kp.secretKey, PROOF_V2_RECOVERY_DOMAIN),
      ),
    )
  }

  return proofJson<{ recoveryRequest: PublicRecoveryRequest; event: PublicProofEvent }>(
    `/api/proof/identities/${encodeURIComponent(identityId)}/recovery/initiate`,
    {
      method: 'POST',
      headers: authHeader(token),
      body: JSON.stringify({
        ceremonyId: chal.ceremonyId,
        signature,
        ...(pqSignature ? { pqSignature } : {}),
        reason: cleanReason,
      }),
    },
  )
}

export async function objectToRecoveryRequestWithStepUp(
  token: string,
  identityId: string,
  requestId: string,
  reason: string,
) {
  const stepUp = await performStepUp(token, identityId, 'recovery_object', requestId, 'recovery_request')
  return proofJson<{ recoveryRequest: PublicRecoveryRequest }>(
    `/api/proof/identities/${encodeURIComponent(identityId)}/recovery/${encodeURIComponent(requestId)}/object`,
    {
      method: 'POST',
      headers: authHeader(token),
      body: JSON.stringify({ stepUpToken: stepUp.stepUpToken, reason }),
    },
  )
}

export async function publishIncidentNoticeWithStepUp(
  token: string,
  identityId: string,
  title: string,
  description: string,
) {
  const stepUp = await performStepUp(token, identityId, 'incident_publish')
  return proofJson<{ event: PublicProofEvent }>(
    `/api/proof/identities/${encodeURIComponent(identityId)}/incidents`,
    {
      method: 'POST',
      headers: authHeader(token),
      body: JSON.stringify({ stepUpToken: stepUp.stepUpToken, title, description }),
    },
  )
}

export async function downloadIdentityExportZip(token: string, identityId: string, handle: string): Promise<void> {
  const res = await fetch(`${API_URL}/api/proof/identities/${encodeURIComponent(identityId)}/export.zip`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error((data as { message?: string }).message || `Export failed (HTTP ${res.status})`)
  }
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `virvi-proof-${handle}-export.zip`
  a.click()
  URL.revokeObjectURL(url)
}

// ── Duress Protection / Silent Alarm ────────────────────────────────────────

export function fetchDuressConfig(
  token: string,
  identityId: string,
): Promise<{ duress: DuressConfigDto }> {
  return proofJson(`/api/proof/identities/${encodeURIComponent(identityId)}/duress`, {
    headers: authHeader(token),
  })
}

export async function updateDuressConfigWithStepUp(
  token: string,
  identityId: string,
  input: {
    enabled?: boolean
    duressCredentialId?: string | null
    secretPhrase?: string | null
    emergencyContacts?: DuressEmergencyContact[]
    notifyGuardians?: boolean
    webhookUrl?: string | null
    customInstructions?: string | null
    includeLocation?: boolean
    softLockOnTrigger?: boolean
  },
): Promise<{ duress: DuressConfigDto }> {
  const stepUp = await performStepUp(token, identityId, 'duress_update')
  return proofJson(`/api/proof/identities/${encodeURIComponent(identityId)}/duress`, {
    method: 'PUT',
    headers: authHeader(token),
    body: JSON.stringify({ stepUpToken: stepUp.stepUpToken, ...input }),
  })
}

export async function sendDuressTestDrill(
  token: string,
  identityId: string,
): Promise<{ ok: true; emailsSent: number; webhookSent: boolean; guardiansNotified: number }> {
  const clientGeo = await getPreAuthorizedGpsSilently()
  return proofJson(`/api/proof/identities/${encodeURIComponent(identityId)}/duress/test`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify(clientGeo ? { clientGeo } : {}),
  })
}

export async function disarmDuressWithStepUp(
  token: string,
  identityId: string,
  sendAllClear = true,
): Promise<{ ok: true; resolvedCount: number; allClearEmailsSent: number; allClearWebhookSent: boolean }> {
  const stepUp = await performStepUp(token, identityId, 'duress_disarm')
  return proofJson(`/api/proof/identities/${encodeURIComponent(identityId)}/duress/disarm`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({ stepUpToken: stepUp.stepUpToken, sendAllClear }),
  })
}

// ── 24-Word Hybrid Recovery Phrase (v3) & Backup Test Drill ──────────────────

export async function registerMnemonicRecoveryPhraseWithStepUp(
  token: string,
  identity: ManagedProofIdentity,
  mnemonic: string,
  label: string,
): Promise<{ recoveryMethod: PublicRecoveryMethod; event: PublicProofEvent; keyFingerprint: string }> {
  if (!isValidRecoveryMnemonic(mnemonic)) {
    throw new Error('Recovery phrase must be a valid 24-word BIP-39 phrase.')
  }
  const first = await performStepUp(token, identity.id, 'recovery_method_add')
  const started = await proofJson<{
    ceremonyId: string
    challenge: string
    envelope: Record<string, unknown>
    expiresAt: string
  }>(`/api/proof/identities/${encodeURIComponent(identity.id)}/recovery-methods/start`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({ stepUpToken: first.stepUpToken }),
  })

  const signed = await signRecoveryEnvelopeWithMnemonic(mnemonic, started.envelope)

  let secondStepUpToken: string | undefined
  if (identity.policy?.requireMultiFactorForPolicyChanges) {
    const second = await performStepUp(
      token,
      identity.id,
      'recovery_method_add',
      undefined,
      'credential',
      first.credentialId,
    )
    secondStepUpToken = second.stepUpToken
  }

  const res = await proofJson<{ recoveryMethod: PublicRecoveryMethod; event: PublicProofEvent }>(
    `/api/proof/identities/${encodeURIComponent(identity.id)}/recovery-methods/complete`,
    {
      method: 'POST',
      headers: authHeader(token),
      body: JSON.stringify({
        ceremonyId: started.ceremonyId,
        stepUpToken: first.stepUpToken,
        ...(secondStepUpToken ? { secondStepUpToken } : {}),
        label,
        algorithm: 'Ed25519',
        publicKeyJwk: signed.material.publicKeyJwk,
        signature: signed.signature,
        pqAlgorithm: 'ML-DSA-87',
        pqPublicKey: signed.material.pqPublicKey,
        pqSignature: signed.pqSignature,
      }),
    },
  )

  return {
    recoveryMethod: res.recoveryMethod,
    event: res.event,
    keyFingerprint: signed.material.keyFingerprint,
  }
}

/**
 * Local-only Backup Test Drill: verifies a 24-word recovery phrase OR a JSON recovery kit file
 * against the identity's active registered recovery methods without sending secrets anywhere
 * or starting a hold window.
 */
export async function verifyRecoveryBackupLocally(
  inputText: string,
  methods: readonly PublicRecoveryMethod[],
): Promise<{
  ok: boolean
  matchedMethod?: PublicRecoveryMethod
  derivedFingerprint?: string
  message: string
}> {
  const trimmed = inputText.trim()
  if (!trimmed) {
    return { ok: false, message: 'Paste your 24-word recovery phrase or upload your JSON recovery kit first.' }
  }
  const active = methods.filter((m) => m.status === 'active')
  if (active.length === 0) {
    return { ok: false, message: 'No active recovery methods are registered on this identity.' }
  }

  if (trimmed.startsWith('{')) {
    try {
      const kit = JSON.parse(trimmed) as Partial<OfflineRecoveryKitFile>
      if (!kit.publicKeyJwk || !kit.algorithm) {
        return { ok: false, message: 'JSON file is missing publicKeyJwk or algorithm.' }
      }
      const computedFp = await sha384Hex(
        canonicalJson({
          algorithm: kit.algorithm,
          publicKeyJwk: kit.publicKeyJwk,
          ...(kit.pqAlgorithm && kit.pqPublicKey
            ? { pqAlgorithm: kit.pqAlgorithm, pqPublicKey: kit.pqPublicKey }
            : {}),
        }),
      )
      const matched = active.find((m) => m.keyFingerprint.toLowerCase() === computedFp.toLowerCase())
      if (!matched) {
        return {
          ok: false,
          derivedFingerprint: computedFp,
          message: 'That JSON recovery kit does not match any active recovery method on this identity.',
        }
      }
      return {
        ok: true,
        matchedMethod: matched,
        derivedFingerprint: computedFp,
        message: `Backup verified! Matches "${matched.label}" (checked 100% locally — no hold started).`,
      }
    } catch {
      return { ok: false, message: 'Could not parse JSON recovery kit.' }
    }
  }

  if (!isValidRecoveryMnemonic(trimmed)) {
    return { ok: false, message: 'That does not look like a valid 24-word BIP-39 recovery phrase.' }
  }
  const derived = await derivePublicRecoveryFromMnemonic(trimmed)
  const matched = active.find((m) => m.keyFingerprint.toLowerCase() === derived.keyFingerprint.toLowerCase())
  if (!matched) {
    return {
      ok: false,
      derivedFingerprint: derived.keyFingerprint,
      message: 'Valid 24-word phrase, but it does not match any active recovery method registered on this identity.',
    }
  }
  return {
    ok: true,
    matchedMethod: matched,
    derivedFingerprint: derived.keyFingerprint,
    message: `Backup verified! Your 24-word phrase matches "${matched.label}" (Ed25519 + ML-DSA-87, checked 100% locally).`,
  }
}

// ── Unauthenticated Total-Lockout Recovery (/proof/recover/) ─────────────────

export interface PublicRecoveryStatusResponse {
  identityUrn: string
  handle: string
  genesisFingerprint: string
  recoveryMethodId: string
  algorithm: string
  pqAlgorithm: string | null
  label: string
  recoveryRequest: (PublicRecoveryRequest & { challengeNonce: string }) | null
}

async function resolvePublicRecoveryFingerprint(secretInput: { mnemonic?: string; kit?: OfflineRecoveryKitFile }) {
  if (secretInput.mnemonic) {
    const derived = await derivePublicRecoveryFromMnemonic(secretInput.mnemonic)
    return { keyFingerprint: derived.keyFingerprint, isMnemonic: true as const }
  }
  if (secretInput.kit) {
    const fp = await sha384Hex(
      canonicalJson({
        algorithm: secretInput.kit.algorithm,
        publicKeyJwk: secretInput.kit.publicKeyJwk,
        ...(secretInput.kit.pqAlgorithm && secretInput.kit.pqPublicKey
          ? { pqAlgorithm: secretInput.kit.pqAlgorithm, pqPublicKey: secretInput.kit.pqPublicKey }
          : {}),
      }),
    )
    return { keyFingerprint: fp, isMnemonic: false as const }
  }
  throw new Error('Provide either a 24-word recovery phrase or a JSON recovery kit.')
}

async function signPublicRecoveryEnvelope(
  secretInput: { mnemonic?: string; kit?: OfflineRecoveryKitFile },
  envelope: Record<string, unknown>,
): Promise<{ signature: string; pqSignature?: string }> {
  if (secretInput.mnemonic) {
    const signed = await signRecoveryEnvelopeWithMnemonic(secretInput.mnemonic, envelope)
    return { signature: signed.signature, pqSignature: signed.pqSignature }
  }
  if (secretInput.kit) {
    const signature = await signRecoveryEnvelopeLocally(
      secretInput.kit.algorithm,
      secretInput.kit.privateKeyJwk,
      envelope,
    )
    let pqSignature: string | undefined
    if (secretInput.kit.pqAlgorithm && secretInput.kit.pqSeed) {
      const seedBytes = Uint8Array.from(
        atob(secretInput.kit.pqSeed.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(secretInput.kit.pqSeed.length / 4) * 4, '=')),
        (c) => c.charCodeAt(0),
      )
      const pqKp = await generatePqKeyPair(secretInput.kit.pqAlgorithm as AllowedPqAlgorithm, seedBytes)
      try {
        pqSignature = bytesToBase64Url(
          signPqBytes(
            secretInput.kit.pqAlgorithm as AllowedPqAlgorithm,
            utf8Encode(canonicalJson(envelope)),
            pqKp.secretKey,
            PROOF_V2_RECOVERY_DOMAIN,
          ),
        )
      } finally {
        zeroizeBytes(seedBytes)
        zeroizeBytes(pqKp.seed)
        zeroizeBytes(pqKp.secretKey)
      }
    }
    return { signature, pqSignature }
  }
  throw new Error('Provide either a 24-word recovery phrase or a JSON recovery kit.')
}

export async function checkPublicRecoveryStatus(
  handle: string,
  secretInput: { mnemonic?: string; kit?: OfflineRecoveryKitFile },
): Promise<PublicRecoveryStatusResponse> {
  const { keyFingerprint } = await resolvePublicRecoveryFingerprint(secretInput)
  return proofJson<PublicRecoveryStatusResponse>('/api/proof/recovery/public/status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ handle, keyFingerprint }),
  })
}

export async function initiatePublicLockoutRecovery(
  handle: string,
  secretInput: { mnemonic?: string; kit?: OfflineRecoveryKitFile },
  reason: string,
): Promise<{ recoveryRequest: PublicRecoveryRequest; event: PublicProofEvent }> {
  const { keyFingerprint } = await resolvePublicRecoveryFingerprint(secretInput)
  const challenge = await proofJson<{
    ceremonyId: string
    recoveryMethodId: string
    algorithm: string
    pqAlgorithm: string | null
    challenge: string
    identityUrn: string
    genesisFingerprint: string
  }>('/api/proof/recovery/public/challenge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ handle, keyFingerprint }),
  })

  const cleanReason = reason.trim() || 'Lost access to all passkey devices'
  const envelope = {
    domain: 'virvi-proof:recovery:v1',
    action: 'initiate_recovery',
    identityUrn: challenge.identityUrn,
    genesisFingerprint: challenge.genesisFingerprint,
    challenge: challenge.challenge,
    recoveryMethodId: challenge.recoveryMethodId,
    reason: cleanReason,
  }
  const { signature, pqSignature } = await signPublicRecoveryEnvelope(secretInput, envelope)
  return proofJson<{ recoveryRequest: PublicRecoveryRequest; event: PublicProofEvent }>(
    '/api/proof/recovery/public/initiate',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ceremonyId: challenge.ceremonyId,
        signature,
        ...(pqSignature ? { pqSignature } : {}),
        reason: cleanReason,
      }),
    },
  )
}

export async function completePublicLockoutRecovery(
  status: PublicRecoveryStatusResponse,
  secretInput: { mnemonic?: string; kit?: OfflineRecoveryKitFile },
  newDeviceLabel: string,
): Promise<{
  credential: PublicProofCredential
  recoveryRequest: PublicRecoveryRequest
  session?: {
    user: { id: string; displayName: string; email: string | null; role: string }
    accessToken: string
    refreshToken: string
  }
}> {
  if (!status.recoveryRequest) {
    throw new Error('No pending recovery request found.')
  }
  const envelope = {
    domain: 'virvi-proof:recovery:v1',
    action: 'complete_recovery',
    identityUrn: status.identityUrn,
    genesisFingerprint: status.genesisFingerprint,
    challenge: status.recoveryRequest.challengeNonce,
    recoveryMethodId: status.recoveryMethodId,
    recoveryRequestId: status.recoveryRequest.id,
  }
  const { signature, pqSignature } = await signPublicRecoveryEnvelope(secretInput, envelope)
  const started = await proofJson<{
    ceremonyId: string
    options: PublicKeyCredentialCreationOptionsJSON
  }>(`/api/proof/recovery/public/${encodeURIComponent(status.recoveryRequest.id)}/complete/options`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      signature,
      ...(pqSignature ? { pqSignature } : {}),
      label: newDeviceLabel.trim() || 'Recovered Passkey Device',
    }),
  })
  const registration = await startRegistration({ optionsJSON: started.options })
  return proofJson(`/api/proof/recovery/public/${encodeURIComponent(status.recoveryRequest.id)}/complete/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ceremonyId: started.ceremonyId,
      response: registration,
    }),
  })
}

// ── Local PQ Signing Bridge (for Agent Delegations & Guardians) ──────────────

async function unlockPqKeyAndRun<T>(params: {
  token: string
  identity: ManagedProofIdentity
  pqCredentialId?: string
  pqPassphrase?: string
  run: (signer: {
    credentialId: string
    algorithm: AllowedPqAlgorithm
    keyFingerprint: string
    publicKeyBase64Url: string
    secretKey: Uint8Array
  }) => Promise<T>
}): Promise<T> {
  const pqCreds = (params.identity.credentials ?? []).filter(
    (c) => c.status === 'active' && c.kind === 'pq_mldsa',
  )
  const pqCred = params.pqCredentialId
    ? pqCreds.find((c) => c.id === params.pqCredentialId)
    : pqCreds[0]
  if (!pqCred) {
    throw new Error('Enroll a Post-Quantum (ML-DSA) key on this identity first to sign grants and guardian commitments.')
  }
  const algo = pqCred.algorithm as AllowedPqAlgorithm
  const vault = await resolveVaultForPqCredential({
    token: params.token,
    identityId: params.identity.id,
    pqCredential: {
      id: pqCred.id,
      reference: pqCred.reference,
      label: pqCred.label,
      algorithm: algo,
      keyFingerprint: pqCred.keyFingerprint,
      hasEncryptedSeedVault: Boolean(pqCred.hasEncryptedSeedVault),
    },
  })

  let seed: Uint8Array
  if (vault.kdf === 'webauthn-prf-hkdf-sha384') {
    const challengeBytes = new Uint8Array(32)
    globalThis.crypto.getRandomValues(challengeBytes)
    const baseOpts: PublicKeyCredentialRequestOptionsJSON = {
      challenge: bytesToBase64Url(challengeBytes),
      rpId: typeof window !== 'undefined' ? window.location.hostname : 'virvi.io',
      userVerification: 'required',
      timeout: 60_000,
      ...(vault.wrappingCredentialId
        ? { allowCredentials: [{ id: vault.wrappingCredentialId, type: 'public-key' }] }
        : {}),
    }
    const reqOpts = withPrfEvalExtension(baseOpts, vault.salt, vault.wrappingCredentialId)
    const assertion = await startAuthentication({ optionsJSON: reqOpts })
    const prfOutput = extractPrfOutputFromAssertion(assertion)
    if (!prfOutput) {
      throw new Error('Authenticator did not return PRF output. Try using a passphrase-protected Post-Quantum key.')
    }
    try {
      seed = await unwrapSeedWithPrf(vault, prfOutput)
    } finally {
      zeroizeBytes(prfOutput)
    }
  } else {
    if (!params.pqPassphrase) {
      throw new Error('Enter your Post-Quantum vault passphrase to sign.')
    }
    seed = await unwrapSeedWithPassphrase(vault, params.pqPassphrase)
  }

  return withEphemeralPqKeyPair(algo, seed, async (kp) => {
    if (kp.keyFingerprint.toLowerCase() !== pqCred.keyFingerprint.toLowerCase()) {
      throw new Error('Unwrapped Post-Quantum seed does not match registered key fingerprint.')
    }
    return params.run({
      credentialId: pqCred.reference,
      algorithm: algo,
      keyFingerprint: kp.keyFingerprint,
      publicKeyBase64Url: kp.publicKeyRaw,
      secretKey: kp.secretKey,
    })
  })
}

// ── Delegated AI Agent Identities (LIV-274) ──────────────────────────────────

export interface ManagedAgentDelegation {
  id: string
  delegationId: string
  identityId: string
  delegateLabel: string
  delegateAlgorithm: string
  delegatePublicKey: string
  delegateKeyFingerprint: string
  scopes: AgentDelegationScope[]
  audience: string
  grantHash: string
  grantArtifact: AgentDelegationGrant
  status: 'active' | 'revoked'
  showPublicly: boolean
  notBefore: string
  expiresAt: string
  revokedAt: string | null
  revokeReason: string | null
  createdAt: string
}

export function listAgentDelegations(
  token: string,
  identityId: string,
): Promise<{ delegations: ManagedAgentDelegation[] }> {
  return proofJson(`/api/proof/identities/${encodeURIComponent(identityId)}/delegations`, {
    headers: authHeader(token),
  })
}

export async function createAgentDelegation(params: {
  token: string
  identity: ManagedProofIdentity
  delegateLabel: string
  scopes: AgentDelegationScope[]
  audience: string
  ttlDays: number
  delegateAlgorithm: AgentDelegateAlgorithm
  existingDelegatePublicKey?: string
  showPublicly: boolean
  pqCredentialId?: string
  pqPassphrase?: string
}): Promise<{
  delegation: ManagedAgentDelegation
  bundleJson?: {
    format: 'virvi-agent-delegation-bundle-v1'
    warning: string
    grant: AgentDelegationGrant
    delegateAlgorithm: AgentDelegateAlgorithm
    delegatePrivateKey: string
  }
}> {
  let delegatePublicKey = params.existingDelegatePublicKey?.trim() ?? ''
  let delegatePrivateKey: string | undefined

  if (!delegatePublicKey) {
    if (params.delegateAlgorithm === 'Ed25519') {
      const priv = new Uint8Array(32)
      globalThis.crypto.getRandomValues(priv)
      const pub = ed25519.getPublicKey(priv)
      delegatePublicKey = bytesToBase64Url(pub)
      delegatePrivateKey = bytesToBase64Url(priv)
      zeroizeBytes(priv)
    } else {
      const kp = await generatePqKeyPair(params.delegateAlgorithm)
      delegatePublicKey = kp.publicKeyRaw
      delegatePrivateKey = bytesToBase64Url(kp.seed)
      zeroizeBytes(kp.seed)
      zeroizeBytes(kp.secretKey)
    }
  }

  const delegateKeyFingerprint = await computeDelegateKeyFingerprint(params.delegateAlgorithm, delegatePublicKey)
  const nowSec = Math.floor(Date.now() / 1000)
  const clampedDays = Math.max(1, Math.min(90, Math.round(params.ttlDays)))
  const delegationId = `del_${globalThis.crypto.randomUUID().replace(/-/g, '')}`
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://virvi.io'

  const grant = await unlockPqKeyAndRun({
    token: params.token,
    identity: params.identity,
    pqCredentialId: params.pqCredentialId,
    pqPassphrase: params.pqPassphrase,
    run: async (signer) =>
      signAgentDelegationGrant(
        {
          version: 1,
          kind: 'agent_delegation_grant',
          delegationId,
          issuerIdentity: params.identity.urn,
          issuerHandle: params.identity.handle,
          delegateLabel: params.delegateLabel.trim(),
          delegateAlgorithm: params.delegateAlgorithm,
          delegatePublicKey,
          delegateKeyFingerprint,
          scopes: params.scopes,
          audience: params.audience.trim() || '*',
          issuedAt: nowSec,
          notBefore: nowSec,
          expiresAt: nowSec + clampedDays * 86_400,
          delegable: false,
          revocationHandle: `${origin}/api/proof/delegations/${delegationId}/status`,
        },
        signer,
      ),
  })

  const res = await proofJson<{ delegation: ManagedAgentDelegation }>(
    `/api/proof/identities/${encodeURIComponent(params.identity.id)}/delegations`,
    {
      method: 'POST',
      headers: authHeader(params.token),
      body: JSON.stringify({ grant, showPublicly: params.showPublicly }),
    },
  )

  return {
    delegation: res.delegation,
    ...(delegatePrivateKey
      ? {
          bundleJson: {
            format: 'virvi-agent-delegation-bundle-v1' as const,
            warning:
              'KEEP THIS AGENT KEY SECRET. Virvi never stores delegatePrivateKey. Your AI agent uses this key + grant to sign AgentDelegatedStatement proofs on your behalf.',
            grant,
            delegateAlgorithm: params.delegateAlgorithm,
            delegatePrivateKey,
          },
        }
      : {}),
  }
}

export function setAgentDelegationVisibility(
  token: string,
  identityId: string,
  delegationId: string,
  showPublicly: boolean,
): Promise<{ delegation: ManagedAgentDelegation }> {
  return proofJson(
    `/api/proof/identities/${encodeURIComponent(identityId)}/delegations/${encodeURIComponent(delegationId)}`,
    {
      method: 'PATCH',
      headers: authHeader(token),
      body: JSON.stringify({ showPublicly }),
    },
  )
}

export function revokeAgentDelegation(
  token: string,
  identityId: string,
  delegationId: string,
  reason = 'Owner revoked agent access',
): Promise<{ delegation: ManagedAgentDelegation }> {
  return proofJson(
    `/api/proof/identities/${encodeURIComponent(identityId)}/delegations/${encodeURIComponent(delegationId)}`,
    {
      method: 'DELETE',
      headers: authHeader(token),
      body: JSON.stringify({ reason }),
    },
  )
}

// ── Trusted Guardians Social Recovery (LIV-274) ──────────────────────────────

export interface ActiveGuardianSetDto {
  id: string
  setId: string
  identityId: string
  policyVersion: number
  threshold: number
  minHoldHours: number
  guardianSetHash: string
  commitmentArtifact: GuardianSetCommitment
  status: string
  createdAt: string
}

export interface GuardianDutyDto {
  guardianSetId: string
  setId: string
  guardianSetHash: string
  policyVersion: number
  threshold: number
  minHoldHours: number
  subjectIdentityId: string
  subjectHandle: string
  subjectDisplayName: string
  subjectUrn: string
  subjectGenesisFingerprint: string
  myGuardianIdentityId: string
  myGuardianHandle: string
  myGuardianUrn: string
  pendingApprovalsCount: number
  createdAt: string
}

export function fetchActiveGuardianSet(
  token: string,
  identityId: string,
): Promise<{ guardianSet: ActiveGuardianSetDto | null }> {
  return proofJson(`/api/proof/identities/${encodeURIComponent(identityId)}/guardian-set`, {
    headers: authHeader(token),
  })
}

export function fetchGuardianDuties(token: string): Promise<{ duties: GuardianDutyDto[] }> {
  return proofJson('/api/proof/guardian-duties', {
    headers: authHeader(token),
  })
}

export async function saveGuardianSetSigned(params: {
  token: string
  identity: ManagedProofIdentity
  guardians: GuardianDesignation[]
  threshold: number
  minHoldHours: number
  previousPolicyVersion: number
  pqCredentialId?: string
  pqPassphrase?: string
}): Promise<{ guardianSet: ActiveGuardianSetDto }> {
  const nowSec = Math.floor(Date.now() / 1000)
  const setId = `gset_${globalThis.crypto.randomUUID().replace(/-/g, '')}`
  const commitment = await unlockPqKeyAndRun({
    token: params.token,
    identity: params.identity,
    pqCredentialId: params.pqCredentialId,
    pqPassphrase: params.pqPassphrase,
    run: async (signer) =>
      signGuardianSetCommitment(
        {
          version: 1,
          kind: 'guardian_set_commitment',
          setId,
          subjectIdentity: params.identity.urn,
          subjectGenesisFingerprint: params.identity.genesisFingerprint,
          policyVersion: params.previousPolicyVersion + 1,
          threshold: params.threshold,
          minHoldHours: params.minHoldHours,
          guardians: params.guardians,
          issuedAt: nowSec,
        },
        signer,
      ),
  })

  return proofJson(`/api/proof/identities/${encodeURIComponent(params.identity.id)}/guardian-set`, {
    method: 'POST',
    headers: authHeader(params.token),
    body: JSON.stringify({ commitment }),
  })
}

export async function submitGuardianApprovalSigned(params: {
  token: string
  guardianIdentity: ManagedProofIdentity
  subjectIdentityId: string
  subjectUrn: string
  subjectGenesisFingerprint: string
  guardianSetId: string
  guardianSetHash: string
  recoveryRequestId: string
  challengeNonce: string
  proposedCredential: ProposedRecoveryCredential
  pqCredentialId?: string
  pqPassphrase?: string
}) {
  const nowSec = Math.floor(Date.now() / 1000)
  const approvalId = `gapp_${globalThis.crypto.randomUUID().replace(/-/g, '')}`
  const approval = await unlockPqKeyAndRun({
    token: params.token,
    identity: params.guardianIdentity,
    pqCredentialId: params.pqCredentialId,
    pqPassphrase: params.pqPassphrase,
    run: async (signer) =>
      signGuardianRecoveryApproval(
        {
          version: 1,
          kind: 'guardian_recovery_approval',
          approvalId,
          recoveryRequestId: params.recoveryRequestId,
          guardianSetId: params.guardianSetId,
          guardianSetHash: params.guardianSetHash,
          subjectIdentity: params.subjectUrn,
          subjectGenesisFingerprint: params.subjectGenesisFingerprint,
          guardianIdentity: params.guardianIdentity.urn,
          guardianGenesisFingerprint: params.guardianIdentity.genesisFingerprint,
          proposedCredential: params.proposedCredential,
          challengeNonce: params.challengeNonce,
          issuedAt: nowSec,
          expiresAt: nowSec + 7 * 86_400,
        },
        signer,
      ),
  })
  return proofJson(
    `/api/proof/identities/${encodeURIComponent(params.subjectIdentityId)}/guardian-recovery/approve`,
    {
      method: 'POST',
      headers: authHeader(params.token),
      body: JSON.stringify({ approval }),
    },
  )
}

export async function submitGuardianObjectionSigned(params: {
  token: string
  subjectIdentity: ManagedProofIdentity
  recoveryRequestId: string
  reason: string
  pqCredentialId?: string
  pqPassphrase?: string
}) {
  const nowSec = Math.floor(Date.now() / 1000)
  const objectionId = `gobj_${globalThis.crypto.randomUUID().replace(/-/g, '')}`
  const objection = await unlockPqKeyAndRun({
    token: params.token,
    identity: params.subjectIdentity,
    pqCredentialId: params.pqCredentialId,
    pqPassphrase: params.pqPassphrase,
    run: async (signer) =>
      signGuardianRecoveryObjection(
        {
          version: 1,
          kind: 'guardian_recovery_objection',
          objectionId,
          recoveryRequestId: params.recoveryRequestId,
          subjectIdentity: params.subjectIdentity.urn,
          reason: params.reason.trim() || 'Unauthorized recovery attempt',
          issuedAt: nowSec,
        },
        signer,
      ),
  })
  return proofJson(
    `/api/proof/identities/${encodeURIComponent(params.subjectIdentity.id)}/guardian-recovery/object`,
    {
      method: 'POST',
      headers: authHeader(params.token),
      body: JSON.stringify({ objection }),
    },
  )
}
