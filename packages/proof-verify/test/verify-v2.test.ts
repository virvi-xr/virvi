import { describe, it, expect } from 'vitest'
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto'
import {
  MAX_PROOF_BYTES,
  PROOF_V1_EVENT_DOMAIN,
  base64UrlToBytes,
  bytesToBase64Url,
  canonicalJson,
  computePqKeyFingerprint,
  computeProofChallengeV1,
  computeProofPayloadV2,
  decodeProofFragment,
  encodeProofFragment,
  generatePqKeyPair,
  sha256Hex,
  sha384Hex,
  signManifestEventWithPq,
  signProofV2WithPq,
  verifyManifestEventChain,
  verifyProof,
  zeroizeBytes,
  type AllowedPqAlgorithm,
  type PublicKeyManifestEvent,
  type PublicKeyManifestV1,
  type VirviProofV1,
  type VirviProofV2,
  type VirviProofV2SignatureTarget,
} from '../src/index.js'

const IDENTITY_URN = 'urn:virvi:identity:11111111-2222-4333-8444-555555555555'
const WEBAUTHN_CRED_REF = 'cred_aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const PQ_CRED_REF = 'pq_11111111-2222-4333-8444-555555555555'

async function makeV2Vector(opts: {
  signatureType?: 'hybrid' | 'pq'
  classicalAlg?: 'ES256' | 'ES384'
  pqAlg?: AllowedPqAlgorithm
  mode?: 'quick' | 'live'
  issuedAt?: number
  notBefore?: number
  expiresAt?: number
  uv?: boolean
  up?: boolean
  be?: boolean
  webauthnStatus?: 'active' | 'revoked'
  webauthnRevokedAt?: string | null
  pqStatus?: 'active' | 'revoked'
  pqRevokedAt?: string | null
  secondPqAlg?: AllowedPqAlgorithm
} = {}) {
  const signatureType = opts.signatureType ?? 'hybrid'
  const classicalAlg = opts.classicalAlg ?? 'ES256'
  const pqAlg = opts.pqAlg ?? 'ML-DSA-65'
  const now = opts.issuedAt ?? 1796300000
  const notBefore = opts.notBefore ?? now
  const expiresAt = opts.expiresAt ?? now + 300
  const issuer = 'https://virvi.io'
  const rpId = 'virvi.io'
  const origin = 'https://virvi.io'
  const challenge = bytesToBase64Url(new Uint8Array(randomBytes(32)))

  // Classical WebAuthn key
  const namedCurve = classicalAlg === 'ES256' ? 'prime256v1' : 'secp384r1'
  const hashAlg = classicalAlg === 'ES256' ? 'sha256' : 'sha384'
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve })
  const jwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>
  const webauthnFingerprint = await sha384Hex(canonicalJson(jwk))

  // Primary PQ key
  const pqKp = await generatePqKeyPair(pqAlg)
  const pqKp2 = opts.secondPqAlg ? await generatePqKeyPair(opts.secondPqAlg) : null
  const pqCredRef2 = 'pq_99999999-8888-4777-8666-555555555555'

  const requiredSignatures: VirviProofV2SignatureTarget[] = []
  if (signatureType === 'hybrid') {
    requiredSignatures.push({
      type: 'webauthn',
      credentialId: WEBAUTHN_CRED_REF,
      algorithm: classicalAlg,
      keyFingerprint: webauthnFingerprint,
    })
  }
  requiredSignatures.push({
    type: 'pq',
    credentialId: PQ_CRED_REF,
    algorithm: pqAlg,
    keyFingerprint: pqKp.keyFingerprint,
  })
  if (pqKp2 && opts.secondPqAlg) {
    requiredSignatures.push({
      type: 'pq',
      credentialId: pqCredRef2,
      algorithm: opts.secondPqAlg,
      keyFingerprint: pqKp2.keyFingerprint,
    })
  }

  const baseClaims = {
    version: 2 as const,
    mode: opts.mode ?? ('quick' as const),
    issuer,
    rpId,
    identity: IDENTITY_URN,
    handle: 'unknower',
    purpose: 'identity-verification',
    proofId: 'proof-v2-vec-1',
    challenge,
    issuedAt: now,
    notBefore,
    expiresAt,
    context: {
      platform: 'decentraland',
      recipient: 'alice',
      description: 'Post-quantum hybrid confirmation',
    },
    signatureType,
    requiredSignatures,
  }

  const payload = await computeProofPayloadV2(baseClaims)

  // WebAuthn assertion (when hybrid)
  let webauthnLeg: VirviProofV2['webauthn'] = undefined
  if (signatureType === 'hybrid') {
    const rpIdHash = createHash('sha256').update(rpId).digest()
    let flags = 0
    if (opts.up ?? true) flags |= 0x01
    if (opts.uv ?? true) flags |= 0x04
    if (opts.be ?? false) flags |= 0x08
    const signCount = Buffer.alloc(4)
    signCount.writeUInt32BE(12, 0)
    const authData = Buffer.concat([rpIdHash, Buffer.from([flags]), signCount])
    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: 'webauthn.get',
        challenge: payload.challenge,
        origin,
        crossOrigin: false,
      }),
    )
    const clientDataHash = createHash('sha256').update(clientDataJSON).digest()
    const signedData = Buffer.concat([authData, clientDataHash])
    const signature = cryptoSign(hashAlg, signedData, privateKey)
    webauthnLeg = {
      credentialId: WEBAUTHN_CRED_REF,
      keyFingerprint: webauthnFingerprint,
      assertion: {
        authenticatorData: bytesToBase64Url(new Uint8Array(authData)),
        clientDataJSON: bytesToBase64Url(new Uint8Array(clientDataJSON)),
        signature: bytesToBase64Url(new Uint8Array(signature)),
      },
    }
  }

  // PQ signature(s)
  const pqSignatures = [
    await signProofV2WithPq(baseClaims, {
      credentialId: PQ_CRED_REF,
      algorithm: pqAlg,
      keyFingerprint: pqKp.keyFingerprint,
      secretKey: pqKp.secretKey,
    }),
  ]
  if (pqKp2 && opts.secondPqAlg) {
    pqSignatures.push(
      await signProofV2WithPq(baseClaims, {
        credentialId: pqCredRef2,
        algorithm: opts.secondPqAlg,
        keyFingerprint: pqKp2.keyFingerprint,
        secretKey: pqKp2.secretKey,
      }),
    )
  }

  const proof: VirviProofV2 = {
    ...baseClaims,
    ...(webauthnLeg ? { webauthn: webauthnLeg } : {}),
    pqSignatures,
  }

  const manifest: PublicKeyManifestV1 = {
    manifestVersion: 2,
    hashAlgorithm: 'SHA-384',
    issuer,
    rpId,
    identity: {
      urn: IDENTITY_URN,
      handle: 'unknower',
      displayName: 'Unknower',
      genesisFingerprint: 'a'.repeat(96),
      createdAt: new Date(now * 1000).toISOString(),
    },
    credentials: [
      {
        id: WEBAUTHN_CRED_REF.replace(/^cred_/, ''),
        reference: WEBAUTHN_CRED_REF,
        label: 'YubiKey 5C',
        kind: 'webauthn',
        algorithm: classicalAlg,
        publicKeyJwk: { ...jwk, alg: classicalAlg, use: 'sig' },
        keyFingerprint: webauthnFingerprint,
        storageClass: opts.be ? 'synced' : 'device_bound',
        status: opts.webauthnStatus ?? 'active',
        revokedAt: opts.webauthnRevokedAt ?? null,
        revokeReason: opts.webauthnStatus === 'revoked' ? 'Lost YubiKey' : null,
        createdAt: new Date((now - 3600) * 1000).toISOString(),
      },
      {
        id: PQ_CRED_REF.replace(/^pq_/, ''),
        reference: PQ_CRED_REF,
        label: `PQ Device Key (${pqAlg})`,
        kind: 'pq_mldsa',
        algorithm: pqAlg,
        publicKeyJwk: null,
        publicKeyRaw: pqKp.publicKeyRaw,
        keyFingerprint: pqKp.keyFingerprint,
        storageClass: 'device_bound',
        status: opts.pqStatus ?? 'active',
        revokedAt: opts.pqRevokedAt ?? null,
        revokeReason: opts.pqStatus === 'revoked' ? 'Rotated PQ seed' : null,
        createdAt: new Date((now - 3600) * 1000).toISOString(),
      },
      ...(pqKp2 && opts.secondPqAlg
        ? [
            {
              id: pqCredRef2.replace(/^pq_/, ''),
              reference: pqCredRef2,
              label: `PQ Recovery Key (${opts.secondPqAlg})`,
              kind: 'pq_mldsa',
              algorithm: opts.secondPqAlg,
              publicKeyJwk: null,
              publicKeyRaw: pqKp2.publicKeyRaw,
              keyFingerprint: pqKp2.keyFingerprint,
              storageClass: 'device_bound' as const,
              status: 'active' as const,
              revokedAt: null,
              revokeReason: null,
              createdAt: new Date((now - 3600) * 1000).toISOString(),
            },
          ]
        : []),
    ],
  }

  return {
    proof,
    manifest,
    now,
    jwk,
    webauthnFingerprint,
    pqKp,
    pqKp2,
  }
}

function flipFirstByteBase64Url(b64u: string): string {
  const bytes = base64UrlToBytes(b64u)
  bytes[0] ^= 0x01
  return bytesToBase64Url(bytes)
}

describe('@virvixr/proof-verify v2 post-quantum & hybrid verifier', () => {
  it('deterministically derives identical ML-DSA keys from a 32-byte seed and zeroizes secrets', async () => {
    const seed = new Uint8Array(32).fill(0x42)
    const kp1 = await generatePqKeyPair('ML-DSA-65', seed)
    const kp2 = await generatePqKeyPair('ML-DSA-65', seed)
    expect(kp1.publicKeyRaw).toBe(kp2.publicKeyRaw)
    expect(kp1.keyFingerprint).toBe(kp2.keyFingerprint)
    expect(kp1.keyFingerprint).toMatch(/^[0-9a-f]{96}$/)
    expect(await computePqKeyFingerprint('ML-DSA-65', kp1.publicKeyRaw)).toBe(kp1.keyFingerprint)

    zeroizeBytes(kp1.secretKey)
    zeroizeBytes(kp1.seed)
    expect(kp1.secretKey.every((b) => b === 0)).toBe(true)
    expect(kp1.seed.every((b) => b === 0)).toBe(true)
  })

  it('verifies hybrid WebAuthn + FIPS 204 ML-DSA-65 and ML-DSA-87 proofs 100% offline', async () => {
    for (const [classicalAlg, pqAlg] of [
      ['ES256', 'ML-DSA-65'],
      ['ES384', 'ML-DSA-87'],
    ] as const) {
      const { proof, manifest, now } = await makeV2Vector({
        signatureType: 'hybrid',
        classicalAlg,
        pqAlg,
      })
      const serialized = JSON.stringify(proof)
      expect(Buffer.byteLength(serialized, 'utf8')).toBeLessThan(MAX_PROOF_BYTES)

      const res = await verifyProof(serialized, {
        manifest,
        nowSeconds: now + 30,
        requirePostQuantum: true,
      })

      expect(res.overallStatus, `${classicalAlg}+${pqAlg}`).toBe('valid')
      expect(res.cryptographicallyValid).toBe(true)
      expect(res.securityLevel).toBe('hybrid_pq')
      expect(res.temporalStatus).toBe('valid')
      expect(res.credentialStatus).toBe('active')
      expect(res.headline).toBe('Authentic hybrid post-quantum signature · Valid & active')
      expect(res.details?.algorithm).toBe(classicalAlg)
      expect(res.details?.pqSignatures).toHaveLength(1)
      expect(res.details?.pqSignatures?.[0].algorithm).toBe(pqAlg)
      expect(res.details?.pqSignatures?.[0].credentialId).toBe(PQ_CRED_REF)
    }
  })

  it('verifies hybrid proofs with pinnedKey + pinnedPqKeys (no manifest)', async () => {
    const { proof, now, jwk, webauthnFingerprint, pqKp } = await makeV2Vector({
      signatureType: 'hybrid',
      classicalAlg: 'ES256',
      pqAlg: 'ML-DSA-65',
    })
    const res = await verifyProof(proof, {
      pinnedKey: {
        identity: IDENTITY_URN,
        credentialId: WEBAUTHN_CRED_REF,
        keyFingerprint: webauthnFingerprint,
        algorithm: 'ES256',
        publicKeyJwk: jwk,
      },
      pinnedPqKeys: [
        {
          identity: IDENTITY_URN,
          credentialId: PQ_CRED_REF,
          keyFingerprint: pqKp.keyFingerprint,
          algorithm: 'ML-DSA-65',
          publicKeyRaw: pqKp.publicKeyRaw,
        },
      ],
      nowSeconds: now + 10,
      requirePostQuantum: true,
    })
    expect(res.overallStatus).toBe('valid')
    expect(res.securityLevel).toBe('hybrid_pq')
    expect(res.credentialStatus).toBe('pinned_key')
  })

  it('verifies standalone PQ proofs (single ML-DSA-65 and multi-PQ ML-DSA-65 + ML-DSA-87)', async () => {
    const single = await makeV2Vector({ signatureType: 'pq', pqAlg: 'ML-DSA-65' })
    const resSingle = await verifyProof(single.proof, {
      manifest: single.manifest,
      nowSeconds: single.now + 10,
      requirePostQuantum: true,
    })
    expect(resSingle.overallStatus).toBe('valid')
    expect(resSingle.securityLevel).toBe('pq_only')
    expect(resSingle.headline).toBe('Authentic post-quantum signature · Valid & active')
    expect(resSingle.details?.algorithm).toBe('ML-DSA-65')
    expect(resSingle.details?.origin).toBeUndefined()
    expect(resSingle.details?.pqSignatures).toHaveLength(1)

    // Pinned PQ key without manifest
    const resPinned = await verifyProof(single.proof, {
      pinnedPqKeys: [
        {
          identity: IDENTITY_URN,
          credentialId: PQ_CRED_REF,
          keyFingerprint: single.pqKp.keyFingerprint,
          algorithm: 'ML-DSA-65',
          publicKeyRaw: single.pqKp.publicKeyRaw,
        },
      ],
      nowSeconds: single.now + 10,
    })
    expect(resPinned.overallStatus).toBe('valid')
    expect(resPinned.credentialStatus).toBe('pinned_key')

    // Multi-PQ signature proof (ML-DSA-65 + ML-DSA-87)
    const multi = await makeV2Vector({
      signatureType: 'pq',
      pqAlg: 'ML-DSA-65',
      secondPqAlg: 'ML-DSA-87',
    })
    const resMulti = await verifyProof(multi.proof, {
      manifest: multi.manifest,
      nowSeconds: multi.now + 10,
    })
    expect(resMulti.overallStatus).toBe('valid')
    expect(resMulti.details?.pqSignatures).toHaveLength(2)
    expect(resMulti.details?.pqSignatures?.map((s) => s.algorithm)).toEqual(['ML-DSA-65', 'ML-DSA-87'])
  })

  it('enforces strict AND semantics: corrupting EITHER WebAuthn OR ML-DSA fails verification', async () => {
    const { proof, manifest, now } = await makeV2Vector({ signatureType: 'hybrid' })

    // Corrupt ML-DSA signature while WebAuthn stays 100% valid
    const badPq: VirviProofV2 = {
      ...proof,
      pqSignatures: [
        {
          ...proof.pqSignatures[0],
          signature: flipFirstByteBase64Url(proof.pqSignatures[0].signature),
        },
      ],
    }
    const resBadPq = await verifyProof(badPq, { manifest, nowSeconds: now + 10 })
    expect(resBadPq.overallStatus).toBe('invalid')
    expect(resBadPq.cryptographicallyValid).toBe(false)
    expect(resBadPq.errorCode).toBe('PQ_SIGNATURE_INVALID')

    // Corrupt WebAuthn signature while ML-DSA stays 100% valid
    const badWebAuthn: VirviProofV2 = {
      ...proof,
      webauthn: {
        ...proof.webauthn!,
        assertion: {
          ...proof.webauthn!.assertion,
          signature: flipFirstByteBase64Url(proof.webauthn!.assertion.signature),
        },
      },
    }
    const resBadWebAuthn = await verifyProof(badWebAuthn, { manifest, nowSeconds: now + 10 })
    expect(resBadWebAuthn.overallStatus).toBe('invalid')
    expect(resBadWebAuthn.cryptographicallyValid).toBe(false)
    expect(resBadWebAuthn.errorCode).toBe('SIGNATURE_INVALID')
  })

  it('prevents ALL downgrade attacks (stripping PQ leg, cross-version v2→v1 replay, hybrid→pq stripping)', async () => {
    const { proof, manifest, now } = await makeV2Vector({ signatureType: 'hybrid' })

    // 1. Strip pqSignatures array
    const strippedPq = { ...proof, pqSignatures: [] }
    expect((await verifyProof(strippedPq, { manifest, nowSeconds: now })).errorCode).toBe('SIGNATURE_SET_MISMATCH')

    // 2. Strip PQ entry from requiredSignatures AND pqSignatures
    const strippedReq = {
      ...proof,
      requiredSignatures: proof.requiredSignatures.filter((t) => t.type === 'webauthn'),
      pqSignatures: [],
    }
    expect((await verifyProof(strippedReq, { manifest, nowSeconds: now })).errorCode).toBe('SIGNATURE_SET_MISMATCH')

    // 3. Cross-version downgrade attack: re-wrap the valid v2 WebAuthn assertion as a v1 proof!
    const downgradedV1: VirviProofV1 = {
      version: 1,
      mode: proof.mode,
      issuer: proof.issuer,
      rpId: proof.rpId,
      identity: proof.identity,
      handle: proof.handle,
      purpose: proof.purpose,
      proofId: proof.proofId,
      challenge: proof.challenge,
      issuedAt: proof.issuedAt,
      notBefore: proof.notBefore,
      expiresAt: proof.expiresAt,
      context: proof.context,
      credentialId: proof.webauthn!.credentialId,
      keyFingerprint: proof.webauthn!.keyFingerprint,
      signatureType: 'webauthn',
      assertion: proof.webauthn!.assertion,
    }
    const resDowngradeV1 = await verifyProof(downgradedV1, { manifest, nowSeconds: now })
    expect(resDowngradeV1.overallStatus).toBe('invalid')
    expect(resDowngradeV1.errorCode).toBe('CHALLENGE_MISMATCH')

    // 4. Hybrid → standalone PQ downgrade: drop WebAuthn leg and mutate signatureType & requiredSignatures
    const downgradedPq: VirviProofV2 = {
      ...proof,
      signatureType: 'pq',
      requiredSignatures: proof.requiredSignatures.filter((t) => t.type === 'pq'),
      webauthn: undefined,
    }
    const resDowngradePq = await verifyProof(downgradedPq, { manifest, nowSeconds: now })
    expect(resDowngradePq.overallStatus).toBe('invalid')
    expect(resDowngradePq.errorCode).toBe('PQ_SIGNATURE_INVALID')
  })

  it('invalidates v2 proofs when ANY bound claim is modified (both hybrid and standalone PQ)', async () => {
    const hybrid = await makeV2Vector({ signatureType: 'hybrid' })
    const standalone = await makeV2Vector({ signatureType: 'pq' })

    const mutations = (p: VirviProofV2): Array<[string, VirviProofV2]> => [
      ['purpose', { ...p, purpose: 'wire-transfer' }],
      ['recipient', { ...p, context: { ...p.context, recipient: 'mallory' } }],
      ['expiresAt', { ...p, expiresAt: p.expiresAt + 3600 }],
      ['handle', { ...p, handle: 'imposter' }],
      ['mode', { ...p, mode: 'live' }],
    ]

    for (const [label, mutated] of mutations(hybrid.proof)) {
      const res = await verifyProof(mutated, { manifest: hybrid.manifest, nowSeconds: hybrid.now })
      expect(res.overallStatus, `hybrid:${label}`).toBe('invalid')
      expect(res.errorCode, `hybrid:${label}`).toBe('CHALLENGE_MISMATCH')
    }

    for (const [label, mutated] of mutations(standalone.proof)) {
      const res = await verifyProof(mutated, { manifest: standalone.manifest, nowSeconds: standalone.now })
      expect(res.overallStatus, `pq:${label}`).toBe('invalid')
      expect(res.errorCode, `pq:${label}`).toBe('PQ_SIGNATURE_INVALID')
    }
  })

  it('rejects tampered publicKeyRaw, unsigned extra claims, v1-shaped v2 objects, and missing trust anchors', async () => {
    const { proof, manifest, now } = await makeV2Vector({ signatureType: 'hybrid' })

    // Tampered publicKeyRaw in manifest (valid length, wrong bytes for fingerprint)
    const badManifestKey: PublicKeyManifestV1 = {
      ...manifest,
      credentials: manifest.credentials.map((c) =>
        c.reference === PQ_CRED_REF
          ? { ...c, publicKeyRaw: flipFirstByteBase64Url(c.publicKeyRaw!) }
          : c,
      ),
    }
    expect((await verifyProof(proof, { manifest: badManifestKey, nowSeconds: now })).errorCode).toBe('PQ_KEY_INVALID')

    // Unsigned extra field on top level and nested objects
    expect(
      (await verifyProof({ ...proof, role: 'admin' } as unknown as VirviProofV2, { manifest, nowSeconds: now }))
        .errorCode,
    ).toBe('UNSIGNED_EXTRA_CLAIMS')
    expect(
      (
        await verifyProof(
          {
            ...proof,
            pqSignatures: [{ ...proof.pqSignatures[0], extra: 1 }],
          } as unknown as VirviProofV2,
          { manifest, nowSeconds: now },
        )
      ).errorCode,
    ).toBe('UNSIGNED_EXTRA_CLAIMS')

    // Missing trust anchor for hybrid (only pinnedKey without pinnedPqKeys)
    const noAnchor = await verifyProof(proof, { nowSeconds: now })
    expect(noAnchor.errorCode).toBe('TRUST_ANCHOR_REQUIRED')
  })

  it('enforces requirePostQuantum: true policy against classical v1 proofs', async () => {
    // Build a valid v1 proof
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const jwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>
    const keyFingerprint = await sha384Hex(canonicalJson(jwk))
    const now = 1796300000
    const claims = {
      version: 1 as const,
      mode: 'quick' as const,
      issuer: 'https://virvi.io',
      rpId: 'virvi.io',
      identity: IDENTITY_URN,
      purpose: 'identity-verification',
      proofId: 'v1-policy-test',
      challenge: bytesToBase64Url(new Uint8Array(randomBytes(32))),
      issuedAt: now,
      notBefore: now,
      expiresAt: now + 300,
      signatureType: 'webauthn' as const,
    }
    const expectedChallenge = await computeProofChallengeV1(claims)
    const rpIdHash = createHash('sha256').update('virvi.io').digest()
    const authData = Buffer.concat([rpIdHash, Buffer.from([0x05]), Buffer.alloc(4)])
    const clientDataJSON = Buffer.from(
      JSON.stringify({ type: 'webauthn.get', challenge: expectedChallenge, origin: 'https://virvi.io' }),
    )
    const signedData = Buffer.concat([authData, createHash('sha256').update(clientDataJSON).digest()])
    const signature = cryptoSign('sha256', signedData, privateKey)
    const v1Proof: VirviProofV1 = {
      ...claims,
      credentialId: WEBAUTHN_CRED_REF,
      keyFingerprint,
      assertion: {
        authenticatorData: bytesToBase64Url(new Uint8Array(authData)),
        clientDataJSON: bytesToBase64Url(new Uint8Array(clientDataJSON)),
        signature: bytesToBase64Url(new Uint8Array(signature)),
      },
    }

    const pinnedKey = {
      identity: IDENTITY_URN,
      credentialId: WEBAUTHN_CRED_REF,
      keyFingerprint,
      algorithm: 'ES256' as const,
      publicKeyJwk: jwk,
    }

    // Without policy: v1 passes as 'classical'
    const resClassical = await verifyProof(v1Proof, { pinnedKey, nowSeconds: now + 10 })
    expect(resClassical.overallStatus).toBe('valid')
    expect(resClassical.securityLevel).toBe('classical')

    // With requirePostQuantum: true → rejected
    const resPolicy = await verifyProof(v1Proof, { pinnedKey, nowSeconds: now + 10, requirePostQuantum: true })
    expect(resPolicy.overallStatus).toBe('invalid')
    expect(resPolicy.errorCode).toBe('POST_QUANTUM_REQUIRED')
  })

  it('handles PQ credential revocation before/after issuance and temporal expiration cleanly', async () => {
    const revokedBefore = await makeV2Vector({
      issuedAt: 1796300000,
      pqStatus: 'revoked',
      pqRevokedAt: new Date(1796299000 * 1000).toISOString(),
    })
    const resBefore = await verifyProof(revokedBefore.proof, {
      manifest: revokedBefore.manifest,
      nowSeconds: revokedBefore.now + 10,
    })
    expect(resBefore.overallStatus).toBe('invalid')
    expect(resBefore.errorCode).toBe('CREDENTIAL_REVOKED_BEFORE_ISSUANCE')

    const revokedAfter = await makeV2Vector({
      issuedAt: 1796300000,
      pqStatus: 'revoked',
      pqRevokedAt: new Date(1796300100 * 1000).toISOString(),
    })
    const resAfter = await verifyProof(revokedAfter.proof, {
      manifest: revokedAfter.manifest,
      nowSeconds: revokedAfter.now + 150,
    })
    expect(resAfter.overallStatus).toBe('valid_credential_revoked')
    expect(resAfter.cryptographicallyValid).toBe(true)
    expect(resAfter.securityLevel).toBe('hybrid_pq')
    expect(resAfter.credentialStatus).toBe('revoked_after_issuance')
    expect(resAfter.warnings.some((w) => w.includes('PQ Device Key'))).toBe(true)

    const expired = await makeV2Vector({ issuedAt: 1796300000, expiresAt: 1796300300 })
    const resExp = await verifyProof(expired.proof, {
      manifest: expired.manifest,
      nowSeconds: expired.now + 600,
    })
    expect(resExp.overallStatus).toBe('valid_expired')
    expect(resExp.cryptographicallyValid).toBe(true)
    expect(resExp.headline).toBe('Authentic hybrid post-quantum signature · Expired')
  })

  it('round-trips a full hybrid ES256 + ML-DSA-65 proof through #proof= URL fragments', async () => {
    const { proof, manifest, now } = await makeV2Vector({
      signatureType: 'hybrid',
      classicalAlg: 'ES256',
      pqAlg: 'ML-DSA-65',
    })
    const fragment = encodeProofFragment(proof)
    expect(fragment.length).toBeLessThan(12_000) // ~7-8 KB typical for ES256 + ML-DSA-65
    const decoded = decodeProofFragment(`#proof=${fragment}`)
    const res = await verifyProof(decoded, { manifest, nowSeconds: now + 5, requirePostQuantum: true })
    expect(res.overallStatus).toBe('valid')
    expect(res.securityLevel).toBe('hybrid_pq')
  })

  it('verifies PQ-signed manifest continuity logs and rejects tampered event PQ signatures', async () => {
    const { proof, manifest, now, pqKp } = await makeV2Vector({ signatureType: 'hybrid', pqAlg: 'ML-DSA-65' })
    const t1 = new Date((now - 3600) * 1000).toISOString()
    const t2 = new Date((now - 1800) * 1000).toISOString()

    const ev1Base = {
      seq: 1,
      eventType: 'identity_created',
      payload: { handle: 'unknower' },
      prevEventHash: null,
      occurredAt: t1,
    }
    const ev1Hash = await sha384Hex(
      canonicalJson({ domain: PROOF_V1_EVENT_DOMAIN, identityUrn: IDENTITY_URN, ...ev1Base }),
    )
    const ev1: PublicKeyManifestEvent = { ...ev1Base, eventHash: ev1Hash }
    ev1.pqSignature = signManifestEventWithPq(IDENTITY_URN, ev1, {
      credentialId: PQ_CRED_REF,
      algorithm: 'ML-DSA-65',
      keyFingerprint: pqKp.keyFingerprint,
      secretKey: pqKp.secretKey,
    })

    const ev2Base = {
      seq: 2,
      eventType: 'pq_credential_registered',
      payload: { credentialId: PQ_CRED_REF, algorithm: 'ML-DSA-65' },
      prevEventHash: ev1Hash,
      occurredAt: t2,
    }
    const ev2Hash = await sha384Hex(
      canonicalJson({ domain: PROOF_V1_EVENT_DOMAIN, identityUrn: IDENTITY_URN, ...ev2Base }),
    )
    const ev2: PublicKeyManifestEvent = { ...ev2Base, eventHash: ev2Hash }
    ev2.pqSignature = signManifestEventWithPq(IDENTITY_URN, ev2, {
      credentialId: PQ_CRED_REF,
      algorithm: 'ML-DSA-65',
      keyFingerprint: pqKp.keyFingerprint,
      secretKey: pqKp.secretKey,
    })

    const signedManifest: PublicKeyManifestV1 = { ...manifest, continuityLog: [ev1, ev2] }
    const chainOk = await verifyManifestEventChain(IDENTITY_URN, signedManifest.continuityLog!, signedManifest.credentials)
    expect(chainOk.valid).toBe(true)
    expect(chainOk.pqSignedCount).toBe(2)

    const resOk = await verifyProof(proof, { manifest: signedManifest, nowSeconds: now + 10 })
    expect(resOk.overallStatus).toBe('valid')
    expect(resOk.details?.manifestChainValid).toBe(true)

    // Tamper with ev2's PQ signature → manifest chain must fail
    const badManifest: PublicKeyManifestV1 = {
      ...signedManifest,
      continuityLog: [
        ev1,
        {
          ...ev2,
          pqSignature: {
            ...ev2.pqSignature!,
            signature: flipFirstByteBase64Url(ev2.pqSignature!.signature),
          },
        },
      ],
    }
    const resBad = await verifyProof(proof, { manifest: badManifest, nowSeconds: now + 10 })
    expect(resBad.overallStatus).toBe('invalid')
    expect(resBad.errorCode).toBe('MANIFEST_CHAIN_INVALID')
  })

  it('binds and verifies SHA-256 content-authenticity artifacts offline and rejects modified hashes', async () => {
    const now = 1_796_500_000
    const pqKp = await generatePqKeyPair('ML-DSA-65')
    const content = 'Official release statement v2.26.0'
    const digest = await sha256Hex(content)
    const wrongDigest = await sha256Hex(`${content}!`)

    const requiredSignatures: VirviProofV2SignatureTarget[] = [
      {
        type: 'pq',
        credentialId: PQ_CRED_REF,
        algorithm: 'ML-DSA-65',
        keyFingerprint: pqKp.keyFingerprint,
      },
    ]
    const claims = {
      version: 2 as const,
      mode: 'quick' as const,
      issuer: 'https://virvi.io',
      rpId: 'virvi.io',
      identity: IDENTITY_URN,
      handle: 'alice',
      purpose: 'content-authenticity',
      proofId: '33333333-4444-4555-8666-777777777777',
      challenge: 'content-challenge-nonce-0123456789abcdef',
      issuedAt: now,
      notBefore: now,
      expiresAt: now + 300,
      context: {
        description: 'Release checksum',
        contentSha256: digest,
        contentName: 'release.txt',
        contentType: 'text/plain; charset=utf-8',
        contentBytes: content.length,
      },
      signatureType: 'pq' as const,
      requiredSignatures,
    }
    const pqSig = await signProofV2WithPq(claims, {
      credentialId: PQ_CRED_REF,
      algorithm: 'ML-DSA-65',
      keyFingerprint: pqKp.keyFingerprint,
      secretKey: pqKp.secretKey,
    })
    const proof: VirviProofV2 = { ...claims, pqSignatures: [pqSig] }
    const pinnedPqKeys = [
      {
        identity: IDENTITY_URN,
        credentialId: PQ_CRED_REF,
        keyFingerprint: pqKp.keyFingerprint,
        algorithm: 'ML-DSA-65' as const,
        publicKeyRaw: pqKp.publicKeyRaw,
      },
    ]

    const ok = await verifyProof(proof, {
      pinnedPqKeys,
      expectedContentSha256: digest,
      nowSeconds: now + 10,
    })
    expect(ok.overallStatus).toBe('valid')
    expect(ok.cryptographicallyValid).toBe(true)
    expect(ok.proof?.context?.contentSha256).toBe(digest)

    // Mismatched expectedContentSha256 fails closed
    const mismatch = await verifyProof(proof, {
      pinnedPqKeys,
      expectedContentSha256: wrongDigest,
      nowSeconds: now + 10,
    })
    expect(mismatch.overallStatus).toBe('invalid')
    expect(mismatch.errorCode).toBe('CONTENT_HASH_MISMATCH')

    // Swapping contentSha256 in the proof without re-signing invalidates the ML-DSA signature
    const tampered: VirviProofV2 = {
      ...proof,
      context: { ...proof.context, contentSha256: wrongDigest },
    }
    const tamperedRes = await verifyProof(tampered, {
      pinnedPqKeys,
      expectedContentSha256: wrongDigest,
      nowSeconds: now + 10,
    })
    expect(tamperedRes.overallStatus).toBe('invalid')
    expect(tamperedRes.errorCode).toBe('PQ_SIGNATURE_INVALID')

    // Malformed non-hex contentSha256 is rejected at schema validation
    const malformed: VirviProofV2 = {
      ...proof,
      context: { ...proof.context, contentSha256: 'not-a-sha256' },
    }
    const malformedRes = await verifyProof(malformed, { pinnedPqKeys, nowSeconds: now + 10 })
    expect(malformedRes.overallStatus).toBe('invalid')
    expect(malformedRes.errorCode).toBe('SCHEMA_INVALID')
  })
})
