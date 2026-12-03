import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
  type AuthenticatorTransportFuture,
} from '@simplewebauthn/server'
import { isoBase64URL } from '@simplewebauthn/server/helpers'
import {
  base64UrlToBytes,
  computeProofChallengeV1,
  encodeProofFragment,
  verifyProof,
  type PublicKeyManifestV1,
  type VirviProofContext,
  type VirviProofV1,
} from '@virvixr/proof-verify'
import { db } from '../db/connection.js'
import {
  identities,
  identityChallenges,
  identityCredentials,
  identityProofArtifacts,
  identitySecurityEvents,
  identityWebauthnCeremonies,
} from '../db/schema.js'
import { config } from '../config.js'
import {
  CREATE_DOMAIN,
  ENROLL_DOMAIN,
  STEP_UP_DOMAIN,
  canonicalJson,
  computeEventHash,
  computeGenesisFingerprint,
  formatShortFingerprint,
  sha384Hex,
  verifyEventChain,
} from './canonical.js'
import {
  ALLOWED_COSE_ALGS,
  classifyAttestationType,
  classifyStorageClass,
  parseCosePublicKey,
  validateSignCount,
} from './cose.js'
import { isIdentityUrn, validateHandle } from './handles.js'

const CEREMONY_TTL_MS = 5 * 60_000
const STEP_UP_TOKEN_TTL_MS = 5 * 60_000

export type StepUpAction = 'credential_enroll' | 'credential_revoke' | 'profile_update'

export class ProofError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ProofError'
  }
}

function sha384Bytes(input: string): Uint8Array<ArrayBuffer> {
  const buf = createHash('sha384').update(input).digest()
  const ab = new ArrayBuffer(buf.byteLength)
  const out = new Uint8Array(ab)
  out.set(buf)
  return out
}

function cleanText(raw: unknown, maxLen: number, fieldName: string, required = false): string {
  if (raw === undefined || raw === null) {
    if (required) throw new ProofError(400, 'invalid_input', `${fieldName} is required`)
    return ''
  }
  if (typeof raw !== 'string') {
    throw new ProofError(400, 'invalid_input', `${fieldName} must be a string`)
  }
  const trimmed = raw.trim()
  if (required && !trimmed) {
    throw new ProofError(400, 'invalid_input', `${fieldName} is required`)
  }
  if (trimmed.length > maxLen) {
    throw new ProofError(400, 'invalid_input', `${fieldName} must be at most ${maxLen} characters`)
  }
  return trimmed
}

function cleanAvatarUrl(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw !== 'string') throw new ProofError(400, 'invalid_input', 'avatarUrl must be a string')
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.length > 1024) throw new ProofError(400, 'invalid_input', 'avatarUrl is too long')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new ProofError(400, 'invalid_input', 'avatarUrl must be a valid https:// URL')
  }
  if (parsed.protocol !== 'https:') {
    throw new ProofError(400, 'invalid_input', 'avatarUrl must use https://')
  }
  return parsed.toString()
}

function sanitizeAssertion(response: AuthenticationResponseJSON): Record<string, unknown> {
  return {
    credentialId: response.id,
    authenticatorData: response.response.authenticatorData,
    clientDataJSON: response.response.clientDataJSON,
    signature: response.response.signature,
    ...(response.response.userHandle ? { userHandle: response.response.userHandle } : {}),
  }
}

function sanitizeRegistrationAssertion(response: RegistrationResponseJSON): Record<string, unknown> {
  return {
    credentialId: response.id,
    clientDataJSON: response.response.clientDataJSON,
    attestationObject: response.response.attestationObject,
  }
}

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0]

async function appendSecurityEvent(
  tx: DbTx,
  params: {
    identityId: string
    identityUrn: string
    eventType: 'identity_created' | 'credential_enrolled' | 'credential_revoked' | 'profile_updated' | 'incident_notice'
    actorCredentialId: string | null
    targetCredentialId: string | null
    payload: Record<string, unknown>
    assertion: Record<string, unknown> | null
    occurredAt?: Date
  },
) {
  const [last] = await tx
    .select({ seq: identitySecurityEvents.seq, eventHash: identitySecurityEvents.eventHash })
    .from(identitySecurityEvents)
    .where(eq(identitySecurityEvents.identityId, params.identityId))
    .orderBy(desc(identitySecurityEvents.seq))
    .limit(1)

  const seq = (last?.seq ?? 0) + 1
  const prevEventHash = last?.eventHash ?? null
  const occurredAt = params.occurredAt ?? new Date()
  const eventHash = computeEventHash({
    identityUrn: params.identityUrn,
    seq,
    eventType: params.eventType,
    payload: params.payload,
    prevEventHash,
    occurredAtIso: occurredAt.toISOString(),
  })

  const [created] = await tx
    .insert(identitySecurityEvents)
    .values({
      identityId: params.identityId,
      seq,
      eventType: params.eventType,
      actorCredentialId: params.actorCredentialId,
      targetCredentialId: params.targetCredentialId,
      payload: params.payload,
      assertion: params.assertion,
      prevEventHash,
      eventHash,
      occurredAt,
    })
    .returning()

  return created
}

function formatPublicCredential(c: typeof identityCredentials.$inferSelect) {
  return {
    id: c.id,
    reference: `cred_${c.id}`,
    label: c.label,
    kind: c.kind,
    algorithm: c.algorithm,
    publicKeyCose: c.publicKeyCose,
    publicKeyJwk: c.publicKeyJwk,
    keyFingerprint: c.keyFingerprint,
    shortKeyFingerprint: formatShortFingerprint(c.keyFingerprint),
    aaguid: c.aaguid,
    backupEligible: c.backupEligible,
    backupState: c.backupState,
    storageClass: c.storageClass,
    attestationType: c.attestationType,
    transports: c.transports,
    status: c.status,
    isGenesis: c.isGenesis,
    authorizedByCredentialId: c.authorizedByCredentialId,
    revokedAt: c.revokedAt ? c.revokedAt.toISOString() : null,
    revokeReason: c.revokeReason,
    revokedByCredentialId: c.revokedByCredentialId,
    createdAt: c.createdAt.toISOString(),
  }
}

function formatPublicEvent(e: typeof identitySecurityEvents.$inferSelect) {
  return {
    id: e.id,
    seq: e.seq,
    eventType: e.eventType,
    actorCredentialId: e.actorCredentialId,
    targetCredentialId: e.targetCredentialId,
    payload: e.payload,
    prevEventHash: e.prevEventHash,
    eventHash: e.eventHash,
    occurredAt: e.occurredAt.toISOString(),
    hasAssertion: e.assertion !== null,
  }
}

// ── 1. Identity Creation Ceremony (Requires Fresh WebAuthn UV) ──────────────

export async function startIdentityCreation(params: {
  userId: string
  handle: unknown
  displayName: unknown
  bio?: unknown
  avatarUrl?: unknown
  credentialLabel?: unknown
}) {
  const checked = validateHandle(params.handle)
  if (!checked.ok) {
    throw new ProofError(400, 'invalid_handle', checked.error)
  }
  const displayName = cleanText(params.displayName, 80, 'displayName', true)
  const bio = cleanText(params.bio, 500, 'bio', false)
  const avatarUrl = cleanAvatarUrl(params.avatarUrl)
  const credentialLabel = cleanText(params.credentialLabel, 80, 'credentialLabel', false) || 'Primary Passkey'

  // Enforce per-account cap and handle uniqueness before creating a ceremony
  const existingOwned = await db
    .select({ id: identities.id })
    .from(identities)
    .where(eq(identities.ownerUserId, params.userId))
  if (existingOwned.length >= config.proof.maxIdentitiesPerUser) {
    throw new ProofError(
      409,
      'identity_limit_reached',
      `You can manage up to ${config.proof.maxIdentitiesPerUser} Virvi Proof identities per account`,
    )
  }

  const [taken] = await db
    .select({ id: identities.id })
    .from(identities)
    .where(eq(identities.handle, checked.handle))
    .limit(1)
  if (taken) {
    throw new ProofError(409, 'handle_taken', 'That handle is already claimed')
  }

  const identityId = randomUUID()
  const identityUrn = `urn:virvi:identity:${identityId}`
  const nonce = randomBytes(32).toString('base64url')
  const actionContext = {
    identityId,
    identityUrn,
    handle: checked.handle,
    displayName,
    bio,
    avatarUrl,
    credentialLabel,
  }
  const challengeBytes = sha384Bytes(
    canonicalJson({ domain: CREATE_DOMAIN, nonce, actionContext }),
  )

  const options = await generateRegistrationOptions({
    rpName: config.proof.rpName,
    rpID: config.proof.rpId,
    userID: new TextEncoder().encode(identityUrn),
    userName: checked.handle,
    userDisplayName: displayName,
    challenge: challengeBytes,
    attestationType: 'none',
    supportedAlgorithmIDs: [...ALLOWED_COSE_ALGS],
    authenticatorSelection: {
      residentKey: 'preferred',
      userVerification: 'required',
    },
    timeout: CEREMONY_TTL_MS,
  })

  const expiresAt = new Date(Date.now() + CEREMONY_TTL_MS)
  const [ceremony] = await db
    .insert(identityWebauthnCeremonies)
    .values({
      userId: params.userId,
      identityId: null,
      purpose: 'identity_create',
      challengeHash: sha384Hex(options.challenge),
      challenge: options.challenge,
      actionContext,
      expiresAt,
    })
    .returning()

  return {
    ceremonyId: ceremony.id,
    expiresAt: expiresAt.toISOString(),
    options,
  }
}

export async function finishIdentityCreation(params: {
  userId: string
  ceremonyId: string
  response: RegistrationResponseJSON
}) {
  if (!params.ceremonyId || typeof params.ceremonyId !== 'string') {
    throw new ProofError(400, 'invalid_ceremony', 'ceremonyId is required')
  }
  if (!params.response || typeof params.response !== 'object' || typeof params.response.id !== 'string' || !params.response.response) {
    throw new ProofError(400, 'invalid_webauthn_response', 'Valid WebAuthn registration response is required')
  }

  const [ceremony] = await db
    .update(identityWebauthnCeremonies)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(identityWebauthnCeremonies.id, params.ceremonyId),
        eq(identityWebauthnCeremonies.userId, params.userId),
        eq(identityWebauthnCeremonies.purpose, 'identity_create'),
        isNull(identityWebauthnCeremonies.consumedAt),
        gt(identityWebauthnCeremonies.expiresAt, new Date()),
      ),
    )
    .returning()

  if (!ceremony) {
    throw new ProofError(410, 'ceremony_expired_or_used', 'Registration ceremony expired or already used')
  }

  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>
  try {
    verification = await verifyRegistrationResponse({
      response: params.response,
      expectedChallenge: ceremony.challenge,
      expectedOrigin: config.proof.expectedOrigins,
      expectedRPID: config.proof.rpId,
      requireUserVerification: true,
    })
  } catch (err) {
    throw new ProofError(
      400,
      'webauthn_verification_failed',
      err instanceof Error ? err.message : 'WebAuthn registration verification failed',
    )
  }

  if (!verification.verified || !verification.registrationInfo) {
    throw new ProofError(400, 'webauthn_verification_failed', 'WebAuthn registration could not be verified')
  }
  if (!verification.registrationInfo.userVerified) {
    throw new ProofError(403, 'user_verification_required', 'Fresh biometric or PIN user verification is required')
  }

  const info = verification.registrationInfo
  let parsedKey: ReturnType<typeof parseCosePublicKey>
  try {
    parsedKey = parseCosePublicKey(info.credential.publicKey)
  } catch (err) {
    throw new ProofError(
      400,
      'unsupported_algorithm',
      err instanceof Error ? err.message : 'Unsupported signing key algorithm',
    )
  }

  const publicKeyCose = isoBase64URL.fromBuffer(info.credential.publicKey)
  const keyFingerprint = sha384Hex(publicKeyCose)
  const storage = classifyStorageClass({
    credentialDeviceType: info.credentialDeviceType,
    credentialBackedUp: info.credentialBackedUp,
  })
  const attestationType = classifyAttestationType(info.fmt)

  const ctx = ceremony.actionContext as {
    identityId: string
    identityUrn: string
    handle: string
    displayName: string
    bio: string
    avatarUrl: string | null
    credentialLabel: string
  }

  const now = new Date()
  const genesisFingerprint = computeGenesisFingerprint({
    urn: ctx.identityUrn,
    genesisPublicKeyCose: publicKeyCose,
    createdAtIso: now.toISOString(),
  })

  try {
    return await db.transaction(async (tx) => {
      const [identity] = await tx
        .insert(identities)
        .values({
          id: ctx.identityId,
          urn: ctx.identityUrn,
          ownerUserId: params.userId,
          handle: ctx.handle,
          displayName: ctx.displayName,
          bio: ctx.bio,
          avatarUrl: ctx.avatarUrl,
          genesisFingerprint,
          status: 'active',
          createdAt: now,
          updatedAt: now,
        })
        .returning()

      const [credential] = await tx
        .insert(identityCredentials)
        .values({
          identityId: identity.id,
          credentialId: info.credential.id,
          label: ctx.credentialLabel,
          kind: 'webauthn',
          algorithm: parsedKey.algorithm,
          publicKeyCose,
          publicKeyJwk: parsedKey.jwk,
          keyFingerprint,
          aaguid: info.aaguid || '00000000-0000-0000-0000-000000000000',
          backupEligible: storage.backupEligible,
          backupState: storage.backupState,
          storageClass: storage.storageClass,
          attestationType,
          transports: info.credential.transports ?? [],
          signCount: info.credential.counter,
          status: 'active',
          isGenesis: true,
          authorizedByCredentialId: null,
          createdAt: now,
        })
        .returning()

      const event = await appendSecurityEvent(tx, {
        identityId: identity.id,
        identityUrn: identity.urn,
        eventType: 'identity_created',
        actorCredentialId: credential.id,
        targetCredentialId: credential.id,
        payload: {
          handle: identity.handle,
          displayName: identity.displayName,
          genesisFingerprint,
          credentialRef: `cred_${credential.id}`,
          keyFingerprint,
          algorithm: credential.algorithm,
          storageClass: credential.storageClass,
          attestationType: credential.attestationType,
        },
        assertion: sanitizeRegistrationAssertion(params.response),
        occurredAt: now,
      })

      return {
        identity: {
          id: identity.id,
          urn: identity.urn,
          handle: identity.handle,
          displayName: identity.displayName,
          bio: identity.bio,
          avatarUrl: identity.avatarUrl,
          genesisFingerprint: identity.genesisFingerprint,
          shortGenesisFingerprint: formatShortFingerprint(identity.genesisFingerprint),
          status: identity.status,
          createdAt: identity.createdAt.toISOString(),
        },
        credential: formatPublicCredential(credential),
        event: formatPublicEvent(event),
      }
    })
  } catch (err) {
    const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code
    if (code === '23505') {
      throw new ProofError(409, 'conflict', 'Handle or credential is already registered')
    }
    throw err
  }
}

// ── 2. Fresh WebAuthn UV Step-Up Authorization ──────────────────────────────

async function loadOwnedIdentity(userId: string, identityId: string) {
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

export async function startStepUp(params: {
  userId: string
  identityId: string
  action: StepUpAction
  targetCredentialId?: string
}) {
  if (!['credential_enroll', 'credential_revoke', 'profile_update'].includes(params.action)) {
    throw new ProofError(400, 'invalid_action', 'Unsupported step-up action')
  }
  const identity = await loadOwnedIdentity(params.userId, params.identityId)

  const activeCreds = await db
    .select()
    .from(identityCredentials)
    .where(
      and(
        eq(identityCredentials.identityId, identity.id),
        eq(identityCredentials.status, 'active'),
        eq(identityCredentials.kind, 'webauthn'),
      ),
    )

  if (activeCreds.length === 0) {
    throw new ProofError(409, 'no_active_credentials', 'Identity has no active WebAuthn credentials')
  }

  if (params.action === 'credential_revoke') {
    if (!params.targetCredentialId) {
      throw new ProofError(400, 'invalid_input', 'targetCredentialId is required for credential_revoke')
    }
    if (activeCreds.length <= 1) {
      throw new ProofError(
        409,
        'last_active_credential',
        'Cannot revoke the last active credential on an identity. Enroll another credential first.',
      )
    }
    if (!activeCreds.some((c) => c.id === params.targetCredentialId)) {
      throw new ProofError(404, 'credential_not_found', 'Target active credential not found on this identity')
    }
  }

  const nonce = randomBytes(32).toString('base64url')
  const actionContext: Record<string, unknown> = {
    action: params.action,
    identityUrn: identity.urn,
    ...(params.targetCredentialId ? { targetCredentialId: params.targetCredentialId } : {}),
  }
  const challengeBytes = sha384Bytes(
    canonicalJson({ domain: STEP_UP_DOMAIN, nonce, actionContext }),
  )

  const options = await generateAuthenticationOptions({
    rpID: config.proof.rpId,
    challenge: challengeBytes,
    userVerification: 'required',
    timeout: CEREMONY_TTL_MS,
    allowCredentials: activeCreds.map((c) => ({
      id: c.credentialId,
      transports: (c.transports as AuthenticatorTransportFuture[]) || undefined,
    })),
  })

  const expiresAt = new Date(Date.now() + CEREMONY_TTL_MS)
  const [ceremony] = await db
    .insert(identityWebauthnCeremonies)
    .values({
      userId: params.userId,
      identityId: identity.id,
      purpose: 'step_up',
      challengeHash: sha384Hex(options.challenge),
      challenge: options.challenge,
      actionContext,
      expiresAt,
    })
    .returning()

  return {
    ceremonyId: ceremony.id,
    expiresAt: expiresAt.toISOString(),
    options,
  }
}

export async function finishStepUp(params: {
  userId: string
  identityId: string
  ceremonyId: string
  response: AuthenticationResponseJSON
}) {
  if (!params.ceremonyId || typeof params.ceremonyId !== 'string') {
    throw new ProofError(400, 'invalid_ceremony', 'ceremonyId is required')
  }
  if (!params.response || typeof params.response !== 'object' || typeof params.response.id !== 'string' || !params.response.response) {
    throw new ProofError(400, 'invalid_webauthn_response', 'Valid WebAuthn authentication response is required')
  }
  const identity = await loadOwnedIdentity(params.userId, params.identityId)

  const [ceremony] = await db
    .update(identityWebauthnCeremonies)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(identityWebauthnCeremonies.id, params.ceremonyId),
        eq(identityWebauthnCeremonies.userId, params.userId),
        eq(identityWebauthnCeremonies.identityId, identity.id),
        eq(identityWebauthnCeremonies.purpose, 'step_up'),
        isNull(identityWebauthnCeremonies.consumedAt),
        gt(identityWebauthnCeremonies.expiresAt, new Date()),
      ),
    )
    .returning()

  if (!ceremony) {
    throw new ProofError(410, 'ceremony_expired_or_used', 'Step-up ceremony expired or already used')
  }

  const [cred] = await db
    .select()
    .from(identityCredentials)
    .where(
      and(
        eq(identityCredentials.identityId, identity.id),
        eq(identityCredentials.credentialId, params.response.id),
        eq(identityCredentials.status, 'active'),
      ),
    )
    .limit(1)

  if (!cred) {
    throw new ProofError(403, 'credential_not_authorized', 'Credential is not an active signing credential for this identity')
  }

  let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>
  try {
    verification = await verifyAuthenticationResponse({
      response: params.response,
      expectedChallenge: ceremony.challenge,
      expectedOrigin: config.proof.expectedOrigins,
      expectedRPID: config.proof.rpId,
      requireUserVerification: true,
      credential: {
        id: cred.credentialId,
        publicKey: isoBase64URL.toBuffer(cred.publicKeyCose),
        // Synced passkeys do not guarantee monotonic counters; validate device-bound counters strictly
        counter: cred.storageClass === 'synced' ? 0 : cred.signCount,
        transports: (cred.transports as AuthenticatorTransportFuture[]) || undefined,
      },
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'WebAuthn step-up verification failed'
    if (/counter/i.test(msg)) {
      throw new ProofError(409, 'counter_regression', msg)
    }
    throw new ProofError(400, 'webauthn_verification_failed', msg)
  }

  if (!verification.verified || !verification.authenticationInfo.userVerified) {
    throw new ProofError(403, 'user_verification_required', 'Fresh biometric or PIN user verification is required')
  }

  const counterCheck = validateSignCount({
    storageClass: cred.storageClass,
    previousCount: cred.signCount,
    newCount: verification.authenticationInfo.newCounter,
  })
  if (!counterCheck.ok) {
    throw new ProofError(409, 'counter_regression', counterCheck.error)
  }

  const stepUpToken = randomBytes(32).toString('base64url')
  const stepUpTokenHash = sha384Hex(stepUpToken)
  const tokenExpiresAt = new Date(Date.now() + STEP_UP_TOKEN_TTL_MS)

  await db.transaction(async (tx) => {
    await tx
      .update(identityCredentials)
      .set({
        signCount: counterCheck.nextCount,
        lastUsedAt: new Date(),
      })
      .where(eq(identityCredentials.id, cred.id))

    await tx
      .update(identityWebauthnCeremonies)
      .set({
        stepUpTokenHash,
        stepUpCredentialId: cred.id,
        stepUpAssertion: sanitizeAssertion(params.response),
        expiresAt: tokenExpiresAt,
      })
      .where(eq(identityWebauthnCeremonies.id, ceremony.id))
  })

  return {
    stepUpToken,
    action: ceremony.actionContext.action as StepUpAction,
    credentialId: cred.id,
    expiresAt: tokenExpiresAt.toISOString(),
  }
}

async function consumeStepUpToken(
  tx: DbTx,
  params: {
    userId: string
    identityId: string
    stepUpToken: string
    expectedAction: StepUpAction
    expectedTargetCredentialId?: string
  },
) {
  if (!params.stepUpToken || typeof params.stepUpToken !== 'string') {
    throw new ProofError(
      403,
      'step_up_required',
      'Fresh WebAuthn user verification (step-up) is required for this operation',
    )
  }
  const tokenHash = sha384Hex(params.stepUpToken)
  const [row] = await tx
    .update(identityWebauthnCeremonies)
    .set({ stepUpConsumedAt: new Date() })
    .where(
      and(
        eq(identityWebauthnCeremonies.stepUpTokenHash, tokenHash),
        eq(identityWebauthnCeremonies.userId, params.userId),
        eq(identityWebauthnCeremonies.identityId, params.identityId),
        eq(identityWebauthnCeremonies.purpose, 'step_up'),
        isNull(identityWebauthnCeremonies.stepUpConsumedAt),
        gt(identityWebauthnCeremonies.expiresAt, new Date()),
      ),
    )
    .returning()

  if (!row || !row.stepUpCredentialId) {
    throw new ProofError(403, 'step_up_invalid_or_expired', 'Step-up authorization expired, invalid, or already used')
  }
  if (row.actionContext.action !== params.expectedAction) {
    throw new ProofError(403, 'step_up_action_mismatch', 'Step-up authorization was issued for a different action')
  }
  if (
    params.expectedTargetCredentialId &&
    row.actionContext.targetCredentialId !== params.expectedTargetCredentialId
  ) {
    throw new ProofError(403, 'step_up_target_mismatch', 'Step-up authorization does not match the target credential')
  }
  return {
    authorizingCredentialId: row.stepUpCredentialId,
    assertion: row.stepUpAssertion ?? null,
  }
}

// ── 3. Additional Credential Enrollment (Step-Up + New UV Registration) ────

export async function startCredentialEnrollment(params: {
  userId: string
  identityId: string
  stepUpToken: string
  label?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  if (!params.stepUpToken || typeof params.stepUpToken !== 'string') {
    throw new ProofError(
      403,
      'step_up_required',
      'Fresh WebAuthn user verification from an existing credential is required before enrolling a new credential',
    )
  }
  const label = cleanText(params.label, 80, 'label', false) || 'Additional Passkey / Security Key'

  // Pre-check that stepUpToken is valid and unconsumed (it will be consumed atomically on finish)
  const tokenHash = sha384Hex(params.stepUpToken)
  const [stepUpRow] = await db
    .select()
    .from(identityWebauthnCeremonies)
    .where(
      and(
        eq(identityWebauthnCeremonies.stepUpTokenHash, tokenHash),
        eq(identityWebauthnCeremonies.userId, params.userId),
        eq(identityWebauthnCeremonies.identityId, identity.id),
        eq(identityWebauthnCeremonies.purpose, 'step_up'),
        isNull(identityWebauthnCeremonies.stepUpConsumedAt),
        gt(identityWebauthnCeremonies.expiresAt, new Date()),
      ),
    )
    .limit(1)

  if (!stepUpRow || stepUpRow.actionContext.action !== 'credential_enroll') {
    throw new ProofError(403, 'step_up_invalid_or_expired', 'Valid step-up authorization for credential_enroll is required')
  }

  const existingCreds = await db
    .select({
      credentialId: identityCredentials.credentialId,
      transports: identityCredentials.transports,
    })
    .from(identityCredentials)
    .where(eq(identityCredentials.identityId, identity.id))

  const nonce = randomBytes(32).toString('base64url')
  const actionContext = { label, stepUpCeremonyId: stepUpRow.id }
  const challengeBytes = sha384Bytes(
    canonicalJson({ domain: ENROLL_DOMAIN, identityUrn: identity.urn, nonce, actionContext }),
  )

  const options = await generateRegistrationOptions({
    rpName: config.proof.rpName,
    rpID: config.proof.rpId,
    userID: new TextEncoder().encode(identity.urn),
    userName: identity.handle,
    userDisplayName: identity.displayName,
    challenge: challengeBytes,
    attestationType: 'none',
    supportedAlgorithmIDs: [...ALLOWED_COSE_ALGS],
    excludeCredentials: existingCreds.map((c) => ({
      id: c.credentialId,
      transports: (c.transports as AuthenticatorTransportFuture[]) || undefined,
    })),
    authenticatorSelection: {
      residentKey: 'preferred',
      userVerification: 'required',
    },
    timeout: CEREMONY_TTL_MS,
  })

  const expiresAt = new Date(Date.now() + CEREMONY_TTL_MS)
  const [ceremony] = await db
    .insert(identityWebauthnCeremonies)
    .values({
      userId: params.userId,
      identityId: identity.id,
      purpose: 'credential_enroll',
      challengeHash: sha384Hex(options.challenge),
      challenge: options.challenge,
      actionContext,
      expiresAt,
    })
    .returning()

  return {
    ceremonyId: ceremony.id,
    expiresAt: expiresAt.toISOString(),
    options,
  }
}

export async function finishCredentialEnrollment(params: {
  userId: string
  identityId: string
  ceremonyId: string
  stepUpToken: string
  response: RegistrationResponseJSON
}) {
  if (!params.ceremonyId || typeof params.ceremonyId !== 'string') {
    throw new ProofError(400, 'invalid_ceremony', 'ceremonyId is required')
  }
  if (!params.response || typeof params.response !== 'object' || typeof params.response.id !== 'string' || !params.response.response) {
    throw new ProofError(400, 'invalid_webauthn_response', 'Valid WebAuthn registration response is required')
  }
  const identity = await loadOwnedIdentity(params.userId, params.identityId)

  const [ceremony] = await db
    .update(identityWebauthnCeremonies)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(identityWebauthnCeremonies.id, params.ceremonyId),
        eq(identityWebauthnCeremonies.userId, params.userId),
        eq(identityWebauthnCeremonies.identityId, identity.id),
        eq(identityWebauthnCeremonies.purpose, 'credential_enroll'),
        isNull(identityWebauthnCeremonies.consumedAt),
        gt(identityWebauthnCeremonies.expiresAt, new Date()),
      ),
    )
    .returning()

  if (!ceremony) {
    throw new ProofError(410, 'ceremony_expired_or_used', 'Enrollment ceremony expired or already used')
  }

  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>
  try {
    verification = await verifyRegistrationResponse({
      response: params.response,
      expectedChallenge: ceremony.challenge,
      expectedOrigin: config.proof.expectedOrigins,
      expectedRPID: config.proof.rpId,
      requireUserVerification: true,
    })
  } catch (err) {
    throw new ProofError(
      400,
      'webauthn_verification_failed',
      err instanceof Error ? err.message : 'WebAuthn enrollment verification failed',
    )
  }

  if (!verification.verified || !verification.registrationInfo || !verification.registrationInfo.userVerified) {
    throw new ProofError(403, 'user_verification_required', 'Fresh biometric or PIN user verification is required')
  }

  const info = verification.registrationInfo
  let parsedKey: ReturnType<typeof parseCosePublicKey>
  try {
    parsedKey = parseCosePublicKey(info.credential.publicKey)
  } catch (err) {
    throw new ProofError(
      400,
      'unsupported_algorithm',
      err instanceof Error ? err.message : 'Unsupported signing key algorithm',
    )
  }

  const publicKeyCose = isoBase64URL.fromBuffer(info.credential.publicKey)
  const keyFingerprint = sha384Hex(publicKeyCose)
  const storage = classifyStorageClass({
    credentialDeviceType: info.credentialDeviceType,
    credentialBackedUp: info.credentialBackedUp,
  })
  const attestationType = classifyAttestationType(info.fmt)
  const label = (ceremony.actionContext.label as string) || 'Additional Passkey'

  try {
    return await db.transaction(async (tx) => {
      // Lock identity row to serialize sequence numbers and active credential state
      await tx.execute(sql`SELECT id FROM identities WHERE id = ${identity.id} FOR UPDATE`)

      const stepUp = await consumeStepUpToken(tx, {
        userId: params.userId,
        identityId: identity.id,
        stepUpToken: params.stepUpToken,
        expectedAction: 'credential_enroll',
      })

      const [credential] = await tx
        .insert(identityCredentials)
        .values({
          identityId: identity.id,
          credentialId: info.credential.id,
          label,
          kind: 'webauthn',
          algorithm: parsedKey.algorithm,
          publicKeyCose,
          publicKeyJwk: parsedKey.jwk,
          keyFingerprint,
          aaguid: info.aaguid || '00000000-0000-0000-0000-000000000000',
          backupEligible: storage.backupEligible,
          backupState: storage.backupState,
          storageClass: storage.storageClass,
          attestationType,
          transports: info.credential.transports ?? [],
          signCount: info.credential.counter,
          status: 'active',
          isGenesis: false,
          authorizedByCredentialId: stepUp.authorizingCredentialId,
        })
        .returning()

      const event = await appendSecurityEvent(tx, {
        identityId: identity.id,
        identityUrn: identity.urn,
        eventType: 'credential_enrolled',
        actorCredentialId: stepUp.authorizingCredentialId,
        targetCredentialId: credential.id,
        payload: {
          credentialRef: `cred_${credential.id}`,
          label: credential.label,
          keyFingerprint,
          algorithm: credential.algorithm,
          storageClass: credential.storageClass,
          attestationType: credential.attestationType,
          authorizedByCredentialRef: `cred_${stepUp.authorizingCredentialId}`,
        },
        assertion: stepUp.assertion,
      })

      return {
        credential: formatPublicCredential(credential),
        event: formatPublicEvent(event),
      }
    })
  } catch (err) {
    if (err instanceof ProofError) throw err
    const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code
    if (code === '23505') {
      throw new ProofError(409, 'credential_exists', 'This authenticator credential is already registered')
    }
    throw err
  }
}

// ── 4. Credential Revocation (Requires Step-Up, Never Last Credential) ─────

export async function revokeCredential(params: {
  userId: string
  identityId: string
  credentialId: string
  stepUpToken: string
  reason?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  const reason = cleanText(params.reason, 240, 'reason', false) || 'Revoked by identity controller'

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM identities WHERE id = ${identity.id} FOR UPDATE`)

    const active = await tx
      .select()
      .from(identityCredentials)
      .where(
        and(
          eq(identityCredentials.identityId, identity.id),
          eq(identityCredentials.status, 'active'),
        ),
      )

    const target = active.find((c) => c.id === params.credentialId)
    if (!target) {
      throw new ProofError(404, 'credential_not_found', 'Active credential not found on this identity')
    }
    if (active.length <= 1) {
      throw new ProofError(
        409,
        'last_active_credential',
        'Cannot revoke the last active credential on an identity. Enroll another credential first.',
      )
    }

    const stepUp = await consumeStepUpToken(tx, {
      userId: params.userId,
      identityId: identity.id,
      stepUpToken: params.stepUpToken,
      expectedAction: 'credential_revoke',
      expectedTargetCredentialId: params.credentialId,
    })

    const now = new Date()
    const [revoked] = await tx
      .update(identityCredentials)
      .set({
        status: 'revoked',
        revokedAt: now,
        revokeReason: reason,
        revokedByCredentialId: stepUp.authorizingCredentialId,
      })
      .where(eq(identityCredentials.id, target.id))
      .returning()

    const event = await appendSecurityEvent(tx, {
      identityId: identity.id,
      identityUrn: identity.urn,
      eventType: 'credential_revoked',
      actorCredentialId: stepUp.authorizingCredentialId,
      targetCredentialId: revoked.id,
      payload: {
        credentialRef: `cred_${revoked.id}`,
        keyFingerprint: revoked.keyFingerprint,
        reason,
        revokedByCredentialRef: `cred_${stepUp.authorizingCredentialId}`,
      },
      assertion: stepUp.assertion,
      occurredAt: now,
    })

    return {
      credential: formatPublicCredential(revoked),
      event: formatPublicEvent(event),
    }
  })
}

// ── 5. Profile Metadata Update (Requires Step-Up) ───────────────────────────

export async function updateIdentityProfile(params: {
  userId: string
  identityId: string
  stepUpToken: string
  displayName?: unknown
  bio?: unknown
  avatarUrl?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  const displayName =
    params.displayName !== undefined
      ? cleanText(params.displayName, 80, 'displayName', true)
      : identity.displayName
  const bio = params.bio !== undefined ? cleanText(params.bio, 500, 'bio', false) : identity.bio
  const avatarUrl =
    params.avatarUrl !== undefined ? cleanAvatarUrl(params.avatarUrl) : identity.avatarUrl

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM identities WHERE id = ${identity.id} FOR UPDATE`)

    const stepUp = await consumeStepUpToken(tx, {
      userId: params.userId,
      identityId: identity.id,
      stepUpToken: params.stepUpToken,
      expectedAction: 'profile_update',
    })

    const now = new Date()
    const [updated] = await tx
      .update(identities)
      .set({ displayName, bio, avatarUrl, updatedAt: now })
      .where(eq(identities.id, identity.id))
      .returning()

    const event = await appendSecurityEvent(tx, {
      identityId: identity.id,
      identityUrn: identity.urn,
      eventType: 'profile_updated',
      actorCredentialId: stepUp.authorizingCredentialId,
      targetCredentialId: null,
      payload: {
        displayName: updated.displayName,
        bioChanged: bio !== identity.bio,
        avatarChanged: avatarUrl !== identity.avatarUrl,
      },
      assertion: stepUp.assertion,
      occurredAt: now,
    })

    return {
      identity: {
        id: updated.id,
        urn: updated.urn,
        handle: updated.handle,
        displayName: updated.displayName,
        bio: updated.bio,
        avatarUrl: updated.avatarUrl,
        genesisFingerprint: updated.genesisFingerprint,
        shortGenesisFingerprint: formatShortFingerprint(updated.genesisFingerprint),
        status: updated.status,
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString(),
      },
      event: formatPublicEvent(event),
    }
  })
}

// ── 6. Queries: My Identities, Public Profile, Downloadable Manifest ───────

export async function listUserIdentities(userId: string) {
  const rows = await db
    .select()
    .from(identities)
    .where(eq(identities.ownerUserId, userId))
    .orderBy(desc(identities.createdAt))

  const result: Array<{
    id: string
    urn: string
    handle: string
    displayName: string
    bio: string
    avatarUrl: string | null
    genesisFingerprint: string
    shortGenesisFingerprint: string
    status: 'active' | 'locked' | 'retired'
    createdAt: string
    updatedAt: string
    credentials: ReturnType<typeof formatPublicCredential>[]
    continuityLog: ReturnType<typeof formatPublicEvent>[]
    chainIntegrity: ReturnType<typeof verifyEventChain>
  }> = []
  for (const row of rows) {
    const creds = await db
      .select()
      .from(identityCredentials)
      .where(eq(identityCredentials.identityId, row.id))
      .orderBy(identityCredentials.createdAt)
    const events = await db
      .select()
      .from(identitySecurityEvents)
      .where(eq(identitySecurityEvents.identityId, row.id))
      .orderBy(identitySecurityEvents.seq)
    const chain = verifyEventChain(row.urn, events)
    result.push({
      id: row.id,
      urn: row.urn,
      handle: row.handle,
      displayName: row.displayName,
      bio: row.bio,
      avatarUrl: row.avatarUrl,
      genesisFingerprint: row.genesisFingerprint,
      shortGenesisFingerprint: formatShortFingerprint(row.genesisFingerprint),
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      credentials: creds.map(formatPublicCredential),
      continuityLog: events.map(formatPublicEvent),
      chainIntegrity: chain,
    })
  }
  return result
}

async function resolvePublicIdentity(handleOrUrn: string) {
  const trimmed = handleOrUrn.trim()
  if (!trimmed) return null
  if (isIdentityUrn(trimmed)) {
    const [row] = await db
      .select()
      .from(identities)
      .where(eq(identities.urn, trimmed.toLowerCase()))
      .limit(1)
    return row ?? null
  }
  const [row] = await db
    .select()
    .from(identities)
    .where(eq(identities.handle, trimmed.toLowerCase()))
    .limit(1)
  return row ?? null
}

export async function getPublicProfile(handleOrUrn: string) {
  const row = await resolvePublicIdentity(handleOrUrn)
  if (!row) return null

  const creds = await db
    .select()
    .from(identityCredentials)
    .where(eq(identityCredentials.identityId, row.id))
    .orderBy(identityCredentials.createdAt)

  const events = await db
    .select()
    .from(identitySecurityEvents)
    .where(eq(identitySecurityEvents.identityId, row.id))
    .orderBy(identitySecurityEvents.seq)

  const chain = verifyEventChain(row.urn, events)
  const formattedCreds = creds.map(formatPublicCredential)
  const activeCount = formattedCreds.filter((c) => c.status === 'active').length
  const deviceBoundCount = formattedCreds.filter(
    (c) => c.status === 'active' && c.storageClass === 'device_bound',
  ).length
  const syncedCount = formattedCreds.filter(
    (c) => c.status === 'active' && c.storageClass === 'synced',
  ).length

  return {
    issuer: config.proof.issuer,
    rpId: config.proof.rpId,
    identity: {
      urn: row.urn,
      handle: row.handle,
      displayName: row.displayName,
      bio: row.bio,
      avatarUrl: row.avatarUrl,
      genesisFingerprint: row.genesisFingerprint,
      shortGenesisFingerprint: formatShortFingerprint(row.genesisFingerprint),
      status: row.status,
      createdAt: row.createdAt.toISOString(),
    },
    continuity: {
      hashAlgorithm: 'SHA-384',
      eventCount: events.length,
      chainValid: chain.valid,
      brokenAtSeq: chain.brokenAtSeq,
      activeCredentialCount: activeCount,
      deviceBoundCredentialCount: deviceBoundCount,
      syncedCredentialCount: syncedCount,
      revokedCredentialCount: formattedCreds.length - activeCount,
    },
    credentials: formattedCreds,
    continuityLog: events.map(formatPublicEvent),
    manifestUrl: `${config.proof.issuer}/api/proof/profiles/${encodeURIComponent(row.handle)}/manifest.json`,
  }
}

export async function getPublicKeyManifest(handleOrUrn: string) {
  const profile = await getPublicProfile(handleOrUrn)
  if (!profile) return null
  return {
    manifestVersion: 1 as const,
    hashAlgorithm: 'SHA-384',
    issuer: profile.issuer,
    rpId: profile.rpId,
    exportedAt: new Date().toISOString(),
    identity: profile.identity,
    continuity: profile.continuity,
    credentials: profile.credentials,
    continuityLog: profile.continuityLog,
  }
}

// ── 7. Quick Proof Issuance & Opt-In Short-Link References (LIV-269) ───────

const QUICK_PROOF_DEFAULT_TTL_S = 300 // 5 minutes
const QUICK_PROOF_MIN_TTL_S = 60
const QUICK_PROOF_MAX_TTL_S = 900 // 15 minutes
const ARTIFACT_RETAIN_AFTER_EXPIRY_MS = 24 * 3600_000

export async function startQuickProof(params: {
  userId: string
  identityId: string
  purpose?: unknown
  platform?: unknown
  recipient?: unknown
  description?: unknown
  ttlSeconds?: unknown
  createShortLink?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  const activeCreds = await db
    .select()
    .from(identityCredentials)
    .where(
      and(
        eq(identityCredentials.identityId, identity.id),
        eq(identityCredentials.status, 'active'),
        eq(identityCredentials.kind, 'webauthn'),
      ),
    )

  if (activeCreds.length === 0) {
    throw new ProofError(409, 'no_active_credentials', 'Identity has no active WebAuthn signing credentials')
  }

  const purpose = cleanText(params.purpose, 64, 'purpose', false) || 'identity-verification'
  const platform = cleanText(params.platform, 64, 'platform', false)
  const recipient = cleanText(params.recipient, 160, 'recipient', false)
  const description = cleanText(params.description, 240, 'description', false)

  let ttlSeconds = QUICK_PROOF_DEFAULT_TTL_S
  if (params.ttlSeconds !== undefined && params.ttlSeconds !== null) {
    const n = Number(params.ttlSeconds)
    if (!Number.isInteger(n) || n < QUICK_PROOF_MIN_TTL_S || n > QUICK_PROOF_MAX_TTL_S) {
      throw new ProofError(
        400,
        'invalid_input',
        `ttlSeconds must be an integer between ${QUICK_PROOF_MIN_TTL_S} and ${QUICK_PROOF_MAX_TTL_S}`,
      )
    }
    ttlSeconds = n
  }

  const context: VirviProofContext | undefined =
    platform || recipient || description
      ? {
          ...(platform ? { platform } : {}),
          ...(recipient ? { recipient } : {}),
          ...(description ? { description } : {}),
        }
      : undefined

  const issuedAt = Math.floor(Date.now() / 1000)
  const notBefore = issuedAt
  const expiresAt = issuedAt + ttlSeconds
  const proofId = randomUUID()
  const challenge = randomBytes(32).toString('base64url') // 256-bit random nonce

  const proofClaims = {
    version: 1 as const,
    mode: 'quick' as const,
    issuer: config.proof.issuer,
    rpId: config.proof.rpId,
    identity: identity.urn,
    handle: identity.handle,
    purpose,
    proofId,
    challenge,
    issuedAt,
    notBefore,
    expiresAt,
    ...(context ? { context } : {}),
    signatureType: 'webauthn' as const,
  }

  const canonicalChallengeB64 = await computeProofChallengeV1(proofClaims)
  const challengeBytes = base64UrlToBytes(canonicalChallengeB64)

  const options = await generateAuthenticationOptions({
    rpID: config.proof.rpId,
    challenge: challengeBytes,
    userVerification: 'required',
    timeout: CEREMONY_TTL_MS,
    allowCredentials: activeCreds.map((c) => ({
      id: c.credentialId,
      transports: (c.transports as AuthenticatorTransportFuture[]) || undefined,
    })),
  })

  const ceremonyExpiresAt = new Date(Date.now() + CEREMONY_TTL_MS)
  const [ceremony] = await db
    .insert(identityWebauthnCeremonies)
    .values({
      userId: params.userId,
      identityId: identity.id,
      purpose: 'quick_proof',
      challengeHash: sha384Hex(options.challenge),
      challenge: options.challenge,
      actionContext: {
        proofClaims,
        createShortLink: params.createShortLink === true,
      },
      expiresAt: ceremonyExpiresAt,
    })
    .returning()

  return {
    ceremonyId: ceremony.id,
    expiresAt: ceremonyExpiresAt.toISOString(),
    proofPreview: proofClaims,
    options,
  }
}

export async function completeQuickProof(params: {
  userId: string
  ceremonyId: string
  response: AuthenticationResponseJSON
}) {
  if (!params.ceremonyId || typeof params.ceremonyId !== 'string') {
    throw new ProofError(400, 'invalid_ceremony', 'ceremonyId is required')
  }
  if (!params.response || typeof params.response !== 'object' || typeof params.response.id !== 'string' || !params.response.response) {
    throw new ProofError(400, 'invalid_webauthn_response', 'Valid WebAuthn authentication response is required')
  }

  const [ceremony] = await db
    .update(identityWebauthnCeremonies)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(identityWebauthnCeremonies.id, params.ceremonyId),
        eq(identityWebauthnCeremonies.userId, params.userId),
        eq(identityWebauthnCeremonies.purpose, 'quick_proof'),
        isNull(identityWebauthnCeremonies.consumedAt),
        gt(identityWebauthnCeremonies.expiresAt, new Date()),
      ),
    )
    .returning()

  if (!ceremony || !ceremony.identityId) {
    throw new ProofError(410, 'ceremony_expired_or_used', 'Quick Proof ceremony expired or already used')
  }

  const [cred] = await db
    .select()
    .from(identityCredentials)
    .where(
      and(
        eq(identityCredentials.identityId, ceremony.identityId),
        eq(identityCredentials.credentialId, params.response.id),
        eq(identityCredentials.status, 'active'),
      ),
    )
    .limit(1)

  if (!cred) {
    throw new ProofError(403, 'credential_not_authorized', 'Credential is not an active signing credential for this identity')
  }

  let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>
  try {
    verification = await verifyAuthenticationResponse({
      response: params.response,
      expectedChallenge: ceremony.challenge,
      expectedOrigin: config.proof.expectedOrigins,
      expectedRPID: config.proof.rpId,
      requireUserVerification: true,
      credential: {
        id: cred.credentialId,
        publicKey: isoBase64URL.toBuffer(cred.publicKeyCose),
        counter: cred.storageClass === 'synced' ? 0 : cred.signCount,
        transports: (cred.transports as AuthenticatorTransportFuture[]) || undefined,
      },
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'WebAuthn signing verification failed'
    if (/counter/i.test(msg)) {
      throw new ProofError(409, 'counter_regression', msg)
    }
    throw new ProofError(400, 'webauthn_verification_failed', msg)
  }

  if (!verification.verified || !verification.authenticationInfo.userVerified) {
    throw new ProofError(403, 'user_verification_required', 'Fresh biometric or PIN user verification is required')
  }

  const counterCheck = validateSignCount({
    storageClass: cred.storageClass,
    previousCount: cred.signCount,
    newCount: verification.authenticationInfo.newCounter,
  })
  if (!counterCheck.ok) {
    throw new ProofError(409, 'counter_regression', counterCheck.error)
  }

  await db
    .update(identityCredentials)
    .set({ signCount: counterCheck.nextCount, lastUsedAt: new Date() })
    .where(eq(identityCredentials.id, cred.id))

  const ctx = ceremony.actionContext as {
    proofClaims: Omit<VirviProofV1, 'credentialId' | 'keyFingerprint' | 'assertion'>
    createShortLink: boolean
  }

  const proof: VirviProofV1 = {
    ...ctx.proofClaims,
    credentialId: `cred_${cred.id}`,
    keyFingerprint: cred.keyFingerprint,
    assertion: {
      authenticatorData: params.response.response.authenticatorData,
      clientDataJSON: params.response.response.clientDataJSON,
      signature: params.response.response.signature,
      ...(params.response.response.userHandle ? { userHandle: params.response.response.userHandle } : {}),
    },
  }

  // Self-verify the assembled artifact using our standalone offline verifier before returning
  const manifest = await getPublicKeyManifest(proof.identity)
  if (!manifest) {
    throw new ProofError(404, 'identity_not_found', 'Identity manifest not found')
  }
  const selfCheck = await verifyProof(proof, {
    manifest: manifest as unknown as PublicKeyManifestV1,
    expectedOrigins: config.proof.expectedOrigins,
    expectedRpId: config.proof.rpId,
  })
  if (!selfCheck.cryptographicallyValid) {
    throw new ProofError(
      500,
      'proof_self_check_failed',
      `Issued proof failed independent cryptographic verification: ${selfCheck.errorCode}`,
    )
  }

  const fragmentUrl = `${config.proof.issuer}/proof/verify/#proof=${encodeProofFragment(proof)}`
  let shortCode: string | null = null
  let shareUrl: string | null = null

  if (ctx.createShortLink) {
    // 136 bits of CSPRNG entropy (23 base64url chars) — reference only, never the proof itself
    shortCode = randomBytes(17).toString('base64url')
    const proofExpiresAt = new Date(proof.expiresAt * 1000)
    const retainUntil = new Date(proofExpiresAt.getTime() + ARTIFACT_RETAIN_AFTER_EXPIRY_MS)
    await db.insert(identityProofArtifacts).values({
      shortCode,
      identityId: ceremony.identityId,
      proofId: proof.proofId,
      mode: proof.mode,
      artifact: proof as unknown as Record<string, unknown>,
      proofExpiresAt,
      retainUntil,
    })
    shareUrl = `${config.proof.issuer}/proof/verify/?code=${encodeURIComponent(shortCode)}`
  }

  return {
    proof,
    fragmentUrl,
    shortCode,
    shareUrl,
    replayNotice:
      'Quick Proofs are replayable by anyone holding the artifact during their validity window. For live conversation confirmation, use a Live Challenge Proof.',
  }
}

export async function getProofArtifactByShortCode(shortCode: string) {
  const clean = shortCode.trim()
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(clean)) return null
  const [row] = await db
    .select()
    .from(identityProofArtifacts)
    .where(and(eq(identityProofArtifacts.shortCode, clean), gt(identityProofArtifacts.retainUntil, new Date())))
    .limit(1)
  if (!row) return null
  return {
    shortCode: row.shortCode,
    mode: row.mode,
    proof: row.artifact as unknown as VirviProofV1,
    createdAt: row.createdAt.toISOString(),
    retainUntil: row.retainUntil.toISOString(),
  }
}

// ── 8. Live Challenge-Response Proofs (LIV-270) ────────────────────────────

const LIVE_CHALLENGE_DEFAULT_TTL_S = 300 // 5 minutes
const LIVE_CHALLENGE_MIN_TTL_S = 60
const LIVE_CHALLENGE_MAX_TTL_S = 900 // 15 minutes
const LIVE_CHALLENGE_RETAIN_AFTER_EXPIRY_MS = 24 * 3600_000

export async function createLiveChallenge(params: {
  target: unknown
  purpose?: unknown
  platform?: unknown
  recipient?: unknown
  description?: unknown
  ttlSeconds?: unknown
}) {
  const targetStr = cleanText(params.target, 128, 'target', true)
  const identity = await resolvePublicIdentity(targetStr)
  if (!identity) {
    throw new ProofError(404, 'identity_not_found', 'Target Virvi Proof identity not found')
  }

  const activeCreds = await db
    .select({ id: identityCredentials.id })
    .from(identityCredentials)
    .where(
      and(
        eq(identityCredentials.identityId, identity.id),
        eq(identityCredentials.status, 'active'),
        eq(identityCredentials.kind, 'webauthn'),
      ),
    )
    .limit(1)
  if (activeCreds.length === 0) {
    throw new ProofError(409, 'no_active_credentials', 'Target identity has no active signing credentials')
  }

  const purpose = cleanText(params.purpose, 64, 'purpose', false) || 'identity-verification'
  const platform = cleanText(params.platform, 64, 'platform', false)
  const recipient = cleanText(params.recipient, 160, 'recipient', false)
  const description = cleanText(params.description, 240, 'description', false)

  let ttlSeconds = LIVE_CHALLENGE_DEFAULT_TTL_S
  if (params.ttlSeconds !== undefined && params.ttlSeconds !== null) {
    const n = Number(params.ttlSeconds)
    if (!Number.isInteger(n) || n < LIVE_CHALLENGE_MIN_TTL_S || n > LIVE_CHALLENGE_MAX_TTL_S) {
      throw new ProofError(
        400,
        'invalid_input',
        `ttlSeconds must be an integer between ${LIVE_CHALLENGE_MIN_TTL_S} and ${LIVE_CHALLENGE_MAX_TTL_S}`,
      )
    }
    ttlSeconds = n
  }

  const context: VirviProofContext = {
    ...(platform ? { platform } : {}),
    ...(recipient ? { recipient } : {}),
    ...(description ? { description } : {}),
  }

  const challengeCode = randomBytes(17).toString('base64url') // >=136-bit URL reference
  const nonce = randomBytes(32).toString('base64url') // 256-bit CSPRNG challenge nonce
  const now = new Date()
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000)
  const retainUntil = new Date(expiresAt.getTime() + LIVE_CHALLENGE_RETAIN_AFTER_EXPIRY_MS)

  const [row] = await db
    .insert(identityChallenges)
    .values({
      challengeCode,
      identityId: identity.id,
      purpose,
      nonce,
      context,
      status: 'pending',
      expiresAt,
      retainUntil,
      createdAt: now,
    })
    .returning()

  return {
    challengeCode: row.challengeCode,
    status: 'pending' as const,
    target: {
      urn: identity.urn,
      handle: identity.handle,
      displayName: identity.displayName,
      genesisFingerprint: identity.genesisFingerprint,
      shortGenesisFingerprint: formatShortFingerprint(identity.genesisFingerprint),
    },
    purpose: row.purpose,
    nonce: row.nonce,
    context: row.context,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    challengeUrl: `${config.proof.issuer}/proof/challenge/${encodeURIComponent(row.challengeCode)}/`,
    pollUrl: `/api/proof/challenges/${encodeURIComponent(row.challengeCode)}`,
  }
}

export async function getLiveChallenge(challengeCode: string) {
  const clean = challengeCode.trim()
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(clean)) return null

  const [row] = await db
    .select()
    .from(identityChallenges)
    .where(and(eq(identityChallenges.challengeCode, clean), gt(identityChallenges.retainUntil, new Date())))
    .limit(1)
  if (!row) return null

  const [identity] = await db
    .select()
    .from(identities)
    .where(eq(identities.id, row.identityId))
    .limit(1)
  if (!identity) return null

  const now = Date.now()
  const effectiveStatus: 'pending' | 'fulfilled' | 'expired' =
    row.status === 'fulfilled'
      ? 'fulfilled'
      : row.expiresAt.getTime() <= now
        ? 'expired'
        : 'pending'

  const proof = (row.proofArtifact as unknown as VirviProofV1 | null) ?? null
  return {
    challengeCode: row.challengeCode,
    status: effectiveStatus,
    target: {
      id: identity.id,
      urn: identity.urn,
      handle: identity.handle,
      displayName: identity.displayName,
      genesisFingerprint: identity.genesisFingerprint,
      shortGenesisFingerprint: formatShortFingerprint(identity.genesisFingerprint),
    },
    purpose: row.purpose,
    nonce: row.nonce,
    context: row.context,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    fulfilledAt: row.consumedAt ? row.consumedAt.toISOString() : null,
    proof,
    proofShortCode: row.proofShortCode,
    fragmentUrl: proof ? `${config.proof.issuer}/proof/verify/#proof=${encodeProofFragment(proof)}` : null,
    verifyUrl: row.proofShortCode
      ? `${config.proof.issuer}/proof/v/${encodeURIComponent(row.proofShortCode)}/`
      : null,
  }
}

export async function startLiveChallengeResponse(params: {
  userId: string
  challengeCode: string
}) {
  const clean = params.challengeCode.trim()
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(clean)) {
    throw new ProofError(404, 'challenge_not_found', 'Challenge not found')
  }

  const [challenge] = await db
    .select()
    .from(identityChallenges)
    .where(eq(identityChallenges.challengeCode, clean))
    .limit(1)
  if (!challenge) {
    throw new ProofError(404, 'challenge_not_found', 'Challenge not found')
  }

  const [identity] = await db
    .select()
    .from(identities)
    .where(eq(identities.id, challenge.identityId))
    .limit(1)
  if (!identity || identity.ownerUserId !== params.userId) {
    throw new ProofError(
      403,
      'challenge_identity_mismatch',
      'This live challenge is scoped to a different Virvi Proof identity that your account does not control',
    )
  }

  if (challenge.consumedAt || challenge.status === 'fulfilled') {
    throw new ProofError(409, 'challenge_already_used', 'This live challenge has already been fulfilled')
  }
  if (challenge.expiresAt.getTime() <= Date.now()) {
    throw new ProofError(410, 'challenge_expired', 'This live challenge has expired')
  }

  const activeCreds = await db
    .select()
    .from(identityCredentials)
    .where(
      and(
        eq(identityCredentials.identityId, identity.id),
        eq(identityCredentials.status, 'active'),
        eq(identityCredentials.kind, 'webauthn'),
      ),
    )
  if (activeCreds.length === 0) {
    throw new ProofError(409, 'no_active_credentials', 'Identity has no active WebAuthn signing credentials')
  }

  const issuedAt = Math.floor(Date.now() / 1000)
  const notBefore = issuedAt
  const expiresAt = Math.max(issuedAt + 60, Math.floor(challenge.expiresAt.getTime() / 1000))
  const proofId = randomUUID()
  const hasContext = Object.keys(challenge.context ?? {}).length > 0

  const proofClaims = {
    version: 1 as const,
    mode: 'live' as const,
    issuer: config.proof.issuer,
    rpId: config.proof.rpId,
    identity: identity.urn,
    handle: identity.handle,
    purpose: challenge.purpose,
    proofId,
    challenge: challenge.nonce,
    issuedAt,
    notBefore,
    expiresAt,
    ...(hasContext ? { context: challenge.context } : {}),
    signatureType: 'webauthn' as const,
  }

  const canonicalChallengeB64 = await computeProofChallengeV1(proofClaims)
  const challengeBytes = base64UrlToBytes(canonicalChallengeB64)

  const options = await generateAuthenticationOptions({
    rpID: config.proof.rpId,
    challenge: challengeBytes,
    userVerification: 'required',
    timeout: Math.min(CEREMONY_TTL_MS, Math.max(30_000, challenge.expiresAt.getTime() - Date.now())),
    allowCredentials: activeCreds.map((c) => ({
      id: c.credentialId,
      transports: (c.transports as AuthenticatorTransportFuture[]) || undefined,
    })),
  })

  const ceremonyExpiresAt = new Date(Math.min(Date.now() + CEREMONY_TTL_MS, challenge.expiresAt.getTime()))
  const [ceremony] = await db
    .insert(identityWebauthnCeremonies)
    .values({
      userId: params.userId,
      identityId: identity.id,
      purpose: 'live_challenge',
      challengeHash: sha384Hex(options.challenge),
      challenge: options.challenge,
      actionContext: {
        challengeCode: challenge.challengeCode,
        challengeId: challenge.id,
        proofClaims,
      },
      expiresAt: ceremonyExpiresAt,
    })
    .returning()

  return {
    ceremonyId: ceremony.id,
    challengeCode: challenge.challengeCode,
    expiresAt: ceremonyExpiresAt.toISOString(),
    proofPreview: proofClaims,
    options,
  }
}

export async function completeLiveChallengeResponse(params: {
  userId: string
  challengeCode: string
  ceremonyId: string
  response: AuthenticationResponseJSON
}) {
  if (!params.ceremonyId || typeof params.ceremonyId !== 'string') {
    throw new ProofError(400, 'invalid_ceremony', 'ceremonyId is required')
  }
  if (!params.response || typeof params.response !== 'object' || typeof params.response.id !== 'string' || !params.response.response) {
    throw new ProofError(400, 'invalid_webauthn_response', 'Valid WebAuthn authentication response is required')
  }

  const cleanCode = params.challengeCode.trim()
  const [challengeRow] = await db
    .select({ id: identityChallenges.id, identityId: identityChallenges.identityId })
    .from(identityChallenges)
    .where(eq(identityChallenges.challengeCode, cleanCode))
    .limit(1)
  if (!challengeRow) {
    throw new ProofError(404, 'challenge_not_found', 'Challenge not found')
  }
  const [targetIdentity] = await db
    .select({ ownerUserId: identities.ownerUserId })
    .from(identities)
    .where(eq(identities.id, challengeRow.identityId))
    .limit(1)
  if (!targetIdentity || targetIdentity.ownerUserId !== params.userId) {
    throw new ProofError(
      403,
      'challenge_identity_mismatch',
      'This live challenge belongs to a different Virvi Proof identity',
    )
  }

  const [ceremony] = await db
    .update(identityWebauthnCeremonies)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(identityWebauthnCeremonies.id, params.ceremonyId),
        eq(identityWebauthnCeremonies.userId, params.userId),
        eq(identityWebauthnCeremonies.purpose, 'live_challenge'),
        isNull(identityWebauthnCeremonies.consumedAt),
        gt(identityWebauthnCeremonies.expiresAt, new Date()),
      ),
    )
    .returning()

  if (!ceremony || !ceremony.identityId) {
    throw new ProofError(410, 'ceremony_expired_or_used', 'Signing ceremony expired or already used')
  }

  const ctx = ceremony.actionContext as {
    challengeCode: string
    challengeId: string
    proofClaims: Omit<VirviProofV1, 'credentialId' | 'keyFingerprint' | 'assertion'>
  }
  if (ctx.challengeCode !== cleanCode) {
    throw new ProofError(403, 'challenge_mismatch', 'Signing ceremony does not match this live challenge')
  }

  const [cred] = await db
    .select()
    .from(identityCredentials)
    .where(
      and(
        eq(identityCredentials.identityId, ceremony.identityId),
        eq(identityCredentials.credentialId, params.response.id),
        eq(identityCredentials.status, 'active'),
      ),
    )
    .limit(1)
  if (!cred) {
    throw new ProofError(403, 'credential_not_authorized', 'Credential is not an active signing credential for this identity')
  }

  let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>
  try {
    verification = await verifyAuthenticationResponse({
      response: params.response,
      expectedChallenge: ceremony.challenge,
      expectedOrigin: config.proof.expectedOrigins,
      expectedRPID: config.proof.rpId,
      requireUserVerification: true,
      credential: {
        id: cred.credentialId,
        publicKey: isoBase64URL.toBuffer(cred.publicKeyCose),
        counter: cred.storageClass === 'synced' ? 0 : cred.signCount,
        transports: (cred.transports as AuthenticatorTransportFuture[]) || undefined,
      },
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'WebAuthn signing verification failed'
    if (/counter/i.test(msg)) {
      throw new ProofError(409, 'counter_regression', msg)
    }
    throw new ProofError(400, 'webauthn_verification_failed', msg)
  }

  if (!verification.verified || !verification.authenticationInfo.userVerified) {
    throw new ProofError(403, 'user_verification_required', 'Fresh biometric or PIN user verification is required')
  }

  const counterCheck = validateSignCount({
    storageClass: cred.storageClass,
    previousCount: cred.signCount,
    newCount: verification.authenticationInfo.newCounter,
  })
  if (!counterCheck.ok) {
    throw new ProofError(409, 'counter_regression', counterCheck.error)
  }

  const proof: VirviProofV1 = {
    ...ctx.proofClaims,
    credentialId: `cred_${cred.id}`,
    keyFingerprint: cred.keyFingerprint,
    assertion: {
      authenticatorData: params.response.response.authenticatorData,
      clientDataJSON: params.response.response.clientDataJSON,
      signature: params.response.response.signature,
      ...(params.response.response.userHandle ? { userHandle: params.response.response.userHandle } : {}),
    },
  }

  // Self-verify assembled Live Proof mathematically before consuming the challenge
  const manifest = await getPublicKeyManifest(proof.identity)
  if (!manifest) {
    throw new ProofError(404, 'identity_not_found', 'Identity manifest not found')
  }
  const selfCheck = await verifyProof(proof, {
    manifest: manifest as unknown as PublicKeyManifestV1,
    expectedOrigins: config.proof.expectedOrigins,
    expectedRpId: config.proof.rpId,
    expectedChallenge: proof.challenge,
    expectedIdentity: proof.identity,
  })
  if (!selfCheck.cryptographicallyValid) {
    throw new ProofError(
      500,
      'proof_self_check_failed',
      `Issued live proof failed cryptographic self-check: ${selfCheck.errorCode}`,
    )
  }

  const shortCode = randomBytes(17).toString('base64url')
  const now = new Date()
  const proofExpiresAt = new Date(proof.expiresAt * 1000)
  const retainUntil = new Date(proofExpiresAt.getTime() + ARTIFACT_RETAIN_AFTER_EXPIRY_MS)

  // Atomic single-use challenge consumption (race-safe under concurrent requests)
  const [consumed] = await db
    .update(identityChallenges)
    .set({
      status: 'fulfilled',
      consumedAt: now,
      proofArtifact: proof as unknown as Record<string, unknown>,
      proofShortCode: shortCode,
      fulfilledByCredentialId: cred.id,
    })
    .where(
      and(
        eq(identityChallenges.id, ctx.challengeId),
        eq(identityChallenges.identityId, ceremony.identityId),
        isNull(identityChallenges.consumedAt),
        gt(identityChallenges.expiresAt, now),
      ),
    )
    .returning()

  if (!consumed) {
    const [existing] = await db
      .select({ consumedAt: identityChallenges.consumedAt, expiresAt: identityChallenges.expiresAt })
      .from(identityChallenges)
      .where(eq(identityChallenges.id, ctx.challengeId))
      .limit(1)
    if (existing?.consumedAt) {
      throw new ProofError(409, 'challenge_already_used', 'This live challenge was already consumed')
    }
    throw new ProofError(410, 'challenge_expired', 'This live challenge has expired')
  }

  await db
    .update(identityCredentials)
    .set({ signCount: counterCheck.nextCount, lastUsedAt: now })
    .where(eq(identityCredentials.id, cred.id))

  await db.insert(identityProofArtifacts).values({
    shortCode,
    identityId: ceremony.identityId,
    proofId: proof.proofId,
    mode: 'live',
    artifact: proof as unknown as Record<string, unknown>,
    proofExpiresAt,
    retainUntil,
  })

  return {
    challengeCode: consumed.challengeCode,
    status: 'fulfilled' as const,
    proof,
    shortCode,
    fragmentUrl: `${config.proof.issuer}/proof/verify/#proof=${encodeProofFragment(proof)}`,
    verifyUrl: `${config.proof.issuer}/proof/v/${encodeURIComponent(shortCode)}/`,
  }
}

// ── 9. Server-Assisted Live Proof Verification (LIV-270) ───────────────────

export async function verifyProofServerAssisted(params: {
  proof: string | VirviProofV1
  expectedChallenge?: string
  expectedIdentity?: string
  expectedRecipient?: string
}) {
  let rawIdentity: string | null = null
  try {
    const parsed = typeof params.proof === 'string' ? JSON.parse(params.proof) : params.proof
    if (parsed && typeof parsed === 'object' && typeof (parsed as { identity?: unknown }).identity === 'string') {
      rawIdentity = (parsed as { identity: string }).identity
    }
  } catch {
    // Let verifyProof return INVALID_JSON
  }

  const profile = rawIdentity ? await getPublicProfile(rawIdentity) : null
  const manifest = rawIdentity ? await getPublicKeyManifest(rawIdentity) : null

  const verification = await verifyProof(params.proof, {
    manifest: (manifest as unknown as PublicKeyManifestV1) ?? undefined,
    expectedOrigins: config.proof.expectedOrigins,
    expectedRpId: config.proof.rpId,
    expectedChallenge: params.expectedChallenge?.trim() || undefined,
    expectedIdentity: params.expectedIdentity?.trim() || undefined,
  })

  const expectedRecipient = params.expectedRecipient?.trim()
  const actualRecipient = verification.proof?.context?.recipient?.trim()
  const recipientMatch: 'matched' | 'mismatch' | 'not_checked' = !expectedRecipient
    ? 'not_checked'
    : actualRecipient && actualRecipient.toLowerCase() === expectedRecipient.toLowerCase()
      ? 'matched'
      : 'mismatch'

  const expectedChallenge = params.expectedChallenge?.trim()
  const challengeMatch: 'matched' | 'mismatch' | 'not_checked' = !expectedChallenge
    ? 'not_checked'
    : verification.proof?.challenge === expectedChallenge
      ? 'matched'
      : 'mismatch'

  const incidentCount =
    profile?.continuityLog.filter((e) => e.eventType === 'incident_notice').length ?? 0

  return {
    checkedAt: new Date().toISOString(),
    registryFreshness: manifest ? ('live' as const) : ('unrecognized_identity' as const),
    verification,
    recipientMatch,
    challengeMatch,
    identity: profile
      ? {
          urn: profile.identity.urn,
          handle: profile.identity.handle,
          displayName: profile.identity.displayName,
          genesisFingerprint: profile.identity.genesisFingerprint,
          shortGenesisFingerprint: profile.identity.shortGenesisFingerprint,
          status: profile.identity.status,
          createdAt: profile.identity.createdAt,
          continuityChainValid: profile.continuity.chainValid,
          eventCount: profile.continuity.eventCount,
          incidentCount,
        }
      : null,
  }
}
