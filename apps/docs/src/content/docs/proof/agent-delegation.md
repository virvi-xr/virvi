---
title: AI Agent Scoped Delegation (Phase 2)
description: Cryptographic format, scope isolation invariants, and threat model for Virvi Proof delegated AI agent statements.
sidebar:
  order: 5
---

Virvi Proof Phase 2 (`LIV-274`) separates **human-signed identity proofs** from **delegated AI agent statements** at the cryptographic protocol layer. An AI companion or automation agent can be granted a time-bounded, audience-bound, revocable capability without ever holding the human's primary signing key or being able to impersonate the human.

## Security Invariants

1. **Strict domain and schema separation**
   - Grants are signed under `virvi-proof:agent-delegation-grant:v1` (`kind: "agent_delegation_grant"`).
   - Agent statements are signed under `virvi-proof:agent-statement:v1` (`kind: "agent_delegated_statement"`).
   - Neither object is accepted by `verifyProof()` as a Virvi Proof v1 or v2 human identity proof.
2. **Hard-coded scope allowlist (no privilege escalation)**
   - Only four narrow scopes are permitted: `agent:statement`, `agent:scene-assist`, `agent:event-announce`, and `agent:content-draft`.
   - Human identity verification (`identity-verification`), credential enrollment/revocation, security policy updates, external binding changes, recovery actions, and wildcard scopes are unconditionally rejected by the offline verifier (`DELEGATION_SCOPE_FORBIDDEN`).
3. **Non-delegable (`delegable: false`)**
   - Every grant MUST carry literal `delegable: false`. Delegated agents cannot mint sub-delegations (`DELEGATION_REDELEGATION_FORBIDDEN`).
4. **Key separation**
   - The delegate key (`Ed25519`, `ML-DSA-65`, or `ML-DSA-87`) MUST have a different SHA-384 fingerprint from the authorizing human key (`DELEGATE_KEY_EQUALS_ISSUER`).
5. **Bounded lifetime & revocation**
   - Maximum grant validity window is 90 days (`MAX_DELEGATION_TTL_SECONDS`).
   - Every grant includes a `revocationHandle` and `delegationId`; revoking either the delegation or the authorizing human credential invalidates statements offline.

## Offline Verification Example

```ts
import { verifyAgentDelegatedStatement } from '@virvixr/proof-verify'

const result = await verifyAgentDelegatedStatement(statement, {
  manifest,
  expectedAudience: 'https://virvi.io',
  expectedScope: 'agent:event-announce',
  revokedDelegationIds: revokedSet,
})

// Always visibly distinct from human proofs:
// result.actorType === 'delegated_agent'
// result.canAuthorizeHumanIdentity === false
// result.canManageCredentials === false
```

## Threat Model Summary

| Threat | Mitigation |
|--------|------------|
| **Compromised AI agent key tries to pass as the human** | Distinct `kind` + signing domain rejected by `verifyProof()`; verifier always reports `actorType: "delegated_agent"` and `canAuthorizeHumanIdentity: false`. |
| **Agent attempts scope escalation or credential takeover** | Explicit allowlist enforced both on grant and statement; `canManageCredentials: false`; server management endpoints require fresh human WebAuthn UV. |
| **Agent sub-delegates to an unknown third party** | `delegable: false` enforced by canonical signature + verifier (`DELEGATION_REDELEGATION_FORBIDDEN`). |
| **Stolen agent statement replayed on another service** | `audience` is cryptographically bound in both grant and statement (`AUDIENCE_MISMATCH`). |
| **Revoked or expired agent keeps signing** | Grant TTL capped at 90 days; statement `issuedAt` must fall inside `[notBefore, expiresAt]`; revocation of delegation ID or issuer key fails verification closed. |
