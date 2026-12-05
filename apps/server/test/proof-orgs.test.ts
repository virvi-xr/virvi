import { describe, it, expect, beforeEach } from 'vitest'
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { isoBase64URL, isoCBOR } from '@simplewebauthn/server/helpers'
import type { RegistrationResponseJSON } from '@simplewebauthn/server'
import {
  bytesToBase64Url,
  computePqKeyFingerprint,
  generatePqKeyPair,
  sha256Hex,
  signOrgAuditEvent,
  signOrgMemberAuthorization,
  signOrgStatement,
  utf8Encode,
} from '@virvixr/proof-verify'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { identityCredentials } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

class OrgTestWebAuthnKey {
  readonly credentialIdBytes: Buffer
  readonly credentialId: string
  readonly publicKeyCose: Buffer

  constructor() {
    this.credentialIdBytes = randomBytes(32)
    this.credentialId = isoBase64URL.fromBuffer(new Uint8Array(this.credentialIdBytes))
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string }
    const coseMap = new Map<number, unknown>([
      [1, 2], [3, -7], [-1, 1],
      [-2, new Uint8Array(Buffer.from(jwk.x, 'base64url'))],
      [-3, new Uint8Array(Buffer.from(jwk.y, 'base64url'))],
    ])
    this.publicKeyCose = Buffer.from(isoCBOR.encode(coseMap))
  }

  register(params: { challenge: string; origin: string; rpId: string }): RegistrationResponseJSON {
    const rpIdHash = createHash('sha256').update(params.rpId).digest()
    const flags = Buffer.from([0x01 | 0x04 | 0x40])
    const signCount = Buffer.alloc(4)
    const credIdLen = Buffer.alloc(2)
    credIdLen.writeUInt16BE(this.credentialIdBytes.length, 0)
    const authData = Buffer.concat([rpIdHash, flags, signCount, Buffer.alloc(16, 0x77), credIdLen, this.credentialIdBytes, this.publicKeyCose])
    const attestationObject = Buffer.from(isoCBOR.encode(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData)]])))
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: params.challenge, origin: params.origin, crossOrigin: false }))
    return {
      id: this.credentialId, rawId: this.credentialId, type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: isoBase64URL.fromBuffer(new Uint8Array(clientDataJSON)), attestationObject: isoBase64URL.fromBuffer(new Uint8Array(attestationObject)), transports: ['usb'] },
    }
  }
}

describe('Virvi Proof Phase 2 — Organizational Identities API (LIV-274)', () => {
  const origin = config.proof.expectedOrigins[0]
  const rpId = config.proof.rpId

  beforeEach(async () => {
    await resetDb()
  })

  it('authorizes independent members, verifies role-scoped statements, revokes independently, and enforces hash-chained audit trails', async () => {
    const app = await testApp()

    async function createIdentityWithPq(email: string, handle: string, alg: 'ML-DSA-65' | 'ML-DSA-87') {
      const user = await createUser({ email })
      const jwt = tokenFor(user)
      const key = new OrgTestWebAuthnKey()
      const opt = (await app.inject({
        method: 'POST',
        url: '/api/proof/identities/create/options',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { handle, displayName: handle },
      })).json()
      const created = await app.inject({
        method: 'POST',
        url: '/api/proof/identities/create/verify',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { ceremonyId: opt.ceremonyId, response: key.register({ challenge: opt.options.challenge, origin, rpId }) },
      })
      expect(created.statusCode).toBe(201)
      const identity = created.json().identity

      const kp = await generatePqKeyPair(alg)
      const pubB64 = bytesToBase64Url(kp.publicKey)
      const fp = await computePqKeyFingerprint(alg, pubB64)
      const [pqRow] = await db
        .insert(identityCredentials)
        .values({
          identityId: identity.id,
          credentialId: `pq_${handle}_${randomBytes(6).toString('hex')}`,
          label: `${handle} ${alg}`,
          kind: 'pq_mldsa',
          algorithm: alg,
          publicKeyCose: '',
          publicKeyRaw: pubB64,
          keyFingerprint: fp,
          status: 'active',
          isGenesis: false,
        })
        .returning()

      return { user, jwt, identity, kp, pubB64, fp, pqCredRef: `pq_${pqRow.id}`, alg }
    }

    const org = await createIdentityWithPq('org-root@test.dev', 'virvi-labs', 'ML-DSA-87')
    const alice = await createIdentityWithPq('org-alice@test.dev', 'org-alice', 'ML-DSA-65')
    const bob = await createIdentityWithPq('org-bob@test.dev', 'org-bob', 'ML-DSA-65')
    const now = Math.floor(Date.now() / 1000)

    const authAlice = await signOrgMemberAuthorization(
      {
        version: 1,
        kind: 'org_member_authorization',
        authorizationId: 'org-auth-alice-01',
        policyVersion: 1,
        orgIdentity: org.identity.urn,
        orgHandle: org.identity.handle,
        orgGenesisFingerprint: org.identity.genesisFingerprint,
        memberIdentity: alice.identity.urn,
        memberHandle: alice.identity.handle,
        memberGenesisFingerprint: alice.identity.genesisFingerprint,
        role: 'org_publisher',
        scopes: ['org:release', 'org:announcement'],
        audience: 'https://virvi.io',
        issuedAt: now - 10,
        notBefore: now - 10,
        expiresAt: now + 90 * 86_400,
        delegable: false,
        revocationHandle: 'https://virvi.io/api/v1/proof/org/authorizations/org-auth-alice-01/status',
      },
      {
        credentialId: org.pqCredRef,
        algorithm: org.alg,
        publicKeyBase64Url: org.pubB64,
        secretKey: org.kp.secretKey,
      },
    )

    const authBob = await signOrgMemberAuthorization(
      {
        version: 1,
        kind: 'org_member_authorization',
        authorizationId: 'org-auth-bob-01',
        policyVersion: 1,
        orgIdentity: org.identity.urn,
        orgHandle: org.identity.handle,
        orgGenesisFingerprint: org.identity.genesisFingerprint,
        memberIdentity: bob.identity.urn,
        memberHandle: bob.identity.handle,
        memberGenesisFingerprint: bob.identity.genesisFingerprint,
        role: 'org_host',
        scopes: ['org:event-host'],
        audience: 'https://virvi.io',
        issuedAt: now - 10,
        notBefore: now - 10,
        expiresAt: now + 90 * 86_400,
        delegable: false,
        revocationHandle: 'https://virvi.io/api/v1/proof/org/authorizations/org-auth-bob-01/status',
      },
      {
        credentialId: org.pqCredRef,
        algorithm: org.alg,
        publicKeyBase64Url: org.pubB64,
        secretKey: org.kp.secretKey,
      },
    )

    // 1. Register both authorizations
    expect((await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${org.identity.id}/org/authorizations`,
      headers: { authorization: `Bearer ${org.jwt}` },
      payload: { authorization: authAlice },
    })).statusCode).toBe(201)

    expect((await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${org.identity.id}/org/authorizations`,
      headers: { authorization: `Bearer ${org.jwt}` },
      payload: { authorization: authBob },
    })).statusCode).toBe(201)

    // 2. Members sign role-scoped statements with their own personal PQ keys
    const releaseSha = await sha256Hex(utf8Encode('virvi-release-v2.26.0'))
    const stmtAlice = await signOrgStatement(
      {
        version: 1,
        kind: 'org_signed_statement',
        statementId: 'org-stmt-alice-1',
        scope: 'org:release',
        audience: 'https://virvi.io',
        issuedAt: now,
        statement: 'Signed official release v2.26.0',
        contentSha256: releaseSha,
        authorization: authAlice,
      },
      {
        credentialId: alice.pqCredRef,
        algorithm: alice.alg,
        publicKeyBase64Url: alice.pubB64,
        secretKey: alice.kp.secretKey,
      },
    )
    const stmtBob = await signOrgStatement(
      {
        version: 1,
        kind: 'org_signed_statement',
        statementId: 'org-stmt-bob-1',
        scope: 'org:event-host',
        audience: 'https://virvi.io',
        issuedAt: now,
        statement: 'Hosting Virvi Summit Mainstage',
        authorization: authBob,
      },
      {
        credentialId: bob.pqCredRef,
        algorithm: bob.alg,
        publicKeyBase64Url: bob.pubB64,
        secretKey: bob.kp.secretKey,
      },
    )

    const verifyAlice = await app.inject({
      method: 'POST',
      url: '/api/v1/proof/org/verify',
      payload: {
        statement: stmtAlice,
        expectedRole: 'org_publisher',
        expectedScope: 'org:release',
        expectedContentSha256: releaseSha,
      },
    })
    expect(verifyAlice.statusCode).toBe(200)
    expect(verifyAlice.json().valid).toBe(true)
    expect(verifyAlice.json().actorType).toBe('org_member')
    expect(verifyAlice.json().canImpersonateOrgRoot).toBe(false)
    expect(verifyAlice.json().serverAuthorizationStatus).toBe('active')

    // 3. Revoke Alice independently -> Alice fails closed while Bob remains valid!
    const aliceCannotRevoke = await app.inject({
      method: 'DELETE',
      url: `/api/proof/identities/${org.identity.id}/org/authorizations/org-auth-bob-01`,
      headers: { authorization: `Bearer ${alice.jwt}` },
    })
    expect(aliceCannotRevoke.statusCode).toBe(404)

    const revAlice = await app.inject({
      method: 'DELETE',
      url: `/api/proof/identities/${org.identity.id}/org/authorizations/org-auth-alice-01`,
      headers: { authorization: `Bearer ${org.jwt}` },
      payload: { reason: 'departed_team' },
    })
    expect(revAlice.statusCode).toBe(200)
    expect(revAlice.json().authorization.status).toBe('revoked')

    const statusAlice = await app.inject({
      method: 'GET',
      url: '/api/v1/proof/org/authorizations/org-auth-alice-01/status',
    })
    expect(statusAlice.statusCode).toBe(200)
    expect(statusAlice.json().revoked).toBe(true)

    const verifyAliceAfterRevoke = await app.inject({
      method: 'POST',
      url: '/api/v1/proof/org/verify',
      payload: { statement: stmtAlice },
    })
    expect(verifyAliceAfterRevoke.json().valid).toBe(false)
    expect(verifyAliceAfterRevoke.json().errorCode).toBe('ORG_AUTH_REVOKED')

    const verifyBobStillOk = await app.inject({
      method: 'POST',
      url: '/api/v1/proof/org/verify',
      payload: { statement: stmtBob },
    })
    expect(verifyBobStillOk.json().valid).toBe(true)

    // 4. Hash-chained PQ org audit trail
    const ev1 = await signOrgAuditEvent(
      {
        version: 1,
        kind: 'org_audit_event',
        orgIdentity: org.identity.urn,
        seq: 1,
        eventType: 'org_created',
        actorIdentity: org.identity.urn,
        payload: { handle: org.identity.handle },
        prevEventHash: null,
        occurredAt: now - 100,
      },
      {
        credentialId: org.pqCredRef,
        algorithm: org.alg,
        publicKeyBase64Url: org.pubB64,
        secretKey: org.kp.secretKey,
      },
    )
    const ev2 = await signOrgAuditEvent(
      {
        version: 1,
        kind: 'org_audit_event',
        orgIdentity: org.identity.urn,
        seq: 2,
        eventType: 'member_authorized',
        actorIdentity: org.identity.urn,
        payload: { authorizationId: 'org-auth-alice-01', role: 'org_publisher' },
        prevEventHash: ev1.eventHash,
        occurredAt: now - 50,
      },
      {
        credentialId: org.pqCredRef,
        algorithm: org.alg,
        publicKeyBase64Url: org.pubB64,
        secretKey: org.kp.secretKey,
      },
    )

    expect((await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${org.identity.id}/org/audit-events`,
      headers: { authorization: `Bearer ${org.jwt}` },
      payload: { event: ev1 },
    })).statusCode).toBe(201)

    expect((await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${org.identity.id}/org/audit-events`,
      headers: { authorization: `Bearer ${org.jwt}` },
      payload: { event: ev2 },
    })).statusCode).toBe(201)

    // Broken prevEventHash rejected with 400
    const badEv3 = await signOrgAuditEvent(
      {
        version: 1,
        kind: 'org_audit_event',
        orgIdentity: org.identity.urn,
        seq: 3,
        eventType: 'member_revoked',
        actorIdentity: org.identity.urn,
        payload: { authorizationId: 'org-auth-alice-01' },
        prevEventHash: '0'.repeat(96),
        occurredAt: now,
      },
      {
        credentialId: org.pqCredRef,
        algorithm: org.alg,
        publicKeyBase64Url: org.pubB64,
        secretKey: org.kp.secretKey,
      },
    )
    expect((await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${org.identity.id}/org/audit-events`,
      headers: { authorization: `Bearer ${org.jwt}` },
      payload: { event: badEv3 },
    })).statusCode).toBe(400)

    const trailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/proof/profiles/${org.identity.handle}/org-audit`,
    })
    expect(trailRes.statusCode).toBe(200)
    expect(trailRes.json().verification.valid).toBe(true)
    expect(trailRes.json().verification.eventCount).toBe(2)
    expect(trailRes.json().verification.headHash).toBe(ev2.eventHash)
  })
})
