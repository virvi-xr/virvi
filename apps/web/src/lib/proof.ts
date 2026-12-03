'use client'

import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser'
import type { PublicKeyManifestV1, VirviProofV1 } from '@virvixr/proof-verify'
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
  createdAt: string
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
    genesisFingerprint: string
    shortGenesisFingerprint: string
    status: 'active' | 'locked' | 'retired'
    createdAt: string
  }
  continuity: {
    hashAlgorithm: string
    eventCount: number
    chainValid: boolean
    brokenAtSeq: number | null
    activeCredentialCount: number
    deviceBoundCredentialCount: number
    syncedCredentialCount: number
    revokedCredentialCount: number
    incidentCount?: number
    disputedBindingCount?: number
    compromisedBindingCount?: number
  }
  credentials: PublicProofCredential[]
  bindings?: PublicProofBinding[]
  continuityLog: PublicProofEvent[]
  manifestUrl: string
}

export interface ManagedProofIdentity {
  id: string
  urn: string
  handle: string
  displayName: string
  bio: string
  avatarUrl: string | null
  genesisFingerprint: string
  shortGenesisFingerprint: string
  status: 'active' | 'locked' | 'retired'
  createdAt: string
  updatedAt: string
  credentials: PublicProofCredential[]
  bindings?: PublicProofBinding[]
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

export async function createIdentityWithWebAuthn(
  token: string,
  input: { handle: string; displayName: string; bio?: string; credentialLabel?: string },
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
    | 'binding_compromise',
  targetId?: string,
  targetKind: 'credential' | 'binding' = 'credential',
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

export function completeExternalBinding(
  token: string,
  identityId: string,
  input: { ceremonyId: string; stepUpToken: string; signature?: string; message?: string; proofUrl?: string },
): Promise<{ binding: PublicProofBinding; event: PublicProofEvent; disputed: boolean }> {
  return proofJson(`/api/proof/identities/${encodeURIComponent(identityId)}/bindings/complete`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify(input),
  })
}

export async function revokeBindingWithStepUp(
  token: string,
  identityId: string,
  bindingId: string,
  reason: string,
) {
  const stepUp = await performStepUp(token, identityId, 'binding_revoke', bindingId, 'binding')
  return proofJson(`/api/proof/identities/${encodeURIComponent(identityId)}/bindings/${encodeURIComponent(bindingId)}/revoke`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({ stepUpToken: stepUp.stepUpToken, reason }),
  })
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
) {
  const stepUp = await performStepUp(token, identityId, 'credential_enroll')

  const started = await proofJson<{
    ceremonyId: string
    options: PublicKeyCredentialCreationOptionsJSON
  }>(`/api/proof/identities/${encodeURIComponent(identityId)}/credentials/enroll/options`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({ stepUpToken: stepUp.stepUpToken, label }),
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
) {
  const stepUp = await performStepUp(token, identityId, 'credential_revoke', credentialId)

  return proofJson<{ credential: PublicProofCredential; event: PublicProofEvent }>(
    `/api/proof/identities/${encodeURIComponent(identityId)}/credentials/${encodeURIComponent(credentialId)}/revoke`,
    {
      method: 'POST',
      headers: authHeader(token),
      body: JSON.stringify({ stepUpToken: stepUp.stepUpToken, reason }),
    },
  )
}

export async function updateIdentityProfileWithStepUp(
  token: string,
  identityId: string,
  updates: { displayName: string; bio: string },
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
