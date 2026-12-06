import { describe, expect, it } from 'vitest'
import {
  bytesToBase64Url,
  computePqKeyFingerprint,
  generatePqKeyPair,
  sha256Hex,
  signOrgAuditEvent,
  signOrgMemberAuthorization,
  signOrgStatement,
  utf8Encode,
  verifyOrgAuditTrail,
  verifyOrgStatement,
  verifyProof,
  type OrgMemberAuthorizationClaims,
  type PublicKeyManifestV1,
} from '../src/index.js'

const NOW = 1_796_700_000

async function makeFixture(idx: number, handle: string, algorithm: 'ML-DSA-65' | 'ML-DSA-87') {
  const h = idx.toString(16)
  const urn = `urn:virvi:identity:${h.repeat(8)}-${h.repeat(4)}-4${h.repeat(3)}-8${h.repeat(3)}-${h.repeat(12)}`
  const genesisFingerprint = h.repeat(96)
  const kp = await generatePqKeyPair(algorithm)
  const pubB64 = bytesToBase64Url(kp.publicKey)
  const fp = await computePqKeyFingerprint(algorithm, pubB64)
  const credentialId = `pq_${handle}_${idx}`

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
        algorithm,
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

  return { urn, handle, genesisFingerprint, kp, pubB64, fp, credentialId, manifest, algorithm }
}

describe('Virvi Proof Phase 2 — Organizational Identities (LIV-274)', () => {
  it('authorizes independent members and verifies role-scoped org statements offline with contentSha256', async () => {
    const org = await makeFixture(1, 'virvi_labs', 'ML-DSA-87')
    const publisher = await makeFixture(2, 'alice', 'ML-DSA-65')
    const releaseHash = await sha256Hex(utf8Encode('virvi-sdk-v2.26.0.tgz'))

    const auth = await signOrgMemberAuthorization(
      {
        version: 1,
        kind: 'org_member_authorization',
        authorizationId: 'org-auth-alice-1',
        policyVersion: 1,
        orgIdentity: org.urn,
        orgHandle: org.handle,
        orgGenesisFingerprint: org.genesisFingerprint,
        memberIdentity: publisher.urn,
        memberHandle: publisher.handle,
        memberGenesisFingerprint: publisher.genesisFingerprint,
        role: 'org_publisher',
        scopes: ['org:release', 'org:announcement'],
        audience: 'https://virvi.io',
        issuedAt: NOW - 60,
        notBefore: NOW - 60,
        expiresAt: NOW + 90 * 86_400,
        delegable: false,
        revocationHandle: 'https://virvi.io/api/v1/proof/org/auth/org-auth-alice-1/status',
      },
      {
        credentialId: org.credentialId,
        algorithm: org.algorithm,
        publicKeyBase64Url: org.pubB64,
        secretKey: org.kp.secretKey,
      },
    )

    const stmt = await signOrgStatement(
      {
        version: 1,
        kind: 'org_signed_statement',
        statementId: 'org-stmt-1',
        scope: 'org:release',
        audience: 'https://virvi.io',
        issuedAt: NOW,
        statement: 'Official release v2.26.0 signed by Virvi Labs publisher.',
        contentSha256: releaseHash,
        authorization: auth,
      },
      {
        credentialId: publisher.credentialId,
        algorithm: publisher.algorithm,
        publicKeyBase64Url: publisher.pubB64,
        secretKey: publisher.kp.secretKey,
      },
    )

    const res = await verifyOrgStatement(stmt, {
      orgManifest: org.manifest,
      memberManifest: publisher.manifest,
      expectedOrgIdentity: org.urn,
      expectedRole: 'org_publisher',
      expectedScope: 'org:release',
      expectedAudience: 'https://virvi.io',
      expectedContentSha256: releaseHash,
      nowSeconds: NOW + 30,
    })

    expect(res.valid).toBe(true)
    expect(res.actorType).toBe('org_member')
    expect(res.canImpersonateOrgRoot).toBe(false)
    expect(res.canAuthorizePersonalIdentity).toBe(false)
    expect(res.orgIdentity).toBe(org.urn)
    expect(res.memberIdentity).toBe(publisher.urn)
    expect(res.role).toBe('org_publisher')
    expect(res.scope).toBe('org:release')
    expect(res.headline).toContain('@alice')
    expect(res.headline).toContain('@virvi_labs')

    // Strict domain isolation: verifyProof() rejects both org authorization and org statement
    expect((await verifyProof(auth as unknown, { manifest: org.manifest })).overallStatus).toBe('invalid')
    expect((await verifyProof(stmt as unknown, { manifest: publisher.manifest })).overallStatus).toBe('invalid')
  })

  it('enforces role-to-scope isolation, non-delegability, TTL cap, and distinct member identity', async () => {
    const org = await makeFixture(1, 'virvi_labs', 'ML-DSA-87')
    const host = await makeFixture(3, 'bob', 'ML-DSA-65')

    const baseAuth: OrgMemberAuthorizationClaims = {
      version: 1,
      kind: 'org_member_authorization',
      authorizationId: 'org-auth-bob-1',
      policyVersion: 1,
      orgIdentity: org.urn,
      orgGenesisFingerprint: org.genesisFingerprint,
      memberIdentity: host.urn,
      memberGenesisFingerprint: host.genesisFingerprint,
      role: 'org_host',
      scopes: ['org:event-host'],
      audience: 'https://virvi.io',
      issuedAt: NOW,
      notBefore: NOW,
      expiresAt: NOW + 30 * 86_400,
      delegable: false,
      revocationHandle: 'rev-bob-1',
    }
    const orgSigner = {
      credentialId: org.credentialId,
      algorithm: org.algorithm,
      publicKeyBase64Url: org.pubB64,
      secretKey: org.kp.secretKey,
    }

    // org_host cannot be granted org:release or org:policy-change
    await expect(
      signOrgMemberAuthorization({ ...baseAuth, scopes: ['org:release'] }, orgSigner),
    ).rejects.toThrow(/ORG_SCOPE_EXCEEDS_ROLE/)

    // org_auditor cannot be granted org:announcement
    await expect(
      signOrgMemberAuthorization({ ...baseAuth, role: 'org_auditor', scopes: ['org:announcement'] }, orgSigner),
    ).rejects.toThrow(/ORG_SCOPE_EXCEEDS_ROLE/)

    // delegable: true forbidden
    await expect(
      signOrgMemberAuthorization({ ...baseAuth, delegable: true as unknown as false }, orgSigner),
    ).rejects.toThrow(/ORG_REDELEGATION_FORBIDDEN/)

    // TTL > 365 days forbidden
    await expect(
      signOrgMemberAuthorization({ ...baseAuth, expiresAt: NOW + 400 * 86_400 }, orgSigner),
    ).rejects.toThrow(/ORG_AUTH_TTL_EXCEEDED/)

    // Member cannot equal org
    await expect(
      signOrgMemberAuthorization({ ...baseAuth, memberIdentity: org.urn }, orgSigner),
    ).rejects.toThrow(/ORG_MEMBER_EQUALS_ORG/)
  })

  it('revokes one departing member independently without affecting other org members, and enforces policyVersion', async () => {
    const org = await makeFixture(1, 'virvi_labs', 'ML-DSA-87')
    const alice = await makeFixture(2, 'alice', 'ML-DSA-65')
    const bob = await makeFixture(3, 'bob', 'ML-DSA-65')
    const orgSigner = {
      credentialId: org.credentialId,
      algorithm: org.algorithm,
      publicKeyBase64Url: org.pubB64,
      secretKey: org.kp.secretKey,
    }

    const authAlice = await signOrgMemberAuthorization(
      {
        version: 1,
        kind: 'org_member_authorization',
        authorizationId: 'auth-alice',
        policyVersion: 2,
        orgIdentity: org.urn,
        orgGenesisFingerprint: org.genesisFingerprint,
        memberIdentity: alice.urn,
        memberGenesisFingerprint: alice.genesisFingerprint,
        role: 'org_host',
        scopes: ['org:event-host'],
        audience: 'https://virvi.io',
        issuedAt: NOW - 10,
        notBefore: NOW - 10,
        expiresAt: NOW + 86_400,
        delegable: false,
        revocationHandle: 'rev-auth-alice',
      },
      orgSigner,
    )
    const authBob = await signOrgMemberAuthorization(
      {
        version: 1,
        kind: 'org_member_authorization',
        authorizationId: 'auth-bob',
        policyVersion: 2,
        orgIdentity: org.urn,
        orgGenesisFingerprint: org.genesisFingerprint,
        memberIdentity: bob.urn,
        memberGenesisFingerprint: bob.genesisFingerprint,
        role: 'org_host',
        scopes: ['org:event-host'],
        audience: 'https://virvi.io',
        issuedAt: NOW - 10,
        notBefore: NOW - 10,
        expiresAt: NOW + 86_400,
        delegable: false,
        revocationHandle: 'rev-auth-bob',
      },
      orgSigner,
    )

    const stmtAlice = await signOrgStatement(
      {
        version: 1,
        kind: 'org_signed_statement',
        statementId: 'stmt-alice',
        scope: 'org:event-host',
        audience: 'https://virvi.io',
        issuedAt: NOW,
        statement: 'Hosting event as Alice',
        authorization: authAlice,
      },
      {
        credentialId: alice.credentialId,
        algorithm: alice.algorithm,
        publicKeyBase64Url: alice.pubB64,
        secretKey: alice.kp.secretKey,
      },
    )
    const stmtBob = await signOrgStatement(
      {
        version: 1,
        kind: 'org_signed_statement',
        statementId: 'stmt-bob',
        scope: 'org:event-host',
        audience: 'https://virvi.io',
        issuedAt: NOW,
        statement: 'Hosting event as Bob',
        authorization: authBob,
      },
      {
        credentialId: bob.credentialId,
        algorithm: bob.algorithm,
        publicKeyBase64Url: bob.pubB64,
        secretKey: bob.kp.secretKey,
      },
    )

    // Revoking Alice's authorization invalidates Alice while Bob remains valid under the exact same org key
    const resAlice = await verifyOrgStatement(stmtAlice, {
      orgManifest: org.manifest,
      memberManifest: alice.manifest,
      revokedAuthorizationIds: ['auth-alice'],
      nowSeconds: NOW + 10,
    })
    expect(resAlice.valid).toBe(false)
    expect(resAlice.errorCode).toBe('ORG_AUTH_REVOKED')

    const resBob = await verifyOrgStatement(stmtBob, {
      orgManifest: org.manifest,
      memberManifest: bob.manifest,
      revokedAuthorizationIds: ['auth-alice'],
      nowSeconds: NOW + 10,
    })
    expect(resBob.valid).toBe(true)

    // Stale policyVersion rejected (including non-integer / NaN minPolicyVersion)
    const staleRes = await verifyOrgStatement(stmtBob, {
      orgManifest: org.manifest,
      memberManifest: bob.manifest,
      minPolicyVersion: 3,
      nowSeconds: NOW + 10,
    })
    expect(staleRes.valid).toBe(false)
    expect(staleRes.errorCode).toBe('ORG_POLICY_VERSION_STALE')

    const nanPolicyRes = await verifyOrgStatement(stmtBob, {
      orgManifest: org.manifest,
      memberManifest: bob.manifest,
      minPolicyVersion: Number.NaN,
      nowSeconds: NOW + 10,
    })
    expect(nanPolicyRes.valid).toBe(false)
    expect(nanPolicyRes.errorCode).toBe('ORG_POLICY_VERSION_STALE')

    // Non-finite clock options fail closed instead of bypassing expiration
    const nanClockRes = await verifyOrgStatement(stmtBob, {
      orgManifest: org.manifest,
      memberManifest: bob.manifest,
      nowSeconds: Number.NaN,
    })
    expect(nanClockRes.valid).toBe(false)
    expect(nanClockRes.errorCode).toBe('SCHEMA_INVALID')

    // Malformed org manifest publicKeyRaw fails closed instead of throwing
    const badOrgManifest: PublicKeyManifestV1 = {
      ...org.manifest,
      credentials: [{ ...org.manifest.credentials[0]!, publicKeyRaw: 'AAAA' }],
    }
    const badKeyRes = await verifyOrgStatement(stmtBob, {
      orgManifest: badOrgManifest,
      memberManifest: bob.manifest,
      nowSeconds: NOW + 10,
    })
    expect(badKeyRes.valid).toBe(false)
    expect(badKeyRes.errorCode).toBe('ORG_SIGNATURE_INVALID')
  })

  it('verifies hash-chained PQ org audit trails and detects payload tampering or event deletion', async () => {
    const org = await makeFixture(1, 'virvi_labs', 'ML-DSA-87')
    const orgSigner = {
      credentialId: org.credentialId,
      algorithm: org.algorithm,
      publicKeyBase64Url: org.pubB64,
      secretKey: org.kp.secretKey,
    }

    const ev1 = await signOrgAuditEvent(
      {
        version: 1,
        kind: 'org_audit_event',
        orgIdentity: org.urn,
        seq: 1,
        eventType: 'org_created',
        actorIdentity: org.urn,
        payload: { handle: 'virvi_labs' },
        prevEventHash: null,
        occurredAt: NOW - 200,
      },
      orgSigner,
    )
    const ev2 = await signOrgAuditEvent(
      {
        version: 1,
        kind: 'org_audit_event',
        orgIdentity: org.urn,
        seq: 2,
        eventType: 'member_authorized',
        actorIdentity: org.urn,
        payload: { member: 'alice', role: 'org_publisher' },
        prevEventHash: ev1.eventHash,
        occurredAt: NOW - 100,
      },
      orgSigner,
    )
    const ev3 = await signOrgAuditEvent(
      {
        version: 1,
        kind: 'org_audit_event',
        orgIdentity: org.urn,
        seq: 3,
        eventType: 'member_revoked',
        actorIdentity: org.urn,
        payload: { member: 'alice', reason: 'left_team' },
        prevEventHash: ev2.eventHash,
        occurredAt: NOW,
      },
      orgSigner,
    )

    const validTrail = await verifyOrgAuditTrail([ev1, ev2, ev3], {
      orgIdentity: org.urn,
      actorManifests: { [org.urn]: org.manifest },
    })
    expect(validTrail.valid).toBe(true)
    expect(validTrail.eventCount).toBe(3)
    expect(validTrail.headHash).toBe(ev3.eventHash)

    // Tamper payload on event 2 -> caught immediately
    const tampered = [ev1, { ...ev2, payload: { member: 'mallory', role: 'org_admin' } }, ev3]
    const tamperedRes = await verifyOrgAuditTrail(tampered, {
      orgIdentity: org.urn,
      actorManifests: { [org.urn]: org.manifest },
    })
    expect(tamperedRes.valid).toBe(false)
    expect(tamperedRes.failedAtSeq).toBe(2)
    expect(tamperedRes.errorCode).toBe('AUDIT_CHAIN_BROKEN')

    // Silent deletion of event 2 -> caught immediately
    const deletedRes = await verifyOrgAuditTrail([ev1, ev3], {
      orgIdentity: org.urn,
      actorManifests: { [org.urn]: org.manifest },
    })
    expect(deletedRes.valid).toBe(false)
    expect(deletedRes.failedAtSeq).toBe(2)
    expect(deletedRes.errorCode).toBe('AUDIT_CHAIN_BROKEN')

    // Non-array or null/malformed audit event entries fail closed instead of throwing TypeError
    const nonArrayRes = await verifyOrgAuditTrail(null as any, {
      orgIdentity: org.urn,
      actorManifests: { [org.urn]: org.manifest },
    })
    expect(nonArrayRes.valid).toBe(false)
    expect(nonArrayRes.errorCode).toBe('SCHEMA_INVALID')

    const nullEntryRes = await verifyOrgAuditTrail([null as any], {
      orgIdentity: org.urn,
      actorManifests: { [org.urn]: org.manifest },
    })
    expect(nullEntryRes.valid).toBe(false)
    expect(nullEntryRes.errorCode).toBe('AUDIT_CHAIN_BROKEN')
  })
})
