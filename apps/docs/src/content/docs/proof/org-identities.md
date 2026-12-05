---
title: Organizational Identities (Phase 2)
description: Cryptographic format, independent member authorization, role-scoped signing, hash-chained audit trails, and threat model for Virvi Proof organizational identities.
sidebar:
  order: 8
---

Virvi Proof Phase 2 (`LIV-274`) introduces **Organizational Identities**: persistent organizational root identities whose team members are **independently authorized** under role-scoped capabilities rather than sharing a single org private key.

When a member signs a release, announcement, or event-host statement on behalf of the organization, verifiers can offline-verify both:
1. The organization's signed authorization granting that specific member a bounded role and scope, and
2. The member's own personal NIST FIPS 204 post-quantum signature (`ML-DSA-65` / `ML-DSA-87`).

## Security Invariants

1. **No shared org private key (independent accountability & revocation)**
   - Members sign with their own personal Virvi Proof PQ credentials under an `OrgMemberAuthorization` (`virvi-proof:org-member-auth:v1`).
   - Revoking one departing member's `authorizationId` or `revocationHandle` immediately invalidates their org authority without rotating keys for every remaining team member.
2. **Strict domain & schema isolation**
   - Authorizations (`virvi-proof:org-member-auth:v1`), org statements (`virvi-proof:org-statement:v1`), and org audit events (`virvi-proof:org-audit-event:v1`) use distinct domains and `kind` tags.
   - None are accepted by `verifyProof()` as personal human identity proofs.
   - The verifier always returns `actorType: "org_member"`, `canImpersonateOrgRoot: false`, and `canAuthorizePersonalIdentity: false`.
3. **Role-to-scope isolation (`ORG_ROLE_ALLOWED_SCOPES`)**
   - `org_admin`: `org:announcement`, `org:release`, `org:event-host`, `org:audit-report`, `org:policy-change`
   - `org_publisher`: `org:announcement`, `org:release`, `org:event-host`
   - `org_host`: `org:event-host`, `org:announcement`
   - `org_auditor`: `org:audit-report`
   - Any authorization or statement requesting a scope outside its role fails closed (`ORG_SCOPE_EXCEEDS_ROLE`).
4. **Non-delegable & bounded lifetime**
   - Every authorization MUST set literal `delegable: false` (`ORG_REDELEGATION_FORBIDDEN`).
   - Hard cap of 365 days (`MAX_ORG_AUTH_TTL_SECONDS`) ensures departed-member capabilities expire even if revocation lists lag.
   - Binds to the member's immutable SHA-384 `memberGenesisFingerprint` and enforces monotonic `policyVersion` rollback checks.
5. **Hash-chained PQ audit trails & org recovery**
   - Every org governance event (`org_created`, `member_authorized`, `member_revoked`, `role_updated`, `org_policy_updated`, `org_recovery_initiated`, `org_recovery_completed`) is SHA-384 hash-chained (`seq` `1..N`, `prevEventHash`, `eventHash`) and PQ-signed (`verifyOrgAuditTrail()`).
   - Org root recovery composes directly with [M-of-N Guardian Recovery](/docs/proof/guardian-recovery/) using designated org admins/guardians and a mandatory `>= 48h` hold window.

## Offline Verification Example

```ts
import { verifyOrgStatement, verifyOrgAuditTrail } from '@virvixr/proof-verify'

const result = await verifyOrgStatement(statement, {
  orgManifest,
  memberManifest,
  expectedOrgIdentity: orgUrn,
  expectedRole: 'org_publisher',
  expectedScope: 'org:release',
  expectedContentSha256: releaseTarballSha256,
  minPolicyVersion: 2,
  revokedAuthorizationIds: revokedSet,
})

const audit = await verifyOrgAuditTrail(auditEvents, {
  orgIdentity: orgUrn,
  actorManifests: { [orgUrn]: orgManifest },
})
```

## Threat Model Summary

| Threat | Mitigation |
|--------|------------|
| **Departed employee keeps signing on behalf of the org** | Independent per-member `authorizationId` + `revocationHandle` revoked without rotating other members' keys; 365-day hard TTL cap. |
| **Compromised event host tries to sign an official software release** | `ORG_ROLE_ALLOWED_SCOPES` restricts `org_host` to `org:event-host` and `org:announcement` (`ORG_SCOPE_EXCEEDS_ROLE`). |
| **Authorized member sub-delegates authority to an untrusted contractor** | `delegable: false` enforced by canonical signature and offline verifier (`ORG_REDELEGATION_FORBIDDEN`). |
| **Member org statement replayed as a personal identity proof or org root proof** | Distinct signing domains rejected by `verifyProof()`; `canImpersonateOrgRoot: false`, `canAuthorizePersonalIdentity: false`. |
| **Compromised server deletes or alters a member-revocation entry in the org audit log** | `verifyOrgAuditTrail()` verifies contiguous `seq`, SHA-384 `prevEventHash` chain, and PQ signature on every event (`AUDIT_CHAIN_BROKEN`). |
| **Stale pre-rotation member authorization replayed** | Monotonic `policyVersion` enforced via `minPolicyVersion` (`ORG_POLICY_VERSION_STALE`). |
