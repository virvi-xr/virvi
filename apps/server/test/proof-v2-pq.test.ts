import { describe, it, expect, beforeEach } from 'vitest'
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto'
import { isoBase64URL, isoCBOR } from '@simplewebauthn/server/helpers'
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import {
  base64UrlToBytes,
  bytesToBase64Url,
  decodeProofFragment,
  generatePqKeyPair,
  signPqBytes,
  signProofV2WithPq,
  verifyProof,
  type AllowedPqAlgorithm,
  type PublicKeyManifestV1,
  type VirviProofV2,
} from '@virvixr/proof-verify'
import { config } from '../src/config.js'
import { redactPairingCode } from '../src/app.js'
import {
  PROOF_V2_PQ_ENROLL_DOMAIN,
  buildPqEnrollmentSigningBytes,
  validateEncryptedSeedVault,
} from '../src/proof/pq.js'
import { validateRecoveryPublicKeyJwk, verifyRecoveryKeySignature } from '../src/proof/recovery.js'
import { listIdentityDelegations } from '../src/proof/delegations.js'
import { getActiveGuardianSet, submitGuardianApproval } from '../src/proof/guardians.js'
import { listIssuedAttestations } from '../src/proof/attestations.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

/** Minimal software ES256 WebAuthn authenticator for Virvi Proof v2 end-to-end tests. */
class PqTestWebAuthnKey {
  readonly credentialIdBytes: Buffer
  readonly credentialId: string
  readonly privateKey: ReturnType<typeof generateKeyPairSync>['privateKey']
  readonly publicKeyCose: Buffer
  readonly aaguid: Buffer
  counter = 0

  constructor() {
    this.credentialIdBytes = randomBytes(32)
    this.credentialId = isoBase64URL.fromBuffer(new Uint8Array(this.credentialIdBytes))
    this.aaguid = Buffer.alloc(16, 0x33)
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

  register(params: { challenge: string; origin: string; rpId: string }): RegistrationResponseJSON {
    const rpIdHash = createHash('sha256').update(params.rpId).digest()
    const flags = Buffer.from([0x01 | 0x04 | 0x40]) // UP + UV + AT, device-bound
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
        clientDataJSON: isoBase64URL.fromBuffer(new Uint8Array(clientDataJSON)),
        attestationObject: isoBase64URL.fromBuffer(new Uint8Array(attestationObject)),
        transports: ['usb'],
      },
    }
  }

  authenticate(params: { challenge: string; origin: string; rpId: string }): AuthenticationResponseJSON {
    this.counter += 1
    const rpIdHash = createHash('sha256').update(params.rpId).digest()
    const flags = Buffer.from([0x01 | 0x04]) // UP + UV, device-bound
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

describe('Virvi Proof v2 Server Slice 2: FIPS 204 ML-DSA credentials, opaque seed vault, hybrid & PQ proofs', () => {
  const origin = config.proof.expectedOrigins[0]
  const rpId = config.proof.rpId

  beforeEach(async () => {
    await resetDb()
  })

  async function doStepUp(
    app: Awaited<ReturnType<typeof testApp>>,
    jwt: string,
    identityId: string,
    key: PqTestWebAuthnKey,
    action: string,
    extra: Record<string, unknown> = {},
  ): Promise<string> {
    const optRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/step-up/options`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { action, ...extra },
    })
    expect(optRes.statusCode, `stepUp options (${action}): ${optRes.body}`).toBe(200)
    const opt = optRes.json()
    const verRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/step-up/verify`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        ceremonyId: opt.ceremonyId,
        response: key.authenticate({ challenge: opt.options.challenge, origin, rpId }),
      },
    })
    expect(verRes.statusCode, `stepUp verify (${action}): ${verRes.body}`).toBe(200)
    return verRes.json().stepUpToken as string
  }

  async function createIdentity(
    app: Awaited<ReturnType<typeof testApp>>,
    jwt: string,
    handle: string,
    key: PqTestWebAuthnKey,
  ) {
    const createOpt = (
      await app.inject({
        method: 'POST',
        url: '/api/proof/identities/create/options',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { handle, displayName: 'PQ Alice', credentialLabel: 'YubiKey 5C' },
      })
    ).json()
    const created = (
      await app.inject({
        method: 'POST',
        url: '/api/proof/identities/create/verify',
        headers: { authorization: `Bearer ${jwt}` },
        payload: {
          ceremonyId: createOpt.ceremonyId,
          response: key.register({ challenge: createOpt.options.challenge, origin, rpId }),
        },
      })
    ).json()
    return {
      identityId: created.identity.id as string,
      identityUrn: created.identity.urn as string,
      genesisFingerprint: created.identity.genesisFingerprint as string,
      webauthnCredId: created.credential.id as string,
    }
  }

  async function enrollPqKey(
    app: Awaited<ReturnType<typeof testApp>>,
    jwt: string,
    identityId: string,
    webauthnKey: PqTestWebAuthnKey,
    algorithm: AllowedPqAlgorithm,
    opts: { label?: string; encryptedSeedVault?: Record<string, unknown> | null } = {},
  ) {
    const kp = await generatePqKeyPair(algorithm)
    const stepUpToken = await doStepUp(app, jwt, identityId, webauthnKey, 'credential_enroll')
    const optRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/credentials/pq/options`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken, algorithm, label: opts.label ?? `Browser PQ (${algorithm})` },
    })
    expect(optRes.statusCode).toBe(200)
    const opt = optRes.json()

    const signingBytes = buildPqEnrollmentSigningBytes({
      domain: PROOF_V2_PQ_ENROLL_DOMAIN,
      action: 'enroll_pq_credential',
      identityUrn: opt.identityUrn,
      genesisFingerprint: opt.genesisFingerprint,
      challenge: opt.challenge,
      algorithm,
      keyFingerprint: kp.keyFingerprint,
    })
    const popSig = bytesToBase64Url(signPqBytes(algorithm, signingBytes, kp.secretKey, PROOF_V2_PQ_ENROLL_DOMAIN))

    const verRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/credentials/pq/verify`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        ceremonyId: opt.ceremonyId,
        stepUpToken,
        algorithm,
        publicKeyRaw: kp.publicKeyRaw,
        proofOfPossessionSignature: popSig,
        ...(opts.encryptedSeedVault !== undefined ? { encryptedSeedVault: opts.encryptedSeedVault } : {}),
      },
    })
    return { verRes, kp }
  }

  it('enrolls ML-DSA-65 with opaque PRF seed vault, protects vault privacy, upgrades manifest to v2, and issues offline-verifiable hybrid & standalone PQ proofs', async () => {
    const app = await testApp()
    const user = await createUser({ email: 'pq-alice@test.dev' })
    const otherUser = await createUser({ email: 'pq-mallory@test.dev' })
    const jwt = await tokenFor(user)
    const otherJwt = await tokenFor(otherUser)
    const yubikey = new PqTestWebAuthnKey()

    const { identityId, identityUrn, webauthnCredId } = await createIdentity(app, jwt, 'pq-alice', yubikey)

    // Before PQ enrollment: manifestVersion === 1, requirePostQuantum live challenge rejected, policy toggle blocked
    const manifestV1 = (await app.inject({ method: 'GET', url: '/api/proof/profiles/pq-alice/manifest.json' })).json()
    expect(manifestV1.manifestVersion).toBe(1)
    expect(manifestV1.continuity.postQuantumReady).toBe(false)

    const pqChallengeTooEarly = await app.inject({
      method: 'POST',
      url: '/api/proof/challenges',
      payload: { target: 'pq-alice', requirePostQuantum: true },
    })
    expect(pqChallengeTooEarly.statusCode).toBe(409)
    expect(pqChallengeTooEarly.json().error).toBe('no_active_pq_credentials')

    const polStepEarly = await doStepUp(app, jwt, identityId, yubikey, 'policy_update')
    const polEarlyRes = await app.inject({
      method: 'PATCH',
      url: `/api/proof/identities/${identityId}/policy`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: polStepEarly, requirePostQuantumProofs: true },
    })
    expect(polEarlyRes.statusCode).toBe(409)
    expect(polEarlyRes.json().error).toBe('no_active_pq_credentials')

    // Adversarial: plaintext secret in encryptedSeedVault MUST be rejected!
    const leakVaultAttempt = await enrollPqKey(app, jwt, identityId, yubikey, 'ML-DSA-65', {
      encryptedSeedVault: {
        version: 1,
        kdf: 'webauthn-prf-hkdf-sha384',
        cipher: 'aes-256-gcm',
        salt: bytesToBase64Url(randomBytes(32)),
        iv: bytesToBase64Url(randomBytes(12)),
        ciphertext: bytesToBase64Url(randomBytes(48)),
        seed: bytesToBase64Url(randomBytes(32)), // FORBIDDEN!
      },
    })
    expect(leakVaultAttempt.verRes.statusCode).toBe(400)
    expect(leakVaultAttempt.verRes.json().error).toBe('invalid_seed_vault')

    // Valid enrollment with opaque WebAuthn PRF-wrapped seed vault
    const validVault = {
      version: 1,
      kdf: 'webauthn-prf-hkdf-sha384',
      cipher: 'aes-256-gcm',
      salt: bytesToBase64Url(randomBytes(32)),
      iv: bytesToBase64Url(randomBytes(12)),
      ciphertext: bytesToBase64Url(randomBytes(48)),
      wrappingCredentialId: yubikey.credentialId,
    }
    const { verRes: enrollRes, kp: pq65 } = await enrollPqKey(app, jwt, identityId, yubikey, 'ML-DSA-65', {
      label: 'PRF ML-DSA-65 Key',
      encryptedSeedVault: validVault,
    })
    expect(enrollRes.statusCode).toBe(201)
    const pqCred = enrollRes.json().credential
    expect(pqCred.kind).toBe('pq_mldsa')
    expect(pqCred.algorithm).toBe('ML-DSA-65')
    expect(pqCred.reference).toBe(`pq_${pqCred.id}`)
    expect(pqCred.hasEncryptedSeedVault).toBe(true)

    // Privacy check: public manifest & profile MUST NEVER expose encryptedSeedVault, and manifestVersion === 2
    const manifestV2 = (await app.inject({ method: 'GET', url: '/api/proof/profiles/pq-alice/manifest.json' })).json()
    expect(manifestV2.manifestVersion).toBe(2)
    expect(manifestV2.continuity.postQuantumReady).toBe(true)
    expect(manifestV2.continuity.activePqCredentialCount).toBe(1)
    const pubPqCred = manifestV2.credentials.find((c: any) => c.id === pqCred.id)
    expect(pubPqCred.publicKeyRaw).toBe(pq65.publicKeyRaw)
    expect(pubPqCred.encryptedSeedVault).toBeUndefined()
    expect(JSON.stringify(manifestV2)).not.toContain(validVault.ciphertext)

    // Factor independence: 1 WebAuthn + 1 PQ key MUST NOT allow enabling 2-factor WebAuthn policy
    const myIds = (
      await app.inject({ method: 'GET', url: '/api/proof/me/identities', headers: { authorization: `Bearer ${jwt}` } })
    ).json()
    expect(myIds.identities[0].factorIndependence.canEnableMultiFactor).toBe(false)
    expect(myIds.identities[0].factorIndependence.hasPostQuantumKey).toBe(true)

    // Owner-only vault fetch succeeds; cross-account vault fetch fails
    const vaultGetOwner = await app.inject({
      method: 'GET',
      url: `/api/proof/identities/${identityId}/credentials/${pqCred.id}/vault`,
      headers: { authorization: `Bearer ${jwt}` },
    })
    expect(vaultGetOwner.statusCode).toBe(200)
    expect(vaultGetOwner.json().encryptedSeedVault).toEqual(validVault)

    const vaultGetOther = await app.inject({
      method: 'GET',
      url: `/api/proof/identities/${identityId}/credentials/${pqCred.id}/vault`,
      headers: { authorization: `Bearer ${otherJwt}` },
    })
    expect(vaultGetOther.statusCode).toBe(404)

    // Rotate vault to PBKDF2-SHA384 with fresh step-up
    const vaultStepUp = await doStepUp(app, jwt, identityId, yubikey, 'pq_vault_update', {
      targetCredentialId: pqCred.id,
    })
    const rotatedVault = {
      version: 1,
      kdf: 'pbkdf2-sha384',
      cipher: 'aes-256-gcm',
      salt: bytesToBase64Url(randomBytes(32)),
      iv: bytesToBase64Url(randomBytes(12)),
      ciphertext: bytesToBase64Url(randomBytes(48)),
      iterations: 600_000,
    }
    const vaultPut = await app.inject({
      method: 'PUT',
      url: `/api/proof/identities/${identityId}/credentials/${pqCred.id}/vault`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: vaultStepUp, encryptedSeedVault: rotatedVault },
    })
    expect(vaultPut.statusCode).toBe(200)
    expect(vaultPut.json().encryptedSeedVault).toEqual(rotatedVault)

    // ── Quick Proof v2 Hybrid (ES256 + ML-DSA-65) ────────────────────────────
    const qOptRes = await app.inject({
      method: 'POST',
      url: '/api/proof/quick/options',
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        identityId,
        version: 2,
        signatureType: 'hybrid',
        recipient: 'bob',
        description: 'Hybrid PQ verification',
        createShortLink: true,
      },
    })
    expect(qOptRes.statusCode).toBe(200)
    const qOpt = qOptRes.json()
    expect(qOpt.proofVersion).toBe(2)
    expect(qOpt.signatureType).toBe('hybrid')
    expect(qOpt.pqCredential.algorithm).toBe('ML-DSA-65')

    const pqSigQuick = await signProofV2WithPq(qOpt.proofPreview, {
      credentialId: qOpt.pqCredential.reference,
      algorithm: 'ML-DSA-65',
      keyFingerprint: pq65.keyFingerprint,
      secretKey: pq65.secretKey,
    })

    // First verify corrupted ML-DSA signature is rejected cleanly (400 pq_signature_invalid)
    const badOptRes = await app.inject({
      method: 'POST',
      url: '/api/proof/quick/options',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { identityId, version: 2, signatureType: 'hybrid' },
    })
    const badOpt = badOptRes.json()
    const badPqBytes = base64UrlToBytes(pqSigQuick.signature)
    badPqBytes[0] ^= 0xff
    const badComplete = await app.inject({
      method: 'POST',
      url: '/api/proof/quick/complete',
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        ceremonyId: badOpt.ceremonyId,
        response: yubikey.authenticate({ challenge: badOpt.options.challenge, origin, rpId }),
        pqSignatures: [{ ...pqSigQuick, signature: bytesToBase64Url(badPqBytes) }],
      },
    })
    expect(badComplete.statusCode).toBe(400)
    expect(badComplete.json().error).toBe('pq_signature_invalid')

    // Now complete the valid hybrid Quick Proof v2
    const qCompRes = await app.inject({
      method: 'POST',
      url: '/api/proof/quick/complete',
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        ceremonyId: qOpt.ceremonyId,
        response: yubikey.authenticate({ challenge: qOpt.options.challenge, origin, rpId }),
        pqSignatures: [pqSigQuick],
      },
    })
    expect(qCompRes.statusCode).toBe(201)
    const qComp = qCompRes.json()
    expect(qComp.securityLevel).toBe('hybrid_pq')
    expect(qComp.proof.version).toBe(2)
    expect(qComp.shortCode).toBeTruthy()

    // Independent 100% offline verification via @virvixr/proof-verify + fragment round-trip
    const fragDecoded = decodeProofFragment(qComp.fragmentUrl.split('#')[1])
    const offlineCheck = await verifyProof(fragDecoded, {
      manifest: manifestV2 as PublicKeyManifestV1,
      expectedOrigins: config.proof.expectedOrigins,
      expectedRpId: rpId,
      requirePostQuantum: true,
    })
    expect(offlineCheck.overallStatus).toBe('valid')
    expect(offlineCheck.securityLevel).toBe('hybrid_pq')

    // Server-assisted verification endpoint
    const srvVerify = await app.inject({
      method: 'POST',
      url: '/api/proof/proofs/verify',
      payload: { proof: qComp.proof, requirePostQuantum: true, expectedRecipient: 'bob' },
    })
    expect(srvVerify.statusCode).toBe(200)
    expect(srvVerify.json().verification.overallStatus).toBe('valid')
    expect(srvVerify.json().verification.securityLevel).toBe('hybrid_pq')
    expect(srvVerify.json().recipientMatch).toBe('matched')

    // ── Standalone PQ Quick Proof v2 (ML-DSA-87) ─────────────────────────────
    const { verRes: enroll87Res, kp: pq87 } = await enrollPqKey(app, jwt, identityId, yubikey, 'ML-DSA-87', {
      label: 'CNSA 2.0 ML-DSA-87 Key',
    })
    expect(enroll87Res.statusCode).toBe(201)
    const pq87Id = enroll87Res.json().credential.id as string

    const pqOnlyOpt = (
      await app.inject({
        method: 'POST',
        url: '/api/proof/quick/options',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { identityId, version: 2, signatureType: 'pq', pqCredentialId: pq87Id },
      })
    ).json()
    expect(pqOnlyOpt.options).toBeNull()
    expect(pqOnlyOpt.pqCredential.algorithm).toBe('ML-DSA-87')

    const pqOnlySig = await signProofV2WithPq(pqOnlyOpt.proofPreview, {
      credentialId: pqOnlyOpt.pqCredential.reference,
      algorithm: 'ML-DSA-87',
      keyFingerprint: pq87.keyFingerprint,
      secretKey: pq87.secretKey,
    })
    const pqOnlyComp = await app.inject({
      method: 'POST',
      url: '/api/proof/quick/complete',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { ceremonyId: pqOnlyOpt.ceremonyId, pqSignatures: [pqOnlySig] },
    })
    expect(pqOnlyComp.statusCode).toBe(201)
    expect(pqOnlyComp.json().securityLevel).toBe('pq_only')
    expect((pqOnlyComp.json().proof as VirviProofV2).webauthn).toBeUndefined()

    // ── Live Challenge v2 with requirePostQuantum: true ──────────────────────
    const chalCreate = await app.inject({
      method: 'POST',
      url: '/api/proof/challenges',
      payload: {
        target: 'pq-alice',
        purpose: 'high-value-wire',
        recipient: 'treasury',
        requirePostQuantum: true,
      },
    })
    expect(chalCreate.statusCode).toBe(201)
    const chal = chalCreate.json()
    expect(chal.requirePostQuantum).toBe(true)

    // Attempting to respond with v1 MUST be rejected (403 post_quantum_required)
    const v1Reject = await app.inject({
      method: 'POST',
      url: `/api/proof/challenges/${chal.challengeCode}/options`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { version: 1 },
    })
    expect(v1Reject.statusCode).toBe(403)
    expect(v1Reject.json().error).toBe('post_quantum_required')

    // Respond with v2 hybrid (defaults automatically because challenge requires PQ)
    const liveOpt = (
      await app.inject({
        method: 'POST',
        url: `/api/proof/challenges/${chal.challengeCode}/options`,
        headers: { authorization: `Bearer ${jwt}` },
        payload: { pqCredentialId: pqCred.id },
      })
    ).json()
    expect(liveOpt.proofVersion).toBe(2)
    expect(liveOpt.signatureType).toBe('hybrid')

    const livePqSig = await signProofV2WithPq(liveOpt.proofPreview, {
      credentialId: liveOpt.pqCredential.reference,
      algorithm: 'ML-DSA-65',
      keyFingerprint: pq65.keyFingerprint,
      secretKey: pq65.secretKey,
    })
    const liveRespond = await app.inject({
      method: 'POST',
      url: `/api/proof/challenges/${chal.challengeCode}/respond`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        ceremonyId: liveOpt.ceremonyId,
        response: yubikey.authenticate({ challenge: liveOpt.options.challenge, origin, rpId }),
        pqSignatures: [livePqSig],
      },
    })
    expect(liveRespond.statusCode).toBe(201)
    expect(liveRespond.json().securityLevel).toBe('hybrid_pq')
    expect(liveRespond.json().proof.challenge).toBe(chal.nonce)

    // ── Policy requirePostQuantumProofs & PQ Key Revocation ──────────────────
    const polStep = await doStepUp(app, jwt, identityId, yubikey, 'policy_update')
    const polOn = await app.inject({
      method: 'PATCH',
      url: `/api/proof/identities/${identityId}/policy`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: polStep, requirePostQuantumProofs: true },
    })
    expect(polOn.statusCode).toBe(200)
    expect(polOn.json().policy.requirePostQuantumProofs).toBe(true)

    // With policy enabled, explicit v1 Quick Proof is blocked
    const v1QuickBlocked = await app.inject({
      method: 'POST',
      url: '/api/proof/quick/options',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { identityId, version: 1 },
    })
    expect(v1QuickBlocked.statusCode).toBe(403)
    expect(v1QuickBlocked.json().error).toBe('post_quantum_required')

    // Revoking the LAST WebAuthn credential is STILL blocked even though 2 PQ keys exist!
    const revokeWaStep = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/step-up/options`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { action: 'credential_revoke', targetCredentialId: webauthnCredId },
    })
    expect(revokeWaStep.statusCode).toBe(409)
    expect(revokeWaStep.json().error).toBe('last_active_credential')

    // Ensure revocation timestamp is strictly in a later Unix second than qComp.proof.issuedAt
    // (the verifier fails closed if revokedAt falls in the same 1s granularity window as issuance).
    while (Math.floor(Date.now() / 1000) <= qComp.proof.issuedAt) {
      await new Promise((r) => setTimeout(r, 50))
    }

    // Revoking a PQ key IS allowed with a single active WebAuthn credential
    const revokePqStep = await doStepUp(app, jwt, identityId, yubikey, 'credential_revoke', {
      targetCredentialId: pqCred.id,
    })
    const revokePqRes = await app.inject({
      method: 'POST',
      url: `/api/proof/identities/${identityId}/credentials/${pqCred.id}/revoke`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { stepUpToken: revokePqStep, reason: 'Rotating ML-DSA key' },
    })
    expect(revokePqRes.statusCode).toBe(200)
    expect(revokePqRes.json().credential.status).toBe('revoked')

    // Previously issued hybrid proof signed by pqCred now verifies as valid_credential_revoked!
    const afterRevokeVerify = await app.inject({
      method: 'POST',
      url: '/api/proof/proofs/verify',
      payload: { proof: qComp.proof, expectedIdentity: identityUrn },
    })
    expect(afterRevokeVerify.statusCode).toBe(200)
    expect(afterRevokeVerify.json().verification.overallStatus).toBe('valid_credential_revoked')
    expect(afterRevokeVerify.json().verification.cryptographicallyValid).toBe(true)
    expect(afterRevokeVerify.json().verification.securityLevel).toBe('hybrid_pq')

    // ── /api/v1/proof/* Versioned API & Log Redaction Verification (LIV-273) ──
    expect(redactPairingCode('/api/v1/proof/challenges/secretChallengeCode12345')).toBe('/api/v1/proof/challenges/:code')
    expect(redactPairingCode('/api/v1/proof/artifacts/secretShortCode12345')).toBe('/api/v1/proof/artifacts/:code')

    const v1Profile = await app.inject({ method: 'GET', url: '/api/v1/proof/profiles/pq-alice' })
    expect(v1Profile.statusCode).toBe(200)
    expect(v1Profile.json().identity.urn).toBe(identityUrn)

    const v1Manifest = await app.inject({ method: 'GET', url: '/api/v1/proof/profiles/pq-alice/manifest.json' })
    expect(v1Manifest.statusCode).toBe(200)
    expect(v1Manifest.json().manifestVersion).toBe(2)

    const v1Challenge = await app.inject({
      method: 'POST',
      url: '/api/v1/proof/challenges',
      payload: { target: 'pq-alice', purpose: 'sdk-e2e', requirePostQuantum: true },
    })
    expect(v1Challenge.statusCode).toBe(201)
    const v1Code = v1Challenge.json().challengeCode as string

    const v1Poll = await app.inject({ method: 'GET', url: `/api/v1/proof/challenges/${v1Code}` })
    expect(v1Poll.statusCode).toBe(200)
    expect(v1Poll.json().status).toBe('pending')
    expect(v1Poll.json().requirePostQuantum).toBe(true)

    const v1Verify = await app.inject({
      method: 'POST',
      url: '/api/v1/proof/proofs/verify',
      payload: { proof: qComp.proof, expectedIdentity: identityUrn, requirePostQuantum: true },
    })
    expect(v1Verify.statusCode).toBe(200)
    expect(v1Verify.json().verification.overallStatus).toBe('valid_credential_revoked')

    // ── Content Authenticity SHA-256 Artifact Signing & Verification (LIV-273) ──
    const glbBytes = Buffer.from('glTF-sample-wearable-binary-payload')
    const glbSha256 = createHash('sha256').update(glbBytes).digest('hex')
    const wrongSha256 = createHash('sha256').update(Buffer.from('tampered-glb')).digest('hex')

    const contentOpt = await app.inject({
      method: 'POST',
      url: '/api/proof/quick/options',
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        identityId,
        version: 2,
        signatureType: 'pq',
        pqCredentialId: pq87Id,
        contentSha256: glbSha256,
        contentName: 'cyber-jacket.glb',
        contentType: 'model/gltf-binary',
        contentBytes: glbBytes.byteLength,
      },
    })
    expect(contentOpt.statusCode).toBe(200)
    const contentOptJson = contentOpt.json()
    expect(contentOptJson.proofPreview.purpose).toBe('content-authenticity')
    expect(contentOptJson.proofPreview.context.contentSha256).toBe(glbSha256)

    const contentPqSig = await signProofV2WithPq(contentOptJson.proofPreview, {
      credentialId: enroll87Res.json().credential.reference,
      algorithm: 'ML-DSA-87',
      keyFingerprint: pq87.keyFingerprint,
      secretKey: pq87.secretKey,
    })
    const contentComp = await app.inject({
      method: 'POST',
      url: '/api/proof/quick/complete',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { ceremonyId: contentOptJson.ceremonyId, pqSignatures: [contentPqSig] },
    })
    expect(contentComp.statusCode).toBe(201)
    const contentProof = contentComp.json().proof

    const contentVerifyOk = await app.inject({
      method: 'POST',
      url: '/api/v1/proof/proofs/verify',
      payload: { proof: contentProof, expectedContentSha256: glbSha256, requirePostQuantum: true },
    })
    expect(contentVerifyOk.statusCode).toBe(200)
    expect(contentVerifyOk.json().verification.overallStatus).toBe('valid')
    expect(contentVerifyOk.json().contentHashMatch).toBe('matched')

    const contentVerifyMismatch = await app.inject({
      method: 'POST',
      url: '/api/v1/proof/proofs/verify',
      payload: { proof: contentProof, expectedContentSha256: wrongSha256, requirePostQuantum: true },
    })
    expect(contentVerifyMismatch.statusCode).toBe(200)
    expect(contentVerifyMismatch.json().verification.overallStatus).toBe('invalid')
    expect(contentVerifyMismatch.json().verification.errorCode).toBe('CONTENT_HASH_MISMATCH')
    expect(contentVerifyMismatch.json().contentHashMatch).toBe('mismatch')
  })

  it('hardens PQ vault, recovery JWK/signature validation, and non-UUID identity lookups', async () => {
    // Case-variant secret fields and oversized base64url fields in encrypted seed vault
    expect(() =>
      validateEncryptedSeedVault({
        version: 1,
        kdf: 'webauthn-prf-hkdf-sha384',
        cipher: 'aes-256-gcm',
        salt: 'a'.repeat(32),
        iv: 'a'.repeat(16),
        ciphertext: 'a'.repeat(80),
        SecretKey: 'leaked',
      }),
    ).toThrow(/Plaintext secret field/)
    expect(() =>
      validateEncryptedSeedVault({
        version: 1,
        kdf: 'webauthn-prf-hkdf-sha384',
        cipher: 'aes-256-gcm',
        salt: 'a'.repeat(32),
        iv: 'a'.repeat(16),
        ciphertext: 'a'.repeat(600),
      }),
    ).toThrow(/base64url/)

    // Recovery JWK: case-variant private key field, invalid coord length, orphaned pqPublicKey
    const ed = generateKeyPairSync('ed25519')
    const edPub = ed.publicKey.export({ format: 'jwk' }) as Record<string, unknown>
    expect(() =>
      validateRecoveryPublicKeyJwk({ algorithm: 'Ed25519', publicKeyJwk: { ...edPub, D: 'secret' } }),
    ).toThrow(/Private key material/)
    expect(() =>
      validateRecoveryPublicKeyJwk({ algorithm: 'Ed25519', publicKeyJwk: { kty: 'OKP', crv: 'Ed25519', x: 'a'.repeat(60) } }),
    ).toThrow(/32 bytes/)
    expect(() =>
      validateRecoveryPublicKeyJwk({ algorithm: 'Ed25519', publicKeyJwk: edPub, pqPublicKey: 'AAAA' }),
    ).toThrow(/pqAlgorithm is required/)

    // Recovery signature verification rejects non-base64url chars and mismatched kty/crv
    const envelope = {
      domain: 'virvi-proof:recovery:v1' as const,
      action: 'register_recovery_kit' as const,
      identityUrn: 'urn:virvi:identity:test',
      genesisFingerprint: '0'.repeat(96),
      challenge: 'chal',
    }
    expect(
      verifyRecoveryKeySignature({
        algorithm: 'Ed25519',
        publicKeyJwk: edPub,
        envelope,
        signatureBase64Url: 'invalid+chars/not==base64url'.padEnd(64, 'a'),
      }),
    ).toBe(false)
    expect(
      verifyRecoveryKeySignature({
        algorithm: 'ES256',
        publicKeyJwk: edPub,
        envelope,
        signatureBase64Url: 'a'.repeat(86),
      }),
    ).toBe(false)

    // Non-UUID identity IDs return clean 404 ProofError instead of Postgres 22P02 500
    const user = await createUser()
    await expect(listIdentityDelegations({ userId: user.id, identityId: 'not-a-uuid' })).rejects.toMatchObject({ statusCode: 404, code: 'identity_not_found' })
    await expect(getActiveGuardianSet({ userId: user.id, identityId: 'not-a-uuid' })).rejects.toMatchObject({ statusCode: 404, code: 'identity_not_found' })
    await expect(listIssuedAttestations({ userId: user.id, identityId: 'not-a-uuid' })).rejects.toMatchObject({ statusCode: 404, code: 'identity_not_found' })
    await expect(submitGuardianApproval({ userId: user.id, subjectIdentityId: 'not-a-uuid', approval: {} })).rejects.toMatchObject({ statusCode: 404, code: 'identity_not_found' })
  })
})
