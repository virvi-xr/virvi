import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto'
import { isoBase64URL, isoCBOR } from '@simplewebauthn/server/helpers'
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import { decodeProofFragment, verifyProof, type PublicKeyManifestV1 } from '@virvixr/proof-verify'
import { eq } from 'drizzle-orm'
import { Wallet } from 'ethers'
import { db } from '../src/db/connection.js'
import { beatReissueRequests, identitySecurityEvents } from '../src/db/schema.js'
import { assertProofConfig, config, proofConfigFrom } from '../src/config.js'
import { redactPairingCode } from '../src/app.js'
import { setBindingExternalIo } from '../src/proof/bindings.js'
import { canonicalJson, verifyEventChain } from '../src/proof/canonical.js'
import { validateHandle } from '../src/proof/handles.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

/**
 * Real ES256 (P-256) software WebAuthn authenticator simulator for end-to-end tests.
 * Produces real COSE public keys, valid authenticatorData flags (UP, UV, BE, BS, AT),
 * CBOR attestationObjects, and real ECDSA P-256 signatures verified by @simplewebauthn/server.
 */
class SoftwareAuthenticator {
  readonly credentialIdBytes: Buffer
  readonly credentialId: string
  readonly privateKey: ReturnType<typeof generateKeyPairSync>['privateKey']
  readonly publicKeyCose: Buffer
  readonly aaguid: Buffer
  readonly backupEligible: boolean
  readonly backupState: boolean
  counter: number

  constructor(opts: {
    backupEligible?: boolean
    backupState?: boolean
    initialCounter?: number
    aaguid?: Buffer
  } = {}) {
    this.credentialIdBytes = randomBytes(32)
    this.credentialId = isoBase64URL.fromBuffer(new Uint8Array(this.credentialIdBytes))
    this.backupEligible = opts.backupEligible ?? false
    this.backupState = opts.backupState ?? false
    this.counter = opts.initialCounter ?? 0
    this.aaguid = opts.aaguid ?? Buffer.alloc(16, 0x11)

    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    this.privateKey = privateKey
    const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string }
    const x = Buffer.from(jwk.x, 'base64url')
    const y = Buffer.from(jwk.y, 'base64url')

    // COSE_Key map for EC2 / ES256 / P-256
    const coseMap = new Map<number, unknown>([
      [1, 2], // kty: EC2
      [3, -7], // alg: ES256
      [-1, 1], // crv: P-256
      [-2, new Uint8Array(x)],
      [-3, new Uint8Array(y)],
    ])
    this.publicKeyCose = Buffer.from(isoCBOR.encode(coseMap))
  }

  private buildFlags(opts: { uv: boolean; at?: boolean }): number {
    let flags = 0x01 // UP
    if (opts.uv) flags |= 0x04 // UV
    if (this.backupEligible) flags |= 0x08 // BE
    if (this.backupState) flags |= 0x10 // BS
    if (opts.at) flags |= 0x40 // AT
    return flags
  }

  createRegistrationResponse(params: {
    challenge: string
    origin: string
    rpId: string
    uv?: boolean
    transports?: string[]
  }): RegistrationResponseJSON {
    const rpIdHash = createHash('sha256').update(params.rpId).digest()
    const flags = Buffer.from([this.buildFlags({ uv: params.uv ?? true, at: true })])
    const signCount = Buffer.alloc(4)
    signCount.writeUInt32BE(this.counter, 0)
    const credIdLen = Buffer.alloc(2)
    credIdLen.writeUInt16BE(this.credentialIdBytes.length, 0)

    const authData = Buffer.concat([
      rpIdHash,
      flags,
      signCount,
      this.aaguid,
      credIdLen,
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
      JSON.stringify({
        type: 'webauthn.create',
        challenge: params.challenge,
        origin: params.origin,
        crossOrigin: false,
      }),
    )

    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        attestationObject: isoBase64URL.fromBuffer(new Uint8Array(attestationObject)),
        clientDataJSON: isoBase64URL.fromBuffer(new Uint8Array(clientDataJSON)),
        transports: (params.transports ?? ['internal']) as RegistrationResponseJSON['response']['transports'],
      },
    }
  }

  createAuthenticationResponse(params: {
    challenge: string
    origin: string
    rpId: string
    uv?: boolean
    counterOverride?: number
  }): AuthenticationResponseJSON {
    if (params.counterOverride !== undefined) {
      this.counter = params.counterOverride
    } else if (!this.backupEligible) {
      this.counter += 1
    }

    const rpIdHash = createHash('sha256').update(params.rpId).digest()
    const flags = Buffer.from([this.buildFlags({ uv: params.uv ?? true, at: false })])
    const signCount = Buffer.alloc(4)
    signCount.writeUInt32BE(this.counter, 0)
    const authData = Buffer.concat([rpIdHash, flags, signCount])

    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: 'webauthn.get',
        challenge: params.challenge,
        origin: params.origin,
        crossOrigin: false,
      }),
    )
    const clientDataHash = createHash('sha256').update(clientDataJSON).digest()
    const signedData = Buffer.concat([authData, clientDataHash])
    const signature = cryptoSign('sha256', signedData, this.privateKey)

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

describe('Virvi Proof PR-1: config, handles, canonicalization', () => {
  it('validates RP ID and expected origins fail-closed in cloud and scalable modes', () => {
    const cloud = proofConfigFrom({}, 'cloud', 'https://virvi.io', 'https://api.virvi.io')
    expect(cloud.rpId).toBe('virvi.io')
    expect(cloud.expectedOrigins).toEqual(['https://virvi.io', 'https://api.virvi.io'])
    expect(() => assertProofConfig({ mode: 'cloud', proof: cloud })).not.toThrow()

    const badLocal = proofConfigFrom({ PROOF_RP_ID: 'localhost' }, 'cloud', 'http://localhost:3010', 'http://localhost:3010')
    expect(() => assertProofConfig({ mode: 'cloud', proof: badLocal })).toThrow(/registered domain/)

    const badOrigin = proofConfigFrom(
      { PROOF_RP_ID: 'virvi.io', PROOF_EXPECTED_ORIGINS: 'https://evil.example' },
      'cloud',
      'https://virvi.io',
      'https://api.virvi.io',
    )
    expect(() => assertProofConfig({ mode: 'cloud', proof: badOrigin })).toThrow(/does not match PROOF_RP_ID/)

    const badHttp = proofConfigFrom(
      { PROOF_RP_ID: 'virvi.io', PROOF_EXPECTED_ORIGINS: 'http://virvi.io' },
      'scalable',
      'https://virvi.io',
      'https://api.virvi.io',
    )
    expect(() => assertProofConfig({ mode: 'scalable', proof: badHttp })).toThrow(/https:\/\//)
  })

  it('enforces strict ASCII handles and blocks homoglyphs and reserved names', () => {
    expect(validateHandle('unknower')).toEqual({ ok: true, handle: 'unknower' })
    expect(validateHandle('Steven-W')).toEqual({ ok: true, handle: 'steven-w' })

    // Unicode confusable (Cyrillic 'о' in 'unknоwer')
    expect(validateHandle('unkn\u043ewer').ok).toBe(false)
    // Consecutive hyphens, leading/trailing hyphens, too short
    expect(validateHandle('ab').ok).toBe(false)
    expect(validateHandle('-abc').ok).toBe(false)
    expect(validateHandle('abc-').ok).toBe(false)
    expect(validateHandle('ab--cd').ok).toBe(false)
    // Reserved handles
    for (const reserved of ['admin', 'virvi', 'manage', 'proof', 'api', 'security', 'root']) {
      expect(validateHandle(reserved).ok, reserved).toBe(false)
    }
  })

  it('produces deterministic RFC 8785 canonical JSON', () => {
    const a = canonicalJson({ b: 2, a: [3, { z: true, a: null }] })
    const b = canonicalJson({ a: [3, { a: null, z: true }], b: 2 })
    expect(a).toBe(b)
    expect(a).toBe('{"a":[3,{"a":null,"z":true}],"b":2}')
  })
})

describe('Virvi Proof PR-1: WebAuthn identity lifecycle, step-up enforcement & public profiles', () => {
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

  async function createIdentity(jwt: string, authn: SoftwareAuthenticator, handle = 'unknower', displayName = 'Unknower') {
    const optRes = await app.inject({
      method: 'POST',
      url: '/api/proof/identities/create/options',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { handle, displayName, bio: 'Creator of Virvi', credentialLabel: 'iPhone Passkey' },
    })
    expect(optRes.statusCode).toBe(200)
    const { ceremonyId, options } = optRes.json()

    const response = authn.createRegistrationResponse({
      challenge: options.challenge,
      origin,
      rpId,
      uv: true,
    })

    const verRes = await app.inject({
      method: 'POST',
      url: '/api/proof/identities/create/verify',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { ceremonyId, response },
    })
    expect(verRes.statusCode).toBe(201)
    return verRes.json()
  }

  async function stepUp(
    jwt: string,
    identityId: string,
    authn: SoftwareAuthenticator,
    action: 'credential_enroll' | 'credential_revoke' | 'profile_update',
    targetCredentialId?: string,
    opts?: { uv?: boolean; counterOverride?: number },
  ) {
    const optRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/step-up/options`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { action, ...(targetCredentialId ? { targetCredentialId } : {}) },
    })
    if (optRes.statusCode !== 200) return { statusCode: optRes.statusCode, body: optRes.json() }
    const { ceremonyId, options } = optRes.json()

    const response = authn.createAuthenticationResponse({
      challenge: options.challenge,
      origin,
      rpId,
      uv: opts?.uv ?? true,
      counterOverride: opts?.counterOverride,
    })

    const verRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/step-up/verify`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { ceremonyId, response },
    })
    return { statusCode: verRes.statusCode, body: verRes.json(), ceremonyId, response }
  }

  it('creates a pseudonymous identity with synced passkey, enrolls a device-bound key with step-up, revokes the first, and serves verified public manifest', async () => {
    const user = await createUser({ email: 'private@example.com', wallet: '0x00000000000000000000000000000000000000aa' })
    const jwt = tokenFor(user)

    // 1. Check handle availability publicly (no auth)
    const availBefore = await app.inject({ method: 'GET', url: '/api/proof/handle-available?handle=unknower' })
    expect(availBefore.statusCode).toBe(200)
    expect(availBefore.headers['cache-control']).toBe('no-store')
    expect(availBefore.json()).toMatchObject({ available: true, valid: true, handle: 'unknower' })

    // 2. Register genesis synced passkey (BE=true, BS=true)
    const syncedPasskey = new SoftwareAuthenticator({ backupEligible: true, backupState: true })
    const created = await createIdentity(jwt, syncedPasskey, 'unknower', 'Unknower')
    expect(created.identity.urn).toMatch(/^urn:virvi:identity:/)
    expect(created.identity.genesisFingerprint).toHaveLength(96) // SHA-384 hex
    expect(created.credential.storageClass).toBe('synced')
    expect(created.credential.backupEligible).toBe(true)
    expect(created.credential.backupState).toBe(true)
    expect(created.credential.algorithm).toBe('ES256')
    expect(created.credential.publicKeyJwk).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256' })
    expect(created.event.seq).toBe(1)
    expect(created.event.prevEventHash).toBeNull()

    // 3. Stolen session JWT alone CANNOT enroll, revoke, or edit profile
    const enrollNoStepUp = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${created.identity.id}/credentials/enroll/options`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { label: 'Attacker Key' },
    })
    expect(enrollNoStepUp.statusCode).toBe(403)
    expect(enrollNoStepUp.json().error).toBe('step_up_required')

    const revokeNoStepUp = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${created.identity.id}/credentials/${created.credential.id}/revoke`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { reason: 'hijack' },
    })
    // Last active credential check OR step-up check refuses it
    expect([403, 409]).toContain(revokeNoStepUp.statusCode)

    const patchNoStepUp = await app.inject({
      method: 'PATCH',
      url: `/api/proof/identities/${created.identity.id}`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { displayName: 'Impersonator' },
    })
    expect(patchNoStepUp.statusCode).toBe(403)
    expect(patchNoStepUp.json().error).toBe('step_up_required')

    // 4. Cannot start revoke step-up for the last active credential
    const lastKeyStepUp = await stepUp(jwt, created.identity.id, syncedPasskey, 'credential_revoke', created.credential.id)
    expect(lastKeyStepUp.statusCode).toBe(409)
    expect(lastKeyStepUp.body.error).toBe('last_active_credential')

    // 5. Step-up with synced passkey (counter stays 0) & enroll a device-bound YubiKey (BE=false, BS=false)
    const suEnroll = await stepUp(jwt, created.identity.id, syncedPasskey, 'credential_enroll')
    expect(suEnroll.statusCode).toBe(200)
    const { stepUpToken } = suEnroll.body

    // Replaying the same step-up ceremony must fail
    const replayStepUp = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${created.identity.id}/step-up/verify`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { ceremonyId: suEnroll.ceremonyId, response: suEnroll.response },
    })
    expect(replayStepUp.statusCode).toBe(410)

    // Using credential_enroll step-up token for profile_update must fail
    const wrongAction = await app.inject({
      method: 'PATCH',
      url: `/api/proof/identities/${created.identity.id}`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken, displayName: 'Wrong Action' },
    })
    expect(wrongAction.statusCode).toBe(403)
    expect(wrongAction.json().error).toBe('step_up_action_mismatch')

    const enrollOptsRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${created.identity.id}/credentials/enroll/options`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken, label: 'YubiKey 5C', authenticatorPreference: 'security_key' },
    })
    expect(enrollOptsRes.statusCode).toBe(200)
    const enrollOpts = enrollOptsRes.json()
    // Hardware security key preference sets cross-platform + security-key hint + distinct user.id so password managers never overwrite genesis key
    expect(enrollOpts.options.authenticatorSelection?.authenticatorAttachment).toBe('cross-platform')
    expect(enrollOpts.options.hints).toEqual(['security-key'])
    expect(enrollOpts.options.user.id).not.toBe(Buffer.from(created.identity.urn, 'utf8').toString('base64url'))

    const yubikey = new SoftwareAuthenticator({ backupEligible: false, backupState: false, initialCounter: 5 })
    const ykReg = yubikey.createRegistrationResponse({
      challenge: enrollOpts.options.challenge,
      origin,
      rpId,
      uv: true,
      transports: ['usb', 'nfc'],
    })

    const enrollVerify = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${created.identity.id}/credentials/enroll/verify`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { ceremonyId: enrollOpts.ceremonyId, stepUpToken, response: ykReg },
    })
    expect(enrollVerify.statusCode).toBe(201)
    const enrolled = enrollVerify.json()
    expect(enrolled.credential.storageClass).toBe('device_bound')
    expect(enrolled.credential.authorizedByCredentialId).toBe(created.credential.id)
    expect(enrolled.event.seq).toBe(2)
    expect(enrolled.event.prevEventHash).toBe(created.event.eventHash)

    // 5b. Anti-self-lockout: revoking syncedPasskey CANNOT be authorized by syncedPasskey itself!
    const selfRevokeOpt = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${created.identity.id}/step-up/options`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: { action: 'credential_revoke', targetCredentialId: created.credential.id },
      })
    ).json()
    // allowCredentials excludes the target credential so browsers only offer remaining active keys
    expect(selfRevokeOpt.options.allowCredentials.map((c: { id: string }) => c.id)).toEqual([yubikey.credentialId])
    const selfRevokeAttempt = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${created.identity.id}/step-up/verify`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        ceremonyId: selfRevokeOpt.ceremonyId,
        response: syncedPasskey.createAuthenticationResponse({
          challenge: selfRevokeOpt.options.challenge,
          origin,
          rpId,
          uv: true,
        }),
      },
    })
    expect(selfRevokeAttempt.statusCode).toBe(409)
    expect(selfRevokeAttempt.json().error).toBe('cannot_self_revoke_credential')

    // 6. Step-up using the YubiKey and revoke the first synced passkey
    const suRevoke = await stepUp(jwt, created.identity.id, yubikey, 'credential_revoke', created.credential.id)
    expect(suRevoke.statusCode).toBe(200)

    // Trying to revoke the YubiKey using a token bound to the synced passkey must fail
    const wrongTarget = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${created.identity.id}/credentials/${enrolled.credential.id}/revoke`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: suRevoke.body.stepUpToken, reason: 'wrong target' },
    })
    expect(wrongTarget.statusCode).toBe(403)
    expect(wrongTarget.json().error).toBe('step_up_target_mismatch')

    const revokedRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${created.identity.id}/credentials/${created.credential.id}/revoke`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: suRevoke.body.stepUpToken, reason: 'Moved to hardware key' },
    })
    expect(revokedRes.statusCode).toBe(200)
    expect(revokedRes.json().credential.status).toBe('revoked')
    expect(revokedRes.json().event.seq).toBe(3)
    expect(revokedRes.json().event.prevEventHash).toBe(enrolled.event.eventHash)

    // 7. Device-bound counter regression must be detected and rejected
    const clonedStepUp = await stepUp(jwt, created.identity.id, yubikey, 'profile_update', undefined, {
      counterOverride: 6, // same as current counter (was incremented to 6 during revoke step-up)
    })
    expect(clonedStepUp.statusCode).toBe(409)
    expect(clonedStepUp.body.error).toBe('counter_regression')

    // 8. Public profile lookup by handle AND by immutable URN works without auth & leaks zero private fields
    const pubByHandle = await app.inject({ method: 'GET', url: '/api/proof/profiles/unknower' })
    expect(pubByHandle.statusCode).toBe(200)
    expect(pubByHandle.headers['cache-control']).toBe('no-store')
    const profileBody = pubByHandle.json()
    expect(profileBody.identity.urn).toBe(created.identity.urn)
    expect(profileBody.continuity.chainValid).toBe(true)
    expect(profileBody.continuity.eventCount).toBe(3)
    expect(profileBody.continuity.activeCredentialCount).toBe(1)
    expect(profileBody.continuity.deviceBoundCredentialCount).toBe(1)
    expect(profileBody.continuity.revokedCredentialCount).toBe(1)
    expect(JSON.stringify(profileBody)).not.toContain(user.id)
    expect(JSON.stringify(profileBody)).not.toContain('private@example.com')
    expect(JSON.stringify(profileBody)).not.toContain('0x00000000000000000000000000000000000000aa')

    const pubByUrn = await app.inject({
      method: 'GET',
      url: `/api/proof/profiles/${encodeURIComponent(created.identity.urn)}`,
    })
    expect(pubByUrn.statusCode).toBe(200)
    expect(pubByUrn.json().identity.handle).toBe('unknower')

    // 8b. Avatar & banner media upload: rejects SVG/HTML, accepts raster PNG → EXIF-stripped WebP, and saves via step-up
    const svgReject = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${created.identity.id}/media`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        kind: 'avatar',
        fileData: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64'),
      },
    })
    expect([400, 415]).toContain(svgReject.statusCode)

    // Tiny valid 1x1 PNG (the checksums must be right: the upload decodes strictly and refuses a damaged file)
    const tinyPngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='
    const avatarUpload = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${created.identity.id}/media`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { kind: 'avatar', fileData: `data:image/png;base64,${tinyPngBase64}` },
    })
    expect(avatarUpload.statusCode).toBe(201)
    expect(avatarUpload.json().width).toBe(400)
    expect(avatarUpload.json().height).toBe(400)

    const bannerUpload = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${created.identity.id}/media`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { kind: 'banner', fileData: tinyPngBase64 },
    })
    expect(bannerUpload.statusCode).toBe(201)
    expect(bannerUpload.json().width).toBe(1500)
    expect(bannerUpload.json().height).toBe(500)

    const suProfile = await stepUp(jwt, created.identity.id, yubikey, 'profile_update')
    expect(suProfile.statusCode).toBe(200)
    const patchMedia = await app.inject({
      method: 'PATCH',
      url: `/api/proof/identities/${created.identity.id}`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        stepUpToken: suProfile.body.stepUpToken,
        avatarUrl: avatarUpload.json().url,
        bannerUrl: bannerUpload.json().url,
      },
    })
    expect(patchMedia.statusCode).toBe(200)
    expect(patchMedia.json().identity.avatarUrl).toBe(avatarUpload.json().url)
    expect(patchMedia.json().identity.bannerUrl).toBe(bannerUpload.json().url)

    // 9. Public downloadable key manifest works without auth
    const manifestRes = await app.inject({
      method: 'GET',
      url: '/api/proof/profiles/unknower/manifest.json?download=1',
    })
    expect(manifestRes.statusCode).toBe(200)
    expect(manifestRes.headers['content-disposition']).toContain('virvi-proof-unknower.manifest.json')
    expect(manifestRes.json()).toMatchObject({
      manifestVersion: 1,
      hashAlgorithm: 'SHA-384',
      identity: { urn: created.identity.urn, handle: 'unknower' },
      continuity: { chainValid: true, eventCount: 4 },
    })

    // 10. Tampering with a stored continuity event breaks SHA-384 chain verification
    const rows = await db
      .select()
      .from(identitySecurityEvents)
      .where(eq(identitySecurityEvents.identityId, created.identity.id))
    expect(verifyEventChain(created.identity.urn, rows).valid).toBe(true)

    await db
      .update(identitySecurityEvents)
      .set({ payload: { tampered: true } })
      .where(eq(identitySecurityEvents.id, rows[1].id))

    const tamperedProfile = await app.inject({ method: 'GET', url: '/api/proof/profiles/unknower' })
    expect(tamperedProfile.json().continuity.chainValid).toBe(false)
    expect(tamperedProfile.json().continuity.brokenAtSeq).toBe(2)
  })

  it('rejects registrations and step-ups without User Verification (UV=false) and enforces cross-account isolation', async () => {
    const alice = await createUser()
    const bob = await createUser()
    const aliceJwt = tokenFor(alice)
    const bobJwt = tokenFor(bob)

    // Registration with UV=false must be rejected
    const optRes = await app.inject({
      method: 'POST',
      url: '/api/proof/identities/create/options',
      headers: { authorization: `Bearer ${aliceJwt}` },
      payload: { handle: 'alice-key', displayName: 'Alice' },
    })
    const { ceremonyId, options } = optRes.json()
    const key = new SoftwareAuthenticator({ backupEligible: false, backupState: false })
    const noUvReg = key.createRegistrationResponse({
      challenge: options.challenge,
      origin,
      rpId,
      uv: false,
    })
    const rejectRes = await app.inject({
      method: 'POST',
      url: '/api/proof/identities/create/verify',
      headers: { authorization: `Bearer ${aliceJwt}` },
      payload: { ceremonyId, response: noUvReg },
    })
    expect([400, 403]).toContain(rejectRes.statusCode)

    // Valid UV=true registration succeeds
    const created = await createIdentity(aliceJwt, key, 'alice-key', 'Alice')

    // Step-up with UV=false must be rejected
    const noUvStepUp = await stepUp(aliceJwt, created.identity.id, key, 'profile_update', undefined, { uv: false })
    expect([400, 403]).toContain(noUvStepUp.statusCode)

    // Cross-account: Bob cannot view or mutate Alice's identity
    const bobList = await app.inject({
      method: 'GET',
      url: '/api/proof/me/identities',
      headers: { authorization: `Bearer ${bobJwt}` },
    })
    expect(bobList.statusCode).toBe(200)
    expect(bobList.json().identities).toEqual([])

    const bobStepUp = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${created.identity.id}/step-up/options`,
      headers: { authorization: `Bearer ${bobJwt}` },
      payload: { action: 'profile_update' },
    })
    expect(bobStepUp.statusCode).toBe(404)
  })

  it('issues a Quick Proof v1 artifact with fresh UV, verifies it 100% offline with @virvixr/proof-verify, and serves opt-in short links', async () => {
    const user = await createUser()
    const jwt = tokenFor(user)
    const key = new SoftwareAuthenticator({ backupEligible: false, backupState: false, initialCounter: 1 })
    const created = await createIdentity(jwt, key, 'quick-signer', 'Quick Signer')

    // 1. Start Quick Proof ceremony with bound recipient/platform/context and opt-in short link
    const optRes = await app.inject({
      method: 'POST',
      url: '/api/proof/quick/options',
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        identityId: created.identity.id,
        recipient: 'alice@example.com',
        platform: 'decentraland',
        description: 'Confirming event host identity',
        ttlSeconds: 300,
        createShortLink: true,
      },
    })
    expect(optRes.statusCode).toBe(200)
    const { ceremonyId, options } = optRes.json()

    // 2. Sign with fresh UV=true
    const assertion = key.createAuthenticationResponse({
      challenge: options.challenge,
      origin,
      rpId,
      uv: true,
    })

    const completeRes = await app.inject({
      method: 'POST',
      url: '/api/proof/quick/complete',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { ceremonyId, response: assertion },
    })
    expect(completeRes.statusCode).toBe(201)
    const issued = completeRes.json()
    expect(issued.proof.version).toBe(1)
    expect(issued.proof.mode).toBe('quick')
    expect(issued.proof.identity).toBe(created.identity.urn)
    expect(issued.proof.context).toEqual({
      platform: 'decentraland',
      recipient: 'alice@example.com',
      description: 'Confirming event host identity',
    })
    expect(issued.shortCode).toMatch(/^[A-Za-z0-9_-]{20,}$/)
    expect(issued.shareUrl).toContain(`/proof/verify/?code=${issued.shortCode}`)
    expect(issued.fragmentUrl).toContain('#proof=')

    // 3. Replaying the same Quick Proof ceremony must fail (atomic consumption)
    const replay = await app.inject({
      method: 'POST',
      url: '/api/proof/quick/complete',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { ceremonyId, response: assertion },
    })
    expect(replay.statusCode).toBe(410)

    // 4. Fetch the downloaded manifest & verify the proof 100% offline via @virvixr/proof-verify
    const manifestRes = await app.inject({
      method: 'GET',
      url: '/api/proof/profiles/quick-signer/manifest.json',
    })
    expect(manifestRes.statusCode).toBe(200)
    const manifest = manifestRes.json() as PublicKeyManifestV1

    const offlineActive = await verifyProof(issued.proof, {
      manifest,
      expectedOrigins: config.proof.expectedOrigins,
      expectedRpId: config.proof.rpId,
    })
    expect(offlineActive.overallStatus).toBe('valid')
    expect(offlineActive.cryptographicallyValid).toBe(true)
    expect(offlineActive.details?.manifestChainValid).toBe(true)

    // 5. Self-contained #proof= fragment decodes and verifies identically offline
    const hashPart = issued.fragmentUrl.slice(issued.fragmentUrl.indexOf('#proof='))
    const decodedJson = decodeProofFragment(hashPart)
    const offlineFromFragment = await verifyProof(decodedJson, {
      manifest,
      expectedOrigins: config.proof.expectedOrigins,
      expectedRpId: config.proof.rpId,
    })
    expect(offlineFromFragment.overallStatus).toBe('valid')

    // 6. Expired proof reports "Authentic signature · Expired", NOT invalid
    const offlineExpired = await verifyProof(issued.proof, {
      manifest,
      expectedOrigins: config.proof.expectedOrigins,
      expectedRpId: config.proof.rpId,
      nowSeconds: issued.proof.expiresAt + 600,
    })
    expect(offlineExpired.overallStatus).toBe('valid_expired')
    expect(offlineExpired.cryptographicallyValid).toBe(true)
    expect(offlineExpired.headline).toBe('Authentic signature · Expired')

    // 7. Modifying any bound claim invalidates the offline verification
    const tampered = { ...issued.proof, context: { ...issued.proof.context, recipient: 'mallory' } }
    const offlineTampered = await verifyProof(tampered, {
      manifest,
      expectedOrigins: config.proof.expectedOrigins,
      expectedRpId: config.proof.rpId,
    })
    expect(offlineTampered.overallStatus).toBe('invalid')
    expect(offlineTampered.errorCode).toBe('CHALLENGE_MISMATCH')

    // 8. Public short-link reference returns the full signed artifact without auth
    const shortRes = await app.inject({
      method: 'GET',
      url: `/api/proof/artifacts/${issued.shortCode}`,
    })
    expect(shortRes.statusCode).toBe(200)
    expect(shortRes.headers['cache-control']).toBe('no-store')
    expect(shortRes.json().proof).toEqual(issued.proof)
  })

  it('supports unauthenticated Live Challenge-Response, atomic single-use race safety, server-assisted verify, and URL log redaction (LIV-270)', async () => {
    // Log redaction check for sensitive challenge/short-link codes
    expect(redactPairingCode('/api/proof/challenges/abc123SECRET')).toBe('/api/proof/challenges/:code')
    expect(redactPairingCode('/api/proof/artifacts/xyz789SECRET')).toBe('/api/proof/artifacts/:code')
    expect(redactPairingCode('/proof/challenge/abc123SECRET/')).toBe('/proof/challenge/:code/')
    expect(redactPairingCode('/proof/v/xyz789SECRET/')).toBe('/proof/v/:code/')

    const alice = await createUser()
    const bob = await createUser()
    const aliceJwt = tokenFor(alice)
    const bobJwt = tokenFor(bob)
    const aliceKey = new SoftwareAuthenticator({ backupEligible: true, backupState: true })
    const created = await createIdentity(aliceJwt, aliceKey, 'live-alice', 'Live Alice')

    // 1. Unauthenticated recipient creates a Live Challenge targeting Alice
    const chalRes = await app.inject({
      method: 'POST',
      url: '/api/proof/challenges',
      payload: {
        target: 'live-alice',
        purpose: 'identity-verification',
        platform: 'discord',
        recipient: 'bob-recipient',
        description: 'Confirming identity before sponsor wire',
        ttlSeconds: 300,
      },
    })
    expect(chalRes.statusCode).toBe(201)
    expect(chalRes.headers['cache-control']).toBe('no-store')
    const chal = chalRes.json()
    expect(chal.status).toBe('pending')
    expect(chal.nonce.length).toBeGreaterThanOrEqual(43) // >= 256 bits
    expect(chal.challengeUrl).toContain(`/proof/challenge/${chal.challengeCode}/`)

    // 2. Unauthenticated GET returns Referrer-Policy: no-referrer & pending status
    const pollBefore = await app.inject({
      method: 'GET',
      url: `/api/proof/challenges/${chal.challengeCode}`,
    })
    expect(pollBefore.statusCode).toBe(200)
    expect(pollBefore.headers['referrer-policy']).toBe('no-referrer')
    expect(pollBefore.headers['cache-control']).toBe('no-store')
    expect(pollBefore.json().status).toBe('pending')

    // 3. Bob (who does not own Alice's identity) cannot fulfill Alice's challenge
    const bobOpt = await app.inject({
      method: 'POST',
      url: `/api/proof/challenges/${chal.challengeCode}/options`,
      headers: { authorization: `Bearer ${bobJwt}` },
    })
    expect(bobOpt.statusCode).toBe(403)
    expect(bobOpt.json().error).toBe('challenge_identity_mismatch')

    // 4. Concurrency race test: two simultaneous respond attempts — EXACTLY ONE succeeds (201), the other gets 409
    const opt1 = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/challenges/${chal.challengeCode}/options`,
        headers: { authorization: `Bearer ${aliceJwt}` },
      })
    ).json()
    const opt2 = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/challenges/${chal.challengeCode}/options`,
        headers: { authorization: `Bearer ${aliceJwt}` },
      })
    ).json()

    const resp1 = aliceKey.createAuthenticationResponse({ challenge: opt1.options.challenge, origin, rpId, uv: true })
    const resp2 = aliceKey.createAuthenticationResponse({ challenge: opt2.options.challenge, origin, rpId, uv: true })

    const [r1, r2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/proof/challenges/${chal.challengeCode}/respond`,
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: { ceremonyId: opt1.ceremonyId, response: resp1 },
      }),
      app.inject({
        method: 'POST',
        url: `/api/proof/challenges/${chal.challengeCode}/respond`,
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: { ceremonyId: opt2.ceremonyId, response: resp2 },
      }),
    ])

    const statuses = [r1.statusCode, r2.statusCode].sort()
    expect(statuses).toEqual([201, 409])
    const winner = (r1.statusCode === 201 ? r1 : r2).json()
    expect(winner.status).toBe('fulfilled')
    expect(winner.proof.mode).toBe('live')
    expect(winner.proof.challenge).toBe(chal.nonce)
    expect(winner.verifyUrl).toContain(`/proof/v/${winner.shortCode}/`)

    // 5. Recipient polls without auth and independently verifies offline against manifest + nonce
    const pollAfter = await app.inject({
      method: 'GET',
      url: `/api/proof/challenges/${chal.challengeCode}`,
    })
    expect(pollAfter.statusCode).toBe(200)
    expect(pollAfter.json().status).toBe('fulfilled')
    const returnedProof = pollAfter.json().proof

    const manifest = (
      await app.inject({ method: 'GET', url: '/api/proof/profiles/live-alice/manifest.json' })
    ).json() as PublicKeyManifestV1

    const verified = await verifyProof(returnedProof, {
      manifest,
      expectedChallenge: chal.nonce,
      expectedIdentity: created.identity.urn,
      expectedOrigins: config.proof.expectedOrigins,
      expectedRpId: config.proof.rpId,
    })
    expect(verified.overallStatus).toBe('valid')
    expect(verified.cryptographicallyValid).toBe(true)

    // Wrong expectedChallenge is rejected cleanly
    const wrongChal = await verifyProof(returnedProof, {
      manifest,
      expectedChallenge: 'wrong-nonce-' + 'x'.repeat(32),
      expectedOrigins: config.proof.expectedOrigins,
      expectedRpId: config.proof.rpId,
    })
    expect(wrongChal.overallStatus).toBe('invalid')
    expect(wrongChal.errorCode).toBe('CHALLENGE_MISMATCH')

    // 6. Server-assisted verification returns live freshness, recipientMatch, and challengeMatch
    const serverVerifyOk = await app.inject({
      method: 'POST',
      url: '/api/proof/proofs/verify',
      payload: {
        proof: returnedProof,
        expectedChallenge: chal.nonce,
        expectedIdentity: created.identity.urn,
        expectedRecipient: 'bob-recipient',
      },
    })
    expect(serverVerifyOk.statusCode).toBe(200)
    expect(serverVerifyOk.json()).toMatchObject({
      registryFreshness: 'live',
      recipientMatch: 'matched',
      challengeMatch: 'matched',
      verification: { overallStatus: 'valid', cryptographicallyValid: true },
      identity: { urn: created.identity.urn, handle: 'live-alice', continuityChainValid: true, incidentCount: 0 },
    })

    const serverVerifyMismatch = await app.inject({
      method: 'POST',
      url: '/api/proof/proofs/verify',
      payload: {
        proof: returnedProof,
        expectedRecipient: 'different-person',
      },
    })
    expect(serverVerifyMismatch.statusCode).toBe(200)
    expect(serverVerifyMismatch.json().recipientMatch).toBe('mismatch')
  })

  it('verifies SIWE, DNS TXT & Website Genesis anchoring, Compromised Wallet Reports with BEAT Reissue evidence, and Disputed Binding conflict detection (LIV-271)', async () => {
    try {
      const alice = await createUser()
      const bob = await createUser()
      const aliceJwt = tokenFor(alice)
      const bobJwt = tokenFor(bob)
      const aliceKey = new SoftwareAuthenticator({ backupEligible: false, backupState: false, initialCounter: 1 })
      const bobKey = new SoftwareAuthenticator({ backupEligible: true, backupState: true })

      const aliceId = (await createIdentity(aliceJwt, aliceKey, 'bind-alice', 'Bind Alice')).identity
      const bobId = (await createIdentity(bobJwt, bobKey, 'bind-bob', 'Bind Bob')).identity

      // Helper for fresh WebAuthn UV step-up targeting either a binding action or specific bindingId
      async function bindingStepUp(
        jwt: string,
        key: SoftwareAuthenticator,
        identityId: string,
        action: 'binding_add' | 'binding_revoke' | 'binding_compromise',
        targetBindingId?: string,
      ): Promise<string> {
        const optRes = await app.inject({
          method: 'POST',
          url: `/api/proof/identities/${identityId}/step-up/options`,
          headers: { authorization: `Bearer ${jwt}` },
          payload: { action, targetBindingId },
        })
        expect(optRes.statusCode).toBe(200)
        const { ceremonyId, options } = optRes.json()
        const response = key.createAuthenticationResponse({ challenge: options.challenge, origin, rpId, uv: true })
        const verRes = await app.inject({
          method: 'POST',
          url: `/api/proof/identities/${identityId}/step-up/verify`,
          headers: { authorization: `Bearer ${jwt}` },
          payload: { ceremonyId, response },
        })
        expect(verRes.statusCode).toBe(200)
        return verRes.json().stepUpToken as string
      }

      // 1. Unauthorized binding attempt without fresh WebAuthn step-up is rejected (403)
      const ethWallet = Wallet.createRandom()
      const noStepUp = await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${aliceId.id}/bindings/start`,
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: { kind: 'ethereum', target: ethWallet.address },
      })
      expect(noStepUp.statusCode).toBe(403)

      // 2. Dual-proof SIWE (EIP-4361) Ethereum wallet binding
      const addToken = await bindingStepUp(aliceJwt, aliceKey, aliceId.id, 'binding_add')
      const startSiwe = await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${aliceId.id}/bindings/start`,
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: { stepUpToken: addToken, kind: 'ethereum', target: ethWallet.address },
      })
      expect(startSiwe.statusCode).toBe(200)
      const siweChallenge = startSiwe.json()
      expect(siweChallenge.instructions.siweMessage).toContain(aliceId.urn)
      expect(siweChallenge.instructions.siweMessage).toContain(ethWallet.address)

      // 2a. Wrong wallet signature is rejected without consuming valid ownership
      const wrongWallet = Wallet.createRandom()
      const badSig = await wrongWallet.signMessage(siweChallenge.instructions.siweMessage)
      const badComplete = await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${aliceId.id}/bindings/complete`,
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: {
          ceremonyId: siweChallenge.ceremonyId,
          stepUpToken: addToken,
          signature: badSig,
          message: siweChallenge.instructions.siweMessage,
        },
      })
      expect(badComplete.statusCode).toBe(400)
      expect(badComplete.json().error).toBe('siwe_verification_failed')

      // 2b. Fresh start + tampered SIWE message is rejected
      const addToken2 = await bindingStepUp(aliceJwt, aliceKey, aliceId.id, 'binding_add')
      const startSiwe2 = (
        await app.inject({
          method: 'POST',
          url: `/api/proof/identities/${aliceId.id}/bindings/start`,
          headers: { authorization: `Bearer ${aliceJwt}` },
          payload: { stepUpToken: addToken2, kind: 'ethereum', target: ethWallet.address },
        })
      ).json()
      const tamperedMsg = (startSiwe2.instructions.siweMessage as string).replace(aliceId.urn, bobId.urn)
      const tamperedSig = await ethWallet.signMessage(tamperedMsg)
      const tamperedRes = await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${aliceId.id}/bindings/complete`,
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: {
          ceremonyId: startSiwe2.ceremonyId,
          stepUpToken: addToken2,
          signature: tamperedSig,
          message: tamperedMsg,
        },
      })
      expect(tamperedRes.statusCode).toBe(400)

      // 2c. Valid SIWE signature binds wallet cleanly & appends SHA-384 binding_added event
      const addToken3 = await bindingStepUp(aliceJwt, aliceKey, aliceId.id, 'binding_add')
      const startSiwe3 = (
        await app.inject({
          method: 'POST',
          url: `/api/proof/identities/${aliceId.id}/bindings/start`,
          headers: { authorization: `Bearer ${aliceJwt}` },
          payload: { stepUpToken: addToken3, kind: 'ethereum', target: ethWallet.address },
        })
      ).json()
      const goodSig = await ethWallet.signMessage(startSiwe3.instructions.siweMessage)
      const boundWalletRes = await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${aliceId.id}/bindings/complete`,
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: {
          ceremonyId: startSiwe3.ceremonyId,
          stepUpToken: addToken3,
          signature: goodSig,
          message: startSiwe3.instructions.siweMessage,
        },
      })
      expect(boundWalletRes.statusCode).toBe(201)
      const aliceWalletBinding = boundWalletRes.json().binding
      expect(aliceWalletBinding.status).toBe('active')
      expect(aliceWalletBinding.externalId).toBe(ethWallet.address.toLowerCase())
      expect(boundWalletRes.json().disputed).toBe(false)

      // 3. DNS TXT + Website /.well-known/virvi-proof.json Genesis Fingerprint out-of-band anchoring
      const dnsToken = await bindingStepUp(aliceJwt, aliceKey, aliceId.id, 'binding_add')
      const startDns = (
        await app.inject({
          method: 'POST',
          url: `/api/proof/identities/${aliceId.id}/bindings/start`,
          headers: { authorization: `Bearer ${aliceJwt}` },
          payload: { stepUpToken: dnsToken, kind: 'dns', target: 'alice-studio.example' },
        })
      ).json()

      const webToken = await bindingStepUp(aliceJwt, aliceKey, aliceId.id, 'binding_add')
      const startWeb = (
        await app.inject({
          method: 'POST',
          url: `/api/proof/identities/${aliceId.id}/bindings/start`,
          headers: { authorization: `Bearer ${aliceJwt}` },
          payload: { stepUpToken: webToken, kind: 'website', target: 'https://alice-studio.example' },
        })
      ).json()

      setBindingExternalIo({
        resolveTxt: async (host) => {
          if (host === '_virvi-proof.alice-studio.example') {
            return [[startDns.instructions.value]]
          }
          return []
        },
        fetchPublicText: async (url) => {
          if (url === 'https://alice-studio.example/.well-known/virvi-proof.json') {
            return {
              status: 200,
              text: JSON.stringify(startWeb.instructions.json),
            }
          }
          return { status: 404, text: '' }
        },
      })

      const dnsComplete = await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${aliceId.id}/bindings/complete`,
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: { ceremonyId: startDns.ceremonyId, stepUpToken: dnsToken },
      })
      expect(dnsComplete.statusCode).toBe(201)
      expect(dnsComplete.json().binding.anchorsGenesisFingerprint).toBe(true)

      const webComplete = await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${aliceId.id}/bindings/complete`,
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: { ceremonyId: startWeb.ceremonyId, stepUpToken: webToken },
      })
      expect(webComplete.statusCode).toBe(201)
      expect(webComplete.json().binding.anchorsGenesisFingerprint).toBe(true)

      // 4. Compromised Wallet Report + BEAT Reissue cryptographic evidence attachment
      const freshWallet = Wallet.createRandom()
      const [reissueReq] = await db
        .insert(beatReissueRequests)
        .values({
          userId: alice.id,
          oldWallet: ethWallet.address.toLowerCase(),
          newWallet: freshWallet.address.toLowerCase(),
          reason: 'Drainer stole seed phrase; proving continuity with Virvi Proof passkey',
          status: 'pending',
        })
        .returning()

      const compToken = await bindingStepUp(
        aliceJwt,
        aliceKey,
        aliceId.id,
        'binding_compromise',
        aliceWalletBinding.id,
      )
      const compRes = await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${aliceId.id}/bindings/${aliceWalletBinding.id}/compromise`,
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: {
          stepUpToken: compToken,
          note: 'Wallet seed compromised on 2026-12-03; do not trust signatures from this address.',
          beatReissueRequestId: reissueReq.id,
        },
      })
      expect(compRes.statusCode).toBe(200)
      expect(compRes.json().binding.status).toBe('compromised')
      expect(compRes.json().attachedBeatReissueId).toBe(reissueReq.id)

      // Verify BEAT reissue request now stores cryptographic Virvi Proof evidence
      const [updatedReissue] = await db
        .select()
        .from(beatReissueRequests)
        .where(eq(beatReissueRequests.id, reissueReq.id))
      expect(updatedReissue.proofEvidence).toMatchObject({
        classification: 'authenticated_controller_report',
        identityUrn: aliceId.urn,
        handle: 'bind-alice',
        genesisFingerprint: aliceId.genesisFingerprint,
        bindingId: aliceWalletBinding.id,
      })

      // 5. Disputed Binding Conflict: Attacker (Bob) holding the stolen Ethereum key tries to bind the SAME wallet
      //    Result: Alice's compromised binding is NEVER overwritten/reassigned; Bob gets `disputed` status!
      const bobAddToken = await bindingStepUp(bobJwt, bobKey, bobId.id, 'binding_add')
      const bobStartSiwe = (
        await app.inject({
          method: 'POST',
          url: `/api/proof/identities/${bobId.id}/bindings/start`,
          headers: { authorization: `Bearer ${bobJwt}` },
          payload: { stepUpToken: bobAddToken, kind: 'ethereum', target: ethWallet.address },
        })
      ).json()
      const stolenWalletSig = await ethWallet.signMessage(bobStartSiwe.instructions.siweMessage)
      const bobComplete = await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${bobId.id}/bindings/complete`,
        headers: { authorization: `Bearer ${bobJwt}` },
        payload: {
          ceremonyId: bobStartSiwe.ceremonyId,
          stepUpToken: bobAddToken,
          signature: stolenWalletSig,
          message: bobStartSiwe.instructions.siweMessage,
        },
      })
      expect(bobComplete.statusCode).toBe(201)
      expect(bobComplete.json().disputed).toBe(true)
      expect(bobComplete.json().binding.status).toBe('disputed')
      expect(bobComplete.json().binding.disputedAgainstBindingId).toBe(aliceWalletBinding.id)

      // 6. Public profiles & manifests preserve both Alice's compromised wallet history and Bob's disputed warning,
      //    and both SHA-384 continuity chains remain 100% valid
      const alicePub = (
        await app.inject({ method: 'GET', url: '/api/proof/profiles/bind-alice' })
      ).json()
      expect(alicePub.continuity.chainValid).toBe(true)
      expect(alicePub.continuity.compromisedBindingCount).toBe(1)
      expect(alicePub.continuity.incidentCount).toBeGreaterThanOrEqual(1)
      expect(alicePub.bindings.find((b: { id: string }) => b.id === aliceWalletBinding.id).status).toBe('compromised')

      const bobPub = (
        await app.inject({ method: 'GET', url: '/api/proof/profiles/bind-bob' })
      ).json()
      expect(bobPub.continuity.chainValid).toBe(true)
      expect(bobPub.continuity.disputedBindingCount).toBe(1)

      // 7. Quick proof signed by Bob surfaces `disputedBindingCount: 1` in server-assisted verification
      const bobQuickOpt = (
        await app.inject({
          method: 'POST',
          url: '/api/proof/quick/options',
          headers: { authorization: `Bearer ${bobJwt}` },
          payload: { identityId: bobId.id },
        })
      ).json()
      const bobQuickAssert = bobKey.createAuthenticationResponse({
        challenge: bobQuickOpt.options.challenge,
        origin,
        rpId,
        uv: true,
      })
      const bobProof = (
        await app.inject({
          method: 'POST',
          url: '/api/proof/quick/complete',
          headers: { authorization: `Bearer ${bobJwt}` },
          payload: { ceremonyId: bobQuickOpt.ceremonyId, response: bobQuickAssert },
        })
      ).json().proof

      const bobServerVerify = (
        await app.inject({
          method: 'POST',
          url: '/api/proof/proofs/verify',
          payload: { proof: bobProof },
        })
      ).json()
      expect(bobServerVerify.identity.disputedBindingCount).toBe(1)
      expect(bobServerVerify.verification.overallStatus).toBe('valid')
    } finally {
      setBindingExternalIo(null)
    }
  })

  it('archives and restores revoked credentials and routine bindings while blocking archiving of active or compromised items', async () => {
    const owner = await createUser()
    const jwt = tokenFor(owner)
    const key1 = new SoftwareAuthenticator({ backupEligible: true, backupState: true })
    const key2 = new SoftwareAuthenticator({ backupEligible: false, backupState: false, initialCounter: 1 })

    const created = await createIdentity(jwt, key1, 'archive-tester', 'Archive Tester')
    const identityId = created.identity.id as string
    const cred1Id = created.credential.id as string

    // Active credential cannot be archived
    const archiveActiveCred = await app.inject({
      method: 'PATCH',
      url: `/api/proof/identities/${identityId}/credentials/${cred1Id}/archive`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { archived: true },
    })
    expect(archiveActiveCred.statusCode).toBe(409)
    expect(archiveActiveCred.json().error).toBe('cannot_archive_active_credential')

    // Enroll a second key so key1 can be revoked
    const enrollStepOpt = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/step-up/options`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: { action: 'credential_enroll' },
      })
    ).json()
    const enrollStepToken = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/step-up/verify`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: {
          ceremonyId: enrollStepOpt.ceremonyId,
          response: key1.createAuthenticationResponse({ challenge: enrollStepOpt.options.challenge, origin, rpId, uv: true }),
        },
      })
    ).json().stepUpToken
    const enrollOpt = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/credentials/enroll/options`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: { stepUpToken: enrollStepToken, label: 'YubiKey 5C', authenticatorPreference: 'security_key' },
      })
    ).json()
    const enrollRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/credentials/enroll/verify`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        ceremonyId: enrollOpt.ceremonyId,
        stepUpToken: enrollStepToken,
        response: key2.createRegistrationResponse({ challenge: enrollOpt.options.challenge, origin, rpId, uv: true }),
      },
    })
    expect(enrollRes.statusCode).toBe(201)

    // Revoke cred1 with archive: true using key2
    const revStepOpt = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/step-up/options`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: { action: 'credential_revoke', targetCredentialId: cred1Id },
      })
    ).json()
    const revStepToken = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/step-up/verify`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: {
          ceremonyId: revStepOpt.ceremonyId,
          response: key2.createAuthenticationResponse({ challenge: revStepOpt.options.challenge, origin, rpId, uv: true }),
        },
      })
    ).json().stepUpToken
    const revRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/credentials/${cred1Id}/revoke`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: revStepToken, reason: 'Routine rotation', archive: true },
    })
    expect(revRes.statusCode).toBe(200)
    expect(revRes.json().credential.status).toBe('revoked')
    expect(revRes.json().credential.archivedAt).toBeTruthy()

    // Public manifest STILL preserves the archived revoked credential for offline verification
    const manifest = (await app.inject({ method: 'GET', url: '/api/proof/profiles/archive-tester/manifest.json' })).json()
    const manifestCred1 = manifest.credentials.find((c: { id: string }) => c.id === cred1Id)
    expect(manifestCred1).toBeTruthy()
    expect(manifestCred1.status).toBe('revoked')
    expect(manifestCred1.archivedAt).toBeTruthy()

    // Owner can unarchive and re-archive without another WebAuthn step-up
    const unarchiveCred = await app.inject({
      method: 'PATCH',
      url: `/api/proof/identities/${identityId}/credentials/${cred1Id}/archive`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { archived: false },
    })
    expect(unarchiveCred.statusCode).toBe(200)
    expect(unarchiveCred.json().credential.archivedAt).toBeNull()

    const rearchiveCred = await app.inject({
      method: 'PATCH',
      url: `/api/proof/identities/${identityId}/credentials/${cred1Id}/archive`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { archived: true },
    })
    expect(rearchiveCred.statusCode).toBe(200)
    expect(rearchiveCred.json().credential.archivedAt).toBeTruthy()

    // Bind an Ethereum wallet to test binding archive rules
    const stepForBinding = async (
      action: 'binding_add' | 'binding_revoke' | 'binding_compromise',
      targetBindingId?: string,
    ) => {
      const opt = (
        await app.inject({
          method: 'POST',
          url: `/api/proof/identities/${identityId}/step-up/options`,
          headers: { authorization: `Bearer ${jwt}` },
          payload: { action, targetBindingId },
        })
      ).json()
      return (
        await app.inject({
          method: 'POST',
          url: `/api/proof/identities/${identityId}/step-up/verify`,
          headers: { authorization: `Bearer ${jwt}` },
          payload: {
            ceremonyId: opt.ceremonyId,
            response: key2.createAuthenticationResponse({ challenge: opt.options.challenge, origin, rpId, uv: true }),
          },
        })
      ).json().stepUpToken as string
    }

    const wallet = Wallet.createRandom()
    const bindStartToken = await stepForBinding('binding_add')
    const bindStart = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/bindings/start`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: { stepUpToken: bindStartToken, kind: 'ethereum', target: wallet.address },
      })
    ).json()
    const bindSig = await wallet.signMessage(bindStart.instructions.siweMessage)
    const bindDone = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/bindings/complete`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        ceremonyId: bindStart.ceremonyId,
        stepUpToken: bindStartToken,
        signature: bindSig,
        message: bindStart.instructions.siweMessage,
      },
    })
    expect(bindDone.statusCode).toBe(201)
    const bindingId = bindDone.json().binding.id as string

    // Active binding cannot be archived
    const archiveActiveBinding = await app.inject({
      method: 'PATCH',
      url: `/api/proof/identities/${identityId}/bindings/${bindingId}/archive`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { archived: true },
    })
    expect(archiveActiveBinding.statusCode).toBe(409)
    expect(archiveActiveBinding.json().error).toBe('cannot_archive_active_binding')

    // Revoke binding routinely, then archive it
    const revokeBindToken = await stepForBinding('binding_revoke', bindingId)
    const revokeBindRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/bindings/${bindingId}/revoke`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: revokeBindToken, reason: 'Old wallet retired' },
    })
    expect(revokeBindRes.statusCode).toBe(200)
    expect(revokeBindRes.json().binding.archivedAt).toBeNull()

    const archiveRevokedBinding = await app.inject({
      method: 'PATCH',
      url: `/api/proof/identities/${identityId}/bindings/${bindingId}/archive`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { archived: true },
    })
    expect(archiveRevokedBinding.statusCode).toBe(200)
    expect(archiveRevokedBinding.json().binding.archivedAt).toBeTruthy()

    // Reporting an archived revoked binding as compromised MUST unarchive it automatically
    const compToken = await stepForBinding('binding_compromise', bindingId)
    const compRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/bindings/${bindingId}/compromise`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: compToken, note: 'Later discovered wallet seed leaked' },
    })
    expect(compRes.statusCode).toBe(200)
    expect(compRes.json().binding.status).toBe('compromised')
    expect(compRes.json().binding.archivedAt).toBeNull()

    // Compromised binding can NEVER be archived
    const archiveCompromised = await app.inject({
      method: 'PATCH',
      url: `/api/proof/identities/${identityId}/bindings/${bindingId}/archive`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { archived: true },
    })
    expect(archiveCompromised.statusCode).toBe(409)
    expect(archiveCompromised.json().error).toBe('cannot_archive_security_warning')

    // X post binding provides a ready-to-post tweet template + pre-filled X intent URL
    const xBindToken = await stepForBinding('binding_add')
    const xStart = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/bindings/start`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: xBindToken, kind: 'x', target: '@archive_tester' },
    })
    expect(xStart.statusCode).toBe(200)
    const xInstr = xStart.json().instructions
    expect(xInstr.postTemplate).toContain('cryptographically connect my X account to Virvi')
    expect(xInstr.postTemplate).toContain('manage my virtual life')
    expect(xInstr.postTemplate).toContain('/proof/archive-tester/')
    expect(xInstr.postTemplate).toContain(xInstr.token)
    expect(xInstr.intentUrl).toContain('https://x.com/intent/tweet?text=')

    // Pending X binding is persisted and returned by /me/identities so users can resume after signing back in
    const meWithPending = await app.inject({
      method: 'GET',
      url: '/api/proof/me/identities',
      headers: { authorization: `Bearer ${jwt}` },
    })
    expect(meWithPending.statusCode).toBe(200)
    const pendingList = meWithPending.json().identities[0].pendingBindings as Array<{
      ceremonyId: string
      kind: string
      displayLabel: string
    }>
    expect(pendingList.some((p) => p.ceremonyId === xStart.json().ceremonyId && p.kind === 'x')).toBe(true)

    // X post binding completes via https://publish.x.com/oembed (no 301 from publish.twitter.com),
    // rejects spoofed status IDs without destroying the ceremony, and supports direct existing-post linking.
    let fetchedOembedUrl = ''
    setBindingExternalIo({
      fetchPublicText: async (url) => {
        fetchedOembedUrl = url
        if (url.includes('status%2F999999')) {
          return {
            status: 200,
            text: JSON.stringify({
              url: 'https://x.com/someone_else/status/999999',
              author_url: 'https://x.com/someone_else',
              html: `<blockquote><p>${xInstr.token}</p></blockquote>`,
            }),
          }
        }
        return {
          status: 200,
          text: JSON.stringify({
            url: 'https://x.com/archive_tester/status/1234567890',
            author_url: 'https://x.com/archive_tester',
            html: `<blockquote><p>Linking Virvi Proof ${xInstr.token}</p></blockquote>`,
          }),
        }
      },
    })
    try {
      const spoofed = await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/bindings/complete`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: {
          ceremonyId: xStart.json().ceremonyId,
          stepUpToken: xBindToken,
          proofUrl: 'https://x.com/archive_tester/status/999999?s=20',
        },
      })
      expect(spoofed.statusCode).toBe(400)
      expect(spoofed.json().error).toBe('x_verification_failed')
      expect(fetchedOembedUrl).toBe('https://publish.x.com/oembed?url=https%3A%2F%2Fx.com%2Farchive_tester%2Fstatus%2F999999')

      // Because failed verification does not burn the ceremony or step-up token,
      // the user can directly submit their existing X post URL (even without ceremonyId!) and succeed.
      const okExistingX = await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/bindings/complete`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: {
          stepUpToken: xBindToken,
          proofUrl: 'https://mobile.twitter.com/archive_tester/status/1234567890?s=20&t=abc',
        },
      })
      expect(okExistingX.statusCode).toBe(201)
      expect(okExistingX.json().binding.displayLabel).toBe('@archive_tester')
      expect(fetchedOembedUrl).toBe('https://publish.x.com/oembed?url=https%3A%2F%2Fx.com%2Farchive_tester%2Fstatus%2F1234567890')

      // Replaying the already-completed ceremony or existing post is rejected
      const replayStep = await stepForBinding('binding_add')
      const replay = await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/bindings/complete`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: {
          ceremonyId: xStart.json().ceremonyId,
          stepUpToken: replayStep,
          proofUrl: 'https://x.com/archive_tester/status/1234567890',
        },
      })
      expect(replay.statusCode).toBe(410)

      // Completed binding is no longer shown in pendingBindings
      const meAfter = await app.inject({
        method: 'GET',
        url: '/api/proof/me/identities',
        headers: { authorization: `Bearer ${jwt}` },
      })
      expect(meAfter.json().identities[0].pendingBindings).toEqual([])
    } finally {
      setBindingExternalIo(null)
    }
  })

  it('unifies Virvi login passkeys and Virvi Proof factors end-to-end (reuse, enable-login, counter sync, coupled revoke)', async () => {
    const rpId = config.proof.rpId
    const origin = config.proof.expectedOrigins[0]

    // 1. Register a Virvi account with a login passkey
    const loginAuth = new SoftwareAuthenticator({ backupEligible: false, backupState: false })
    const regOpts = await app.inject({
      method: 'POST',
      url: '/api/auth/passkey/register/options',
      payload: { email: 'unified@virvi.test', displayName: 'Unified User' },
    })
    expect(regOpts.statusCode).toBe(200)
    const regAttestation = loginAuth.createRegistrationResponse({
      challenge: regOpts.json().options.challenge,
      origin,
      rpId,
    })
    const regVerify = await app.inject({
      method: 'POST',
      url: '/api/auth/passkey/register/verify',
      payload: { challengeId: regOpts.json().challengeId, response: regAttestation, label: 'MacBook Touch ID' },
    })
    expect(regVerify.statusCode).toBe(201)
    const jwt = regVerify.json().accessToken as string

    // /api/proof/me/identities lists the linkable account passkey
    const meBefore = await app.inject({
      method: 'GET',
      url: '/api/proof/me/identities',
      headers: { authorization: `Bearer ${jwt}` },
    })
    expect(meBefore.statusCode).toBe(200)
    expect(meBefore.json().accountPasskeys).toHaveLength(1)
    const loginPasskeyId = meBefore.json().accountPasskeys[0].id as string
    expect(meBefore.json().accountPasskeys[0].alreadyInProof).toBeNull()

    // 2. Create a Virvi Proof identity reusing that exact login passkey (no duplicate passkey)
    const createOpts = await app.inject({
      method: 'POST',
      url: '/api/proof/identities/create/options',
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        handle: 'unified_tester',
        displayName: 'Unified Tester',
        existingPasskeyId: loginPasskeyId,
      },
    })
    expect(createOpts.statusCode).toBe(200)
    expect(createOpts.json().ceremonyMode).toBe('existing_passkey')

    const createAssertion = loginAuth.createAuthenticationResponse({
      challenge: createOpts.json().options.challenge,
      origin,
      rpId,
    })
    const createVerify = await app.inject({
      method: 'POST',
      url: '/api/proof/identities/create/verify',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { ceremonyId: createOpts.json().ceremonyId, response: createAssertion },
    })
    expect(createVerify.statusCode).toBe(201)
    expect(createVerify.json().alsoEnabledForLogin).toBe(true)
    const identityId = createVerify.json().identity.id as string
    const genesisCredId = createVerify.json().credential.id as string

    // Settings /api/auth/passkeys shows the Virvi Proof badge link
    const settingsPk = await app.inject({
      method: 'GET',
      url: '/api/auth/passkeys',
      headers: { authorization: `Bearer ${jwt}` },
    })
    expect(settingsPk.statusCode).toBe(200)
    expect(settingsPk.json().passkeys[0].proofIdentities).toEqual([
      { identityId, handle: 'unified_tester' },
    ])

    // 3. Logging in with the shared passkey succeeds and advances counters in lockstep
    const loginOpts1 = await app.inject({ method: 'POST', url: '/api/auth/passkey/login/options', payload: {} })
    const loginAssert1 = loginAuth.createAuthenticationResponse({
      challenge: loginOpts1.json().options.challenge,
      origin,
      rpId,
    })
    const loginRes1 = await app.inject({
      method: 'POST',
      url: '/api/auth/passkey/login/verify',
      payload: { challengeId: loginOpts1.json().challengeId, response: loginAssert1 },
    })
    expect(loginRes1.statusCode).toBe(200)

    // 4. Enroll a second Proof-only hardware key (`enableForLogin: false`), verify login reports proof_only_passkey, then enable it for login
    const step1Opts = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/step-up/options`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { action: 'credential_enroll' },
    })
    const step1Verify = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/step-up/verify`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        ceremonyId: step1Opts.json().ceremonyId,
        response: loginAuth.createAuthenticationResponse({
          challenge: step1Opts.json().options.challenge,
          origin,
          rpId,
        }),
      },
    })
    expect(step1Verify.statusCode).toBe(200)
    const stepUpToken1 = step1Verify.json().stepUpToken as string

    const key2 = new SoftwareAuthenticator({ backupEligible: false, backupState: false })
    const enrollOpts = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/credentials/enroll/options`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: stepUpToken1, label: 'Backup YubiKey', enableForLogin: false },
    })
    expect(enrollOpts.statusCode).toBe(200)
    const enrollVerify = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/credentials/enroll/verify`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        ceremonyId: enrollOpts.json().ceremonyId,
        stepUpToken: stepUpToken1,
        response: key2.createRegistrationResponse({
          challenge: enrollOpts.json().options.challenge,
          origin,
          rpId,
        }),
      },
    })
    expect(enrollVerify.statusCode).toBe(201)
    expect(enrollVerify.json().alsoEnabledForLogin).toBe(false)
    const cred2Id = enrollVerify.json().credential.id as string

    // Attempting login with Proof-only key2 gives the helpful proof_only_passkey message
    const loginOptsProofOnly = await app.inject({ method: 'POST', url: '/api/auth/passkey/login/options', payload: {} })
    const loginProofOnly = await app.inject({
      method: 'POST',
      url: '/api/auth/passkey/login/verify',
      payload: {
        challengeId: loginOptsProofOnly.json().challengeId,
        response: key2.createAuthenticationResponse({
          challenge: loginOptsProofOnly.json().options.challenge,
          origin,
          rpId,
        }),
      },
    })
    expect(loginProofOnly.statusCode).toBe(401)
    expect(loginProofOnly.json().error).toBe('proof_only_passkey')

    // Enable key2 for Virvi sign-in in 1 click, then verify login succeeds with it
    const enableRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/credentials/${cred2Id}/enable-login`,
      headers: { authorization: `Bearer ${jwt}` },
    })
    expect(enableRes.statusCode).toBe(200)
    expect(enableRes.json().alreadyEnabled).toBe(false)

    const loginOpts2 = await app.inject({ method: 'POST', url: '/api/auth/passkey/login/options', payload: {} })
    const loginRes2 = await app.inject({
      method: 'POST',
      url: '/api/auth/passkey/login/verify',
      payload: {
        challengeId: loginOpts2.json().challengeId,
        response: key2.createAuthenticationResponse({
          challenge: loginOpts2.json().options.challenge,
          origin,
          rpId,
        }),
      },
    })
    expect(loginRes2.statusCode).toBe(200)

    // 5. Revoke key2 in Virvi Proof with alsoRevokeLoginPasskey: true (authorized by genesis key)
    const revStepOpts = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/step-up/options`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { action: 'credential_revoke', targetCredentialId: cred2Id },
    })
    const revStepVerify = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/step-up/verify`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        ceremonyId: revStepOpts.json().ceremonyId,
        response: loginAuth.createAuthenticationResponse({
          challenge: revStepOpts.json().options.challenge,
          origin,
          rpId,
        }),
      },
    })
    expect(revStepVerify.statusCode).toBe(200)
    const revokeRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/credentials/${cred2Id}/revoke`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        stepUpToken: revStepVerify.json().stepUpToken,
        category: 'device_lost',
        reason: 'Lost backup key',
        alsoRevokeLoginPasskey: true,
      },
    })
    expect(revokeRes.statusCode).toBe(200)
    expect(revokeRes.json().loginPasskeyRevoked).toBe(true)

    // Only the genesis passkey remains active in Settings
    const settingsAfter = await app.inject({
      method: 'GET',
      url: '/api/auth/passkeys',
      headers: { authorization: `Bearer ${jwt}` },
    })
    expect(settingsAfter.json().passkeys).toHaveLength(1)
    expect(settingsAfter.json().passkeys[0].id).toBe(loginPasskeyId)
    void genesisCredId
  })
})
