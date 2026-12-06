/**
 * Virvi Proof Phase 2 — Cryptographically Scoped AI Agent Delegation (LIV-274).
 *
 * Security invariants enforced offline without trusting any remote server:
 * 1. Domain separation: grants (`virvi-proof:agent-delegation-grant:v1`) and statements
 *    (`virvi-proof:agent-statement:v1`) use distinct domains and `kind` tags and can NEVER
 *    be accepted as human identity proofs by `verifyProof()`.
 * 2. Strict scope allowlist: delegated agents can NEVER be granted or escalate to
 *    human identity verification, credential management, security policy, or recovery scopes.
 * 3. Non-delegable: `delegable` MUST be literal `false`; sub-delegation is impossible.
 * 4. Key separation: the delegate key MUST be distinct from the authorizing human key.
 * 5. Bounded lifetime & explicit revocation handle: max TTL 90 days; revoked grants fail closed.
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

export const PROOF_DELEGATION_GRANT_DOMAIN = 'virvi-proof:agent-delegation-grant:v1'
export const PROOF_DELEGATION_STATEMENT_DOMAIN = 'virvi-proof:agent-statement:v1'
export const MAX_DELEGATION_TTL_SECONDS = 90 * 86_400 // 90 days hard cap

export const ALLOWED_AGENT_DELEGATION_SCOPES = [
  'agent:statement',
  'agent:scene-assist',
  'agent:event-announce',
  'agent:content-draft',
] as const

export type AgentDelegationScope = (typeof ALLOWED_AGENT_DELEGATION_SCOPES)[number]
export type AgentDelegateAlgorithm = 'Ed25519' | AllowedPqAlgorithm

const ALLOWED_SCOPE_SET = new Set<string>(ALLOWED_AGENT_DELEGATION_SCOPES)
const IDENTITY_URN_RE = /^urn:virvi:identity:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHA384_HEX_RE = /^[0-9a-f]{96}$/i
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i

export interface AgentDelegationGrantClaims {
  version: 1
  kind: 'agent_delegation_grant'
  delegationId: string
  issuerIdentity: string
  issuerHandle?: string
  delegateLabel: string
  delegateAlgorithm: AgentDelegateAlgorithm
  delegatePublicKey: string
  delegateKeyFingerprint: string
  scopes: AgentDelegationScope[]
  audience: string
  issuedAt: number
  notBefore: number
  expiresAt: number
  delegable: false
  revocationHandle: string
}

export interface AgentDelegationGrant extends AgentDelegationGrantClaims {
  issuerSignature: {
    credentialId: string
    algorithm: AllowedPqAlgorithm
    keyFingerprint: string
    signature: string
  }
}

export interface AgentDelegatedStatementClaims {
  version: 1
  kind: 'agent_delegated_statement'
  statementId: string
  scope: AgentDelegationScope
  audience: string
  issuedAt: number
  statement: string
  contentSha256?: string
  grant: AgentDelegationGrant
}

export interface AgentDelegatedStatement extends AgentDelegatedStatementClaims {
  delegateSignature: string
}

export type DelegationErrorCode =
  | 'SCHEMA_INVALID'
  | 'DELEGATION_SCOPE_FORBIDDEN'
  | 'DELEGATION_REDELEGATION_FORBIDDEN'
  | 'DELEGATION_TTL_EXCEEDED'
  | 'DELEGATION_REVOKED'
  | 'DELEGATION_EXPIRED'
  | 'DELEGATION_NOT_YET_VALID'
  | 'DELEGATE_KEY_EQUALS_ISSUER'
  | 'TRUST_ANCHOR_REQUIRED'
  | 'ISSUER_CREDENTIAL_NOT_FOUND'
  | 'ISSUER_CREDENTIAL_REVOKED'
  | 'ISSUER_SIGNATURE_INVALID'
  | 'STATEMENT_SCOPE_NOT_GRANTED'
  | 'AUDIENCE_MISMATCH'
  | 'STATEMENT_OUTSIDE_GRANT_WINDOW'
  | 'DELEGATE_SIGNATURE_INVALID'

export interface VerifyDelegationOptions {
  manifest?: PublicKeyManifestV1
  pinnedPqKeys?: PinnedPqKey[]
  expectedIssuerIdentity?: string
  expectedAudience?: string
  expectedScope?: AgentDelegationScope
  revokedDelegationIds?: Iterable<string>
  nowSeconds?: number
  clockSkewSeconds?: number
}

export interface DelegationGrantVerificationResult {
  valid: boolean
  errorCode: DelegationErrorCode | null
  errorMessage: string | null
  grantHash: string | null
}

export interface AgentStatementVerificationResult {
  valid: boolean
  /** Always `'delegated_agent'` — never `'human'`. */
  actorType: 'delegated_agent'
  /** Explicitly false: delegated agent statements can never prove human identity. */
  canAuthorizeHumanIdentity: false
  /** Explicitly false: delegated agents can never modify credentials, policy, or recovery. */
  canManageCredentials: false
  errorCode: DelegationErrorCode | null
  errorMessage: string | null
  headline: string
  issuerIdentity: string | null
  delegateLabel: string | null
  scope: AgentDelegationScope | null
  audience: string | null
  delegationId: string | null
  grantHash: string | null
}

export function isAllowedAgentScope(value: unknown): value is AgentDelegationScope {
  return typeof value === 'string' && ALLOWED_SCOPE_SET.has(value)
}

export async function computeDelegateKeyFingerprint(
  algorithm: AgentDelegateAlgorithm,
  publicKeyBase64Url: string,
): Promise<string> {
  if (isAllowedPqAlgorithm(algorithm)) {
    return computePqKeyFingerprint(algorithm, publicKeyBase64Url)
  }
  const bytes = base64UrlToBytes(publicKeyBase64Url)
  if (bytes.byteLength !== 32) {
    throw new Error('Ed25519 public key must be exactly 32 bytes')
  }
  return sha384Hex(bytes)
}

export function buildDelegationGrantCanonicalBytes(claims: AgentDelegationGrantClaims): Uint8Array<ArrayBuffer> {
  const payload = canonicalJson({
    domain: PROOF_DELEGATION_GRANT_DOMAIN,
    version: claims.version,
    kind: claims.kind,
    delegationId: claims.delegationId,
    issuerIdentity: claims.issuerIdentity,
    issuerHandle: claims.issuerHandle ?? null,
    delegateLabel: claims.delegateLabel,
    delegateAlgorithm: claims.delegateAlgorithm,
    delegatePublicKey: claims.delegatePublicKey,
    delegateKeyFingerprint: claims.delegateKeyFingerprint.toLowerCase(),
    scopes: [...claims.scopes].sort(),
    audience: claims.audience,
    issuedAt: claims.issuedAt,
    notBefore: claims.notBefore,
    expiresAt: claims.expiresAt,
    delegable: claims.delegable,
    revocationHandle: claims.revocationHandle,
  })
  return utf8Encode(payload)
}

export async function buildDelegatedStatementCanonicalBytes(
  claims: AgentDelegatedStatementClaims,
  grantHash: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const payload = canonicalJson({
    domain: PROOF_DELEGATION_STATEMENT_DOMAIN,
    version: claims.version,
    kind: claims.kind,
    statementId: claims.statementId,
    delegationId: claims.grant.delegationId,
    issuerIdentity: claims.grant.issuerIdentity,
    scope: claims.scope,
    audience: claims.audience,
    issuedAt: claims.issuedAt,
    statement: claims.statement,
    contentSha256: claims.contentSha256?.toLowerCase() ?? null,
    grantHash: grantHash.toLowerCase(),
  })
  return utf8Encode(payload)
}

/** Signs an `AgentDelegationGrant` using the human identity's primary FIPS 204 ML-DSA key. */
export async function signAgentDelegationGrant(
  claims: AgentDelegationGrantClaims,
  issuerPqKey: {
    credentialId: string
    algorithm: AllowedPqAlgorithm
    keyFingerprint: string
    secretKey: Uint8Array
  },
): Promise<AgentDelegationGrant> {
  if (claims.delegable !== false) {
    throw new Error('Agent delegation grants must have delegable: false')
  }
  if (!Array.isArray(claims.scopes) || claims.scopes.length === 0 || !claims.scopes.every(isAllowedAgentScope)) {
    throw new Error('Agent delegation grant contains forbidden or empty scopes')
  }
  if (claims.delegateKeyFingerprint.toLowerCase() === issuerPqKey.keyFingerprint.toLowerCase()) {
    throw new Error('Delegate key must be distinct from the human issuer key')
  }
  const bytes = buildDelegationGrantCanonicalBytes(claims)
  const sig = signPqBytes(issuerPqKey.algorithm, bytes, issuerPqKey.secretKey, PROOF_DELEGATION_GRANT_DOMAIN)
  return {
    ...claims,
    issuerSignature: {
      credentialId: issuerPqKey.credentialId,
      algorithm: issuerPqKey.algorithm,
      keyFingerprint: issuerPqKey.keyFingerprint.toLowerCase(),
      signature: bytesToBase64Url(sig),
    },
  }
}

async function verifyEd25519Raw(
  publicKeyBase64Url: string,
  message: Uint8Array<ArrayBuffer>,
  signatureBase64Url: string,
): Promise<boolean> {
  try {
    const rawPub = base64UrlToBytes(publicKeyBase64Url)
    if (rawPub.byteLength !== 32) return false
    const sigBytes = base64UrlToBytes(signatureBase64Url)
    if (sigBytes.byteLength !== 64) return false
    const key = await globalThis.crypto.subtle.importKey('raw', rawPub, { name: 'Ed25519' }, false, ['verify'])
    return await globalThis.crypto.subtle.verify({ name: 'Ed25519' }, key, sigBytes, message)
  } catch {
    return false
  }
}

/** Signs an `AgentDelegatedStatement` with the delegate agent's own Ed25519 or ML-DSA private key. */
export async function signAgentDelegatedStatement(
  claims: AgentDelegatedStatementClaims,
  delegateSigner:
    | { algorithm: AllowedPqAlgorithm; secretKey: Uint8Array }
    | { algorithm: 'Ed25519'; privateKey: CryptoKey },
): Promise<AgentDelegatedStatement> {
  const grantBytes = buildDelegationGrantCanonicalBytes(claims.grant)
  const grantHash = await sha384Hex(grantBytes)
  const stmtBytes = await buildDelegatedStatementCanonicalBytes(claims, grantHash)

  let delegateSignature: string
  if (delegateSigner.algorithm === 'Ed25519') {
    const sigBuf = await globalThis.crypto.subtle.sign({ name: 'Ed25519' }, delegateSigner.privateKey, stmtBytes)
    delegateSignature = bytesToBase64Url(new Uint8Array(sigBuf))
  } else {
    const sig = signPqBytes(
      delegateSigner.algorithm,
      stmtBytes,
      delegateSigner.secretKey,
      PROOF_DELEGATION_STATEMENT_DOMAIN,
    )
    delegateSignature = bytesToBase64Url(sig)
  }

  return {
    ...claims,
    delegateSignature,
  }
}

function failGrant(code: DelegationErrorCode, message: string): DelegationGrantVerificationResult {
  return { valid: false, errorCode: code, errorMessage: message, grantHash: null }
}

/** Verifies an `AgentDelegationGrant` 100% offline against a trusted manifest or pinned PQ key. */
export async function verifyAgentDelegationGrant(
  grant: AgentDelegationGrant,
  options: VerifyDelegationOptions,
): Promise<DelegationGrantVerificationResult> {
  if (!grant || typeof grant !== 'object' || grant.version !== 1 || grant.kind !== 'agent_delegation_grant') {
    return failGrant('SCHEMA_INVALID', 'Grant must be a v1 agent_delegation_grant object')
  }
  if (grant.delegable !== false) {
    return failGrant('DELEGATION_REDELEGATION_FORBIDDEN', 'Agent delegation grants must set delegable: false')
  }
  if (!grant.delegationId || typeof grant.delegationId !== 'string' || grant.delegationId.length > 128) {
    return failGrant('SCHEMA_INVALID', 'Valid delegationId is required')
  }
  if (!IDENTITY_URN_RE.test(grant.issuerIdentity)) {
    return failGrant('SCHEMA_INVALID', 'issuerIdentity must be a valid urn:virvi:identity:<uuid>')
  }
  if (
    options.expectedIssuerIdentity &&
    grant.issuerIdentity.toLowerCase() !== options.expectedIssuerIdentity.toLowerCase()
  ) {
    return failGrant('SCHEMA_INVALID', 'Grant issuerIdentity does not match expectedIssuerIdentity')
  }
  if (!grant.delegateLabel || typeof grant.delegateLabel !== 'string' || grant.delegateLabel.length > 120) {
    return failGrant('SCHEMA_INVALID', 'delegateLabel is required (<= 120 chars)')
  }
  if (!grant.audience || typeof grant.audience !== 'string' || grant.audience.length > 200) {
    return failGrant('SCHEMA_INVALID', 'audience is required')
  }
  if (!grant.revocationHandle || typeof grant.revocationHandle !== 'string' || grant.revocationHandle.length > 300) {
    return failGrant('SCHEMA_INVALID', 'revocationHandle is required')
  }
  if (!Array.isArray(grant.scopes) || grant.scopes.length === 0 || grant.scopes.length > ALLOWED_AGENT_DELEGATION_SCOPES.length) {
    return failGrant('DELEGATION_SCOPE_FORBIDDEN', 'Grant must list 1 or more explicitly allowed agent scopes')
  }
  for (const s of grant.scopes) {
    if (!isAllowedAgentScope(s)) {
      return failGrant(
        'DELEGATION_SCOPE_FORBIDDEN',
        `Scope "${String(s)}" is forbidden for delegated AI agents (cannot escalate to human identity, credential, or recovery scopes)`,
      )
    }
  }
  if (
    !Number.isInteger(grant.issuedAt) ||
    !Number.isInteger(grant.notBefore) ||
    !Number.isInteger(grant.expiresAt) ||
    grant.expiresAt <= grant.notBefore
  ) {
    return failGrant('SCHEMA_INVALID', 'Grant timestamps are invalid')
  }
  if (grant.expiresAt - grant.notBefore > MAX_DELEGATION_TTL_SECONDS) {
    return failGrant('DELEGATION_TTL_EXCEEDED', 'Agent delegation grant exceeds maximum 90-day lifetime')
  }
  if (grant.delegateAlgorithm !== 'Ed25519' && !isAllowedPqAlgorithm(grant.delegateAlgorithm)) {
    return failGrant('SCHEMA_INVALID', 'Unsupported delegateAlgorithm')
  }
  if (!SHA384_HEX_RE.test(grant.delegateKeyFingerprint)) {
    return failGrant('SCHEMA_INVALID', 'Invalid delegateKeyFingerprint')
  }
  try {
    const computedFp = await computeDelegateKeyFingerprint(grant.delegateAlgorithm, grant.delegatePublicKey)
    if (!constantTimeEqual(utf8Encode(computedFp), utf8Encode(grant.delegateKeyFingerprint.toLowerCase()))) {
      return failGrant('SCHEMA_INVALID', 'delegateKeyFingerprint does not match delegatePublicKey')
    }
  } catch {
    return failGrant('SCHEMA_INVALID', 'delegatePublicKey is not valid for delegateAlgorithm')
  }

  // Check explicit revocation list
  if (options.revokedDelegationIds) {
    for (const id of options.revokedDelegationIds) {
      if (id === grant.delegationId) {
        return failGrant('DELEGATION_REVOKED', `Delegation "${grant.delegationId}" has been revoked`)
      }
    }
  }

  // Check temporal window
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000)
  const skew = options.clockSkewSeconds ?? 30
  if (!Number.isFinite(now) || !Number.isFinite(skew) || skew < 0) {
    return failGrant('SCHEMA_INVALID', 'nowSeconds must be finite and clockSkewSeconds must be a non-negative finite number')
  }
  if (now + skew < grant.notBefore) {
    return failGrant('DELEGATION_NOT_YET_VALID', 'Agent delegation grant is not yet valid')
  }
  if (now - skew > grant.expiresAt) {
    return failGrant('DELEGATION_EXPIRED', 'Agent delegation grant has expired')
  }

  // Validate issuer signature & enforce key separation
  const sig = grant.issuerSignature
  if (
    !sig ||
    typeof sig.credentialId !== 'string' ||
    sig.credentialId.trim().length === 0 ||
    sig.credentialId.length > 256 ||
    !isAllowedPqAlgorithm(sig.algorithm) ||
    typeof sig.keyFingerprint !== 'string' ||
    !SHA384_HEX_RE.test(sig.keyFingerprint) ||
    typeof sig.signature !== 'string' ||
    sig.signature.length === 0 ||
    sig.signature.length > 16_384
  ) {
    return failGrant('ISSUER_SIGNATURE_INVALID', 'Grant issuerSignature must use FIPS 204 ML-DSA')
  }
  if (sig.keyFingerprint.toLowerCase() === grant.delegateKeyFingerprint.toLowerCase()) {
    return failGrant(
      'DELEGATE_KEY_EQUALS_ISSUER',
      'Delegated AI agent cannot reuse the human identity’s primary signing key',
    )
  }

  let trustedPubRaw: string | null = null
  if (options.manifest) {
    if (options.manifest.identity.urn.toLowerCase() !== grant.issuerIdentity.toLowerCase()) {
      return failGrant('ISSUER_CREDENTIAL_NOT_FOUND', 'Manifest identity does not match grant issuerIdentity')
    }
    const cred = options.manifest.credentials.find(
      (c) => c.reference === sig.credentialId || c.id === sig.credentialId,
    )
    if (!cred || !cred.publicKeyRaw || cred.algorithm !== sig.algorithm) {
      return failGrant('ISSUER_CREDENTIAL_NOT_FOUND', 'Authorizing issuer PQ credential not found in manifest')
    }
    if (cred.keyFingerprint.toLowerCase() !== sig.keyFingerprint.toLowerCase()) {
      return failGrant('ISSUER_SIGNATURE_INVALID', 'Issuer keyFingerprint mismatch with manifest')
    }
    if (cred.status === 'revoked' || cred.revokedAt) {
      return failGrant('ISSUER_CREDENTIAL_REVOKED', 'Authorizing issuer credential has been revoked')
    }
    trustedPubRaw = cred.publicKeyRaw
  } else if (options.pinnedPqKeys && options.pinnedPqKeys.length > 0) {
    const pinned = options.pinnedPqKeys.find(
      (k) =>
        k.identity.toLowerCase() === grant.issuerIdentity.toLowerCase() &&
        k.credentialId === sig.credentialId &&
        k.algorithm === sig.algorithm &&
        k.keyFingerprint.toLowerCase() === sig.keyFingerprint.toLowerCase(),
    )
    if (!pinned) {
      return failGrant('ISSUER_CREDENTIAL_NOT_FOUND', 'Authorizing issuer PQ key not found in pinnedPqKeys')
    }
    trustedPubRaw = pinned.publicKeyRaw
  } else {
    return failGrant('TRUST_ANCHOR_REQUIRED', 'Verification requires a trusted manifest or pinnedPqKeys')
  }

  const grantBytes = buildDelegationGrantCanonicalBytes(grant)
  let issuerSigValid = false
  try {
    const derivedIssuerFp = await computePqKeyFingerprint(sig.algorithm, trustedPubRaw)
    if (constantTimeEqual(utf8Encode(derivedIssuerFp), utf8Encode(sig.keyFingerprint.toLowerCase()))) {
      issuerSigValid = verifyPqBytes(
        sig.algorithm,
        base64UrlToBytes(sig.signature),
        grantBytes,
        base64UrlToBytes(trustedPubRaw),
        PROOF_DELEGATION_GRANT_DOMAIN,
      )
    }
  } catch {
    issuerSigValid = false
  }
  if (!issuerSigValid) {
    return failGrant('ISSUER_SIGNATURE_INVALID', 'Human issuer ML-DSA signature over delegation grant is invalid')
  }

  return {
    valid: true,
    errorCode: null,
    errorMessage: null,
    grantHash: await sha384Hex(grantBytes),
  }
}

function failStatement(
  code: DelegationErrorCode,
  message: string,
  stmt?: Partial<AgentDelegatedStatement>,
): AgentStatementVerificationResult {
  return {
    valid: false,
    actorType: 'delegated_agent',
    canAuthorizeHumanIdentity: false,
    canManageCredentials: false,
    errorCode: code,
    errorMessage: message,
    headline: `Invalid delegated AI agent statement (${code})`,
    issuerIdentity: stmt?.grant?.issuerIdentity ?? null,
    delegateLabel: stmt?.grant?.delegateLabel ?? null,
    scope: isAllowedAgentScope(stmt?.scope) ? stmt.scope : null,
    audience: typeof stmt?.audience === 'string' ? stmt.audience : null,
    delegationId: stmt?.grant?.delegationId ?? null,
    grantHash: null,
  }
}

/** Verifies a delegated AI agent statement 100% offline. Never interchangeable with human `verifyProof()`. */
export async function verifyAgentDelegatedStatement(
  stmt: AgentDelegatedStatement,
  options: VerifyDelegationOptions,
): Promise<AgentStatementVerificationResult> {
  if (!stmt || typeof stmt !== 'object' || stmt.version !== 1 || stmt.kind !== 'agent_delegated_statement') {
    return failStatement('SCHEMA_INVALID', 'Object must be a v1 agent_delegated_statement')
  }
  if (!stmt.statementId || typeof stmt.statementId !== 'string' || stmt.statementId.length > 128) {
    return failStatement('SCHEMA_INVALID', 'statementId is required', stmt)
  }
  if (typeof stmt.statement !== 'string' || stmt.statement.length === 0 || stmt.statement.length > 4096) {
    return failStatement('SCHEMA_INVALID', 'statement must be 1..4096 characters', stmt)
  }
  if (stmt.contentSha256 !== undefined && (typeof stmt.contentSha256 !== 'string' || !SHA256_HEX_RE.test(stmt.contentSha256))) {
    return failStatement('SCHEMA_INVALID', 'contentSha256 must be a 64-char hex SHA-256 digest', stmt)
  }
  if (!isAllowedAgentScope(stmt.scope)) {
    return failStatement(
      'DELEGATION_SCOPE_FORBIDDEN',
      `Statement scope "${String(stmt.scope)}" is forbidden for delegated AI agents`,
      stmt,
    )
  }

  // 1. Verify the embedded human-signed grant
  const grantCheck = await verifyAgentDelegationGrant(stmt.grant, options)
  if (!grantCheck.valid || !grantCheck.grantHash) {
    return failStatement(grantCheck.errorCode ?? 'SCHEMA_INVALID', grantCheck.errorMessage ?? 'Invalid grant', stmt)
  }

  // 2. Enforce scope subset & audience binding
  if (!stmt.grant.scopes.includes(stmt.scope)) {
    return failStatement(
      'STATEMENT_SCOPE_NOT_GRANTED',
      `Grant does not authorize scope "${stmt.scope}"`,
      stmt,
    )
  }
  if (options.expectedScope && stmt.scope !== options.expectedScope) {
    return failStatement('STATEMENT_SCOPE_NOT_GRANTED', `Expected scope "${options.expectedScope}"`, stmt)
  }
  if (stmt.audience !== stmt.grant.audience) {
    return failStatement('AUDIENCE_MISMATCH', 'Statement audience does not match grant audience', stmt)
  }
  if (options.expectedAudience && stmt.audience !== options.expectedAudience) {
    return failStatement('AUDIENCE_MISMATCH', 'Statement audience does not match expectedAudience', stmt)
  }

  // 3. Enforce statement issuedAt lies inside grant's validity window
  if (
    !Number.isInteger(stmt.issuedAt) ||
    stmt.issuedAt < stmt.grant.notBefore ||
    stmt.issuedAt > stmt.grant.expiresAt
  ) {
    return failStatement(
      'STATEMENT_OUTSIDE_GRANT_WINDOW',
      'Statement issuedAt falls outside the delegation grant validity window',
      stmt,
    )
  }

  // 4. Verify delegate agent's signature over canonical statement + grantHash
  if (typeof stmt.delegateSignature !== 'string' || stmt.delegateSignature.length === 0 || stmt.delegateSignature.length > 16_384) {
    return failStatement('DELEGATE_SIGNATURE_INVALID', 'Delegated AI agent signature is missing or oversized', stmt)
  }
  const stmtBytes = await buildDelegatedStatementCanonicalBytes(stmt, grantCheck.grantHash)
  let delegateSigValid = false
  try {
    if (stmt.grant.delegateAlgorithm === 'Ed25519') {
      delegateSigValid = await verifyEd25519Raw(stmt.grant.delegatePublicKey, stmtBytes, stmt.delegateSignature)
    } else {
      delegateSigValid = verifyPqBytes(
        stmt.grant.delegateAlgorithm,
        base64UrlToBytes(stmt.delegateSignature),
        stmtBytes,
        base64UrlToBytes(stmt.grant.delegatePublicKey),
        PROOF_DELEGATION_STATEMENT_DOMAIN,
      )
    }
  } catch {
    delegateSigValid = false
  }
  if (!delegateSigValid) {
    return failStatement('DELEGATE_SIGNATURE_INVALID', 'Delegated AI agent signature verification failed', stmt)
  }

  return {
    valid: true,
    actorType: 'delegated_agent',
    canAuthorizeHumanIdentity: false,
    canManageCredentials: false,
    errorCode: null,
    errorMessage: null,
    headline: `Valid delegated AI agent statement (${stmt.grant.delegateLabel}) — NOT a human identity proof`,
    issuerIdentity: stmt.grant.issuerIdentity,
    delegateLabel: stmt.grant.delegateLabel,
    scope: stmt.scope,
    audience: stmt.audience,
    delegationId: stmt.grant.delegationId,
    grantHash: grantCheck.grantHash,
  }
}
