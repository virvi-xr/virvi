import { describe, it, expect } from 'vitest'
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto'
import {
  MAX_PROOF_BYTES,
  base64UrlToBytes,
  bytesToBase64Url,
  canonicalJson,
  computePqKeyFingerprint,
  computeProofChallengeV1,
  decodeProofFragment,
  derToRawEcdsa,
  encodeProofFragment,
  rawEcdsaToDer,
  sha384Hex,
  verifyPqBytes,
  verifyProof,
  type PublicKeyManifestV1,
  type VirviProofV1,
} from '../src/index.js'

const IDENTITY_URN = 'urn:virvi:identity:11111111-2222-4333-8444-555555555555'
const CRED_REF = 'cred_aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

async function makeSignedVector(opts: {
  alg?: 'ES256' | 'ES384'
  uv?: boolean
  up?: boolean
  be?: boolean
  bs?: boolean
  origin?: string
  rpId?: string
  issuer?: string
  clientDataType?: string
  issuedAt?: number
  notBefore?: number
  expiresAt?: number
  mode?: 'quick' | 'live'
  credStatus?: 'active' | 'revoked'
  revokedAt?: string | null
  context?: VirviProofV1['context']
} = {}) {
  const alg = opts.alg ?? 'ES256'
  const namedCurve = alg === 'ES256' ? 'prime256v1' : 'secp384r1'
  const hashAlg = alg === 'ES256' ? 'sha256' : 'sha384'
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve })
  const jwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>
  const keyFingerprint = await sha384Hex(canonicalJson(jwk))

  const now = opts.issuedAt ?? 1796300000
  const notBefore = opts.notBefore ?? now
  const expiresAt = opts.expiresAt ?? now + 300
  const issuer = opts.issuer ?? 'https://virvi.io'
  const rpId = opts.rpId ?? 'virvi.io'
  const origin = opts.origin ?? 'https://virvi.io'
  const challenge = bytesToBase64Url(new Uint8Array(randomBytes(32)))

  const baseClaims = {
    version: 1 as const,
    mode: opts.mode ?? ('quick' as const),
    issuer,
    rpId,
    identity: IDENTITY_URN,
    handle: 'unknower',
    purpose: 'identity-verification',
    proofId: 'proof-vec-1',
    challenge,
    issuedAt: now,
    notBefore,
    expiresAt,
    context: opts.context ?? {
      platform: 'decentraland',
      recipient: 'alice',
      description: 'Live confirmation',
    },
    signatureType: 'webauthn' as const,
  }

  const expectedChallenge = await computeProofChallengeV1(baseClaims)

  const rpIdHash = createHash('sha256').update(rpId).digest()
  let flags = 0
  if (opts.up ?? true) flags |= 0x01
  if (opts.uv ?? true) flags |= 0x04
  if (opts.be ?? false) flags |= 0x08
  if (opts.bs ?? false) flags |= 0x10
  const signCount = Buffer.alloc(4)
  signCount.writeUInt32BE(7, 0)
  const authData = Buffer.concat([rpIdHash, Buffer.from([flags]), signCount])

  const clientDataJSON = Buffer.from(
    JSON.stringify({
      type: opts.clientDataType ?? 'webauthn.get',
      challenge: expectedChallenge,
      origin,
      crossOrigin: false,
    }),
  )
  const clientDataHash = createHash('sha256').update(clientDataJSON).digest()
  const signedData = Buffer.concat([authData, clientDataHash])
  const signature = cryptoSign(hashAlg, signedData, privateKey)

  const proof: VirviProofV1 = {
    ...baseClaims,
    credentialId: CRED_REF,
    keyFingerprint,
    assertion: {
      authenticatorData: bytesToBase64Url(new Uint8Array(authData)),
      clientDataJSON: bytesToBase64Url(new Uint8Array(clientDataJSON)),
      signature: bytesToBase64Url(new Uint8Array(signature)),
    },
  }

  const manifest: PublicKeyManifestV1 = {
    manifestVersion: 1,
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
        id: CRED_REF.replace(/^cred_/, ''),
        reference: CRED_REF,
        label: 'YubiKey 5C',
        kind: 'webauthn',
        algorithm: alg,
        publicKeyJwk: { ...jwk, alg, use: 'sig' },
        keyFingerprint,
        storageClass: opts.be ? 'synced' : 'device_bound',
        status: opts.credStatus ?? 'active',
        revokedAt: opts.revokedAt ?? null,
        revokeReason: opts.credStatus === 'revoked' ? 'Lost hardware key' : null,
        createdAt: new Date((now - 3600) * 1000).toISOString(),
      },
    ],
  }

  return { proof, manifest, now }
}

describe('@virvixr/proof-verify offline verifier (LIV-269)', () => {
  it('round-trips ASN.1 DER ↔ raw IEEE P1363 ECDSA signatures cleanly', () => {
    const raw = new Uint8Array(64)
    raw[0] = 0x80 // high bit set → requires 0x00 DER sign prefix
    raw[31] = 0x05
    raw[32] = 0x00 // leading zero → stripped in DER
    raw[33] = 0x7f
    raw[63] = 0x42
    const der = rawEcdsaToDer(raw, 32)
    const back = derToRawEcdsa(der, 32)
    expect(Buffer.from(back).equals(Buffer.from(raw))).toBe(true)
  })

  it('verifies valid ES256 and ES384 WebAuthn proofs 100% offline', async () => {
    for (const alg of ['ES256', 'ES384'] as const) {
      const { proof, manifest, now } = await makeSignedVector({ alg })
      const res = await verifyProof(JSON.stringify(proof), {
        manifest,
        nowSeconds: now + 60,
      })
      expect(res.overallStatus, alg).toBe('valid')
      expect(res.cryptographicallyValid).toBe(true)
      expect(res.temporalStatus).toBe('valid')
      expect(res.credentialStatus).toBe('active')
      expect(res.details?.algorithm).toBe(alg)
      expect(res.details?.storageClass).toBe('device_bound')
      expect(res.warnings.some((w) => /replayable/i.test(w))).toBe(true)
    }
  })

  it('distinguishes "Authentic signature · Expired" from invalid proofs', async () => {
    const { proof, manifest, now } = await makeSignedVector({ issuedAt: 1796300000, expiresAt: 1796300300 })
    const res = await verifyProof(proof, {
      manifest,
      nowSeconds: now + 600,
    })
    expect(res.overallStatus).toBe('valid_expired')
    expect(res.cryptographicallyValid).toBe(true)
    expect(res.temporalStatus).toBe('expired')
    expect(res.headline).toBe('Authentic signature · Expired')
    expect(res.errorCode).toBeNull()
  })

  it('invalidates the signature if ANY bound claim is tampered with', async () => {
    const { proof, manifest, now } = await makeSignedVector()
    const mutations: Array<[string, VirviProofV1]> = [
      ['purpose', { ...proof, purpose: 'wire-transfer' }],
      ['recipient', { ...proof, context: { ...proof.context, recipient: 'mallory' } }],
      ['description', { ...proof, context: { ...proof.context, description: 'Tampered' } }],
      ['expiresAt', { ...proof, expiresAt: proof.expiresAt + 86400 }],
      ['issuedAt', { ...proof, issuedAt: proof.issuedAt + 10 }],
      ['handle', { ...proof, handle: 'someone-else' }],
      ['challenge', { ...proof, challenge: 'A'.repeat(43) }],
      ['mode', { ...proof, mode: 'live' }],
    ]
    for (const [label, tampered] of mutations) {
      const res = await verifyProof(tampered, { manifest, nowSeconds: now + 10 })
      expect(res.overallStatus, label).toBe('invalid')
      expect(res.cryptographicallyValid, label).toBe(false)
      expect(res.errorCode, label).toBe('CHALLENGE_MISMATCH')
    }
  })

  it('rejects unsigned extra claims, wrong version, oversized payloads, wrong origin, wrong RP ID, missing UV, and algorithm confusion', async () => {
    const { proof, manifest, now } = await makeSignedVector()

    // Unsigned extra top-level claim
    const extra = await verifyProof({ ...proof, admin: true } as unknown as VirviProofV1, { manifest, nowSeconds: now })
    expect(extra.errorCode).toBe('UNSIGNED_EXTRA_CLAIMS')

    // Wrong version
    const badVer = await verifyProof({ ...proof, version: 3 } as unknown as VirviProofV1, { manifest, nowSeconds: now })
    expect(badVer.errorCode).toBe('UNSUPPORTED_VERSION')

    // Oversized payload (>64 KB)
    const huge = await verifyProof(' '.repeat(MAX_PROOF_BYTES + 10), { manifest, nowSeconds: now })
    expect(huge.errorCode).toBe('PAYLOAD_TOO_LARGE')

    // Missing trust anchor (never accept unanchored keys)
    const noAnchor = await verifyProof(proof, { nowSeconds: now })
    expect(noAnchor.errorCode).toBe('TRUST_ANCHOR_REQUIRED')

    // Algorithm confusion (claiming RS256 for an EC JWK)
    const confusedManifest: PublicKeyManifestV1 = {
      ...manifest,
      credentials: [{ ...manifest.credentials[0], algorithm: 'HS256' }],
    }
    const confused = await verifyProof(proof, { manifest: confusedManifest, nowSeconds: now })
    expect(confused.errorCode).toBe('UNSUPPORTED_ALGORITHM')

    // Wrong origin
    const badOrigin = await makeSignedVector({ origin: 'https://evil.example' })
    const resOrigin = await verifyProof(badOrigin.proof, { manifest: badOrigin.manifest, nowSeconds: badOrigin.now })
    expect(resOrigin.errorCode).toBe('ORIGIN_MISMATCH')

    // Wrong ceremony type
    const badCeremony = await makeSignedVector({ clientDataType: 'webauthn.create' })
    const resCeremony = await verifyProof(badCeremony.proof, { manifest: badCeremony.manifest, nowSeconds: badCeremony.now })
    expect(resCeremony.errorCode).toBe('CEREMONY_TYPE_INVALID')

    // Missing UV (UV=false)
    const noUv = await makeSignedVector({ uv: false })
    const resUv = await verifyProof(noUv.proof, { manifest: noUv.manifest, nowSeconds: noUv.now })
    expect(resUv.errorCode).toBe('USER_VERIFICATION_MISSING')

    // Wrong expected RP ID
    const resRp = await verifyProof(proof, { manifest, expectedRpId: 'other.example', nowSeconds: now })
    expect(resRp.errorCode).toBe('RP_ID_HASH_MISMATCH')
  })

  it('distinguishes credentials revoked before issuance (invalid) vs revoked after issuance (valid_credential_revoked)', async () => {
    const before = await makeSignedVector({
      issuedAt: 1796300000,
      credStatus: 'revoked',
      revokedAt: new Date(1796299000 * 1000).toISOString(),
    })
    const resBefore = await verifyProof(before.proof, { manifest: before.manifest, nowSeconds: before.now + 10 })
    expect(resBefore.overallStatus).toBe('invalid')
    expect(resBefore.errorCode).toBe('CREDENTIAL_REVOKED_BEFORE_ISSUANCE')

    const after = await makeSignedVector({
      issuedAt: 1796300000,
      credStatus: 'revoked',
      revokedAt: new Date(1796300100 * 1000).toISOString(),
    })
    const resAfter = await verifyProof(after.proof, { manifest: after.manifest, nowSeconds: after.now + 150 })
    expect(resAfter.overallStatus).toBe('valid_credential_revoked')
    expect(resAfter.cryptographicallyValid).toBe(true)
    expect(resAfter.credentialStatus).toBe('revoked_after_issuance')
  })

  it('encodes and decodes self-contained #proof= URL fragments cleanly', async () => {
    const { proof, manifest, now } = await makeSignedVector()
    const encoded = encodeProofFragment(proof)
    const decodedJson = decodeProofFragment(`#proof=${encoded}`)
    const verified = await verifyProof(decodedJson, { manifest, nowSeconds: now + 5 })
    expect(verified.overallStatus).toBe('valid')
  })

  it('fails closed on revoked credential missing/invalid revokedAt, null clientDataJSON, and non-canonical/negative DER signatures', async () => {
    const { proof, manifest, now } = await makeSignedVector()

    // Revoked credential without revokedAt must fail closed (never treated as revoked_after_issuance)
    const revokedNoDate: PublicKeyManifestV1 = {
      ...manifest,
      credentials: [{ ...manifest.credentials[0], status: 'revoked', revokedAt: null }],
    }
    const resNoDate = await verifyProof(proof, { manifest: revokedNoDate, nowSeconds: now + 5 })
    expect(resNoDate.overallStatus).toBe('invalid')
    expect(resNoDate.errorCode).toBe('CREDENTIAL_REVOKED_BEFORE_ISSUANCE')

    // Revoked credential with unparseable revokedAt must fail closed
    const revokedBadDate: PublicKeyManifestV1 = {
      ...manifest,
      credentials: [{ ...manifest.credentials[0], status: 'revoked', revokedAt: 'not-a-date' }],
    }
    const resBadDate = await verifyProof(proof, { manifest: revokedBadDate, nowSeconds: now + 5 })
    expect(resBadDate.overallStatus).toBe('invalid')
    expect(resBadDate.errorCode).toBe('CREDENTIAL_REVOKED_BEFORE_ISSUANCE')

    // clientDataJSON decoding to JSON null must return SCHEMA_INVALID, not throw TypeError
    const nullClientDataProof: VirviProofV1 = {
      ...proof,
      assertion: {
        ...proof.assertion,
        clientDataJSON: bytesToBase64Url(new TextEncoder().encode('null')),
      },
    }
    const resNullCd = await verifyProof(nullClientDataProof, { manifest, nowSeconds: now + 5 })
    expect(resNullCd.overallStatus).toBe('invalid')
    expect(resNullCd.errorCode).toBe('SCHEMA_INVALID')

    // Non-canonical long-form DER length and negative INTEGER must be rejected
    expect(() =>
      derToRawEcdsa(Uint8Array.of(0x30, 0x81, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01), 32),
    ).toThrow(/non-canonical SEQUENCE length/)
    expect(() =>
      derToRawEcdsa(Uint8Array.of(0x30, 0x06, 0x02, 0x01, 0x80, 0x02, 0x01, 0x01), 32),
    ).toThrow(/negative INTEGER/)
    expect(() =>
      derToRawEcdsa(Uint8Array.of(0x30, 0x06, 0x02, 0x01, 0x00, 0x02, 0x01, 0x01), 32),
    ).toThrow(/zero INTEGER/)
  })

  it('bounds canonicalJson recursion depth and rejects mathematically invalid base64url lengths', () => {
    // Deeply nested objects/arrays must fail closed before overflowing the call stack
    let nestedObj: Record<string, unknown> = { leaf: 1 }
    for (let i = 0; i < 70; i++) nestedObj = { child: nestedObj }
    expect(() => canonicalJson(nestedObj)).toThrow(/nesting depth exceeded/)

    let nestedArr: unknown[] = [1]
    for (let i = 0; i < 70; i++) nestedArr = [nestedArr]
    expect(() => canonicalJson(nestedArr)).toThrow(/nesting depth exceeded/)

    // Valid depth within limit still serializes canonically
    let okObj: Record<string, unknown> = { b: 2, a: 1 }
    for (let i = 0; i < 10; i++) okObj = { n: okObj }
    expect(canonicalJson(okObj)).toContain('{"a":1,"b":2}')

    // base64url strings of length 4k+1 are mathematically invalid (only 6 bits in final quantum)
    expect(() => base64UrlToBytes('A')).toThrow(/Invalid base64url/)
    expect(() => base64UrlToBytes('AAAAA')).toThrow(/Invalid base64url/)
    expect(Array.from(base64UrlToBytes(''))).toEqual([])
    expect(Array.from(base64UrlToBytes('AQ'))).toEqual([1])
  })

  it('fails closed on non-finite nowSeconds/clockSkewSeconds and unknown PQ algorithms', async () => {
    const { proof, manifest, now } = await makeSignedVector()
    for (const opts of [
      { manifest, nowSeconds: Number.NaN },
      { manifest, nowSeconds: Number.POSITIVE_INFINITY },
      { manifest, nowSeconds: now + 5, clockSkewSeconds: Number.NaN },
      { manifest, nowSeconds: now + 5, clockSkewSeconds: Number.POSITIVE_INFINITY },
      { manifest, nowSeconds: now + 5, clockSkewSeconds: -1 },
    ]) {
      const res = await verifyProof(proof, opts)
      expect(res.overallStatus).toBe('invalid')
      expect(res.errorCode).toBe('SCHEMA_INVALID')
    }

    // Runtime PQ primitive guards
    expect(verifyPqBytes('UNKNOWN-ALG' as any, new Uint8Array(1), new Uint8Array(1), new Uint8Array(1))).toBe(false)
    expect(verifyPqBytes('ML-DSA-65', 'not-bytes' as any, new Uint8Array(1), new Uint8Array(1))).toBe(false)
    await expect(computePqKeyFingerprint('UNKNOWN-ALG' as any, 'AAAA')).rejects.toThrow(/Unsupported PQ algorithm/)
  })
})
