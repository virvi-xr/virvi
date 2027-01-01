import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto'
import { isoBase64URL, isoCBOR } from '@simplewebauthn/server/helpers'
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import {
  bytesToBase64Url,
  computeChatPrekeyBundleHash,
  generateMlKem768KeyPair,
  type ChatDevicePrekeyBundle,
} from '@virvixr/proof-verify'
import { config } from '../src/config.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

class TestWebAuthnKey {
  readonly credentialIdBytes: Buffer
  readonly credentialId: string
  readonly privateKey: ReturnType<typeof generateKeyPairSync>['privateKey']
  readonly publicKeyCose: Buffer
  readonly aaguid = Buffer.alloc(16, 0x22)
  counter = 0

  constructor() {
    this.credentialIdBytes = randomBytes(32)
    this.credentialId = isoBase64URL.fromBuffer(new Uint8Array(this.credentialIdBytes))
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    this.privateKey = privateKey
    const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string }
    const coseMap = new Map<number, unknown>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, new Uint8Array(Buffer.from(jwk.x, 'base64url'))],
      [-3, new Uint8Array(Buffer.from(jwk.y, 'base64url'))],
    ])
    this.publicKeyCose = Buffer.from(isoCBOR.encode(coseMap))
  }

  register(challenge: string, origin: string, rpId: string): RegistrationResponseJSON {
    const rpIdHash = createHash('sha256').update(rpId).digest()
    const flags = Buffer.from([0x01 | 0x04 | 0x40])
    const signCount = Buffer.alloc(4)
    signCount.writeUInt32BE(this.counter, 0)
    const credLen = Buffer.alloc(2)
    credLen.writeUInt16BE(this.credentialIdBytes.length, 0)
    const authData = Buffer.concat([rpIdHash, flags, signCount, this.aaguid, credLen, this.credentialIdBytes, this.publicKeyCose])
    const attObj = Buffer.from(isoCBOR.encode(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData)]])))
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge, origin, crossOrigin: false }))
    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        attestationObject: isoBase64URL.fromBuffer(new Uint8Array(attObj)),
        clientDataJSON: isoBase64URL.fromBuffer(new Uint8Array(clientDataJSON)),
        transports: ['internal'],
      },
    }
  }

  assert(challenge: string, origin: string, rpId: string): AuthenticationResponseJSON {
    this.counter += 1
    const rpIdHash = createHash('sha256').update(rpId).digest()
    const flags = Buffer.from([0x01 | 0x04])
    const signCount = Buffer.alloc(4)
    signCount.writeUInt32BE(this.counter, 0)
    const authData = Buffer.concat([rpIdHash, flags, signCount])
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin, crossOrigin: false }))
    const signature = cryptoSign('sha256', Buffer.concat([authData, createHash('sha256').update(clientDataJSON).digest()]), this.privateKey)
    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        authenticatorData: isoBase64URL.fromBuffer(new Uint8Array(authData)),
        clientDataJSON: isoBase64URL.fromBuffer(new Uint8Array(clientDataJSON)),
        signature: isoBase64URL.fromBuffer(new Uint8Array(signature)),
      },
    }
  }
}

describe('Virvi Proof End-to-End Encrypted Chat API (LIV-358)', () => {
  let app: Awaited<ReturnType<typeof testApp>>

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
  })

  afterEach(async () => {
    await app.close()
  })

  async function setupIdentityAndDevice(handle: string) {
    const user = await createUser({ email: `${handle}@chat.test`, name: handle })
    const jwt = tokenFor(user)
    const auth = new TestWebAuthnKey()
    const rpId = config.proof.rpId
    const origin = config.proof.expectedOrigins[0]

    const createOpts = await app.inject({
      method: 'POST',
      url: '/api/proof/identities/create/options',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { handle, displayName: handle, enableForLogin: false },
    })
    expect(createOpts.statusCode).toBe(200)
    const created = await app.inject({
      method: 'POST',
      url: '/api/proof/identities/create/verify',
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        ceremonyId: createOpts.json().ceremonyId,
        response: auth.register(createOpts.json().options.challenge, origin, rpId),
      },
    })
    expect(created.statusCode).toBe(201)
    const identity = created.json().identity as { id: string; urn: string; handle: string; genesisFingerprint: string }

    // Create Hybrid PQ prekey bundle and sign its canonical hash using a genuine Quick Proof
    const kem = generateMlKem768KeyPair()
    const deviceId = crypto.randomUUID()
    const now = new Date()
    const bundle: ChatDevicePrekeyBundle = {
      version: 1,
      identityUrn: identity.urn,
      genesisFingerprint: identity.genesisFingerprint,
      deviceId,
      deviceLabel: `${handle} Browser`,
      x25519IdentityKey: bytesToBase64Url(new Uint8Array(randomBytes(32))),
      x25519SignedPrekey: bytesToBase64Url(new Uint8Array(randomBytes(32))),
      x25519SignedPrekeyId: 1,
      mlKem768PublicKey: kem.publicKeyBase64Url,
      mlKem768PrekeyId: 1,
      issuedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 90 * 86400_000).toISOString(),
    }
    const bundleHash = await computeChatPrekeyBundleHash(bundle)

    const qpStart = await app.inject({
      method: 'POST',
      url: '/api/proof/quick/start',
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        identityId: identity.id,
        proofVersion: 1,
        context: {
          platform: 'Virvi Proof Chat',
          description: `Authorize chat device ${bundle.deviceLabel}`,
          contentSha256: bundleHash,
        },
      },
    })
    expect(qpStart.statusCode).toBe(200)
    const qpDone = await app.inject({
      method: 'POST',
      url: '/api/proof/quick/complete',
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        ceremonyId: qpStart.json().ceremonyId,
        response: auth.assert(qpStart.json().options.challenge, origin, rpId),
      },
    })
    expect(qpDone.statusCode).toBe(200)
    const bundleProof = qpDone.json().proof

    const oneTimePrekeys = [1, 2, 3].map((keyId) => ({
      keyId,
      publicKey: bytesToBase64Url(new Uint8Array(randomBytes(32))),
    }))

    const regDev = await app.inject({
      method: 'POST',
      url: `/api/proof/chat/identities/${identity.id}/devices`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { bundle, bundleProof, oneTimePrekeys },
    })
    expect(regDev.statusCode, regDev.body).toBe(201)

    return { user, jwt, auth, identity, deviceId, bundle, bundleProof }
  }

  it('registers verified PQ prekey bundles, rejects tampered bundles, enforces request policy, pops OTPKs atomically, and isolates sender copies', async () => {
    const alice = await setupIdentityAndDevice('chatalice')
    const bob = await setupIdentityAndDevice('chatbob')

    // Tampered prekey bundle (swapped X25519 key with old proof) is rejected by server
    const tampered = await app.inject({
      method: 'POST',
      url: `/api/proof/chat/identities/${alice.identity.id}/devices`,
      headers: { authorization: `Bearer ${alice.jwt}` },
      payload: {
        bundle: {
          ...alice.bundle,
          deviceId: crypto.randomUUID(),
          x25519SignedPrekey: bytesToBase64Url(new Uint8Array(randomBytes(32))),
        },
        bundleProof: alice.bundleProof,
      },
    })
    expect(tampered.statusCode).toBe(400)
    expect(tampered.json().error).toBe('bundle_proof_invalid')

    // Alice fetches Bob's bundle -> pops 1 one-time prekey atomically (keyId 1, then keyId 2)
    const b1 = await app.inject({
      method: 'GET',
      url: `/api/proof/chat/peers/${bob.identity.handle}/bundle`,
      headers: { authorization: `Bearer ${alice.jwt}` },
    })
    expect(b1.statusCode).toBe(200)
    expect(b1.json().device.oneTimePrekey.keyId).toBe(1)

    const b2 = await app.inject({
      method: 'GET',
      url: `/api/proof/chat/peers/${bob.identity.handle}/bundle`,
      headers: { authorization: `Bearer ${alice.jwt}` },
    })
    expect(b2.json().device.oneTimePrekey.keyId).toBe(2)

    // Default policy is 'requests' -> conversation starts as pending
    const open = await app.inject({
      method: 'POST',
      url: '/api/proof/chat/conversations',
      headers: { authorization: `Bearer ${alice.jwt}` },
      payload: { identityId: alice.identity.id, peer: bob.identity.handle },
    })
    expect(open.statusCode).toBe(201)
    expect(open.json().conversation.status).toBe('pending')
    const convId = open.json().conversation.id as string

    // Alice sends an encrypted message with an opaque envelope + sender self-copy
    const msgId = crypto.randomUUID()
    const send1 = await app.inject({
      method: 'POST',
      url: `/api/proof/chat/conversations/${convId}/messages`,
      headers: { authorization: `Bearer ${alice.jwt}` },
      payload: {
        identityId: alice.identity.id,
        messageId: msgId,
        senderDeviceId: alice.deviceId,
        recipientDeviceId: bob.deviceId,
        messageKind: 'message',
        hasProofSignature: true,
        envelopeJson: { v: 1, alg: 'pqxdh-x25519-mlkem768-dr-aes256gcm', iv: 'iv1', ciphertext: 'opaque-ct' },
        senderCopyJson: { v: 1, alg: 'aes-256-gcm-self', deviceId: alice.deviceId, iv: 'iv2', ciphertext: 'opaque-self' },
      },
    })
    expect(send1.statusCode).toBe(201)
    expect(send1.json().message.senderCopyJson).toBeTruthy()

    // Bob sees the message request, receives envelopeJson, and NEVER receives Alice's senderCopyJson
    const bobMsgs = await app.inject({
      method: 'GET',
      url: `/api/proof/chat/conversations/${convId}/messages?identityId=${bob.identity.id}`,
      headers: { authorization: `Bearer ${bob.jwt}` },
    })
    expect(bobMsgs.statusCode).toBe(200)
    expect(bobMsgs.json().messages).toHaveLength(1)
    expect(bobMsgs.json().messages[0].envelopeJson.ciphertext).toBe('opaque-ct')
    expect(bobMsgs.json().messages[0].senderCopyJson).toBeNull()

    // Alice cannot accept her own pending request; Bob accepts it
    const badAccept = await app.inject({
      method: 'POST',
      url: `/api/proof/chat/conversations/${convId}/respond`,
      headers: { authorization: `Bearer ${alice.jwt}` },
      payload: { identityId: alice.identity.id, action: 'accept' },
    })
    expect(badAccept.statusCode).toBe(403)

    const okAccept = await app.inject({
      method: 'POST',
      url: `/api/proof/chat/conversations/${convId}/respond`,
      headers: { authorization: `Bearer ${bob.jwt}` },
      payload: { identityId: bob.identity.id, action: 'accept' },
    })
    expect(okAccept.statusCode).toBe(200)
    expect(okAccept.json().conversation.status).toBe('accepted')

    // Bob switches privacy to 'attested_only' -> unattested Carol cannot start a chat
    const setPolicy = await app.inject({
      method: 'PUT',
      url: `/api/proof/chat/identities/${bob.identity.id}/settings`,
      headers: { authorization: `Bearer ${bob.jwt}` },
      payload: { contactPolicy: 'attested_only' },
    })
    expect(setPolicy.statusCode).toBe(200)

    const carol = await setupIdentityAndDevice('chatcarol')
    const carolOpen = await app.inject({
      method: 'POST',
      url: '/api/proof/chat/conversations',
      headers: { authorization: `Bearer ${carol.jwt}` },
      payload: { identityId: carol.identity.id, peer: bob.identity.handle },
    })
    expect(carolOpen.statusCode).toBe(403)
    expect(carolOpen.json().error).toBe('attestation_required')
  })
})
