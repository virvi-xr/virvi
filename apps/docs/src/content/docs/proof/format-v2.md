---
title: Virvi Proof Format v2 Specification (Post-Quantum)
description: Hybrid WebAuthn + NIST FIPS 204 ML-DSA (ML-DSA-65 / ML-DSA-87) and standalone post-quantum identity proofs with strict anti-downgrade binding and offline verification.
---

**Virvi Proof Format v2** extends [Virvi Proof Format v1](/docs/proof/format-v1/) with **real, offline-verifiable NIST FIPS 204 post-quantum signatures (`ML-DSA-65` and `ML-DSA-87`)** while preserving 100% backwards compatibility with v1 artifacts.

Every v2 proof can be verified **100% offline** in browsers and Node.js 20+ using `@virvixr/proof-verify` and a downloaded Public Key Manifest v2 — with zero network calls and zero trust in Virvi servers.

## Design Guarantees

1. **Strict Hybrid AND Verification (`signatureType: "hybrid"`):** A hybrid v2 proof pairs a hardware-backed classical **WebAuthn** assertion (`ES256`, `ES384`, `EdDSA`, or `RS256` with `UP = 1` and `UV = 1`) with one or more **NIST FIPS 204 `ML-DSA-65`** (NIST Level 3, matching SHA-384's 192-bit quantum security) or **`ML-DSA-87`** (NIST Level 5 / CNSA 2.0) signatures. Verification succeeds **only if both** the classical WebAuthn leg **and** every declared ML-DSA signature verify against active, non-revoked keys in the trusted manifest.
2. **Standalone Post-Quantum Mode (`signatureType: "pq"`):** Supports non-browser signers, CLI/offline workflows, and future native hardware PQ authenticators without requiring another format revision.
3. **Anti-Downgrade Commitment (`requiredSignatures`):** Every participating signature target (`{ type, credentialId, algorithm, keyFingerprint }`) is embedded inside the canonical RFC 8785 JSON signed by **every** leg. Stripping a PQ co-signature, swapping algorithms, or replaying a v2 WebAuthn assertion as a v1 artifact mathematically invalidates every remaining signature.
4. **Honest Browser Key-Custody Boundary:** Consumer FIDO2/WebAuthn hardware authenticators do not yet run ML-DSA inside secure enclaves. Until hardware PQ authenticators ship, Virvi derives the client's ML-DSA keypair deterministically in the browser from a 32-byte seed wrapped client-side via **WebAuthn PRF (`HKDF-SHA-384` → `AES-256-GCM`)** (for 1-tap biometric/YubiKey unwrapping) or a **passphrase (`PBKDF2-SHA-384`, 600,000 iterations → `AES-256-GCM`)**, and immediately zeroizes both the seed and ML-DSA secret key in memory after signing. Virvi servers **never** see the plaintext seed, secret key, or passphrase.
5. **Verifier Policy Enforcement (`requirePostQuantum`):** Relying parties, Live Challenge creators, and identity controllers can set `requirePostQuantum: true` to reject classical-only v1 proofs (`POST_QUANTUM_REQUIRED`) while accepting verified v2 `hybrid_pq` and `pq_only` proofs.

## Supported Post-Quantum Algorithms

| Algorithm | NIST Level | Public Key | Signature | Typical Hybrid JSON Size | `#proof=` Fragment Size |
| --- | --- | --- | --- | --- | --- |
| **`ML-DSA-65`** *(Recommended)* | Level 3 (192-bit, matches SHA-384) | 1,952 bytes | 3,309 bytes | ~5.9 KB | ~7.9 KB |
| **`ML-DSA-87`** *(CNSA 2.0)* | Level 5 (256-bit) | 2,592 bytes | 4,627 bytes | ~7.7 KB | ~10.3 KB |

All v2 artifacts stay well within the verifier's `65,536`-byte (64 KB) size cap.

## Artifact JSON Structure (`version: 2`)

```json
{
  "version": 2,
  "mode": "live",
  "issuer": "https://virvi.io",
  "rpId": "virvi.io",
  "identity": "urn:virvi:identity:11111111-2222-4333-8444-555555555555",
  "handle": "unknower",
  "purpose": "identity-verification",
  "proofId": "unique-proof-id",
  "challenge": "256-bit-base64url-nonce",
  "issuedAt": 1796300280,
  "notBefore": 1796300280,
  "expiresAt": 1796300580,
  "context": {
    "platform": "decentraland",
    "recipient": "alice",
    "description": "Live post-quantum identity confirmation"
  },
  "signatureType": "hybrid",
  "requiredSignatures": [
    {
      "type": "webauthn",
      "credentialId": "cred_aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      "algorithm": "ES256",
      "keyFingerprint": "<96-hex SHA-384>"
    },
    {
      "type": "pq",
      "credentialId": "pq_11111111-2222-4333-8444-555555555555",
      "algorithm": "ML-DSA-65",
      "keyFingerprint": "<96-hex SHA-384>"
    }
  ],
  "webauthn": {
    "credentialId": "cred_aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    "keyFingerprint": "<96-hex SHA-384>",
    "assertion": {
      "authenticatorData": "<base64url>",
      "clientDataJSON": "<base64url>",
      "signature": "<base64url>"
    }
  },
  "pqSignatures": [
    {
      "credentialId": "pq_11111111-2222-4333-8444-555555555555",
      "algorithm": "ML-DSA-65",
      "keyFingerprint": "<96-hex SHA-384>",
      "signature": "<base64url 3309-byte FIPS 204 ML-DSA-65 signature>"
    }
  ]
}
```

For standalone post-quantum proofs (`signatureType: "pq"`), `webauthn` is omitted and `requiredSignatures` contains only `type: "pq"` targets.

## Domain Separation & Canonical Binding

Virvi Proof v2 uses explicit domain separation across every cryptographic operation:

- **Artifact signing domain (`virvi-proof:artifact:v2`):**
  1. Construct the canonical object containing `domain: "virvi-proof:artifact:v2"`, `version: 2`, `mode`, `issuer`, `rpId`, `identity`, `handle`, `purpose`, `proofId`, `challenge`, `issuedAt`, `notBefore`, `expiresAt`, `context`, `signatureType`, and normalized `requiredSignatures`.
  2. Serialize deterministically with **RFC 8785 (JCS)**.
  3. **WebAuthn leg:** binds `clientDataJSON.challenge === base64url(SHA-384(utf8(canonicalJson)))`.
  4. **FIPS 204 ML-DSA leg(s):** signs/verifies `utf8(canonicalJson)` directly with FIPS 204 context `utf8("virvi-proof:artifact:v2")`.
- **PQ key fingerprint domain (`virvi-proof:pq-key:v2`):**
  - `keyFingerprint = sha384Hex(canonicalJson({ domain: "virvi-proof:pq-key:v2", algorithm, publicKeyRaw }))`
  - Verifiers enforce exact FIPS 204 public key byte lengths before hashing and reject any manifest credential whose `publicKeyRaw` does not match its declared `keyFingerprint` (`PQ_KEY_INVALID`).
- **Continuity log event domain (`virvi-proof:event:v2`):**
  - Manifest v2 continuity log entries can carry an optional `pqSignature` signed over the canonical hash-chained event with FIPS 204 context `utf8("virvi-proof:event:v2")`, verified automatically by `verifyManifestEventChain` and `verifyProof`.

## Offline Verification with `@virvixr/proof-verify`

```ts
import { verifyProof } from '@virvixr/proof-verify'

const result = await verifyProof(proofJson, {
  manifest,                // Downloaded Public Key Manifest v2 (zero network calls)
  requirePostQuantum: true // Optional: reject classical-only v1 proofs
})

// result.overallStatus: 'valid' | 'valid_expired' | 'valid_credential_revoked' | 'invalid'
// result.securityLevel: 'hybrid_pq' | 'pq_only' | 'classical' | null
// result.details?.pqSignatures: verified ML-DSA-65 / ML-DSA-87 leg details
```
