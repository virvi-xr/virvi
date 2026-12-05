# Virvi Proof v2 — Hybrid Post-Quantum Identity Proof Specification

**Date:** 2026-12-05
**Status:** Implementing Slice 1 (`@virvixr/proof-verify` v2)
**Scope:** True NIST FIPS 204 post-quantum signature generation and offline verification (`ML-DSA-65`, `ML-DSA-87`) paired with hardware-backed WebAuthn (`ES256`, `ES384`, `EdDSA`, `RS256`), without breaking Virvi Proof v1.

---

## 1. Goals & Honest Threat Model

Virvi Proof v1 already uses **SHA-384** for digests, fingerprints, and continuity logs, and caps artifacts at 64 KB — but v1 verifies only classical WebAuthn signatures.

Virvi Proof v2 adds **real, verifiable post-quantum signatures** with zero breaking changes to v1:

1. **Hybrid Classical + Post-Quantum by default (`signatureType: "hybrid"`):**
   - **Classical hardware leg:** WebAuthn (`ES256` / `ES384` / `EdDSA` / `RS256`) with `UP=1`, `UV=1`, origin, and `rpIdHash` binding. Preserves hardware-bound user presence and phishing resistance today.
   - **Post-quantum leg:** **NIST FIPS 204 `ML-DSA-65`** (Level 3 — matches SHA-384's 192-bit quantum security) or **`ML-DSA-87`** (Level 5 / CNSA 2.0).
   - **Strict AND verification:** A v2 hybrid proof is `cryptographicallyValid = true` **only if BOTH** the classical WebAuthn assertion **AND** every declared FIPS 204 PQ signature verify against active, non-revoked keys in the trusted manifest.
2. **Standalone Post-Quantum mode (`signatureType: "pq"`):**
   - Supports future hardware PQ authenticators, CLI/offline recovery keys, and non-browser signing ceremonies without requiring another format revision.
3. **Downgrade Resistance (`requiredSignatures` inside signed canonical payload):**
   - Every participating signature target (`{ type, credentialId, algorithm, keyFingerprint }`) is committed inside the canonical RFC 8785 JSON signed by **all** legs.
   - Stripping, swapping, or downgrading a PQ co-signature invalidates the WebAuthn signature, and vice versa.
4. **Honest Browser Key-Custody Boundary:**
   - Because consumer FIDO2/WebAuthn authenticators do not yet run ML-DSA inside secure enclaves, client-side ML-DSA keys are derived deterministically from a 32-byte seed wrapped with WebAuthn's **PRF extension** (or passphrase fallback) and zeroized immediately after signing.
   - Hybrid mode ensures security is **strictly additive**: an attacker must defeat *both* hardware WebAuthn *and* ML-DSA to forge a hybrid proof.

---

## 2. Canonical v2 Payload & Domain Separation

- **Domain:** `'virvi-proof:artifact:v2'`
- **PQ Key Fingerprint Domain:** `'virvi-proof:pq-key:v2'`
  - `keyFingerprint = sha384Hex(canonicalJson({ domain: 'virvi-proof:pq-key:v2', algorithm, publicKeyRaw }))`
  - Public key byte lengths are strictly enforced:
    - `ML-DSA-65`: `1,952` bytes (signature: `3,309` bytes)
    - `ML-DSA-87`: `2,592` bytes (signature: `4,627` bytes)
- **Canonical v2 Signing Payload:**
  ```json
  {
    "challenge": "<256-bit nonce>",
    "context": null,
    "domain": "virvi-proof:artifact:v2",
    "expiresAt": 1796300580,
    "handle": "unknower",
    "identity": "urn:virvi:identity:<uuid>",
    "issuedAt": 1796300280,
    "issuer": "https://virvi.io",
    "mode": "quick",
    "notBefore": 1796300280,
    "proofId": "<id>",
    "purpose": "identity-verification",
    "requiredSignatures": [
      { "algorithm": "ES256", "credentialId": "cred_...", "keyFingerprint": "<96-hex>", "type": "webauthn" },
      { "algorithm": "ML-DSA-65", "credentialId": "pq_...", "keyFingerprint": "<96-hex>", "type": "pq" }
    ],
    "rpId": "virvi.io",
    "signatureType": "hybrid",
    "version": 2
  }
  ```
- **WebAuthn binding:** `clientDataJSON.challenge === base64url(SHA-384(utf8(canonicalJson)))`
- **FIPS 204 ML-DSA binding:** `ML-DSA.Verify(publicKey, utf8(canonicalJson), signature, context = utf8('virvi-proof:artifact:v2'))` (FIPS 204 context-bound domain separation).

---

## 3. Verifier Policy & Security Levels

`VerificationResult` exposes `securityLevel: 'hybrid_pq' | 'pq_only' | 'classical' | null`:
- `version: 1` → `'classical'`
- `version: 2` (`signatureType: 'hybrid'`) → `'hybrid_pq'`
- `version: 2` (`signatureType: 'pq'`) → `'pq_only'`

Callers can pass `requirePostQuantum: true` in `VerifyProofOptions` to reject classical-only v1 proofs with error code `POST_QUANTUM_REQUIRED`.

---

## 4. Rollout Slices

1. **Slice 1 (this PR):** `@virvixr/proof-verify` v2 — `@noble/post-quantum` FIPS 204 ML-DSA-65/87 support, `VirviProofV2` schema + anti-downgrade canonical binding, strict hybrid AND & PQ-only offline verification, PQ key generation/signing helpers, PQ-signed manifest event verification, and full unit/attack test suite.
2. **Slice 2 (next):** Server credential registration for `ML-DSA-65` / `ML-DSA-87`, opaque PRF-encrypted seed vault storage (zero server plaintext access), v2 live challenge issuance, server-side v2 verification, `manifestVersion: 2`, and PQ-signed recovery kits.
3. **Slice 3 (next):** Browser WebAuthn PRF-wrapped ML-DSA key management (with passphrase fallback), 1-tap hybrid signing UI, public verifier PQ badges, and `apps/docs` `format-v2.md`.
