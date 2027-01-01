import { describe, expect, it } from 'vitest'
import {
  bytesToBase64Url,
  computeChatMessageContentHash,
  computeChatPrekeyBundleHash,
  generateMlKem768KeyPair,
  generatePqKeyPair,
  mlKem768Decapsulate,
  mlKem768Encapsulate,
  signProofV2WithPq,
  validateChatPrekeyBundleShape,
  verifyChatMessageProof,
  verifyChatPrekeyBundleBinding,
  type ChatDevicePrekeyBundle,
  type PublicKeyManifestV1,
  type VirviProofV2,
} from '../src/index.js'

async function makePqIdentityFixture(handle: string, urn: string) {
  const pq = await generatePqKeyPair('ML-DSA-65')
  const now = new Date('2027-01-01T12:00:00.000Z')
  const nowSec = Math.floor(now.getTime() / 1000)
  const credRef = `pq_11111111-2222-4333-8444-555555555555`
  const manifest: PublicKeyManifestV1 = {
    manifestVersion: 2,
    hashAlgorithm: 'SHA-384',
    issuer: 'https://virvi.io',
    rpId: 'virvi.io',
    identity: {
      urn,
      handle,
      displayName: handle,
      genesisFingerprint: pq.keyFingerprint,
      status: 'active',
      createdAt: now.toISOString(),
    },
    credentials: [
      {
        id: '11111111-2222-4333-8444-555555555555',
        reference: credRef,
        label: 'PQ Signing Key',
        kind: 'pq_mldsa',
        algorithm: 'ML-DSA-65',
        publicKeyCose: '',
        publicKeyJwk: null,
        publicKeyRaw: pq.publicKeyRaw,
        keyFingerprint: pq.keyFingerprint,
        storageClass: 'device_bound',
        attestationType: 'none',
        status: 'active',
        isGenesis: true,
        createdAt: new Date((nowSec - 3600) * 1000).toISOString(),
        revokedAt: null,
        revokeReason: null,
      },
    ],
    bindings: [],
    continuityLog: [],
  }
  return { pq, credRef, manifest, now, nowSec }
}

async function signPqContentProof(params: {
  manifest: PublicKeyManifestV1
  credRef: string
  pq: Awaited<ReturnType<typeof generatePqKeyPair>>
  nowSec: number
  contentSha256: string
  description: string
  recipient?: string
}): Promise<VirviProofV2> {
  const baseClaims = {
    version: 2 as const,
    mode: 'quick' as const,
    issuer: params.manifest.issuer,
    rpId: params.manifest.rpId ?? 'virvi.io',
    identity: params.manifest.identity.urn,
    handle: params.manifest.identity.handle,
    purpose: 'identity-verification',
    proofId: `proof_${params.nowSec}`,
    challenge: bytesToBase64Url(new Uint8Array(32).fill(5)),
    issuedAt: params.nowSec,
    notBefore: params.nowSec,
    expiresAt: params.nowSec + 600,
    context: {
      platform: 'Virvi Proof Chat',
      ...(params.recipient ? { recipient: params.recipient } : {}),
      description: params.description,
      contentSha256: params.contentSha256,
    },
    signatureType: 'pq' as const,
    requiredSignatures: [
      {
        type: 'pq' as const,
        credentialId: params.credRef,
        algorithm: 'ML-DSA-65' as const,
        keyFingerprint: params.pq.keyFingerprint,
      },
    ],
  }
  const pqSig = await signProofV2WithPq(baseClaims, {
    credentialId: params.credRef,
    algorithm: 'ML-DSA-65',
    keyFingerprint: params.pq.keyFingerprint,
    secretKey: params.pq.secretKey,
  })
  return { ...baseClaims, pqSignatures: [pqSig] }
}

describe('Virvi Proof Encrypted Chat protocol (LIV-358)', () => {
  it('encapsulates and decapsulates matching 32-byte FIPS 203 ML-KEM-768 shared secrets', () => {
    const kp = generateMlKem768KeyPair()
    expect(kp.publicKey.byteLength).toBe(1184)
    expect(kp.secretKey.byteLength).toBe(2400)

    const enc = mlKem768Encapsulate(kp.publicKeyBase64Url)
    expect(enc.cipherText.byteLength).toBe(1088)
    expect(enc.sharedSecret.byteLength).toBe(32)

    const recovered = mlKem768Decapsulate(enc.cipherTextBase64Url, kp.secretKeyBase64Url)
    expect(bytesToBase64Url(recovered)).toBe(bytesToBase64Url(enc.sharedSecret))

    // Deterministic re-derivation from seed reproduces identical keypair
    const kp2 = generateMlKem768KeyPair(kp.seed)
    expect(kp2.publicKeyBase64Url).toBe(kp.publicKeyBase64Url)
  })

  it('verifies a signed chat prekey bundle against the owner manifest and rejects key substitution', async () => {
    const { pq, credRef, manifest, now, nowSec } = await makePqIdentityFixture(
      'alice',
      'urn:virvi:identity:11111111-1111-4111-8111-111111111111',
    )
    const kem = generateMlKem768KeyPair()
    const xId = new Uint8Array(32).fill(7)
    const xSpk = new Uint8Array(32).fill(9)

    const bundle: ChatDevicePrekeyBundle = {
      version: 1,
      identityUrn: manifest.identity.urn,
      genesisFingerprint: manifest.identity.genesisFingerprint,
      deviceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      deviceLabel: 'Alice MacBook',
      x25519IdentityKey: bytesToBase64Url(xId),
      x25519SignedPrekey: bytesToBase64Url(xSpk),
      x25519SignedPrekeyId: 1,
      mlKem768PublicKey: kem.publicKeyBase64Url,
      mlKem768PrekeyId: 1,
      issuedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 90 * 86400_000).toISOString(),
    }

    expect(validateChatPrekeyBundleShape(bundle).ok).toBe(true)
    const bundleHash = await computeChatPrekeyBundleHash(bundle)

    const bindingProof = await signPqContentProof({
      manifest,
      credRef,
      pq,
      nowSec,
      contentSha256: bundleHash,
      description: 'Authorize chat encryption device Alice MacBook',
    })

    const ok = await verifyChatPrekeyBundleBinding(bundle, bindingProof, manifest, { now })
    expect(ok.valid).toBe(true)
    expect(ok.bundleHash).toBe(bundleHash)

    // Still valid after short quick-proof TTL while bundle itself has not expired
    const later = new Date(now.getTime() + 10 * 86400_000)
    const okLater = await verifyChatPrekeyBundleBinding(bundle, bindingProof, manifest, { now: later })
    expect(okLater.valid).toBe(true)

    // Server MITM swaps X25519 signed prekey -> rejected immediately!
    const tampered: ChatDevicePrekeyBundle = {
      ...bundle,
      x25519SignedPrekey: bytesToBase64Url(new Uint8Array(32).fill(42)),
    }
    const bad = await verifyChatPrekeyBundleBinding(tampered, bindingProof, manifest, { now })
    expect(bad.valid).toBe(false)
    expect(bad.proofVerification?.errorCode).toBe('CONTENT_HASH_MISMATCH')
  })

  it('verifies Proof-signed chat messages and blocks tampering or cross-conversation replay', async () => {
    const { pq, credRef, manifest, now, nowSec } = await makePqIdentityFixture(
      'alice',
      'urn:virvi:identity:11111111-1111-4111-8111-111111111111',
    )
    const bobUrn = 'urn:virvi:identity:22222222-2222-4222-8222-222222222222'

    const msgInput = {
      version: 1 as const,
      conversationId: 'conv-123',
      messageId: 'msg-456',
      senderIdentityUrn: manifest.identity.urn,
      recipientIdentityUrn: bobUrn,
      sentAt: now.toISOString(),
      body: 'Confirming Polygon payout wallet 0x1234...abcd for milestone 1.',
      attachmentHashes: [{ name: 'invoice.pdf', sha256: 'a'.repeat(64), bytes: 42000, type: 'application/pdf' }],
    }
    const contentHash = await computeChatMessageContentHash(msgInput)

    const proof = await signPqContentProof({
      manifest,
      credRef,
      pq,
      nowSec,
      contentSha256: contentHash,
      description: 'Signed encrypted chat message',
      recipient: '@bob',
    })

    const ok = await verifyChatMessageProof(msgInput, proof, manifest, { now })
    expect(ok.valid).toBe(true)

    // Tampered text -> rejected
    const altered = await verifyChatMessageProof({ ...msgInput, body: 'Different wallet 0x9999' }, proof, manifest, { now })
    expect(altered.valid).toBe(false)
    expect(altered.proofVerification?.errorCode).toBe('CONTENT_HASH_MISMATCH')

    // Replayed into a different conversation -> rejected
    const replayed = await verifyChatMessageProof({ ...msgInput, conversationId: 'conv-other' }, proof, manifest, { now })
    expect(replayed.valid).toBe(false)

    // Replayed to a different recipient -> rejected
    const wrongRecipient = await verifyChatMessageProof(
      { ...msgInput, recipientIdentityUrn: 'urn:virvi:identity:33333333-3333-4333-8333-333333333333' },
      proof,
      manifest,
      { now },
    )
    expect(wrongRecipient.valid).toBe(false)
  })
})
