import { describe, expect, it, vi } from 'vitest'
import {
  bytesToBase64Url,
  computeDelegateKeyFingerprint,
  computePqKeyFingerprint,
  generatePqKeyPair,
  signAgentDelegatedStatement,
  signAgentDelegationGrant,
  signOrgMemberAuthorization,
  signOrgStatement,
  signPeerAttestation,
  type PublicKeyManifestV1,
} from '@virvixr/proof-verify'
import { detectPhase2ArtifactKind, verifyPhase2ArtifactInBrowser } from './proof-phase2'

const NOW = 1_796_800_000
const ALICE_URN = 'urn:virvi:identity:11111111-1111-4111-8111-111111111111'
const BOB_URN = 'urn:virvi:identity:22222222-2222-4222-8222-222222222222'
const ALICE_GENESIS = 'a'.repeat(96)
const BOB_GENESIS = 'b'.repeat(96)

async function makeManifestFixture(urn: string, handle: string, genesisFingerprint: string) {
  const kp = await generatePqKeyPair('ML-DSA-65')
  const pubB64 = bytesToBase64Url(kp.publicKey)
  const fp = await computePqKeyFingerprint('ML-DSA-65', pubB64)
  const credentialId = `pq_${handle}_1`
  const manifest: PublicKeyManifestV1 = {
    manifestVersion: 2,
    hashAlgorithm: 'SHA-384',
    issuer: 'https://virvi.io',
    identity: {
      urn,
      handle,
      displayName: handle,
      genesisFingerprint,
      status: 'active',
      createdAt: new Date((NOW - 86_400) * 1000).toISOString(),
    },
    credentials: [
      {
        id: credentialId,
        reference: credentialId,
        label: `${handle} PQ`,
        kind: 'pq_mldsa',
        algorithm: 'ML-DSA-65',
        keyFingerprint: fp,
        publicKeyJwk: null,
        publicKeyRaw: pubB64,
        storageClass: 'device_bound',
        status: 'active',
        isGenesis: true,
        createdAt: new Date((NOW - 86_400) * 1000).toISOString(),
        revokedAt: null,
        revokeReason: null,
      },
    ],
    bindings: [],
    continuityLog: [],
  }
  return { kp, pubB64, fp, credentialId, manifest }
}

describe('proof-phase2 browser verifier helpers (LIV-274)', () => {
  it('classifies Phase 2 artifact kinds cleanly and leaves v1/v2 proofs as null', () => {
    expect(detectPhase2ArtifactKind(JSON.stringify({ version: 1, kind: 'agent_delegated_statement' }))).toBe(
      'agent_delegated_statement',
    )
    expect(detectPhase2ArtifactKind(JSON.stringify({ version: 1, kind: 'peer_attestation' }))).toBe(
      'peer_attestation',
    )
    expect(detectPhase2ArtifactKind(JSON.stringify({ version: 1, kind: 'org_signed_statement' }))).toBe(
      'org_signed_statement',
    )
    expect(detectPhase2ArtifactKind(JSON.stringify({ version: 2, mode: 'live' }))).toBeNull()
    expect(detectPhase2ArtifactKind('{bad json')).toBeNull()
  })

  it('verifies AI agent delegated statements in-browser, checks live revocation, and supports zero-network offline mode', async () => {
    const alice = await makeManifestFixture(ALICE_URN, 'alice', ALICE_GENESIS)
    const delegateKp = await generatePqKeyPair('ML-DSA-65')
    const delegatePub = bytesToBase64Url(delegateKp.publicKey)
    const delegateFp = await computeDelegateKeyFingerprint('ML-DSA-65', delegatePub)

    const grant = await signAgentDelegationGrant(
      {
        version: 1,
        kind: 'agent_delegation_grant',
        delegationId: 'del-web-01',
        issuerIdentity: ALICE_URN,
        issuerHandle: 'alice',
        delegateLabel: 'Virvi Event Helper',
        delegateAlgorithm: 'ML-DSA-65',
        delegatePublicKey: delegatePub,
        delegateKeyFingerprint: delegateFp,
        scopes: ['agent:event-announce'],
        audience: 'https://virvi.io',
        issuedAt: NOW - 10,
        notBefore: NOW - 10,
        expiresAt: NOW + 86_400,
        delegable: false,
        revocationHandle: 'https://virvi.io/api/v1/proof/delegations/del-web-01/status',
      },
      {
        credentialId: alice.credentialId,
        algorithm: 'ML-DSA-65',
        keyFingerprint: alice.fp,
        secretKey: alice.kp.secretKey,
      },
    )

    const statement = await signAgentDelegatedStatement(
      {
        version: 1,
        kind: 'agent_delegated_statement',
        statementId: 'stmt-web-01',
        scope: 'agent:event-announce',
        audience: 'https://virvi.io',
        issuedAt: NOW,
        statement: 'Starting live stream in 5 minutes!',
        grant,
      },
      { algorithm: 'ML-DSA-65', secretKey: delegateKp.secretKey },
    )
    const raw = JSON.stringify(statement)

    // Live active
    const liveOk = await verifyPhase2ArtifactInBrowser(raw, {
      nowSeconds: NOW + 10,
      fetchManifest: async () => alice.manifest,
      fetchDelegationStatus: async () => ({
        delegationId: 'del-web-01',
        status: 'active',
        revoked: false,
        revokedAt: null,
      }),
    })
    expect(liveOk?.kind).toBe('agent_delegated_statement')
    expect(liveOk?.result.valid).toBe(true)
    if (liveOk?.kind === 'agent_delegated_statement') {
      expect(liveOk.result.actorType).toBe('delegated_agent')
      expect(liveOk.result.canAuthorizeHumanIdentity).toBe(false)
      expect(liveOk.result.canManageCredentials).toBe(false)
    }

    // Live revoked -> fails closed
    const liveRevoked = await verifyPhase2ArtifactInBrowser(raw, {
      nowSeconds: NOW + 10,
      fetchManifest: async () => alice.manifest,
      fetchDelegationStatus: async () => ({
        delegationId: 'del-web-01',
        status: 'revoked',
        revoked: true,
        revokedAt: new Date(NOW * 1000).toISOString(),
      }),
    })
    expect(liveRevoked?.result.valid).toBe(false)
    expect(liveRevoked?.result.errorCode).toBe('DELEGATION_REVOKED')

    // Offline mode makes zero network calls
    const mockFetchManifest = vi.fn()
    const mockFetchStatus = vi.fn()
    const offlineOk = await verifyPhase2ArtifactInBrowser(raw, {
      offlineManifest: alice.manifest,
      nowSeconds: NOW + 10,
      fetchManifest: mockFetchManifest,
      fetchDelegationStatus: mockFetchStatus,
    })
    expect(offlineOk?.result.valid).toBe(true)
    expect(offlineOk?.registryFreshness).toBe('offline_manifest')
    expect(mockFetchManifest).not.toHaveBeenCalled()
    expect(mockFetchStatus).not.toHaveBeenCalled()
  })

  it('verifies community peer attestations in-browser and enforces non-score & revocation checks', async () => {
    const alice = await makeManifestFixture(ALICE_URN, 'alice', ALICE_GENESIS)
    const bob = await makeManifestFixture(BOB_URN, 'bob', BOB_GENESIS)

    const att = await signPeerAttestation(
      {
        version: 1,
        kind: 'peer_attestation',
        attestationId: 'att-web-01',
        attesterIdentity: ALICE_URN,
        attesterHandle: 'alice',
        attesterGenesisFingerprint: ALICE_GENESIS,
        subjectIdentity: BOB_URN,
        subjectHandle: 'bob',
        subjectGenesisFingerprint: BOB_GENESIS,
        category: 'collaborated_with',
        statement: 'Built the Summit gallery scene together with Bob.',
        issuedAt: NOW - 5,
        expiresAt: null,
        revocationHandle: 'https://virvi.io/api/v1/proof/attestations/att-web-01/status',
      },
      {
        credentialId: alice.credentialId,
        algorithm: 'ML-DSA-65',
        publicKeyBase64Url: alice.pubB64,
        secretKey: alice.kp.secretKey,
      },
    )
    const raw = JSON.stringify(att)

    const liveOk = await verifyPhase2ArtifactInBrowser(raw, {
      nowSeconds: NOW + 10,
      fetchManifest: async (urn) => (urn === ALICE_URN ? alice.manifest : bob.manifest),
      fetchAttestationStatus: async () => ({
        attestationId: 'att-web-01',
        status: 'active',
        revoked: false,
        revokedAt: null,
        isReputationScore: false,
      }),
    })
    expect(liveOk?.kind).toBe('peer_attestation')
    expect(liveOk?.result.valid).toBe(true)
    if (liveOk?.kind === 'peer_attestation') {
      expect(liveOk.result.isReputationScore).toBe(false)
      expect(liveOk.result.canAuthorizeHumanIdentity).toBe(false)
    }

    const liveRevoked = await verifyPhase2ArtifactInBrowser(raw, {
      nowSeconds: NOW + 10,
      fetchManifest: async (urn) => (urn === ALICE_URN ? alice.manifest : bob.manifest),
      fetchAttestationStatus: async () => ({
        attestationId: 'att-web-01',
        status: 'revoked',
        revoked: true,
        revokedAt: new Date(NOW * 1000).toISOString(),
        isReputationScore: false,
      }),
    })
    expect(liveRevoked?.result.valid).toBe(false)
    expect(liveRevoked?.result.errorCode).toBe('ATTESTATION_REVOKED')
  })

  it('verifies organizational role-scoped member statements in-browser against org and member manifests', async () => {
    const org = await makeManifestFixture(ALICE_URN, 'virvi_labs', ALICE_GENESIS)
    const member = await makeManifestFixture(BOB_URN, 'bob', BOB_GENESIS)

    const auth = await signOrgMemberAuthorization(
      {
        version: 1,
        kind: 'org_member_authorization',
        authorizationId: 'org-auth-web-1',
        policyVersion: 1,
        orgIdentity: ALICE_URN,
        orgHandle: 'virvi_labs',
        orgGenesisFingerprint: ALICE_GENESIS,
        memberIdentity: BOB_URN,
        memberHandle: 'bob',
        memberGenesisFingerprint: BOB_GENESIS,
        role: 'org_publisher',
        scopes: ['org:release'],
        audience: 'https://virvi.io',
        issuedAt: NOW - 10,
        notBefore: NOW - 10,
        expiresAt: NOW + 86_400,
        delegable: false,
        revocationHandle: 'https://virvi.io/api/v1/proof/org/auth/org-auth-web-1/status',
      },
      {
        credentialId: org.credentialId,
        algorithm: 'ML-DSA-65',
        publicKeyBase64Url: org.pubB64,
        secretKey: org.kp.secretKey,
      },
    )

    const stmt = await signOrgStatement(
      {
        version: 1,
        kind: 'org_signed_statement',
        statementId: 'org-stmt-web-1',
        scope: 'org:release',
        audience: 'https://virvi.io',
        issuedAt: NOW,
        statement: 'Official release signed by Virvi Labs publisher.',
        authorization: auth,
      },
      {
        credentialId: member.credentialId,
        algorithm: 'ML-DSA-65',
        publicKeyBase64Url: member.pubB64,
        secretKey: member.kp.secretKey,
      },
    )

    const out = await verifyPhase2ArtifactInBrowser(JSON.stringify(stmt), {
      nowSeconds: NOW + 5,
      fetchManifest: async (urn) => (urn === ALICE_URN ? org.manifest : member.manifest),
      fetchOrgAuthStatus: async () => ({
        authorizationId: 'org-auth-web-1',
        status: 'active',
        revoked: false,
        revokedAt: null,
      }),
    })

    expect(out?.kind).toBe('org_signed_statement')
    expect(out?.result.valid).toBe(true)
    if (out?.kind === 'org_signed_statement') {
      expect(out.result.actorType).toBe('org_member')
      expect(out.result.canImpersonateOrgRoot).toBe(false)
      expect(out.result.canAuthorizePersonalIdentity).toBe(false)
      expect(out.result.role).toBe('org_publisher')
      expect(out.result.scope).toBe('org:release')
      expect(out.serverStatus?.status).toBe('active')
    }

    // Revoked departing member fails closed immediately
    const revokedOut = await verifyPhase2ArtifactInBrowser(JSON.stringify(stmt), {
      nowSeconds: NOW + 5,
      fetchManifest: async (urn) => (urn === ALICE_URN ? org.manifest : member.manifest),
      fetchOrgAuthStatus: async () => ({
        authorizationId: 'org-auth-web-1',
        status: 'revoked',
        revoked: true,
        revokedAt: new Date(NOW * 1000).toISOString(),
      }),
    })
    expect(revokedOut?.result.valid).toBe(false)
    expect(revokedOut?.result.errorCode).toBe('ORG_AUTH_REVOKED')

    // Offline mode makes zero network calls
    const mockFetchOrgStatus = vi.fn()
    const offlineOut = await verifyPhase2ArtifactInBrowser(JSON.stringify(stmt), {
      offlineManifest: org.manifest,
      memberOfflineManifest: member.manifest,
      nowSeconds: NOW + 5,
      fetchOrgAuthStatus: mockFetchOrgStatus,
    })
    expect(offlineOut?.result.valid).toBe(true)
    expect(mockFetchOrgStatus).not.toHaveBeenCalled()
  })
})
