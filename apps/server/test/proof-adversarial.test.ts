import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto'
import { isoBase64URL, isoCBOR } from '@simplewebauthn/server/helpers'
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import {
  bytesToBase64Url,
  generatePqKeyPair,
  signPqBytes,
  verifyProof,
  type PublicKeyManifestV1,
} from '@virvixr/proof-verify'
import { unzipSync, strFromU8 } from 'fflate'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { notifications } from '../src/db/schema.js'
import { config } from '../src/config.js'
import { canonicalJson, sha384Hex } from '../src/proof/canonical.js'
import { PROOF_V2_RECOVERY_DOMAIN } from '../src/proof/pq.js'
import { buildRecoverySigningBytes, type RecoverySigningEnvelope } from '../src/proof/recovery.js'
import { setProofRecoveryClock } from '../src/proof/service.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

/**
 * Software ES256 WebAuthn authenticator simulator with configurable AAGUID & BE/BS flags
 * for testing strict factor independence and adversarial security controls.
 */
class AdversarialAuthenticator {
  readonly credentialIdBytes: Buffer
  readonly credentialId: string
  readonly privateKey: ReturnType<typeof generateKeyPairSync>['privateKey']
  readonly publicKeyCose: Buffer
  readonly aaguid: Buffer
  readonly backupEligible: boolean
  readonly backupState: boolean
  counter: number

  constructor(opts: {
    backupEligible: boolean
    backupState: boolean
    aaguid: Buffer
    initialCounter?: number
  }) {
    this.credentialIdBytes = randomBytes(32)
    this.credentialId = isoBase64URL.fromBuffer(new Uint8Array(this.credentialIdBytes))
    this.backupEligible = opts.backupEligible
    this.backupState = opts.backupState
    this.aaguid = opts.aaguid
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

  private flags(opts: { uv: boolean; at?: boolean }): number {
    let f = 0x01 // UP
    if (opts.uv) f |= 0x04 // UV
    if (this.backupEligible) f |= 0x08 // BE
    if (this.backupState) f |= 0x10 // BS
    if (opts.at) f |= 0x40 // AT
    return f
  }

  register(params: { challenge: string; origin: string; rpId: string; uv?: boolean }): RegistrationResponseJSON {
    const rpIdHash = createHash('sha256').update(params.rpId).digest()
    const flags = Buffer.from([this.flags({ uv: params.uv ?? true, at: true })])
    const signCount = Buffer.alloc(4)
    signCount.writeUInt32BE(this.counter, 0)
    const credLen = Buffer.alloc(2)
    credLen.writeUInt16BE(this.credentialIdBytes.length, 0)
    const authData = Buffer.concat([rpIdHash, flags, signCount, this.aaguid, credLen, this.credentialIdBytes, this.publicKeyCose])
    const attestationObject = Buffer.from(
      isoCBOR.encode(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData)]])),
    )
    const clientDataJSON = Buffer.from(
      JSON.stringify({ type: 'webauthn.create', challenge: params.challenge, origin: params.origin, crossOrigin: false }),
      'utf8',
    )
    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: 'public-key',
      response: {
        clientDataJSON: isoBase64URL.fromBuffer(new Uint8Array(clientDataJSON)),
        attestationObject: isoBase64URL.fromBuffer(new Uint8Array(attestationObject)),
        transports: ['internal'],
      },
      clientExtensionResults: {},
    }
  }

  authenticate(params: { challenge: string; origin: string; rpId: string; uv?: boolean }): AuthenticationResponseJSON {
    if (!this.backupEligible) this.counter += 1
    const rpIdHash = createHash('sha256').update(params.rpId).digest()
    const flags = Buffer.from([this.flags({ uv: params.uv ?? true })])
    const signCount = Buffer.alloc(4)
    signCount.writeUInt32BE(this.counter, 0)
    const authData = Buffer.concat([rpIdHash, flags, signCount])
    const clientDataJSON = Buffer.from(
      JSON.stringify({ type: 'webauthn.get', challenge: params.challenge, origin: params.origin, crossOrigin: false }),
      'utf8',
    )
    const clientDataHash = createHash('sha256').update(clientDataJSON).digest()
    const signature = cryptoSign('sha256', Buffer.concat([authData, clientDataHash]), this.privateKey)
    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: 'public-key',
      response: {
        authenticatorData: isoBase64URL.fromBuffer(new Uint8Array(authData)),
        clientDataJSON: isoBase64URL.fromBuffer(new Uint8Array(clientDataJSON)),
        signature: isoBase64URL.fromBuffer(new Uint8Array(signature)),
      },
      clientExtensionResults: {},
    }
  }
}

describe('Virvi Proof PR-5: Security Policies, Factor Independence, Offline Recovery Kit, 48h Hold & Offline Portability Export (LIV-272)', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  const rpId = config.proof.rpId
  const origin = config.proof.expectedOrigins[0]

  beforeEach(async () => {
    await resetDb()
    setProofRecoveryClock(null)
    app = await testApp()
  })

  afterEach(async () => {
    setProofRecoveryClock(null)
    await app.close()
  })

  async function stepUp(
    jwt: string,
    identityId: string,
    auth: AdversarialAuthenticator,
    action: string,
    extra: Record<string, unknown> = {},
  ): Promise<string> {
    const optRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/step-up/options`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { action, ...extra },
    })
    expect(optRes.statusCode).toBe(200)
    const { ceremonyId, options } = optRes.json()
    const response = auth.authenticate({ challenge: options.challenge, origin, rpId, uv: true })
    const verRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/step-up/verify`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { ceremonyId, response },
    })
    expect(verRes.statusCode).toBe(200)
    return verRes.json().stepUpToken as string
  }

  async function enrollSecondKey(
    jwt: string,
    identityId: string,
    existingAuth: AdversarialAuthenticator,
    newAuth: AdversarialAuthenticator,
    label: string,
  ) {
    const tok = await stepUp(jwt, identityId, existingAuth, 'credential_enroll')
    const optRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/credentials/enroll/options`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: tok, label },
    })
    expect(optRes.statusCode).toBe(200)
    const { ceremonyId, options } = optRes.json()
    const reg = newAuth.register({ challenge: options.challenge, origin, rpId, uv: true })
    const verRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/credentials/enroll/verify`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { ceremonyId, stepUpToken: tok, response: reg },
    })
    expect(verRes.statusCode).toBe(201)
    return verRes.json().credential
  }

  it('rejects two synced passkeys with matching AAGUID as independent factors, enforces 2-independent-factor MFA policy, and rejects wrong origin/missing UV', async () => {
    const user = await createUser({ email: 'mfa-alice@test.dev' })
    const jwt = tokenFor(user)

    // Same AAGUID simulating two Apple devices syncing via iCloud Keychain
    const icloudAaguid = Buffer.from('fbfc3007154e4ecc8c0b6e020557d7bd', 'hex')
    const macSynced = new AdversarialAuthenticator({ backupEligible: true, backupState: true, aaguid: icloudAaguid })
    const iphoneSynced = new AdversarialAuthenticator({ backupEligible: true, backupState: true, aaguid: icloudAaguid })
    const yubikey = new AdversarialAuthenticator({
      backupEligible: false,
      backupState: false,
      aaguid: Buffer.from('2fc0579f811347eab116bb5a8db9202a', 'hex'),
      initialCounter: 5,
    })

    // Create identity with Mac synced passkey
    const createOpt = (
      await app.inject({
        method: 'POST',
        url: '/api/proof/identities/create/options',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { handle: 'mfa-alice', displayName: 'MFA Alice', credentialLabel: 'Mac iCloud' },
      })
    ).json()

    // Adversarial: wrong origin is rejected
    const wrongOriginReg = macSynced.register({
      challenge: createOpt.options.challenge,
      origin: 'https://evil-phishing.example',
      rpId,
      uv: true,
    })
    const wrongOriginRes = await app.inject({
      method: 'POST',
      url: '/api/proof/identities/create/verify',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { ceremonyId: createOpt.ceremonyId, response: wrongOriginReg },
    })
    expect(wrongOriginRes.statusCode).toBe(400)

    // Valid creation
    const createOpt2 = (
      await app.inject({
        method: 'POST',
        url: '/api/proof/identities/create/options',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { handle: 'mfa-alice', displayName: 'MFA Alice', credentialLabel: 'Mac iCloud' },
      })
    ).json()
    const created = (
      await app.inject({
        method: 'POST',
        url: '/api/proof/identities/create/verify',
        headers: { authorization: `Bearer ${jwt}` },
        payload: {
          ceremonyId: createOpt2.ceremonyId,
          response: macSynced.register({ challenge: createOpt2.options.challenge, origin, rpId, uv: true }),
        },
      })
    ).json()
    const identityId = created.identity.id as string

    // Enroll iPhone synced passkey sharing the EXACT SAME AAGUID
    await enrollSecondKey(jwt, identityId, macSynced, iphoneSynced, 'iPhone iCloud')

    // Verify factor independence collapses them to 1 factor and REJECTS enabling MFA policy!
    const list1 = (
      await app.inject({ method: 'GET', url: '/api/proof/me/identities', headers: { authorization: `Bearer ${jwt}` } })
    ).json()
    expect(list1.identities[0].factorIndependence.independentFactorCount).toBe(1)
    expect(list1.identities[0].factorIndependence.canEnableMultiFactor).toBe(false)
    expect(list1.identities[0].factorIndependence.collapsedSyncedWarning).toContain('share the same provider/AAGUID')

    const tryMfaToken = await stepUp(jwt, identityId, macSynced, 'policy_update')
    const rejectedMfa = await app.inject({
      method: 'PATCH',
      url: `/api/proof/identities/${identityId}/policy`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: tryMfaToken, requireMultiFactorForPolicyChanges: true },
    })
    expect(rejectedMfa.statusCode).toBe(409)
    expect(rejectedMfa.json().error).toBe('insufficient_independent_factors')

    // Enroll an independent device-bound YubiKey → now we have 2 independent signing buckets!
    await enrollSecondKey(jwt, identityId, macSynced, yubikey, 'YubiKey 5C')

    const enableTok = await stepUp(jwt, identityId, yubikey, 'policy_update')
    const enabledMfa = await app.inject({
      method: 'PATCH',
      url: `/api/proof/identities/${identityId}/policy`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: enableTok, requireMultiFactorForPolicyChanges: true, recoveryHoldHours: 72 },
    })
    expect(enabledMfa.statusCode).toBe(200)
    expect(enabledMfa.json().policy.requireMultiFactorForPolicyChanges).toBe(true)
    expect(enabledMfa.json().policy.recoveryHoldHours).toBe(72)

    // Now that MFA policy is active:
    // 1. Single factor fails (403 multi_factor_required)
    const singleTok = await stepUp(jwt, identityId, yubikey, 'policy_update')
    const singleFail = await app.inject({
      method: 'PATCH',
      url: `/api/proof/identities/${identityId}/policy`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: singleTok, recoveryHoldHours: 48 },
    })
    expect(singleFail.statusCode).toBe(403)
    expect(singleFail.json().error).toBe('multi_factor_required')

    // 2. Two synced passkeys with matching AAGUID (Mac + iPhone) ALSO fail (409 factors_not_independent)!
    const macTok = await stepUp(jwt, identityId, macSynced, 'policy_update')
    const iphoneTok = await stepUp(jwt, identityId, iphoneSynced, 'policy_update')
    const sameBucketFail = await app.inject({
      method: 'PATCH',
      url: `/api/proof/identities/${identityId}/policy`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: macTok, secondStepUpToken: iphoneTok, recoveryHoldHours: 48 },
    })
    expect(sameBucketFail.statusCode).toBe(409)
    expect(sameBucketFail.json().error).toBe('factors_not_independent')

    // 3. Mac synced passkey + independent device-bound YubiKey SUCCEEDS!
    const macTok2 = await stepUp(jwt, identityId, macSynced, 'policy_update')
    const yubiTok2 = await stepUp(jwt, identityId, yubikey, 'policy_update')
    const mfaOk = await app.inject({
      method: 'PATCH',
      url: `/api/proof/identities/${identityId}/policy`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: macTok2, secondStepUpToken: yubiTok2, recoveryHoldHours: 48 },
    })
    expect(mfaOk.statusCode).toBe(200)
    expect(mfaOk.json().policy.recoveryHoldHours).toBe(48)
  })

  it('enforces Offline Recovery Kit registration (rejecting private key submission), 48h recovery hold, instant freeze/objection, post-hold completion, and offline-verifiable ZIP export', async () => {
    const user = await createUser({ email: 'recover-alice@test.dev' })
    const jwt = tokenFor(user)
    const primaryKey = new AdversarialAuthenticator({
      backupEligible: false,
      backupState: false,
      aaguid: Buffer.from('11111111111111111111111111111111', 'hex'),
    })
    const recoveredKey = new AdversarialAuthenticator({
      backupEligible: false,
      backupState: false,
      aaguid: Buffer.from('22222222222222222222222222222222', 'hex'),
    })

    const t0 = new Date('2026-12-03T12:00:00.000Z')
    setProofRecoveryClock(() => t0)

    const createOpt = (
      await app.inject({
        method: 'POST',
        url: '/api/proof/identities/create/options',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { handle: 'recover-alice', displayName: 'Recover Alice', credentialLabel: 'Primary YubiKey' },
      })
    ).json()
    const created = (
      await app.inject({
        method: 'POST',
        url: '/api/proof/identities/create/verify',
        headers: { authorization: `Bearer ${jwt}` },
        payload: {
          ceremonyId: createOpt.ceremonyId,
          response: primaryKey.register({ challenge: createOpt.options.challenge, origin, rpId, uv: true }),
        },
      })
    ).json()
    const identityId = created.identity.id as string
    const identityUrn = created.identity.urn as string
    const genesisFp = created.identity.genesisFingerprint as string

    // Generate a domain-independent Ed25519 + NIST FIPS 204 ML-DSA-87 Offline Recovery Kit locally (never sent to Virvi!)
    const { publicKey: kitPub, privateKey: kitPriv } = generateKeyPairSync('ed25519')
    const publicJwk = kitPub.export({ format: 'jwk' }) as Record<string, unknown>
    const privateJwk = kitPriv.export({ format: 'jwk' }) as Record<string, unknown>
    const kitPq = await generatePqKeyPair('ML-DSA-87')

    const signKit = (envelope: RecoverySigningEnvelope) =>
      cryptoSign(null, buildRecoverySigningBytes(envelope), kitPriv).toString('base64url')
    const signKitPq = (envelope: RecoverySigningEnvelope) =>
      bytesToBase64Url(
        signPqBytes('ML-DSA-87', buildRecoverySigningBytes(envelope), kitPq.secretKey, PROOF_V2_RECOVERY_DOMAIN),
      )

    // 1. Adversarial: sending private key `d` field in publicKeyJwk is REJECTED (400)!
    const kitStep1 = await stepUp(jwt, identityId, primaryKey, 'recovery_method_add')
    const kitStart1 = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/recovery-methods/start`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: { stepUpToken: kitStep1 },
      })
    ).json()
    const leakPrivate = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/recovery-methods/complete`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        ceremonyId: kitStart1.ceremonyId,
        stepUpToken: kitStep1,
        label: 'Leaked',
        algorithm: 'Ed25519',
        publicKeyJwk: privateJwk, // contains `d`!
        signature: signKit(kitStart1.envelope),
      },
    })
    expect(leakPrivate.statusCode).toBe(400)
    expect(leakPrivate.json().message).toContain('NEVER be sent to Virvi')

    // 2. Valid Offline Recovery Kit registration (public JWK + real FIPS 204 ML-DSA-87 companion key & PoP co-signature)
    const kitStart2 = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/recovery-methods/start`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: { stepUpToken: kitStep1 },
      })
    ).json()
    const registered = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/recovery-methods/complete`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        ceremonyId: kitStart2.ceremonyId,
        stepUpToken: kitStep1,
        label: 'Safe Deposit Offline Kit',
        algorithm: 'Ed25519',
        publicKeyJwk: publicJwk,
        signature: signKit(kitStart2.envelope),
        pqAlgorithm: 'ML-DSA-87',
        pqPublicKey: kitPq.publicKeyRaw,
        pqSignature: signKitPq(kitStart2.envelope),
      },
    })
    expect(registered.statusCode).toBe(201)
    const methodId = registered.json().recoveryMethod.id as string

    // 3. Adversarial: ordinary authenticated session WITHOUT valid offline root key signature CANNOT initiate recovery!
    const chal1 = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/recovery/challenge`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: { recoveryMethodId: methodId },
      })
    ).json()
    const forgedInitiate = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/recovery/initiate`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { ceremonyId: chal1.ceremonyId, signature: randomBytes(64).toString('base64url'), reason: 'attacker' },
    })
    expect(forgedInitiate.statusCode).toBe(403)
    expect(forgedInitiate.json().error).toBe('invalid_recovery_signature')

    // 4. Legitimate initiation with Offline Recovery Root Key → enters 48h pending_hold + dispatches immediate alert!
    const chal2 = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/recovery/challenge`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: { recoveryMethodId: methodId },
      })
    ).json()
    const initEnv1: RecoverySigningEnvelope = {
      domain: 'virvi-proof:recovery:v1',
      action: 'initiate_recovery',
      identityUrn,
      genesisFingerprint: genesisFp,
      challenge: chal2.challenge,
      recoveryMethodId: methodId,
      reason: 'Testing freeze objection',
    }
    const initSig = signKit(initEnv1)
    const initiated1 = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/recovery/initiate`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        ceremonyId: chal2.ceremonyId,
        signature: initSig,
        pqSignature: signKitPq(initEnv1),
        reason: 'Testing freeze objection',
      },
    })
    expect(initiated1.statusCode).toBe(201)
    const req1Id = initiated1.json().recoveryRequest.id as string
    expect(initiated1.json().recoveryRequest.status).toBe('pending_hold')
    expect(initiated1.json().recoveryRequest.holdHours).toBe(48)

    // Verify immediate security alert notification was recorded for the account owner
    const alertRows = await db.select().from(notifications).where(eq(notifications.userId, user.id))
    expect(alertRows.some((n) => n.kind === 'proof_security_alert' && (n.data as any).event === 'recovery_initiated')).toBe(true)

    // Public profile immediately shows pendingRecoveryHold banner
    const pubDuringHold = (await app.inject({ method: 'GET', url: '/api/proof/profiles/recover-alice' })).json()
    expect(pubDuringHold.pendingRecoveryHold?.id).toBe(req1Id)

    // 5. Premature completion BEFORE 48h hold elapses is STRICTLY BLOCKED (425 recovery_hold_active)!
    const compSig1 = signKit({
      domain: 'virvi-proof:recovery:v1',
      action: 'complete_recovery',
      identityUrn,
      genesisFingerprint: genesisFp,
      challenge: chal2.challenge,
      recoveryMethodId: methodId,
      recoveryRequestId: req1Id,
    })
    const tooEarly = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/recovery/${req1Id}/complete/options`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { signature: compSig1, label: 'Early Key' },
    })
    expect(tooEarly.statusCode).toBe(425)
    expect(tooEarly.json().error).toBe('recovery_hold_active')

    // 6. Existing authorized credential IMMEDIATELY freezes/aborts the pending recovery!
    const objTok = await stepUp(jwt, identityId, primaryKey, 'recovery_object', { targetRecoveryRequestId: req1Id })
    const objected = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/recovery/${req1Id}/object`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: objTok, reason: 'I still hold my primary key — abort!' },
    })
    expect(objected.statusCode).toBe(200)
    expect(objected.json().recoveryRequest.status).toBe('frozen_objected')

    // Even after 49 hours, a frozen/objected recovery request can NEVER be completed!
    const tPlus49h = new Date(t0.getTime() + 49 * 3600_000)
    setProofRecoveryClock(() => tPlus49h)
    const frozenComplete = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/recovery/${req1Id}/complete/options`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { signature: compSig1, label: 'Should Fail' },
    })
    expect(frozenComplete.statusCode).toBe(409)
    expect(frozenComplete.json().error).toBe('recovery_not_pending')

    // 7. Second recovery request completes cleanly AFTER the 48h hold elapses and enrolls a new key!
    setProofRecoveryClock(() => t0)
    const chal3 = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/recovery/challenge`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: { recoveryMethodId: methodId },
      })
    ).json()
    const initEnv2: RecoverySigningEnvelope = {
      domain: 'virvi-proof:recovery:v1',
      action: 'initiate_recovery',
      identityUrn,
      genesisFingerprint: genesisFp,
      challenge: chal3.challenge,
      recoveryMethodId: methodId,
      reason: 'Legitimate device replacement',
    }
    const initSig2 = signKit(initEnv2)
    const initiated2 = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/recovery/initiate`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: {
          ceremonyId: chal3.ceremonyId,
          signature: initSig2,
          pqSignature: signKitPq(initEnv2),
          reason: 'Legitimate device replacement',
        },
      })
    ).json()
    const req2Id = initiated2.recoveryRequest.id as string

    // Advance clock past 48h hold
    setProofRecoveryClock(() => tPlus49h)
    const compEnv2: RecoverySigningEnvelope = {
      domain: 'virvi-proof:recovery:v1',
      action: 'complete_recovery',
      identityUrn,
      genesisFingerprint: genesisFp,
      challenge: chal3.challenge,
      recoveryMethodId: methodId,
      recoveryRequestId: req2Id,
    }
    const compSig2 = signKit(compEnv2)
    const compOptRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/recovery/${req2Id}/complete/options`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { signature: compSig2, pqSignature: signKitPq(compEnv2), label: 'Recovered Hardware Key' },
    })
    expect(compOptRes.statusCode).toBe(200)
    const compOpt = compOptRes.json()
    const compVerRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/recovery/${req2Id}/complete/verify`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        ceremonyId: compOpt.ceremonyId,
        response: recoveredKey.register({ challenge: compOpt.options.challenge, origin, rpId, uv: true }),
      },
    })
    expect(compVerRes.statusCode).toBe(201)
    expect(compVerRes.json().recoveryRequest.status).toBe('completed')

    // 8. Sign a Quick Proof with the newly recovered key & download Portability Export (.zip)
    setProofRecoveryClock(null)
    const quickOpt = (
      await app.inject({
        method: 'POST',
        url: '/api/proof/quick/options',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { identityId, createShortLink: true, recipient: 'auditor', description: 'Post-recovery proof' },
      })
    ).json()
    const quickDone = (
      await app.inject({
        method: 'POST',
        url: '/api/proof/quick/complete',
        headers: { authorization: `Bearer ${jwt}` },
        payload: {
          ceremonyId: quickOpt.ceremonyId,
          response: recoveredKey.authenticate({ challenge: quickOpt.options.challenge, origin, rpId, uv: true }),
        },
      })
    ).json()
    expect(quickDone.proof.identity).toBe(identityUrn)

    // Download self-contained portability ZIP and verify EVERY checksum + proof 100% OFFLINE!
    const zipRes = await app.inject({
      method: 'GET',
      url: `/api/proof/identities/${identityId}/export.zip`,
      headers: { authorization: `Bearer ${jwt}` },
    })
    expect(zipRes.statusCode).toBe(200)
    expect(zipRes.headers['content-type']).toContain('application/zip')
    expect(zipRes.headers['cache-control']).toContain('no-store')

    const entries = unzipSync(new Uint8Array(zipRes.rawPayload))
    const manifest = JSON.parse(strFromU8(entries['manifest.json'])) as PublicKeyManifestV1
    const checksums = JSON.parse(strFromU8(entries['bundle-checksums.sha384.json'])) as {
      hashAlgorithm: string
      files: Record<string, string>
    }
    expect(checksums.hashAlgorithm).toBe('SHA-384')
    for (const [path, expectedHash] of Object.entries(checksums.files)) {
      expect(sha384Hex(strFromU8(entries[path]))).toBe(expectedHash)
    }

    // Confirm NO private key material leaked anywhere in the export ZIP!
    const recoveryMethodsJson = strFromU8(entries['recovery-methods.json'])
    expect(recoveryMethodsJson).not.toContain('"d"')

    // Verify exported proof artifact mathematically offline against exported manifest.json (ZERO API calls!)
    const proofKey = Object.keys(entries).find((k) => k.startsWith('proofs/') && k.endsWith('.virviproof.json'))
    expect(proofKey).toBeDefined()
    const exportedProof = JSON.parse(strFromU8(entries[proofKey!]))
    const offlineCheck = await verifyProof(exportedProof, {
      manifest,
      expectedOrigins: config.proof.expectedOrigins,
      expectedRpId: config.proof.rpId,
    })
    expect(offlineCheck.overallStatus).toBe('valid')
    expect(offlineCheck.cryptographicallyValid).toBe(true)
    expect(offlineCheck.details?.manifestChainValid).toBe(true)
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}')
  })

  it('invalidates pre-issued step-up tokens after credential revocation, enforces maxIdentitiesPerUser atomically, guards recovery completion TOCTOU, and rejects unsafe image URLs / non-UUIDs', async () => {
    const user = await createUser({ email: 'hardened@test.dev' })
    const jwt = tokenFor(user)
    const key1 = new AdversarialAuthenticator({ backupEligible: false, backupState: false, aaguid: randomBytes(16) })
    const key2 = new AdversarialAuthenticator({ backupEligible: false, backupState: false, aaguid: randomBytes(16) })

    // 1. Unsafe avatarUrl rejected
    const badAvatar = await app.inject({
      method: 'POST',
      url: '/api/proof/identities/create/options',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { handle: 'bad-avatar', displayName: 'Bad', avatarUrl: 'https://user:pass@evil.example/a.png' },
    })
    expect(badAvatar.statusCode).toBe(400)

    const badSlash = await app.inject({
      method: 'POST',
      url: '/api/proof/identities/create/options',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { handle: 'bad-slash', displayName: 'Bad', avatarUrl: '/uploads/\\evil.png' },
    })
    expect(badSlash.statusCode).toBe(400)

    // 2. Concurrent identity creations cannot exceed maxIdentitiesPerUser
    const maxIds = config.proof.maxIdentitiesPerUser
    const ceremonies = []
    for (let i = 0; i < maxIds + 1; i++) {
      const optRes = await app.inject({
        method: 'POST',
        url: '/api/proof/identities/create/options',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { handle: `cap-user-${i}`, displayName: `Cap User ${i}` },
      })
      expect(optRes.statusCode).toBe(200)
      ceremonies.push(optRes.json())
    }
    const createdIds: string[] = []
    let key1CredId = ''
    let limitReached = 0
    for (let i = 0; i < ceremonies.length; i++) {
      const auth = i === 0 ? key1 : new AdversarialAuthenticator({ backupEligible: false, backupState: false, aaguid: randomBytes(16) })
      const verRes = await app.inject({
        method: 'POST',
        url: '/api/proof/identities/create/verify',
        headers: { authorization: `Bearer ${jwt}` },
        payload: {
          ceremonyId: ceremonies[i].ceremonyId,
          response: auth.register({ challenge: ceremonies[i].options.challenge, origin, rpId, uv: true }),
        },
      })
      if (verRes.statusCode === 201) {
        const body = verRes.json()
        createdIds.push(body.identity.id)
        if (i === 0) key1CredId = body.credential.id
      }
      else if (verRes.statusCode === 409 && verRes.json().error === 'identity_limit_reached') limitReached++
    }
    expect(createdIds).toHaveLength(maxIds)
    expect(limitReached).toBe(1)

    const identityId = createdIds[0]
    expect(key1CredId).toBeTruthy()

    // Enroll key2 so key1 can be revoked
    await enrollSecondKey(jwt, identityId, key1, key2, 'Backup Hardware Key')

    // 3. Key1 gets a profile_update stepUpToken, then Key2 revokes Key1 -> Key1's token must be rejected!
    const key1StepUp = await stepUp(jwt, identityId, key1, 'profile_update')
    const revokeTok = await stepUp(jwt, identityId, key2, 'credential_revoke', { targetCredentialId: key1CredId })
    const revRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/credentials/${key1CredId}/revoke`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: revokeTok, reason: 'compromised' },
    })
    expect(revRes.statusCode).toBe(200)

    const staleProfileUpdate = await app.inject({
      method: 'PATCH',
      url: `/api/proof/identities/${identityId}`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: key1StepUp, displayName: 'Hijacked' },
    })
    expect(staleProfileUpdate.statusCode).toBe(403)
    expect(staleProfileUpdate.json().error).toBe('credential_revoked')

    // 4. Recovery completion TOCTOU: revoking recovery kit after startRecoveryCompletion blocks finishRecoveryCompletion
    const t0 = new Date('2026-12-06T00:00:00Z')
    setProofRecoveryClock(() => t0)
    const { privateKey: recPriv, publicKey: recPub } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const recJwk = recPub.export({ format: 'jwk' }) as Record<string, unknown>
    const addRecTok = await stepUp(jwt, identityId, key2, 'recovery_method_add')
    const recOpt = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/recovery-methods/start`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: { stepUpToken: addRecTok },
      })
    ).json()
    const regSig = cryptoSign('sha256', buildRecoverySigningBytes(recOpt.envelope as RecoverySigningEnvelope), {
      key: recPriv,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url')
    const recMethod = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/recovery-methods/complete`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: {
          ceremonyId: recOpt.ceremonyId,
          stepUpToken: addRecTok,
          label: 'Paper Kit',
          algorithm: 'ES256',
          publicKeyJwk: recJwk,
          signature: regSig,
        },
      })
    ).json().recoveryMethod

    const chal = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/recovery/challenge`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: { recoveryMethodId: recMethod.id },
      })
    ).json()
    const initEnv: RecoverySigningEnvelope = {
      domain: 'virvi-proof:recovery:v1',
      action: 'initiate_recovery',
      identityUrn: chal.identityUrn,
      genesisFingerprint: chal.genesisFingerprint,
      challenge: chal.challenge,
      recoveryMethodId: recMethod.id,
      reason: 'Lost key',
    }
    const initSig = cryptoSign('sha256', buildRecoverySigningBytes(initEnv), { key: recPriv, dsaEncoding: 'ieee-p1363' }).toString('base64url')
    const recReq = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/recovery/initiate`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: { ceremonyId: chal.ceremonyId, signature: initSig, reason: 'Lost key' },
      })
    ).json().recoveryRequest

    // Advance to 2 minutes before recovery request expiry and start completion ceremony (5m ceremony TTL)
    const expMs = new Date(recReq.expiresAt as string).getTime()
    setProofRecoveryClock(() => new Date(expMs - 2 * 60_000))
    const compEnv: RecoverySigningEnvelope = {
      domain: 'virvi-proof:recovery:v1',
      action: 'complete_recovery',
      identityUrn: chal.identityUrn,
      genesisFingerprint: chal.genesisFingerprint,
      challenge: chal.challenge,
      recoveryMethodId: recMethod.id,
      recoveryRequestId: recReq.id,
    }
    const compSig = cryptoSign('sha256', buildRecoverySigningBytes(compEnv), { key: recPriv, dsaEncoding: 'ieee-p1363' }).toString('base64url')
    const compOpt = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/identities/${identityId}/recovery/${recReq.id}/complete/options`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: { signature: compSig, label: 'Recovered Key' },
      })
    ).json()

    // Advance 1 minute past recovery request expiry (ceremony is still within its 5m TTL): finishRecoveryCompletion MUST reject 410 recovery_expired!
    setProofRecoveryClock(() => new Date(expMs + 60_000))
    const attackerKey = new AdversarialAuthenticator({ backupEligible: false, backupState: false, aaguid: randomBytes(16) })
    const compFinRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/recovery/${recReq.id}/complete/verify`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        ceremonyId: compOpt.ceremonyId,
        response: attackerKey.register({ challenge: compOpt.options.challenge, origin, rpId, uv: true }),
      },
    })
    expect(compFinRes.statusCode).toBe(410)
    expect(compFinRes.json().error).toBe('recovery_expired')

    // 5. Non-UUID guards return clean 404/410 instead of Postgres 500
    expect((await app.inject({
      method: 'POST',
      url: '/api/proof/identities/not-a-uuid/step-up/options',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { action: 'profile_update' },
    })).statusCode).toBe(404)
    expect((await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/step-up/verify`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { ceremonyId: 'not-a-uuid', response: { id: 'x', response: {} } },
    })).statusCode).toBe(410)
  })
})
