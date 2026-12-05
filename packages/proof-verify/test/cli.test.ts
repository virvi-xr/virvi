import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  base64UrlToBytes,
  signPeerAttestation,
} from '../src/index.js'

const CLI_PATH = fileURLToPath(new URL('../bin/virvi-proof.mjs', import.meta.url))
const ALICE_URN = 'urn:virvi:identity:11111111-1111-4111-8111-111111111111'
const BOB_URN = 'urn:virvi:identity:22222222-2222-4222-8222-222222222222'

function runCli(args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { status: 0, stdout, stderr: '' }
  } catch (err: unknown) {
    const e = err as { status?: number; stdout?: string; stderr?: string }
    return { status: e.status ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' }
  }
}

describe('virvi-proof offline CLI signing & verification utility (LIV-274)', () => {
  it('generates 0600 ML-DSA keys, hashes files, signs v2 content proofs, verifies offline, and rejects tampered files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'virvi-proof-cli-'))
    try {
      const keyPath = join(dir, 'alice-pq.key.json')
      const assetPath = join(dir, 'release.glb')
      const tamperedPath = join(dir, 'release-tampered.glb')
      const proofPath = join(dir, 'release.virviproof.json')

      writeFileSync(assetPath, 'glTF-authentic-wearable-bytes-v1', 'utf8')
      writeFileSync(tamperedPath, 'glTF-TAMPERED-wearable-bytes-v1', 'utf8')

      // 1. Keygen (ML-DSA-65) with strict 0600 permissions
      const kg = runCli(['keygen', '--alg', 'ML-DSA-65', '--label', 'Air-Gapped Key', '--out', keyPath, '--json'])
      expect(kg.status).toBe(0)
      const kgOut = JSON.parse(kg.stdout)
      expect(kgOut.algorithm).toBe('ML-DSA-65')
      expect(kgOut.keyFingerprint).toMatch(/^[0-9a-f]{96}$/)

      if (process.platform !== 'win32') {
        const mode = statSync(keyPath).mode & 0o777
        expect(mode).toBe(0o600)
      }

      // 2. Hash local file
      const hf = runCli(['hash-file', assetPath, '--json'])
      expect(hf.status).toBe(0)
      const hfOut = JSON.parse(hf.stdout)
      expect(hfOut.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(hfOut.bytes).toBe(Buffer.byteLength('glTF-authentic-wearable-bytes-v1'))

      // 3. Sign local file offline as Virvi Proof v2 standalone ML-DSA content proof
      const sc = runCli([
        'sign-content',
        '--key', keyPath,
        '--identity', ALICE_URN,
        '--file', assetPath,
        '--out', proofPath,
        '--json',
      ])
      expect(sc.status).toBe(0)
      const scOut = JSON.parse(sc.stdout)
      expect(scOut.contentSha256).toBe(hfOut.sha256)

      // 4. Verify proof + authentic local file offline (exit 0)
      const ok = runCli([
        'verify',
        '--proof', proofPath,
        '--key', keyPath,
        '--file', assetPath,
        '--require-pq',
        '--json',
      ])
      expect(ok.status).toBe(0)
      const okOut = JSON.parse(ok.stdout)
      expect(okOut.overallStatus).toBe('valid')
      expect(okOut.securityLevel).toBe('pq_only')

      // 5. Verify proof against tampered file fails closed (exit 1, CONTENT_HASH_MISMATCH)
      const bad = runCli([
        'verify',
        '--proof', proofPath,
        '--key', keyPath,
        '--file', tamperedPath,
        '--require-pq',
        '--json',
      ])
      expect(bad.status).toBe(1)
      const badOut = JSON.parse(bad.stdout)
      expect(badOut.overallStatus).toBe('invalid')
      expect(badOut.errorCode).toBe('CONTENT_HASH_MISMATCH')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('auto-detects and verifies Phase 2 peer attestations offline via --key', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'virvi-proof-cli-att-'))
    try {
      const keyPath = join(dir, 'attester.key.json')
      const attPath = join(dir, 'vouch.json')

      expect(runCli(['keygen', '--alg', 'ML-DSA-87', '--out', keyPath]).status).toBe(0)
      const keyDoc = JSON.parse(readFileSync(keyPath, 'utf8'))

      const now = Math.floor(Date.now() / 1000)
      const att = await signPeerAttestation(
        {
          version: 1,
          kind: 'peer_attestation',
          attestationId: 'cli-att-1',
          attesterIdentity: ALICE_URN,
          subjectIdentity: BOB_URN,
          subjectGenesisFingerprint: 'b'.repeat(96),
          category: 'met_in_person',
          statement: 'Verified Bob in person at conference.',
          issuedAt: now - 5,
          expiresAt: null,
          revocationHandle: 'https://virvi.io/api/v1/proof/attestations/cli-att-1/status',
        },
        {
          credentialId: keyDoc.credentialId,
          algorithm: 'ML-DSA-87',
          publicKeyBase64Url: keyDoc.publicKeyRaw,
          secretKey: base64UrlToBytes(keyDoc.secretKeyRaw),
        },
      )
      writeFileSync(attPath, JSON.stringify(att, null, 2), 'utf8')

      const ver = runCli(['verify', '--proof', attPath, '--key', keyPath, '--json'])
      expect(ver.status).toBe(0)
      const parsed = JSON.parse(ver.stdout)
      expect(parsed.valid).toBe(true)
      expect(parsed.isReputationScore).toBe(false)
      expect(parsed.canAuthorizeHumanIdentity).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
