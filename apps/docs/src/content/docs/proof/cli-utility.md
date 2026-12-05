---
title: Offline CLI Signing & Verification Utility (Phase 2)
description: Zero-network local command-line utility for generating NIST FIPS 204 ML-DSA keys, signing local files, and verifying Virvi Proof v1/v2 and Phase 2 artifacts offline.
sidebar:
  order: 9
---

`@virvixr/proof-verify` ships with the **`virvi-proof`** local CLI utility (`LIV-274`). It runs on Node 20+ (macOS, Linux, Windows) with **zero network requests**, enabling air-gapped key generation, local SHA-256 content-authenticity signing, and offline verification in CI pipelines or desktop workflows.

## Commands

### 1. Generate an Offline Post-Quantum Key (`keygen`)

Creates a fresh NIST FIPS 204 `ML-DSA-65` or `ML-DSA-87` keypair, writes the key JSON with `0600` POSIX permissions, and zeroizes the in-memory secret key buffer immediately after writing.

```bash
virvi-proof keygen --alg ML-DSA-65 --label "Release Key" --out ./release.key.json
```

### 2. Hash a Local File (`hash-file`)

Computes the lowercase 64-hex-character SHA-256 digest and exact byte length locally without uploading a byte.

```bash
virvi-proof hash-file ./dist/my-wearable.glb
```

### 3. Sign Local Content Offline (`sign-content`)

Hashes a local file (or `--text`) with SHA-256 and signs a standalone Virvi Proof v2 ML-DSA content-authenticity artifact (`.virviproof.json`) with `requiredSignatures` committed inside the canonical signed payload.

```bash
virvi-proof sign-content \
  --key ./release.key.json \
  --identity urn:virvi:identity:11111111-1111-4111-8111-111111111111 \
  --file ./dist/my-wearable.glb \
  --out ./dist/my-wearable.glb.virviproof.json
```

### 4. Verify Offline (`verify`)

Automatically detects and verifies:
- **Virvi Proof v1 & v2** (WebAuthn, hybrid PQ, or standalone ML-DSA), including optional `--file <path>` SHA-256 matching and `--require-pq`
- **AI Agent Delegated Statements** (`agent_delegated_statement`)
- **Community Peer Attestations** (`peer_attestation`)
- **Organizational Member Statements** (`org_signed_statement`)

Exits `0` when cryptographically valid and `1` on any signature, revocation, expiration, or content-hash mismatch (`--json` emits the full machine-readable verification report).

```bash
virvi-proof verify \
  --proof ./dist/my-wearable.glb.virviproof.json \
  --manifest ./alice-manifest.json \
  --file ./dist/my-wearable.glb \
  --require-pq
```
