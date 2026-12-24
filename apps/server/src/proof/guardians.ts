import { and, desc, eq, ne, sql } from 'drizzle-orm'
import {
  verifyGuardianRecoveryQuorum,
  type GuardianRecoveryApproval,
  type GuardianRecoveryObjection,
  type GuardianSetCommitment,
  type ProposedRecoveryCredential,
  type PublicKeyManifestV1,
} from '@virvixr/proof-verify'
import { db } from '../db/connection.js'
import {
  identities,
  identityGuardianApprovals,
  identityGuardianObjections,
  identityGuardianSets,
  identitySecurityEvents,
} from '../db/schema.js'
import { computeEventHash } from './canonical.js'
import { isIdentityDuressSoftLocked } from './duress.js'
import { ProofError, getPublicKeyManifest } from './service.js'

let guardianRecoveryClock: (() => Date) | null = null

export function setGuardianRecoveryClock(fn: (() => Date) | null): void {
  guardianRecoveryClock = fn
}

function nowSecondsFromClock(): number {
  const d = guardianRecoveryClock ? guardianRecoveryClock() : new Date()
  return Math.floor(d.getTime() / 1000)
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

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

function formatGuardianSetRow(row: typeof identityGuardianSets.$inferSelect) {
  return {
    id: row.id,
    setId: row.setId,
    identityId: row.identityId,
    policyVersion: row.policyVersion,
    threshold: row.threshold,
    minHoldHours: row.minHoldHours,
    guardianSetHash: row.guardianSetHash,
    commitmentArtifact: row.commitmentArtifact,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  }
}

export async function getActiveGuardianSet(params: { userId: string; identityId: string }) {
  const identity = await requireOwnedIdentity(params.userId, params.identityId)
  const [active] = await db
    .select()
    .from(identityGuardianSets)
    .where(and(eq(identityGuardianSets.identityId, identity.id), eq(identityGuardianSets.status, 'active')))
    .orderBy(desc(identityGuardianSets.policyVersion))
    .limit(1)

  return {
    identityId: identity.id,
    identityUrn: identity.urn,
    guardianSet: active ? formatGuardianSetRow(active) : null,
  }
}

export async function registerGuardianSet(params: {
  userId: string
  identityId: string
  commitment: unknown
}) {
  const identity = await requireOwnedIdentity(params.userId, params.identityId)
  if (await isIdentityDuressSoftLocked(identity.id)) {
    throw new ProofError(
      403,
      'security_hold',
      'This security setting is temporarily paused for verification. Please try again later.',
    )
  }
  const subjectManifest = (await getPublicKeyManifest(identity.urn)) as unknown as PublicKeyManifestV1

  const [currentActive] = await db
    .select()
    .from(identityGuardianSets)
    .where(and(eq(identityGuardianSets.identityId, identity.id), eq(identityGuardianSets.status, 'active')))
    .orderBy(desc(identityGuardianSets.policyVersion))
    .limit(1)

  const minPolicyVersion = currentActive ? currentActive.policyVersion + 1 : 1

  // Verify guardian set schema, threshold >= 2, minHoldHours >= 48, unique non-self guardians,
  // monotonic policyVersion, and subject PQ signature using @virvixr/proof-verify
  const check = await verifyGuardianRecoveryQuorum(params.commitment, [], {
    subjectManifest,
    guardianManifests: {},
    recoveryRequestId: '__policy_registration_check__',
    proposedCredential: {
      credentialId: '__check__',
      algorithm: 'ML-DSA-65',
      keyFingerprint: '0'.repeat(96),
    },
    challengeNonce: '0'.repeat(32),
    minPolicyVersion,
  })

  if (check.status === 'invalid' || !check.guardianSetHash) {
    throw new ProofError(
      400,
      check.errorCode ?? 'invalid_guardian_set',
      check.errorMessage ?? 'Guardian set commitment failed cryptographic verification',
    )
  }

  const commitment = params.commitment as GuardianSetCommitment
  if (commitment.subjectIdentity.toLowerCase() !== identity.urn.toLowerCase()) {
    throw new ProofError(400, 'SUBJECT_MANIFEST_MISMATCH', 'Guardian set subjectIdentity does not match identity')
  }

  const [dup] = await db
    .select({ id: identityGuardianSets.id })
    .from(identityGuardianSets)
    .where(eq(identityGuardianSets.setId, commitment.setId))
    .limit(1)
  if (dup) {
    throw new ProofError(409, 'guardian_set_exists', 'A guardian set with this setId already exists')
  }

  const created = await db.transaction(async (tx) => {
    if (currentActive) {
      await tx
        .update(identityGuardianSets)
        .set({ status: 'superseded' })
        .where(
          and(
            eq(identityGuardianSets.identityId, identity.id),
            eq(identityGuardianSets.status, 'active'),
          ),
        )
    }

    const [row] = await tx
      .insert(identityGuardianSets)
      .values({
        setId: commitment.setId,
        identityId: identity.id,
        policyVersion: commitment.policyVersion,
        threshold: commitment.threshold,
        minHoldHours: commitment.minHoldHours,
        guardianSetHash: check.guardianSetHash!,
        commitmentArtifact: commitment as unknown as Record<string, unknown>,
        status: 'active',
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
      setId: commitment.setId,
      policyVersion: commitment.policyVersion,
      threshold: commitment.threshold,
      totalGuardians: commitment.guardians.length,
      minHoldHours: commitment.minHoldHours,
      guardianSetHash: check.guardianSetHash,
    }
    const eventHash = computeEventHash({
      identityUrn: identity.urn,
      seq,
      eventType: 'guardian_set_updated',
      payload,
      prevEventHash,
      occurredAtIso: occurredAt.toISOString(),
    })

    await tx.insert(identitySecurityEvents).values({
      identityId: identity.id,
      seq,
      eventType: 'guardian_set_updated',
      actorCredentialId: null,
      targetCredentialId: null,
      payload,
      assertion: null,
      pqSignature: commitment.subjectSignature,
      prevEventHash,
      eventHash,
      occurredAt,
    })

    return row
  })

  return { guardianSet: formatGuardianSetRow(created) }
}

export async function submitGuardianApproval(params: {
  userId: string
  subjectIdentityId: string
  approval: unknown
}) {
  if (!UUID_RE.test(params.subjectIdentityId)) {
    throw new ProofError(404, 'identity_not_found', 'Subject identity not found')
  }
  const [subject] = await db
    .select()
    .from(identities)
    .where(eq(identities.id, params.subjectIdentityId))
    .limit(1)
  if (!subject) {
    throw new ProofError(404, 'identity_not_found', 'Subject identity not found')
  }

  const [activeSet] = await db
    .select()
    .from(identityGuardianSets)
    .where(and(eq(identityGuardianSets.identityId, subject.id), eq(identityGuardianSets.status, 'active')))
    .orderBy(desc(identityGuardianSets.policyVersion))
    .limit(1)
  if (!activeSet) {
    throw new ProofError(403, 'guardian_not_designated', 'No active guardian recovery set for this identity')
  }

  const raw =
    params.approval && typeof params.approval === 'object'
      ? (params.approval as Record<string, unknown>)
      : null
  const guardianUrn = typeof raw?.guardianIdentity === 'string' ? raw.guardianIdentity : null
  if (!guardianUrn) {
    throw new ProofError(403, 'guardian_not_designated', 'Guardian identity missing from approval')
  }

  // Caller MUST own the designated guardian identity (blocks cross-account spoofing / DoS)
  const [callerGuardian] = await db
    .select()
    .from(identities)
    .where(and(eq(identities.ownerUserId, params.userId), eq(identities.urn, guardianUrn)))
    .limit(1)
  if (!callerGuardian) {
    throw new ProofError(403, 'guardian_not_designated', 'Authenticated user does not own the signing guardian identity')
  }

  const commitment = activeSet.commitmentArtifact as unknown as GuardianSetCommitment
  const isDesignated = commitment.guardians.some(
    (g) => g.guardianIdentity.toLowerCase() === callerGuardian.urn.toLowerCase(),
  )
  if (!isDesignated) {
    throw new ProofError(403, 'guardian_not_designated', 'Identity is not a designated guardian for this subject')
  }

  const subjectManifest = (await getPublicKeyManifest(subject.urn)) as unknown as PublicKeyManifestV1
  const guardianManifest = (await getPublicKeyManifest(callerGuardian.urn)) as unknown as PublicKeyManifestV1

  const approval = params.approval as GuardianRecoveryApproval
  const check = await verifyGuardianRecoveryQuorum(commitment, [approval], {
    subjectManifest,
    guardianManifests: { [callerGuardian.urn]: guardianManifest },
    recoveryRequestId: approval.recoveryRequestId ?? '',
    proposedCredential: approval.proposedCredential ?? {
      credentialId: '',
      algorithm: '',
      keyFingerprint: '',
    },
    challengeNonce: approval.challengeNonce ?? '',
    minPolicyVersion: activeSet.policyVersion,
    nowSeconds: nowSecondsFromClock(),
  })

  if (check.acceptedApprovals.length !== 1) {
    const rej = check.rejectedApprovals[0]
    throw new ProofError(
      400,
      rej?.errorCode ?? check.errorCode ?? 'invalid_guardian_approval',
      rej?.errorMessage ?? check.errorMessage ?? 'Guardian approval failed cryptographic verification',
    )
  }

  const [dup] = await db
    .select({ id: identityGuardianApprovals.id })
    .from(identityGuardianApprovals)
    .where(eq(identityGuardianApprovals.approvalId, approval.approvalId))
    .limit(1)
  if (dup) {
    throw new ProofError(409, 'approval_exists', 'An approval with this approvalId already exists')
  }

  const created = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(identityGuardianApprovals)
      .values({
        approvalId: approval.approvalId,
        guardianSetId: activeSet.id,
        subjectIdentityId: subject.id,
        recoveryRequestId: approval.recoveryRequestId,
        guardianIdentityUrn: approval.guardianIdentity,
        guardianGenesisFingerprint: approval.guardianGenesisFingerprint.toLowerCase(),
        proposedCredentialFingerprint: approval.proposedCredential.keyFingerprint.toLowerCase(),
        challengeNonce: approval.challengeNonce,
        approvalArtifact: approval as unknown as Record<string, unknown>,
        issuedAt: new Date(approval.issuedAt * 1000),
        expiresAt: new Date(approval.expiresAt * 1000),
      })
      .returning()

    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`proof-seq:${subject.id}`}))`)
    const [last] = await tx
      .select({ seq: identitySecurityEvents.seq, eventHash: identitySecurityEvents.eventHash })
      .from(identitySecurityEvents)
      .where(eq(identitySecurityEvents.identityId, subject.id))
      .orderBy(desc(identitySecurityEvents.seq))
      .limit(1)

    const seq = (last?.seq ?? 0) + 1
    const prevEventHash = last?.eventHash ?? null
    const occurredAt = new Date()
    const payload = {
      approvalId: approval.approvalId,
      recoveryRequestId: approval.recoveryRequestId,
      guardianIdentity: approval.guardianIdentity,
      proposedCredentialFingerprint: approval.proposedCredential.keyFingerprint.toLowerCase(),
    }
    const eventHash = computeEventHash({
      identityUrn: subject.urn,
      seq,
      eventType: 'guardian_recovery_approved',
      payload,
      prevEventHash,
      occurredAtIso: occurredAt.toISOString(),
    })

    await tx.insert(identitySecurityEvents).values({
      identityId: subject.id,
      seq,
      eventType: 'guardian_recovery_approved',
      actorCredentialId: null,
      targetCredentialId: null,
      payload,
      assertion: null,
      pqSignature: approval.guardianSignature,
      prevEventHash,
      eventHash,
      occurredAt,
    })

    return row
  })

  return {
    approval: {
      id: created.id,
      approvalId: created.approvalId,
      recoveryRequestId: created.recoveryRequestId,
      guardianIdentityUrn: created.guardianIdentityUrn,
      proposedCredentialFingerprint: created.proposedCredentialFingerprint,
      issuedAt: created.issuedAt.toISOString(),
      expiresAt: created.expiresAt.toISOString(),
    },
  }
}

export async function submitGuardianObjection(params: {
  userId: string
  identityId: string
  objection: unknown
}) {
  const subject = await requireOwnedIdentity(params.userId, params.identityId)
  const [activeSet] = await db
    .select()
    .from(identityGuardianSets)
    .where(and(eq(identityGuardianSets.identityId, subject.id), eq(identityGuardianSets.status, 'active')))
    .orderBy(desc(identityGuardianSets.policyVersion))
    .limit(1)
  if (!activeSet) {
    throw new ProofError(404, 'guardian_set_not_found', 'No active guardian recovery set for this identity')
  }

  const subjectManifest = (await getPublicKeyManifest(subject.urn)) as unknown as PublicKeyManifestV1
  const raw =
    params.objection && typeof params.objection === 'object'
      ? (params.objection as Record<string, unknown>)
      : null
  const recoveryRequestId = typeof raw?.recoveryRequestId === 'string' ? raw.recoveryRequestId : ''

  const check = await verifyGuardianRecoveryQuorum(activeSet.commitmentArtifact, [], {
    subjectManifest,
    guardianManifests: {},
    recoveryRequestId,
    proposedCredential: {
      credentialId: '__objection_check__',
      algorithm: 'ML-DSA-65',
      keyFingerprint: '0'.repeat(96),
    },
    challengeNonce: '0'.repeat(32),
    objections: [params.objection as GuardianRecoveryObjection],
  })

  if (!check.objectedByOwner) {
    throw new ProofError(
      400,
      'invalid_guardian_objection',
      'Owner objection failed cryptographic verification against an active subject credential',
    )
  }

  const objection = params.objection as GuardianRecoveryObjection
  const [dup] = await db
    .select({ id: identityGuardianObjections.id })
    .from(identityGuardianObjections)
    .where(eq(identityGuardianObjections.objectionId, objection.objectionId))
    .limit(1)
  if (dup) {
    throw new ProofError(409, 'objection_exists', 'An objection with this objectionId already exists')
  }

  const created = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(identityGuardianObjections)
      .values({
        objectionId: objection.objectionId,
        subjectIdentityId: subject.id,
        recoveryRequestId: objection.recoveryRequestId,
        reason: objection.reason,
        objectionArtifact: objection as unknown as Record<string, unknown>,
        issuedAt: new Date(objection.issuedAt * 1000),
      })
      .returning()

    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`proof-seq:${subject.id}`}))`)
    const [last] = await tx
      .select({ seq: identitySecurityEvents.seq, eventHash: identitySecurityEvents.eventHash })
      .from(identitySecurityEvents)
      .where(eq(identitySecurityEvents.identityId, subject.id))
      .orderBy(desc(identitySecurityEvents.seq))
      .limit(1)

    const seq = (last?.seq ?? 0) + 1
    const prevEventHash = last?.eventHash ?? null
    const occurredAt = new Date()
    const payload = {
      objectionId: objection.objectionId,
      recoveryRequestId: objection.recoveryRequestId,
      reason: objection.reason,
    }
    const eventHash = computeEventHash({
      identityUrn: subject.urn,
      seq,
      eventType: 'guardian_recovery_objected',
      payload,
      prevEventHash,
      occurredAtIso: occurredAt.toISOString(),
    })

    await tx.insert(identitySecurityEvents).values({
      identityId: subject.id,
      seq,
      eventType: 'guardian_recovery_objected',
      actorCredentialId: null,
      targetCredentialId: null,
      payload,
      assertion: null,
      pqSignature: objection.subjectSignature,
      prevEventHash,
      eventHash,
      occurredAt,
    })

    return row
  })

  return {
    objection: {
      id: created.id,
      objectionId: created.objectionId,
      recoveryRequestId: created.recoveryRequestId,
      reason: created.reason,
      issuedAt: created.issuedAt.toISOString(),
    },
  }
}

export async function evaluateGuardianQuorum(params: {
  userId: string
  identityId: string
  recoveryRequestId: string
  proposedCredential: ProposedRecoveryCredential
  challengeNonce: string
  nowSeconds?: number
}) {
  const subject = await requireOwnedIdentity(params.userId, params.identityId)
  const [activeSet] = await db
    .select()
    .from(identityGuardianSets)
    .where(and(eq(identityGuardianSets.identityId, subject.id), eq(identityGuardianSets.status, 'active')))
    .orderBy(desc(identityGuardianSets.policyVersion))
    .limit(1)
  if (!activeSet) {
    throw new ProofError(404, 'guardian_set_not_found', 'No active guardian recovery set for this identity')
  }

  const commitment = activeSet.commitmentArtifact as unknown as GuardianSetCommitment
  const subjectManifest = (await getPublicKeyManifest(subject.urn)) as unknown as PublicKeyManifestV1

  const guardianManifests: Record<string, PublicKeyManifestV1> = {}
  for (const g of commitment.guardians) {
    try {
      const m = await getPublicKeyManifest(g.guardianIdentity)
      if (m) guardianManifests[g.guardianIdentity] = m as unknown as PublicKeyManifestV1
    } catch {
      // Missing guardian manifest handled safely by verifyGuardianRecoveryQuorum
    }
  }

  const reqApprovals = await db
    .select()
    .from(identityGuardianApprovals)
    .where(
      and(
        eq(identityGuardianApprovals.subjectIdentityId, subject.id),
        eq(identityGuardianApprovals.recoveryRequestId, params.recoveryRequestId),
      ),
    )

  const otherApprovals = await db
    .select()
    .from(identityGuardianApprovals)
    .where(
      and(
        eq(identityGuardianApprovals.subjectIdentityId, subject.id),
        ne(identityGuardianApprovals.recoveryRequestId, params.recoveryRequestId),
      ),
    )

  const objections = await db
    .select()
    .from(identityGuardianObjections)
    .where(
      and(
        eq(identityGuardianObjections.subjectIdentityId, subject.id),
        eq(identityGuardianObjections.recoveryRequestId, params.recoveryRequestId),
      ),
    )

  return verifyGuardianRecoveryQuorum(
    commitment,
    reqApprovals.map((a) => a.approvalArtifact),
    {
      subjectManifest,
      guardianManifests,
      recoveryRequestId: params.recoveryRequestId,
      proposedCredential: params.proposedCredential,
      challengeNonce: params.challengeNonce,
      minPolicyVersion: activeSet.policyVersion,
      objections: objections.map((o) => o.objectionArtifact as unknown as GuardianRecoveryObjection),
      concurrentApprovals: otherApprovals.map((a) => a.approvalArtifact as unknown as GuardianRecoveryApproval),
      nowSeconds: params.nowSeconds ?? nowSecondsFromClock(),
    },
  )
}

/**
 * Lists all active guardian sets where any of the caller's owned Virvi Proof identities is designated
 * as a trusted guardian, along with any submitted approvals for that subject.
 */
export async function listGuardianDuties(userId: string) {
  const myIdentities = await db
    .select({
      id: identities.id,
      urn: identities.urn,
      handle: identities.handle,
      displayName: identities.displayName,
      genesisFingerprint: identities.genesisFingerprint,
    })
    .from(identities)
    .where(eq(identities.ownerUserId, userId))

  if (myIdentities.length === 0) {
    return { duties: [] }
  }

  const myUrns = new Set(myIdentities.map((i) => i.urn))
  const activeSets = await db
    .select({
      set: identityGuardianSets,
      subjectHandle: identities.handle,
      subjectDisplayName: identities.displayName,
      subjectUrn: identities.urn,
      subjectGenesis: identities.genesisFingerprint,
    })
    .from(identityGuardianSets)
    .innerJoin(identities, eq(identities.id, identityGuardianSets.identityId))
    .where(eq(identityGuardianSets.status, 'active'))
    .orderBy(desc(identityGuardianSets.createdAt))

  const duties: Array<{
    guardianSetId: string
    setId: string
    guardianSetHash: string
    policyVersion: number
    threshold: number
    minHoldHours: number
    subjectIdentityId: string
    subjectHandle: string
    subjectDisplayName: string
    subjectUrn: string
    subjectGenesisFingerprint: string
    myGuardianIdentityId: string
    myGuardianHandle: string
    myGuardianUrn: string
    pendingApprovalsCount: number
    createdAt: string
  }> = []

  for (const row of activeSets) {
    const commitment = row.set.commitmentArtifact as unknown as GuardianSetCommitment
    const match = (commitment?.guardians ?? []).find((g) => myUrns.has(g.guardianIdentity))
    if (!match) continue
    const myIdent = myIdentities.find((i) => i.urn === match.guardianIdentity)
    if (!myIdent) continue

    const approvals = await db
      .select({ id: identityGuardianApprovals.id })
      .from(identityGuardianApprovals)
      .where(eq(identityGuardianApprovals.guardianSetId, row.set.id))

    duties.push({
      guardianSetId: row.set.id,
      setId: row.set.setId,
      guardianSetHash: row.set.guardianSetHash,
      policyVersion: row.set.policyVersion,
      threshold: row.set.threshold,
      minHoldHours: row.set.minHoldHours,
      subjectIdentityId: row.set.identityId,
      subjectHandle: row.subjectHandle,
      subjectDisplayName: row.subjectDisplayName,
      subjectUrn: row.subjectUrn,
      subjectGenesisFingerprint: row.subjectGenesis,
      myGuardianIdentityId: myIdent.id,
      myGuardianHandle: myIdent.handle,
      myGuardianUrn: myIdent.urn,
      pendingApprovalsCount: approvals.length,
      createdAt: row.set.createdAt.toISOString(),
    })
  }

  return { duties }
}
