import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { isoBase64URL, isoCBOR } from '@simplewebauthn/server/helpers'
import type { RegistrationResponseJSON } from '@simplewebauthn/server'
import {
  bytesToBase64Url,
  computeGuardianSetHash,
  computePqKeyFingerprint,
  generatePqKeyPair,
  signGuardianRecoveryApproval,
  signGuardianRecoveryObjection,
  signGuardianSetCommitment,
  type GuardianSetCommitmentClaims,
  type ProposedRecoveryCredential,
} from '@virvixr/proof-verify'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { identityCredentials } from '../src/db/schema.js'
import { setGuardianRecoveryClock } from '../src/proof/guardians.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

class GuardianTestWebAuthnKey {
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
    const authData = Buffer.concat([rpIdHash, flags, signCount, Buffer.alloc(16, 0x66), credIdLen, this.credentialIdBytes, this.publicKeyCose])
    const attestationObject = Buffer.from(isoCBOR.encode(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData)]])))
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: params.challenge, origin: params.origin, crossOrigin: false }))
    return {
      id: this.credentialId, rawId: this.credentialId, type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: isoBase64URL.fromBuffer(new Uint8Array(clientDataJSON)), attestationObject: isoBase64URL.fromBuffer(new Uint8Array(attestationObject)), transports: ['usb'] },
    }
  }
}

describe('Virvi Proof Phase 2 — M-of-N Guardian Recovery API (LIV-274)', () => {
  const origin = config.proof.expectedOrigins[0]
  const rpId = config.proof.rpId

  beforeEach(async () => {
    setGuardianRecoveryClock(null)
    await resetDb()
  })

  afterEach(() => {
    setGuardianRecoveryClock(null)
  })

  it('enforces 2-of-3 quorum, 48h hold window, outsider rejection, monotonic policyVersion, and unconditional owner veto', async () => {
    const app = await testApp()

    async function createIdentityWithPq(email: string, handle: string) {
      const user = await createUser({ email })
      const jwt = tokenFor(user)
      const key = new GuardianTestWebAuthnKey()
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

      const kp = await generatePqKeyPair('ML-DSA-65')
      const pubB64 = bytesToBase64Url(kp.publicKey)
      const fp = await computePqKeyFingerprint('ML-DSA-65', pubB64)
      const [pqRow] = await db
        .insert(identityCredentials)
        .values({
          identityId: identity.id,
          credentialId: `pq_${handle}_${randomBytes(6).toString('hex')}`,
          label: `${handle} PQ`,
          kind: 'pq_mldsa',
          algorithm: 'ML-DSA-65',
          publicKeyCose: '',
          publicKeyRaw: pubB64,
          keyFingerprint: fp,
          status: 'active',
          isGenesis: false,
        })
        .returning()

      return { user, jwt, identity, kp, pubB64, fp, pqCredRef: `pq_${pqRow.id}` }
    }

    const alice = await createIdentityWithPq('g-alice@test.dev', 'g-alice')
    const g1 = await createIdentityWithPq('g-one@test.dev', 'g-one')
    const g2 = await createIdentityWithPq('g-two@test.dev', 'g-two')
    const g3 = await createIdentityWithPq('g-three@test.dev', 'g-three')
    const mallory = await createIdentityWithPq('g-mallory@test.dev', 'g-mallory')

    const nowSec = Math.floor(Date.now() / 1000)
    const setClaims: GuardianSetCommitmentClaims = {
      version: 1,
      kind: 'guardian_set_commitment',
      setId: 'gset-alice-v1',
      policyVersion: 1,
      subjectIdentity: alice.identity.urn,
      subjectGenesisFingerprint: alice.identity.genesisFingerprint,
      threshold: 2,
      guardians: [
        { guardianIdentity: g1.identity.urn, guardianGenesisFingerprint: g1.identity.genesisFingerprint, label: 'G1' },
        { guardianIdentity: g2.identity.urn, guardianGenesisFingerprint: g2.identity.genesisFingerprint, label: 'G2' },
        { guardianIdentity: g3.identity.urn, guardianGenesisFingerprint: g3.identity.genesisFingerprint, label: 'G3' },
      ],
      minHoldHours: 48,
      issuedAt: nowSec - 10,
    }
    const commitment = await signGuardianSetCommitment(setClaims, {
      credentialId: alice.pqCredRef,
      algorithm: 'ML-DSA-65',
      publicKeyBase64Url: alice.pubB64,
      secretKey: alice.kp.secretKey,
    })
    const guardianSetHash = await computeGuardianSetHash(setClaims)

    // 1. Register 2-of-3 guardian set
    const regSet = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${alice.identity.id}/guardian-set`,
      headers: { authorization: `Bearer ${alice.jwt}` },
      payload: { commitment },
    })
    expect(regSet.statusCode).toBe(201)
    expect(regSet.json().guardianSet.threshold).toBe(2)

    // Stale policyVersion rollback (re-submitting policyVersion 1 with a new setId) rejected with 400
    const staleCommitment = await signGuardianSetCommitment(
      { ...setClaims, setId: 'gset-alice-stale', policyVersion: 1 },
      {
        credentialId: alice.pqCredRef,
        algorithm: 'ML-DSA-65',
        publicKeyBase64Url: alice.pubB64,
        secretKey: alice.kp.secretKey,
      },
    )
    const staleRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${alice.identity.id}/guardian-set`,
      headers: { authorization: `Bearer ${alice.jwt}` },
      payload: { commitment: staleCommitment },
    })
    expect(staleRes.statusCode).toBe(400)
    expect(staleRes.json().error).toBe('POLICY_VERSION_STALE')

    const proposedCredential: ProposedRecoveryCredential = {
      credentialId: 'new-device-pq-01',
      algorithm: 'ML-DSA-65',
      keyFingerprint: 'd'.repeat(96),
    }
    const reqId = 'req-alice-001'
    const nonce = 'nonce-alice-recovery-ceremony-001'

    async function submitApprovalFrom(
      signer: typeof g1,
      approvalId: string,
      asJwt: string = signer.jwt,
    ) {
      const approval = await signGuardianRecoveryApproval(
        {
          version: 1,
          kind: 'guardian_recovery_approval',
          approvalId,
          recoveryRequestId: reqId,
          guardianSetId: setClaims.setId,
          guardianSetHash,
          subjectIdentity: alice.identity.urn,
          subjectGenesisFingerprint: alice.identity.genesisFingerprint,
          guardianIdentity: signer.identity.urn,
          guardianGenesisFingerprint: signer.identity.genesisFingerprint,
          proposedCredential,
          challengeNonce: nonce,
          issuedAt: nowSec,
          expiresAt: nowSec + 5 * 86_400,
        },
        {
          credentialId: signer.pqCredRef,
          algorithm: 'ML-DSA-65',
          publicKeyBase64Url: signer.pubB64,
          secretKey: signer.kp.secretKey,
        },
      )
      return app.inject({
        method: 'POST',
        url: `/api/proof/identities/${alice.identity.id}/guardian-recovery/approve`,
        headers: { authorization: `Bearer ${asJwt}` },
        payload: { approval },
      })
    }

    // 2. Outsider Mallory cannot approve (403 guardian_not_designated)
    const malloryAttempt = await submitApprovalFrom(mallory, 'apr-mallory')
    expect(malloryAttempt.statusCode).toBe(403)

    // 3. Guardian 1 approves -> evaluate returns quorum_not_met (1/2)
    expect((await submitApprovalFrom(g1, 'apr-g1')).statusCode).toBe(201)
    const eval1 = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${alice.identity.id}/guardian-recovery/${reqId}/evaluate`,
      headers: { authorization: `Bearer ${alice.jwt}` },
      payload: { proposedCredential, challengeNonce: nonce },
    })
    expect(eval1.statusCode).toBe(200)
    expect(eval1.json().status).toBe('quorum_not_met')
    expect(eval1.json().validApprovalCount).toBe(1)

    // 4. Guardian 2 approves -> quorum reached, mandatory 48h hold active!
    expect((await submitApprovalFrom(g2, 'apr-g2')).statusCode).toBe(201)
    const evalHold = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${alice.identity.id}/guardian-recovery/${reqId}/evaluate`,
      headers: { authorization: `Bearer ${alice.jwt}` },
      payload: { proposedCredential, challengeNonce: nonce },
    })
    expect(evalHold.statusCode).toBe(200)
    expect(evalHold.json().status).toBe('pending_hold')
    expect(evalHold.json().executable).toBe(false)
    expect(evalHold.json().canBypassHoldWindow).toBe(false)
    expect(evalHold.json().canIssueNormalIdentityProof).toBe(false)

    // 5. After 49 hours elapse (simulated via test clock, never HTTP body) -> executable!
    setGuardianRecoveryClock(() => new Date((nowSec + 49 * 3_600) * 1000))
    const evalExec = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${alice.identity.id}/guardian-recovery/${reqId}/evaluate`,
      headers: { authorization: `Bearer ${alice.jwt}` },
      payload: { proposedCredential, challengeNonce: nonce },
    })
    expect(evalExec.statusCode).toBe(200)
    expect(evalExec.json().status).toBe('executable')
    expect(evalExec.json().executable).toBe(true)

    // 6. Owner Alice submits a signed objection -> unconditionally vetoes recovery!
    const objection = await signGuardianRecoveryObjection(
      {
        version: 1,
        kind: 'guardian_recovery_objection',
        objectionId: 'obj-alice-1',
        recoveryRequestId: reqId,
        subjectIdentity: alice.identity.urn,
        reason: 'I still hold my device; reject recovery.',
        issuedAt: nowSec + 100,
      },
      {
        credentialId: alice.pqCredRef,
        algorithm: 'ML-DSA-65',
        publicKeyBase64Url: alice.pubB64,
        secretKey: alice.kp.secretKey,
      },
    )
    const objRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${alice.identity.id}/guardian-recovery/object`,
      headers: { authorization: `Bearer ${alice.jwt}` },
      payload: { objection },
    })
    expect(objRes.statusCode).toBe(201)

    const evalVetoed = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${alice.identity.id}/guardian-recovery/${reqId}/evaluate`,
      headers: { authorization: `Bearer ${alice.jwt}` },
      payload: { proposedCredential, challengeNonce: nonce },
    })
    expect(evalVetoed.statusCode).toBe(200)
    expect(evalVetoed.json().status).toBe('objected_by_owner')
    expect(evalVetoed.json().executable).toBe(false)
    expect(evalVetoed.json().objectedByOwner).toBe(true)
  })
})
