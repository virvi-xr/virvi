import { and, desc, eq, or, sql } from 'drizzle-orm'
import {
  verifyAgentDelegatedStatement,
  verifyAgentDelegationGrant,
  type AgentDelegatedStatement,
  type AgentDelegationGrant,
  type AgentDelegationScope,
  type PublicKeyManifestV1,
} from '@virvixr/proof-verify'
import { db } from '../db/connection.js'
import {
  identities,
  identityCredentials,
  identityDelegations,
  identitySecurityEvents,
} from '../db/schema.js'
import { computeEventHash } from './canonical.js'
import { isIdentityDuressSoftLocked } from './duress.js'
import { ProofError, getPublicKeyManifest } from './service.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function formatDelegationRow(row: typeof identityDelegations.$inferSelect, identityUrn?: string) {
  return {
    id: row.id,
    delegationId: row.delegationId,
    identityId: row.identityId,
    ...(identityUrn ? { identityUrn } : {}),
    issuerCredentialId: row.issuerCredentialId,
    delegateLabel: row.delegateLabel,
    delegateAlgorithm: row.delegateAlgorithm,
    delegatePublicKey: row.delegatePublicKey,
    delegateKeyFingerprint: row.delegateKeyFingerprint,
    scopes: row.scopes,
    audience: row.audience,
    grantHash: row.grantHash,
    grantArtifact: row.grantArtifact,
    status: row.status,
    showPublicly: row.showPublicly,
    notBefore: row.notBefore.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    revokeReason: row.revokeReason,
    createdAt: row.createdAt.toISOString(),
  }
}

async function requireOwnedIdentity(userId: string, identityId: string) {
  if (!UUID_RE.test(identityId)) {
    throw new ProofError(404, 'identity_not_found', 'Identity not found')
  }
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

export async function listIdentityDelegations(params: { userId: string; identityId: string }) {
  const identity = await requireOwnedIdentity(params.userId, params.identityId)
  const rows = await db
    .select()
    .from(identityDelegations)
    .where(eq(identityDelegations.identityId, identity.id))
    .orderBy(desc(identityDelegations.createdAt))

  return {
    identityId: identity.id,
    identityUrn: identity.urn,
    delegations: rows.map((r) => formatDelegationRow(r, identity.urn)),
  }
}

export async function registerIdentityDelegation(params: {
  userId: string
  identityId: string
  grant: unknown
  showPublicly?: boolean
}) {
  const identity = await requireOwnedIdentity(params.userId, params.identityId)
  if (await isIdentityDuressSoftLocked(identity.id)) {
    throw new ProofError(
      403,
      'security_hold',
      'Creating new agent delegations is temporarily unavailable due to a security hold.',
    )
  }
  const manifest = (await getPublicKeyManifest(identity.urn)) as unknown as PublicKeyManifestV1

  const verification = await verifyAgentDelegationGrant(params.grant as AgentDelegationGrant, {
    manifest,
    expectedIssuerIdentity: identity.urn,
  })
  if (!verification.valid || !verification.grantHash) {
    throw new ProofError(
      400,
      verification.errorCode ?? 'invalid_delegation_grant',
      verification.errorMessage ?? 'Delegation grant failed cryptographic verification',
    )
  }

  const grant = params.grant as AgentDelegationGrant

  const [existing] = await db
    .select({ id: identityDelegations.id })
    .from(identityDelegations)
    .where(eq(identityDelegations.delegationId, grant.delegationId))
    .limit(1)
  if (existing) {
    throw new ProofError(409, 'delegation_exists', 'A delegation with this delegationId already exists')
  }

  const creds = await db
    .select({ id: identityCredentials.id, kind: identityCredentials.kind })
    .from(identityCredentials)
    .where(eq(identityCredentials.identityId, identity.id))

  const issuerCredRow = creds.find(
    (c) =>
      c.id === grant.issuerSignature.credentialId ||
      `pq_${c.id}` === grant.issuerSignature.credentialId ||
      `cred_${c.id}` === grant.issuerSignature.credentialId,
  )

  const created = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(identityDelegations)
      .values({
        delegationId: grant.delegationId,
        identityId: identity.id,
        issuerCredentialId: issuerCredRow?.id ?? null,
        delegateLabel: grant.delegateLabel,
        delegateAlgorithm: grant.delegateAlgorithm,
        delegatePublicKey: grant.delegatePublicKey,
        delegateKeyFingerprint: grant.delegateKeyFingerprint.toLowerCase(),
        scopes: grant.scopes,
        audience: grant.audience,
        grantArtifact: grant as unknown as Record<string, unknown>,
        grantHash: verification.grantHash!,
        status: 'active',
        showPublicly: params.showPublicly === true,
        notBefore: new Date(grant.notBefore * 1000),
        expiresAt: new Date(grant.expiresAt * 1000),
      })
      .returning()

    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`proof-seq:${identity.id}`}))`)
    const [last] = await tx
      .select({ seq: identitySecurityEvents.seq, eventHash: identitySecurityEvents.eventHash })
      .from(identitySecurityEvents)
      .where(eq(identitySecurityEvents.identityId, identity.id))
      .orderBy(desc(identitySecurityEvents.seq))
      .limit(1)

    const seq = (last?.seq ?? 0) + 1
    const prevEventHash = last?.eventHash ?? null
    const occurredAt = new Date()
    const payload = {
      delegationId: grant.delegationId,
      delegateLabel: grant.delegateLabel,
      delegateAlgorithm: grant.delegateAlgorithm,
      delegateKeyFingerprint: grant.delegateKeyFingerprint.toLowerCase(),
      scopes: grant.scopes,
      audience: grant.audience,
      grantHash: verification.grantHash,
      expiresAt: new Date(grant.expiresAt * 1000).toISOString(),
    }
    const eventHash = computeEventHash({
      identityUrn: identity.urn,
      seq,
      eventType: 'delegation_created',
      payload,
      prevEventHash,
      occurredAtIso: occurredAt.toISOString(),
    })

    await tx.insert(identitySecurityEvents).values({
      identityId: identity.id,
      seq,
      eventType: 'delegation_created',
      actorCredentialId: issuerCredRow?.id ?? null,
      targetCredentialId: null,
      payload,
      assertion: null,
      pqSignature: grant.issuerSignature,
      prevEventHash,
      eventHash,
      occurredAt,
    })

    return row
  })

  return { delegation: formatDelegationRow(created, identity.urn) }
}

export async function revokeIdentityDelegation(params: {
  userId: string
  identityId: string
  delegationIdOrRowId: string
  reason?: string
}) {
  const identity = await requireOwnedIdentity(params.userId, params.identityId)
  const cleanReason = typeof params.reason === 'string' && params.reason.trim().length > 0
    ? params.reason.trim().slice(0, 240)
    : 'owner_revoked'

  const matchCond = UUID_RE.test(params.delegationIdOrRowId)
    ? or(
        eq(identityDelegations.id, params.delegationIdOrRowId),
        eq(identityDelegations.delegationId, params.delegationIdOrRowId),
      )
    : eq(identityDelegations.delegationId, params.delegationIdOrRowId)

  const [existing] = await db
    .select()
    .from(identityDelegations)
    .where(and(eq(identityDelegations.identityId, identity.id), matchCond))
    .limit(1)

  if (!existing) {
    throw new ProofError(404, 'delegation_not_found', 'Delegation not found')
  }

  if (existing.status === 'revoked') {
    return { delegation: formatDelegationRow(existing, identity.urn), alreadyRevoked: true }
  }

  const updated = await db.transaction(async (tx) => {
    const revokedAt = new Date()
    const [row] = await tx
      .update(identityDelegations)
      .set({
        status: 'revoked',
        revokedAt,
        revokeReason: cleanReason,
      })
      .where(eq(identityDelegations.id, existing.id))
      .returning()

    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`proof-seq:${identity.id}`}))`)
    const [last] = await tx
      .select({ seq: identitySecurityEvents.seq, eventHash: identitySecurityEvents.eventHash })
      .from(identitySecurityEvents)
      .where(eq(identitySecurityEvents.identityId, identity.id))
      .orderBy(desc(identitySecurityEvents.seq))
      .limit(1)

    const seq = (last?.seq ?? 0) + 1
    const prevEventHash = last?.eventHash ?? null
    const payload = {
      delegationId: existing.delegationId,
      grantHash: existing.grantHash,
      reason: cleanReason,
    }
    const eventHash = computeEventHash({
      identityUrn: identity.urn,
      seq,
      eventType: 'delegation_revoked',
      payload,
      prevEventHash,
      occurredAtIso: revokedAt.toISOString(),
    })

    await tx.insert(identitySecurityEvents).values({
      identityId: identity.id,
      seq,
      eventType: 'delegation_revoked',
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

  return { delegation: formatDelegationRow(updated, identity.urn), alreadyRevoked: false }
}

export async function getPublicDelegationStatus(delegationId: string) {
  const trimmed = delegationId.trim()
  if (!trimmed || trimmed.length > 128) {
    throw new ProofError(404, 'delegation_not_found', 'Delegation not found')
  }
  const [row] = await db
    .select({
      delegation: identityDelegations,
      identityUrn: identities.urn,
      identityHandle: identities.handle,
    })
    .from(identityDelegations)
    .innerJoin(identities, eq(identities.id, identityDelegations.identityId))
    .where(eq(identityDelegations.delegationId, trimmed))
    .limit(1)

  if (!row) {
    throw new ProofError(404, 'delegation_not_found', 'Delegation not found')
  }

  const now = Date.now()
  const isExpired = row.delegation.expiresAt.getTime() <= now
  const effectiveStatus =
    row.delegation.status === 'revoked' ? 'revoked' : isExpired ? 'expired' : 'active'

  return {
    delegationId: row.delegation.delegationId,
    identityUrn: row.identityUrn,
    identityHandle: row.identityHandle,
    delegateLabel: row.delegation.delegateLabel,
    delegateAlgorithm: row.delegation.delegateAlgorithm,
    delegateKeyFingerprint: row.delegation.delegateKeyFingerprint,
    scopes: row.delegation.scopes,
    audience: row.delegation.audience,
    grantHash: row.delegation.grantHash,
    status: effectiveStatus,
    revoked: row.delegation.status === 'revoked',
    revokedAt: row.delegation.revokedAt ? row.delegation.revokedAt.toISOString() : null,
    notBefore: row.delegation.notBefore.toISOString(),
    expiresAt: row.delegation.expiresAt.toISOString(),
  }
}

export async function verifyDelegatedAgentStatementServerAssisted(params: {
  statement: unknown
  expectedIssuerIdentity?: string
  expectedAudience?: string
  expectedScope?: AgentDelegationScope
}) {
  const raw = params.statement && typeof params.statement === 'object' ? (params.statement as Record<string, unknown>) : null
  const grantRaw = raw && raw.grant && typeof raw.grant === 'object' ? (raw.grant as Record<string, unknown>) : null
  const issuerUrn = typeof grantRaw?.issuerIdentity === 'string' ? grantRaw.issuerIdentity : null
  const delegationId = typeof grantRaw?.delegationId === 'string' ? grantRaw.delegationId : null

  let manifest: PublicKeyManifestV1 | undefined
  const revokedDelegationIds = new Set<string>()
  let serverDelegationStatus: 'active' | 'revoked' | 'unregistered' = 'unregistered'

  if (issuerUrn) {
    try {
      manifest = (await getPublicKeyManifest(issuerUrn)) as unknown as PublicKeyManifestV1
    } catch {
      manifest = undefined
    }

    const [identityRow] = await db
      .select({ id: identities.id })
      .from(identities)
      .where(eq(identities.urn, issuerUrn))
      .limit(1)

    if (identityRow) {
      const revokedRows = await db
        .select({ delegationId: identityDelegations.delegationId })
        .from(identityDelegations)
        .where(
          and(
            eq(identityDelegations.identityId, identityRow.id),
            eq(identityDelegations.status, 'revoked'),
          ),
        )
      for (const r of revokedRows) {
        revokedDelegationIds.add(r.delegationId)
      }
      if (delegationId) {
        const [tracked] = await db
          .select({ status: identityDelegations.status })
          .from(identityDelegations)
          .where(
            and(
              eq(identityDelegations.identityId, identityRow.id),
              eq(identityDelegations.delegationId, delegationId),
            ),
          )
          .limit(1)
        if (tracked) {
          serverDelegationStatus = tracked.status
        }
      }
    }
  }

  const verification = await verifyAgentDelegatedStatement(params.statement as AgentDelegatedStatement, {
    manifest,
    expectedIssuerIdentity: params.expectedIssuerIdentity,
    expectedAudience: params.expectedAudience,
    expectedScope: params.expectedScope,
    revokedDelegationIds,
  })

  return {
    ...verification,
    registeredOnServer: serverDelegationStatus !== 'unregistered',
    serverDelegationStatus,
  }
}

export async function updateIdentityDelegationVisibility(params: {
  userId: string
  identityId: string
  delegationIdOrRowId: string
  showPublicly: boolean
}) {
  const identity = await requireOwnedIdentity(params.userId, params.identityId)
  const [existing] = await db
    .select()
    .from(identityDelegations)
    .where(
      and(
        eq(identityDelegations.identityId, identity.id),
        UUID_RE.test(params.delegationIdOrRowId)
          ? or(
              eq(identityDelegations.id, params.delegationIdOrRowId),
              eq(identityDelegations.delegationId, params.delegationIdOrRowId),
            )
          : eq(identityDelegations.delegationId, params.delegationIdOrRowId),
      ),
    )
    .limit(1)
  if (!existing) {
    throw new ProofError(404, 'delegation_not_found', 'Agent delegation not found on this identity')
  }
  const [updated] = await db
    .update(identityDelegations)
    .set({ showPublicly: params.showPublicly === true })
    .where(eq(identityDelegations.id, existing.id))
    .returning()
  return { delegation: formatDelegationRow(updated, identity.urn) }
}
