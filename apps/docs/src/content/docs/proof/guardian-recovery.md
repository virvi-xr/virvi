---
title: M-of-N Guardian Recovery (Phase 2)
description: Cryptographic quorum protocol, anti-collusion hold window, DoS resilience, and threat model for Virvi Proof M-of-N guardian recovery.
sidebar:
  order: 7
---

Virvi Proof Phase 2 (`LIV-274`) adds **M-of-N Guardian Recovery** so an identity holder can designate established Virvi Proof identities (for example, 3-of-5 trusted peers or secondary organizational signers) to authorize enrolling ONE named replacement credential if primary devices and offline recovery kits are lost.

Guardians hold **strictly scoped recovery approval authority** — they can never issue normal identity proofs, never bypass the owner's objection window, and never substitute a different replacement credential.

## Security Invariants

1. **Strict domain & schema isolation**
   - Guardian sets (`virvi-proof:guardian-set:v1`), guardian approvals (`virvi-proof:guardian-approval:v1`), and owner objections (`virvi-proof:guardian-objection:v1`) each use dedicated signing domains and `kind` tags.
   - None of these artifacts are accepted by `verifyProof()` as human identity proofs (`canIssueNormalIdentityProof: false`).
2. **Minimum quorum (`M >= 2`) & unique genesis-key binding**
   - `threshold` MUST be at least `2` (`MIN_GUARDIAN_THRESHOLD = 2`, preventing single-guardian takeover) and at most `N` (`2 <= N <= 15`).
   - Every guardian designation binds to BOTH `guardianIdentity` (URN) AND immutable SHA-384 `guardianGenesisFingerprint`.
   - The subject cannot designate themselves as a guardian (`SUBJECT_CANNOT_BE_GUARDIAN`), and duplicate URNs or duplicate genesis fingerprints are rejected (`DUPLICATE_GUARDIAN_FORBIDDEN`).
3. **Exact recovery-ceremony & credential binding**
   - Every guardian approval cryptographically commits to `recoveryRequestId`, `guardianSetId`, `guardianSetHash`, `challengeNonce`, and the exact `proposedCredential` (`credentialId`, `algorithm`, `keyFingerprint`).
   - Approvals are bounded to a hard cap of 7 days (`MAX_GUARDIAN_APPROVAL_TTL_SECONDS`) so old approvals cannot be stockpiled.
4. **Mandatory owner objection hold window (`>= 48h`) & unconditional owner veto**
   - Every guardian set enforces `minHoldHours >= 48` (`canBypassHoldWindow: false`).
   - The hold timer starts only at `quorumReachedAt` (the `M`-th earliest valid guardian approval timestamp).
   - A **single valid `GuardianRecoveryObjection`** signed by any active, non-revoked credential of the subject identity **unconditionally vetoes recovery** (`RECOVERY_OBJECTED_BY_OWNER`) — even if N-of-N guardians collude.
5. **DoS resilience & conflicting-request halting**
   - Forged, expired, tampered, duplicate, or outsider approvals are isolated into `rejectedApprovals` without blocking an honest M-of-N quorum.
   - If any valid active guardian approval targets a **different** `proposedCredential.keyFingerprint` for the same subject (`concurrentApprovals`), recovery halts fail-closed (`CONFLICTING_RECOVERY_REQUESTS`).

## Offline Verification Example

```ts
import { verifyGuardianRecoveryQuorum } from '@virvixr/proof-verify'

const result = await verifyGuardianRecoveryQuorum(guardianSet, approvals, {
  subjectManifest,
  guardianManifests,
  recoveryRequestId,
  proposedCredential,
  challengeNonce,
  minPolicyVersion: 2,
  objections,
  concurrentApprovals,
})

// result.executable === true only after M distinct guardians approve,
// no valid owner objection exists, no conflicting requests exist,
// and the >= 48-hour hold window has elapsed.
// result.canIssueNormalIdentityProof === false
// result.canBypassHoldWindow === false
```

## Threat Model Summary

| Threat | Mitigation |
|--------|------------|
| **Colluding M-of-N (or N-of-N) guardians attempt hostile takeover** | Mandatory `>= 48h` hold window starts at `quorumReachedAt`; a single valid owner objection unconditionally vetoes recovery (`RECOVERY_OBJECTED_BY_OWNER`). |
| **Compromised single guardian acts alone** | `threshold >= 2` enforced in canonical guardian-set commitment and verifier (`GUARDIAN_THRESHOLD_TOO_LOW`). |
| **Guardian tries to impersonate the subject with a normal identity proof** | Dedicated signing domains rejected by `verifyProof()`; `canIssueNormalIdentityProof: false`. |
| **Compromised server swaps replacement key after guardians sign** | Every approval signs `proposedCredential.keyFingerprint`, `recoveryRequestId`, `guardianSetHash`, and `challengeNonce` (`PROPOSED_CREDENTIAL_MISMATCH`). |
| **Stale guardian set replayed after rotation** | Monotonic `policyVersion` checked via `minPolicyVersion` (`POLICY_VERSION_STALE`). |
| **One guardian submits multiple approvals / Sybil handles** | Deduplicated by BOTH `guardianIdentity` and `guardianGenesisFingerprint` (`DUPLICATE_GUARDIAN_APPROVAL`). |
| **Attacker spams invalid approvals to DoS recovery** | Invalid/outsider approvals are collected in `rejectedApprovals` and never prevent an honest M-of-N quorum. |
| **Competing guardian subsets race on two recovery requests** | Active valid approval targeting a different `proposedCredential` halts recovery fail-closed (`CONFLICTING_RECOVERY_REQUESTS`). |
