import { and, desc, eq, or, sql } from 'drizzle-orm'
import {
  verifyPeerAttestation,
  type PeerAttestation,
  type PeerAttestationCategory,
  type PublicKeyManifestV1,
} from '@virvixr/proof-verify'
import { db } from '../db/connection.js'
import {
  identities,
  identityAttestations,
  identityCredentials,
  identitySecurityEvents,
} from '../db/schema.js'
import { computeEventHash } from './canonical.js'
import { ProofError, getPublicKeyManifest } from './service.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function formatAttestationRow(
  row: typeof identityAttestations.$inferSelect,
  attester?: { urn: string; handle: string; displayName: string },
) {
  const now = Date.now()
  const isExpired = row.expiresAt ? row.expiresAt.getTime() <= now : false
  const effectiveStatus = row.status === 'revoked' ? 'revoked' : isExpired ? 'expired' : 'active'

  return {
    id: row.id,
    attestationId: row.attestationId,
    attesterIdentityId: row.attesterIdentityId,
    ...(attester
      ? {
          attesterIdentity: attester.urn,
          attesterHandle: attester.handle,
          attesterDisplayName: attester.displayName,
        }
      : {}),
    subjectIdentityUrn: row.subjectIdentityUrn,
    subjectGenesisFingerprint: row.subjectGenesisFingerprint,
    category: row.category,
    statement: row.statement,
    context: row.context,
    contentSha256: row.contentSha256,
    attestationHash: row.attestationHash,
    attestationArtifact: row.attestationArtifact,
    status: effectiveStatus,
    revoked: row.status === 'revoked',
    issuedAt: row.issuedAt.toISOString(),
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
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

export async function listIssuedAttestations(params: { userId: string; identityId: string }) {
  const identity = await requireOwnedIdentity(params.userId, params.identityId)
  const rows = await db
    .select()
    .from(identityAttestations)
    .where(eq(identityAttestations.attesterIdentityId, identity.id))
    .orderBy(desc(identityAttestations.createdAt))

  return {
    identityId: identity.id,
    identityUrn: identity.urn,
    isReputationScore: false as const,
    attestations: rows.map((r) =>
      formatAttestationRow(r, {
        urn: identity.urn,
        handle: identity.handle,
        displayName: identity.displayName,
      }),
    ),
  }
}

export async function registerPeerAttestation(params: {
  userId: string
  identityId: string
  attestation: unknown
}) {
  const attester = await requireOwnedIdentity(params.userId, params.identityId)
  const attesterManifest = (await getPublicKeyManifest(attester.urn)) as unknown as PublicKeyManifestV1

  const raw =
    params.attestation && typeof params.attestation === 'object'
      ? (params.attestation as Record<string, unknown>)
      : null
  const subjectUrn = typeof raw?.subjectIdentity === 'string' ? raw.subjectIdentity : null

  let subjectRow: typeof identities.$inferSelect | undefined
  let subjectManifest: PublicKeyManifestV1 | undefined
  if (subjectUrn) {
    const [found] = await db.select().from(identities).where(eq(identities.urn, subjectUrn)).limit(1)
    if (found) {
      subjectRow = found
      const loaded = await getPublicKeyManifest(found.urn)
      if (loaded) subjectManifest = loaded as unknown as PublicKeyManifestV1
    }
  }

  const verification = await verifyPeerAttestation(params.attestation, {
    attesterManifest,
    subjectManifest,
    expectedAttesterIdentity: attester.urn,
  })
  if (!verification.valid || !verification.attestationHash) {
    throw new ProofError(
      400,
      verification.errorCode ?? 'invalid_peer_attestation',
      verification.errorMessage ?? 'Peer attestation failed cryptographic verification',
    )
  }

  const att = params.attestation as PeerAttestation
  const [existing] = await db
    .select({ id: identityAttestations.id })
    .from(identityAttestations)
    .where(eq(identityAttestations.attestationId, att.attestationId))
    .limit(1)
  if (existing) {
    throw new ProofError(409, 'attestation_exists', 'An attestation with this attestationId already exists')
  }

  const creds = await db
    .select({ id: identityCredentials.id })
    .from(identityCredentials)
    .where(eq(identityCredentials.identityId, attester.id))
  const actorCredRow = creds.find(
    (c) =>
      c.id === att.attesterSignature.credentialId ||
      `pq_${c.id}` === att.attesterSignature.credentialId ||
      `cred_${c.id}` === att.attesterSignature.credentialId,
  )

  const created = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(identityAttestations)
      .values({
        attestationId: att.attestationId,
        attesterIdentityId: attester.id,
        subjectIdentityId: subjectRow?.id ?? null,
        subjectIdentityUrn: att.subjectIdentity,
        subjectGenesisFingerprint: att.subjectGenesisFingerprint.toLowerCase(),
        category: att.category,
        statement: att.statement,
        context: att.context ?? null,
        contentSha256: att.contentSha256 ? att.contentSha256.toLowerCase() : null,
        attestationArtifact: att as unknown as Record<string, unknown>,
        attestationHash: verification.attestationHash!,
        status: 'active',
        issuedAt: new Date(att.issuedAt * 1000),
        expiresAt: att.expiresAt !== null ? new Date(att.expiresAt * 1000) : null,
      })
      .returning()

    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`proof-seq:${attester.id}`}))`)
    const [last] = await tx
      .select({ seq: identitySecurityEvents.seq, eventHash: identitySecurityEvents.eventHash })
      .from(identitySecurityEvents)
      .where(eq(identitySecurityEvents.identityId, attester.id))
      .orderBy(desc(identitySecurityEvents.seq))
      .limit(1)

    const seq = (last?.seq ?? 0) + 1
    const prevEventHash = last?.eventHash ?? null
    const occurredAt = new Date()
    const payload = {
      attestationId: att.attestationId,
      subjectIdentity: att.subjectIdentity,
      subjectGenesisFingerprint: att.subjectGenesisFingerprint.toLowerCase(),
      category: att.category,
      attestationHash: verification.attestationHash,
      expiresAt: att.expiresAt !== null ? new Date(att.expiresAt * 1000).toISOString() : null,
    }
    const eventHash = computeEventHash({
      identityUrn: attester.urn,
      seq,
      eventType: 'attestation_issued',
      payload,
      prevEventHash,
      occurredAtIso: occurredAt.toISOString(),
    })

    await tx.insert(identitySecurityEvents).values({
      identityId: attester.id,
      seq,
      eventType: 'attestation_issued',
      actorCredentialId: actorCredRow?.id ?? null,
      targetCredentialId: null,
      payload,
      assertion: null,
      pqSignature: att.attesterSignature,
      prevEventHash,
      eventHash,
      occurredAt,
    })

    return row
  })

  return {
    isReputationScore: false as const,
    attestation: formatAttestationRow(created, {
      urn: attester.urn,
      handle: attester.handle,
      displayName: attester.displayName,
    }),
  }
}

export async function revokePeerAttestation(params: {
  userId: string
  identityId: string
  attestationIdOrRowId: string
  reason?: string
}) {
  const attester = await requireOwnedIdentity(params.userId, params.identityId)
  const cleanReason =
    typeof params.reason === 'string' && params.reason.trim().length > 0
      ? params.reason.trim().slice(0, 240)
      : 'attester_revoked'

  const matchCond = UUID_RE.test(params.attestationIdOrRowId)
    ? or(
        eq(identityAttestations.id, params.attestationIdOrRowId),
        eq(identityAttestations.attestationId, params.attestationIdOrRowId),
      )
    : eq(identityAttestations.attestationId, params.attestationIdOrRowId)

  const [existing] = await db
    .select()
    .from(identityAttestations)
    .where(and(eq(identityAttestations.attesterIdentityId, attester.id), matchCond))
    .limit(1)

  if (!existing) {
    throw new ProofError(404, 'attestation_not_found', 'Peer attestation not found')
  }

  if (existing.status === 'revoked') {
    return {
      alreadyRevoked: true,
      attestation: formatAttestationRow(existing, {
        urn: attester.urn,
        handle: attester.handle,
        displayName: attester.displayName,
      }),
    }
  }

  const updated = await db.transaction(async (tx) => {
    const revokedAt = new Date()
    const [row] = await tx
      .update(identityAttestations)
      .set({
        status: 'revoked',
        revokedAt,
        revokeReason: cleanReason,
      })
      .where(eq(identityAttestations.id, existing.id))
      .returning()

    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`proof-seq:${attester.id}`}))`)
    const [last] = await tx
      .select({ seq: identitySecurityEvents.seq, eventHash: identitySecurityEvents.eventHash })
      .from(identitySecurityEvents)
      .where(eq(identitySecurityEvents.identityId, attester.id))
      .orderBy(desc(identitySecurityEvents.seq))
      .limit(1)

    const seq = (last?.seq ?? 0) + 1
    const prevEventHash = last?.eventHash ?? null
    const payload = {
      attestationId: existing.attestationId,
      attestationHash: existing.attestationHash,
      subjectIdentity: existing.subjectIdentityUrn,
      reason: cleanReason,
    }
    const eventHash = computeEventHash({
      identityUrn: attester.urn,
      seq,
      eventType: 'attestation_revoked',
      payload,
      prevEventHash,
      occurredAtIso: revokedAt.toISOString(),
    })

    await tx.insert(identitySecurityEvents).values({
      identityId: attester.id,
      seq,
      eventType: 'attestation_revoked',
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
    attestation: formatAttestationRow(updated, {
      urn: attester.urn,
      handle: attester.handle,
      displayName: attester.displayName,
    }),
  }
}

export async function getPublicAttestationStatus(attestationId: string) {
  const trimmed = attestationId.trim()
  if (!trimmed || trimmed.length > 128) {
    throw new ProofError(404, 'attestation_not_found', 'Peer attestation not found')
  }
  const [row] = await db
    .select({
      attestation: identityAttestations,
      attesterUrn: identities.urn,
      attesterHandle: identities.handle,
    })
    .from(identityAttestations)
    .innerJoin(identities, eq(identities.id, identityAttestations.attesterIdentityId))
    .where(eq(identityAttestations.attestationId, trimmed))
    .limit(1)

  if (!row) {
    throw new ProofError(404, 'attestation_not_found', 'Peer attestation not found')
  }

  const now = Date.now()
  const isExpired = row.attestation.expiresAt ? row.attestation.expiresAt.getTime() <= now : false
  const effectiveStatus = row.attestation.status === 'revoked' ? 'revoked' : isExpired ? 'expired' : 'active'

  return {
    attestationId: row.attestation.attestationId,
    attesterIdentity: row.attesterUrn,
    attesterHandle: row.attesterHandle,
    subjectIdentity: row.attestation.subjectIdentityUrn,
    subjectGenesisFingerprint: row.attestation.subjectGenesisFingerprint,
    category: row.attestation.category,
    attestationHash: row.attestation.attestationHash,
    isReputationScore: false as const,
    status: effectiveStatus,
    revoked: row.attestation.status === 'revoked',
    revokedAt: row.attestation.revokedAt ? row.attestation.revokedAt.toISOString() : null,
    issuedAt: row.attestation.issuedAt.toISOString(),
    expiresAt: row.attestation.expiresAt ? row.attestation.expiresAt.toISOString() : null,
  }
}

export async function listPublicReceivedAttestations(handleOrUrn: string) {
  const key = handleOrUrn.trim()
  if (!key || key.length > 256) {
    throw new ProofError(404, 'identity_not_found', 'Virvi Proof identity not found')
  }
  const isUrn = key.toLowerCase().startsWith('urn:virvi:identity:')
  const [subject] = await db
    .select()
    .from(identities)
    .where(isUrn ? eq(identities.urn, key) : eq(identities.handle, key.toLowerCase()))
    .limit(1)

  if (!subject) {
    throw new ProofError(404, 'identity_not_found', 'Virvi Proof identity not found')
  }

  const rows = await db
    .select({
      attestation: identityAttestations,
      attesterUrn: identities.urn,
      attesterHandle: identities.handle,
      attesterDisplayName: identities.displayName,
    })
    .from(identityAttestations)
    .innerJoin(identities, eq(identities.id, identityAttestations.attesterIdentityId))
    .where(
      and(
        eq(identityAttestations.subjectIdentityUrn, subject.urn),
        eq(identityAttestations.status, 'active'),
      ),
    )
    .orderBy(desc(identityAttestations.createdAt))
    .limit(200)

  const now = Date.now()
  const activeNonExpired = rows.filter(
    (r) => !r.attestation.expiresAt || r.attestation.expiresAt.getTime() > now,
  )

  return {
    subjectIdentity: subject.urn,
    subjectHandle: subject.handle,
    subjectGenesisFingerprint: subject.genesisFingerprint,
    isReputationScore: false as const,
    attestations: activeNonExpired.map((r) =>
      formatAttestationRow(r.attestation, {
        urn: r.attesterUrn,
        handle: r.attesterHandle,
        displayName: r.attesterDisplayName,
      }),
    ),
  }
}

export async function verifyPeerAttestationServerAssisted(params: {
  attestation: unknown
  expectedAttesterIdentity?: string
  expectedSubjectIdentity?: string
  expectedCategory?: PeerAttestationCategory
  expectedContentSha256?: string
}) {
  const raw =
    params.attestation && typeof params.attestation === 'object'
      ? (params.attestation as Record<string, unknown>)
      : null
  const attesterUrn = typeof raw?.attesterIdentity === 'string' ? raw.attesterIdentity : null
  const subjectUrn = typeof raw?.subjectIdentity === 'string' ? raw.subjectIdentity : null
  const attestationId = typeof raw?.attestationId === 'string' ? raw.attestationId : null

  let attesterManifest: PublicKeyManifestV1 | undefined
  let subjectManifest: PublicKeyManifestV1 | undefined
  const revokedAttestationIds = new Set<string>()
  let serverAttestationStatus: 'active' | 'revoked' | 'unregistered' = 'unregistered'

  if (attesterUrn) {
    try {
      const m = await getPublicKeyManifest(attesterUrn)
      if (m) attesterManifest = m as unknown as PublicKeyManifestV1
    } catch {
      attesterManifest = undefined
    }

    const [attesterRow] = await db
      .select({ id: identities.id })
      .from(identities)
      .where(eq(identities.urn, attesterUrn))
      .limit(1)

    if (attesterRow) {
      const revokedRows = await db
        .select({ attestationId: identityAttestations.attestationId })
        .from(identityAttestations)
        .where(
          and(
            eq(identityAttestations.attesterIdentityId, attesterRow.id),
            eq(identityAttestations.status, 'revoked'),
          ),
        )
      for (const r of revokedRows) revokedAttestationIds.add(r.attestationId)

      if (attestationId) {
        const [tracked] = await db
          .select({ status: identityAttestations.status })
          .from(identityAttestations)
          .where(
            and(
              eq(identityAttestations.attesterIdentityId, attesterRow.id),
              eq(identityAttestations.attestationId, attestationId),
            ),
          )
          .limit(1)
        if (tracked) serverAttestationStatus = tracked.status
      }
    }
  }

  if (subjectUrn) {
    try {
      const m = await getPublicKeyManifest(subjectUrn)
      if (m) subjectManifest = m as unknown as PublicKeyManifestV1
    } catch {
      subjectManifest = undefined
    }
  }

  const verification = await verifyPeerAttestation(params.attestation, {
    attesterManifest,
    subjectManifest,
    expectedAttesterIdentity: params.expectedAttesterIdentity,
    expectedSubjectIdentity: params.expectedSubjectIdentity,
    expectedCategory: params.expectedCategory,
    expectedContentSha256: params.expectedContentSha256,
    revokedAttestationIds,
  })

  return {
    ...verification,
    registeredOnServer: serverAttestationStatus !== 'unregistered',
    serverAttestationStatus,
  }
}
