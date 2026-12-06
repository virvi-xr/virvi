#!/usr/bin/env node
/**
 * virvi-proof — Local air-gapped signing & offline cryptographic verification CLI (LIV-274).
 *
 * Performs zero network requests. Supports:
 * - `keygen`: Generate an offline NIST FIPS 204 ML-DSA-65 / ML-DSA-87 keypair (0600 permissions)
 * - `hash-file`: Compute SHA-256 hex digest and exact byte size of any local file
 * - `sign-content`: Sign a local file or text statement as a Virvi Proof v2 standalone ML-DSA proof
 * - `verify`: Verify Virvi Proof v1/v2, AI agent delegated statements, peer attestations, or org statements offline
 */

import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  base64UrlToBytes,
  bytesToBase64Url,
  computePqKeyFingerprint,
  generatePqKeyPair,
  isAllowedPqAlgorithm,
  sha256Hex,
  signProofV2WithPq,
  utf8Encode,
  verifyAgentDelegatedStatement,
  verifyOrgStatement,
  verifyPeerAttestation,
  verifyProof,
  zeroizeBytes,
} from '../dist/index.js'

function usage() {
  return `virvi-proof — Offline Virvi Proof signing & verification utility (zero network calls)

Usage:
  virvi-proof keygen [--alg ML-DSA-65|ML-DSA-87] [--label <name>] --out <key.json>
  virvi-proof hash-file <path> [--json]
  virvi-proof sign-content --key <key.json> --identity <urn:virvi:identity:...> (--file <path> | --text <str>) [--purpose <p>] [--ttl <sec>] [--issuer <url>] [--rp-id <host>] [--out <proof.virviproof.json>]
  virvi-proof verify --proof <artifact.json> [--manifest <manifest.json>] [--subject-manifest <m.json>] [--member-manifest <m.json>] [--key <key.json>] [--file <path>] [--require-pq] [--challenge <nonce>] [--audience <aud>] [--json]
`
}

function parseArgs(argv) {
  const flags = Object.create(null)
  const positionals = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--json' || arg === '--require-pq' || arg === '--help' || arg === '-h') {
      flags[arg.replace(/^-+/, '')] = true
    } else if (arg.startsWith('--')) {
      const key = arg.slice(2)
      const val = argv[i + 1]
      if (val === undefined || val.startsWith('--')) {
        throw new Error(`Missing value for flag --${key}`)
      }
      flags[key] = val
      i++
    } else {
      positionals.push(arg)
    }
  }
  return { flags, positionals }
}

function readJsonFile(pathStr, label) {
  try {
    return JSON.parse(readFileSync(resolve(pathStr), 'utf8'))
  } catch (err) {
    throw new Error(`Failed to read ${label} (${pathStr}): ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function cmdKeygen(flags) {
  const alg = flags.alg ?? 'ML-DSA-65'
  if (!isAllowedPqAlgorithm(alg)) {
    throw new Error(`Unsupported algorithm "${alg}". Allowed: ML-DSA-65, ML-DSA-87`)
  }
  if (!flags.out) {
    throw new Error('keygen requires --out <key.json>')
  }
  const kp = await generatePqKeyPair(alg)
  try {
    const publicKeyRaw = bytesToBase64Url(kp.publicKey)
    const secretKeyRaw = bytesToBase64Url(kp.secretKey)
    const keyFingerprint = await computePqKeyFingerprint(alg, publicKeyRaw)
    const credentialId = `pq_local_${randomBytes(8).toString('hex')}`
    const payload = {
      format: 'virvi-proof-offline-pq-key-v1',
      credentialId,
      label: flags.label ?? `Offline ${alg} Key`,
      ...(flags.identity ? { identity: flags.identity } : {}),
      algorithm: alg,
      keyFingerprint,
      publicKeyRaw,
      secretKeyRaw,
      createdAt: new Date().toISOString(),
    }
    const outPath = resolve(flags.out)
    writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    try {
      chmodSync(outPath, 0o600)
    } catch {
      // Ignore chmod errors on platforms without POSIX modes
    }
    const summary = {
      credentialId,
      algorithm: alg,
      keyFingerprint,
      out: outPath,
    }
    if (flags.json) {
      console.log(JSON.stringify(summary, null, 2))
    } else {
      console.log(`Generated ${alg} offline key (${credentialId})`)
      console.log(`SHA-384 fingerprint: ${keyFingerprint}`)
      console.log(`Saved with 0600 permissions: ${outPath}`)
    }
  } finally {
    zeroizeBytes(kp.secretKey)
    zeroizeBytes(kp.seed)
  }
}

async function cmdHashFile(positionals, flags) {
  const filePath = positionals[0] ?? flags.file
  if (!filePath) throw new Error('hash-file requires a file path')
  const bytes = readFileSync(resolve(filePath))
  const digest = await sha256Hex(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength))
  const out = {
    file: basename(filePath),
    bytes: bytes.byteLength,
    sha256: digest,
  }
  if (flags.json) {
    console.log(JSON.stringify(out, null, 2))
  } else {
    console.log(`${digest}  ${out.file} (${out.bytes} bytes)`)
  }
}

async function cmdSignContent(flags) {
  if (!flags.key) throw new Error('sign-content requires --key <key.json>')
  if (!flags.identity) throw new Error('sign-content requires --identity <urn:virvi:identity:...>')
  if (!flags.file && !flags.text) throw new Error('sign-content requires --file <path> or --text <string>')

  const keyDoc = readJsonFile(flags.key, 'key file')
  if (!isAllowedPqAlgorithm(keyDoc.algorithm) || typeof keyDoc.secretKeyRaw !== 'string' || typeof keyDoc.publicKeyRaw !== 'string') {
    throw new Error('Invalid offline PQ key file')
  }

  let contentSha256
  let contentName
  let contentBytes
  if (flags.file) {
    const raw = readFileSync(resolve(flags.file))
    contentSha256 = await sha256Hex(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength))
    contentName = basename(flags.file)
    contentBytes = raw.byteLength
  } else {
    const encoded = utf8Encode(flags.text)
    contentSha256 = await sha256Hex(encoded)
    contentName = 'inline-text'
    contentBytes = encoded.byteLength
  }

  const secretKey = base64UrlToBytes(keyDoc.secretKeyRaw)
  try {
    const keyFingerprint = await computePqKeyFingerprint(keyDoc.algorithm, keyDoc.publicKeyRaw)
    const now = Math.floor(Date.now() / 1000)
    const ttl = flags.ttl ? Number(flags.ttl) : 30 * 86_400
    if (!Number.isFinite(ttl) || ttl < 60) throw new Error('--ttl must be >= 60 seconds')

    const claims = {
      version: 2,
      mode: 'quick',
      issuer: flags.issuer ?? 'https://virvi.io',
      rpId: flags['rp-id'] ?? 'virvi.io',
      identity: flags.identity,
      ...(flags.handle ? { handle: flags.handle } : {}),
      purpose: flags.purpose ?? 'content-authenticity',
      proofId: randomUUID(),
      challenge: bytesToBase64Url(randomBytes(32)),
      issuedAt: now,
      notBefore: now - 5,
      expiresAt: now + Math.floor(ttl),
      context: {
        contentSha256,
        contentName,
        contentBytes,
      },
      signatureType: 'pq',
      requiredSignatures: [
        {
          type: 'pq',
          credentialId: keyDoc.credentialId,
          algorithm: keyDoc.algorithm,
          keyFingerprint,
        },
      ],
    }

    const pqSig = await signProofV2WithPq(claims, {
      credentialId: keyDoc.credentialId,
      algorithm: keyDoc.algorithm,
      keyFingerprint,
      secretKey,
    })

    const artifact = {
      ...claims,
      pqSignatures: [pqSig],
    }

    const serialized = `${JSON.stringify(artifact, null, 2)}\n`
    if (flags.out) {
      const outPath = resolve(flags.out)
      writeFileSync(outPath, serialized, 'utf8')
      if (flags.json) {
        console.log(JSON.stringify({ out: outPath, proofId: artifact.proofId, contentSha256, algorithm: keyDoc.algorithm }, null, 2))
      } else {
        console.log(`Signed Virvi Proof v2 (${keyDoc.algorithm}) content-authenticity artifact`)
        console.log(`Content SHA-256: ${contentSha256} (${contentName}, ${contentBytes} bytes)`)
        console.log(`Saved: ${outPath}`)
      }
    } else {
      process.stdout.write(serialized)
    }
  } finally {
    zeroizeBytes(secretKey)
  }
}

async function cmdVerify(flags) {
  if (!flags.proof) throw new Error('verify requires --proof <artifact.json>')
  const rawText = readFileSync(resolve(flags.proof), 'utf8')
  const parsed = JSON.parse(rawText)
  const manifest = flags.manifest ? readJsonFile(flags.manifest, 'manifest') : undefined
  const subjectManifest = flags['subject-manifest'] ? readJsonFile(flags['subject-manifest'], 'subject manifest') : undefined
  const memberManifest = flags['member-manifest'] ? readJsonFile(flags['member-manifest'], 'member manifest') : undefined

  let pinnedPqKeys
  if (flags.key) {
    const keyDoc = readJsonFile(flags.key, 'pinned key')
    const boundIdentity =
      flags.identity ??
      keyDoc.identity ??
      (parsed && typeof parsed === 'object' && typeof parsed.identity === 'string' ? parsed.identity : undefined)
    pinnedPqKeys = [
      {
        ...(boundIdentity ? { identity: boundIdentity } : {}),
        credentialId: keyDoc.credentialId,
        algorithm: keyDoc.algorithm,
        publicKeyRaw: keyDoc.publicKeyRaw,
        keyFingerprint: keyDoc.keyFingerprint,
      },
    ]
  }

  let expectedContentSha256
  if (flags.file) {
    const fileBytes = readFileSync(resolve(flags.file))
    expectedContentSha256 = await sha256Hex(new Uint8Array(fileBytes.buffer, fileBytes.byteOffset, fileBytes.byteLength))
  }

  // Phase 2 artifact auto-detection
  if (parsed && typeof parsed === 'object' && parsed.kind === 'agent_delegated_statement') {
    const result = await verifyAgentDelegatedStatement(parsed, {
      manifest,
      pinnedPqKeys,
      expectedAudience: flags.audience,
    })
    printResult(result, result.valid, flags.json)
    process.exit(result.valid ? 0 : 1)
  }

  if (parsed && typeof parsed === 'object' && parsed.kind === 'peer_attestation') {
    const result = await verifyPeerAttestation(parsed, {
      attesterManifest: manifest,
      subjectManifest,
      pinnedPqKeys,
      expectedContentSha256,
    })
    printResult(result, result.valid, flags.json)
    process.exit(result.valid ? 0 : 1)
  }

  if (parsed && typeof parsed === 'object' && parsed.kind === 'org_signed_statement') {
    const result = await verifyOrgStatement(parsed, {
      orgManifest: manifest,
      memberManifest,
      expectedAudience: flags.audience,
      expectedContentSha256,
    })
    printResult(result, result.valid, flags.json)
    process.exit(result.valid ? 0 : 1)
  }

  // Standard Virvi Proof v1 or v2 human identity / content proof
  const result = await verifyProof(rawText, {
    manifest,
    pinnedPqKeys,
    requirePostQuantum: Boolean(flags['require-pq']),
    expectedChallenge: flags.challenge,
    expectedContentSha256,
  })
  const ok = result.overallStatus === 'valid'
  printResult(result, ok, flags.json)
  process.exit(ok ? 0 : 1)
}

function printResult(result, ok, asJson) {
  if (asJson) {
    console.log(JSON.stringify(result, null, 2))
    return
  }
  console.log(`${ok ? 'VALID' : 'INVALID'}: ${result.headline ?? result.overallStatus ?? 'unknown'}`)
  if (!ok && (result.errorCode || result.errorMessage)) {
    console.error(`Reason: ${result.errorCode ?? 'ERROR'} — ${result.errorMessage ?? ''}`)
  }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2)
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    process.stdout.write(usage())
    process.exit(0)
  }
  const { flags, positionals } = parseArgs(rest)
  if (flags.help || flags.h) {
    process.stdout.write(usage())
    process.exit(0)
  }

  switch (cmd) {
    case 'keygen':
      await cmdKeygen(flags)
      break
    case 'hash-file':
      await cmdHashFile(positionals, flags)
      break
    case 'sign-content':
      await cmdSignContent(flags)
      break
    case 'verify':
      await cmdVerify(flags)
      break
    default:
      throw new Error(`Unknown command "${cmd}". Run "virvi-proof --help" for usage.`)
  }
}

main().catch((err) => {
  console.error(`virvi-proof error: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
