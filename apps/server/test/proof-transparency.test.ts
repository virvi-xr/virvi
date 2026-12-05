import { describe, it, expect, beforeEach } from 'vitest'
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto'
import { isoBase64URL, isoCBOR } from '@simplewebauthn/server/helpers'
import type { RegistrationResponseJSON } from '@simplewebauthn/server'
import {
  computeTransparencyLeafHash,
  sha384Hex,
  verifyConsistencyProof,
  verifyInclusionProof,
} from '@virvixr/proof-verify'
import { config } from '../src/config.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

class TransparencyTestKey {
  readonly credentialIdBytes: Buffer
  readonly credentialId: string
  readonly privateKey: ReturnType<typeof generateKeyPairSync>['privateKey']
  readonly publicKeyCose: Buffer

  constructor() {
    this.credentialIdBytes = randomBytes(32)
    this.credentialId = isoBase64URL.fromBuffer(new Uint8Array(this.credentialIdBytes))
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    this.privateKey = privateKey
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
    const authData = Buffer.concat([rpIdHash, flags, signCount, Buffer.alloc(16, 0x55), credIdLen, this.credentialIdBytes, this.publicKeyCose])
    const attestationObject = Buffer.from(isoCBOR.encode(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData)]])))
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: params.challenge, origin: params.origin, crossOrigin: false }))
    return {
      id: this.credentialId, rawId: this.credentialId, type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: isoBase64URL.fromBuffer(new Uint8Array(clientDataJSON)), attestationObject: isoBase64URL.fromBuffer(new Uint8Array(attestationObject)), transports: ['usb'] },
    }
  }
}

describe('Virvi Proof RFC 6962 / SHA-384 Transparency Log API (LIV-274)', () => {
  const origin = config.proof.expectedOrigins[0]
  const rpId = config.proof.rpId

  beforeEach(async () => {
    await resetDb()
  })

  it('publishes verifiable checkpoints, offline inclusion proofs, and append-only consistency proofs', async () => {
    const app = await testApp()
    const user1 = await createUser({ email: 'tl-alice@test.dev' })
    const user2 = await createUser({ email: 'tl-bob@test.dev' })
    const jwt1 = tokenFor(user1)
    const jwt2 = tokenFor(user2)

    // 1. Empty transparency log checkpoint
    const emptyCp = await app.inject({ method: 'GET', url: '/api/v1/proof/transparency/checkpoint' })
    expect(emptyCp.statusCode).toBe(200)
    expect(emptyCp.json().treeSize).toBe(0)
    expect(emptyCp.json().rootHash).toBe(await sha384Hex(''))

    // 2. Create first identity (appends identity_created event -> treeSize = 1)
    const key1 = new TransparencyTestKey()
    const opt1 = (await app.inject({
      method: 'POST',
      url: '/api/proof/identities/create/options',
      headers: { authorization: `Bearer ${jwt1}` },
      payload: { handle: 'tl-alice', displayName: 'TL Alice' },
    })).json()
    const created1 = (await app.inject({
      method: 'POST',
      url: '/api/proof/identities/create/verify',
      headers: { authorization: `Bearer ${jwt1}` },
      payload: { ceremonyId: opt1.ceremonyId, response: key1.register({ challenge: opt1.options.challenge, origin, rpId }) },
    })).json()

    const cp1 = (await app.inject({ method: 'GET', url: '/api/v1/proof/transparency/checkpoint' })).json()
    expect(cp1.treeSize).toBe(1)
    expect(cp1.algorithm).toBe('SHA-384-RFC6962')

    // 3. Create second identity (appends another event -> treeSize = 2)
    const key2 = new TransparencyTestKey()
    const opt2 = (await app.inject({
      method: 'POST',
      url: '/api/proof/identities/create/options',
      headers: { authorization: `Bearer ${jwt2}` },
      payload: { handle: 'tl-bob', displayName: 'TL Bob' },
    })).json()
    const created2 = (await app.inject({
      method: 'POST',
      url: '/api/proof/identities/create/verify',
      headers: { authorization: `Bearer ${jwt2}` },
      payload: { ceremonyId: opt2.ceremonyId, response: key2.register({ challenge: opt2.options.challenge, origin, rpId }) },
    })).json()

    const cp2 = (await app.inject({ method: 'GET', url: '/api/v1/proof/transparency/checkpoint' })).json()
    expect(cp2.treeSize).toBe(2)
    expect(cp2.rootHash).not.toBe(cp1.rootHash)

    // 4. Verify offline inclusion proofs for BOTH events against cp2.rootHash
    for (const evId of [created1.event.id as string, created2.event.id as string]) {
      const incRes = await app.inject({ method: 'GET', url: `/api/v1/proof/transparency/inclusion/${evId}` })
      expect(incRes.statusCode).toBe(200)
      const inc = incRes.json()
      expect(inc.proof.rootHash).toBe(cp2.rootHash)
      expect(await computeTransparencyLeafHash(inc.entry)).toBe(inc.proof.leafHash)
      expect(await verifyInclusionProof(inc.proof)).toBe(true)
    }

    // 5. Verify append-only consistency proof from checkpoint 1 (size 1) -> checkpoint 2 (size 2)
    const consRes = await app.inject({ method: 'GET', url: '/api/v1/proof/transparency/consistency?first=1&second=2' })
    expect(consRes.statusCode).toBe(200)
    const cons = consRes.json()
    expect(cons.proof.firstRoot).toBe(cp1.rootHash)
    expect(cons.proof.secondRoot).toBe(cp2.rootHash)
    expect(await verifyConsistencyProof(cons.proof)).toBe(true)

    // 6. Reject invalid params cleanly
    expect((await app.inject({ method: 'GET', url: '/api/v1/proof/transparency/inclusion/not-a-uuid' })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: '/api/v1/proof/transparency/consistency?first=0' })).statusCode).toBe(400)
    expect((await app.inject({ method: 'GET', url: '/api/v1/proof/transparency/consistency?first=5' })).statusCode).toBe(400)

    await app.close()
  })
})
