import { describe, it, expect, beforeEach } from 'vitest'
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { isoBase64URL, isoCBOR } from '@simplewebauthn/server/helpers'
import type { RegistrationResponseJSON } from '@simplewebauthn/server'
import {
  bytesToBase64Url,
  computePqKeyFingerprint,
  generatePqKeyPair,
  signPeerAttestation,
} from '@virvixr/proof-verify'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { identityCredentials } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

class AttestationTestWebAuthnKey {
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
    const authData = Buffer.concat([rpIdHash, flags, signCount, Buffer.alloc(16, 0x44), credIdLen, this.credentialIdBytes, this.publicKeyCose])
    const attestationObject = Buffer.from(isoCBOR.encode(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData)]])))
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: params.challenge, origin: params.origin, crossOrigin: false }))
    return {
      id: this.credentialId, rawId: this.credentialId, type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: isoBase64URL.fromBuffer(new Uint8Array(clientDataJSON)), attestationObject: isoBase64URL.fromBuffer(new Uint8Array(attestationObject)), transports: ['usb'] },
    }
  }
}

describe('Virvi Proof Phase 2 — Community Peer Attestations API (LIV-274)', () => {
  const origin = config.proof.expectedOrigins[0]
  const rpId = config.proof.rpId

  beforeEach(async () => {
    await resetDb()
  })

  it('registers, lists, verifies, logs to transparency tree, revokes, and enforces non-score & IDOR isolation', async () => {
    const app = await testApp()
    const alice = await createUser({ email: 'att-alice@test.dev' })
    const bob = await createUser({ email: 'att-bob@test.dev' })
    const aliceJwt = tokenFor(alice)
    const bobJwt = tokenFor(bob)

    async function createIdentity(jwt: string, handle: string, displayName: string) {
      const key = new AttestationTestWebAuthnKey()
      const opt = (await app.inject({
        method: 'POST',
        url: '/api/proof/identities/create/options',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { handle, displayName },
      })).json()
      const created = await app.inject({
        method: 'POST',
        url: '/api/proof/identities/create/verify',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { ceremonyId: opt.ceremonyId, response: key.register({ challenge: opt.options.challenge, origin, rpId }) },
      })
      expect(created.statusCode).toBe(201)
      return created.json().identity
    }

    const aliceId = await createIdentity(aliceJwt, 'att-alice', 'Alice Attester')
    const bobId = await createIdentity(bobJwt, 'att-bob', 'Bob Subject')

    // Enroll an active ML-DSA-65 PQ credential for Alice
    const alicePq = await generatePqKeyPair('ML-DSA-65')
    const alicePubB64 = bytesToBase64Url(alicePq.publicKey)
    const aliceFp = await computePqKeyFingerprint('ML-DSA-65', alicePubB64)
    const [alicePqRow] = await db
      .insert(identityCredentials)
      .values({
        identityId: aliceId.id,
        credentialId: `pq_att_${randomBytes(8).toString('hex')}`,
        label: 'Alice ML-DSA-65',
        kind: 'pq_mldsa',
        algorithm: 'ML-DSA-65',
        publicKeyCose: '',
        publicKeyRaw: alicePubB64,
        keyFingerprint: aliceFp,
        status: 'active',
        isGenesis: false,
      })
      .returning()

    const cpBefore = (await app.inject({ method: 'GET', url: '/api/v1/proof/transparency/checkpoint' })).json()
    const now = Math.floor(Date.now() / 1000)

    const attestation = await signPeerAttestation(
      {
        version: 1,
        kind: 'peer_attestation',
        attestationId: 'att-met-001',
        attesterIdentity: aliceId.urn,
        attesterHandle: aliceId.handle,
        attesterGenesisFingerprint: aliceId.genesisFingerprint,
        subjectIdentity: bobId.urn,
        subjectHandle: bobId.handle,
        subjectGenesisFingerprint: bobId.genesisFingerprint,
        category: 'met_in_person',
        statement: 'Met Bob at Decentraland Summit and verified genesis fingerprint.',
        context: 'Decentraland Summit 2026',
        issuedAt: now - 5,
        expiresAt: now + 30 * 86_400,
        revocationHandle: 'https://virvi.io/api/v1/proof/attestations/att-met-001/status',
      },
      {
        credentialId: `pq_${alicePqRow.id}`,
        algorithm: 'ML-DSA-65',
        publicKeyBase64Url: alicePubB64,
        secretKey: alicePq.secretKey,
      },
    )

    // 1. Register peer attestation
    const reg = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${aliceId.id}/attestations`,
      headers: { authorization: `Bearer ${aliceJwt}` },
      payload: { attestation },
    })
    expect(reg.statusCode).toBe(201)
    expect(reg.json().isReputationScore).toBe(false)
    expect(reg.json().attestation.attestationId).toBe('att-met-001')

    // Duplicate rejected with 409
    const dup = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${aliceId.id}/attestations`,
      headers: { authorization: `Bearer ${aliceJwt}` },
      payload: { attestation },
    })
    expect(dup.statusCode).toBe(409)

    // Transparency log grew by 1
    const cpAfterIssue = (await app.inject({ method: 'GET', url: '/api/v1/proof/transparency/checkpoint' })).json()
    expect(cpAfterIssue.treeSize).toBe(cpBefore.treeSize + 1)

    // 2. Public received attestations on Bob's profile (non-score)
    const received = await app.inject({
      method: 'GET',
      url: '/api/v1/proof/profiles/att-bob/attestations',
    })
    expect(received.statusCode).toBe(200)
    expect(received.json().isReputationScore).toBe(false)
    expect(received.json().attestations).toHaveLength(1)
    expect(received.json().attestations[0].category).toBe('met_in_person')

    // 3. Public status + server-assisted verification
    const statusRes = await app.inject({
      method: 'GET',
      url: '/api/v1/proof/attestations/att-met-001/status',
    })
    expect(statusRes.statusCode).toBe(200)
    expect(statusRes.json().status).toBe('active')
    expect(statusRes.json().isReputationScore).toBe(false)

    const verifyActive = await app.inject({
      method: 'POST',
      url: '/api/v1/proof/attestations/verify',
      payload: { attestation, expectedCategory: 'met_in_person' },
    })
    expect(verifyActive.statusCode).toBe(200)
    expect(verifyActive.json().valid).toBe(true)
    expect(verifyActive.json().isReputationScore).toBe(false)
    expect(verifyActive.json().canAuthorizeHumanIdentity).toBe(false)
    expect(verifyActive.json().serverAttestationStatus).toBe('active')

    // 4. Bob cannot revoke or list Alice's issued attestations (IDOR protection)
    const bobList = await app.inject({
      method: 'GET',
      url: `/api/proof/identities/${aliceId.id}/attestations`,
      headers: { authorization: `Bearer ${bobJwt}` },
    })
    expect(bobList.statusCode).toBe(404)

    const bobRevoke = await app.inject({
      method: 'DELETE',
      url: `/api/proof/identities/${aliceId.id}/attestations/att-met-001`,
      headers: { authorization: `Bearer ${bobJwt}` },
    })
    expect(bobRevoke.statusCode).toBe(404)

    // 5. Alice revokes attestation -> disappears from public active list and fails closed on verify
    const revokeRes = await app.inject({
      method: 'DELETE',
      url: `/api/proof/identities/${aliceId.id}/attestations/att-met-001`,
      headers: { authorization: `Bearer ${aliceJwt}` },
      payload: { reason: 'retracted' },
    })
    expect(revokeRes.statusCode).toBe(200)
    expect(revokeRes.json().attestation.status).toBe('revoked')

    const cpAfterRevoke = (await app.inject({ method: 'GET', url: '/api/v1/proof/transparency/checkpoint' })).json()
    expect(cpAfterRevoke.treeSize).toBe(cpAfterIssue.treeSize + 1)

    const receivedAfterRevoke = await app.inject({
      method: 'GET',
      url: '/api/v1/proof/profiles/att-bob/attestations',
    })
    expect(receivedAfterRevoke.json().attestations).toHaveLength(0)

    const verifyRevoked = await app.inject({
      method: 'POST',
      url: '/api/v1/proof/attestations/verify',
      payload: { attestation },
    })
    expect(verifyRevoked.statusCode).toBe(200)
    expect(verifyRevoked.json().valid).toBe(false)
    expect(verifyRevoked.json().errorCode).toBe('ATTESTATION_REVOKED')
    expect(verifyRevoked.json().serverAttestationStatus).toBe('revoked')

    // 6. Rejects score-like / self-attestation payloads on POST
    const badScore = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${aliceId.id}/attestations`,
      headers: { authorization: `Bearer ${aliceJwt}` },
      payload: { attestation: { ...attestation, attestationId: 'att-score', category: 'trust_score_99' } },
    })
    expect(badScore.statusCode).toBe(400)
  })
})
