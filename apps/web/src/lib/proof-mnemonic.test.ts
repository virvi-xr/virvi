import { describe, it, expect } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519'
import { base64UrlToBytes, canonicalJson, utf8Encode, verifyPqBytes } from '@virvixr/proof-verify'
import {
  buildPaperRecoveryQrString,
  derivePublicRecoveryFromMnemonic,
  generateRecoveryMnemonic,
  isValidRecoveryMnemonic,
  normalizeRecoveryMnemonic,
  pickVerificationWordIndices,
  RECOVERY_PQ_DOMAIN,
  renderPaperRecoveryQrSvg,
  signRecoveryEnvelopeWithMnemonic,
} from './proof-mnemonic'

describe('Virvi Proof 24-word hybrid Post-Quantum recovery phrase', () => {
  it('generates valid 24-word BIP-39 phrases and deterministically derives Ed25519 + ML-DSA-87 keys', async () => {
    const mnemonic = generateRecoveryMnemonic()
    expect(mnemonic.split(' ')).toHaveLength(24)
    expect(isValidRecoveryMnemonic(mnemonic)).toBe(true)
    expect(isValidRecoveryMnemonic('not a valid phrase')).toBe(false)

    const a = await derivePublicRecoveryFromMnemonic(mnemonic)
    const b = await derivePublicRecoveryFromMnemonic(`  ${mnemonic.toUpperCase().replace(/ /g, '   ')}  `)
    expect(a.algorithm).toBe('Ed25519')
    expect(a.pqAlgorithm).toBe('ML-DSA-87')
    expect(a.keyFingerprint).toMatch(/^[0-9a-f]{96}$/)
    expect(b).toEqual(a)
  })

  it('produces valid Ed25519 and FIPS 204 ML-DSA-87 co-signatures over recovery envelopes', async () => {
    const mnemonic = generateRecoveryMnemonic()
    const envelope = {
      domain: 'virvi-proof:recovery:v1',
      action: 'initiate_recovery',
      identityUrn: 'urn:virvi:identity:11111111-2222-4333-8444-555555555555',
      genesisFingerprint: 'a'.repeat(96),
      challenge: 'test-nonce-123',
      recoveryMethodId: '22222222-3333-4444-8555-666666666666',
      reason: 'Lost phone',
    }
    const signed = await signRecoveryEnvelopeWithMnemonic(mnemonic, envelope)
    const bytes = utf8Encode(canonicalJson(envelope))

    const edPub = base64UrlToBytes(signed.material.publicKeyJwk.x)
    const edSig = base64UrlToBytes(signed.signature)
    expect(ed25519.verify(edSig, bytes, edPub)).toBe(true)

    const pqPub = base64UrlToBytes(signed.material.pqPublicKey)
    const pqSig = base64UrlToBytes(signed.pqSignature)
    expect(RECOVERY_PQ_DOMAIN).toBe('virvi-proof:recovery:v2')
    expect(verifyPqBytes('ML-DSA-87', pqSig, bytes, pqPub, 'virvi-proof:recovery:v2')).toBe(true)
  })

  it('encodes compact QR payloads, renders SVG, and picks 2 distinct quiz indices', async () => {
    const mnemonic = generateRecoveryMnemonic()
    const qrText = buildPaperRecoveryQrString({ handle: 'alice', recoveryMethodId: 'rm_1', mnemonic })
    const parsed = JSON.parse(qrText)
    expect(parsed.v).toBe(3)
    expect(parsed.h).toBe('alice')
    expect(parsed.e.length).toBeGreaterThan(30)

    const svg = await renderPaperRecoveryQrSvg(qrText)
    expect(svg).toContain('<svg')

    const [i1, i2] = pickVerificationWordIndices()
    expect(i1).toBeGreaterThanOrEqual(1)
    expect(i2).toBeLessThanOrEqual(24)
    expect(i1).toBeLessThan(i2)
    expect(normalizeRecoveryMnemonic('  Alpha\nBeta  ')).toBe('alpha beta')
  })
})
