'use client'

import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser'
import { bytesToBase64Url, canonicalJson, type PublicKeyManifestV1, type VirviProofV1 } from '@virvixr/proof-verify'
import { API_URL } from './config'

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
  revokedByCredentialId: string | null
  archivedAt?: string | null
  createdAt: string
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
  createdAt: string
}

export interface IdentitySecurityPolicy {
  requireMultiFactorForPolicyChanges: boolean
  requireMultiFactorForHighAssurance: boolean
  recoveryHoldHours: number
  notifyOnSecurityEvents: boolean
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
  activeRecoveryMethodCount: number
  deviceBoundCredentialCount: number
  syncedCredentialCount: number
  hasDeviceBoundKey: boolean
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
  format: 'virvi-proof-offline-recovery-kit-v1'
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
    deviceBoundCredentialCount: number
    syncedCredentialCount: number
    independentFactorCount?: number
    hasOfflineRecoveryKit?: boolean
    revokedCredentialCount: number
    incidentCount?: number
    disputedBindingCount?: number
    compromisedBindingCount?: number
  }
  credentials: PublicProofCredential[]
  bindings?: PublicProofBinding[]
  recoveryMethods?: PublicRecoveryMethod[]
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

export interface LiveChallengeData {
  challengeCode: string
  status: 'pending' | 'fulfilled' | 'expired'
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
  proof?: VirviProofV1 | null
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

export function fetchProofArtifactByShortCode(shortCode: string): Promise<{
  shortCode: string
  mode: 'quick' | 'live'
  proof: VirviProofV1
  createdAt: string
  retainUntil: string
}> {
  return proofJson(`/api/proof/artifacts/${encodeURIComponent(shortCode)}`)
}

export function createLiveChallenge(input: {
  target: string
  purpose?: string
  platform?: string
  recipient?: string
  description?: string
  ttlSeconds?: number
}): Promise<LiveChallengeData> {
  return proofJson('/api/proof/challenges', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function fetchLiveChallenge(challengeCode: string): Promise<LiveChallengeData> {
  return proofJson(`/api/proof/challenges/${encodeURIComponent(challengeCode)}`)
}

export async function respondToLiveChallenge(
  token: string,
  challengeCode: string,
): Promise<{
  challengeCode: string
  status: 'fulfilled'
  proof: VirviProofV1
  shortCode: string
  fragmentUrl: string
  verifyUrl: string
}> {
  const started = await proofJson<{
    ceremonyId: string
    options: PublicKeyCredentialRequestOptionsJSON
  }>(`/api/proof/challenges/${encodeURIComponent(challengeCode)}/options`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({}),
  })

  const assertion = await startAuthentication({ optionsJSON: started.options })

  return proofJson(`/api/proof/challenges/${encodeURIComponent(challengeCode)}/respond`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({ ceremonyId: started.ceremonyId, response: assertion }),
  })
}

export function verifyProofWithServer(input: {
  proof: string | VirviProofV1
  expectedChallenge?: string
  expectedIdentity?: string
  expectedRecipient?: string
}): Promise<ServerAssistedVerifyResponse> {
  return proofJson('/api/proof/proofs/verify', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export async function generateQuickProof(
  token: string,
  input: {
    identityId: string
    purpose?: string
    platform?: string
    recipient?: string
    description?: string
    ttlSeconds?: number
    createShortLink?: boolean
  },
): Promise<{
  proof: VirviProofV1
  fragmentUrl: string
  shortCode: string | null
  shareUrl: string | null
  replayNotice: string
}> {
  const started = await proofJson<{
    ceremonyId: string
    options: PublicKeyCredentialRequestOptionsJSON
  }>('/api/proof/quick/options', {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify(input),
  })

  const assertion = await startAuthentication({ optionsJSON: started.options })

  return proofJson('/api/proof/quick/complete', {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({ ceremonyId: started.ceremonyId, response: assertion }),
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

export function listMyIdentities(token: string): Promise<{ identities: ManagedProofIdentity[] }> {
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
  },
) {
  const started = await proofJson<{
    ceremonyId: string
    options: PublicKeyCredentialCreationOptionsJSON
  }>('/api/proof/identities/create/options', {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify(input),
  })

  const attestation = await startRegistration({ optionsJSON: started.options })

  return proofJson<{ identity: ManagedProofIdentity; credential: PublicProofCredential }>(
    '/api/proof/identities/create/verify',
    {
      method: 'POST',
      headers: authHeader(token),
      body: JSON.stringify({ ceremonyId: started.ceremonyId, response: attestation }),
    },
  )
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
    | 'incident_publish',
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
  return `${API_URL}${res.url}`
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

export async function enrollAdditionalCredential(
  token: string,
  identityId: string,
  label: string,
  authenticatorPreference: AuthenticatorPreference = 'security_key',
) {
  const stepUp = await performStepUp(token, identityId, 'credential_enroll')

  const started = await proofJson<{
    ceremonyId: string
    options: PublicKeyCredentialCreationOptionsJSON
  }>(`/api/proof/identities/${encodeURIComponent(identityId)}/credentials/enroll/options`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({ stepUpToken: stepUp.stepUpToken, label, authenticatorPreference }),
  })

  const attestation = await startRegistration({ optionsJSON: started.options })

  return proofJson<{ credential: PublicProofCredential; event: PublicProofEvent }>(
    `/api/proof/identities/${encodeURIComponent(identityId)}/credentials/enroll/verify`,
    {
      method: 'POST',
      headers: authHeader(token),
      body: JSON.stringify({
        ceremonyId: started.ceremonyId,
        stepUpToken: stepUp.stepUpToken,
        response: attestation,
      }),
    },
  )
}

export async function revokeCredentialWithStepUp(
  token: string,
  identityId: string,
  credentialId: string,
  reason: string,
  archive = false,
) {
  const stepUp = await performStepUp(token, identityId, 'credential_revoke', credentialId)

  return proofJson<{ credential: PublicProofCredential; event: PublicProofEvent }>(
    `/api/proof/identities/${encodeURIComponent(identityId)}/credentials/${encodeURIComponent(credentialId)}/revoke`,
    {
      method: 'POST',
      headers: authHeader(token),
      body: JSON.stringify({ stepUpToken: stepUp.stepUpToken, reason, archive }),
    },
  )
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
  // Generate ECDSA P-384 (CNSA 2.0 classical transition floor, universally supported in Web Crypto)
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

  // Sign proof-of-possession locally in browser; private key NEVER leaves browser!
  const signature = await signRecoveryEnvelopeLocally('ES384', privateKeyJwk, started.envelope)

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
        algorithm: 'ES384',
        publicKeyJwk,
        signature,
      }),
    },
  )

  const kitFile: OfflineRecoveryKitFile = {
    format: 'virvi-proof-offline-recovery-kit-v1',
    warning:
      'KEEP THIS FILE OFFLINE AND SECRET. Virvi NEVER stores privateKeyJwk. Anyone holding this file can initiate a time-delayed recovery of your Virvi Proof identity; losing all WebAuthn credentials AND this file permanently ends identity continuity.',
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

  return proofJson<{ recoveryRequest: PublicRecoveryRequest; event: PublicProofEvent }>(
    `/api/proof/identities/${encodeURIComponent(identityId)}/recovery/initiate`,
    {
      method: 'POST',
      headers: authHeader(token),
      body: JSON.stringify({
        ceremonyId: chal.ceremonyId,
        signature,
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
