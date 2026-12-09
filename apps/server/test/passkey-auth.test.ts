import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto'
import { isoBase64URL, isoCBOR } from '@simplewebauthn/server/helpers'
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import { TERMS_VERSION } from '@virvixr/shared'
import { config } from '../src/config.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

class TestPasskeyAuthenticator {
  readonly credentialIdBytes: Buffer
  readonly credentialId: string
  readonly privateKey: ReturnType<typeof generateKeyPairSync>['privateKey']
  readonly publicKeyCose: Buffer
  counter: number
  readonly backupEligible: boolean

  constructor(opts: { backupEligible?: boolean; initialCounter?: number } = {}) {
    this.credentialIdBytes = randomBytes(32)
    this.credentialId = isoBase64URL.fromBuffer(new Uint8Array(this.credentialIdBytes))
    this.backupEligible = opts.backupEligible ?? false
    this.counter = opts.initialCounter ?? 0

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

  private flags(at: boolean): number {
    let f = 0x01 | 0x04 // UP + UV
    if (this.backupEligible) f |= 0x08 | 0x10
    if (at) f |= 0x40
    return f
  }

  register(challenge: string, origin: string, rpId: string): RegistrationResponseJSON {
    const rpIdHash = createHash('sha256').update(rpId).digest()
    const signCount = Buffer.alloc(4)
    signCount.writeUInt32BE(this.counter, 0)
    const credLen = Buffer.alloc(2)
    credLen.writeUInt16BE(this.credentialIdBytes.length, 0)
    const authData = Buffer.concat([
      rpIdHash,
      Buffer.from([this.flags(true)]),
      signCount,
      Buffer.alloc(16, 0x22),
      credLen,
      this.credentialIdBytes,
      this.publicKeyCose,
    ])
    const attestationObject = Buffer.from(
      isoCBOR.encode(
        new Map<string, unknown>([
          ['fmt', 'none'],
          ['attStmt', new Map()],
          ['authData', new Uint8Array(authData)],
        ]),
      ),
    )
    const clientDataJSON = Buffer.from(
      JSON.stringify({ type: 'webauthn.create', challenge, origin, crossOrigin: false }),
    )
    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        attestationObject: isoBase64URL.fromBuffer(new Uint8Array(attestationObject)),
        clientDataJSON: isoBase64URL.fromBuffer(new Uint8Array(clientDataJSON)),
        transports: ['internal'],
      },
    }
  }

  authenticate(challenge: string, origin: string, rpId: string, counterOverride?: number): AuthenticationResponseJSON {
    if (counterOverride !== undefined) this.counter = counterOverride
    else if (!this.backupEligible) this.counter += 1

    const rpIdHash = createHash('sha256').update(rpId).digest()
    const signCount = Buffer.alloc(4)
    signCount.writeUInt32BE(this.counter, 0)
    const authData = Buffer.concat([rpIdHash, Buffer.from([this.flags(false)]), signCount])
    const clientDataJSON = Buffer.from(
      JSON.stringify({ type: 'webauthn.get', challenge, origin, crossOrigin: false }),
    )
    const clientDataHash = createHash('sha256').update(clientDataJSON).digest()
    const sig = cryptoSign('sha256', Buffer.concat([authData, clientDataHash]), this.privateKey)
    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        authenticatorData: isoBase64URL.fromBuffer(new Uint8Array(authData)),
        clientDataJSON: isoBase64URL.fromBuffer(new Uint8Array(clientDataJSON)),
        signature: isoBase64URL.fromBuffer(new Uint8Array(sig)),
      },
    }
  }
}

describe('LIV-293: Passkey-first WebAuthn account signup, discoverable login, replay protection & passwordless migration', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  const origin = config.proof.expectedOrigins[0]
  const rpId = config.proof.rpId

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
  })

  afterEach(async () => {
    await app.close()
  })

  it('registers a new account with a passkey (zero password), signs in via 1-tap discoverable passkey, rejects counter replay, and prevents removing the last passkey', async () => {
    const auth1 = new TestPasskeyAuthenticator({ backupEligible: false, initialCounter: 0 })

    // 1. Start passkey registration
    const regOptsRes = await app.inject({
      method: 'POST',
      url: '/api/auth/passkey/register/options',
      payload: { email: 'nova@virvi.dev', displayName: 'Nova Passkey', acceptTerms: TERMS_VERSION },
    })
    expect(regOptsRes.statusCode).toBe(200)
    const { challengeId, options } = regOptsRes.json()

    // 2. Verify attestation -> creates passwordless account & returns passkey JWT
    const regVerifyRes = await app.inject({
      method: 'POST',
      url: '/api/auth/passkey/register/verify',
      payload: {
        challengeId,
        label: 'MacBook Touch ID',
        response: auth1.register(options.challenge, origin, rpId),
      },
    })
    expect(regVerifyRes.statusCode).toBe(201)
    const regData = regVerifyRes.json()
    expect(regData.user).toMatchObject({ email: 'nova@virvi.dev', displayName: 'Nova Passkey' })
    expect(regData.accessToken).toBeTruthy()
    const authHeader = { authorization: `Bearer ${regData.accessToken}` }

    // 3. Discoverable 1-tap passkey login (no email supplied)
    const loginOptsRes = await app.inject({
      method: 'POST',
      url: '/api/auth/passkey/login/options',
      payload: {},
    })
    expect(loginOptsRes.statusCode).toBe(200)
    const login1 = loginOptsRes.json()

    const loginVerifyRes = await app.inject({
      method: 'POST',
      url: '/api/auth/passkey/login/verify',
      payload: {
        challengeId: login1.challengeId,
        response: auth1.authenticate(login1.options.challenge, origin, rpId, 5),
      },
    })
    expect(loginVerifyRes.statusCode).toBe(200)
    expect(loginVerifyRes.json().user.id).toBe(regData.user.id)

    // 4. Sign-count replay detection: reusing counter <= 5 fails with 401
    const replayOpts = (await app.inject({ method: 'POST', url: '/api/auth/passkey/login/options', payload: {} })).json()
    const replayRes = await app.inject({
      method: 'POST',
      url: '/api/auth/passkey/login/verify',
      payload: {
        challengeId: replayOpts.challengeId,
        response: auth1.authenticate(replayOpts.options.challenge, origin, rpId, 5),
      },
    })
    expect(replayRes.statusCode).toBe(401)
    expect(replayRes.json().error).toBe('passkey_replay_detected')

    // 5. List passkeys, rename, and guard against removing the only sign-in method
    const listRes = await app.inject({ method: 'GET', url: '/api/auth/passkeys', headers: authHeader })
    expect(listRes.statusCode).toBe(200)
    expect(listRes.json().hasPassword).toBe(false)
    expect(listRes.json().passkeys).toHaveLength(1)
    const pkId = listRes.json().passkeys[0].id as string

    const renameRes = await app.inject({
      method: 'PATCH',
      url: `/api/auth/passkeys/${pkId}`,
      headers: authHeader,
      payload: { label: 'Work MacBook' },
    })
    expect(renameRes.statusCode).toBe(200)
    expect(renameRes.json().passkey.label).toBe('Work MacBook')

    // Removing the only passkey when no password/OAuth/wallet exists -> 409 last_sign_in_method
    const blockedDel = await app.inject({ method: 'DELETE', url: `/api/auth/passkeys/${pkId}`, headers: authHeader })
    expect(blockedDel.statusCode).toBe(409)
    expect(blockedDel.json().error).toBe('last_sign_in_method')

    // 6. Add a second passkey -> now removing the first succeeds and revokes it for login
    const auth2 = new TestPasskeyAuthenticator({ backupEligible: true, initialCounter: 0 })
    const addOpts = (await app.inject({ method: 'POST', url: '/api/auth/passkeys/add/options', headers: authHeader })).json()
    const addVerify = await app.inject({
      method: 'POST',
      url: '/api/auth/passkeys/add/verify',
      headers: authHeader,
      payload: { challengeId: addOpts.challengeId, label: 'iPhone Face ID', response: auth2.register(addOpts.options.challenge, origin, rpId) },
    })
    expect(addVerify.statusCode).toBe(201)

    const delOk = await app.inject({ method: 'DELETE', url: `/api/auth/passkeys/${pkId}`, headers: authHeader })
    expect(delOk.statusCode).toBe(200)

    // Revoked passkey cannot sign in
    const afterRevokeOpts = (await app.inject({ method: 'POST', url: '/api/auth/passkey/login/options', payload: {} })).json()
    const afterRevokeRes = await app.inject({
      method: 'POST',
      url: '/api/auth/passkey/login/verify',
      payload: {
        challengeId: afterRevokeOpts.challengeId,
        response: auth1.authenticate(afterRevokeOpts.options.challenge, origin, rpId, 10),
      },
    })
    expect(afterRevokeRes.statusCode).toBe(401)
  })

  it('lets an existing password user add a passkey and remove their password safely', async () => {
    // Register with legacy password
    const pwReg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'legacy@virvi.dev', password: 'SuperSecretPassword123!', displayName: 'Legacy User' },
    })
    expect(pwReg.statusCode).toBe(201)
    const headers = { authorization: `Bearer ${pwReg.json().accessToken}` }

    // Cannot remove password before adding a passkey
    const noPk = await app.inject({ method: 'DELETE', url: '/api/auth/password', headers })
    expect(noPk.statusCode).toBe(409)
    expect(noPk.json().error).toBe('passkey_required')

    // Add a passkey
    const auth = new TestPasskeyAuthenticator({ backupEligible: true })
    const addOpts = (await app.inject({ method: 'POST', url: '/api/auth/passkeys/add/options', headers })).json()
    expect((await app.inject({
      method: 'POST',
      url: '/api/auth/passkeys/add/verify',
      headers,
      payload: { challengeId: addOpts.challengeId, label: 'YubiKey', response: auth.register(addOpts.options.challenge, origin, rpId) },
    })).statusCode).toBe(201)

    // Now password removal succeeds
    const removed = await app.inject({ method: 'DELETE', url: '/api/auth/password', headers })
    expect(removed.statusCode).toBe(200)
    expect(removed.json().hasPassword).toBe(false)

    // Stranger cannot rename/delete another user's passkey
    const stranger = await createUser({ name: 'Stranger' })
    const myList = (await app.inject({ method: 'GET', url: '/api/auth/passkeys', headers })).json()
    expect((await app.inject({
      method: 'DELETE',
      url: `/api/auth/passkeys/${myList.passkeys[0].id}`,
      headers: { authorization: `Bearer ${tokenFor(stranger)}` },
    })).statusCode).toBe(404)
  })

  it('prevents account & credentialId enumeration on login/options and serializes concurrent credential removals against lockout', async () => {
    // Register user with password + 1 passkey (exactly 2 sign-in methods)
    const pwReg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'enum-guard@virvi.dev', password: 'SuperSecretPassword123!', displayName: 'Guard User' },
    })
    expect(pwReg.statusCode).toBe(201)
    const headers = { authorization: `Bearer ${pwReg.json().accessToken}` }

    const auth = new TestPasskeyAuthenticator({ backupEligible: true })
    const addOpts = (await app.inject({ method: 'POST', url: '/api/auth/passkeys/add/options', headers })).json()
    const addRes = await app.inject({
      method: 'POST',
      url: '/api/auth/passkeys/add/verify',
      headers,
      payload: { challengeId: addOpts.challengeId, label: 'Primary Key', response: auth.register(addOpts.options.challenge, origin, rpId) },
    })
    expect(addRes.statusCode).toBe(201)
    const passkeyId = addRes.json().passkey.id as string

    // Unauthenticated login/options MUST NOT leak allowCredentials for registered vs unknown emails
    const registeredOpts = (await app.inject({
      method: 'POST',
      url: '/api/auth/passkey/login/options',
      payload: { email: 'enum-guard@virvi.dev' },
    })).json()
    const unknownOpts = (await app.inject({
      method: 'POST',
      url: '/api/auth/passkey/login/options',
      payload: { email: 'nobody-here@virvi.dev' },
    })).json()
    expect(registeredOpts.options.allowCredentials).toBeUndefined()
    expect(unknownOpts.options.allowCredentials).toBeUndefined()

    // Concurrent DELETE /api/auth/password + DELETE /api/auth/passkeys/:id must NOT leave 0 sign-in methods
    const [delPw, delPk] = await Promise.all([
      app.inject({ method: 'DELETE', url: '/api/auth/password', headers }),
      app.inject({ method: 'DELETE', url: `/api/auth/passkeys/${passkeyId}`, headers }),
    ])
    const statuses = [delPw.statusCode, delPk.statusCode].sort()
    expect(statuses).toEqual([200, 409])

    const after = (await app.inject({ method: 'GET', url: '/api/auth/passkeys', headers })).json()
    expect(after.passkeys.length + (after.hasPassword ? 1 : 0)).toBe(1)
  })
})
