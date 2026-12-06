import { and, asc, desc, eq, or } from 'drizzle-orm'
import {
  MAX_ORG_AUTH_TTL_SECONDS,
  PROOF_ORG_MEMBER_AUTH_DOMAIN,
  base64UrlToBytes,
  buildOrgMemberAuthCanonicalBytes,
  computePqKeyFingerprint,
  constantTimeEqual,
  isAllowedOrgRole,
  isAllowedOrgScope,
  isAllowedPqAlgorithm,
  isScopePermittedForOrgRole,
  sha384Hex,
  utf8Encode,
  verifyOrgAuditTrail,
  verifyOrgStatement,
  verifyPqBytes,
  type OrgAuditEvent,
  type OrgMemberAuthorization,
  type OrgRole,
  type OrgSigningScope,
  type PublicKeyManifestV1,
} from '@virvixr/proof-verify'
import { db } from '../db/connection.js'
import {
  identities,
  identityOrgAuditEvents,
  identityOrgAuthorizations,
  identitySecurityEvents,
} from '../db/schema.js'
import { computeEventHash } from './canonical.js'
import { ProofError, getPublicKeyManifest } from './service.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHA384_HEX_RE = /^[0-9a-f]{96}$/i

async function requireOwnedIdentity(userId: string, identityId: string) {
  const [identity] = await db
    .select()
    .from(identities)
    .where(and(eq(identities.id, identityId), eq(identities.ownerUserId, userId)))
    .limit(1)
  if (!identity) {
    throw new ProofError(404, 'identity_not_found', 'Identity not found')
  }
  return identity
}

function formatOrgAuthRow(
  row: typeof identityOrgAuthorizations.$inferSelect,
  org?: { urn: string; handle: string },
) {
  const now = Date.now()
  const isExpired = row.expiresAt.getTime() <= now
  const effectiveStatus = row.status === 'revoked' ? 'revoked' : isExpired ? 'expired' : 'active'

  return {
    id: row.id,
    authorizationId: row.authorizationId,
    orgIdentityId: row.orgIdentityId,
    ...(org ? { orgIdentity: org.urn, orgHandle: org.handle } : {}),
    memberIdentityUrn: row.memberIdentityUrn,
    memberGenesisFingerprint: row.memberGenesisFingerprint,
    policyVersion: row.policyVersion,
    role: row.role,
    scopes: row.scopes,
    audience: row.audience,
    authorizationHash: row.authorizationHash,
    authorizationArtifact: row.authorizationArtifact,
    status: effectiveStatus,
    revoked: row.status === 'revoked',
    notBefore: row.notBefore.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    revokeReason: row.revokeReason,
    createdAt: row.createdAt.toISOString(),
  }
}

export async function listOrgMemberAuthorizations(params: { userId: string; orgIdentityId: string }) {
  const org = await requireOwnedIdentity(params.userId, params.orgIdentityId)
  const rows = await db
    .select()
    .from(identityOrgAuthorizations)
    .where(eq(identityOrgAuthorizations.orgIdentityId, org.id))
    .orderBy(desc(identityOrgAuthorizations.createdAt))

  return {
    orgIdentityId: org.id,
    orgIdentity: org.urn,
    authorizations: rows.map((r) => formatOrgAuthRow(r, { urn: org.urn, handle: org.handle })),
  }
}

export async function registerOrgMemberAuthorization(params: {
  userId: string
  orgIdentityId: string
  authorization: unknown
}) {
  const org = await requireOwnedIdentity(params.userId, params.orgIdentityId)
  const orgManifest = (await getPublicKeyManifest(org.urn)) as unknown as PublicKeyManifestV1

  const raw =
    params.authorization && typeof params.authorization === 'object' && !Array.isArray(params.authorization)
      ? (params.authorization as Record<string, unknown>)
      : null
  if (!raw || raw.version !== 1 || raw.kind !== 'org_member_authorization') {
    throw new ProofError(400, 'SCHEMA_INVALID', 'Invalid org member authorization schema')
  }
  if (raw.delegable !== false) {
    throw new ProofError(400, 'ORG_REDELEGATION_FORBIDDEN', 'Org member authorizations must set delegable: false')
  }
  if (typeof raw.orgIdentity !== 'string' || raw.orgIdentity.toLowerCase() !== org.urn.toLowerCase()) {
    throw new ProofError(400, 'ORG_MANIFEST_MISMATCH', 'orgIdentity does not match target organization identity')
  }
  if (
    typeof raw.orgGenesisFingerprint !== 'string' ||
    raw.orgGenesisFingerprint.toLowerCase() !== org.genesisFingerprint.toLowerCase()
  ) {
    throw new ProofError(400, 'ORG_MANIFEST_MISMATCH', 'orgGenesisFingerprint does not match target organization')
  }
  if (typeof raw.memberIdentity !== 'string' || typeof raw.memberGenesisFingerprint !== 'string' || !SHA384_HEX_RE.test(raw.memberGenesisFingerprint)) {
    throw new ProofError(400, 'SCHEMA_INVALID', 'Valid memberIdentity and memberGenesisFingerprint are required')
  }
  if (
    raw.memberIdentity.toLowerCase() === org.urn.toLowerCase() ||
    raw.memberGenesisFingerprint.toLowerCase() === org.genesisFingerprint.toLowerCase()
  ) {
    throw new ProofError(400, 'ORG_MEMBER_EQUALS_ORG', 'Member identity must be distinct from org identity')
  }
  if (!isAllowedOrgRole(raw.role)) {
    throw new ProofError(400, 'ORG_ROLE_FORBIDDEN', `Unsupported org role: ${String(raw.role)}`)
  }
  if (!Array.isArray(raw.scopes) || raw.scopes.length === 0) {
    throw new ProofError(400, 'SCHEMA_INVALID', 'scopes must be a non-empty array')
  }
  for (const sc of raw.scopes) {
    if (!isAllowedOrgScope(sc)) {
      throw new ProofError(400, 'ORG_SCOPE_FORBIDDEN', `Unsupported org scope: ${String(sc)}`)
    }
    if (!isScopePermittedForOrgRole(raw.role, sc)) {
      throw new ProofError(400, 'ORG_SCOPE_EXCEEDS_ROLE', `Scope ${sc} is not permitted for role ${raw.role}`)
    }
  }
  if (typeof raw.authorizationId !== 'string' || !raw.authorizationId.trim() || raw.authorizationId.length > 128) {
    throw new ProofError(400, 'SCHEMA_INVALID', 'authorizationId must be a non-empty string up to 128 characters')
  }
  if (typeof raw.policyVersion !== 'number' || !Number.isInteger(raw.policyVersion) || raw.policyVersion < 1) {
    throw new ProofError(400, 'SCHEMA_INVALID', 'policyVersion must be a positive integer')
  }
  if (typeof raw.audience !== 'string' || !raw.audience.trim() || raw.audience.length > 256) {
    throw new ProofError(400, 'SCHEMA_INVALID', 'audience must be a non-empty string up to 256 characters')
  }
  const MAX_EPOCH_SECONDS = 253_402_300_799 // 9999-12-31T23:59:59Z
  if (
    typeof raw.issuedAt !== 'number' ||
    typeof raw.notBefore !== 'number' ||
    typeof raw.expiresAt !== 'number' ||
    !Number.isFinite(raw.issuedAt) ||
    !Number.isFinite(raw.notBefore) ||
    !Number.isFinite(raw.expiresAt) ||
    raw.issuedAt < 0 ||
    raw.notBefore < 0 ||
    raw.expiresAt > MAX_EPOCH_SECONDS ||
    raw.issuedAt > MAX_EPOCH_SECONDS ||
    raw.expiresAt <= raw.notBefore ||
    raw.expiresAt - raw.notBefore > MAX_ORG_AUTH_TTL_SECONDS
  ) {
    throw new ProofError(400, 'ORG_AUTH_TTL_EXCEEDED', 'Authorization timestamps invalid or exceed 365-day hard cap')
  }

  const sig = raw.orgSignature as OrgMemberAuthorization['orgSignature'] | undefined
  if (
    !sig ||
    typeof sig !== 'object' ||
    typeof sig.credentialId !== 'string' ||
    !isAllowedPqAlgorithm(sig.algorithm) ||
    typeof sig.keyFingerprint !== 'string' ||
    !SHA384_HEX_RE.test(sig.keyFingerprint) ||
    typeof sig.signature !== 'string'
  ) {
    throw new ProofError(400, 'SCHEMA_INVALID', 'Invalid or missing orgSignature')
  }

  const orgCred = orgManifest.credentials.find((c) => c.id === sig.credentialId || c.reference === sig.credentialId)
  if (!orgCred || orgCred.algorithm !== sig.algorithm || !orgCred.publicKeyRaw) {
    throw new ProofError(400, 'ORG_CREDENTIAL_NOT_FOUND', 'Signing org PQ credential not found in org manifest')
  }
  if (orgCred.status === 'revoked' || orgCred.revokedAt) {
    const revSec = orgCred.revokedAt ? Math.floor(Date.parse(orgCred.revokedAt) / 1000) : null
    if (revSec === null || revSec <= raw.issuedAt) {
      throw new ProofError(400, 'ORG_CREDENTIAL_REVOKED', 'Org signing credential was revoked on or before issue time')
    }
  }

  const derivedFp = await computePqKeyFingerprint(sig.algorithm, orgCred.publicKeyRaw)
  if (!constantTimeEqual(utf8Encode(derivedFp), utf8Encode(sig.keyFingerprint.toLowerCase()))) {
    throw new ProofError(400, 'ORG_SIGNATURE_INVALID', 'Org key fingerprint mismatch')
  }

  const auth = raw as unknown as OrgMemberAuthorization
  const canonicalBytes = buildOrgMemberAuthCanonicalBytes(auth)
  const authorizationHash = await sha384Hex(canonicalBytes)

  let sigValid = false
  try {
    sigValid = await verifyPqBytes(
      sig.algorithm,
      base64UrlToBytes(sig.signature),
      canonicalBytes,
      base64UrlToBytes(orgCred.publicKeyRaw),
      PROOF_ORG_MEMBER_AUTH_DOMAIN,
    )
  } catch {
    sigValid = false
  }
  if (!sigValid) {
    throw new ProofError(400, 'ORG_SIGNATURE_INVALID', 'Org PQ signature verification failed')
  }

  // Cross-check member genesis fingerprint if member exists on this server
  const [memberRow] = await db
    .select()
    .from(identities)
    .where(eq(identities.urn, auth.memberIdentity))
    .limit(1)
  if (memberRow && memberRow.genesisFingerprint.toLowerCase() !== auth.memberGenesisFingerprint.toLowerCase()) {
    throw new ProofError(400, 'MEMBER_MANIFEST_MISMATCH', 'memberGenesisFingerprint does not match member identity')
  }

  const [dup] = await db
    .select({ id: identityOrgAuthorizations.id })
    .from(identityOrgAuthorizations)
    .where(eq(identityOrgAuthorizations.authorizationId, auth.authorizationId))
    .limit(1)
  if (dup) {
    throw new ProofError(409, 'org_authorization_exists', 'An org authorization with this authorizationId already exists')
  }

  const created = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(identityOrgAuthorizations)
      .values({
        authorizationId: auth.authorizationId,
        orgIdentityId: org.id,
        memberIdentityId: memberRow?.id ?? null,
        memberIdentityUrn: auth.memberIdentity,
        memberGenesisFingerprint: auth.memberGenesisFingerprint.toLowerCase(),
        policyVersion: auth.policyVersion,
        role: auth.role,
        scopes: auth.scopes,
        audience: auth.audience,
        authorizationArtifact: auth as unknown as Record<string, unknown>,
        authorizationHash,
        status: 'active',
        notBefore: new Date(auth.notBefore * 1000),
        expiresAt: new Date(auth.expiresAt * 1000),
      })
      .returning()

    const [last] = await tx
      .select({ seq: identitySecurityEvents.seq, eventHash: identitySecurityEvents.eventHash })
      .from(identitySecurityEvents)
      .where(eq(identitySecurityEvents.identityId, org.id))
      .orderBy(desc(identitySecurityEvents.seq))
      .limit(1)

    const seq = (last?.seq ?? 0) + 1
    const prevEventHash = last?.eventHash ?? null
    const occurredAt = new Date()
    const payload = {
      authorizationId: auth.authorizationId,
      memberIdentity: auth.memberIdentity,
      role: auth.role,
      scopes: auth.scopes,
      policyVersion: auth.policyVersion,
      authorizationHash,
    }
    const eventHash = computeEventHash({
      identityUrn: org.urn,
      seq,
      eventType: 'org_member_authorized',
      payload,
      prevEventHash,
      occurredAtIso: occurredAt.toISOString(),
    })

    await tx.insert(identitySecurityEvents).values({
      identityId: org.id,
      seq,
      eventType: 'org_member_authorized',
      actorCredentialId: null,
      targetCredentialId: null,
      payload,
      assertion: null,
      pqSignature: auth.orgSignature,
      prevEventHash,
      eventHash,
      occurredAt,
    })

    return row
  })

  return { authorization: formatOrgAuthRow(created, { urn: org.urn, handle: org.handle }) }
}

export async function revokeOrgMemberAuthorization(params: {
  userId: string
  orgIdentityId: string
  authorizationIdOrRowId: string
  reason?: string
}) {
  const org = await requireOwnedIdentity(params.userId, params.orgIdentityId)
  const cleanReason =
    typeof params.reason === 'string' && params.reason.trim().length > 0
      ? params.reason.trim().slice(0, 240)
      : 'org_admin_revoked'

  const matchCond = UUID_RE.test(params.authorizationIdOrRowId)
    ? or(
        eq(identityOrgAuthorizations.id, params.authorizationIdOrRowId),
        eq(identityOrgAuthorizations.authorizationId, params.authorizationIdOrRowId),
      )
    : eq(identityOrgAuthorizations.authorizationId, params.authorizationIdOrRowId)

  const [existing] = await db
    .select()
    .from(identityOrgAuthorizations)
    .where(and(eq(identityOrgAuthorizations.orgIdentityId, org.id), matchCond))
    .limit(1)
  if (!existing) {
    throw new ProofError(404, 'org_authorization_not_found', 'Org member authorization not found')
  }

  if (existing.status === 'revoked') {
    return {
      alreadyRevoked: true,
      authorization: formatOrgAuthRow(existing, { urn: org.urn, handle: org.handle }),
    }
  }

  const updated = await db.transaction(async (tx) => {
    const revokedAt = new Date()
    const [row] = await tx
      .update(identityOrgAuthorizations)
      .set({
        status: 'revoked',
        revokedAt,
        revokeReason: cleanReason,
      })
      .where(eq(identityOrgAuthorizations.id, existing.id))
      .returning()

    const [last] = await tx
      .select({ seq: identitySecurityEvents.seq, eventHash: identitySecurityEvents.eventHash })
      .from(identitySecurityEvents)
      .where(eq(identitySecurityEvents.identityId, org.id))
      .orderBy(desc(identitySecurityEvents.seq))
      .limit(1)

    const seq = (last?.seq ?? 0) + 1
    const prevEventHash = last?.eventHash ?? null
    const payload = {
      authorizationId: existing.authorizationId,
      memberIdentity: existing.memberIdentityUrn,
      role: existing.role,
      reason: cleanReason,
    }
    const eventHash = computeEventHash({
      identityUrn: org.urn,
      seq,
      eventType: 'org_member_revoked',
      payload,
      prevEventHash,
      occurredAtIso: revokedAt.toISOString(),
    })

    await tx.insert(identitySecurityEvents).values({
      identityId: org.id,
      seq,
      eventType: 'org_member_revoked',
      actorCredentialId: null,
      targetCredentialId: null,
      payload,
      assertion: null,
      prevEventHash,
      eventHash,
      occurredAt: revokedAt,
    })

    return row
  })

  return {
    alreadyRevoked: false,
    authorization: formatOrgAuthRow(updated, { urn: org.urn, handle: org.handle }),
  }
}

export async function appendOrgAuditEvent(params: {
  userId: string
  orgIdentityId: string
  event: unknown
}) {
  const org = await requireOwnedIdentity(params.userId, params.orgIdentityId)
  const existingRows = await db
    .select()
    .from(identityOrgAuditEvents)
    .where(eq(identityOrgAuditEvents.orgIdentityId, org.id))
    .orderBy(asc(identityOrgAuditEvents.seq))

  const candidate = params.event as OrgAuditEvent
  const combined: OrgAuditEvent[] = [
    ...existingRows.map((r) => r.eventArtifact as unknown as OrgAuditEvent),
    candidate,
  ]

  // Load manifests for all actors referenced in the trail
  const actorUrns = Array.from(new Set(combined.map((e) => e?.actorIdentity).filter((u): u is string => typeof u === 'string')))
  const actorManifests: Record<string, PublicKeyManifestV1> = {}
  for (const urn of actorUrns) {
    try {
      const m = await getPublicKeyManifest(urn)
      if (m) actorManifests[urn] = m as unknown as PublicKeyManifestV1
    } catch {
      // Missing actor manifest will fail verifyOrgAuditTrail cleanly
    }
  }

  const check = await verifyOrgAuditTrail(combined, {
    orgIdentity: org.urn,
    actorManifests,
  })
  if (!check.valid) {
    throw new ProofError(
      400,
      check.errorCode ?? 'AUDIT_CHAIN_BROKEN',
      check.errorMessage ?? 'Org audit event failed chain or PQ signature verification',
    )
  }

  const [created] = await db
    .insert(identityOrgAuditEvents)
    .values({
      orgIdentityId: org.id,
      seq: candidate.seq,
      eventType: candidate.eventType,
      actorIdentityUrn: candidate.actorIdentity,
      prevEventHash: candidate.prevEventHash,
      eventHash: candidate.eventHash.toLowerCase(),
      eventArtifact: candidate as unknown as Record<string, unknown>,
      occurredAt: new Date(candidate.occurredAt * 1000),
    })
    .returning()

  return {
    event: {
      id: created.id,
      seq: created.seq,
      eventType: created.eventType,
      actorIdentityUrn: created.actorIdentityUrn,
      prevEventHash: created.prevEventHash,
      eventHash: created.eventHash,
      occurredAt: created.occurredAt.toISOString(),
    },
    headHash: check.headHash,
  }
}

export async function getPublicOrgAuditTrail(handleOrUrn: string) {
  const key = handleOrUrn.trim()
  const isUrn = key.toLowerCase().startsWith('urn:virvi:identity:')
  const [org] = await db
    .select()
    .from(identities)
    .where(isUrn ? eq(identities.urn, key) : eq(identities.handle, key.toLowerCase()))
    .limit(1)
  if (!org) {
    throw new ProofError(404, 'identity_not_found', 'Virvi Proof identity not found')
  }

  const rows = await db
    .select()
    .from(identityOrgAuditEvents)
    .where(eq(identityOrgAuditEvents.orgIdentityId, org.id))
    .orderBy(asc(identityOrgAuditEvents.seq))

  const events = rows.map((r) => r.eventArtifact as unknown as OrgAuditEvent)
  const actorUrns = Array.from(new Set(events.map((e) => e.actorIdentity)))
  const actorManifests: Record<string, PublicKeyManifestV1> = {}
  for (const urn of actorUrns) {
    try {
      const m = await getPublicKeyManifest(urn)
      if (m) actorManifests[urn] = m as unknown as PublicKeyManifestV1
    } catch {
      // handled by verifier
    }
  }
  const verification = await verifyOrgAuditTrail(events, { orgIdentity: org.urn, actorManifests })

  return {
    orgIdentity: org.urn,
    orgHandle: org.handle,
    verification,
    events,
  }
}

export async function getPublicOrgAuthorizationStatus(authorizationId: string) {
  const trimmed = authorizationId.trim()
  if (!trimmed || trimmed.length > 128) {
    throw new ProofError(404, 'org_authorization_not_found', 'Org member authorization not found')
  }
  const [row] = await db
    .select({
      auth: identityOrgAuthorizations,
      orgUrn: identities.urn,
      orgHandle: identities.handle,
    })
    .from(identityOrgAuthorizations)
    .innerJoin(identities, eq(identities.id, identityOrgAuthorizations.orgIdentityId))
    .where(eq(identityOrgAuthorizations.authorizationId, trimmed))
    .limit(1)
  if (!row) {
    throw new ProofError(404, 'org_authorization_not_found', 'Org member authorization not found')
  }

  const now = Date.now()
  const isExpired = row.auth.expiresAt.getTime() <= now
  const effectiveStatus = row.auth.status === 'revoked' ? 'revoked' : isExpired ? 'expired' : 'active'

  return {
    authorizationId: row.auth.authorizationId,
    orgIdentity: row.orgUrn,
    orgHandle: row.orgHandle,
    memberIdentity: row.auth.memberIdentityUrn,
    memberGenesisFingerprint: row.auth.memberGenesisFingerprint,
    policyVersion: row.auth.policyVersion,
    role: row.auth.role,
    scopes: row.auth.scopes,
    audience: row.auth.audience,
    authorizationHash: row.auth.authorizationHash,
    status: effectiveStatus,
    revoked: row.auth.status === 'revoked',
    revokedAt: row.auth.revokedAt ? row.auth.revokedAt.toISOString() : null,
    notBefore: row.auth.notBefore.toISOString(),
    expiresAt: row.auth.expiresAt.toISOString(),
  }
}

export async function verifyOrgStatementServerAssisted(params: {
  statement: unknown
  expectedOrgIdentity?: string
  expectedRole?: OrgRole
  expectedScope?: OrgSigningScope
  expectedAudience?: string
  expectedContentSha256?: string
}) {
  const raw = params.statement && typeof params.statement === 'object' ? (params.statement as Record<string, unknown>) : null
  const authRaw = raw && raw.authorization && typeof raw.authorization === 'object' ? (raw.authorization as Record<string, unknown>) : null
  const orgUrn = typeof authRaw?.orgIdentity === 'string' ? authRaw.orgIdentity : null
  const memberUrn = typeof authRaw?.memberIdentity === 'string' ? authRaw.memberIdentity : null
  const authorizationId = typeof authRaw?.authorizationId === 'string' ? authRaw.authorizationId : null

  let orgManifest: PublicKeyManifestV1 | undefined
  let memberManifest: PublicKeyManifestV1 | undefined
  const revokedAuthorizationIds = new Set<string>()
  let serverAuthorizationStatus: 'active' | 'revoked' | 'unregistered' = 'unregistered'

  if (orgUrn) {
    try {
      const m = await getPublicKeyManifest(orgUrn)
      if (m) orgManifest = m as unknown as PublicKeyManifestV1
    } catch {
      orgManifest = undefined
    }

    const [orgRow] = await db.select({ id: identities.id }).from(identities).where(eq(identities.urn, orgUrn)).limit(1)
    if (orgRow) {
      const revRows = await db
        .select({ authorizationId: identityOrgAuthorizations.authorizationId })
        .from(identityOrgAuthorizations)
        .where(
          and(
            eq(identityOrgAuthorizations.orgIdentityId, orgRow.id),
            eq(identityOrgAuthorizations.status, 'revoked'),
          ),
        )
      for (const r of revRows) revokedAuthorizationIds.add(r.authorizationId)

      if (authorizationId) {
        const [tracked] = await db
          .select({ status: identityOrgAuthorizations.status })
          .from(identityOrgAuthorizations)
          .where(
            and(
              eq(identityOrgAuthorizations.orgIdentityId, orgRow.id),
              eq(identityOrgAuthorizations.authorizationId, authorizationId),
            ),
          )
          .limit(1)
        if (tracked) serverAuthorizationStatus = tracked.status
      }
    }
  }

  if (memberUrn) {
    try {
      const m = await getPublicKeyManifest(memberUrn)
      if (m) memberManifest = m as unknown as PublicKeyManifestV1
    } catch {
      memberManifest = undefined
    }
  }

  const verification = await verifyOrgStatement(params.statement, {
    orgManifest,
    memberManifest,
    expectedOrgIdentity: params.expectedOrgIdentity,
    expectedRole: params.expectedRole,
    expectedScope: params.expectedScope,
    expectedAudience: params.expectedAudience,
    expectedContentSha256: params.expectedContentSha256,
    revokedAuthorizationIds,
  })

  return {
    ...verification,
    registeredOnServer: serverAuthorizationStatus !== 'unregistered',
    serverAuthorizationStatus,
  }
}
