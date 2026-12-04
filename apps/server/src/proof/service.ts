import { createHash, randomBytes, randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { and, desc, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm'
import { createStorage } from '../storage/index.js'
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
  beatReissueRequests,
  identities,
  identityBindings,
  identityChallenges,
  identityCredentials,
  identityProofArtifacts,
  identityRecoveryMethods,
  identityRecoveryRequests,
  identitySecurityEvents,
  identitySecurityPolicies,
  identityWebauthnCeremonies,
  userAuthMethods,
  users,
} from '../db/schema.js'
import {
  DEFAULT_RECOVERY_HOLD_HOURS,
  MAX_RECOVERY_HOLD_HOURS,
  MIN_RECOVERY_HOLD_HOURS,
  analyzeIndependentFactors,
  areCredentialsIndependent,
  buildIdentityExportZip,
  dispatchProofSecurityAlert,
  validateRecoveryPublicKeyJwk,
  verifyRecoveryKeySignature,
  type RecoveryKeyAlgorithm,
  type RecoverySigningEnvelope,
} from './recovery.js'
import {
  buildSiweBindingMessage,
  expectedDnsTxtValue,
  expectedSocialProofToken,
  normalizeDomain,
  normalizeEthereumAddress,
  normalizeSocialHandle,
  verifyDnsTxtBinding,
  verifyExistingXPostForIdentity,
  verifyGitHubGistBinding,
  verifySiweBindingSignature,
  verifyWellKnownWebsiteBinding,
  verifyXPostBinding,
  type BindingKind,
} from './bindings.js'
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
const BINDING_CHALLENGE_TTL_MS = 15 * 60_000
const ASYNC_BINDING_CHALLENGE_TTL_MS = 7 * 24 * 60 * 60_000
const EXISTING_X_POST_LOOKBACK_MS = 30 * 24 * 60 * 60_000
const RESUMABLE_BINDING_KINDS = new Set<BindingKind>(['x', 'github', 'dns', 'website'])

export type StepUpAction =
  | 'credential_enroll'
  | 'credential_revoke'
  | 'profile_update'
  | 'binding_add'
  | 'binding_revoke'
  | 'binding_compromise'
  | 'policy_update'
  | 'recovery_method_add'
  | 'recovery_method_revoke'
  | 'recovery_object'
  | 'incident_publish'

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

function cleanImageUrl(raw: unknown, fieldName = 'avatarUrl'): string | null {
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw !== 'string') throw new ProofError(400, 'invalid_input', `${fieldName} must be a string`)
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.length > 1024) throw new ProofError(400, 'invalid_input', `${fieldName} is too long`)
  // Allow same-origin /uploads/ URLs produced by local storage mode (no traversal)
  const localUploadsPrefix = `${config.publicUrl.replace(/\/+$/, '')}/uploads/`
  if (
    (trimmed.startsWith('/uploads/') || trimmed.startsWith(localUploadsPrefix)) &&
    !trimmed.includes('..') &&
    !/[\s<>"']/.test(trimmed)
  ) {
    return trimmed
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new ProofError(400, 'invalid_input', `${fieldName} must be a valid https:// URL`)
  }
  if (parsed.protocol !== 'https:') {
    throw new ProofError(400, 'invalid_input', `${fieldName} must use https://`)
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
    eventType:
      | 'identity_created'
      | 'credential_enrolled'
      | 'credential_revoked'
      | 'profile_updated'
      | 'incident_notice'
      | 'binding_added'
      | 'binding_revoked'
      | 'binding_compromised'
      | 'binding_disputed'
      | 'policy_updated'
      | 'recovery_method_added'
      | 'recovery_method_revoked'
      | 'recovery_initiated'
      | 'recovery_objected'
      | 'recovery_completed'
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
    archivedAt: c.archivedAt ? c.archivedAt.toISOString() : null,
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

function formatPublicBinding(b: typeof identityBindings.$inferSelect) {
  return {
    id: b.id,
    kind: b.kind,
    externalId: b.externalId,
    displayLabel: b.displayLabel,
    status: b.status,
    verificationMethod: b.verificationMethod,
    anchorsGenesisFingerprint: b.anchorsGenesisFingerprint,
    disputeReason: b.disputeReason,
    disputedAgainstBindingId: b.disputedAgainstBindingId,
    authorizedByCredentialId: b.authorizedByCredentialId,
    verifiedAt: b.verifiedAt.toISOString(),
    revokedAt: b.revokedAt ? b.revokedAt.toISOString() : null,
    compromisedAt: b.compromisedAt ? b.compromisedAt.toISOString() : null,
    compromiseNote: b.compromiseNote,
    archivedAt: b.archivedAt ? b.archivedAt.toISOString() : null,
    createdAt: b.createdAt.toISOString(),
  }
}

// ── 1. Identity Creation Ceremony (Requires Fresh WebAuthn UV) ──────────────

export type AuthenticatorPreference = 'any' | 'security_key' | 'platform'

function parseAuthenticatorPreference(raw: unknown): AuthenticatorPreference {
  if (raw === 'security_key' || raw === 'platform') return raw
  return 'any'
}

function buildRegistrationSelection(pref: AuthenticatorPreference): {
  authenticatorSelection: {
    authenticatorAttachment?: 'cross-platform' | 'platform'
    residentKey: 'discouraged' | 'preferred' | 'required'
    userVerification: 'required'
  }
  hints?: Array<'security-key' | 'client-device' | 'hybrid'>
} {
  if (pref === 'security_key') {
    return {
      authenticatorSelection: {
        authenticatorAttachment: 'cross-platform',
        residentKey: 'discouraged',
        userVerification: 'required',
      },
      hints: ['security-key'],
    }
  }
  if (pref === 'platform') {
    return {
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        residentKey: 'preferred',
        userVerification: 'required',
      },
      hints: ['client-device'],
    }
  }
  return {
    authenticatorSelection: {
      residentKey: 'preferred',
      userVerification: 'required',
    },
  }
}

export async function startIdentityCreation(params: {
  userId: string
  handle: unknown
  displayName: unknown
  bio?: unknown
  avatarUrl?: unknown
  bannerUrl?: unknown
  credentialLabel?: unknown
  authenticatorPreference?: unknown
}) {
  const checked = validateHandle(params.handle)
  if (!checked.ok) {
    throw new ProofError(400, 'invalid_handle', checked.error)
  }
  const displayName = cleanText(params.displayName, 80, 'displayName', true)
  const bio = cleanText(params.bio, 500, 'bio', false)
  const avatarUrl = cleanImageUrl(params.avatarUrl, 'avatarUrl')
  const bannerUrl = cleanImageUrl(params.bannerUrl, 'bannerUrl')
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
    bannerUrl,
    credentialLabel,
  }
  const challengeBytes = sha384Bytes(
    canonicalJson({ domain: CREATE_DOMAIN, nonce, actionContext }),
  )

  const pref = parseAuthenticatorPreference(params.authenticatorPreference)
  const selection = buildRegistrationSelection(pref)
  const options = await generateRegistrationOptions({
    rpName: config.proof.rpName,
    rpID: config.proof.rpId,
    userID: new TextEncoder().encode(identityUrn),
    userName: checked.handle,
    userDisplayName: displayName,
    challenge: challengeBytes,
    attestationType: 'none',
    supportedAlgorithmIDs: [...ALLOWED_COSE_ALGS],
    authenticatorSelection: selection.authenticatorSelection,
    timeout: CEREMONY_TTL_MS,
  })
  const optionsWithHints = selection.hints ? { ...options, hints: selection.hints } : options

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
    options: optionsWithHints,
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
    bannerUrl?: string | null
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
          bannerUrl: ctx.bannerUrl ?? null,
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
  targetBindingId?: string
  targetRecoveryMethodId?: string
  targetRecoveryRequestId?: string
  excludeCredentialId?: string
}) {
  if (
    ![
      'credential_enroll',
      'credential_revoke',
      'profile_update',
      'binding_add',
      'binding_revoke',
      'binding_compromise',
      'policy_update',
      'recovery_method_add',
      'recovery_method_revoke',
      'recovery_object',
      'incident_publish',
    ].includes(params.action)
  ) {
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

  if (params.action === 'binding_revoke' || params.action === 'binding_compromise') {
    if (!params.targetBindingId) {
      throw new ProofError(400, 'invalid_input', `targetBindingId is required for ${params.action}`)
    }
    const [b] = await db
      .select({ id: identityBindings.id })
      .from(identityBindings)
      .where(
        and(eq(identityBindings.id, params.targetBindingId), eq(identityBindings.identityId, identity.id)),
      )
      .limit(1)
    if (!b) {
      throw new ProofError(404, 'binding_not_found', 'Target binding not found on this identity')
    }
  }

  if (params.action === 'recovery_method_revoke') {
    if (!params.targetRecoveryMethodId) {
      throw new ProofError(400, 'invalid_input', 'targetRecoveryMethodId is required for recovery_method_revoke')
    }
    const [m] = await db
      .select({ id: identityRecoveryMethods.id })
      .from(identityRecoveryMethods)
      .where(
        and(
          eq(identityRecoveryMethods.id, params.targetRecoveryMethodId),
          eq(identityRecoveryMethods.identityId, identity.id),
        ),
      )
      .limit(1)
    if (!m) {
      throw new ProofError(404, 'recovery_method_not_found', 'Target recovery method not found on this identity')
    }
  }

  if (params.action === 'recovery_object') {
    if (!params.targetRecoveryRequestId) {
      throw new ProofError(400, 'invalid_input', 'targetRecoveryRequestId is required for recovery_object')
    }
    const [r] = await db
      .select({ id: identityRecoveryRequests.id })
      .from(identityRecoveryRequests)
      .where(
        and(
          eq(identityRecoveryRequests.id, params.targetRecoveryRequestId),
          eq(identityRecoveryRequests.identityId, identity.id),
        ),
      )
      .limit(1)
    if (!r) {
      throw new ProofError(404, 'recovery_request_not_found', 'Target recovery request not found on this identity')
    }
  }

  // Anti-self-lockout: revoking a credential MUST be authorized by a DIFFERENT active credential
  // so the controller mathematically proves live possession of a remaining usable key first.
  const excludedId =
    params.action === 'credential_revoke'
      ? params.targetCredentialId
      : params.excludeCredentialId
  const allowedCreds = excludedId
    ? activeCreds.filter((c) => c.id !== excludedId)
    : activeCreds
  if (allowedCreds.length === 0) {
    throw new ProofError(
      409,
      params.action === 'credential_revoke' ? 'last_active_credential' : 'no_independent_credential',
      params.action === 'credential_revoke'
        ? 'Cannot revoke the last active credential on an identity. Enroll another credential first.'
        : 'No second active credential is available for multi-factor step-up',
    )
  }

  const nonce = randomBytes(32).toString('base64url')
  const actionContext: Record<string, unknown> = {
    action: params.action,
    identityUrn: identity.urn,
    ...(params.targetCredentialId ? { targetCredentialId: params.targetCredentialId } : {}),
    ...(params.targetBindingId ? { targetBindingId: params.targetBindingId } : {}),
    ...(params.targetRecoveryMethodId ? { targetRecoveryMethodId: params.targetRecoveryMethodId } : {}),
    ...(params.targetRecoveryRequestId ? { targetRecoveryRequestId: params.targetRecoveryRequestId } : {}),
  }
  const challengeBytes = sha384Bytes(
    canonicalJson({ domain: STEP_UP_DOMAIN, nonce, actionContext }),
  )

  const options = await generateAuthenticationOptions({
    rpID: config.proof.rpId,
    challenge: challengeBytes,
    userVerification: 'required',
    timeout: CEREMONY_TTL_MS,
    allowCredentials: allowedCreds.map((c) => ({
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
  if (
    ceremony.actionContext.action === 'credential_revoke' &&
    ceremony.actionContext.targetCredentialId === cred.id
  ) {
    throw new ProofError(
      409,
      'cannot_self_revoke_credential',
      'To prevent accidental lockout, revoking a credential must be authorized by a different active signing credential on this identity.',
    )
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
    expectedTargetBindingId?: string
    expectedTargetRecoveryMethodId?: string
    expectedTargetRecoveryRequestId?: string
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
  if (
    params.expectedTargetBindingId &&
    row.actionContext.targetBindingId !== params.expectedTargetBindingId
  ) {
    throw new ProofError(403, 'step_up_target_mismatch', 'Step-up authorization does not match the target binding')
  }
  if (
    params.expectedTargetRecoveryMethodId &&
    row.actionContext.targetRecoveryMethodId !== params.expectedTargetRecoveryMethodId
  ) {
    throw new ProofError(
      403,
      'step_up_target_mismatch',
      'Step-up authorization does not match the target recovery method',
    )
  }
  if (
    params.expectedTargetRecoveryRequestId &&
    row.actionContext.targetRecoveryRequestId !== params.expectedTargetRecoveryRequestId
  ) {
    throw new ProofError(
      403,
      'step_up_target_mismatch',
      'Step-up authorization does not match the target recovery request',
    )
  }
  return {
    authorizingCredentialId: row.stepUpCredentialId,
    assertion: row.stepUpAssertion ?? null,
  }
}

async function loadIdentityPolicy(identityId: string, executor: typeof db | DbTx = db) {
  const [row] = await executor
    .select()
    .from(identitySecurityPolicies)
    .where(eq(identitySecurityPolicies.identityId, identityId))
    .limit(1)
  return {
    requireMultiFactorForPolicyChanges: row?.requireMultiFactorForPolicyChanges ?? false,
    requireMultiFactorForHighAssurance: row?.requireMultiFactorForHighAssurance ?? false,
    recoveryHoldHours: row?.recoveryHoldHours ?? DEFAULT_RECOVERY_HOLD_HOURS,
    notifyOnSecurityEvents: row?.notifyOnSecurityEvents ?? true,
    updatedAt: row?.updatedAt?.toISOString() ?? null,
  }
}

function formatPublicRecoveryMethod(m: typeof identityRecoveryMethods.$inferSelect) {
  return {
    id: m.id,
    kind: m.kind,
    label: m.label,
    algorithm: m.algorithm,
    publicKeyJwk: m.publicKeyJwk,
    keyFingerprint: m.keyFingerprint,
    shortKeyFingerprint: formatShortFingerprint(m.keyFingerprint),
    pqAlgorithm: m.pqAlgorithm,
    pqPublicKey: m.pqPublicKey,
    status: m.status,
    lastUsedAt: m.lastUsedAt?.toISOString() ?? null,
    revokedAt: m.revokedAt?.toISOString() ?? null,
    revokeReason: m.revokeReason,
    createdAt: m.createdAt.toISOString(),
  }
}

function formatPublicRecoveryRequest(r: typeof identityRecoveryRequests.$inferSelect) {
  return {
    id: r.id,
    recoveryMethodId: r.recoveryMethodId,
    status: r.status,
    reason: r.reason,
    holdHours: r.holdHours,
    executableAt: r.executableAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    objectedAt: r.objectedAt?.toISOString() ?? null,
    objectionReason: r.objectionReason,
    completedAt: r.completedAt?.toISOString() ?? null,
    enrolledCredentialId: r.enrolledCredentialId,
    createdAt: r.createdAt.toISOString(),
  }
}

async function consumePolicyAwareStepUps(
  tx: DbTx,
  params: {
    userId: string
    identityId: string
    stepUpToken: string
    secondStepUpToken?: string
    expectedAction: StepUpAction
    expectedTargetRecoveryMethodId?: string
    requireMultiFactor: boolean
  },
) {
  const first = await consumeStepUpToken(tx, {
    userId: params.userId,
    identityId: params.identityId,
    stepUpToken: params.stepUpToken,
    expectedAction: params.expectedAction,
    expectedTargetRecoveryMethodId: params.expectedTargetRecoveryMethodId,
  })
  if (!params.requireMultiFactor) {
    return {
      authorizingCredentialId: first.authorizingCredentialId,
      secondCredentialId: null as string | null,
      assertion: first.assertion,
    }
  }
  if (!params.secondStepUpToken || typeof params.secondStepUpToken !== 'string') {
    throw new ProofError(
      403,
      'multi_factor_required',
      'This identity policy requires approval from two independent signing credentials for policy and recovery changes',
    )
  }
  const second = await consumeStepUpToken(tx, {
    userId: params.userId,
    identityId: params.identityId,
    stepUpToken: params.secondStepUpToken,
    expectedAction: params.expectedAction,
    expectedTargetRecoveryMethodId: params.expectedTargetRecoveryMethodId,
  })
  const creds = await tx
    .select()
    .from(identityCredentials)
    .where(
      and(
        eq(identityCredentials.identityId, params.identityId),
        inArray(identityCredentials.id, [first.authorizingCredentialId, second.authorizingCredentialId]),
      ),
    )
  const c1 = creds.find((c) => c.id === first.authorizingCredentialId)
  const c2 = creds.find((c) => c.id === second.authorizingCredentialId)
  if (!c1 || !c2 || !areCredentialsIndependent(c1, c2)) {
    throw new ProofError(
      409,
      'factors_not_independent',
      'The two approving credentials are not independent factors (two synced passkeys from the same provider/AAGUID do not satisfy multi-factor policy)',
    )
  }
  return {
    authorizingCredentialId: first.authorizingCredentialId,
    secondCredentialId: second.authorizingCredentialId,
    assertion: {
      multiFactor: true,
      primary: first.assertion,
      secondary: second.assertion,
    },
  }
}

// ── 3. Additional Credential Enrollment (Step-Up + New UV Registration) ────

export async function startCredentialEnrollment(params: {
  userId: string
  identityId: string
  stepUpToken: string
  label?: unknown
  authenticatorPreference?: unknown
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

  const pref = parseAuthenticatorPreference(params.authenticatorPreference)
  const selection = buildRegistrationSelection(pref)
  // Use a unique per-credential WebAuthn user.id (<=64 bytes) so password managers like 1Password
  // or iCloud Keychain NEVER overwrite the identity's existing Genesis Passkey if they intercept enrollment.
  const enrollUserId = `${identity.id}:${randomBytes(8).toString('hex')}`
  const options = await generateRegistrationOptions({
    rpName: config.proof.rpName,
    rpID: config.proof.rpId,
    userID: new TextEncoder().encode(enrollUserId),
    userName: `${identity.handle} (${label})`,
    userDisplayName: `${identity.displayName} — ${label}`,
    challenge: challengeBytes,
    attestationType: 'none',
    supportedAlgorithmIDs: [...ALLOWED_COSE_ALGS],
    excludeCredentials: existingCreds.map((c) => ({
      id: c.credentialId,
      transports: (c.transports as AuthenticatorTransportFuture[]) || undefined,
    })),
    authenticatorSelection: selection.authenticatorSelection,
    timeout: CEREMONY_TTL_MS,
  })
  const optionsWithHints = selection.hints ? { ...options, hints: selection.hints } : options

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
    options: optionsWithHints,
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
  archive?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  const reason = cleanText(params.reason, 240, 'reason', false) || 'Revoked by identity controller'
  const archive = params.archive === true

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

    if (stepUp.authorizingCredentialId === target.id) {
      throw new ProofError(
        409,
        'cannot_self_revoke_credential',
        'To prevent accidental lockout, revoking a credential must be authorized by a different active signing credential on this identity.',
      )
    }

    const now = new Date()
    const [revoked] = await tx
      .update(identityCredentials)
      .set({
        status: 'revoked',
        revokedAt: now,
        revokeReason: reason,
        revokedByCredentialId: stepUp.authorizingCredentialId,
        archivedAt: archive ? now : null,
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

export async function setCredentialArchived(params: {
  userId: string
  identityId: string
  credentialId: string
  archived: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  if (typeof params.archived !== 'boolean') {
    throw new ProofError(400, 'invalid_input', 'archived must be a boolean')
  }

  const [target] = await db
    .select()
    .from(identityCredentials)
    .where(and(eq(identityCredentials.id, params.credentialId), eq(identityCredentials.identityId, identity.id)))
    .limit(1)
  if (!target) {
    throw new ProofError(404, 'credential_not_found', 'Credential not found on this identity')
  }
  if (params.archived && target.status !== 'revoked') {
    throw new ProofError(
      409,
      'cannot_archive_active_credential',
      'Only revoked credentials can be archived from your public profile.',
    )
  }

  const [updated] = await db
    .update(identityCredentials)
    .set({
      archivedAt: params.archived ? (target.archivedAt ?? new Date()) : null,
    })
    .where(eq(identityCredentials.id, target.id))
    .returning()

  return {
    credential: formatPublicCredential(updated),
  }
}

// ── 5. Profile Metadata Update (Requires Step-Up) ───────────────────────────

export async function updateIdentityProfile(params: {
  userId: string
  identityId: string
  stepUpToken: string
  displayName?: unknown
  bio?: unknown
  avatarUrl?: unknown
  bannerUrl?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  const displayName =
    params.displayName !== undefined
      ? cleanText(params.displayName, 80, 'displayName', true)
      : identity.displayName
  const bio = params.bio !== undefined ? cleanText(params.bio, 500, 'bio', false) : identity.bio
  const avatarUrl =
    params.avatarUrl !== undefined ? cleanImageUrl(params.avatarUrl, 'avatarUrl') : identity.avatarUrl
  const bannerUrl =
    params.bannerUrl !== undefined ? cleanImageUrl(params.bannerUrl, 'bannerUrl') : identity.bannerUrl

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
      .set({ displayName, bio, avatarUrl, bannerUrl, updatedAt: now })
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
        bannerChanged: bannerUrl !== identity.bannerUrl,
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
        bannerUrl: updated.bannerUrl,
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

const MAX_PROOF_MEDIA_BYTES = 5 * 1024 * 1024 // 5 MB raw upload cap

/**
 * Validates, strips EXIF/GPS metadata, resizes, and uploads a Virvi Proof profile avatar or banner
 * to Virvi's public storage (R2 or local uploads). Rejects SVGs and non-raster inputs cleanly.
 */
export async function uploadIdentityMedia(params: {
  userId: string
  identityId: string
  kind: unknown
  fileData: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  if (params.kind !== 'avatar' && params.kind !== 'banner') {
    throw new ProofError(400, 'invalid_media_kind', 'kind must be "avatar" or "banner"')
  }
  if (typeof params.fileData !== 'string' || !params.fileData.trim()) {
    throw new ProofError(400, 'invalid_image', 'fileData (base64 image) is required')
  }
  // Support either pure base64 or data:image/...;base64,... URLs
  const stripped = params.fileData.trim().replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '')
  const raw = Buffer.from(stripped, 'base64')
  if (raw.length === 0 || raw.length > MAX_PROOF_MEDIA_BYTES) {
    throw new ProofError(413, 'image_too_large', 'Image must be a valid file under 5 MB')
  }

  let webpBuffer: Buffer
  let width: number
  let height: number
  try {
    const meta = await sharp(raw, { limitInputPixels: 40_000_000 }).metadata()
    if (!meta.format || !['jpeg', 'png', 'webp', 'avif', 'gif'].includes(meta.format)) {
      throw new ProofError(415, 'unsupported_image_format', 'Only PNG, JPEG, WebP, GIF, or AVIF images are supported')
    }
    const targetW = params.kind === 'avatar' ? 400 : 1500
    const targetH = params.kind === 'avatar' ? 400 : 500
    // sharp strips EXIF/GPS/XMP by default when `.withMetadata()` is NOT called — privacy safe!
    webpBuffer = await sharp(raw, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize(targetW, targetH, { fit: 'cover', position: 'centre' })
      .webp({ quality: params.kind === 'avatar' ? 85 : 84 })
      .toBuffer()
    width = targetW
    height = targetH
  } catch (err) {
    if (err instanceof ProofError) throw err
    throw new ProofError(400, 'invalid_image', 'Could not decode image file')
  }

  const storage = createStorage()
  const key = `proof-media/${identity.id}/${params.kind}-${randomUUID()}.webp`
  const url = await storage.upload(key, webpBuffer, 'image/webp')

  return {
    url,
    kind: params.kind,
    width,
    height,
    bytes: webpBuffer.length,
  }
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
    bannerUrl: string | null
    genesisFingerprint: string
    shortGenesisFingerprint: string
    status: 'active' | 'locked' | 'retired'
    createdAt: string
    updatedAt: string
    policy: Awaited<ReturnType<typeof loadIdentityPolicy>>
    factorIndependence: ReturnType<typeof analyzeIndependentFactors>
    credentials: ReturnType<typeof formatPublicCredential>[]
    bindings: ReturnType<typeof formatPublicBinding>[]
    pendingBindings: Array<{
      ceremonyId: string
      kind: BindingKind
      externalId: string
      displayLabel: string
      createdAt: string
      expiresAt: string
      instructions: Record<string, unknown>
    }>
    recoveryMethods: ReturnType<typeof formatPublicRecoveryMethod>[]
    recoveryRequests: ReturnType<typeof formatPublicRecoveryRequest>[]
    continuityLog: ReturnType<typeof formatPublicEvent>[]
    chainIntegrity: ReturnType<typeof verifyEventChain>
  }> = []
  const now = new Date()
  for (const row of rows) {
    const creds = await db
      .select()
      .from(identityCredentials)
      .where(eq(identityCredentials.identityId, row.id))
      .orderBy(identityCredentials.createdAt)
    const bindings = await db
      .select()
      .from(identityBindings)
      .where(eq(identityBindings.identityId, row.id))
      .orderBy(desc(identityBindings.createdAt))
    const pendingCeremonies = await db
      .select()
      .from(identityWebauthnCeremonies)
      .where(
        and(
          eq(identityWebauthnCeremonies.userId, userId),
          eq(identityWebauthnCeremonies.identityId, row.id),
          eq(identityWebauthnCeremonies.purpose, 'binding_verify'),
          isNull(identityWebauthnCeremonies.consumedAt),
          gt(identityWebauthnCeremonies.expiresAt, now),
        ),
      )
      .orderBy(desc(identityWebauthnCeremonies.createdAt))

    const activeBindingKeys = new Set(
      bindings.filter((b) => b.status === 'active').map((b) => `${b.kind}:${b.externalId.toLowerCase()}`),
    )
    const seenPendingKeys = new Set<string>()
    const pendingBindings: Array<{
      ceremonyId: string
      kind: BindingKind
      externalId: string
      displayLabel: string
      createdAt: string
      expiresAt: string
      instructions: Record<string, unknown>
    }> = []
    for (const c of pendingCeremonies) {
      const ctx = (c.actionContext ?? {}) as {
        kind?: BindingKind
        externalId?: string
        displayLabel?: string
        completedBindingId?: string
      }
      if (!ctx.kind || !RESUMABLE_BINDING_KINDS.has(ctx.kind) || !ctx.externalId || !ctx.displayLabel) continue
      if (ctx.completedBindingId) continue
      const dedupKey = `${ctx.kind}:${ctx.externalId.toLowerCase()}`
      if (activeBindingKeys.has(dedupKey) || seenPendingKeys.has(dedupKey)) continue
      seenPendingKeys.add(dedupKey)
      const built = buildExternalBindingInstructions({
        identity: row,
        kind: ctx.kind,
        normalized: { externalId: ctx.externalId, displayLabel: ctx.displayLabel },
        nonce: c.challenge,
        now: c.createdAt,
        expiresAt: c.expiresAt,
      })
      pendingBindings.push({
        ceremonyId: c.id,
        kind: ctx.kind,
        externalId: ctx.externalId,
        displayLabel: ctx.displayLabel,
        createdAt: c.createdAt.toISOString(),
        expiresAt: c.expiresAt.toISOString(),
        instructions: built.instructions,
      })
    }
    const recoveryMethods = await db
      .select()
      .from(identityRecoveryMethods)
      .where(eq(identityRecoveryMethods.identityId, row.id))
      .orderBy(desc(identityRecoveryMethods.createdAt))
    const recoveryRequests = await db
      .select()
      .from(identityRecoveryRequests)
      .where(eq(identityRecoveryRequests.identityId, row.id))
      .orderBy(desc(identityRecoveryRequests.createdAt))
    const events = await db
      .select()
      .from(identitySecurityEvents)
      .where(eq(identitySecurityEvents.identityId, row.id))
      .orderBy(identitySecurityEvents.seq)
    const policy = await loadIdentityPolicy(row.id)
    const factorIndependence = analyzeIndependentFactors(creds, recoveryMethods)
    const chain = verifyEventChain(row.urn, events)
    result.push({
      id: row.id,
      urn: row.urn,
      handle: row.handle,
      displayName: row.displayName,
      bio: row.bio,
      avatarUrl: row.avatarUrl,
      bannerUrl: row.bannerUrl,
      genesisFingerprint: row.genesisFingerprint,
      shortGenesisFingerprint: formatShortFingerprint(row.genesisFingerprint),
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      policy,
      factorIndependence,
      credentials: creds.map(formatPublicCredential),
      bindings: bindings.map(formatPublicBinding),
      pendingBindings,
      recoveryMethods: recoveryMethods.map(formatPublicRecoveryMethod),
      recoveryRequests: recoveryRequests.map(formatPublicRecoveryRequest),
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

  const bindings = await db
    .select()
    .from(identityBindings)
    .where(eq(identityBindings.identityId, row.id))
    .orderBy(desc(identityBindings.createdAt))

  const recoveryMethods = await db
    .select()
    .from(identityRecoveryMethods)
    .where(eq(identityRecoveryMethods.identityId, row.id))
    .orderBy(desc(identityRecoveryMethods.createdAt))

  const pendingRecoveryRows = await db
    .select()
    .from(identityRecoveryRequests)
    .where(
      and(
        eq(identityRecoveryRequests.identityId, row.id),
        eq(identityRecoveryRequests.status, 'pending_hold'),
      ),
    )
    .orderBy(desc(identityRecoveryRequests.createdAt))
    .limit(1)

  const events = await db
    .select()
    .from(identitySecurityEvents)
    .where(eq(identitySecurityEvents.identityId, row.id))
    .orderBy(identitySecurityEvents.seq)

  const policy = await loadIdentityPolicy(row.id)
  const factorIndependence = analyzeIndependentFactors(creds, recoveryMethods)
  const chain = verifyEventChain(row.urn, events)
  const formattedCreds = creds.map(formatPublicCredential)
  const formattedBindings = bindings.map(formatPublicBinding)
  const formattedRecoveryMethods = recoveryMethods.map(formatPublicRecoveryMethod)
  const activeCount = formattedCreds.filter((c) => c.status === 'active').length
  const deviceBoundCount = formattedCreds.filter(
    (c) => c.status === 'active' && c.storageClass === 'device_bound',
  ).length
  const syncedCount = formattedCreds.filter(
    (c) => c.status === 'active' && c.storageClass === 'synced',
  ).length
  const incidentCount = events.filter((e) => e.eventType === 'incident_notice').length
  const disputedBindingCount = formattedBindings.filter((b) => b.status === 'disputed').length
  const compromisedBindingCount = formattedBindings.filter((b) => b.status === 'compromised').length

  return {
    issuer: config.proof.issuer,
    rpId: config.proof.rpId,
    identity: {
      urn: row.urn,
      handle: row.handle,
      displayName: row.displayName,
      bio: row.bio,
      avatarUrl: row.avatarUrl,
      bannerUrl: row.bannerUrl,
      genesisFingerprint: row.genesisFingerprint,
      shortGenesisFingerprint: formatShortFingerprint(row.genesisFingerprint),
      status: row.status,
      createdAt: row.createdAt.toISOString(),
    },
    policy,
    factorIndependence,
    pendingRecoveryHold: pendingRecoveryRows[0] ? formatPublicRecoveryRequest(pendingRecoveryRows[0]) : null,
    continuity: {
      hashAlgorithm: 'SHA-384',
      eventCount: events.length,
      chainValid: chain.valid,
      brokenAtSeq: chain.brokenAtSeq,
      activeCredentialCount: activeCount,
      deviceBoundCredentialCount: deviceBoundCount,
      syncedCredentialCount: syncedCount,
      independentFactorCount: factorIndependence.independentFactorCount,
      hasOfflineRecoveryKit: factorIndependence.hasOfflineRecoveryKit,
      revokedCredentialCount: formattedCreds.length - activeCount,
      incidentCount,
      disputedBindingCount,
      compromisedBindingCount,
    },
    credentials: formattedCreds,
    bindings: formattedBindings,
    recoveryMethods: formattedRecoveryMethods,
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
    policy: profile.policy,
    continuity: profile.continuity,
    credentials: profile.credentials,
    bindings: profile.bindings,
    recoveryMethods: profile.recoveryMethods,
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
  const disputedBindingCount = profile?.continuity.disputedBindingCount ?? 0
  const compromisedBindingCount = profile?.continuity.compromisedBindingCount ?? 0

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
          disputedBindingCount,
          compromisedBindingCount,
        }
      : null,
  }
}

// ── 10. External Bindings, Compromised Wallets & BEAT Reissue Link (LIV-271) ─

const VALID_BINDING_KINDS = new Set<BindingKind>(['ethereum', 'dns', 'website', 'github', 'discord', 'x'])

function buildExternalBindingInstructions(params: {
  identity: { urn: string; handle: string; genesisFingerprint: string }
  kind: BindingKind
  normalized: { externalId: string; displayLabel: string }
  nonce: string
  now: Date
  expiresAt: Date
}): { instructions: Record<string, unknown>; expectedMessage?: string } {
  const { identity, kind, normalized, nonce, now, expiresAt } = params
  const shortFp = formatShortFingerprint(identity.genesisFingerprint)

  if (kind === 'ethereum') {
    const expectedMessage = buildSiweBindingMessage({
      domain: config.proof.rpId,
      address: normalized.displayLabel,
      uri: config.proof.issuer,
      identityUrn: identity.urn,
      shortGenesisFingerprint: shortFp,
      nonce,
      issuedAtIso: now.toISOString(),
      expirationTimeIso: expiresAt.toISOString(),
    })
    return {
      expectedMessage,
      instructions: {
        method: 'siwe_eip4361',
        siweMessage: expectedMessage,
        address: normalized.displayLabel,
        note: 'Sign this exact EIP-4361 message with your Ethereum wallet. Wallet signatures never authorize Virvi Proof operations by themselves.',
      },
    }
  }
  if (kind === 'dns') {
    const txtValue = expectedDnsTxtValue({
      identityUrn: identity.urn,
      genesisFingerprint: identity.genesisFingerprint,
      nonce,
    })
    return {
      instructions: {
        method: 'dns_txt',
        recordType: 'TXT',
        host: `_virvi-proof.${normalized.externalId}`,
        value: txtValue,
        note: 'Publishing this TXT record verifies domain ownership AND anchors your SHA-384 Genesis Fingerprint out-of-band.',
      },
    }
  }
  if (kind === 'website') {
    const wellKnownDoc = {
      version: 1,
      identity: identity.urn,
      handle: identity.handle,
      genesisFingerprint: identity.genesisFingerprint,
      challenge: nonce,
    }
    return {
      instructions: {
        method: 'well_known_json',
        url: `https://${normalized.externalId}/.well-known/virvi-proof.json`,
        json: wellKnownDoc,
        note: 'Serve this JSON over HTTPS to verify domain ownership AND anchor your SHA-384 Genesis Fingerprint out-of-band.',
      },
    }
  }
  if (kind === 'discord') {
    return {
      instructions: {
        method: 'discord_oauth',
        discordId: normalized.externalId,
        displayLabel: normalized.displayLabel,
        note: 'Verified directly against your OAuth-linked Discord account on Virvi.',
      },
    }
  }
  if (kind === 'github') {
    const token = expectedSocialProofToken(identity.urn, nonce)
    return {
      instructions: {
        method: 'github_gist',
        token,
        note: `Create a public GitHub Gist under "${normalized.displayLabel}" containing "${token}" and submit the gist URL.`,
      },
    }
  }
  const token = expectedSocialProofToken(identity.urn, nonce)
  const profileUrl = `${config.proof.issuer}/proof/${encodeURIComponent(identity.handle)}/`
  const postTemplate = `I'm using Virvi Proof to cryptographically connect my X account to Virvi, which helps me manage my virtual life.\n\n${profileUrl}\n\n${token}`
  const intentUrl = `https://x.com/intent/tweet?text=${encodeURIComponent(postTemplate)}`
  return {
    instructions: {
      method: 'x_post',
      token,
      postTemplate,
      intentUrl,
      note: `Post this from "${normalized.displayLabel}" (keep the verification token intact), then paste the published X post URL below. Your challenge stays saved for 7 days if you come back later.`,
    },
  }
}

export async function startExternalBinding(params: {
  userId: string
  identityId: string
  stepUpToken: string
  kind: unknown
  target: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  if (!params.stepUpToken || typeof params.stepUpToken !== 'string') {
    throw new ProofError(
      403,
      'step_up_required',
      'Fresh WebAuthn user verification (step-up) from an enrolled credential is required to bind an external account',
    )
  }

  // Pre-verify step-up token is active & scoped to binding_add (consumed atomically on complete)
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

  if (!stepUpRow || stepUpRow.actionContext.action !== 'binding_add') {
    throw new ProofError(403, 'step_up_invalid_or_expired', 'Valid step-up authorization for binding_add is required')
  }

  if (typeof params.kind !== 'string' || !VALID_BINDING_KINDS.has(params.kind as BindingKind)) {
    throw new ProofError(400, 'invalid_binding_kind', 'Supported binding kinds: ethereum, dns, website, github, discord, x')
  }
  const kind = params.kind as BindingKind

  let normalized: { externalId: string; displayLabel: string }
  try {
    if (kind === 'ethereum') {
      normalized = normalizeEthereumAddress(params.target)
    } else if (kind === 'dns' || kind === 'website') {
      normalized = normalizeDomain(params.target)
    } else if (kind === 'discord') {
      // Discord verifies against the user's own OAuth-verified Discord link on their Virvi account
      const oauthLinks = await db
        .select()
        .from(userAuthMethods)
        .where(and(eq(userAuthMethods.userId, params.userId), eq(userAuthMethods.type, 'oauth')))
      const discordLink = oauthLinks.find((m) => m.identifier.startsWith('discord:'))
      if (!discordLink) {
        throw new ProofError(
          409,
          'discord_not_linked',
          'Link your Discord account via OAuth in Virvi Account Settings first so Virvi can verify ownership',
        )
      }
      const discordId = discordLink.identifier.slice('discord:'.length)
      const meta = (discordLink.metadata ?? {}) as { username?: string }
      normalized = {
        externalId: discordId.toLowerCase(),
        displayLabel: meta.username || discordId,
      }
    } else {
      normalized = normalizeSocialHandle(kind, params.target)
    }
  } catch (err) {
    if (err instanceof ProofError) throw err
    throw new ProofError(400, 'invalid_target', err instanceof Error ? err.message : 'Invalid binding target')
  }

  const nonce = randomBytes(32).toString('base64url')
  const now = new Date()
  const ttlMs = RESUMABLE_BINDING_KINDS.has(kind) ? ASYNC_BINDING_CHALLENGE_TTL_MS : BINDING_CHALLENGE_TTL_MS
  const expiresAt = new Date(now.getTime() + ttlMs)

  const { instructions, expectedMessage } = buildExternalBindingInstructions({
    identity,
    kind,
    normalized,
    nonce,
    now,
    expiresAt,
  })

  const [ceremony] = await db
    .insert(identityWebauthnCeremonies)
    .values({
      userId: params.userId,
      identityId: identity.id,
      purpose: 'binding_verify',
      challengeHash: sha384Hex(`binding:${identity.id}:${nonce}`),
      challenge: nonce,
      actionContext: {
        kind,
        externalId: normalized.externalId,
        displayLabel: normalized.displayLabel,
        ...(expectedMessage ? { expectedMessage } : {}),
      },
      expiresAt,
    })
    .returning()

  return {
    ceremonyId: ceremony.id,
    kind,
    externalId: normalized.externalId,
    displayLabel: normalized.displayLabel,
    nonce,
    expiresAt: expiresAt.toISOString(),
    instructions,
  }
}

export async function completeExternalBinding(params: {
  userId: string
  identityId: string
  ceremonyId?: string
  stepUpToken: string
  signature?: string
  message?: string
  proofUrl?: string
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)

  if (!params.stepUpToken || typeof params.stepUpToken !== 'string') {
    throw new ProofError(
      403,
      'step_up_required',
      'Fresh WebAuthn user verification (step-up) from an enrolled credential is required to complete an external binding',
    )
  }

  // Read-only pre-check so an expired step-up token fails fast (letting the UI refresh WebAuthn)
  // without consuming the ceremony or performing external HTTP lookups.
  const preTokenHash = sha384Hex(params.stepUpToken)
  const [preStepUp] = await db
    .select({ id: identityWebauthnCeremonies.id, actionContext: identityWebauthnCeremonies.actionContext })
    .from(identityWebauthnCeremonies)
    .where(
      and(
        eq(identityWebauthnCeremonies.stepUpTokenHash, preTokenHash),
        eq(identityWebauthnCeremonies.userId, params.userId),
        eq(identityWebauthnCeremonies.identityId, identity.id),
        eq(identityWebauthnCeremonies.purpose, 'step_up'),
        isNull(identityWebauthnCeremonies.stepUpConsumedAt),
        gt(identityWebauthnCeremonies.expiresAt, new Date()),
      ),
    )
    .limit(1)
  if (!preStepUp || preStepUp.actionContext.action !== 'binding_add') {
    throw new ProofError(403, 'step_up_invalid_or_expired', 'Valid step-up authorization for binding_add is required')
  }

  const trimmedCeremonyId = typeof params.ceremonyId === 'string' ? params.ceremonyId.trim() : ''
  const trimmedProofUrl = typeof params.proofUrl === 'string' ? params.proofUrl.trim() : ''

  let ceremony: typeof identityWebauthnCeremonies.$inferSelect
  let matchedByExistingXPost = false
  let ctx: {
    kind: BindingKind
    externalId: string
    displayLabel: string
    expectedMessage?: string
    completedBindingId?: string
  }
  let verificationMethod: 'siwe_eip4361' | 'dns_txt' | 'well_known_json' | 'github_gist' | 'discord_oauth' | 'x_post'
  let proofEvidence: Record<string, unknown> = {}
  let anchorsGenesisFingerprint = false

  if (!trimmedCeremonyId) {
    // Existing X post link flow: user already published a Virvi Proof X post earlier and came back
    // later without keeping the original ceremonyId open. Match the post's server-issued nonce.
    if (!trimmedProofUrl) {
      throw new ProofError(400, 'invalid_ceremony', 'ceremonyId or an existing X post URL (proofUrl) is required')
    }
    const existingX = await verifyExistingXPostForIdentity({
      postUrl: trimmedProofUrl,
      identityUrn: identity.urn,
    })
    if (!existingX.ok) {
      throw new ProofError(400, 'x_verification_failed', existingX.error)
    }

    const lookbackStart = new Date(Date.now() - EXISTING_X_POST_LOOKBACK_MS)
    const candidateCeremonies = await db
      .select()
      .from(identityWebauthnCeremonies)
      .where(
        and(
          eq(identityWebauthnCeremonies.userId, params.userId),
          eq(identityWebauthnCeremonies.identityId, identity.id),
          eq(identityWebauthnCeremonies.purpose, 'binding_verify'),
          inArray(identityWebauthnCeremonies.challenge, existingX.nonces),
          gt(identityWebauthnCeremonies.createdAt, lookbackStart),
        ),
      )
      .orderBy(desc(identityWebauthnCeremonies.createdAt))

    const matched = candidateCeremonies.find((c) => {
      const actionCtx = (c.actionContext ?? {}) as {
        kind?: BindingKind
        externalId?: string
        completedBindingId?: string
      }
      return (
        actionCtx.kind === 'x' &&
        actionCtx.externalId?.toLowerCase() === existingX.username &&
        !actionCtx.completedBindingId
      )
    })

    if (!matched) {
      throw new ProofError(
        400,
        'x_verification_failed',
        `No matching uncompleted Virvi Proof X binding challenge was found for ${existingX.displayLabel} within the last 30 days. Start a new X binding challenge if this post is older or already linked.`,
      )
    }

    // Prevent replaying a post/ceremony that already produced a binding
    const existingXBindings = await db
      .select({ id: identityBindings.id, proofEvidence: identityBindings.proofEvidence })
      .from(identityBindings)
      .where(and(eq(identityBindings.identityId, identity.id), eq(identityBindings.kind, 'x')))
    const alreadyLinked = existingXBindings.some((b) => {
      const ev = (b.proofEvidence ?? {}) as { postUrl?: string; ceremonyId?: string }
      return ev.ceremonyId === matched.id || ev.postUrl?.toLowerCase() === existingX.verifiedUrl.toLowerCase()
    })
    if (alreadyLinked) {
      throw new ProofError(410, 'ceremony_expired_or_used', 'This X post was already used to link an account')
    }

    ceremony = matched
    matchedByExistingXPost = true
    ctx = {
      ...(matched.actionContext as {
        kind: BindingKind
        externalId: string
        displayLabel: string
        expectedMessage?: string
        completedBindingId?: string
      }),
      kind: 'x',
      externalId: existingX.username,
      displayLabel: existingX.displayLabel,
    }
    verificationMethod = 'x_post'
    proofEvidence = { postUrl: existingX.verifiedUrl, ceremonyId: matched.id }
  } else {
    const [found] = await db
      .select()
      .from(identityWebauthnCeremonies)
      .where(
        and(
          eq(identityWebauthnCeremonies.id, trimmedCeremonyId),
          eq(identityWebauthnCeremonies.userId, params.userId),
          eq(identityWebauthnCeremonies.identityId, identity.id),
          eq(identityWebauthnCeremonies.purpose, 'binding_verify'),
          isNull(identityWebauthnCeremonies.consumedAt),
          gt(identityWebauthnCeremonies.expiresAt, new Date()),
        ),
      )
      .limit(1)

    if (!found) {
      throw new ProofError(410, 'ceremony_expired_or_used', 'External binding ceremony expired or already used')
    }

    ceremony = found
    ctx = ceremony.actionContext as {
      kind: BindingKind
      externalId: string
      displayLabel: string
      expectedMessage?: string
      completedBindingId?: string
    }

    if (ctx.completedBindingId) {
      throw new ProofError(410, 'ceremony_expired_or_used', 'External binding ceremony already completed')
    }

    if (ctx.kind === 'ethereum') {
      verificationMethod = 'siwe_eip4361'
      const check = verifySiweBindingSignature({
        expectedMessage: ctx.expectedMessage ?? '',
        expectedAddress: ctx.displayLabel,
        submittedMessage: params.message,
        signature: params.signature ?? '',
      })
      if (!check.ok) {
        throw new ProofError(400, 'siwe_verification_failed', check.error)
      }
      proofEvidence = {
        message: ctx.expectedMessage,
        signature: params.signature,
        recoveredAddress: check.recoveredAddress,
        ceremonyId: ceremony.id,
      }
    } else if (ctx.kind === 'dns') {
      verificationMethod = 'dns_txt'
      const check = await verifyDnsTxtBinding({
        domain: ctx.externalId,
        identityUrn: identity.urn,
        genesisFingerprint: identity.genesisFingerprint,
        nonce: ceremony.challenge,
      })
      if (!check.ok) {
        throw new ProofError(400, 'dns_verification_failed', check.error)
      }
      anchorsGenesisFingerprint = check.anchorsGenesisFingerprint
      proofEvidence = { host: `_virvi-proof.${ctx.externalId}`, record: check.record, ceremonyId: ceremony.id }
    } else if (ctx.kind === 'website') {
      verificationMethod = 'well_known_json'
      const check = await verifyWellKnownWebsiteBinding({
        domain: ctx.externalId,
        identityUrn: identity.urn,
        genesisFingerprint: identity.genesisFingerprint,
        nonce: ceremony.challenge,
      })
      if (!check.ok) {
        throw new ProofError(400, 'website_verification_failed', check.error)
      }
      anchorsGenesisFingerprint = check.anchorsGenesisFingerprint
      proofEvidence = { url: check.url, ceremonyId: ceremony.id }
    } else if (ctx.kind === 'github') {
      verificationMethod = 'github_gist'
      const check = await verifyGitHubGistBinding({
        username: ctx.displayLabel,
        gistUrl: trimmedProofUrl,
        identityUrn: identity.urn,
        nonce: ceremony.challenge,
      })
      if (!check.ok) {
        throw new ProofError(400, 'github_verification_failed', check.error)
      }
      proofEvidence = { gistUrl: check.verifiedUrl, ceremonyId: ceremony.id }
    } else if (ctx.kind === 'x') {
      verificationMethod = 'x_post'
      const check = await verifyXPostBinding({
        username: ctx.displayLabel.replace(/^@/, ''),
        postUrl: trimmedProofUrl,
        identityUrn: identity.urn,
        nonce: ceremony.challenge,
      })
      if (!check.ok) {
        throw new ProofError(400, 'x_verification_failed', check.error)
      }
      proofEvidence = { postUrl: check.verifiedUrl, ceremonyId: ceremony.id }
    } else {
      verificationMethod = 'discord_oauth'
      const [discordLink] = await db
        .select()
        .from(userAuthMethods)
        .where(
          and(
            eq(userAuthMethods.userId, params.userId),
            eq(userAuthMethods.type, 'oauth'),
            eq(userAuthMethods.identifier, `discord:${ctx.externalId}`),
          ),
        )
        .limit(1)
      if (!discordLink) {
        throw new ProofError(409, 'discord_not_linked', 'Discord OAuth link is no longer present on your Virvi account')
      }
      proofEvidence = { provider: 'discord', identifier: discordLink.identifier, ceremonyId: ceremony.id }
    }
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM identities WHERE id = ${identity.id} FOR UPDATE`)

    // Atomically claim the binding ceremony so it can only ever succeed once (race-safe)
    const now = new Date()
    const [claimedCeremony] = await tx
      .select()
      .from(identityWebauthnCeremonies)
      .where(eq(identityWebauthnCeremonies.id, ceremony.id))
      .for('update')
      .limit(1)

    const claimedCtx = (claimedCeremony?.actionContext ?? {}) as { completedBindingId?: string }
    if (
      !claimedCeremony ||
      claimedCtx.completedBindingId ||
      (!matchedByExistingXPost && claimedCeremony.consumedAt !== null)
    ) {
      throw new ProofError(410, 'ceremony_expired_or_used', 'External binding ceremony expired or already used')
    }

    // Consume WebAuthn UV step-up token atomically (dual-proof requirement!)
    const stepUp = await consumeStepUpToken(tx, {
      userId: params.userId,
      identityId: identity.id,
      stepUpToken: params.stepUpToken,
      expectedAction: 'binding_add',
    })

    // Check for any existing active, compromised, or disputed binding on ANOTHER identity
    // NEVER silently reassign or erase prior ownership/compromise history!
    const [conflict] = await tx
      .select()
      .from(identityBindings)
      .where(
        and(
          eq(identityBindings.kind, ctx.kind),
          eq(identityBindings.externalId, ctx.externalId),
          ne(identityBindings.identityId, identity.id),
          inArray(identityBindings.status, ['active', 'compromised', 'disputed']),
        ),
      )
      .orderBy(desc(identityBindings.createdAt))
      .limit(1)

    const isDisputed = Boolean(conflict)
    const status = isDisputed ? ('disputed' as const) : ('active' as const)
    const disputeReason = conflict
      ? conflict.status === 'compromised'
        ? 'This external account was reported COMPROMISED by another established Virvi Proof identity. Ownership is disputed and was not silently transferred.'
        : 'This external account is already bound to another established Virvi Proof identity. Ownership is disputed and was not silently transferred.'
      : null

    const [binding] = await tx
      .insert(identityBindings)
      .values({
        identityId: identity.id,
        kind: ctx.kind,
        externalId: ctx.externalId,
        displayLabel: ctx.displayLabel,
        status,
        verificationMethod,
        proofEvidence,
        anchorsGenesisFingerprint,
        disputeReason,
        disputedAgainstBindingId: conflict?.id ?? null,
        authorizedByCredentialId: stepUp.authorizingCredentialId,
        verifiedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning()

    await tx
      .update(identityWebauthnCeremonies)
      .set({
        consumedAt: claimedCeremony.consumedAt ?? now,
        actionContext: { ...claimedCeremony.actionContext, completedBindingId: binding.id },
      })
      .where(eq(identityWebauthnCeremonies.id, ceremony.id))

    const event = await appendSecurityEvent(tx, {
      identityId: identity.id,
      identityUrn: identity.urn,
      eventType: isDisputed ? 'binding_disputed' : 'binding_added',
      actorCredentialId: stepUp.authorizingCredentialId,
      targetCredentialId: null,
      payload: {
        bindingId: binding.id,
        kind: binding.kind,
        externalId: binding.externalId,
        displayLabel: binding.displayLabel,
        status: binding.status,
        verificationMethod: binding.verificationMethod,
        anchorsGenesisFingerprint: binding.anchorsGenesisFingerprint,
        ...(conflict ? { disputedAgainstBindingId: conflict.id, conflictStatus: conflict.status } : {}),
      },
      assertion: stepUp.assertion,
      occurredAt: now,
    })

    return {
      binding: formatPublicBinding(binding),
      event: formatPublicEvent(event),
      disputed: isDisputed,
    }
  })
}

export async function revokeExternalBinding(params: {
  userId: string
  identityId: string
  bindingId: string
  stepUpToken: string
  reason?: unknown
  archive?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  const reason = cleanText(params.reason, 240, 'reason', false) || 'Revoked by identity controller'
  const archive = params.archive === true

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM identities WHERE id = ${identity.id} FOR UPDATE`)

    const [target] = await tx
      .select()
      .from(identityBindings)
      .where(and(eq(identityBindings.id, params.bindingId), eq(identityBindings.identityId, identity.id)))
      .limit(1)
    if (!target) {
      throw new ProofError(404, 'binding_not_found', 'Binding not found on this identity')
    }
    if (target.status === 'revoked' || target.status === 'compromised') {
      throw new ProofError(409, 'binding_already_inactive', `Binding is already ${target.status}`)
    }

    const stepUp = await consumeStepUpToken(tx, {
      userId: params.userId,
      identityId: identity.id,
      stepUpToken: params.stepUpToken,
      expectedAction: 'binding_revoke',
      expectedTargetBindingId: params.bindingId,
    })

    const now = new Date()
    const [updated] = await tx
      .update(identityBindings)
      .set({
        status: 'revoked',
        revokedAt: now,
        compromiseNote: reason,
        revokedByCredentialId: stepUp.authorizingCredentialId,
        archivedAt: archive ? now : null,
        updatedAt: now,
      })
      .where(eq(identityBindings.id, target.id))
      .returning()

    const event = await appendSecurityEvent(tx, {
      identityId: identity.id,
      identityUrn: identity.urn,
      eventType: 'binding_revoked',
      actorCredentialId: stepUp.authorizingCredentialId,
      targetCredentialId: null,
      payload: {
        bindingId: updated.id,
        kind: updated.kind,
        externalId: updated.externalId,
        displayLabel: updated.displayLabel,
        reason,
      },
      assertion: stepUp.assertion,
      occurredAt: now,
    })

    return {
      binding: formatPublicBinding(updated),
      event: formatPublicEvent(event),
    }
  })
}

export async function setBindingArchived(params: {
  userId: string
  identityId: string
  bindingId: string
  archived: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  if (typeof params.archived !== 'boolean') {
    throw new ProofError(400, 'invalid_input', 'archived must be a boolean')
  }

  const [target] = await db
    .select()
    .from(identityBindings)
    .where(and(eq(identityBindings.id, params.bindingId), eq(identityBindings.identityId, identity.id)))
    .limit(1)
  if (!target) {
    throw new ProofError(404, 'binding_not_found', 'Binding not found on this identity')
  }
  if (params.archived && target.status !== 'revoked') {
    if (target.status === 'compromised' || target.status === 'disputed') {
      throw new ProofError(
        409,
        'cannot_archive_security_warning',
        'Compromised and disputed account warnings cannot be archived from your public profile.',
      )
    }
    throw new ProofError(
      409,
      'cannot_archive_active_binding',
      'Only revoked external bindings can be archived from your public profile.',
    )
  }

  const now = new Date()
  const [updated] = await db
    .update(identityBindings)
    .set({
      archivedAt: params.archived ? (target.archivedAt ?? now) : null,
      updatedAt: now,
    })
    .where(eq(identityBindings.id, target.id))
    .returning()

  return {
    binding: formatPublicBinding(updated),
  }
}

export async function reportCompromisedBinding(params: {
  userId: string
  identityId: string
  bindingId: string
  stepUpToken: string
  note?: unknown
  beatReissueRequestId?: string
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  const note =
    cleanText(params.note, 500, 'note', false) ||
    'Authenticated controller reported this external wallet/account as compromised.'

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM identities WHERE id = ${identity.id} FOR UPDATE`)

    const [target] = await tx
      .select()
      .from(identityBindings)
      .where(and(eq(identityBindings.id, params.bindingId), eq(identityBindings.identityId, identity.id)))
      .limit(1)
    if (!target) {
      throw new ProofError(404, 'binding_not_found', 'Binding not found on this identity')
    }

    const stepUp = await consumeStepUpToken(tx, {
      userId: params.userId,
      identityId: identity.id,
      stepUpToken: params.stepUpToken,
      expectedAction: 'binding_compromise',
      expectedTargetBindingId: params.bindingId,
    })

    const now = new Date()
    const [updated] = await tx
      .update(identityBindings)
      .set({
        status: 'compromised',
        compromisedAt: now,
        compromiseNote: note,
        revokedAt: target.revokedAt ?? now,
        revokedByCredentialId: stepUp.authorizingCredentialId,
        archivedAt: null,
        updatedAt: now,
      })
      .where(eq(identityBindings.id, target.id))
      .returning()

    const compEvent = await appendSecurityEvent(tx, {
      identityId: identity.id,
      identityUrn: identity.urn,
      eventType: 'binding_compromised',
      actorCredentialId: stepUp.authorizingCredentialId,
      targetCredentialId: null,
      payload: {
        bindingId: updated.id,
        kind: updated.kind,
        externalId: updated.externalId,
        displayLabel: updated.displayLabel,
        reportClassification: 'authenticated_controller_report',
        note,
      },
      assertion: stepUp.assertion,
      occurredAt: now,
    })

    const incidentEvent = await appendSecurityEvent(tx, {
      identityId: identity.id,
      identityUrn: identity.urn,
      eventType: 'incident_notice',
      actorCredentialId: stepUp.authorizingCredentialId,
      targetCredentialId: null,
      payload: {
        category: 'compromised_external_account',
        kind: updated.kind,
        displayLabel: updated.displayLabel,
        bindingId: updated.id,
        disclaimer: 'Authenticated report signed by the established Virvi Proof identity controller (not independently adjudicated proof of theft).',
        note,
      },
      assertion: stepUp.assertion,
      occurredAt: new Date(now.getTime() + 1),
    })

    let attachedBeatReissueId: string | null = null
    if (params.beatReissueRequestId && updated.kind === 'ethereum') {
      attachedBeatReissueId = await attachEvidenceToBeatReissueTx(tx, {
        userId: params.userId,
        identity,
        binding: updated,
        securityEvent: compEvent,
        beatReissueRequestId: params.beatReissueRequestId,
        now,
      })
    }

    return {
      binding: formatPublicBinding(updated),
      events: [formatPublicEvent(compEvent), formatPublicEvent(incidentEvent)],
      attachedBeatReissueId,
      disclaimer:
        'Published as an authenticated report from your established Virvi Proof identity. Historical binding records are preserved.',
    }
  })
}

async function attachEvidenceToBeatReissueTx(
  tx: DbTx,
  params: {
    userId: string
    identity: typeof identities.$inferSelect
    binding: typeof identityBindings.$inferSelect
    securityEvent: typeof identitySecurityEvents.$inferSelect
    beatReissueRequestId: string
    now: Date
  },
): Promise<string> {
  const [req] = await tx
    .select()
    .from(beatReissueRequests)
    .where(
      and(
        eq(beatReissueRequests.id, params.beatReissueRequestId),
        eq(beatReissueRequests.userId, params.userId),
      ),
    )
    .limit(1)
  if (!req) {
    throw new ProofError(404, 'beat_reissue_not_found', 'BEAT reissue request not found for your account')
  }
  if (req.oldWallet.toLowerCase() !== params.binding.externalId.toLowerCase()) {
    throw new ProofError(
      400,
      'wallet_mismatch',
      'Compromised binding address does not match the BEAT reissue request oldWallet',
    )
  }
  const evidence = {
    version: 1,
    classification: 'authenticated_controller_report',
    identityUrn: params.identity.urn,
    handle: params.identity.handle,
    genesisFingerprint: params.identity.genesisFingerprint,
    bindingId: params.binding.id,
    wallet: params.binding.displayLabel,
    securityEventId: params.securityEvent.id,
    securityEventSeq: params.securityEvent.seq,
    securityEventHash: params.securityEvent.eventHash,
    authorizingCredentialRef: params.securityEvent.actorCredentialId
      ? `cred_${params.securityEvent.actorCredentialId}`
      : null,
    reportedAt: params.binding.compromisedAt?.toISOString() ?? params.now.toISOString(),
    compromiseNote: params.binding.compromiseNote,
  }
  const auditEntry = {
    at: params.now.toISOString(),
    by: params.userId,
    action: 'attached_virvi_proof_report',
    note: `Virvi Proof identity ${params.identity.urn} (@${params.identity.handle}), event #${params.securityEvent.seq}`,
  }
  await tx
    .update(beatReissueRequests)
    .set({
      proofEvidence: evidence,
      audit: sql`${beatReissueRequests.audit} || ${JSON.stringify([auditEntry])}::jsonb`,
      updatedAt: params.now,
    })
    .where(eq(beatReissueRequests.id, req.id))
  return req.id
}

export async function attachCompromisedBindingToBeatReissue(params: {
  userId: string
  identityId: string
  bindingId: string
  beatReissueRequestId: string
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  return db.transaction(async (tx) => {
    const [binding] = await tx
      .select()
      .from(identityBindings)
      .where(
        and(
          eq(identityBindings.id, params.bindingId),
          eq(identityBindings.identityId, identity.id),
          eq(identityBindings.kind, 'ethereum'),
          eq(identityBindings.status, 'compromised'),
        ),
      )
      .limit(1)
    if (!binding) {
      throw new ProofError(
        404,
        'compromised_binding_not_found',
        'No compromised Ethereum wallet binding found with that ID on this identity',
      )
    }
    const [ev] = await tx
      .select()
      .from(identitySecurityEvents)
      .where(
        and(
          eq(identitySecurityEvents.identityId, identity.id),
          eq(identitySecurityEvents.eventType, 'binding_compromised'),
        ),
      )
      .orderBy(desc(identitySecurityEvents.seq))
      .limit(1)
    if (!ev) {
      throw new ProofError(409, 'event_not_found', 'Signed compromise event not found')
    }
    const attachedId = await attachEvidenceToBeatReissueTx(tx, {
      userId: params.userId,
      identity,
      binding,
      securityEvent: ev,
      beatReissueRequestId: params.beatReissueRequestId,
      now: new Date(),
    })
    return { attachedBeatReissueId: attachedId, bindingId: binding.id }
  })
}

// ── 10. Security Policies, Offline Recovery Kit, Time-Delayed Recovery & Portability Export (LIV-272) ──

let recoveryNowOverride: (() => Date) | null = null
export function setProofRecoveryClock(fn: (() => Date) | null): void {
  recoveryNowOverride = fn
}
function recoveryNow(): Date {
  return recoveryNowOverride ? recoveryNowOverride() : new Date()
}

async function getUserEmail(userId: string): Promise<string | null> {
  const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1)
  return u?.email ?? null
}

export async function updateSecurityPolicy(params: {
  userId: string
  identityId: string
  stepUpToken: string
  secondStepUpToken?: string
  requireMultiFactorForPolicyChanges?: unknown
  requireMultiFactorForHighAssurance?: unknown
  recoveryHoldHours?: unknown
  notifyOnSecurityEvents?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)

  const currentPolicy = await loadIdentityPolicy(identity.id)
  const nextRequireMfaPolicy =
    typeof params.requireMultiFactorForPolicyChanges === 'boolean'
      ? params.requireMultiFactorForPolicyChanges
      : currentPolicy.requireMultiFactorForPolicyChanges
  const nextRequireMfaHighAssurance =
    typeof params.requireMultiFactorForHighAssurance === 'boolean'
      ? params.requireMultiFactorForHighAssurance
      : currentPolicy.requireMultiFactorForHighAssurance
  const nextNotify =
    typeof params.notifyOnSecurityEvents === 'boolean'
      ? params.notifyOnSecurityEvents
      : currentPolicy.notifyOnSecurityEvents

  let nextHoldHours = currentPolicy.recoveryHoldHours
  if (params.recoveryHoldHours !== undefined && params.recoveryHoldHours !== null) {
    const n = Number(params.recoveryHoldHours)
    if (!Number.isInteger(n) || n < MIN_RECOVERY_HOLD_HOURS || n > MAX_RECOVERY_HOLD_HOURS) {
      throw new ProofError(
        400,
        'invalid_input',
        `recoveryHoldHours must be an integer between ${MIN_RECOVERY_HOLD_HOURS} and ${MAX_RECOVERY_HOLD_HOURS}`,
      )
    }
    nextHoldHours = n
  }

  const out = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM identities WHERE id = ${identity.id} FOR UPDATE`)

    const existingPolicy = await loadIdentityPolicy(identity.id, tx)
    const creds = await tx
      .select()
      .from(identityCredentials)
      .where(eq(identityCredentials.identityId, identity.id))
    const recoveryMethods = await tx
      .select()
      .from(identityRecoveryMethods)
      .where(eq(identityRecoveryMethods.identityId, identity.id))
    const factorSummary = analyzeIndependentFactors(creds, recoveryMethods)

    if ((nextRequireMfaPolicy || nextRequireMfaHighAssurance) && !factorSummary.canEnableMultiFactor) {
      throw new ProofError(
        409,
        'insufficient_independent_factors',
        factorSummary.collapsedSyncedWarning
          ? `Cannot enable multi-factor policy: ${factorSummary.collapsedSyncedWarning} Enroll a device-bound key or a passkey from a distinct sync provider first.`
          : 'Cannot enable multi-factor policy without at least 2 independent active signing credentials (two synced passkeys from the same provider/AAGUID count as 1 factor).',
      )
    }

    const stepUps = await consumePolicyAwareStepUps(tx, {
      userId: params.userId,
      identityId: identity.id,
      stepUpToken: params.stepUpToken,
      secondStepUpToken: params.secondStepUpToken,
      expectedAction: 'policy_update',
      requireMultiFactor: existingPolicy.requireMultiFactorForPolicyChanges,
    })

    const now = recoveryNow()
    await tx
      .insert(identitySecurityPolicies)
      .values({
        identityId: identity.id,
        requireMultiFactorForPolicyChanges: nextRequireMfaPolicy,
        requireMultiFactorForHighAssurance: nextRequireMfaHighAssurance,
        recoveryHoldHours: nextHoldHours,
        notifyOnSecurityEvents: nextNotify,
        updatedByCredentialId: stepUps.authorizingCredentialId,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: identitySecurityPolicies.identityId,
        set: {
          requireMultiFactorForPolicyChanges: nextRequireMfaPolicy,
          requireMultiFactorForHighAssurance: nextRequireMfaHighAssurance,
          recoveryHoldHours: nextHoldHours,
          notifyOnSecurityEvents: nextNotify,
          updatedByCredentialId: stepUps.authorizingCredentialId,
          updatedAt: now,
        },
      })

    const event = await appendSecurityEvent(tx, {
      identityId: identity.id,
      identityUrn: identity.urn,
      eventType: 'policy_updated',
      actorCredentialId: stepUps.authorizingCredentialId,
      targetCredentialId: null,
      payload: {
        requireMultiFactorForPolicyChanges: nextRequireMfaPolicy,
        requireMultiFactorForHighAssurance: nextRequireMfaHighAssurance,
        recoveryHoldHours: nextHoldHours,
        notifyOnSecurityEvents: nextNotify,
        secondAuthorizingCredentialId: stepUps.secondCredentialId,
      },
      assertion: stepUps.assertion,
      occurredAt: now,
    })

    return {
      policy: {
        requireMultiFactorForPolicyChanges: nextRequireMfaPolicy,
        requireMultiFactorForHighAssurance: nextRequireMfaHighAssurance,
        recoveryHoldHours: nextHoldHours,
        notifyOnSecurityEvents: nextNotify,
        updatedAt: now.toISOString(),
      },
      factorIndependence: factorSummary,
      event: formatPublicEvent(event),
    }
  })

  if (out.policy.notifyOnSecurityEvents) {
    const email = await getUserEmail(params.userId)
    await dispatchProofSecurityAlert({
      userId: params.userId,
      userEmail: email,
      identityUrn: identity.urn,
      handle: identity.handle,
      event: 'policy_updated',
      headline: 'Security policy updated',
      detail: `Recovery hold window: ${out.policy.recoveryHoldHours}h · Multi-factor policy changes: ${out.policy.requireMultiFactorForPolicyChanges ? 'enabled' : 'disabled'}.`,
      manageUrl: `${config.proof.issuer}/proof/manage/`,
    })
  }

  return out
}

export async function startRecoveryMethodEnrollment(params: {
  userId: string
  identityId: string
  stepUpToken: string
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  if (!params.stepUpToken || typeof params.stepUpToken !== 'string') {
    throw new ProofError(403, 'step_up_required', 'Fresh WebAuthn user verification is required to register an Offline Recovery Kit')
  }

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
  if (!stepUpRow || stepUpRow.actionContext.action !== 'recovery_method_add') {
    throw new ProofError(403, 'step_up_invalid_or_expired', 'Valid step-up authorization for recovery_method_add is required')
  }

  const nonce = randomBytes(32).toString('base64url')
  const expiresAt = new Date(Date.now() + CEREMONY_TTL_MS)
  const [ceremony] = await db
    .insert(identityWebauthnCeremonies)
    .values({
      userId: params.userId,
      identityId: identity.id,
      purpose: 'recovery_enroll_kit',
      challengeHash: sha384Hex(`recovery_enroll:${identity.id}:${nonce}`),
      challenge: nonce,
      actionContext: { stepUpCeremonyId: stepUpRow.id },
      expiresAt,
    })
    .returning()

  const envelope: RecoverySigningEnvelope = {
    domain: 'virvi-proof:recovery:v1',
    action: 'register_recovery_kit',
    identityUrn: identity.urn,
    genesisFingerprint: identity.genesisFingerprint,
    challenge: nonce,
  }

  return {
    ceremonyId: ceremony.id,
    challenge: nonce,
    envelope,
    expiresAt: expiresAt.toISOString(),
  }
}

export async function completeRecoveryMethodEnrollment(params: {
  userId: string
  identityId: string
  ceremonyId: string
  stepUpToken: string
  secondStepUpToken?: string
  label?: unknown
  algorithm: unknown
  publicKeyJwk: unknown
  signature: unknown
  pqAlgorithm?: unknown
  pqPublicKey?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  if (!params.ceremonyId || typeof params.ceremonyId !== 'string') {
    throw new ProofError(400, 'invalid_ceremony', 'ceremonyId is required')
  }
  const label = cleanText(params.label, 80, 'label', false) || 'Offline Recovery Kit'
  if (typeof params.signature !== 'string' || !params.signature.trim()) {
    throw new ProofError(400, 'invalid_signature', 'Proof-of-possession signature from the Offline Recovery Key is required')
  }

  let validatedKey: ReturnType<typeof validateRecoveryPublicKeyJwk>
  try {
    validatedKey = validateRecoveryPublicKeyJwk({
      algorithm: params.algorithm,
      publicKeyJwk: params.publicKeyJwk,
      pqAlgorithm: params.pqAlgorithm,
      pqPublicKey: params.pqPublicKey,
    })
  } catch (err) {
    throw new ProofError(400, 'invalid_recovery_key', err instanceof Error ? err.message : 'Invalid recovery public key')
  }

  const [ceremony] = await db
    .update(identityWebauthnCeremonies)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(identityWebauthnCeremonies.id, params.ceremonyId),
        eq(identityWebauthnCeremonies.userId, params.userId),
        eq(identityWebauthnCeremonies.identityId, identity.id),
        eq(identityWebauthnCeremonies.purpose, 'recovery_enroll_kit'),
        isNull(identityWebauthnCeremonies.consumedAt),
        gt(identityWebauthnCeremonies.expiresAt, new Date()),
      ),
    )
    .returning()
  if (!ceremony) {
    throw new ProofError(410, 'ceremony_expired_or_used', 'Recovery kit enrollment challenge expired or already used')
  }

  const envelope: RecoverySigningEnvelope = {
    domain: 'virvi-proof:recovery:v1',
    action: 'register_recovery_kit',
    identityUrn: identity.urn,
    genesisFingerprint: identity.genesisFingerprint,
    challenge: ceremony.challenge,
  }
  const sigValid = verifyRecoveryKeySignature({
    algorithm: validatedKey.algorithm,
    publicKeyJwk: validatedKey.publicKeyJwk,
    envelope,
    signatureBase64Url: params.signature.trim(),
  })
  if (!sigValid) {
    throw new ProofError(
      400,
      'invalid_recovery_signature',
      'Offline recovery key proof-of-possession signature did not verify against the supplied public key',
    )
  }

  const out = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM identities WHERE id = ${identity.id} FOR UPDATE`)

    const existingPolicy = await loadIdentityPolicy(identity.id, tx)
    const stepUps = await consumePolicyAwareStepUps(tx, {
      userId: params.userId,
      identityId: identity.id,
      stepUpToken: params.stepUpToken,
      secondStepUpToken: params.secondStepUpToken,
      expectedAction: 'recovery_method_add',
      requireMultiFactor: existingPolicy.requireMultiFactorForPolicyChanges,
    })

    const [dup] = await tx
      .select({ id: identityRecoveryMethods.id })
      .from(identityRecoveryMethods)
      .where(
        and(
          eq(identityRecoveryMethods.identityId, identity.id),
          eq(identityRecoveryMethods.keyFingerprint, validatedKey.keyFingerprint),
        ),
      )
      .limit(1)
    if (dup) {
      throw new ProofError(409, 'recovery_key_exists', 'This Offline Recovery Key is already registered on this identity')
    }

    const now = recoveryNow()
    const [created] = await tx
      .insert(identityRecoveryMethods)
      .values({
        identityId: identity.id,
        kind: 'offline_root_key',
        label,
        algorithm: validatedKey.algorithm,
        publicKeyJwk: validatedKey.publicKeyJwk,
        keyFingerprint: validatedKey.keyFingerprint,
        pqAlgorithm: validatedKey.pqAlgorithm,
        pqPublicKey: validatedKey.pqPublicKey,
        status: 'active',
        authorizedByCredentialId: stepUps.authorizingCredentialId,
        createdAt: now,
      })
      .returning()

    const event = await appendSecurityEvent(tx, {
      identityId: identity.id,
      identityUrn: identity.urn,
      eventType: 'recovery_method_added',
      actorCredentialId: stepUps.authorizingCredentialId,
      targetCredentialId: null,
      payload: {
        recoveryMethodId: created.id,
        label: created.label,
        algorithm: created.algorithm,
        keyFingerprint: created.keyFingerprint,
        pqAlgorithm: created.pqAlgorithm,
      },
      assertion: stepUps.assertion,
      occurredAt: now,
    })

    return {
      recoveryMethod: formatPublicRecoveryMethod(created),
      event: formatPublicEvent(event),
      notifyEnabled: existingPolicy.notifyOnSecurityEvents,
    }
  })

  if (out.notifyEnabled) {
    const email = await getUserEmail(params.userId)
    await dispatchProofSecurityAlert({
      userId: params.userId,
      userEmail: email,
      identityUrn: identity.urn,
      handle: identity.handle,
      event: 'recovery_method_added',
      headline: 'Offline Recovery Kit registered',
      detail: `A domain-independent ${out.recoveryMethod.algorithm} Offline Recovery Kit ("${out.recoveryMethod.label}", fingerprint ${out.recoveryMethod.shortKeyFingerprint}) was added to your identity.`,
      manageUrl: `${config.proof.issuer}/proof/manage/`,
    })
  }

  return {
    recoveryMethod: out.recoveryMethod,
    event: out.event,
  }
}

export async function revokeRecoveryMethod(params: {
  userId: string
  identityId: string
  methodId: string
  stepUpToken: string
  secondStepUpToken?: string
  reason?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  const reason = cleanText(params.reason, 240, 'reason', false) || 'Revoked by identity controller'

  const out = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM identities WHERE id = ${identity.id} FOR UPDATE`)

    const [target] = await tx
      .select()
      .from(identityRecoveryMethods)
      .where(
        and(
          eq(identityRecoveryMethods.id, params.methodId),
          eq(identityRecoveryMethods.identityId, identity.id),
        ),
      )
      .limit(1)
    if (!target) {
      throw new ProofError(404, 'recovery_method_not_found', 'Recovery method not found on this identity')
    }
    if (target.status === 'revoked') {
      throw new ProofError(409, 'already_revoked', 'Recovery method is already revoked')
    }

    // Never allow revoking recovery methods while a recovery hold is active
    const [pendingReq] = await tx
      .select({ id: identityRecoveryRequests.id })
      .from(identityRecoveryRequests)
      .where(
        and(
          eq(identityRecoveryRequests.identityId, identity.id),
          eq(identityRecoveryRequests.status, 'pending_hold'),
        ),
      )
      .limit(1)
    if (pendingReq) {
      throw new ProofError(
        409,
        'recovery_in_progress',
        'Object to and freeze the pending recovery request first before revoking recovery methods',
      )
    }

    // Prevent simultaneous bulk replacement/removal of all recovery methods within 24h
    const now = recoveryNow()
    const dayAgo = new Date(now.getTime() - 24 * 3600_000)
    const [recentRevocation] = await tx
      .select({ id: identityRecoveryMethods.id })
      .from(identityRecoveryMethods)
      .where(
        and(
          eq(identityRecoveryMethods.identityId, identity.id),
          eq(identityRecoveryMethods.status, 'revoked'),
          gt(identityRecoveryMethods.revokedAt, dayAgo),
        ),
      )
      .limit(1)
    if (recentRevocation) {
      throw new ProofError(
        429,
        'recovery_replacement_cooldown',
        'To prevent simultaneous replacement of all recovery methods, at most one recovery method may be revoked every 24 hours.',
      )
    }

    const existingPolicy = await loadIdentityPolicy(identity.id, tx)
    const stepUps = await consumePolicyAwareStepUps(tx, {
      userId: params.userId,
      identityId: identity.id,
      stepUpToken: params.stepUpToken,
      secondStepUpToken: params.secondStepUpToken,
      expectedAction: 'recovery_method_revoke',
      expectedTargetRecoveryMethodId: target.id,
      requireMultiFactor: existingPolicy.requireMultiFactorForPolicyChanges,
    })

    const [updated] = await tx
      .update(identityRecoveryMethods)
      .set({
        status: 'revoked',
        revokedAt: now,
        revokeReason: reason,
        revokedByCredentialId: stepUps.authorizingCredentialId,
      })
      .where(eq(identityRecoveryMethods.id, target.id))
      .returning()

    const event = await appendSecurityEvent(tx, {
      identityId: identity.id,
      identityUrn: identity.urn,
      eventType: 'recovery_method_revoked',
      actorCredentialId: stepUps.authorizingCredentialId,
      targetCredentialId: null,
      payload: {
        recoveryMethodId: updated.id,
        label: updated.label,
        keyFingerprint: updated.keyFingerprint,
        reason,
      },
      assertion: stepUps.assertion,
      occurredAt: now,
    })

    return {
      recoveryMethod: formatPublicRecoveryMethod(updated),
      event: formatPublicEvent(event),
      notifyEnabled: existingPolicy.notifyOnSecurityEvents,
    }
  })

  if (out.notifyEnabled) {
    const email = await getUserEmail(params.userId)
    await dispatchProofSecurityAlert({
      userId: params.userId,
      userEmail: email,
      identityUrn: identity.urn,
      handle: identity.handle,
      event: 'recovery_method_revoked',
      headline: 'Offline Recovery Kit revoked',
      detail: `Recovery kit "${out.recoveryMethod.label}" (${out.recoveryMethod.shortKeyFingerprint}) was revoked. Reason: ${reason}`,
      manageUrl: `${config.proof.issuer}/proof/manage/`,
    })
  }

  return { recoveryMethod: out.recoveryMethod, event: out.event }
}

export async function startRecoveryChallenge(params: {
  userId: string
  identityId: string
  recoveryMethodId: string
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  const [method] = await db
    .select()
    .from(identityRecoveryMethods)
    .where(
      and(
        eq(identityRecoveryMethods.id, params.recoveryMethodId),
        eq(identityRecoveryMethods.identityId, identity.id),
        eq(identityRecoveryMethods.status, 'active'),
      ),
    )
    .limit(1)
  if (!method) {
    throw new ProofError(
      404,
      'recovery_method_not_found',
      'Active registered Offline Recovery Kit not found on this identity',
    )
  }

  const nonce = randomBytes(32).toString('base64url')
  const now = recoveryNow()
  const expiresAt = new Date(now.getTime() + CEREMONY_TTL_MS)

  const [ceremony] = await db
    .insert(identityWebauthnCeremonies)
    .values({
      userId: params.userId,
      identityId: identity.id,
      purpose: 'recovery_challenge',
      challengeHash: sha384Hex(`recovery_challenge:${identity.id}:${nonce}`),
      challenge: nonce,
      actionContext: { recoveryMethodId: method.id },
      expiresAt,
    })
    .returning()

  return {
    ceremonyId: ceremony.id,
    recoveryMethodId: method.id,
    algorithm: method.algorithm,
    challenge: nonce,
    identityUrn: identity.urn,
    genesisFingerprint: identity.genesisFingerprint,
    expiresAt: expiresAt.toISOString(),
  }
}

export async function initiateTimeDelayedRecovery(params: {
  userId: string
  identityId: string
  ceremonyId: string
  signature: unknown
  reason?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  if (!params.ceremonyId || typeof params.ceremonyId !== 'string') {
    throw new ProofError(400, 'invalid_ceremony', 'ceremonyId is required')
  }
  if (typeof params.signature !== 'string' || !params.signature.trim()) {
    throw new ProofError(
      403,
      'recovery_signature_required',
      'A cryptographic signature from a registered Offline Recovery Root Key is required. Ordinary email password resets or wallet signatures cannot initiate identity recovery.',
    )
  }
  const signature = params.signature.trim()
  const reason = cleanText(params.reason, 400, 'reason', false) || 'Lost access to existing signing credentials'

  const now = recoveryNow()
  const [ceremony] = await db
    .update(identityWebauthnCeremonies)
    .set({ consumedAt: now })
    .where(
      and(
        eq(identityWebauthnCeremonies.id, params.ceremonyId),
        eq(identityWebauthnCeremonies.userId, params.userId),
        eq(identityWebauthnCeremonies.identityId, identity.id),
        eq(identityWebauthnCeremonies.purpose, 'recovery_challenge'),
        isNull(identityWebauthnCeremonies.consumedAt),
        gt(identityWebauthnCeremonies.expiresAt, now),
      ),
    )
    .returning()
  if (!ceremony) {
    throw new ProofError(410, 'ceremony_expired_or_used', 'Recovery challenge expired or already used')
  }

  const recoveryMethodId = ceremony.actionContext.recoveryMethodId as string
  const [method] = await db
    .select()
    .from(identityRecoveryMethods)
    .where(
      and(
        eq(identityRecoveryMethods.id, recoveryMethodId),
        eq(identityRecoveryMethods.identityId, identity.id),
        eq(identityRecoveryMethods.status, 'active'),
      ),
    )
    .limit(1)
  if (!method) {
    throw new ProofError(404, 'recovery_method_not_found', 'Active Offline Recovery Kit not found')
  }

  const envelope: RecoverySigningEnvelope = {
    domain: 'virvi-proof:recovery:v1',
    action: 'initiate_recovery',
    identityUrn: identity.urn,
    genesisFingerprint: identity.genesisFingerprint,
    challenge: ceremony.challenge,
    recoveryMethodId: method.id,
    reason,
  }
  const verified = verifyRecoveryKeySignature({
    algorithm: method.algorithm as RecoveryKeyAlgorithm,
    publicKeyJwk: method.publicKeyJwk,
    envelope,
    signatureBase64Url: params.signature.trim(),
  })
  if (!verified) {
    throw new ProofError(
      403,
      'invalid_recovery_signature',
      'Offline Recovery Root Key signature verification failed',
    )
  }

  const out = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM identities WHERE id = ${identity.id} FOR UPDATE`)

    const [existingPending] = await tx
      .select({ id: identityRecoveryRequests.id })
      .from(identityRecoveryRequests)
      .where(
        and(
          eq(identityRecoveryRequests.identityId, identity.id),
          eq(identityRecoveryRequests.status, 'pending_hold'),
        ),
      )
      .limit(1)
    if (existingPending) {
      throw new ProofError(409, 'recovery_already_pending', 'A time-delayed recovery hold is already active on this identity')
    }

    const policy = await loadIdentityPolicy(identity.id, tx)
    const holdHours = policy.recoveryHoldHours
    const executableAt = new Date(now.getTime() + holdHours * 3600_000)
    const expiresAt = new Date(executableAt.getTime() + 72 * 3600_000)
    const recoverySignature = {
      algorithm: method.algorithm,
      keyFingerprint: method.keyFingerprint,
      envelope,
      signature,
    }

    const [requestRow] = await tx
      .insert(identityRecoveryRequests)
      .values({
        identityId: identity.id,
        recoveryMethodId: method.id,
        initiatedByUserId: params.userId,
        status: 'pending_hold',
        reason,
        challengeNonce: ceremony.challenge,
        recoverySignature,
        holdHours,
        executableAt,
        expiresAt,
        createdAt: now,
        updatedAt: now,
      })
      .returning()

    await tx
      .update(identityRecoveryMethods)
      .set({ lastUsedAt: now })
      .where(eq(identityRecoveryMethods.id, method.id))

    const event = await appendSecurityEvent(tx, {
      identityId: identity.id,
      identityUrn: identity.urn,
      eventType: 'recovery_initiated',
      actorCredentialId: null,
      targetCredentialId: null,
      payload: {
        recoveryRequestId: requestRow.id,
        recoveryMethodId: method.id,
        recoveryKeyFingerprint: method.keyFingerprint,
        holdHours,
        executableAt: executableAt.toISOString(),
        reason,
      },
      assertion: recoverySignature,
      occurredAt: now,
    })

    return {
      recoveryRequest: formatPublicRecoveryRequest(requestRow),
      event: formatPublicEvent(event),
    }
  })

  // Always dispatch immediate alert on recovery initiation (even if optional alerts are muted)
  const email = await getUserEmail(params.userId)
  await dispatchProofSecurityAlert({
    userId: params.userId,
    userEmail: email,
    identityUrn: identity.urn,
    handle: identity.handle,
    event: 'recovery_initiated',
    headline: `URGENT: Time-delayed recovery initiated (${out.recoveryRequest.holdHours}h hold)`,
    detail: `Offline Recovery Kit "${method.label}" initiated recovery. Completion is blocked until ${out.recoveryRequest.executableAt}. If this was not you, freeze it immediately with any existing passkey or hardware key.`,
    manageUrl: `${config.proof.issuer}/proof/manage/`,
  })

  return out
}

export async function objectToRecoveryRequest(params: {
  userId: string
  identityId: string
  requestId: string
  stepUpToken: string
  reason?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  const reason =
    cleanText(params.reason, 400, 'reason', false) ||
    'Unauthorized recovery attempt frozen by existing authorized credential'

  const out = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM identities WHERE id = ${identity.id} FOR UPDATE`)

    const [reqRow] = await tx
      .select()
      .from(identityRecoveryRequests)
      .where(
        and(
          eq(identityRecoveryRequests.id, params.requestId),
          eq(identityRecoveryRequests.identityId, identity.id),
        ),
      )
      .limit(1)
    if (!reqRow) {
      throw new ProofError(404, 'recovery_request_not_found', 'Recovery request not found on this identity')
    }
    if (reqRow.status !== 'pending_hold') {
      throw new ProofError(409, 'recovery_not_pending', `Recovery request is already ${reqRow.status}`)
    }

    const stepUp = await consumeStepUpToken(tx, {
      userId: params.userId,
      identityId: identity.id,
      stepUpToken: params.stepUpToken,
      expectedAction: 'recovery_object',
      expectedTargetRecoveryRequestId: reqRow.id,
    })

    const now = recoveryNow()
    const [updated] = await tx
      .update(identityRecoveryRequests)
      .set({
        status: 'frozen_objected',
        objectedAt: now,
        objectedByCredentialId: stepUp.authorizingCredentialId,
        objectionReason: reason,
        updatedAt: now,
      })
      .where(eq(identityRecoveryRequests.id, reqRow.id))
      .returning()

    const objEvent = await appendSecurityEvent(tx, {
      identityId: identity.id,
      identityUrn: identity.urn,
      eventType: 'recovery_objected',
      actorCredentialId: stepUp.authorizingCredentialId,
      targetCredentialId: null,
      payload: {
        recoveryRequestId: updated.id,
        recoveryMethodId: updated.recoveryMethodId,
        reason,
      },
      assertion: stepUp.assertion,
      occurredAt: now,
    })

    const incidentEvent = await appendSecurityEvent(tx, {
      identityId: identity.id,
      identityUrn: identity.urn,
      eventType: 'incident_notice',
      actorCredentialId: stepUp.authorizingCredentialId,
      targetCredentialId: null,
      payload: {
        category: 'recovery_objection_freeze',
        recoveryRequestId: updated.id,
        note: reason,
      },
      assertion: stepUp.assertion,
      occurredAt: new Date(now.getTime() + 1),
    })

    return {
      recoveryRequest: formatPublicRecoveryRequest(updated),
      events: [formatPublicEvent(objEvent), formatPublicEvent(incidentEvent)],
    }
  })

  const email = await getUserEmail(params.userId)
  await dispatchProofSecurityAlert({
    userId: params.userId,
    userEmail: email,
    identityUrn: identity.urn,
    handle: identity.handle,
    event: 'recovery_objected',
    headline: 'Recovery request FROZEN by authorized credential',
    detail: `Pending recovery request ${out.recoveryRequest.id} was immediately frozen and aborted. Consider revoking the Offline Recovery Kit if it was compromised.`,
    manageUrl: `${config.proof.issuer}/proof/manage/`,
  })

  return out
}

export async function startRecoveryCompletion(params: {
  userId: string
  identityId: string
  requestId: string
  signature: unknown
  label?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  if (typeof params.signature !== 'string' || !params.signature.trim()) {
    throw new ProofError(403, 'recovery_signature_required', 'Offline Recovery Root Key signature is required to complete recovery')
  }
  const label = cleanText(params.label, 80, 'label', false) || 'Recovered Passkey / Security Key'

  const [reqRow] = await db
    .select()
    .from(identityRecoveryRequests)
    .where(
      and(
        eq(identityRecoveryRequests.id, params.requestId),
        eq(identityRecoveryRequests.identityId, identity.id),
      ),
    )
    .limit(1)
  if (!reqRow) {
    throw new ProofError(404, 'recovery_request_not_found', 'Recovery request not found on this identity')
  }
  if (reqRow.status !== 'pending_hold') {
    throw new ProofError(409, 'recovery_not_pending', `Recovery request cannot be completed (status: ${reqRow.status})`)
  }

  const now = recoveryNow()
  if (now < reqRow.executableAt) {
    throw new ProofError(
      425,
      'recovery_hold_active',
      `Recovery security hold is still active until ${reqRow.executableAt.toISOString()}`,
    )
  }
  if (now >= reqRow.expiresAt) {
    await db
      .update(identityRecoveryRequests)
      .set({ status: 'expired', updatedAt: now })
      .where(eq(identityRecoveryRequests.id, reqRow.id))
    throw new ProofError(410, 'recovery_expired', 'Recovery completion window expired; initiate a new recovery request')
  }

  const [method] = await db
    .select()
    .from(identityRecoveryMethods)
    .where(
      and(
        eq(identityRecoveryMethods.id, reqRow.recoveryMethodId),
        eq(identityRecoveryMethods.identityId, identity.id),
        eq(identityRecoveryMethods.status, 'active'),
      ),
    )
    .limit(1)
  if (!method) {
    throw new ProofError(409, 'recovery_method_revoked', 'The recovery method for this request is no longer active')
  }

  const envelope: RecoverySigningEnvelope = {
    domain: 'virvi-proof:recovery:v1',
    action: 'complete_recovery',
    identityUrn: identity.urn,
    genesisFingerprint: identity.genesisFingerprint,
    challenge: reqRow.challengeNonce,
    recoveryMethodId: method.id,
    recoveryRequestId: reqRow.id,
  }
  const verified = verifyRecoveryKeySignature({
    algorithm: method.algorithm as RecoveryKeyAlgorithm,
    publicKeyJwk: method.publicKeyJwk,
    envelope,
    signatureBase64Url: params.signature.trim(),
  })
  if (!verified) {
    throw new ProofError(403, 'invalid_recovery_signature', 'Offline Recovery Root Key completion signature is invalid')
  }

  const existingCreds = await db
    .select({
      credentialId: identityCredentials.credentialId,
      transports: identityCredentials.transports,
    })
    .from(identityCredentials)
    .where(eq(identityCredentials.identityId, identity.id))

  const nonce = randomBytes(32).toString('base64url')
  const actionContext = {
    label,
    recoveryRequestId: reqRow.id,
    recoveryMethodId: method.id,
    completionSignature: {
      algorithm: method.algorithm,
      keyFingerprint: method.keyFingerprint,
      envelope,
      signature: params.signature.trim(),
    },
  }
  const challengeBytes = sha384Bytes(
    canonicalJson({ domain: ENROLL_DOMAIN, identityUrn: identity.urn, nonce, recoveryRequestId: reqRow.id }),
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

  const expiresAt = new Date(now.getTime() + CEREMONY_TTL_MS)
  const [ceremony] = await db
    .insert(identityWebauthnCeremonies)
    .values({
      userId: params.userId,
      identityId: identity.id,
      purpose: 'recovery_complete',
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

export async function finishRecoveryCompletion(params: {
  userId: string
  identityId: string
  requestId: string
  ceremonyId: string
  response: RegistrationResponseJSON
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  if (!params.ceremonyId || typeof params.ceremonyId !== 'string') {
    throw new ProofError(400, 'invalid_ceremony', 'ceremonyId is required')
  }
  if (!params.response || typeof params.response !== 'object' || typeof params.response.id !== 'string' || !params.response.response) {
    throw new ProofError(400, 'invalid_webauthn_response', 'Valid WebAuthn registration response is required')
  }

  const now = recoveryNow()
  const [ceremony] = await db
    .update(identityWebauthnCeremonies)
    .set({ consumedAt: now })
    .where(
      and(
        eq(identityWebauthnCeremonies.id, params.ceremonyId),
        eq(identityWebauthnCeremonies.userId, params.userId),
        eq(identityWebauthnCeremonies.identityId, identity.id),
        eq(identityWebauthnCeremonies.purpose, 'recovery_complete'),
        isNull(identityWebauthnCeremonies.consumedAt),
        gt(identityWebauthnCeremonies.expiresAt, now),
      ),
    )
    .returning()
  if (!ceremony || ceremony.actionContext.recoveryRequestId !== params.requestId) {
    throw new ProofError(410, 'ceremony_expired_or_used', 'Recovery completion ceremony expired or invalid')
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
      err instanceof Error ? err.message : 'WebAuthn recovery credential verification failed',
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
    throw new ProofError(400, 'unsupported_algorithm', err instanceof Error ? err.message : 'Unsupported key algorithm')
  }

  const publicKeyCose = isoBase64URL.fromBuffer(info.credential.publicKey)
  const keyFingerprint = sha384Hex(publicKeyCose)
  const storage = classifyStorageClass({
    credentialDeviceType: info.credentialDeviceType,
    credentialBackedUp: info.credentialBackedUp,
  })
  const attestationType = classifyAttestationType(info.fmt)
  const label = (ceremony.actionContext.label as string) || 'Recovered Passkey'
  const completionSig = (ceremony.actionContext.completionSignature as Record<string, unknown>) ?? null

  const out = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM identities WHERE id = ${identity.id} FOR UPDATE`)

    // Re-check request status inside the lock so a last-second objection freeze ALWAYS wins!
    const [reqRow] = await tx
      .select()
      .from(identityRecoveryRequests)
      .where(
        and(
          eq(identityRecoveryRequests.id, params.requestId),
          eq(identityRecoveryRequests.identityId, identity.id),
        ),
      )
      .limit(1)
    if (!reqRow || reqRow.status !== 'pending_hold') {
      throw new ProofError(409, 'recovery_not_pending', 'Recovery request was frozen, completed, or cancelled')
    }
    if (now < reqRow.executableAt) {
      throw new ProofError(425, 'recovery_hold_active', 'Recovery hold window has not elapsed yet')
    }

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
        transports: (params.response.response.transports ?? []) as string[],
        signCount: info.credential.counter ?? 0,
        status: 'active',
        isGenesis: false,
        authorizedByCredentialId: null,
        createdAt: now,
      })
      .returning()

    const [updatedReq] = await tx
      .update(identityRecoveryRequests)
      .set({
        status: 'completed',
        completedAt: now,
        enrolledCredentialId: credential.id,
        updatedAt: now,
      })
      .where(eq(identityRecoveryRequests.id, reqRow.id))
      .returning()

    const recEvent = await appendSecurityEvent(tx, {
      identityId: identity.id,
      identityUrn: identity.urn,
      eventType: 'recovery_completed',
      actorCredentialId: null,
      targetCredentialId: credential.id,
      payload: {
        recoveryRequestId: updatedReq.id,
        recoveryMethodId: updatedReq.recoveryMethodId,
        enrolledCredentialRef: `cred_${credential.id}`,
        keyFingerprint: credential.keyFingerprint,
      },
      assertion: completionSig,
      occurredAt: now,
    })

    const enrollEvent = await appendSecurityEvent(tx, {
      identityId: identity.id,
      identityUrn: identity.urn,
      eventType: 'credential_enrolled',
      actorCredentialId: null,
      targetCredentialId: credential.id,
      payload: {
        viaRecoveryRequestId: updatedReq.id,
        label: credential.label,
        algorithm: credential.algorithm,
        keyFingerprint: credential.keyFingerprint,
        storageClass: credential.storageClass,
      },
      assertion: sanitizeRegistrationAssertion(params.response),
      occurredAt: new Date(now.getTime() + 1),
    })

    return {
      recoveryRequest: formatPublicRecoveryRequest(updatedReq),
      credential: formatPublicCredential(credential),
      events: [formatPublicEvent(recEvent), formatPublicEvent(enrollEvent)],
    }
  })

  const email = await getUserEmail(params.userId)
  await dispatchProofSecurityAlert({
    userId: params.userId,
    userEmail: email,
    identityUrn: identity.urn,
    handle: identity.handle,
    event: 'recovery_completed',
    headline: 'Time-delayed recovery completed — new credential enrolled',
    detail: `Recovery completed after the security hold window. New credential "${out.credential.label}" (${out.credential.shortKeyFingerprint}) is now active.`,
    manageUrl: `${config.proof.issuer}/proof/manage/`,
  })

  return out
}

export async function publishIncidentNotice(params: {
  userId: string
  identityId: string
  stepUpToken: string
  title: unknown
  description: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  const title = cleanText(params.title, 120, 'title', true)
  const description = cleanText(params.description, 600, 'description', true)

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM identities WHERE id = ${identity.id} FOR UPDATE`)

    const stepUp = await consumeStepUpToken(tx, {
      userId: params.userId,
      identityId: identity.id,
      stepUpToken: params.stepUpToken,
      expectedAction: 'incident_publish',
    })

    const now = recoveryNow()
    const event = await appendSecurityEvent(tx, {
      identityId: identity.id,
      identityUrn: identity.urn,
      eventType: 'incident_notice',
      actorCredentialId: stepUp.authorizingCredentialId,
      targetCredentialId: null,
      payload: {
        category: 'controller_security_notice',
        title,
        note: description,
      },
      assertion: stepUp.assertion,
      occurredAt: now,
    })

    return { event: formatPublicEvent(event) }
  })
}

export async function exportIdentityArchive(params: { userId: string; identityId: string }) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  const profile = await getPublicProfile(identity.urn)
  const manifest = await getPublicKeyManifest(identity.urn)
  if (!profile || !manifest) {
    throw new ProofError(404, 'identity_not_found', 'Identity not found')
  }

  const events = await db
    .select()
    .from(identitySecurityEvents)
    .where(eq(identitySecurityEvents.identityId, identity.id))
    .orderBy(identitySecurityEvents.seq)

  const bindings = await db
    .select()
    .from(identityBindings)
    .where(eq(identityBindings.identityId, identity.id))
    .orderBy(desc(identityBindings.createdAt))

  const recoveryMethods = await db
    .select()
    .from(identityRecoveryMethods)
    .where(eq(identityRecoveryMethods.identityId, identity.id))
    .orderBy(desc(identityRecoveryMethods.createdAt))

  const recoveryRequests = await db
    .select()
    .from(identityRecoveryRequests)
    .where(eq(identityRecoveryRequests.identityId, identity.id))
    .orderBy(desc(identityRecoveryRequests.createdAt))

  const proofRows = await db
    .select()
    .from(identityProofArtifacts)
    .where(eq(identityProofArtifacts.identityId, identity.id))
    .orderBy(desc(identityProofArtifacts.createdAt))

  const exportedAt = new Date().toISOString()
  const zipBuffer = buildIdentityExportZip({
    exportedAt,
    issuer: config.proof.issuer,
    profile: profile as unknown as Record<string, unknown>,
    manifest: manifest as unknown as Record<string, unknown>,
    securityEvents: events.map((e) => ({
      seq: e.seq,
      eventType: e.eventType,
      actorCredentialRef: e.actorCredentialId ? `cred_${e.actorCredentialId}` : null,
      targetCredentialRef: e.targetCredentialId ? `cred_${e.targetCredentialId}` : null,
      payload: e.payload,
      assertion: e.assertion,
      prevEventHash: e.prevEventHash,
      eventHash: e.eventHash,
      occurredAt: e.occurredAt.toISOString(),
    })),
    bindings: bindings.map(formatPublicBinding),
    recoveryMethods: recoveryMethods.map(formatPublicRecoveryMethod),
    recoveryRequests: recoveryRequests.map(formatPublicRecoveryRequest),
    proofs: proofRows.map((p) => ({
      proofId: p.proofId,
      mode: p.mode,
      artifact: p.artifact,
    })),
  })

  return {
    filename: `virvi-proof-${identity.handle}-export.zip`,
    zipBuffer,
  }
}
