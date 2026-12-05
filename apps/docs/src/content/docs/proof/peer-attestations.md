---
title: Community Peer Attestations (Phase 2)
description: Cryptographic format, anti-score design guarantees, and threat model for Virvi Proof signed peer attestations.
sidebar:
  order: 6
---

Virvi Proof Phase 2 (`LIV-274`) introduces **Community Peer Attestations**: specific, cryptographically signed, revocable, and optionally expiring peer vouches between two Virvi Proof identities.

Peer attestations are intentionally **not** a social-credit or reputation score. Each attestation records a concrete claim made by one identified keyholder about another identity's immutable genesis key, signed with NIST FIPS 204 post-quantum keys (`ML-DSA-65` or `ML-DSA-87`) and verifiable offline.

## Security Invariants

1. **Strict domain & schema separation**
   - Attestations are signed under `virvi-proof:peer-attestation:v1` with `kind: "peer_attestation"`.
   - They are rejected by `verifyProof()` as human identity proofs and cannot be replayed as AI agent delegation grants or statements.
   - The verifier always returns `canAuthorizeHumanIdentity: false` and `isReputationScore: false`.
2. **Specific claim categories (no numeric score collapse)**
   - Only explicit, concrete categories are accepted:
     - `met_in_person` — Attester met the subject in person.
     - `collaborated_with` — Attester collaborated directly with the subject on a project or event.
     - `verified_creator` — Attester confirms the subject authored a work or brand (optionally bound to `contentSha256`).
     - `trusted_host` — Attester confirms the subject hosted or moderated a real community event.
     - `key_continuity_witness` — Attester independently witnessed the subject's genesis key continuity out-of-band.
   - Arbitrary score-like categories or wildcards are unconditionally rejected (`ATTESTATION_CATEGORY_FORBIDDEN`).
3. **No self-attestation**
   - Both the attester's identity URN and genesis fingerprint MUST differ from the subject's (`SELF_ATTESTATION_FORBIDDEN`), checked both against the claims and against the attester's public key manifest.
4. **Immutable genesis-key binding**
   - Every attestation binds to the subject's 96-hex-character SHA-384 `subjectGenesisFingerprint`. Even if a directory server reassigns a handle or URN later, verifying against `subjectManifest` catches the substitution (`SUBJECT_MANIFEST_MISMATCH`).
5. **Mandatory revocability & honest lifecycle semantics**
   - Every attestation carries a required `revocationHandle` and supports optional expiration (`expiresAt: number | null`).
   - Revoked or expired attestations fail verification (`valid: false`) while preserving `cryptographicallyAuthentic: true` and `temporalStatus: "revoked" | "expired"` so historical records stay honest.
   - If the attester's signing credential was revoked on or before `issuedAt`, verification fails closed (`ATTESTER_CREDENTIAL_REVOKED_BEFORE_ISSUE`). If revoked strictly after `issuedAt`, callers see `attesterCredentialStatus: "revoked_after_issue"` and may optionally enforce `rejectRevokedAttesterCredential: true`.

## Offline Verification Example

```ts
import { verifyPeerAttestation } from '@virvixr/proof-verify'

const result = await verifyPeerAttestation(attestation, {
  attesterManifest,
  subjectManifest,
  expectedCategory: 'met_in_person',
  revokedAttestationIds: revokedSet,
})

// Specific signed claim — never a score or identity-proof substitute:
// result.valid === true
// result.isReputationScore === false
// result.canAuthorizeHumanIdentity === false
```

## Threat Model Summary

| Threat | Mitigation |
|--------|------------|
| **Attestation replayed as subject's identity proof** | Distinct domain (`virvi-proof:peer-attestation:v1`) and `kind`; rejected by `verifyProof()`; `canAuthorizeHumanIdentity: false`. |
| **Sybil self-vouching** | Same URN or matching genesis key fingerprint rejected (`SELF_ATTESTATION_FORBIDDEN`). Verifiers decide which attesters they personally trust. |
| **Compromised directory swaps a handle onto another identity** | Attestation cryptographically commits to `subjectGenesisFingerprint`; cross-checking `subjectManifest` fails closed (`SUBJECT_MANIFEST_MISMATCH`). |
| **Social-credit / numeric score gaming** | Strict allowlist of concrete claim categories plus explicit `isReputationScore: false` contract. |
| **Stale or retracted vouch remains trusted** | Mandatory `revocationHandle`, optional `expiresAt`, and fail-closed attester credential revocation boundary (`revokedAt <= issuedAt`). |
| **Harvest-now, forge-later quantum adversary** | Signed directly with NIST FIPS 204 `ML-DSA-65` / `ML-DSA-87` and SHA-384 genesis fingerprints. |
