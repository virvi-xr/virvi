import { describe, expect, it } from 'vitest'
import {
  ALLOWED_PEER_ATTESTATION_CATEGORIES,
  bytesToBase64Url,
  computePqKeyFingerprint,
  generatePqKeyPair,
  sha256Hex,
  signPeerAttestation,
  utf8Encode,
  verifyPeerAttestation,
  verifyProof,
  type PeerAttestationClaims,
  type PublicKeyManifestV1,
} from '../src/index.js'

const ATTESTER_URN = 'urn:virvi:identity:11111111-1111-4111-8111-111111111111'
const SUBJECT_URN = 'urn:virvi:identity:22222222-2222-4222-8222-222222222222'
const ATTESTER_GENESIS = 'a'.repeat(96)
const SUBJECT_GENESIS = 'b'.repeat(96)
const NOW = 1_796_500_000

async function makeAttesterFixture(
  algorithm: 'ML-DSA-65' | 'ML-DSA-87' = 'ML-DSA-65',
  credOverrides?: Partial<PublicKeyManifestV1['credentials'][number]>,
) {
  const kp = await generatePqKeyPair(algorithm)
  const pubB64 = bytesToBase64Url(kp.publicKey)
  const fp = await computePqKeyFingerprint(algorithm, pubB64)
  const credentialId = `pq_attester_${algorithm.toLowerCase()}`
  const manifest: PublicKeyManifestV1 = {
    manifestVersion: 2,
    hashAlgorithm: 'SHA-384',
    issuer: 'https://virvi.io',
    identity: {
      urn: ATTESTER_URN,
      handle: 'alice',
      displayName: 'Alice',
      genesisFingerprint: ATTESTER_GENESIS,
      status: 'active',
      createdAt: new Date((NOW - 86_400) * 1000).toISOString(),
    },
    credentials: [
      {
        id: credentialId,
        reference: credentialId,
        label: 'Alice PQ Key',
        kind: 'pq_mldsa',
        algorithm,
        keyFingerprint: fp,
        publicKeyJwk: null,
        publicKeyRaw: pubB64,
        storageClass: 'device_bound',
        status: 'active',
        isGenesis: false,
        createdAt: new Date((NOW - 3_600) * 1000).toISOString(),
        revokedAt: null,
        revokeReason: null,
        ...credOverrides,
      },
    ],
    bindings: [],
    continuityLog: [],
  }

  return { kp, pubB64, fp, credentialId, manifest }
}

function makeSubjectManifest(genesisFingerprint = SUBJECT_GENESIS): PublicKeyManifestV1 {
  return {
    manifestVersion: 2,
    hashAlgorithm: 'SHA-384',
    issuer: 'https://virvi.io',
    identity: {
      urn: SUBJECT_URN,
      handle: 'bob',
      displayName: 'Bob',
      genesisFingerprint,
      status: 'active',
      createdAt: new Date((NOW - 86_400) * 1000).toISOString(),
    },
    credentials: [],
    bindings: [],
    continuityLog: [],
  }
}

function makeBaseClaims(overrides?: Partial<PeerAttestationClaims>): PeerAttestationClaims {
  return {
    version: 1,
    kind: 'peer_attestation',
    attestationId: 'att-0001',
    attesterIdentity: ATTESTER_URN,
    attesterHandle: 'alice',
    attesterGenesisFingerprint: ATTESTER_GENESIS,
    subjectIdentity: SUBJECT_URN,
    subjectHandle: 'bob',
    subjectGenesisFingerprint: SUBJECT_GENESIS,
    category: 'met_in_person',
    statement: 'Met Bob in person at Decentraland Summit and verified genesis fingerprint.',
    context: 'Decentraland Summit 2026',
    issuedAt: NOW,
    expiresAt: NOW + 30 * 86_400,
    revocationHandle: 'https://virvi.io/api/v1/proof/attestations/att-0001/status',
    ...overrides,
  }
}

describe('Virvi Proof Phase 2 — Community Peer Attestations (LIV-274)', () => {
  it('signs and verifies ML-DSA-65 and ML-DSA-87 peer attestations offline against manifests and pinned keys', async () => {
    for (const alg of ['ML-DSA-65', 'ML-DSA-87'] as const) {
      const attester = await makeAttesterFixture(alg)
      const subjectManifest = makeSubjectManifest()
      const contentHash = await sha256Hex(utf8Encode('virvi-wearable-release-v1'))
      const claims = makeBaseClaims({
        category: 'verified_creator',
        contentSha256: contentHash,
        expiresAt: null, // non-expiring
      })

      const attestation = await signPeerAttestation(claims, {
        credentialId: attester.credentialId,
        algorithm: alg,
        publicKeyBase64Url: attester.pubB64,
        secretKey: attester.kp.secretKey,
      })

      const res = await verifyPeerAttestation(attestation, {
        attesterManifest: attester.manifest,
        subjectManifest,
        expectedAttesterIdentity: ATTESTER_URN,
        expectedSubjectIdentity: SUBJECT_URN,
        expectedSubjectGenesisFingerprint: SUBJECT_GENESIS,
        expectedCategory: 'verified_creator',
        expectedContentSha256: contentHash,
        nowSeconds: NOW + 100 * 86_400,
      })

      expect(res.valid).toBe(true)
      expect(res.cryptographicallyAuthentic).toBe(true)
      expect(res.isReputationScore).toBe(false)
      expect(res.canAuthorizeHumanIdentity).toBe(false)
      expect(res.temporalStatus).toBe('active')
      expect(res.attesterCredentialStatus).toBe('active')
      expect(res.errorCode).toBeNull()
      expect(res.attestationHash).toMatch(/^[0-9a-f]{96}$/)
      expect(res.headline).toContain('@alice')
      expect(res.headline).toContain('@bob')

      // Pinned PQ key verification without manifest
      const pinnedRes = await verifyPeerAttestation(attestation, {
        pinnedPqKeys: [
          {
            credentialId: attester.credentialId,
            algorithm: alg,
            publicKeyRaw: attester.pubB64,
            keyFingerprint: attester.fp,
          },
        ],
        nowSeconds: NOW + 10,
      })
      expect(pinnedRes.valid).toBe(true)
      expect(pinnedRes.attesterCredentialStatus).toBe('pinned_key')
    }
  })

  it('cannot be accepted as a human identity proof by verifyProof() (strict domain separation)', async () => {
    const attester = await makeAttesterFixture('ML-DSA-65')
    const attestation = await signPeerAttestation(makeBaseClaims(), {
      credentialId: attester.credentialId,
      algorithm: 'ML-DSA-65',
      publicKeyBase64Url: attester.pubB64,
      secretKey: attester.kp.secretKey,
    })

    const proofResult = await verifyProof(attestation as unknown, {
      manifest: attester.manifest,
    })
    expect(proofResult.overallStatus).toBe('invalid')
  })

  it('rejects self-attestation by URN or by matching genesis fingerprint', async () => {
    const attester = await makeAttesterFixture('ML-DSA-65')

    await expect(
      signPeerAttestation(makeBaseClaims({ subjectIdentity: ATTESTER_URN }), {
        credentialId: attester.credentialId,
        algorithm: 'ML-DSA-65',
        publicKeyBase64Url: attester.pubB64,
        secretKey: attester.kp.secretKey,
      }),
    ).rejects.toThrow(/SELF_ATTESTATION_FORBIDDEN/)

    // Even if attesterGenesisFingerprint is omitted from claims, manifest check catches same genesis fingerprint
    const sneaky = await signPeerAttestation(
      makeBaseClaims({
        attesterGenesisFingerprint: undefined,
        subjectGenesisFingerprint: ATTESTER_GENESIS,
      }),
      {
        credentialId: attester.credentialId,
        algorithm: 'ML-DSA-65',
        publicKeyBase64Url: attester.pubB64,
        secretKey: attester.kp.secretKey,
      },
    )
    const verified = await verifyPeerAttestation(sneaky, {
      attesterManifest: attester.manifest,
      nowSeconds: NOW + 5,
    })
    expect(verified.valid).toBe(false)
    expect(verified.errorCode).toBe('SELF_ATTESTATION_FORBIDDEN')
  })

  it('rejects non-allowlisted or score-like attestation categories', async () => {
    const attester = await makeAttesterFixture('ML-DSA-65')
    expect(ALLOWED_PEER_ATTESTATION_CATEGORIES.length).toBeGreaterThanOrEqual(5)

    for (const bad of ['trust_score', 'reputation_95', 'admin_override', '*']) {
      await expect(
        signPeerAttestation(makeBaseClaims({ category: bad as PeerAttestationClaims['category'] }), {
          credentialId: attester.credentialId,
          algorithm: 'ML-DSA-65',
          publicKeyBase64Url: attester.pubB64,
          secretKey: attester.kp.secretKey,
        }),
      ).rejects.toThrow(/ATTESTATION_CATEGORY_FORBIDDEN/)
    }
  })

  it('detects handle/URN rebinding via subjectManifest genesis fingerprint mismatch and detects payload tampering', async () => {
    const attester = await makeAttesterFixture('ML-DSA-65')
    const attestation = await signPeerAttestation(makeBaseClaims(), {
      credentialId: attester.credentialId,
      algorithm: 'ML-DSA-65',
      publicKeyBase64Url: attester.pubB64,
      secretKey: attester.kp.secretKey,
    })

    // Compromised directory swaps subject's genesis key
    const swappedSubject = makeSubjectManifest('c'.repeat(96))
    const swapRes = await verifyPeerAttestation(attestation, {
      attesterManifest: attester.manifest,
      subjectManifest: swappedSubject,
      nowSeconds: NOW + 5,
    })
    expect(swapRes.valid).toBe(false)
    expect(swapRes.errorCode).toBe('SUBJECT_MANIFEST_MISMATCH')

    // Tampered statement fails cryptographic signature check
    const tampered = { ...attestation, statement: 'Tampered statement!' }
    const tamperRes = await verifyPeerAttestation(tampered, {
      attesterManifest: attester.manifest,
      nowSeconds: NOW + 5,
    })
    expect(tamperRes.valid).toBe(false)
    expect(tamperRes.cryptographicallyAuthentic).toBe(false)
    expect(tamperRes.errorCode).toBe('ATTESTER_SIGNATURE_INVALID')
  })

  it('enforces explicit revocation, expiration, and attester credential revocation boundaries', async () => {
    const attester = await makeAttesterFixture('ML-DSA-65')
    const claims = makeBaseClaims({ issuedAt: NOW, expiresAt: NOW + 3_600 })
    const attestation = await signPeerAttestation(claims, {
      credentialId: attester.credentialId,
      algorithm: 'ML-DSA-65',
      publicKeyBase64Url: attester.pubB64,
      secretKey: attester.kp.secretKey,
    })

    // Revoked by attestationId
    const revById = await verifyPeerAttestation(attestation, {
      attesterManifest: attester.manifest,
      revokedAttestationIds: [claims.attestationId],
      nowSeconds: NOW + 10,
    })
    expect(revById.valid).toBe(false)
    expect(revById.cryptographicallyAuthentic).toBe(true)
    expect(revById.temporalStatus).toBe('revoked')
    expect(revById.errorCode).toBe('ATTESTATION_REVOKED')

    // Revoked by revocationHandle
    const revByHandle = await verifyPeerAttestation(attestation, {
      attesterManifest: attester.manifest,
      revokedAttestationIds: [claims.revocationHandle],
      nowSeconds: NOW + 10,
    })
    expect(revByHandle.valid).toBe(false)
    expect(revByHandle.errorCode).toBe('ATTESTATION_REVOKED')

    // Expired attestation stays cryptographicallyAuthentic=true while valid=false
    const expired = await verifyPeerAttestation(attestation, {
      attesterManifest: attester.manifest,
      nowSeconds: NOW + 3_600 + 120,
    })
    expect(expired.valid).toBe(false)
    expect(expired.cryptographicallyAuthentic).toBe(true)
    expect(expired.temporalStatus).toBe('expired')
    expect(expired.errorCode).toBe('ATTESTATION_EXPIRED')

    // Attester credential revoked at exact same Unix second as issuedAt -> fail closed
    const revokedAtSameSec: PublicKeyManifestV1 = {
      ...attester.manifest,
      credentials: [
        {
          ...attester.manifest.credentials[0]!,
          status: 'revoked',
          revokedAt: new Date(NOW * 1000).toISOString(),
        },
      ],
    }
    const revBefore = await verifyPeerAttestation(attestation, {
      attesterManifest: revokedAtSameSec,
      nowSeconds: NOW + 10,
    })
    expect(revBefore.valid).toBe(false)
    expect(revBefore.errorCode).toBe('ATTESTER_CREDENTIAL_REVOKED_BEFORE_ISSUE')
    expect(revBefore.attesterCredentialStatus).toBe('revoked_before_issue')

    // Attester credential revoked strictly AFTER issuedAt -> valid historically unless strict flag set
    const revokedLater: PublicKeyManifestV1 = {
      ...attester.manifest,
      credentials: [
        {
          ...attester.manifest.credentials[0]!,
          status: 'revoked',
          revokedAt: new Date((NOW + 60) * 1000).toISOString(),
        },
      ],
    }
    const historicalOk = await verifyPeerAttestation(attestation, {
      attesterManifest: revokedLater,
      nowSeconds: NOW + 120,
    })
    expect(historicalOk.valid).toBe(true)
    expect(historicalOk.attesterCredentialStatus).toBe('revoked_after_issue')

    const strictReject = await verifyPeerAttestation(attestation, {
      attesterManifest: revokedLater,
      rejectRevokedAttesterCredential: true,
      nowSeconds: NOW + 120,
    })
    expect(strictReject.valid).toBe(false)
    expect(strictReject.errorCode).toBe('ATTESTER_CREDENTIAL_REVOKED_AFTER_ISSUE')

    // Non-finite/negative clock options fail closed instead of bypassing expiration
    expect(
      (await verifyPeerAttestation(attestation, { attesterManifest: attester.manifest, nowSeconds: Number.NaN })).errorCode,
    ).toBe('SCHEMA_INVALID')
    expect(
      (await verifyPeerAttestation(attestation, { attesterManifest: attester.manifest, nowSeconds: NOW + 5000, clockSkewSeconds: Number.POSITIVE_INFINITY })).errorCode,
    ).toBe('SCHEMA_INVALID')

    // Malformed publicKeyRaw in manifest returns fail-closed result instead of throwing uncaught Error
    const brokenKeyManifest: PublicKeyManifestV1 = {
      ...attester.manifest,
      credentials: [{ ...attester.manifest.credentials[0]!, publicKeyRaw: 'AAAA' }],
    }
    const brokenKeyRes = await verifyPeerAttestation(attestation, {
      attesterManifest: brokenKeyManifest,
      nowSeconds: NOW + 10,
    })
    expect(brokenKeyRes.valid).toBe(false)
    expect(brokenKeyRes.errorCode).toBe('ATTESTER_SIGNATURE_INVALID')
  })
})
