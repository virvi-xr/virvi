import { describe, it, expect, beforeEach } from 'vitest'
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { isoBase64URL, isoCBOR } from '@simplewebauthn/server/helpers'
import type { RegistrationResponseJSON } from '@simplewebauthn/server'
import {
  bytesToBase64Url,
  computeDelegateKeyFingerprint,
  computePqKeyFingerprint,
  generatePqKeyPair,
  signAgentDelegatedStatement,
  signAgentDelegationGrant,
} from '@virvixr/proof-verify'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { identityCredentials } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

class DelegationTestWebAuthnKey {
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
    const authData = Buffer.concat([rpIdHash, flags, signCount, Buffer.alloc(16, 0x33), credIdLen, this.credentialIdBytes, this.publicKeyCose])
    const attestationObject = Buffer.from(isoCBOR.encode(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData)]])))
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: params.challenge, origin: params.origin, crossOrigin: false }))
    return {
      id: this.credentialId, rawId: this.credentialId, type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: isoBase64URL.fromBuffer(new Uint8Array(clientDataJSON)), attestationObject: isoBase64URL.fromBuffer(new Uint8Array(attestationObject)), transports: ['usb'] },
    }
  }
}

describe('Virvi Proof Phase 2 — AI Agent Scoped Delegations API (LIV-274)', () => {
  const origin = config.proof.expectedOrigins[0]
  const rpId = config.proof.rpId

  beforeEach(async () => {
    await resetDb()
  })

  it('registers, verifies, logs to transparency tree, revokes, and enforces cross-account isolation on AI agent delegations', async () => {
    const app = await testApp()
    const alice = await createUser({ email: 'del-alice@test.dev' })
    const mallory = await createUser({ email: 'del-mallory@test.dev' })
    const aliceJwt = tokenFor(alice)
    const malloryJwt = tokenFor(mallory)

    // 1. Create Alice's Virvi Proof identity
    const webauthnKey = new DelegationTestWebAuthnKey()
    const optRes = await app.inject({
      method: 'POST',
      url: '/api/proof/identities/create/options',
      headers: { authorization: `Bearer ${aliceJwt}` },
      payload: { handle: 'del-alice', displayName: 'Alice Delegator' },
    })
    expect(optRes.statusCode).toBe(200)
    const optBody = optRes.json()

    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/proof/identities/create/verify',
      headers: { authorization: `Bearer ${aliceJwt}` },
      payload: {
        ceremonyId: optBody.ceremonyId,
        response: webauthnKey.register({ challenge: optBody.options.challenge, origin, rpId }),
      },
    })
    expect(createdRes.statusCode).toBe(201)
    const identity = createdRes.json().identity

    // 2. Enroll an active ML-DSA-65 PQ credential on Alice's identity
    const issuerPq = await generatePqKeyPair('ML-DSA-65')
    const issuerPubB64 = bytesToBase64Url(issuerPq.publicKey)
    const issuerFp = await computePqKeyFingerprint('ML-DSA-65', issuerPubB64)
    const [pqCredRow] = await db
      .insert(identityCredentials)
      .values({
        identityId: identity.id,
        credentialId: `pq_test_${randomBytes(8).toString('hex')}`,
        label: 'Alice ML-DSA-65',
        kind: 'pq_mldsa',
        algorithm: 'ML-DSA-65',
        publicKeyCose: '',
        publicKeyRaw: issuerPubB64,
        keyFingerprint: issuerFp,
        status: 'active',
        isGenesis: false,
      })
      .returning()

    const cpBefore = (await app.inject({ method: 'GET', url: '/api/v1/proof/transparency/checkpoint' })).json()

    // 3. Sign a scoped AgentDelegationGrant for an independent ML-DSA-65 AI agent key
    const delegatePq = await generatePqKeyPair('ML-DSA-65')
    const delegatePubB64 = bytesToBase64Url(delegatePq.publicKey)
    const delegateFp = await computeDelegateKeyFingerprint('ML-DSA-65', delegatePubB64)
    const now = Math.floor(Date.now() / 1000)

    const grant = await signAgentDelegationGrant(
      {
        version: 1,
        kind: 'agent_delegation_grant',
        delegationId: 'del-companion-001',
        issuerIdentity: identity.urn,
        issuerHandle: identity.handle,
        delegateLabel: 'Virvi Event Companion',
        delegateAlgorithm: 'ML-DSA-65',
        delegatePublicKey: delegatePubB64,
        delegateKeyFingerprint: delegateFp,
        scopes: ['agent:event-announce', 'agent:statement'],
        audience: 'https://virvi.io',
        issuedAt: now - 5,
        notBefore: now - 5,
        expiresAt: now + 7 * 86_400,
        delegable: false,
        revocationHandle: 'https://virvi.io/api/v1/proof/delegations/del-companion-001/status',
      },
      {
        credentialId: `pq_${pqCredRow.id}`,
        algorithm: 'ML-DSA-65',
        keyFingerprint: issuerFp,
        secretKey: issuerPq.secretKey,
      },
    )

    // 4. Register delegation on server
    const regRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identity.id}/delegations`,
      headers: { authorization: `Bearer ${aliceJwt}` },
      payload: { grant },
    })
    expect(regRes.statusCode).toBe(201)
    expect(regRes.json().delegation.delegationId).toBe('del-companion-001')
    expect(regRes.json().delegation.status).toBe('active')

    // Duplicate registration returns 409
    const dupRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identity.id}/delegations`,
      headers: { authorization: `Bearer ${aliceJwt}` },
      payload: { grant },
    })
    expect(dupRes.statusCode).toBe(409)

    // Transparency log grew by 1 (delegation_created)
    const cpAfterCreate = (await app.inject({ method: 'GET', url: '/api/v1/proof/transparency/checkpoint' })).json()
    expect(cpAfterCreate.treeSize).toBe(cpBefore.treeSize + 1)

    // 5. Cross-account Mallory cannot list, create, or revoke Alice's delegations
    const malloryList = await app.inject({
      method: 'GET',
      url: `/api/proof/identities/${identity.id}/delegations`,
      headers: { authorization: `Bearer ${malloryJwt}` },
    })
    expect(malloryList.statusCode).toBe(404)

    const malloryRevoke = await app.inject({
      method: 'DELETE',
      url: `/api/proof/identities/${identity.id}/delegations/del-companion-001`,
      headers: { authorization: `Bearer ${malloryJwt}` },
      payload: { reason: 'hijack' },
    })
    expect(malloryRevoke.statusCode).toBe(404)

    // 6. Public status endpoint reports active (without leaking ownerUserId)
    const statusActive = await app.inject({
      method: 'GET',
      url: '/api/v1/proof/delegations/del-companion-001/status',
    })
    expect(statusActive.statusCode).toBe(200)
    expect(statusActive.json().status).toBe('active')
    expect(statusActive.json().revoked).toBe(false)
    expect(statusActive.json().ownerUserId).toBeUndefined()

    // 7. Delegate signs a statement; public /api/v1/proof/delegations/verify verifies it as delegated_agent
    const statement = await signAgentDelegatedStatement(
      {
        version: 1,
        kind: 'agent_delegated_statement',
        statementId: 'stmt-001',
        scope: 'agent:event-announce',
        audience: 'https://virvi.io',
        issuedAt: now,
        statement: 'Doors open in 15 minutes at Virvi Plaza!',
        grant,
      },
      {
        algorithm: 'ML-DSA-65',
        secretKey: delegatePq.secretKey,
      },
    )

    const verifyActive = await app.inject({
      method: 'POST',
      url: '/api/v1/proof/delegations/verify',
      payload: {
        statement,
        expectedAudience: 'https://virvi.io',
        expectedScope: 'agent:event-announce',
      },
    })
    expect(verifyActive.statusCode).toBe(200)
    const activeBody = verifyActive.json()
    expect(activeBody.valid).toBe(true)
    expect(activeBody.actorType).toBe('delegated_agent')
    expect(activeBody.canAuthorizeHumanIdentity).toBe(false)
    expect(activeBody.canManageCredentials).toBe(false)
    expect(activeBody.registeredOnServer).toBe(true)
    expect(activeBody.serverDelegationStatus).toBe('active')

    // 8. Alice revokes delegation -> public status + statement verifier fail closed immediately
    const revokeRes = await app.inject({
      method: 'DELETE',
      url: `/api/proof/identities/${identity.id}/delegations/del-companion-001`,
      headers: { authorization: `Bearer ${aliceJwt}` },
      payload: { reason: 'rotated_companion' },
    })
    expect(revokeRes.statusCode).toBe(200)
    expect(revokeRes.json().delegation.status).toBe('revoked')

    const cpAfterRevoke = (await app.inject({ method: 'GET', url: '/api/v1/proof/transparency/checkpoint' })).json()
    expect(cpAfterRevoke.treeSize).toBe(cpAfterCreate.treeSize + 1)

    const statusRevoked = await app.inject({
      method: 'GET',
      url: '/api/v1/proof/delegations/del-companion-001/status',
    })
    expect(statusRevoked.statusCode).toBe(200)
    expect(statusRevoked.json().status).toBe('revoked')
    expect(statusRevoked.json().revoked).toBe(true)

    const verifyAfterRevoke = await app.inject({
      method: 'POST',
      url: '/api/v1/proof/delegations/verify',
      payload: { statement },
    })
    expect(verifyAfterRevoke.statusCode).toBe(200)
    expect(verifyAfterRevoke.json().valid).toBe(false)
    expect(verifyAfterRevoke.json().errorCode).toBe('DELEGATION_REVOKED')
    expect(verifyAfterRevoke.json().serverDelegationStatus).toBe('revoked')

    // 9. Rejects tampered/forbidden grants on POST
    const forgedGrant = { ...grant, delegationId: 'del-forged', scopes: ['identity-verification'] }
    const badRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identity.id}/delegations`,
      headers: { authorization: `Bearer ${aliceJwt}` },
      payload: { grant: forgedGrant },
    })
    expect(badRes.statusCode).toBe(400)
  })
})
