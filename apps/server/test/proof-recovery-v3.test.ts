import { describe, it, expect } from 'vitest'
import { createPrivateKey, hkdfSync, randomBytes, sign as cryptoSign } from 'node:crypto'
import {
  bytesToBase64Url,
  canonicalJson,
  generatePqKeyPair,
  signPqBytes,
  utf8Encode,
  zeroizeBytes,
} from '@virvixr/proof-verify'
import {
  buildRecoverySigningBytes,
  validateRecoveryPublicKeyJwk,
  verifyRecoveryKeySignature,
  type RecoverySigningEnvelope,
} from '../src/proof/recovery.js'
import { PROOF_V2_RECOVERY_DOMAIN, verifyPqRecoverySignature } from '../src/proof/pq.js'

describe('Virvi Proof v3 deterministic Ed25519 + ML-DSA-87 recovery phrase interoperability', () => {
  it('validates and verifies HKDF-SHA-384 derived Ed25519 + ML-DSA-87 recovery keys & dual signatures on server', async () => {
    const entropy = randomBytes(32)
    const salt = Buffer.from('virvi-proof-recovery-v3', 'utf8')
    const edSeed = Buffer.from(hkdfSync('sha384', entropy, salt, Buffer.from('ed25519', 'utf8'), 32))
    const pqSeed = new Uint8Array(hkdfSync('sha384', entropy, salt, Buffer.from('ml-dsa-87', 'utf8'), 32))

    // Construct Ed25519 PKCS#8 private key from 32-byte raw seed (RFC 8410 prefix 302e020100300506032b657004220420)
    const pkcs8Prefix = Buffer.from('302e020100300506032b657004220420', 'hex')
    const edPrivKey = createPrivateKey({ key: Buffer.concat([pkcs8Prefix, edSeed]), format: 'der', type: 'pkcs8' })
    const edJwkFull = edPrivKey.export({ format: 'jwk' }) as { kty: string; crv: string; x: string }
    const publicKeyJwk = { kty: edJwkFull.kty, crv: edJwkFull.crv, x: edJwkFull.x }

    const pqKp = await generatePqKeyPair('ML-DSA-87', pqSeed)
    try {
      const validated = validateRecoveryPublicKeyJwk({
        algorithm: 'Ed25519',
        publicKeyJwk,
        pqAlgorithm: 'ML-DSA-87',
        pqPublicKey: pqKp.publicKeyRaw,
      })
      expect(validated.algorithm).toBe('Ed25519')
      expect(validated.pqAlgorithm).toBe('ML-DSA-87')
      expect(validated.keyFingerprint).toMatch(/^[0-9a-f]{96}$/)

      const envelope: RecoverySigningEnvelope = {
        domain: 'virvi-proof:recovery:v1',
        action: 'initiate_recovery',
        identityUrn: 'urn:virvi:identity:11111111-2222-4333-8444-555555555555',
        genesisFingerprint: 'b'.repeat(96),
        challenge: 'lockout-challenge-xyz',
        recoveryMethodId: '22222222-3333-4444-8555-666666666666',
        reason: 'Lost all passkey devices',
      }
      const signingBytes = buildRecoverySigningBytes(envelope)
      const edSig = bytesToBase64Url(new Uint8Array(cryptoSign(null, signingBytes, edPrivKey)))
      const pqSig = bytesToBase64Url(
        signPqBytes('ML-DSA-87', utf8Encode(canonicalJson(envelope)), pqKp.secretKey, PROOF_V2_RECOVERY_DOMAIN),
      )

      expect(
        verifyRecoveryKeySignature({
          algorithm: 'Ed25519',
          publicKeyJwk: validated.publicKeyJwk,
          envelope,
          signatureBase64Url: edSig,
        }),
      ).toBe(true)

      expect(
        verifyPqRecoverySignature({
          pqAlgorithm: 'ML-DSA-87',
          pqPublicKey: validated.pqPublicKey!,
          signingBytes,
          pqSignatureBase64Url: pqSig,
        }),
      ).toBe(true)
    } finally {
      zeroizeBytes(pqSeed)
      zeroizeBytes(pqKp.seed)
      zeroizeBytes(pqKp.secretKey)
    }
  })
})
