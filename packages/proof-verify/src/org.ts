/**
 * Virvi Proof Phase 2 — Organizational Identities (LIV-274).
 *
 * Persistent organizational identities with independently authorized members,
 * role-scoped signing, hash-chained PQ audit trails, revocation, and offline
 * verification without sharing a single org private key across team members.
 *
 * Security invariants enforced offline without trusting any remote server:
 * 1. Domain & schema isolation: `virvi-proof:org-member-auth:v1`,
 *    `virvi-proof:org-statement:v1`, and `virvi-proof:org-audit-event:v1` can
 *    NEVER be accepted by `verifyProof()` as personal human identity proofs.
 * 2. Independent member accountability (no shared private keys): members sign
 *    with their own personal Virvi Proof PQ credentials under a signed
 *    `OrgMemberAuthorization` issued by the org. Revoking one departing member
 *    never requires rotating every other member's keys.
 * 3. Strict role-to-scope isolation: every role maps to an explicit allowlist
 *    of scopes (`ORG_ROLE_ALLOWED_SCOPES`); privilege escalation fails closed
 *    at both authorization and statement verification.
 * 4. Non-delegable (`delegable: false`): authorized members cannot mint
 *    sub-authorizations.
 * 5. Genesis-key binding & revocation: authorizations bind to the member's
 *    immutable SHA-384 `memberGenesisFingerprint`, expire within 365 days max,
 *    carry a mandatory `revocationHandle`, and respect both org-key and
 *    member-key revocation boundaries (`revokedAt <= issuedAt`).
 */

import {
  base64UrlToBytes,
  bytesToBase64Url,
  canonicalJson,
  constantTimeEqual,
  sha384Hex,
  utf8Encode,
} from './canonical.js'
import { computePqKeyFingerprint, isAllowedPqAlgorithm, signPqBytes, verifyPqBytes } from './pq.js'
import type {
  AllowedPqAlgorithm,
  PinnedPqKey,
  PublicKeyManifestV1,
} from './types.js'

export const PROOF_ORG_MEMBER_AUTH_DOMAIN = 'virvi-proof:org-member-auth:v1'
export const PROOF_ORG_STATEMENT_DOMAIN = 'virvi-proof:org-statement:v1'
export const PROOF_ORG_AUDIT_EVENT_DOMAIN = 'virvi-proof:org-audit-event:v1'
export const MAX_ORG_AUTH_TTL_SECONDS = 365 * 86_400 // 1 year hard cap

export const ALLOWED_ORG_ROLES = ['org_admin', 'org_publisher', 'org_host', 'org_auditor'] as const
export type OrgRole = (typeof ALLOWED_ORG_ROLES)[number]

export const ALLOWED_ORG_SCOPES = [
  'org:announcement',
  'org:release',
  'org:event-host',
  'org:audit-report',
  'org:policy-change',
] as const
export type OrgSigningScope = (typeof ALLOWED_ORG_SCOPES)[number]

export const ORG_ROLE_ALLOWED_SCOPES: Record<OrgRole, readonly OrgSigningScope[]> = {
  org_admin: ['org:announcement', 'org:release', 'org:event-host', 'org:audit-report', 'org:policy-change'],
  org_publisher: ['org:announcement', 'org:release', 'org:event-host'],
  org_host: ['org:event-host', 'org:announcement'],
  org_auditor: ['org:audit-report'],
}

export const ALLOWED_ORG_AUDIT_EVENT_TYPES = [
  'org_created',
  'member_authorized',
  'member_revoked',
  'role_updated',
  'org_policy_updated',
  'org_recovery_initiated',
  'org_recovery_completed',
] as const
export type OrgAuditEventType = (typeof ALLOWED_ORG_AUDIT_EVENT_TYPES)[number]

const ALLOWED_ROLE_SET = new Set<string>(ALLOWED_ORG_ROLES)
const ALLOWED_SCOPE_SET = new Set<string>(ALLOWED_ORG_SCOPES)
const ALLOWED_AUDIT_TYPE_SET = new Set<string>(ALLOWED_ORG_AUDIT_EVENT_TYPES)
const IDENTITY_URN_RE = /^urn:virvi:identity:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHA384_HEX_RE = /^[0-9a-f]{96}$/i
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i

export interface OrgPqSignature {
  credentialId: string
  algorithm: AllowedPqAlgorithm
  keyFingerprint: string
  signature: string
}

export interface OrgMemberAuthorizationClaims {
  version: 1
  kind: 'org_member_authorization'
  authorizationId: string
  policyVersion: number
  orgIdentity: string
  orgHandle?: string
  orgGenesisFingerprint: string
  memberIdentity: string
  memberHandle?: string
  memberGenesisFingerprint: string
  role: OrgRole
  scopes: OrgSigningScope[]
  audience: string
  issuedAt: number
  notBefore: number
  expiresAt: number
  delegable: false
  revocationHandle: string
}

export interface OrgMemberAuthorization extends OrgMemberAuthorizationClaims {
  orgSignature: OrgPqSignature
}

export interface OrgSignedStatementClaims {
  version: 1
  kind: 'org_signed_statement'
  statementId: string
  scope: OrgSigningScope
  audience: string
  issuedAt: number
  statement: string
  contentSha256?: string
  authorization: OrgMemberAuthorization
}

export interface OrgSignedStatement extends OrgSignedStatementClaims {
  memberSignature: OrgPqSignature
}

export interface OrgAuditEventClaims {
  version: 1
  kind: 'org_audit_event'
  orgIdentity: string
  seq: number
  eventType: OrgAuditEventType
  actorIdentity: string
  payload: Record<string, unknown>
  prevEventHash: string | null
  occurredAt: number
}

export interface OrgAuditEvent extends OrgAuditEventClaims {
  eventHash: string
  actorSignature: OrgPqSignature
}

export type OrgVerificationErrorCode =
  | 'SCHEMA_INVALID'
  | 'ORG_ROLE_FORBIDDEN'
  | 'ORG_SCOPE_FORBIDDEN'
  | 'ORG_SCOPE_EXCEEDS_ROLE'
  | 'ORG_REDELEGATION_FORBIDDEN'
  | 'ORG_AUTH_TTL_EXCEEDED'
  | 'ORG_MEMBER_EQUALS_ORG'
  | 'ORG_POLICY_VERSION_STALE'
  | 'ORG_AUTH_REVOKED'
  | 'ORG_AUTH_EXPIRED'
  | 'ORG_AUTH_NOT_YET_VALID'
  | 'TRUST_ANCHOR_REQUIRED'
  | 'ORG_MANIFEST_MISMATCH'
  | 'ORG_CREDENTIAL_NOT_FOUND'
  | 'ORG_CREDENTIAL_REVOKED'
  | 'ORG_SIGNATURE_INVALID'
  | 'MEMBER_MANIFEST_MISMATCH'
  | 'MEMBER_CREDENTIAL_NOT_FOUND'
  | 'MEMBER_CREDENTIAL_REVOKED'
  | 'MEMBER_SIGNATURE_INVALID'
  | 'STATEMENT_SCOPE_NOT_GRANTED'
  | 'STATEMENT_OUTSIDE_AUTH_WINDOW'
  | 'ORG_MISMATCH'
  | 'ROLE_MISMATCH'
  | 'AUDIENCE_MISMATCH'
  | 'CONTENT_HASH_MISMATCH'
  | 'AUDIT_CHAIN_BROKEN'

export interface VerifyOrgStatementOptions {
  orgManifest?: PublicKeyManifestV1
  orgPinnedPqKeys?: PinnedPqKey[]
  memberManifest?: PublicKeyManifestV1
  memberPinnedPqKeys?: PinnedPqKey[]
  expectedOrgIdentity?: string
  expectedRole?: OrgRole
  expectedScope?: OrgSigningScope
  expectedAudience?: string
  expectedContentSha256?: string
  minPolicyVersion?: number
  revokedAuthorizationIds?: Iterable<string>
  nowSeconds?: number
  clockSkewSeconds?: number
}

export interface OrgStatementVerificationResult {
  valid: boolean
  /** Always `'org_member'` — visibly distinct from personal human proofs and AI agents. */
  actorType: 'org_member'
  /** Explicitly false: a member statement cannot impersonate the org root key. */
  canImpersonateOrgRoot: false
  /** Explicitly false: an org statement cannot substitute for a personal identity proof. */
  canAuthorizePersonalIdentity: false
  errorCode: OrgVerificationErrorCode | null
  errorMessage: string | null
  headline: string
  authorizationHash: string | null
  orgIdentity: string | null
  memberIdentity: string | null
  role: OrgRole | null
  scope: OrgSigningScope | null
  audience: string | null
  authorizationId: string | null
}

export interface OrgAuditTrailVerificationResult {
  valid: boolean
  eventCount: number
  headHash: string | null
  failedAtSeq: number | null
  errorCode: OrgVerificationErrorCode | null
  errorMessage: string | null
}

export function isAllowedOrgRole(value: unknown): value is OrgRole {
  return typeof value === 'string' && ALLOWED_ROLE_SET.has(value)
}

export function isAllowedOrgScope(value: unknown): value is OrgSigningScope {
  return typeof value === 'string' && ALLOWED_SCOPE_SET.has(value)
}

export function isScopePermittedForOrgRole(role: OrgRole, scope: OrgSigningScope): boolean {
  return ORG_ROLE_ALLOWED_SCOPES[role].includes(scope)
}

function normalizeAuthClaims(claims: OrgMemberAuthorizationClaims): OrgMemberAuthorizationClaims {
  const normalized: OrgMemberAuthorizationClaims = {
    version: 1,
    kind: 'org_member_authorization',
    authorizationId: claims.authorizationId,
    policyVersion: claims.policyVersion,
    orgIdentity: claims.orgIdentity,
    orgGenesisFingerprint: claims.orgGenesisFingerprint.toLowerCase(),
    memberIdentity: claims.memberIdentity,
    memberGenesisFingerprint: claims.memberGenesisFingerprint.toLowerCase(),
    role: claims.role,
    scopes: [...claims.scopes],
    audience: claims.audience,
    issuedAt: claims.issuedAt,
    notBefore: claims.notBefore,
    expiresAt: claims.expiresAt,
    delegable: false,
    revocationHandle: claims.revocationHandle,
  }
  if (claims.orgHandle !== undefined) normalized.orgHandle = claims.orgHandle
  if (claims.memberHandle !== undefined) normalized.memberHandle = claims.memberHandle
  return normalized
}

function normalizeStatementClaims(claims: OrgSignedStatementClaims): OrgSignedStatementClaims {
  const normalized: OrgSignedStatementClaims = {
    version: 1,
    kind: 'org_signed_statement',
    statementId: claims.statementId,
    scope: claims.scope,
    audience: claims.audience,
    issuedAt: claims.issuedAt,
    statement: claims.statement,
    authorization: {
      ...normalizeAuthClaims(claims.authorization),
      orgSignature: {
        credentialId: claims.authorization.orgSignature.credentialId,
        algorithm: claims.authorization.orgSignature.algorithm,
        keyFingerprint: claims.authorization.orgSignature.keyFingerprint.toLowerCase(),
        signature: claims.authorization.orgSignature.signature,
      },
    },
  }
  if (claims.contentSha256 !== undefined) normalized.contentSha256 = claims.contentSha256.toLowerCase()
  return normalized
}

export function buildOrgMemberAuthCanonicalBytes(claims: OrgMemberAuthorizationClaims): Uint8Array<ArrayBuffer> {
  return utf8Encode(
    `${PROOF_ORG_MEMBER_AUTH_DOMAIN}\n${canonicalJson(normalizeAuthClaims(claims))}`,
  ) as Uint8Array<ArrayBuffer>
}

export function buildOrgStatementCanonicalBytes(claims: OrgSignedStatementClaims): Uint8Array<ArrayBuffer> {
  return utf8Encode(
    `${PROOF_ORG_STATEMENT_DOMAIN}\n${canonicalJson(normalizeStatementClaims(claims))}`,
  ) as Uint8Array<ArrayBuffer>
}

export function buildOrgAuditEventCanonicalBytes(claims: OrgAuditEventClaims): Uint8Array<ArrayBuffer> {
  return utf8Encode(`${PROOF_ORG_AUDIT_EVENT_DOMAIN}\n${canonicalJson(claims)}`) as Uint8Array<ArrayBuffer>
}

function isValidPqSig(sig: unknown): sig is OrgPqSignature {
  if (!sig || typeof sig !== 'object' || Array.isArray(sig)) return false
  const s = sig as Record<string, unknown>
  return (
    typeof s.credentialId === 'string' &&
    s.credentialId.trim().length > 0 &&
    s.credentialId.length <= 256 &&
    isAllowedPqAlgorithm(s.algorithm) &&
    typeof s.keyFingerprint === 'string' &&
    SHA384_HEX_RE.test(s.keyFingerprint) &&
    typeof s.signature === 'string' &&
    s.signature.length > 0 &&
    s.signature.length <= 16_384
  )
}

function validateAuthClaims(
  input: unknown,
): { ok: true; claims: OrgMemberAuthorizationClaims } | { ok: false; code: OrgVerificationErrorCode; message: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'Org member authorization must be an object' }
  }
  const c = input as Record<string, unknown>
  if (c.version !== 1 || c.kind !== 'org_member_authorization') {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'Unsupported org authorization version or kind' }
  }
  if (c.delegable !== false) {
    return { ok: false, code: 'ORG_REDELEGATION_FORBIDDEN', message: 'Org member authorizations MUST set delegable: false' }
  }
  if (typeof c.authorizationId !== 'string' || c.authorizationId.trim().length === 0 || c.authorizationId.length > 128) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'authorizationId must be a non-empty string' }
  }
  if (typeof c.policyVersion !== 'number' || !Number.isInteger(c.policyVersion) || c.policyVersion < 1) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'policyVersion must be an integer >= 1' }
  }
  if (typeof c.orgIdentity !== 'string' || !IDENTITY_URN_RE.test(c.orgIdentity)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'orgIdentity must be a valid URN' }
  }
  if (typeof c.orgGenesisFingerprint !== 'string' || !SHA384_HEX_RE.test(c.orgGenesisFingerprint)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'orgGenesisFingerprint must be 96-char SHA-384 hex' }
  }
  if (typeof c.memberIdentity !== 'string' || !IDENTITY_URN_RE.test(c.memberIdentity)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'memberIdentity must be a valid URN' }
  }
  if (typeof c.memberGenesisFingerprint !== 'string' || !SHA384_HEX_RE.test(c.memberGenesisFingerprint)) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'memberGenesisFingerprint must be 96-char SHA-384 hex' }
  }
  if (
    c.orgIdentity.toLowerCase() === c.memberIdentity.toLowerCase() ||
    c.orgGenesisFingerprint.toLowerCase() === c.memberGenesisFingerprint.toLowerCase()
  ) {
    return { ok: false, code: 'ORG_MEMBER_EQUALS_ORG', message: 'Member identity must be distinct from org identity' }
  }
  if (!isAllowedOrgRole(c.role)) {
    return { ok: false, code: 'ORG_ROLE_FORBIDDEN', message: `Unsupported org role: ${String(c.role)}` }
  }
  if (!Array.isArray(c.scopes) || c.scopes.length === 0) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'scopes must be a non-empty array' }
  }
  const scopes: OrgSigningScope[] = []
  for (const sc of c.scopes) {
    if (!isAllowedOrgScope(sc)) {
      return { ok: false, code: 'ORG_SCOPE_FORBIDDEN', message: `Org scope "${String(sc)}" is not allowed` }
    }
    if (!isScopePermittedForOrgRole(c.role, sc)) {
      return {
        ok: false,
        code: 'ORG_SCOPE_EXCEEDS_ROLE',
        message: `Scope "${sc}" is not permitted for role "${c.role}"`,
      }
    }
    if (!scopes.includes(sc)) scopes.push(sc)
  }
  if (typeof c.audience !== 'string' || c.audience.trim().length === 0 || c.audience.length > 256) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'audience must be a non-empty string' }
  }
  if (
    typeof c.issuedAt !== 'number' ||
    !Number.isInteger(c.issuedAt) ||
    typeof c.notBefore !== 'number' ||
    !Number.isInteger(c.notBefore) ||
    typeof c.expiresAt !== 'number' ||
    !Number.isInteger(c.expiresAt) ||
    c.issuedAt <= 0 ||
    c.expiresAt <= c.notBefore
  ) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'Invalid issuedAt / notBefore / expiresAt timestamps' }
  }
  if (c.expiresAt - c.notBefore > MAX_ORG_AUTH_TTL_SECONDS) {
    return {
      ok: false,
      code: 'ORG_AUTH_TTL_EXCEEDED',
      message: `Org member authorization TTL exceeds hard cap of ${MAX_ORG_AUTH_TTL_SECONDS} seconds`,
    }
  }
  if (typeof c.revocationHandle !== 'string' || c.revocationHandle.trim().length === 0 || c.revocationHandle.length > 256) {
    return { ok: false, code: 'SCHEMA_INVALID', message: 'revocationHandle must be a non-empty string' }
  }

  return {
    ok: true,
    claims: normalizeAuthClaims({
      version: 1,
      kind: 'org_member_authorization',
      authorizationId: c.authorizationId,
      policyVersion: c.policyVersion,
      orgIdentity: c.orgIdentity,
      orgHandle: typeof c.orgHandle === 'string' ? c.orgHandle : undefined,
      orgGenesisFingerprint: c.orgGenesisFingerprint,
      memberIdentity: c.memberIdentity,
      memberHandle: typeof c.memberHandle === 'string' ? c.memberHandle : undefined,
      memberGenesisFingerprint: c.memberGenesisFingerprint,
      role: c.role,
      scopes,
      audience: c.audience,
      issuedAt: c.issuedAt,
      notBefore: c.notBefore,
      expiresAt: c.expiresAt,
      delegable: false,
      revocationHandle: c.revocationHandle,
    }),
  }
}

function parseIsoSec(iso: string | null | undefined): number | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null
}

async function verifyEntityPqSig(params: {
  sig: OrgPqSignature
  expectedUrn: string
  expectedGenesisFp?: string
  canonicalBytes: Uint8Array<ArrayBuffer>
  domain: string
  issuedAt: number
  manifest?: PublicKeyManifestV1
  pinnedPqKeys?: PinnedPqKey[]
  role: 'org' | 'member'
}): Promise<{ ok: true } | { ok: false; code: OrgVerificationErrorCode; message: string }> {
  const { sig, expectedUrn, expectedGenesisFp, canonicalBytes, domain, issuedAt, manifest, pinnedPqKeys, role } = params
  let pubKeyBase64Url: string | null = null

  if (manifest) {
    if (
      !manifest.identity ||
      typeof manifest.identity.urn !== 'string' ||
      typeof manifest.identity.genesisFingerprint !== 'string' ||
      !Array.isArray(manifest.credentials)
    ) {
      return {
        ok: false,
        code: role === 'org' ? 'ORG_MANIFEST_MISMATCH' : 'MEMBER_MANIFEST_MISMATCH',
        message: `${role} manifest is malformed`,
      }
    }
    if (manifest.identity.urn.toLowerCase() !== expectedUrn.toLowerCase()) {
      return {
        ok: false,
        code: role === 'org' ? 'ORG_MANIFEST_MISMATCH' : 'MEMBER_MANIFEST_MISMATCH',
        message: `${role} manifest URN mismatch`,
      }
    }
    if (expectedGenesisFp && manifest.identity.genesisFingerprint.toLowerCase() !== expectedGenesisFp.toLowerCase()) {
      return {
        ok: false,
        code: role === 'org' ? 'ORG_MANIFEST_MISMATCH' : 'MEMBER_MANIFEST_MISMATCH',
        message: `${role} manifest genesis fingerprint mismatch`,
      }
    }
    const cred = manifest.credentials.find((c) => c.id === sig.credentialId || c.reference === sig.credentialId)
    if (!cred) {
      return {
        ok: false,
        code: role === 'org' ? 'ORG_CREDENTIAL_NOT_FOUND' : 'MEMBER_CREDENTIAL_NOT_FOUND',
        message: `${role} credential ${sig.credentialId} not found in manifest`,
      }
    }
    if (cred.algorithm !== sig.algorithm || !cred.publicKeyRaw) {
      return {
        ok: false,
        code: role === 'org' ? 'ORG_SIGNATURE_INVALID' : 'MEMBER_SIGNATURE_INVALID',
        message: `${role} credential algorithm or public key mismatch`,
      }
    }
    if (!constantTimeEqual(utf8Encode(cred.keyFingerprint.toLowerCase()), utf8Encode(sig.keyFingerprint.toLowerCase()))) {
      return {
        ok: false,
        code: role === 'org' ? 'ORG_SIGNATURE_INVALID' : 'MEMBER_SIGNATURE_INVALID',
        message: `${role} key fingerprint mismatch`,
      }
    }
    if (cred.status === 'revoked' || cred.revokedAt) {
      const revSec = parseIsoSec(cred.revokedAt)
      if (revSec === null || revSec <= issuedAt) {
        return {
          ok: false,
          code: role === 'org' ? 'ORG_CREDENTIAL_REVOKED' : 'MEMBER_CREDENTIAL_REVOKED',
          message: `${role} credential was revoked on or before issue time`,
        }
      }
    }
    pubKeyBase64Url = cred.publicKeyRaw
  } else if (pinnedPqKeys && pinnedPqKeys.length > 0) {
    const pinned = pinnedPqKeys.find(
      (k) =>
        k.algorithm === sig.algorithm &&
        (!k.credentialId || k.credentialId === sig.credentialId) &&
        (!k.keyFingerprint || k.keyFingerprint.toLowerCase() === sig.keyFingerprint.toLowerCase()),
    )
    if (!pinned) {
      return {
        ok: false,
        code: role === 'org' ? 'ORG_CREDENTIAL_NOT_FOUND' : 'MEMBER_CREDENTIAL_NOT_FOUND',
        message: `No matching pinned PQ key for ${role}`,
      }
    }
    pubKeyBase64Url = pinned.publicKeyRaw
  } else {
    return {
      ok: false,
      code: 'TRUST_ANCHOR_REQUIRED',
      message: `Provide ${role}Manifest or ${role}PinnedPqKeys for offline verification`,
    }
  }

  let derivedFp: string
  try {
    derivedFp = await computePqKeyFingerprint(sig.algorithm, pubKeyBase64Url)
  } catch {
    return {
      ok: false,
      code: role === 'org' ? 'ORG_SIGNATURE_INVALID' : 'MEMBER_SIGNATURE_INVALID',
      message: `Malformed or wrong-length ${role} PQ public key`,
    }
  }
  if (!constantTimeEqual(utf8Encode(derivedFp), utf8Encode(sig.keyFingerprint.toLowerCase()))) {
    return {
      ok: false,
      code: role === 'org' ? 'ORG_SIGNATURE_INVALID' : 'MEMBER_SIGNATURE_INVALID',
      message: `Derived ${role} key fingerprint mismatch`,
    }
  }

  let sigBytes: Uint8Array
  let pubKeyBytes: Uint8Array
  try {
    sigBytes = base64UrlToBytes(sig.signature)
    pubKeyBytes = base64UrlToBytes(pubKeyBase64Url)
  } catch {
    return {
      ok: false,
      code: role === 'org' ? 'ORG_SIGNATURE_INVALID' : 'MEMBER_SIGNATURE_INVALID',
      message: `Malformed base64url signature or public key for ${role}`,
    }
  }

  const ok = await verifyPqBytes(sig.algorithm, sigBytes, canonicalBytes, pubKeyBytes, domain)
  if (!ok) {
    return {
      ok: false,
      code: role === 'org' ? 'ORG_SIGNATURE_INVALID' : 'MEMBER_SIGNATURE_INVALID',
      message: `${role} PQ signature verification failed`,
    }
  }
  return { ok: true }
}

export async function signOrgMemberAuthorization(
  claims: OrgMemberAuthorizationClaims,
  orgSigner: {
    credentialId: string
    algorithm: AllowedPqAlgorithm
    publicKeyBase64Url: string
    secretKey: Uint8Array
  },
): Promise<OrgMemberAuthorization> {
  const val = validateAuthClaims(claims)
  if (!val.ok) throw new Error(`${val.code}: ${val.message}`)
  if (!isAllowedPqAlgorithm(orgSigner.algorithm)) {
    throw new Error(`Unsupported PQ algorithm: ${String(orgSigner.algorithm)}`)
  }
  const canonicalBytes = buildOrgMemberAuthCanonicalBytes(val.claims)
  const keyFingerprint = await computePqKeyFingerprint(orgSigner.algorithm, orgSigner.publicKeyBase64Url)
  const sigBytes = await signPqBytes(orgSigner.algorithm, canonicalBytes, orgSigner.secretKey, PROOF_ORG_MEMBER_AUTH_DOMAIN)
  return {
    ...val.claims,
    orgSignature: {
      credentialId: orgSigner.credentialId,
      algorithm: orgSigner.algorithm,
      keyFingerprint,
      signature: bytesToBase64Url(sigBytes),
    },
  }
}

export async function signOrgStatement(
  claims: OrgSignedStatementClaims,
  memberSigner: {
    credentialId: string
    algorithm: AllowedPqAlgorithm
    publicKeyBase64Url: string
    secretKey: Uint8Array
  },
): Promise<OrgSignedStatement> {
  const authVal = validateAuthClaims(claims.authorization)
  if (!authVal.ok) throw new Error(`${authVal.code}: ${authVal.message}`)
  if (!isValidPqSig(claims.authorization.orgSignature)) {
    throw new Error('SCHEMA_INVALID: authorization missing valid orgSignature')
  }
  if (!isAllowedOrgScope(claims.scope)) {
    throw new Error(`ORG_SCOPE_FORBIDDEN: ${String(claims.scope)}`)
  }
  if (!isScopePermittedForOrgRole(authVal.claims.role, claims.scope)) {
    throw new Error(`ORG_SCOPE_EXCEEDS_ROLE: scope ${claims.scope} not allowed for role ${authVal.claims.role}`)
  }
  if (!authVal.claims.scopes.includes(claims.scope)) {
    throw new Error(`STATEMENT_SCOPE_NOT_GRANTED: scope ${claims.scope} was not granted in authorization`)
  }
  if (claims.contentSha256 !== undefined && !SHA256_HEX_RE.test(claims.contentSha256)) {
    throw new Error('SCHEMA_INVALID: contentSha256 must be 64-char SHA-256 hex')
  }
  const normalized = normalizeStatementClaims(claims)
  const canonicalBytes = buildOrgStatementCanonicalBytes(normalized)
  const keyFingerprint = await computePqKeyFingerprint(memberSigner.algorithm, memberSigner.publicKeyBase64Url)
  const sigBytes = await signPqBytes(memberSigner.algorithm, canonicalBytes, memberSigner.secretKey, PROOF_ORG_STATEMENT_DOMAIN)
  return {
    ...normalized,
    memberSignature: {
      credentialId: memberSigner.credentialId,
      algorithm: memberSigner.algorithm,
      keyFingerprint,
      signature: bytesToBase64Url(sigBytes),
    },
  }
}

export async function signOrgAuditEvent(
  claims: OrgAuditEventClaims,
  actorSigner: {
    credentialId: string
    algorithm: AllowedPqAlgorithm
    publicKeyBase64Url: string
    secretKey: Uint8Array
  },
): Promise<OrgAuditEvent> {
  if (claims.version !== 1 || claims.kind !== 'org_audit_event') {
    throw new Error('SCHEMA_INVALID: invalid org audit event version/kind')
  }
  if (!ALLOWED_AUDIT_TYPE_SET.has(claims.eventType)) {
    throw new Error(`SCHEMA_INVALID: unsupported org audit eventType ${String(claims.eventType)}`)
  }
  if (!Number.isInteger(claims.seq) || claims.seq < 1) {
    throw new Error('SCHEMA_INVALID: seq must be integer >= 1')
  }
  if (claims.seq === 1 && claims.prevEventHash !== null) {
    throw new Error('AUDIT_CHAIN_BROKEN: genesis audit event must have prevEventHash: null')
  }
  if (claims.seq > 1 && (!claims.prevEventHash || !SHA384_HEX_RE.test(claims.prevEventHash))) {
    throw new Error('AUDIT_CHAIN_BROKEN: non-genesis audit event must reference previous SHA-384 eventHash')
  }
  const canonicalBytes = buildOrgAuditEventCanonicalBytes(claims)
  const eventHash = await sha384Hex(canonicalBytes)
  const keyFingerprint = await computePqKeyFingerprint(actorSigner.algorithm, actorSigner.publicKeyBase64Url)
  const sigBytes = await signPqBytes(actorSigner.algorithm, canonicalBytes, actorSigner.secretKey, PROOF_ORG_AUDIT_EVENT_DOMAIN)
  return {
    ...claims,
    eventHash,
    actorSignature: {
      credentialId: actorSigner.credentialId,
      algorithm: actorSigner.algorithm,
      keyFingerprint,
      signature: bytesToBase64Url(sigBytes),
    },
  }
}

function makeFail(
  code: OrgVerificationErrorCode,
  message: string,
  partial?: Partial<OrgStatementVerificationResult>,
): OrgStatementVerificationResult {
  return {
    valid: false,
    actorType: 'org_member',
    canImpersonateOrgRoot: false,
    canAuthorizePersonalIdentity: false,
    errorCode: code,
    errorMessage: message,
    headline: `Org statement invalid (${code})`,
    authorizationHash: null,
    orgIdentity: null,
    memberIdentity: null,
    role: null,
    scope: null,
    audience: null,
    authorizationId: null,
    ...partial,
  }
}

export async function verifyOrgStatement(
  statement: unknown,
  options: VerifyOrgStatementOptions,
): Promise<OrgStatementVerificationResult> {
  if (!statement || typeof statement !== 'object' || Array.isArray(statement)) {
    return makeFail('SCHEMA_INVALID', 'Org statement must be an object')
  }
  const s = statement as Record<string, unknown>
  if (s.version !== 1 || s.kind !== 'org_signed_statement') {
    return makeFail('SCHEMA_INVALID', 'Unsupported org statement version or kind')
  }
  if (typeof s.statementId !== 'string' || s.statementId.trim().length === 0 || s.statementId.length > 128) {
    return makeFail('SCHEMA_INVALID', 'statementId must be a non-empty string')
  }
  if (typeof s.statement !== 'string' || s.statement.trim().length === 0 || s.statement.length > 2_000) {
    return makeFail('SCHEMA_INVALID', 'statement must be a non-empty string (<= 2000 chars)')
  }
  if (typeof s.audience !== 'string' || s.audience.trim().length === 0 || s.audience.length > 256) {
    return makeFail('SCHEMA_INVALID', 'audience must be a non-empty string')
  }
  if (typeof s.issuedAt !== 'number' || !Number.isInteger(s.issuedAt) || s.issuedAt <= 0) {
    return makeFail('SCHEMA_INVALID', 'issuedAt must be a positive integer')
  }
  if (s.contentSha256 !== undefined && (typeof s.contentSha256 !== 'string' || !SHA256_HEX_RE.test(s.contentSha256))) {
    return makeFail('SCHEMA_INVALID', 'contentSha256 must be 64-char SHA-256 hex')
  }
  if (!isValidPqSig(s.memberSignature)) {
    return makeFail('SCHEMA_INVALID', 'Invalid or missing memberSignature')
  }

  const authRaw = s.authorization as Record<string, unknown> | undefined
  const authVal = validateAuthClaims(authRaw)
  if (!authVal.ok) {
    return makeFail(authVal.code, authVal.message)
  }
  if (!authRaw || !isValidPqSig(authRaw.orgSignature)) {
    return makeFail('SCHEMA_INVALID', 'Authorization missing valid orgSignature')
  }

  const authClaims = authVal.claims
  const authCanonical = buildOrgMemberAuthCanonicalBytes(authClaims)
  const authorizationHash = await sha384Hex(authCanonical)

  const baseMeta = {
    authorizationHash,
    orgIdentity: authClaims.orgIdentity,
    memberIdentity: authClaims.memberIdentity,
    role: authClaims.role,
    scope: isAllowedOrgScope(s.scope) ? s.scope : null,
    audience: s.audience,
    authorizationId: authClaims.authorizationId,
  }

  if (!isAllowedOrgScope(s.scope)) {
    return makeFail('ORG_SCOPE_FORBIDDEN', `Unsupported org scope "${String(s.scope)}"`, baseMeta)
  }
  if (!isScopePermittedForOrgRole(authClaims.role, s.scope)) {
    return makeFail('ORG_SCOPE_EXCEEDS_ROLE', `Scope "${s.scope}" exceeds role "${authClaims.role}"`, baseMeta)
  }
  if (!authClaims.scopes.includes(s.scope)) {
    return makeFail('STATEMENT_SCOPE_NOT_GRANTED', `Scope "${s.scope}" not granted by org authorization`, baseMeta)
  }
  if (s.audience !== authClaims.audience) {
    return makeFail('AUDIENCE_MISMATCH', 'Statement audience does not match authorization audience', baseMeta)
  }

  if (
    options.minPolicyVersion !== undefined &&
    (!Number.isInteger(options.minPolicyVersion) || authClaims.policyVersion < options.minPolicyVersion)
  ) {
    return makeFail('ORG_POLICY_VERSION_STALE', 'Org authorization policyVersion is stale', baseMeta)
  }
  if (options.expectedOrgIdentity && authClaims.orgIdentity.toLowerCase() !== options.expectedOrgIdentity.toLowerCase()) {
    return makeFail('ORG_MISMATCH', 'Statement orgIdentity does not match expectedOrgIdentity', baseMeta)
  }
  if (options.expectedRole && authClaims.role !== options.expectedRole) {
    return makeFail('ROLE_MISMATCH', `Member role "${authClaims.role}" does not match expected "${options.expectedRole}"`, baseMeta)
  }
  if (options.expectedScope && s.scope !== options.expectedScope) {
    return makeFail('STATEMENT_SCOPE_NOT_GRANTED', `Statement scope "${s.scope}" does not match expected "${options.expectedScope}"`, baseMeta)
  }
  if (options.expectedAudience && s.audience !== options.expectedAudience) {
    return makeFail('AUDIENCE_MISMATCH', 'Statement audience does not match expectedAudience', baseMeta)
  }
  if (options.expectedContentSha256) {
    const actual = typeof s.contentSha256 === 'string' ? s.contentSha256.toLowerCase() : null
    if (!actual || actual !== options.expectedContentSha256.toLowerCase()) {
      return makeFail('CONTENT_HASH_MISMATCH', 'Statement contentSha256 missing or mismatched', baseMeta)
    }
  }

  if (options.revokedAuthorizationIds) {
    const revSet = new Set(options.revokedAuthorizationIds)
    if (revSet.has(authClaims.authorizationId) || revSet.has(authClaims.revocationHandle)) {
      return makeFail('ORG_AUTH_REVOKED', 'Org member authorization has been revoked', baseMeta)
    }
  }

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000)
  const skew = options.clockSkewSeconds ?? 60
  if (!Number.isFinite(now) || !Number.isFinite(skew) || skew < 0) {
    return makeFail(
      'SCHEMA_INVALID',
      'nowSeconds must be finite and clockSkewSeconds must be a non-negative finite number',
      baseMeta,
    )
  }
  if (now + skew < authClaims.notBefore) {
    return makeFail('ORG_AUTH_NOT_YET_VALID', 'Org member authorization is not yet valid', baseMeta)
  }
  if (now - skew >= authClaims.expiresAt) {
    return makeFail('ORG_AUTH_EXPIRED', 'Org member authorization has expired', baseMeta)
  }
  if (s.issuedAt < authClaims.notBefore - skew || s.issuedAt > authClaims.expiresAt + skew) {
    return makeFail('STATEMENT_OUTSIDE_AUTH_WINDOW', 'Statement issuedAt falls outside authorization window', baseMeta)
  }

  // 1. Verify org signature over member authorization
  const orgCheck = await verifyEntityPqSig({
    sig: authRaw.orgSignature,
    expectedUrn: authClaims.orgIdentity,
    expectedGenesisFp: authClaims.orgGenesisFingerprint,
    canonicalBytes: authCanonical,
    domain: PROOF_ORG_MEMBER_AUTH_DOMAIN,
    issuedAt: authClaims.issuedAt,
    manifest: options.orgManifest,
    pinnedPqKeys: options.orgPinnedPqKeys,
    role: 'org',
  })
  if (!orgCheck.ok) {
    return makeFail(orgCheck.code, orgCheck.message, baseMeta)
  }

  // 2. Verify member signature over statement
  const stmtClaims: OrgSignedStatementClaims = {
    version: 1,
    kind: 'org_signed_statement',
    statementId: s.statementId,
    scope: s.scope,
    audience: s.audience,
    issuedAt: s.issuedAt,
    statement: s.statement,
    ...(typeof s.contentSha256 === 'string' ? { contentSha256: s.contentSha256 } : {}),
    authorization: {
      ...authClaims,
      orgSignature: authRaw.orgSignature,
    },
  }
  const stmtCanonical = buildOrgStatementCanonicalBytes(stmtClaims)
  const memberCheck = await verifyEntityPqSig({
    sig: s.memberSignature,
    expectedUrn: authClaims.memberIdentity,
    expectedGenesisFp: authClaims.memberGenesisFingerprint,
    canonicalBytes: stmtCanonical,
    domain: PROOF_ORG_STATEMENT_DOMAIN,
    issuedAt: s.issuedAt,
    manifest: options.memberManifest,
    pinnedPqKeys: options.memberPinnedPqKeys,
    role: 'member',
  })
  if (!memberCheck.ok) {
    return makeFail(memberCheck.code, memberCheck.message, baseMeta)
  }

  const orgDisplay = authClaims.orgHandle ? `@${authClaims.orgHandle}` : authClaims.orgIdentity
  const memberDisplay = authClaims.memberHandle ? `@${authClaims.memberHandle}` : authClaims.memberIdentity
  return {
    valid: true,
    actorType: 'org_member',
    canImpersonateOrgRoot: false,
    canAuthorizePersonalIdentity: false,
    errorCode: null,
    errorMessage: null,
    headline: `Verified org statement (${s.scope}): ${memberDisplay} (${authClaims.role}) acting for ${orgDisplay}`,
    ...baseMeta,
  }
}

export async function verifyOrgAuditTrail(
  events: OrgAuditEvent[],
  options: {
    orgIdentity: string
    actorManifests: Record<string, PublicKeyManifestV1> | Map<string, PublicKeyManifestV1>
  },
): Promise<OrgAuditTrailVerificationResult> {
  if (!Array.isArray(events)) {
    return {
      valid: false,
      eventCount: 0,
      headHash: null,
      failedAtSeq: 1,
      errorCode: 'SCHEMA_INVALID',
      errorMessage: 'Audit events must be an array',
    }
  }
  if (events.length === 0) {
    return {
      valid: true,
      eventCount: 0,
      headHash: null,
      failedAtSeq: null,
      errorCode: null,
      errorMessage: null,
    }
  }

  let expectedPrevHash: string | null = null
  for (let i = 0; i < events.length; i++) {
    const ev = events[i] as unknown as Record<string, unknown> | null | undefined
    const expectedSeq = i + 1
    if (
      !ev ||
      typeof ev !== 'object' ||
      Array.isArray(ev) ||
      ev.version !== 1 ||
      ev.kind !== 'org_audit_event' ||
      ev.seq !== expectedSeq ||
      typeof ev.orgIdentity !== 'string' ||
      ev.orgIdentity.toLowerCase() !== options.orgIdentity.toLowerCase() ||
      typeof ev.eventType !== 'string' ||
      !ALLOWED_AUDIT_TYPE_SET.has(ev.eventType) ||
      typeof ev.actorIdentity !== 'string' ||
      !IDENTITY_URN_RE.test(ev.actorIdentity) ||
      typeof ev.occurredAt !== 'number' ||
      !Number.isInteger(ev.occurredAt) ||
      ev.occurredAt <= 0 ||
      !ev.payload ||
      typeof ev.payload !== 'object' ||
      Array.isArray(ev.payload) ||
      typeof ev.eventHash !== 'string' ||
      !SHA384_HEX_RE.test(ev.eventHash) ||
      !isValidPqSig(ev.actorSignature)
    ) {
      return {
        valid: false,
        eventCount: i,
        headHash: expectedPrevHash,
        failedAtSeq: expectedSeq,
        errorCode: 'AUDIT_CHAIN_BROKEN',
        errorMessage: `Audit event at index ${i} failed schema, sequence, orgIdentity, or eventType check`,
      }
    }
    if (ev.prevEventHash !== expectedPrevHash) {
      return {
        valid: false,
        eventCount: i,
        headHash: expectedPrevHash,
        failedAtSeq: expectedSeq,
        errorCode: 'AUDIT_CHAIN_BROKEN',
        errorMessage: `Audit chain prevEventHash mismatch at seq ${expectedSeq}`,
      }
    }

    const claims: OrgAuditEventClaims = {
      version: 1,
      kind: 'org_audit_event',
      orgIdentity: ev.orgIdentity,
      seq: ev.seq,
      eventType: ev.eventType as OrgAuditEventType,
      actorIdentity: ev.actorIdentity,
      payload: ev.payload as Record<string, unknown>,
      prevEventHash: ev.prevEventHash as string | null,
      occurredAt: ev.occurredAt,
    }
    const canonicalBytes = buildOrgAuditEventCanonicalBytes(claims)
    const computedHash = await sha384Hex(canonicalBytes)
    if (!constantTimeEqual(utf8Encode(computedHash), utf8Encode(ev.eventHash.toLowerCase()))) {
      return {
        valid: false,
        eventCount: i,
        headHash: expectedPrevHash,
        failedAtSeq: expectedSeq,
        errorCode: 'AUDIT_CHAIN_BROKEN',
        errorMessage: `Audit eventHash mismatch at seq ${expectedSeq}`,
      }
    }

    const actorLower = ev.actorIdentity.toLowerCase()
    const manifests = options.actorManifests
    let actorManifest: PublicKeyManifestV1 | undefined
    if (manifests instanceof Map) {
      actorManifest = manifests.get(ev.actorIdentity) ?? manifests.get(actorLower)
    } else if (manifests && typeof manifests === 'object') {
      if (Object.prototype.hasOwnProperty.call(manifests, ev.actorIdentity)) {
        actorManifest = manifests[ev.actorIdentity]
      } else if (Object.prototype.hasOwnProperty.call(manifests, actorLower)) {
        actorManifest = manifests[actorLower]
      } else {
        actorManifest = Object.entries(manifests).find(([k]) => k.toLowerCase() === actorLower)?.[1]
      }
    }

    const sigCheck = await verifyEntityPqSig({
      sig: ev.actorSignature,
      expectedUrn: ev.actorIdentity,
      canonicalBytes,
      domain: PROOF_ORG_AUDIT_EVENT_DOMAIN,
      issuedAt: ev.occurredAt,
      manifest: actorManifest,
      role: 'org',
    })
    if (!sigCheck.ok) {
      return {
        valid: false,
        eventCount: i,
        headHash: expectedPrevHash,
        failedAtSeq: expectedSeq,
        errorCode: sigCheck.code,
        errorMessage: `Audit event signature invalid at seq ${expectedSeq}: ${sigCheck.message}`,
      }
    }
    expectedPrevHash = computedHash
  }

  return {
    valid: true,
    eventCount: events.length,
    headHash: expectedPrevHash,
    failedAtSeq: null,
    errorCode: null,
    errorMessage: null,
  }
}
