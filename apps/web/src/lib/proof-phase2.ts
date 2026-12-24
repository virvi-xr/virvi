import {
  verifyAgentDelegatedStatement,
  verifyOrgStatement,
  verifyPeerAttestation,
  type AgentDelegatedStatement,
  type AgentStatementVerificationResult,
  type OrgStatementVerificationResult,
  type PeerAttestationVerificationResult,
  type PublicKeyManifestV1,
} from '@virvixr/proof-verify'
import { API_URL } from './config'
import { fetchPublicManifest } from './proof'

export type Phase2ArtifactKind =
  | 'agent_delegated_statement'
  | 'peer_attestation'
  | 'org_signed_statement'
  | null

export interface PublicReceivedAttestation {
  id: string
  attestationId: string
  attesterIdentity?: string
  attesterHandle?: string
  attesterDisplayName?: string
  subjectIdentityUrn: string
  subjectGenesisFingerprint: string
  category: string
  statement: string
  context: string | null
  contentSha256: string | null
  attestationHash: string
  attestationArtifact: Record<string, unknown>
  status: 'active' | 'revoked' | 'expired'
  issuedAt: string
  expiresAt: string | null
}

export interface PublicProfileAttestationsResponse {
  subjectIdentity: string
  subjectHandle: string
  subjectGenesisFingerprint: string
  isReputationScore: false
  attestations: PublicReceivedAttestation[]
}

export interface DelegationLiveStatus {
  delegationId: string
  status: 'active' | 'revoked' | 'expired'
  revoked: boolean
  revokedAt: string | null
}

export interface AttestationLiveStatus {
  attestationId: string
  status: 'active' | 'revoked' | 'expired'
  revoked: boolean
  revokedAt: string | null
  isReputationScore: false
}

export interface OrgAuthLiveStatus {
  authorizationId: string
  status: 'active' | 'revoked' | 'expired'
  revoked: boolean
  revokedAt: string | null
}

export type Phase2BrowserVerificationOutcome =
  | {
      kind: 'agent_delegated_statement'
      result: AgentStatementVerificationResult
      statementText: string | null
      issuerHandle: string | null
      registryFreshness: 'live' | 'offline_manifest' | 'unrecognized_identity'
      serverStatus: DelegationLiveStatus | null
      checkedAt: string
    }
  | {
      kind: 'peer_attestation'
      result: PeerAttestationVerificationResult
      registryFreshness: 'live' | 'offline_manifest' | 'unrecognized_identity'
      serverStatus: AttestationLiveStatus | null
      checkedAt: string
    }
  | {
      kind: 'org_signed_statement'
      result: OrgStatementVerificationResult
      registryFreshness: 'live' | 'offline_manifest' | 'unrecognized_identity'
      serverStatus: OrgAuthLiveStatus | null
      checkedAt: string
    }

export function detectPhase2ArtifactKind(rawJson: string): Phase2ArtifactKind {
  try {
    const parsed = JSON.parse(rawJson) as { kind?: unknown } | null
    if (!parsed || typeof parsed !== 'object') return null
    if (parsed.kind === 'agent_delegated_statement') return 'agent_delegated_statement'
    if (parsed.kind === 'peer_attestation') return 'peer_attestation'
    if (parsed.kind === 'org_signed_statement') return 'org_signed_statement'
    return null
  } catch {
    return null
  }
}

export async function fetchPublicProfileAttestations(
  handleOrUrn: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PublicProfileAttestationsResponse | null> {
  try {
    const res = await fetchImpl(
      `${API_URL}/api/proof/profiles/${encodeURIComponent(handleOrUrn)}/attestations`,
      { cache: 'no-store' },
    )
    if (!res.ok) return null
    return (await res.json()) as PublicProfileAttestationsResponse
  } catch {
    return null
  }
}

export async function fetchPublicDelegationStatus(
  delegationId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<DelegationLiveStatus | null> {
  try {
    const res = await fetchImpl(`${API_URL}/api/proof/delegations/${encodeURIComponent(delegationId)}/status`, {
      cache: 'no-store',
    })
    if (!res.ok) return null
    return (await res.json()) as DelegationLiveStatus
  } catch {
    return null
  }
}

export async function fetchPublicAttestationStatus(
  attestationId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<AttestationLiveStatus | null> {
  try {
    const res = await fetchImpl(`${API_URL}/api/proof/attestations/${encodeURIComponent(attestationId)}/status`, {
      cache: 'no-store',
    })
    if (!res.ok) return null
    return (await res.json()) as AttestationLiveStatus
  } catch {
    return null
  }
}

export async function fetchPublicOrgAuthStatus(
  authorizationId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OrgAuthLiveStatus | null> {
  try {
    const res = await fetchImpl(
      `${API_URL}/api/proof/org/authorizations/${encodeURIComponent(authorizationId)}/status`,
      { cache: 'no-store' },
    )
    if (!res.ok) return null
    return (await res.json()) as OrgAuthLiveStatus
  } catch {
    return null
  }
}

export interface VerifyPhase2BrowserOptions {
  offlineManifest?: PublicKeyManifestV1
  subjectOfflineManifest?: PublicKeyManifestV1
  memberOfflineManifest?: PublicKeyManifestV1
  expectedAudience?: string
  nowSeconds?: number
  fetchManifest?: (handleOrUrn: string) => Promise<PublicKeyManifestV1>
  fetchDelegationStatus?: (delegationId: string) => Promise<DelegationLiveStatus | null>
  fetchAttestationStatus?: (attestationId: string) => Promise<AttestationLiveStatus | null>
  fetchOrgAuthStatus?: (authorizationId: string) => Promise<OrgAuthLiveStatus | null>
}

export async function verifyPhase2ArtifactInBrowser(
  rawJson: string,
  options: VerifyPhase2BrowserOptions = {},
): Promise<Phase2BrowserVerificationOutcome | null> {
  const kind = detectPhase2ArtifactKind(rawJson)
  if (!kind) return null

  const parsed = JSON.parse(rawJson) as Record<string, unknown>
  const checkedAt = new Date().toISOString()
  const manifestLoader = options.fetchManifest ?? fetchPublicManifest

  if (kind === 'agent_delegated_statement') {
    const grant = parsed.grant as Record<string, unknown> | undefined
    const issuerUrn = typeof grant?.issuerIdentity === 'string' ? grant.issuerIdentity : null
    const delegationId = typeof grant?.delegationId === 'string' ? grant.delegationId : null

    let manifest: PublicKeyManifestV1 | undefined = options.offlineManifest
    let registryFreshness: 'live' | 'offline_manifest' | 'unrecognized_identity' = options.offlineManifest
      ? 'offline_manifest'
      : 'unrecognized_identity'
    let serverStatus: DelegationLiveStatus | null = null

    if (!options.offlineManifest && issuerUrn) {
      try {
        manifest = await manifestLoader(issuerUrn)
        registryFreshness = 'live'
      } catch {
        manifest = undefined
        registryFreshness = 'unrecognized_identity'
      }
      if (delegationId) {
        serverStatus = await (options.fetchDelegationStatus ?? fetchPublicDelegationStatus)(delegationId)
      }
    }

    const revokedDelegationIds = serverStatus?.revoked && delegationId ? [delegationId] : undefined
    const result = await verifyAgentDelegatedStatement(parsed as unknown as AgentDelegatedStatement, {
      manifest,
      expectedAudience: options.expectedAudience || undefined,
      revokedDelegationIds,
      nowSeconds: options.nowSeconds,
    })

    return {
      kind: 'agent_delegated_statement',
      result,
      statementText: typeof parsed.statement === 'string' ? parsed.statement : null,
      issuerHandle:
        (typeof grant?.issuerHandle === 'string' && grant.issuerHandle.trim()) ||
        manifest?.identity?.handle ||
        null,
      registryFreshness,
      serverStatus,
      checkedAt,
    }
  }

  if (kind === 'org_signed_statement') {
    const auth = parsed.authorization as Record<string, unknown> | undefined
    const orgUrn = typeof auth?.orgIdentity === 'string' ? auth.orgIdentity : null
    const memberUrn = typeof auth?.memberIdentity === 'string' ? auth.memberIdentity : null
    const authorizationId = typeof auth?.authorizationId === 'string' ? auth.authorizationId : null

    let orgManifest: PublicKeyManifestV1 | undefined = options.offlineManifest
    let memberManifest: PublicKeyManifestV1 | undefined = options.memberOfflineManifest
    let registryFreshness: 'live' | 'offline_manifest' | 'unrecognized_identity' = options.offlineManifest
      ? 'offline_manifest'
      : 'unrecognized_identity'
    let serverStatus: OrgAuthLiveStatus | null = null

    if (!options.offlineManifest) {
      let loadedAny = false
      if (orgUrn) {
        try {
          orgManifest = await manifestLoader(orgUrn)
          loadedAny = true
        } catch {
          orgManifest = undefined
        }
      }
      if (memberUrn && !memberManifest) {
        try {
          memberManifest = await manifestLoader(memberUrn)
          loadedAny = true
        } catch {
          memberManifest = undefined
        }
      }
      if (authorizationId) {
        serverStatus = await (options.fetchOrgAuthStatus ?? fetchPublicOrgAuthStatus)(authorizationId)
      }
      registryFreshness = loadedAny ? 'live' : 'unrecognized_identity'
    }

    const revokedAuthorizationIds = serverStatus?.revoked && authorizationId ? [authorizationId] : undefined
    const result = await verifyOrgStatement(parsed, {
      orgManifest,
      memberManifest,
      expectedAudience: options.expectedAudience || undefined,
      revokedAuthorizationIds,
      nowSeconds: options.nowSeconds,
    })

    return {
      kind: 'org_signed_statement',
      result,
      registryFreshness,
      serverStatus,
      checkedAt,
    }
  }

  // kind === 'peer_attestation'
  const attesterUrn = typeof parsed.attesterIdentity === 'string' ? parsed.attesterIdentity : null
  const subjectUrn = typeof parsed.subjectIdentity === 'string' ? parsed.subjectIdentity : null
  const attestationId = typeof parsed.attestationId === 'string' ? parsed.attestationId : null

  let attesterManifest: PublicKeyManifestV1 | undefined = options.offlineManifest
  let subjectManifest: PublicKeyManifestV1 | undefined = options.subjectOfflineManifest
  let registryFreshness: 'live' | 'offline_manifest' | 'unrecognized_identity' = options.offlineManifest
    ? 'offline_manifest'
    : 'unrecognized_identity'
  let serverStatus: AttestationLiveStatus | null = null

  if (!options.offlineManifest && attesterUrn) {
    try {
      attesterManifest = await manifestLoader(attesterUrn)
      registryFreshness = 'live'
    } catch {
      attesterManifest = undefined
      registryFreshness = 'unrecognized_identity'
    }
    if (subjectUrn && !subjectManifest) {
      try {
        subjectManifest = await manifestLoader(subjectUrn)
      } catch {
        subjectManifest = undefined
      }
    }
    if (attestationId) {
      serverStatus = await (options.fetchAttestationStatus ?? fetchPublicAttestationStatus)(attestationId)
    }
  }

  const revokedAttestationIds = serverStatus?.revoked && attestationId ? [attestationId] : undefined
  const result = await verifyPeerAttestation(parsed, {
    attesterManifest,
    subjectManifest,
    revokedAttestationIds,
    nowSeconds: options.nowSeconds,
  })

  return {
    kind: 'peer_attestation',
    result,
    registryFreshness,
    serverStatus,
    checkedAt,
  }
}
