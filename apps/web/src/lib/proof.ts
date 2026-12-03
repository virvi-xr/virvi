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

export interface PublicProofEvent {
  id: string
  seq: number
  eventType: 'identity_created' | 'credential_enrolled' | 'credential_revoked' | 'profile_updated' | 'incident_notice'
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
  }
  credentials: PublicProofCredential[]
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
  continuityLog: PublicProofEvent[]
  chainIntegrity: { valid: boolean; checkedCount: number; brokenAtSeq: number | null }
}

export interface PinnedIdentity {
  urn: string
  handle: string
  displayName: string
  genesisFingerprint: string
  shortGenesisFingerprint: string
  pinnedAt: string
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
  action: 'credential_enroll' | 'credential_revoke' | 'profile_update',
  targetCredentialId?: string,
): Promise<{ stepUpToken: string; credentialId: string; expiresAt: string }> {
  const started = await proofJson<{
    ceremonyId: string
    options: PublicKeyCredentialRequestOptionsJSON
  }>(`/api/proof/identities/${encodeURIComponent(identityId)}/step-up/options`, {
    method: 'POST',
    headers: authHeader(token),
    body: JSON.stringify({ action, ...(targetCredentialId ? { targetCredentialId } : {}) }),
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
  }
}
