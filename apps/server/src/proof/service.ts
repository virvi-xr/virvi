import { createHash, randomBytes, randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { and, desc, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm'
import { createStorage } from '../storage/index.js'
import { isUuid } from '../auth/scene-from.js'
import { countSignInMethods } from '../auth/sign-in-methods.js'
import { emitWebhook } from '../webhooks/webhooks.js'
import { onProofBindingVerified } from './welcome-drop/service.js'
import {
  assertStepUpAllowedUnderDuress,
  evaluateAndRecordDuressTrigger,
  isIdentityDuressSoftLocked,
  resolveTrustedRecipientDuressAlert,
  type ClientGeoInput,
} from './duress.js'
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
  bytesToBase64Url,
  computeProofChallengeV1,
  computeProofPayloadV2,
  encodeProofFragment,
  isAllowedPqAlgorithm,
  verifyProof,
  type AllowedPqAlgorithm,
  type AllowedVerificationAlgorithm,
  type PublicKeyManifestV1,
  type VirviProofArtifact,
  type VirviProofContext,
  type VirviProofV1,
  type VirviProofV2,
  type VirviProofV2PqSignature,
  type VirviProofV2SignatureTarget,
} from '@virvixr/proof-verify'
import { db } from '../db/connection.js'
import {
  beatReissueRequests,
  identities,
  identityBindings,
  identityChallenges,
  identityCredentials,
  identityDelegations,
  identityDuressConfigs,
  identityProofArtifacts,
  identityRecoveryMethods,
  identityRecoveryRequests,
  identitySecurityEvents,
  identitySecurityPolicies,
  identityWebauthnCeremonies,
  userAuthMethods,
  userPasskeys,
  users,
} from '../db/schema.js'
import {
  DEFAULT_RECOVERY_HOLD_HOURS,
  MAX_RECOVERY_HOLD_HOURS,
  MIN_RECOVERY_HOLD_HOURS,
  analyzeIndependentFactors,
  areCredentialsIndependent,
  buildIdentityExportZip,
  buildRecoverySigningBytes,
  dispatchProofSecurityAlert,
  validateRecoveryPublicKeyJwk,
  verifyRecoveryKeySignature,
  type RecoveryKeyAlgorithm,
  type RecoverySigningEnvelope,
} from './recovery.js'
import {
  PROOF_V2_PQ_ENROLL_DOMAIN,
  PROOF_V2_RECOVERY_DOMAIN,
  validateEncryptedSeedVault,
  validatePqPublicKeyAndProofOfPossession,
  verifyPqRecoverySignature,
} from './pq.js'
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
  | 'pq_vault_update'
  | 'profile_update'
  | 'binding_add'
  | 'binding_revoke'
  | 'binding_compromise'
  | 'policy_update'
  | 'recovery_method_add'
  | 'recovery_method_revoke'
  | 'recovery_object'
  | 'incident_publish'
  | 'duress_update'
  | 'duress_disarm'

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
  if (/[\x00-\x1f\x7f\\]/.test(trimmed)) {
    throw new ProofError(400, 'invalid_input', `${fieldName} contains invalid characters`)
  }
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
  if (parsed.username || parsed.password) {
    throw new ProofError(400, 'invalid_input', `${fieldName} must not include embedded credentials`)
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
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`proof-seq:${params.identityId}`}))`)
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

function credentialRefFor(c: { id: string; kind: string }): string {
  return c.kind === 'pq_mldsa' ? `pq_${c.id}` : `cred_${c.id}`
}

function formatPublicCredential(c: typeof identityCredentials.$inferSelect) {
  return {
    id: c.id,
    reference: credentialRefFor(c),
    label: c.label,
    kind: c.kind,
    algorithm: c.algorithm,
    publicKeyCose: c.publicKeyCose,
    publicKeyJwk: c.publicKeyJwk,
    publicKeyRaw: c.publicKeyRaw ?? null,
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
    revokeCategory: c.revokeCategory ?? null,
    revokedByCredentialId: c.revokedByCredentialId,
    archivedAt: c.archivedAt ? c.archivedAt.toISOString() : null,
    createdAt: c.createdAt.toISOString(),
  }
}

function formatOwnerCredential(
  c: typeof identityCredentials.$inferSelect,
  linkedLoginPasskeyId: string | null = null,
) {
  return {
    ...formatPublicCredential(c),
    hasEncryptedSeedVault: Boolean(c.encryptedSeedVault),
    vaultKdf: c.encryptedSeedVault?.kdf ?? null,
    vaultWrappingCredentialId: c.encryptedSeedVault?.wrappingCredentialId ?? null,
    linkedLoginPasskeyId,
  }
}

const ZERO_AAGUID_STR = '00000000-0000-0000-0000-000000000000'

type DbOrTx = Pick<typeof db, 'select' | 'insert' | 'update'>

/** Keep the matching account login passkey's monotonic counter in sync when a shared passkey signs a Proof ceremony. */
async function syncUserPasskeyCounter(
  exec: DbOrTx,
  userId: string,
  credentialId: string,
  nextCount: number,
  now: Date,
) {
  await exec
    .update(userPasskeys)
    .set({
      counter: sql`GREATEST(${userPasskeys.counter}, ${nextCount})`,
      lastUsedAt: now,
    })
    .where(
      and(
        eq(userPasskeys.userId, userId),
        eq(userPasskeys.credentialId, credentialId),
        isNull(userPasskeys.revokedAt),
      ),
    )
}

/** Register a newly-created Proof WebAuthn credential for account sign-in as well (idempotent on credentialId). */
async function upsertLoginPasskeyFromProof(
  exec: DbOrTx,
  params: {
    userId: string
    credentialId: string
    publicKeyCose: string
    counter: number
    transports: string[]
    deviceType: 'singleDevice' | 'multiDevice'
    backedUp: boolean
    label: string
  },
): Promise<boolean> {
  const inserted = await exec
    .insert(userPasskeys)
    .values({
      userId: params.userId,
      credentialId: params.credentialId,
      publicKey: params.publicKeyCose,
      counter: params.counter,
      transports: params.transports,
      deviceType: params.deviceType,
      backedUp: params.backedUp,
      label: params.label.slice(0, 80) || 'Passkey',
    })
    .onConflictDoNothing({ target: userPasskeys.credentialId })
    .returning({ id: userPasskeys.id })
  return inserted.length > 0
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
    ...(e.pqSignature ? { pqSignature: e.pqSignature } : {}),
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
  existingPasskeyId?: unknown
  enableForLogin?: unknown
}) {
  const checked = validateHandle(params.handle)
  if (!checked.ok) {
    throw new ProofError(400, 'invalid_handle', checked.error)
  }
  const displayName = cleanText(params.displayName, 80, 'displayName', true)
  const bio = cleanText(params.bio, 500, 'bio', false)
  const avatarUrl = cleanImageUrl(params.avatarUrl, 'avatarUrl')
  const bannerUrl = cleanImageUrl(params.bannerUrl, 'bannerUrl')
  const existingPasskeyId =
    typeof params.existingPasskeyId === 'string' && params.existingPasskeyId.trim()
      ? params.existingPasskeyId.trim()
      : null
  const enableForLogin = params.enableForLogin !== false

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

  // Optional: reuse an existing Virvi login passkey so the user doesn't end up with duplicate passkeys
  if (existingPasskeyId) {
    if (!isUuid(existingPasskeyId)) {
      throw new ProofError(400, 'invalid_passkey', 'Invalid account passkey ID')
    }
    const [loginPasskey] = await db
      .select()
      .from(userPasskeys)
      .where(
        and(
          eq(userPasskeys.id, existingPasskeyId),
          eq(userPasskeys.userId, params.userId),
          isNull(userPasskeys.revokedAt),
        ),
      )
      .limit(1)
    if (!loginPasskey) {
      throw new ProofError(404, 'passkey_not_found', 'Account passkey not found or has been revoked')
    }
    const [alreadyUsed] = await db
      .select({ id: identityCredentials.id })
      .from(identityCredentials)
      .where(eq(identityCredentials.credentialId, loginPasskey.credentialId))
      .limit(1)
    if (alreadyUsed) {
      throw new ProofError(
        409,
        'credential_exists',
        'That passkey is already registered on a Virvi Proof identity',
      )
    }

    const credentialLabel =
      cleanText(params.credentialLabel, 80, 'credentialLabel', false) || loginPasskey.label || 'Primary Passkey'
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
      ceremonyMode: 'existing_passkey',
      existingPasskeyId: loginPasskey.id,
      existingCredentialId: loginPasskey.credentialId,
    }
    const challengeBytes = sha384Bytes(
      canonicalJson({ domain: CREATE_DOMAIN, nonce, actionContext }),
    )
    const options = await generateAuthenticationOptions({
      rpID: config.proof.rpId,
      challenge: challengeBytes,
      userVerification: 'required',
      allowCredentials: [
        {
          id: loginPasskey.credentialId,
          transports: (loginPasskey.transports as AuthenticatorTransportFuture[]) || undefined,
        },
      ],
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
      ceremonyMode: 'existing_passkey' as const,
      options,
    }
  }

  const credentialLabel = cleanText(params.credentialLabel, 80, 'credentialLabel', false) || 'Primary Passkey'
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
    ceremonyMode: 'new_passkey',
    enableForLogin,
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
    ceremonyMode: 'new_passkey' as const,
    options: optionsWithHints,
  }
}

export async function finishIdentityCreation(params: {
  userId: string
  ceremonyId: string
  response: RegistrationResponseJSON | AuthenticationResponseJSON
}) {
  if (!params.ceremonyId || typeof params.ceremonyId !== 'string') {
    throw new ProofError(400, 'invalid_ceremony', 'ceremonyId is required')
  }
  if (!isUuid(params.ceremonyId)) {
    throw new ProofError(410, 'ceremony_expired_or_used', 'Registration ceremony expired or already used')
  }
  if (!params.response || typeof params.response !== 'object' || typeof params.response.id !== 'string' || !params.response.response) {
    throw new ProofError(400, 'invalid_webauthn_response', 'Valid WebAuthn response is required')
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

  const ctx = ceremony.actionContext as {
    identityId: string
    identityUrn: string
    handle: string
    displayName: string
    bio: string
    avatarUrl: string | null
    bannerUrl?: string | null
    credentialLabel: string
    ceremonyMode?: 'existing_passkey' | 'new_passkey'
    existingPasskeyId?: string
    existingCredentialId?: string
    enableForLogin?: boolean
  }

  // Branch A: Reuse an existing account login passkey (verified with fresh UV=true authentication assertion)
  if (ctx.ceremonyMode === 'existing_passkey' && ctx.existingPasskeyId) {
    const [loginPasskey] = await db
      .select()
      .from(userPasskeys)
      .where(
        and(
          eq(userPasskeys.id, ctx.existingPasskeyId),
          eq(userPasskeys.userId, params.userId),
          isNull(userPasskeys.revokedAt),
        ),
      )
      .limit(1)
    if (!loginPasskey || loginPasskey.credentialId !== params.response.id) {
      throw new ProofError(403, 'passkey_mismatch', 'Use the selected Virvi login passkey to finish creating your identity')
    }

    const storage = classifyStorageClass({
      credentialDeviceType: loginPasskey.deviceType,
      credentialBackedUp: loginPasskey.backedUp,
    })

    let authVerification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>
    try {
      authVerification = await verifyAuthenticationResponse({
        response: params.response as AuthenticationResponseJSON,
        expectedChallenge: ceremony.challenge,
        expectedOrigin: config.proof.expectedOrigins,
        expectedRPID: config.proof.rpId,
        requireUserVerification: true,
        credential: {
          id: loginPasskey.credentialId,
          publicKey: isoBase64URL.toBuffer(loginPasskey.publicKey),
          counter: storage.storageClass === 'synced' ? 0 : Number(loginPasskey.counter),
          transports: (loginPasskey.transports as AuthenticatorTransportFuture[]) || undefined,
        },
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'WebAuthn verification failed'
      if (/counter/i.test(msg)) throw new ProofError(409, 'counter_regression', msg)
      throw new ProofError(400, 'webauthn_verification_failed', msg)
    }

    if (!authVerification.verified || !authVerification.authenticationInfo.userVerified) {
      throw new ProofError(403, 'user_verification_required', 'Fresh biometric or PIN user verification is required')
    }

    const counterCheck = validateSignCount({
      storageClass: storage.storageClass,
      previousCount: Number(loginPasskey.counter),
      newCount: authVerification.authenticationInfo.newCounter,
    })
    if (!counterCheck.ok) {
      throw new ProofError(409, 'counter_regression', counterCheck.error)
    }

    let parsedKey: ReturnType<typeof parseCosePublicKey>
    try {
      parsedKey = parseCosePublicKey(isoBase64URL.toBuffer(loginPasskey.publicKey))
    } catch (err) {
      throw new ProofError(
        400,
        'unsupported_algorithm',
        err instanceof Error ? err.message : 'Unsupported signing key algorithm',
      )
    }

    const publicKeyCose = loginPasskey.publicKey
    const keyFingerprint = sha384Hex(publicKeyCose)
    const now = new Date()
    const genesisFingerprint = computeGenesisFingerprint({
      urn: ctx.identityUrn,
      genesisPublicKeyCose: publicKeyCose,
      createdAtIso: now.toISOString(),
    })

    try {
      return await db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`proof-create:${params.userId}`}))`)
        const existingOwned = await tx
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
            credentialId: loginPasskey.credentialId,
            label: ctx.credentialLabel,
            kind: 'webauthn',
            algorithm: parsedKey.algorithm,
            publicKeyCose,
            publicKeyJwk: parsedKey.jwk,
            keyFingerprint,
            aaguid: ZERO_AAGUID_STR,
            backupEligible: storage.backupEligible,
            backupState: storage.backupState,
            storageClass: storage.storageClass,
            attestationType: 'none',
            transports: loginPasskey.transports ?? [],
            signCount: counterCheck.nextCount,
            status: 'active',
            isGenesis: true,
            authorizedByCredentialId: null,
            lastUsedAt: now,
            createdAt: now,
          })
          .returning()

        await syncUserPasskeyCounter(tx, params.userId, loginPasskey.credentialId, counterCheck.nextCount, now)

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
            reusedLoginPasskey: true,
          },
          assertion: sanitizeAssertion(params.response as AuthenticationResponseJSON),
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
          credential: formatOwnerCredential(credential, loginPasskey.id),
          event: formatPublicEvent(event),
          alsoEnabledForLogin: true,
        }
      })
    } catch (err) {
      if (err instanceof ProofError) throw err
      const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code
      if (code === '23505') {
        throw new ProofError(409, 'conflict', 'Handle or credential is already registered')
      }
      throw err
    }
  }

  // Branch B: Register a brand-new passkey (and optionally enable it for Virvi account login too)
  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>
  try {
    verification = await verifyRegistrationResponse({
      response: params.response as RegistrationResponseJSON,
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

  const now = new Date()
  const genesisFingerprint = computeGenesisFingerprint({
    urn: ctx.identityUrn,
    genesisPublicKeyCose: publicKeyCose,
    createdAtIso: now.toISOString(),
  })

  try {
    return await db.transaction(async (tx) => {
      // Serialize identity creation per account so concurrent ceremonies cannot bypass maxIdentitiesPerUser
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`proof-create:${params.userId}`}))`)
      const existingOwned = await tx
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
          aaguid: info.aaguid || ZERO_AAGUID_STR,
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

      let alsoEnabledForLogin = false
      if (ctx.enableForLogin !== false) {
        alsoEnabledForLogin = await upsertLoginPasskeyFromProof(tx, {
          userId: params.userId,
          credentialId: info.credential.id,
          publicKeyCose,
          counter: info.credential.counter,
          transports: info.credential.transports ?? [],
          deviceType: info.credentialDeviceType,
          backedUp: info.credentialBackedUp,
          label: ctx.credentialLabel,
        })
      }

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
        assertion: sanitizeRegistrationAssertion(params.response as RegistrationResponseJSON),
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
        alsoEnabledForLogin,
      }
    })
  } catch (err) {
    if (err instanceof ProofError) throw err
    const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code
    if (code === '23505') {
      throw new ProofError(409, 'conflict', 'Handle or credential is already registered')
    }
    throw err
  }
}

// ── 2. Fresh WebAuthn UV Step-Up Authorization ──────────────────────────────

async function loadOwnedIdentity(userId: string, identityId: string) {
  if (!isUuid(userId) || !isUuid(identityId)) {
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
      'pq_vault_update',
      'profile_update',
      'binding_add',
      'binding_revoke',
      'binding_compromise',
      'policy_update',
      'recovery_method_add',
      'recovery_method_revoke',
      'recovery_object',
      'incident_publish',
      'duress_update',
      'duress_disarm',
    ].includes(params.action)
  ) {
    throw new ProofError(400, 'invalid_action', 'Unsupported step-up action')
  }
  const identity = await loadOwnedIdentity(params.userId, params.identityId)

  const allActiveCreds = await db
    .select()
    .from(identityCredentials)
    .where(
      and(
        eq(identityCredentials.identityId, identity.id),
        eq(identityCredentials.status, 'active'),
      ),
    )

  const activeCreds = allActiveCreds.filter((c) => c.kind === 'webauthn')

  if (activeCreds.length === 0) {
    throw new ProofError(409, 'no_active_credentials', 'Identity has no active WebAuthn credentials')
  }

  if (params.action === 'credential_revoke') {
    if (!params.targetCredentialId) {
      throw new ProofError(400, 'invalid_input', 'targetCredentialId is required for credential_revoke')
    }
    const target = allActiveCreds.find((c) => c.id === params.targetCredentialId)
    if (!target) {
      throw new ProofError(404, 'credential_not_found', 'Target active credential not found on this identity')
    }
    if (target.kind === 'webauthn' && activeCreds.length <= 1) {
      throw new ProofError(
        409,
        'last_active_credential',
        'Cannot revoke the last active WebAuthn credential on an identity. Enroll another credential first.',
      )
    }
  }

  if (params.action === 'pq_vault_update') {
    if (!params.targetCredentialId) {
      throw new ProofError(400, 'invalid_input', 'targetCredentialId is required for pq_vault_update')
    }
    const target = allActiveCreds.find((c) => c.id === params.targetCredentialId && c.kind === 'pq_mldsa')
    if (!target) {
      throw new ProofError(404, 'credential_not_found', 'Target active PQ credential not found on this identity')
    }
  }

  if (params.action === 'binding_revoke' || params.action === 'binding_compromise') {
    if (!params.targetBindingId) {
      throw new ProofError(400, 'invalid_input', `targetBindingId is required for ${params.action}`)
    }
    if (!isUuid(params.targetBindingId)) {
      throw new ProofError(404, 'binding_not_found', 'Target binding not found on this identity')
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
    if (!isUuid(params.targetRecoveryMethodId)) {
      throw new ProofError(404, 'recovery_method_not_found', 'Target recovery method not found on this identity')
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
    if (!isUuid(params.targetRecoveryRequestId)) {
      throw new ProofError(404, 'recovery_request_not_found', 'Target recovery request not found on this identity')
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
  if (!isUuid(params.ceremonyId)) {
    throw new ProofError(410, 'ceremony_expired_or_used', 'Step-up ceremony expired or already used')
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
    const now = new Date()
    await tx
      .update(identityCredentials)
      .set({
        signCount: counterCheck.nextCount,
        lastUsedAt: now,
      })
      .where(eq(identityCredentials.id, cred.id))

    await syncUserPasskeyCounter(tx, params.userId, cred.credentialId, counterCheck.nextCount, now)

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
  // Ensure the credential that authorized this step-up has not been revoked since issuance
  const [authorizingCred] = await tx
    .select({ id: identityCredentials.id })
    .from(identityCredentials)
    .where(
      and(
        eq(identityCredentials.id, row.stepUpCredentialId),
        eq(identityCredentials.identityId, params.identityId),
        eq(identityCredentials.status, 'active'),
      ),
    )
    .limit(1)
  if (!authorizingCred) {
    throw new ProofError(
      403,
      'credential_revoked',
      'The credential that authorized this step-up is no longer active',
    )
  }
  await assertStepUpAllowedUnderDuress(tx, {
    identityId: params.identityId,
    stepUpCredentialId: row.stepUpCredentialId,
    action: params.expectedAction,
  })
  return {
    authorizingCredentialId: row.stepUpCredentialId,
    assertion: row.stepUpAssertion ?? null,
  }
}

export async function consumeDuressStepUp(params: {
  userId: string
  identityId: string
  stepUpToken: string
  expectedAction: 'duress_update' | 'duress_disarm'
}): Promise<{ credentialId: string }> {
  return db.transaction(async (tx) => {
    const consumed = await consumeStepUpToken(tx, {
      userId: params.userId,
      identityId: params.identityId,
      stepUpToken: params.stepUpToken,
      expectedAction: params.expectedAction,
    })
    return { credentialId: consumed.authorizingCredentialId }
  })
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
    requirePostQuantumProofs: row?.requirePostQuantumProofs ?? false,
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
    initiatedChannel: r.initiatedChannel,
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
  existingPasskeyId?: unknown
  enableForLogin?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  if (!params.stepUpToken || typeof params.stepUpToken !== 'string') {
    throw new ProofError(
      403,
      'step_up_required',
      'Fresh WebAuthn user verification from an existing credential is required before enrolling a new credential',
    )
  }
  const existingPasskeyId =
    typeof params.existingPasskeyId === 'string' && params.existingPasskeyId.trim()
      ? params.existingPasskeyId.trim()
      : null
  const enableForLogin = params.enableForLogin !== false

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

  // Optional: enroll an already-registered Virvi login passkey as a Proof factor (1 tap, zero duplicates)
  if (existingPasskeyId) {
    if (!isUuid(existingPasskeyId)) {
      throw new ProofError(400, 'invalid_passkey', 'Invalid account passkey ID')
    }
    const [loginPasskey] = await db
      .select()
      .from(userPasskeys)
      .where(
        and(
          eq(userPasskeys.id, existingPasskeyId),
          eq(userPasskeys.userId, params.userId),
          isNull(userPasskeys.revokedAt),
        ),
      )
      .limit(1)
    if (!loginPasskey) {
      throw new ProofError(404, 'passkey_not_found', 'Account passkey not found or has been revoked')
    }
    const [alreadyUsed] = await db
      .select({ id: identityCredentials.id })
      .from(identityCredentials)
      .where(eq(identityCredentials.credentialId, loginPasskey.credentialId))
      .limit(1)
    if (alreadyUsed) {
      throw new ProofError(
        409,
        'credential_exists',
        'This passkey is already registered on a Virvi Proof identity',
      )
    }

    const label = cleanText(params.label, 80, 'label', false) || loginPasskey.label || 'Virvi Login Passkey'
    const nonce = randomBytes(32).toString('base64url')
    const actionContext = {
      label,
      stepUpCeremonyId: stepUpRow.id,
      ceremonyMode: 'existing_passkey',
      existingPasskeyId: loginPasskey.id,
      existingCredentialId: loginPasskey.credentialId,
    }
    const challengeBytes = sha384Bytes(
      canonicalJson({ domain: ENROLL_DOMAIN, identityUrn: identity.urn, nonce, actionContext }),
    )
    const options = await generateAuthenticationOptions({
      rpID: config.proof.rpId,
      challenge: challengeBytes,
      userVerification: 'required',
      allowCredentials: [
        {
          id: loginPasskey.credentialId,
          transports: (loginPasskey.transports as AuthenticatorTransportFuture[]) || undefined,
        },
      ],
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
      ceremonyMode: 'existing_passkey' as const,
      options,
    }
  }

  const label = cleanText(params.label, 80, 'label', false) || 'Additional Passkey / Security Key'

  const existingCreds = await db
    .select({
      credentialId: identityCredentials.credentialId,
      transports: identityCredentials.transports,
    })
    .from(identityCredentials)
    .where(eq(identityCredentials.identityId, identity.id))

  const nonce = randomBytes(32).toString('base64url')
  const actionContext = { label, stepUpCeremonyId: stepUpRow.id, ceremonyMode: 'new_passkey', enableForLogin }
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
    ceremonyMode: 'new_passkey' as const,
    options: optionsWithHints,
  }
}

export async function finishCredentialEnrollment(params: {
  userId: string
  identityId: string
  ceremonyId: string
  stepUpToken: string
  response: RegistrationResponseJSON | AuthenticationResponseJSON
}) {
  if (!params.ceremonyId || typeof params.ceremonyId !== 'string') {
    throw new ProofError(400, 'invalid_ceremony', 'ceremonyId is required')
  }
  if (!isUuid(params.ceremonyId)) {
    throw new ProofError(410, 'ceremony_expired_or_used', 'Registration ceremony expired or already used')
  }
  if (!params.response || typeof params.response !== 'object' || typeof params.response.id !== 'string' || !params.response.response) {
    throw new ProofError(400, 'invalid_webauthn_response', 'Valid WebAuthn response is required')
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

  const ctx = ceremony.actionContext as {
    label?: string
    ceremonyMode?: 'existing_passkey' | 'new_passkey'
    existingPasskeyId?: string
    enableForLogin?: boolean
  }
  const label = ctx.label || 'Additional Passkey'

  // Branch A: Reuse an existing account login passkey
  if (ctx.ceremonyMode === 'existing_passkey' && ctx.existingPasskeyId) {
    const [loginPasskey] = await db
      .select()
      .from(userPasskeys)
      .where(
        and(
          eq(userPasskeys.id, ctx.existingPasskeyId),
          eq(userPasskeys.userId, params.userId),
          isNull(userPasskeys.revokedAt),
        ),
      )
      .limit(1)
    if (!loginPasskey || loginPasskey.credentialId !== params.response.id) {
      throw new ProofError(403, 'passkey_mismatch', 'Use the selected Virvi login passkey to complete enrollment')
    }

    const storage = classifyStorageClass({
      credentialDeviceType: loginPasskey.deviceType,
      credentialBackedUp: loginPasskey.backedUp,
    })

    let authVerification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>
    try {
      authVerification = await verifyAuthenticationResponse({
        response: params.response as AuthenticationResponseJSON,
        expectedChallenge: ceremony.challenge,
        expectedOrigin: config.proof.expectedOrigins,
        expectedRPID: config.proof.rpId,
        requireUserVerification: true,
        credential: {
          id: loginPasskey.credentialId,
          publicKey: isoBase64URL.toBuffer(loginPasskey.publicKey),
          counter: storage.storageClass === 'synced' ? 0 : Number(loginPasskey.counter),
          transports: (loginPasskey.transports as AuthenticatorTransportFuture[]) || undefined,
        },
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'WebAuthn enrollment verification failed'
      if (/counter/i.test(msg)) throw new ProofError(409, 'counter_regression', msg)
      throw new ProofError(400, 'webauthn_verification_failed', msg)
    }

    if (!authVerification.verified || !authVerification.authenticationInfo.userVerified) {
      throw new ProofError(403, 'user_verification_required', 'Fresh biometric or PIN user verification is required')
    }

    const counterCheck = validateSignCount({
      storageClass: storage.storageClass,
      previousCount: Number(loginPasskey.counter),
      newCount: authVerification.authenticationInfo.newCounter,
    })
    if (!counterCheck.ok) {
      throw new ProofError(409, 'counter_regression', counterCheck.error)
    }

    let parsedKey: ReturnType<typeof parseCosePublicKey>
    try {
      parsedKey = parseCosePublicKey(isoBase64URL.toBuffer(loginPasskey.publicKey))
    } catch (err) {
      throw new ProofError(
        400,
        'unsupported_algorithm',
        err instanceof Error ? err.message : 'Unsupported signing key algorithm',
      )
    }

    const publicKeyCose = loginPasskey.publicKey
    const keyFingerprint = sha384Hex(publicKeyCose)
    const now = new Date()

    try {
      return await db.transaction(async (tx) => {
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
            credentialId: loginPasskey.credentialId,
            label,
            kind: 'webauthn',
            algorithm: parsedKey.algorithm,
            publicKeyCose,
            publicKeyJwk: parsedKey.jwk,
            keyFingerprint,
            aaguid: ZERO_AAGUID_STR,
            backupEligible: storage.backupEligible,
            backupState: storage.backupState,
            storageClass: storage.storageClass,
            attestationType: 'none',
            transports: loginPasskey.transports ?? [],
            signCount: counterCheck.nextCount,
            status: 'active',
            isGenesis: false,
            authorizedByCredentialId: stepUp.authorizingCredentialId,
            lastUsedAt: now,
          })
          .returning()

        await syncUserPasskeyCounter(tx, params.userId, loginPasskey.credentialId, counterCheck.nextCount, now)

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
            reusedLoginPasskey: true,
          },
          assertion: stepUp.assertion,
        })

        return {
          credential: formatOwnerCredential(credential, loginPasskey.id),
          event: formatPublicEvent(event),
          alsoEnabledForLogin: true,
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

  // Branch B: Register a brand-new passkey / hardware security key
  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>
  try {
    verification = await verifyRegistrationResponse({
      response: params.response as RegistrationResponseJSON,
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
          aaguid: info.aaguid || ZERO_AAGUID_STR,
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

      let alsoEnabledForLogin = false
      if (ctx.enableForLogin !== false) {
        alsoEnabledForLogin = await upsertLoginPasskeyFromProof(tx, {
          userId: params.userId,
          credentialId: info.credential.id,
          publicKeyCose,
          counter: info.credential.counter,
          transports: info.credential.transports ?? [],
          deviceType: info.credentialDeviceType,
          backedUp: info.credentialBackedUp,
          label,
        })
      }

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
        alsoEnabledForLogin,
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

/** Opt an existing active Virvi Proof WebAuthn credential into Virvi account sign-in as well. */
export async function enableProofCredentialForLogin(params: {
  userId: string
  identityId: string
  credentialId: string
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  const [cred] = await db
    .select()
    .from(identityCredentials)
    .where(
      and(
        eq(identityCredentials.id, params.credentialId),
        eq(identityCredentials.identityId, identity.id),
        eq(identityCredentials.status, 'active'),
      ),
    )
    .limit(1)
  if (!cred) {
    throw new ProofError(404, 'credential_not_found', 'Active credential not found on this identity')
  }
  if (cred.kind !== 'webauthn') {
    throw new ProofError(400, 'not_webauthn', 'Only WebAuthn passkeys and security keys can sign in to Virvi')
  }

  // Never allow a designated duress decoy passkey to be enabled as a normal account login passkey
  const [duressCfg] = await db
    .select({ duressCredentialId: identityDuressConfigs.duressCredentialId })
    .from(identityDuressConfigs)
    .where(eq(identityDuressConfigs.identityId, identity.id))
    .limit(1)
  if (duressCfg?.duressCredentialId === cred.id) {
    throw new ProofError(409, 'duress_credential_not_allowed', 'A designated Duress Proof key cannot be enabled for Virvi account sign-in')
  }

  const [existing] = await db
    .select()
    .from(userPasskeys)
    .where(eq(userPasskeys.credentialId, cred.credentialId))
    .limit(1)

  if (existing) {
    if (existing.userId !== params.userId) {
      throw new ProofError(409, 'credential_exists', 'This passkey is linked to a different Virvi account')
    }
    if (existing.revokedAt) {
      const [restored] = await db
        .update(userPasskeys)
        .set({
          revokedAt: null,
          counter: Math.max(Number(existing.counter), cred.signCount),
          label: cred.label.slice(0, 80) || existing.label,
        })
        .where(eq(userPasskeys.id, existing.id))
        .returning({ id: userPasskeys.id })
      return { loginPasskeyId: restored.id, alreadyEnabled: false }
    }
    return { loginPasskeyId: existing.id, alreadyEnabled: true }
  }

  const [created] = await db
    .insert(userPasskeys)
    .values({
      userId: params.userId,
      credentialId: cred.credentialId,
      publicKey: cred.publicKeyCose,
      counter: cred.signCount,
      transports: cred.transports ?? [],
      deviceType: cred.backupEligible ? 'multiDevice' : 'singleDevice',
      backedUp: cred.backupState,
      label: cred.label.slice(0, 80) || 'Passkey',
    })
    .returning({ id: userPasskeys.id })

  return { loginPasskeyId: created.id, alreadyEnabled: false }
}

// ── 3b. Post-Quantum Credential Enrollment (FIPS 204 ML-DSA + Opaque Seed Vault) ──

export async function startPqCredentialEnrollment(params: {
  userId: string
  identityId: string
  stepUpToken: string
  label?: unknown
  algorithm?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  if (!params.stepUpToken || typeof params.stepUpToken !== 'string') {
    throw new ProofError(
      403,
      'step_up_required',
      'Fresh WebAuthn user verification from an existing credential is required before enrolling a post-quantum key',
    )
  }

  const requestedAlg = params.algorithm ?? 'ML-DSA-65'
  if (!isAllowedPqAlgorithm(requestedAlg)) {
    throw new ProofError(400, 'invalid_input', 'PQ algorithm must be "ML-DSA-65" or "ML-DSA-87"')
  }
  const algorithm: AllowedPqAlgorithm = requestedAlg
  const label = cleanText(params.label, 80, 'label', false) || `Post-Quantum Key (${algorithm})`

  // Pre-check that stepUpToken is valid and unconsumed (consumed atomically on finish)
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

  const challenge = randomBytes(32).toString('base64url')
  const expiresAt = new Date(Date.now() + CEREMONY_TTL_MS)
  const [ceremony] = await db
    .insert(identityWebauthnCeremonies)
    .values({
      userId: params.userId,
      identityId: identity.id,
      purpose: 'pq_credential_enroll',
      challengeHash: sha384Hex(`pq-enroll:${identity.id}:${challenge}`),
      challenge,
      actionContext: {
        algorithm,
        label,
        stepUpCeremonyId: stepUpRow.id,
      },
      expiresAt,
    })
    .returning()

  return {
    ceremonyId: ceremony.id,
    domain: PROOF_V2_PQ_ENROLL_DOMAIN,
    action: 'enroll_pq_credential' as const,
    algorithm,
    label,
    challenge,
    identityUrn: identity.urn,
    genesisFingerprint: identity.genesisFingerprint,
    expiresAt: expiresAt.toISOString(),
  }
}

export async function finishPqCredentialEnrollment(params: {
  userId: string
  identityId: string
  ceremonyId: string
  stepUpToken: string
  algorithm?: unknown
  publicKeyRaw: unknown
  proofOfPossessionSignature: unknown
  encryptedSeedVault?: unknown
  label?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  if (!params.ceremonyId || typeof params.ceremonyId !== 'string') {
    throw new ProofError(400, 'invalid_ceremony', 'ceremonyId is required')
  }
  if (!isUuid(params.ceremonyId)) {
    throw new ProofError(410, 'ceremony_expired_or_used', 'PQ enrollment challenge expired or already used')
  }

  // Validate opaque encrypted seed vault BEFORE consuming ceremony so client typos fail fast
  let sanitizedVault: ReturnType<typeof validateEncryptedSeedVault>
  try {
    sanitizedVault = validateEncryptedSeedVault(params.encryptedSeedVault)
  } catch (err) {
    throw new ProofError(400, 'invalid_seed_vault', err instanceof Error ? err.message : 'Invalid encryptedSeedVault')
  }

  const [ceremony] = await db
    .update(identityWebauthnCeremonies)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(identityWebauthnCeremonies.id, params.ceremonyId),
        eq(identityWebauthnCeremonies.userId, params.userId),
        eq(identityWebauthnCeremonies.identityId, identity.id),
        eq(identityWebauthnCeremonies.purpose, 'pq_credential_enroll'),
        isNull(identityWebauthnCeremonies.consumedAt),
        gt(identityWebauthnCeremonies.expiresAt, new Date()),
      ),
    )
    .returning()

  if (!ceremony) {
    throw new ProofError(410, 'ceremony_expired_or_used', 'PQ enrollment challenge expired or already used')
  }

  const expectedAlg = ceremony.actionContext.algorithm as AllowedPqAlgorithm
  const algorithm = params.algorithm ?? expectedAlg
  if (algorithm !== expectedAlg) {
    throw new ProofError(400, 'algorithm_mismatch', `Expected ${expectedAlg} matching enrollment challenge`)
  }

  const label =
    (params.label !== undefined ? cleanText(params.label, 80, 'label', false) : '') ||
    (ceremony.actionContext.label as string) ||
    `Post-Quantum Key (${expectedAlg})`

  let validatedPq: Awaited<ReturnType<typeof validatePqPublicKeyAndProofOfPossession>>
  try {
    validatedPq = await validatePqPublicKeyAndProofOfPossession({
      algorithm,
      publicKeyRaw: params.publicKeyRaw,
      proofOfPossessionSignature: params.proofOfPossessionSignature,
      identityUrn: identity.urn,
      genesisFingerprint: identity.genesisFingerprint,
      challenge: ceremony.challenge,
    })
  } catch (err) {
    throw new ProofError(400, 'invalid_pq_credential', err instanceof Error ? err.message : 'Invalid PQ credential or proof-of-possession signature')
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM identities WHERE id = ${identity.id} FOR UPDATE`)

    const stepUp = await consumeStepUpToken(tx, {
      userId: params.userId,
      identityId: identity.id,
      stepUpToken: params.stepUpToken,
      expectedAction: 'credential_enroll',
    })

    const [dup] = await tx
      .select({ id: identityCredentials.id })
      .from(identityCredentials)
      .where(
        and(
          eq(identityCredentials.identityId, identity.id),
          eq(identityCredentials.keyFingerprint, validatedPq.keyFingerprint),
        ),
      )
      .limit(1)
    if (dup) {
      throw new ProofError(409, 'credential_exists', 'This post-quantum public key is already registered on this identity')
    }

    const rowId = randomUUID()
    const [credential] = await tx
      .insert(identityCredentials)
      .values({
        id: rowId,
        identityId: identity.id,
        credentialId: `pq_${rowId}`,
        label,
        kind: 'pq_mldsa',
        algorithm: validatedPq.algorithm,
        publicKeyCose: '',
        publicKeyJwk: null,
        publicKeyRaw: validatedPq.publicKeyRaw,
        encryptedSeedVault: sanitizedVault,
        keyFingerprint: validatedPq.keyFingerprint,
        aaguid: '00000000-0000-0000-0000-000000000000',
        backupEligible: Boolean(sanitizedVault),
        backupState: Boolean(sanitizedVault),
        storageClass: sanitizedVault ? 'synced' : 'device_bound',
        attestationType: 'self',
        transports: [],
        signCount: 0,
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
        credentialRef: credentialRefFor(credential),
        label: credential.label,
        kind: credential.kind,
        keyFingerprint: credential.keyFingerprint,
        algorithm: credential.algorithm,
        storageClass: credential.storageClass,
        hasEncryptedSeedVault: Boolean(sanitizedVault),
        authorizedByCredentialRef: `cred_${stepUp.authorizingCredentialId}`,
      },
      assertion: stepUp.assertion,
    })

    return {
      credential: formatOwnerCredential(credential),
      event: formatPublicEvent(event),
    }
  })
}

export async function getPqCredentialVault(params: {
  userId: string
  identityId: string
  credentialId: string
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  const [cred] = await db
    .select()
    .from(identityCredentials)
    .where(
      and(
        eq(identityCredentials.id, params.credentialId),
        eq(identityCredentials.identityId, identity.id),
        eq(identityCredentials.kind, 'pq_mldsa'),
      ),
    )
    .limit(1)
  if (!cred) {
    throw new ProofError(404, 'credential_not_found', 'Post-quantum credential not found on this identity')
  }
  return {
    credentialId: cred.id,
    reference: credentialRefFor(cred),
    label: cred.label,
    algorithm: cred.algorithm,
    keyFingerprint: cred.keyFingerprint,
    status: cred.status,
    encryptedSeedVault: cred.encryptedSeedVault ?? null,
  }
}

export async function updatePqCredentialVault(params: {
  userId: string
  identityId: string
  credentialId: string
  stepUpToken: string
  encryptedSeedVault: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  let sanitizedVault: ReturnType<typeof validateEncryptedSeedVault>
  try {
    sanitizedVault = validateEncryptedSeedVault(params.encryptedSeedVault)
  } catch (err) {
    throw new ProofError(400, 'invalid_seed_vault', err instanceof Error ? err.message : 'Invalid encryptedSeedVault')
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM identities WHERE id = ${identity.id} FOR UPDATE`)
    const [target] = await tx
      .select()
      .from(identityCredentials)
      .where(
        and(
          eq(identityCredentials.id, params.credentialId),
          eq(identityCredentials.identityId, identity.id),
          eq(identityCredentials.kind, 'pq_mldsa'),
          eq(identityCredentials.status, 'active'),
        ),
      )
      .limit(1)
    if (!target) {
      throw new ProofError(404, 'credential_not_found', 'Active post-quantum credential not found on this identity')
    }

    await consumeStepUpToken(tx, {
      userId: params.userId,
      identityId: identity.id,
      stepUpToken: params.stepUpToken,
      expectedAction: 'pq_vault_update',
      expectedTargetCredentialId: target.id,
    })

    const [updated] = await tx
      .update(identityCredentials)
      .set({
        encryptedSeedVault: sanitizedVault,
        backupEligible: Boolean(sanitizedVault),
        backupState: Boolean(sanitizedVault),
        storageClass: sanitizedVault ? 'synced' : 'device_bound',
      })
      .where(eq(identityCredentials.id, target.id))
      .returning()

    return {
      credential: formatOwnerCredential(updated),
      encryptedSeedVault: updated.encryptedSeedVault ?? null,
    }
  })
}

// ── 4. Credential Revocation (Requires Step-Up, Never Last WebAuthn Credential) ─────

export type CredentialRevokeCategory = 'device_upgrade' | 'device_lost' | 'compromised' | 'other'
const REVOKE_CATEGORIES = new Set<CredentialRevokeCategory>(['device_upgrade', 'device_lost', 'compromised', 'other'])

export async function revokeCredential(params: {
  userId: string
  identityId: string
  credentialId: string
  stepUpToken: string
  reason?: unknown
  category?: unknown
  archive?: unknown
  alsoRevokeLoginPasskey?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  const category: CredentialRevokeCategory =
    typeof params.category === 'string' && REVOKE_CATEGORIES.has(params.category as CredentialRevokeCategory)
      ? (params.category as CredentialRevokeCategory)
      : 'other'
  const defaultReason =
    category === 'device_upgrade'
      ? 'Routine device upgrade'
      : category === 'device_lost'
        ? 'Device lost'
        : category === 'compromised'
          ? 'Key or device compromised'
          : 'Revoked by identity controller'
  const reason = cleanText(params.reason, 240, 'reason', false) || defaultReason
  const archive = params.archive === true
  const alsoRevokeLoginPasskey = params.alsoRevokeLoginPasskey === true

  const out = await db.transaction(async (tx) => {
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
    const activeWebAuthn = active.filter((c) => c.kind === 'webauthn')
    if (target.kind === 'webauthn' && activeWebAuthn.length <= 1) {
      throw new ProofError(
        409,
        'last_active_credential',
        'Cannot revoke the last active WebAuthn credential on an identity. Enroll another credential first.',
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
        revokeCategory: category,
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
        credentialRef: credentialRefFor(revoked),
        kind: revoked.kind,
        keyFingerprint: revoked.keyFingerprint,
        reason,
        revokeCategory: category,
        revokedByCredentialRef: `cred_${stepUp.authorizingCredentialId}`,
      },
      assertion: stepUp.assertion,
      occurredAt: now,
    })

    let loginPasskeyRevoked = false
    let loginPasskeyRevokeSkippedReason: 'last_sign_in_method' | undefined
    if (alsoRevokeLoginPasskey && target.kind === 'webauthn') {
      await tx.execute(sql`SELECT id FROM users WHERE id = ${params.userId} FOR UPDATE`)
      const [matchingLogin] = await tx
        .select({ id: userPasskeys.id })
        .from(userPasskeys)
        .where(
          and(
            eq(userPasskeys.userId, params.userId),
            eq(userPasskeys.credentialId, target.credentialId),
            isNull(userPasskeys.revokedAt),
          ),
        )
        .limit(1)
      if (matchingLogin) {
        const counts = await countSignInMethods(params.userId, tx)
        if (counts.totalMethods > 1) {
          await tx.update(userPasskeys).set({ revokedAt: now }).where(eq(userPasskeys.id, matchingLogin.id))
          loginPasskeyRevoked = true
        } else {
          loginPasskeyRevokeSkippedReason = 'last_sign_in_method'
        }
      }
    }

    return {
      credential: formatPublicCredential(revoked),
      event: formatPublicEvent(event),
      loginPasskeyRevoked,
      ...(loginPasskeyRevokeSkippedReason ? { loginPasskeyRevokeSkippedReason } : {}),
    }
  })

  await emitWebhook(
    params.userId,
    'proof.credential_revoked',
    {
      identityId: identity.id,
      identityUrn: identity.urn,
      handle: identity.handle,
      credentialRef: out.credential.reference,
      kind: out.credential.kind,
      algorithm: out.credential.algorithm,
      keyFingerprint: out.credential.keyFingerprint,
      reason,
      eventSeq: out.event.seq,
      eventHash: out.event.eventHash,
      occurredAt: out.event.occurredAt,
    },
    `proof.credential_revoked:${identity.id}:${out.event.seq}`,
  )

  return out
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
  if (!isUuid(params.credentialId)) {
    throw new ProofError(404, 'credential_not_found', 'Credential not found on this identity')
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
  const maxBase64Len = Math.ceil((MAX_PROOF_MEDIA_BYTES * 4) / 3) + 16
  if (stripped.length > maxBase64Len) {
    throw new ProofError(413, 'image_too_large', 'Image must be a valid file under 5 MB')
  }
  const raw = Buffer.from(stripped, 'base64')
  if (raw.length === 0 || raw.length > MAX_PROOF_MEDIA_BYTES) {
    throw new ProofError(413, 'image_too_large', 'Image must be a valid file under 5 MB')
  }

  let webpBuffer: Buffer
  let width: number
  let height: number
  try {
    const meta = await sharp(raw, { failOn: 'error', limitInputPixels: 40_000_000 }).metadata()
    if (!meta.format || !['jpeg', 'png', 'webp', 'avif', 'gif'].includes(meta.format)) {
      throw new ProofError(415, 'unsupported_image_format', 'Only PNG, JPEG, WebP, GIF, or AVIF images are supported')
    }
    const targetW = params.kind === 'avatar' ? 400 : 1500
    const targetH = params.kind === 'avatar' ? 400 : 500
    // sharp strips EXIF/GPS/XMP by default when `.withMetadata()` is NOT called — privacy safe!
    webpBuffer = await sharp(raw, { failOn: 'error', limitInputPixels: 40_000_000 })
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
    credentials: ReturnType<typeof formatOwnerCredential>[]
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
  const activeLoginPasskeys = await db
    .select({ id: userPasskeys.id, credentialId: userPasskeys.credentialId })
    .from(userPasskeys)
    .where(and(eq(userPasskeys.userId, userId), isNull(userPasskeys.revokedAt)))
  const loginPasskeyByCredId = new Map(activeLoginPasskeys.map((p) => [p.credentialId, p.id]))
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
      credentials: creds.map((c) => formatOwnerCredential(c, loginPasskeyByCredId.get(c.credentialId) ?? null)),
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

/** Active Virvi account login passkeys for `userId`, annotated with whether each is already in Virvi Proof. */
export async function listLinkableAccountPasskeys(userId: string) {
  const passkeys = await db
    .select()
    .from(userPasskeys)
    .where(and(eq(userPasskeys.userId, userId), isNull(userPasskeys.revokedAt)))
    .orderBy(desc(userPasskeys.createdAt))

  if (passkeys.length === 0) return []

  const credIds = passkeys.map((p) => p.credentialId)
  const existingProof = await db
    .select({
      credentialId: identityCredentials.credentialId,
      identityId: identities.id,
      handle: identities.handle,
      status: identityCredentials.status,
    })
    .from(identityCredentials)
    .innerJoin(identities, eq(identities.id, identityCredentials.identityId))
    .where(inArray(identityCredentials.credentialId, credIds))

  const proofByCredId = new Map<string, { identityId: string; handle: string; status: string }>()
  for (const row of existingProof) {
    proofByCredId.set(row.credentialId, { identityId: row.identityId, handle: row.handle, status: row.status })
  }

  return passkeys.map((p) => {
    const linked = proofByCredId.get(p.credentialId) ?? null
    return {
      id: p.id,
      label: p.label,
      deviceType: p.deviceType,
      backedUp: p.backedUp,
      transports: p.transports ?? [],
      lastUsedAt: p.lastUsedAt ? p.lastUsedAt.toISOString() : null,
      createdAt: p.createdAt.toISOString(),
      alreadyInProof: linked,
    }
  })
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

  const publicDelegationRows = await db
    .select()
    .from(identityDelegations)
    .where(
      and(
        eq(identityDelegations.identityId, row.id),
        eq(identityDelegations.status, 'active'),
        eq(identityDelegations.showPublicly, true),
        gt(identityDelegations.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(identityDelegations.createdAt))

  const policy = await loadIdentityPolicy(row.id)
  const factorIndependence = analyzeIndependentFactors(creds, recoveryMethods)
  const chain = verifyEventChain(row.urn, events)
  const formattedCreds = creds.map(formatPublicCredential)
  const formattedBindings = bindings.map(formatPublicBinding)
  const formattedRecoveryMethods = recoveryMethods.map(formatPublicRecoveryMethod)
  const activeCount = formattedCreds.filter((c) => c.status === 'active').length
  const routineUpgradeCount = formattedCreds.filter(
    (c) => c.status === 'revoked' && c.revokeCategory === 'device_upgrade',
  ).length
  const activePqCount = formattedCreds.filter((c) => c.status === 'active' && c.kind === 'pq_mldsa').length
  const deviceBoundCount = formattedCreds.filter(
    (c) => c.status === 'active' && c.kind === 'webauthn' && c.storageClass === 'device_bound',
  ).length
  const syncedCount = formattedCreds.filter(
    (c) => c.status === 'active' && c.kind === 'webauthn' && c.storageClass === 'synced',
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
      activePqCredentialCount: activePqCount,
      postQuantumReady: activePqCount > 0,
      deviceBoundCredentialCount: deviceBoundCount,
      syncedCredentialCount: syncedCount,
      independentFactorCount: factorIndependence.independentFactorCount,
      hasOfflineRecoveryKit: factorIndependence.hasOfflineRecoveryKit,
      revokedCredentialCount: formattedCreds.length - activeCount,
      routineUpgradeCount,
      incidentCount,
      disputedBindingCount,
      compromisedBindingCount,
    },
    credentials: formattedCreds,
    bindings: formattedBindings,
    recoveryMethods: formattedRecoveryMethods,
    publicDelegations: publicDelegationRows.map((d) => ({
      delegationId: d.delegationId,
      delegateLabel: d.delegateLabel,
      delegateAlgorithm: d.delegateAlgorithm,
      delegateKeyFingerprint: d.delegateKeyFingerprint,
      scopes: d.scopes,
      audience: d.audience,
      notBefore: d.notBefore.toISOString(),
      expiresAt: d.expiresAt.toISOString(),
      createdAt: d.createdAt.toISOString(),
    })),
    continuityLog: events.map(formatPublicEvent),
    manifestUrl: `${config.proof.issuer}/api/proof/profiles/${encodeURIComponent(row.handle)}/manifest.json`,
  }
}

export async function getPublicKeyManifest(handleOrUrn: string) {
  const profile = await getPublicProfile(handleOrUrn)
  if (!profile) return null
  const hasPqMaterial =
    profile.credentials.some((c) => c.kind === 'pq_mldsa' || Boolean(c.publicKeyRaw)) ||
    profile.continuityLog.some((e) => Boolean((e as { pqSignature?: unknown }).pqSignature))
  return {
    manifestVersion: (hasPqMaterial ? 2 : 1) as 1 | 2,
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

// ── 7. Quick Proof Issuance & Opt-In Short-Link References (LIV-269 + v2 PQ) ──

const QUICK_PROOF_DEFAULT_TTL_S = 300 // 5 minutes
const QUICK_PROOF_MIN_TTL_S = 60
const QUICK_PROOF_MAX_TTL_S = 900 // 15 minutes
const ARTIFACT_RETAIN_AFTER_EXPIRY_MS = 24 * 3600_000

async function resolveV2SigningSelection(params: {
  identityId: string
  signatureType: 'hybrid' | 'pq'
  webauthnCredentialId?: string
  pqCredentialId?: string
}) {
  const allActive = await db
    .select()
    .from(identityCredentials)
    .where(and(eq(identityCredentials.identityId, params.identityId), eq(identityCredentials.status, 'active')))
    .orderBy(desc(identityCredentials.createdAt))

  const pqCreds = allActive.filter((c) => c.kind === 'pq_mldsa')
  if (pqCreds.length === 0) {
    throw new ProofError(
      409,
      'no_active_pq_credentials',
      'Identity has no active FIPS 204 ML-DSA post-quantum credential. Enroll a PQ key first.',
    )
  }

  let pqCred = pqCreds[0]
  if (params.pqCredentialId) {
    const cleanPq = params.pqCredentialId.trim()
    const matched = pqCreds.find((c) => c.id === cleanPq || credentialRefFor(c) === cleanPq)
    if (!matched) {
      throw new ProofError(404, 'pq_credential_not_found', 'Requested active post-quantum credential not found on this identity')
    }
    pqCred = matched
  }

  let webauthnCred: (typeof allActive)[number] | null = null
  if (params.signatureType === 'hybrid') {
    const webauthnCreds = allActive.filter((c) => c.kind === 'webauthn')
    if (webauthnCreds.length === 0) {
      throw new ProofError(409, 'no_active_credentials', 'Identity has no active WebAuthn signing credentials for hybrid signing')
    }
    if (params.webauthnCredentialId) {
      const cleanWa = params.webauthnCredentialId.trim()
      const matched = webauthnCreds.find(
        (c) => c.id === cleanWa || `cred_${c.id}` === cleanWa || c.credentialId === cleanWa,
      )
      if (!matched) {
        throw new ProofError(404, 'credential_not_found', 'Requested active WebAuthn credential not found on this identity')
      }
      webauthnCred = matched
    } else {
      // Prefer device-bound WebAuthn credential if available, otherwise newest active passkey
      webauthnCred = webauthnCreds.find((c) => c.storageClass === 'device_bound') ?? webauthnCreds[0]
    }
  }

  const requiredSignatures: VirviProofV2SignatureTarget[] = []
  if (webauthnCred) {
    requiredSignatures.push({
      type: 'webauthn',
      credentialId: `cred_${webauthnCred.id}`,
      algorithm: webauthnCred.algorithm as AllowedVerificationAlgorithm,
      keyFingerprint: webauthnCred.keyFingerprint,
    })
  }
  requiredSignatures.push({
    type: 'pq',
    credentialId: credentialRefFor(pqCred),
    algorithm: pqCred.algorithm as AllowedPqAlgorithm,
    keyFingerprint: pqCred.keyFingerprint,
  })

  return { webauthnCred, pqCred, requiredSignatures }
}

function parseRequestedProofVersion(params: {
  rawVersion?: unknown
  rawSignatureType?: unknown
  pqCredentialId?: unknown
  requirePostQuantum: boolean
}): { version: 1 | 2; signatureType: 'webauthn' | 'hybrid' | 'pq' } {
  const explicitlyV1 = params.rawVersion === 1 || params.rawVersion === '1'
  const explicitlyV2 = params.rawVersion === 2 || params.rawVersion === '2'
  const sigType =
    params.rawSignatureType === 'hybrid' || params.rawSignatureType === 'pq'
      ? params.rawSignatureType
      : undefined
  const wantsV2 = explicitlyV2 || Boolean(sigType) || Boolean(params.pqCredentialId) || params.requirePostQuantum

  if (params.requirePostQuantum && explicitlyV1) {
    throw new ProofError(
      403,
      'post_quantum_required',
      'Post-quantum Virvi Proof v2 signing is required by policy or challenge',
    )
  }
  if (params.rawVersion !== undefined && params.rawVersion !== null && !explicitlyV1 && !explicitlyV2) {
    throw new ProofError(400, 'invalid_input', 'version must be 1 or 2')
  }
  if (
    params.rawSignatureType !== undefined &&
    params.rawSignatureType !== null &&
    params.rawSignatureType !== 'webauthn' &&
    params.rawSignatureType !== 'hybrid' &&
    params.rawSignatureType !== 'pq'
  ) {
    throw new ProofError(400, 'invalid_input', 'signatureType must be "webauthn", "hybrid", or "pq"')
  }
  if (!wantsV2) {
    return { version: 1, signatureType: 'webauthn' }
  }
  return { version: 2, signatureType: sigType ?? 'hybrid' }
}

export async function startQuickProof(params: {
  userId: string
  identityId: string
  purpose?: unknown
  platform?: unknown
  recipient?: unknown
  description?: unknown
  contentSha256?: unknown
  contentName?: unknown
  contentType?: unknown
  contentBytes?: unknown
  ttlSeconds?: unknown
  createShortLink?: unknown
  version?: unknown
  signatureType?: unknown
  webauthnCredentialId?: unknown
  pqCredentialId?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  const policy = await loadIdentityPolicy(identity.id)
  const requested = parseRequestedProofVersion({
    rawVersion: params.version,
    rawSignatureType: params.signatureType,
    pqCredentialId: params.pqCredentialId,
    requirePostQuantum: policy.requirePostQuantumProofs,
  })

  const rawContentHash = cleanText(params.contentSha256, 64, 'contentSha256', false)
  let contentSha256: string | undefined
  if (rawContentHash) {
    if (!/^[0-9a-f]{64}$/i.test(rawContentHash)) {
      throw new ProofError(400, 'invalid_input', 'contentSha256 must be a 64-character hex SHA-256 digest')
    }
    contentSha256 = rawContentHash.toLowerCase()
  }
  const contentName = cleanText(params.contentName, 160, 'contentName', false)
  const contentType = cleanText(params.contentType, 120, 'contentType', false)
  let contentBytes: number | undefined
  if (params.contentBytes !== undefined && params.contentBytes !== null && params.contentBytes !== '') {
    const n = Number(params.contentBytes)
    if (!Number.isInteger(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) {
      throw new ProofError(400, 'invalid_input', 'contentBytes must be a non-negative integer')
    }
    contentBytes = n
  }
  if ((contentName || contentType || contentBytes !== undefined) && !contentSha256) {
    throw new ProofError(400, 'invalid_input', 'contentSha256 is required when content metadata is provided')
  }

  const purpose =
    cleanText(params.purpose, 64, 'purpose', false) ||
    (contentSha256 ? 'content-authenticity' : 'identity-verification')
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
    platform || recipient || description || contentSha256
      ? {
          ...(platform ? { platform } : {}),
          ...(recipient ? { recipient } : {}),
          ...(description ? { description } : {}),
          ...(contentSha256 ? { contentSha256 } : {}),
          ...(contentName ? { contentName } : {}),
          ...(contentType ? { contentType } : {}),
          ...(contentBytes !== undefined ? { contentBytes } : {}),
        }
      : undefined

  const issuedAt = Math.floor(Date.now() / 1000)
  const notBefore = issuedAt
  const expiresAt = issuedAt + ttlSeconds
  const proofId = randomUUID()
  const challenge = randomBytes(32).toString('base64url') // 256-bit random nonce
  const ceremonyExpiresAt = new Date(Date.now() + CEREMONY_TTL_MS)

  // ── Virvi Proof v2 (Hybrid WebAuthn + FIPS 204 ML-DSA OR Standalone ML-DSA) ──
  if (requested.version === 2) {
    const sigType = requested.signatureType as 'hybrid' | 'pq'
    const selection = await resolveV2SigningSelection({
      identityId: identity.id,
      signatureType: sigType,
      webauthnCredentialId: typeof params.webauthnCredentialId === 'string' ? params.webauthnCredentialId : undefined,
      pqCredentialId: typeof params.pqCredentialId === 'string' ? params.pqCredentialId : undefined,
    })

    const proofClaimsV2 = {
      version: 2 as const,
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
      signatureType: sigType,
      requiredSignatures: selection.requiredSignatures,
    }

    const payload = await computeProofPayloadV2(proofClaimsV2)
    let options: Awaited<ReturnType<typeof generateAuthenticationOptions>> | null = null
    if (sigType === 'hybrid' && selection.webauthnCred) {
      options = await generateAuthenticationOptions({
        rpID: config.proof.rpId,
        challenge: base64UrlToBytes(payload.challenge),
        userVerification: 'required',
        timeout: CEREMONY_TTL_MS,
        allowCredentials: [
          {
            id: selection.webauthnCred.credentialId,
            transports: (selection.webauthnCred.transports as AuthenticatorTransportFuture[]) || undefined,
          },
        ],
      })
    }

    const ceremonyChallenge = options ? options.challenge : payload.challenge
    const [ceremony] = await db
      .insert(identityWebauthnCeremonies)
      .values({
        userId: params.userId,
        identityId: identity.id,
        purpose: 'quick_proof',
        challengeHash: sha384Hex(`v2:${proofId}:${ceremonyChallenge}`),
        challenge: ceremonyChallenge,
        actionContext: {
          proofVersion: 2,
          signatureType: sigType,
          proofClaims: proofClaimsV2,
          webauthnCredentialRowId: selection.webauthnCred?.id ?? null,
          pqCredentialRowId: selection.pqCred.id,
          createShortLink: params.createShortLink === true,
        },
        expiresAt: ceremonyExpiresAt,
      })
      .returning()

    return {
      ceremonyId: ceremony.id,
      expiresAt: ceremonyExpiresAt.toISOString(),
      proofVersion: 2 as const,
      signatureType: sigType,
      proofPreview: proofClaimsV2,
      canonicalPayload: payload.canonicalPayload,
      signingBytesBase64Url: bytesToBase64Url(payload.signingBytes),
      pqCredential: {
        id: selection.pqCred.id,
        reference: credentialRefFor(selection.pqCred),
        label: selection.pqCred.label,
        algorithm: selection.pqCred.algorithm as AllowedPqAlgorithm,
        keyFingerprint: selection.pqCred.keyFingerprint,
        hasEncryptedSeedVault: Boolean(selection.pqCred.encryptedSeedVault),
      },
      options,
    }
  }

  // ── Virvi Proof v1 (Classical WebAuthn — unchanged) ──────────────────────────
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

  const [ceremony] = await db
    .insert(identityWebauthnCeremonies)
    .values({
      userId: params.userId,
      identityId: identity.id,
      purpose: 'quick_proof',
      challengeHash: sha384Hex(options.challenge),
      challenge: options.challenge,
      actionContext: {
        proofVersion: 1,
        proofClaims,
        createShortLink: params.createShortLink === true,
      },
      expiresAt: ceremonyExpiresAt,
    })
    .returning()

  return {
    ceremonyId: ceremony.id,
    expiresAt: ceremonyExpiresAt.toISOString(),
    proofVersion: 1 as const,
    proofPreview: proofClaims,
    options,
  }
}

export async function completeQuickProof(params: {
  userId: string
  ceremonyId: string
  response?: AuthenticationResponseJSON
  pqSignatures?: VirviProofV2PqSignature[]
  headers?: Record<string, string | string[] | undefined>
  clientGeo?: ClientGeoInput | null
}) {
  if (!params.ceremonyId || typeof params.ceremonyId !== 'string') {
    throw new ProofError(400, 'invalid_ceremony', 'ceremonyId is required')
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

  const rawCtx = ceremony.actionContext as {
    proofVersion?: 1 | 2
    signatureType?: 'hybrid' | 'pq'
    proofClaims: Record<string, unknown>
    webauthnCredentialRowId?: string | null
    pqCredentialRowId?: string | null
    createShortLink: boolean
  }
  const proofVersion = rawCtx.proofVersion === 2 ? 2 : 1
  const needsWebAuthn = proofVersion === 1 || rawCtx.signatureType === 'hybrid'

  let verifiedWebAuthnCred: typeof identityCredentials.$inferSelect | null = null
  if (needsWebAuthn) {
    if (
      !params.response ||
      typeof params.response !== 'object' ||
      typeof params.response.id !== 'string' ||
      !params.response.response
    ) {
      throw new ProofError(400, 'invalid_webauthn_response', 'Valid WebAuthn authentication response is required')
    }

    const [cred] = await db
      .select()
      .from(identityCredentials)
      .where(
        and(
          eq(identityCredentials.identityId, ceremony.identityId),
          eq(identityCredentials.credentialId, params.response.id),
          eq(identityCredentials.kind, 'webauthn'),
          eq(identityCredentials.status, 'active'),
        ),
      )
      .limit(1)

    if (!cred) {
      throw new ProofError(403, 'credential_not_authorized', 'Credential is not an active signing credential for this identity')
    }
    if (proofVersion === 2 && rawCtx.webauthnCredentialRowId && cred.id !== rawCtx.webauthnCredentialRowId) {
      throw new ProofError(
        403,
        'credential_mismatch',
        'WebAuthn response came from a different credential than committed in v2 requiredSignatures',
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

    const now = new Date()
    await db
      .update(identityCredentials)
      .set({ signCount: counterCheck.nextCount, lastUsedAt: now })
      .where(eq(identityCredentials.id, cred.id))
    await syncUserPasskeyCounter(db, params.userId, cred.credentialId, counterCheck.nextCount, now)

    verifiedWebAuthnCred = cred
  }

  let proof: VirviProofArtifact
  if (proofVersion === 2) {
    if (!Array.isArray(params.pqSignatures) || params.pqSignatures.length === 0) {
      throw new ProofError(400, 'pq_signature_required', 'Virvi Proof v2 requires FIPS 204 ML-DSA pqSignatures')
    }
    const baseV2 = rawCtx.proofClaims as unknown as Omit<VirviProofV2, 'webauthn' | 'pqSignatures'>
    proof = {
      ...baseV2,
      ...(verifiedWebAuthnCred && params.response
        ? {
            webauthn: {
              credentialId: `cred_${verifiedWebAuthnCred.id}`,
              keyFingerprint: verifiedWebAuthnCred.keyFingerprint,
              assertion: {
                authenticatorData: params.response.response.authenticatorData,
                clientDataJSON: params.response.response.clientDataJSON,
                signature: params.response.response.signature,
                ...(params.response.response.userHandle ? { userHandle: params.response.response.userHandle } : {}),
              },
            },
          }
        : {}),
      pqSignatures: params.pqSignatures,
    }
  } else {
    const baseV1 = rawCtx.proofClaims as unknown as Omit<VirviProofV1, 'credentialId' | 'keyFingerprint' | 'assertion'>
    proof = {
      ...baseV1,
      credentialId: `cred_${verifiedWebAuthnCred!.id}`,
      keyFingerprint: verifiedWebAuthnCred!.keyFingerprint,
      assertion: {
        authenticatorData: params.response!.response.authenticatorData,
        clientDataJSON: params.response!.response.clientDataJSON,
        signature: params.response!.response.signature,
        ...(params.response!.response.userHandle ? { userHandle: params.response!.response.userHandle } : {}),
      },
    }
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
    requirePostQuantum: proofVersion === 2,
  })
  if (!selfCheck.cryptographicallyValid) {
    const clientErrCodes = new Set([
      'PQ_SIGNATURE_INVALID',
      'PQ_KEY_INVALID',
      'SIGNATURE_SET_MISMATCH',
      'SIGNATURE_INVALID',
      'SCHEMA_INVALID',
      'UNSIGNED_EXTRA_CLAIMS',
    ])
    const status = selfCheck.errorCode && clientErrCodes.has(selfCheck.errorCode) ? 400 : 500
    throw new ProofError(
      status,
      selfCheck.errorCode === 'PQ_SIGNATURE_INVALID' ? 'pq_signature_invalid' : 'proof_self_check_failed',
      `Issued proof failed independent cryptographic verification: ${selfCheck.errorCode}`,
    )
  }

  if (proofVersion === 2 && rawCtx.pqCredentialRowId) {
    await db
      .update(identityCredentials)
      .set({ lastUsedAt: new Date() })
      .where(eq(identityCredentials.id, rawCtx.pqCredentialRowId))
  }

  const fragmentUrl = `${config.proof.issuer}/proof/verify/#proof=${encodeProofFragment(proof)}`
  let shortCode: string | null = null
  let shareUrl: string | null = null

  if (rawCtx.createShortLink) {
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

  // Silently evaluate duress triggers without altering response payload or timing
  const proofCtx = (proof as { context?: { recipient?: string; platform?: string; description?: string } }).context
  await evaluateAndRecordDuressTrigger({
    identityId: ceremony.identityId,
    credentialId: verifiedWebAuthnCred?.id ?? rawCtx.pqCredentialRowId ?? null,
    proofId: proof.proofId,
    proofShortCode: shortCode,
    challengeCode: null,
    mode: 'quick',
    purpose: proof.purpose,
    recipient: proofCtx?.recipient,
    platform: proofCtx?.platform,
    description: proofCtx?.description,
    headers: params.headers,
    clientGeo: params.clientGeo,
  })

  return {
    proof,
    securityLevel: selfCheck.securityLevel,
    fragmentUrl,
    shortCode,
    shareUrl,
    replayNotice:
      'Quick Proofs are replayable by anyone holding the artifact during their validity window. For live conversation confirmation, use a Live Challenge Proof.',
  }
}

export async function getProofArtifactByShortCode(shortCode: string, viewerUserId?: string | null) {
  const clean = shortCode.trim()
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(clean)) return null
  const [row] = await db
    .select()
    .from(identityProofArtifacts)
    .where(and(eq(identityProofArtifacts.shortCode, clean), gt(identityProofArtifacts.retainUntil, new Date())))
    .limit(1)
  if (!row) return null
  const duressAlert = viewerUserId
    ? await resolveTrustedRecipientDuressAlert({
        viewerUserId,
        identityId: row.identityId,
        proofShortCode: row.shortCode,
      })
    : null
  return {
    shortCode: row.shortCode,
    mode: row.mode,
    proof: row.artifact as unknown as VirviProofArtifact,
    createdAt: row.createdAt.toISOString(),
    retainUntil: row.retainUntil.toISOString(),
    ...(duressAlert ? { duressAlert } : {}),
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
  requirePostQuantum?: unknown
}) {
  const targetStr = cleanText(params.target, 128, 'target', true)
  const identity = await resolvePublicIdentity(targetStr)
  if (!identity) {
    throw new ProofError(404, 'identity_not_found', 'Target Virvi Proof identity not found')
  }

  const requirePostQuantum = params.requirePostQuantum === true
  const activeCreds = await db
    .select({ id: identityCredentials.id, kind: identityCredentials.kind })
    .from(identityCredentials)
    .where(
      and(
        eq(identityCredentials.identityId, identity.id),
        eq(identityCredentials.status, 'active'),
      ),
    )
  if (!activeCreds.some((c) => c.kind === 'webauthn')) {
    throw new ProofError(409, 'no_active_credentials', 'Target identity has no active signing credentials')
  }
  if (requirePostQuantum && !activeCreds.some((c) => c.kind === 'pq_mldsa')) {
    throw new ProofError(
      409,
      'no_active_pq_credentials',
      'Target identity has not enrolled a post-quantum ML-DSA key yet',
    )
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
      requirePostQuantum,
      status: 'pending',
      expiresAt,
      retainUntil,
      createdAt: now,
    })
    .returning()

  return {
    challengeCode: row.challengeCode,
    status: 'pending' as const,
    requirePostQuantum: row.requirePostQuantum,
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

export async function getLiveChallenge(challengeCode: string, viewerUserId?: string | null) {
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

  const proof = (row.proofArtifact as unknown as VirviProofArtifact | null) ?? null
  const duressAlert =
    viewerUserId && effectiveStatus === 'fulfilled'
      ? await resolveTrustedRecipientDuressAlert({
          viewerUserId,
          identityId: row.identityId,
          challengeCode: row.challengeCode,
        })
      : null
  return {
    challengeCode: row.challengeCode,
    status: effectiveStatus,
    requirePostQuantum: row.requirePostQuantum,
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
    ...(duressAlert ? { duressAlert } : {}),
  }
}

export async function startLiveChallengeResponse(params: {
  userId: string
  challengeCode: string
  version?: unknown
  signatureType?: unknown
  webauthnCredentialId?: unknown
  pqCredentialId?: unknown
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

  const policy = await loadIdentityPolicy(identity.id)
  const requested = parseRequestedProofVersion({
    rawVersion: params.version,
    rawSignatureType: params.signatureType,
    pqCredentialId: params.pqCredentialId,
    requirePostQuantum: challenge.requirePostQuantum || policy.requirePostQuantumProofs,
  })

  const issuedAt = Math.floor(Date.now() / 1000)
  const notBefore = issuedAt
  const expiresAt = Math.max(issuedAt + 60, Math.floor(challenge.expiresAt.getTime() / 1000))
  const proofId = randomUUID()
  const hasContext = Object.keys(challenge.context ?? {}).length > 0
  const ceremonyExpiresAt = new Date(Math.min(Date.now() + CEREMONY_TTL_MS, challenge.expiresAt.getTime()))

  if (requested.version === 2) {
    const sigType = requested.signatureType as 'hybrid' | 'pq'
    const selection = await resolveV2SigningSelection({
      identityId: identity.id,
      signatureType: sigType,
      webauthnCredentialId: typeof params.webauthnCredentialId === 'string' ? params.webauthnCredentialId : undefined,
      pqCredentialId: typeof params.pqCredentialId === 'string' ? params.pqCredentialId : undefined,
    })

    const proofClaimsV2 = {
      version: 2 as const,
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
      signatureType: sigType,
      requiredSignatures: selection.requiredSignatures,
    }

    const payload = await computeProofPayloadV2(proofClaimsV2)
    let options: Awaited<ReturnType<typeof generateAuthenticationOptions>> | null = null
    if (sigType === 'hybrid' && selection.webauthnCred) {
      options = await generateAuthenticationOptions({
        rpID: config.proof.rpId,
        challenge: base64UrlToBytes(payload.challenge),
        userVerification: 'required',
        timeout: Math.min(CEREMONY_TTL_MS, Math.max(30_000, challenge.expiresAt.getTime() - Date.now())),
        allowCredentials: [
          {
            id: selection.webauthnCred.credentialId,
            transports: (selection.webauthnCred.transports as AuthenticatorTransportFuture[]) || undefined,
          },
        ],
      })
    }

    const ceremonyChallenge = options ? options.challenge : payload.challenge
    const [ceremony] = await db
      .insert(identityWebauthnCeremonies)
      .values({
        userId: params.userId,
        identityId: identity.id,
        purpose: 'live_challenge',
        challengeHash: sha384Hex(`v2:${proofId}:${ceremonyChallenge}`),
        challenge: ceremonyChallenge,
        actionContext: {
          proofVersion: 2,
          signatureType: sigType,
          challengeCode: challenge.challengeCode,
          challengeId: challenge.id,
          proofClaims: proofClaimsV2,
          webauthnCredentialRowId: selection.webauthnCred?.id ?? null,
          pqCredentialRowId: selection.pqCred.id,
        },
        expiresAt: ceremonyExpiresAt,
      })
      .returning()

    return {
      ceremonyId: ceremony.id,
      challengeCode: challenge.challengeCode,
      expiresAt: ceremonyExpiresAt.toISOString(),
      proofVersion: 2 as const,
      signatureType: sigType,
      proofPreview: proofClaimsV2,
      canonicalPayload: payload.canonicalPayload,
      signingBytesBase64Url: bytesToBase64Url(payload.signingBytes),
      pqCredential: {
        id: selection.pqCred.id,
        reference: credentialRefFor(selection.pqCred),
        label: selection.pqCred.label,
        algorithm: selection.pqCred.algorithm as AllowedPqAlgorithm,
        keyFingerprint: selection.pqCred.keyFingerprint,
        hasEncryptedSeedVault: Boolean(selection.pqCred.encryptedSeedVault),
      },
      options,
    }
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

  const [ceremony] = await db
    .insert(identityWebauthnCeremonies)
    .values({
      userId: params.userId,
      identityId: identity.id,
      purpose: 'live_challenge',
      challengeHash: sha384Hex(options.challenge),
      challenge: options.challenge,
      actionContext: {
        proofVersion: 1,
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
    proofVersion: 1 as const,
    proofPreview: proofClaims,
    options,
  }
}

export async function completeLiveChallengeResponse(params: {
  userId: string
  challengeCode: string
  ceremonyId: string
  response?: AuthenticationResponseJSON
  pqSignatures?: VirviProofV2PqSignature[]
  headers?: Record<string, string | string[] | undefined>
  clientGeo?: ClientGeoInput | null
}) {
  if (!params.ceremonyId || typeof params.ceremonyId !== 'string') {
    throw new ProofError(400, 'invalid_ceremony', 'ceremonyId is required')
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
    proofVersion?: 1 | 2
    signatureType?: 'hybrid' | 'pq'
    challengeCode: string
    challengeId: string
    proofClaims: Record<string, unknown>
    webauthnCredentialRowId?: string | null
    pqCredentialRowId?: string | null
  }
  if (ctx.challengeCode !== cleanCode) {
    throw new ProofError(403, 'challenge_mismatch', 'Signing ceremony does not match this live challenge')
  }

  const proofVersion = ctx.proofVersion === 2 ? 2 : 1
  const needsWebAuthn = proofVersion === 1 || ctx.signatureType === 'hybrid'

  let verifiedWebAuthnCred: typeof identityCredentials.$inferSelect | null = null
  let nextWebAuthnSignCount: number | null = null

  if (needsWebAuthn) {
    if (
      !params.response ||
      typeof params.response !== 'object' ||
      typeof params.response.id !== 'string' ||
      !params.response.response
    ) {
      throw new ProofError(400, 'invalid_webauthn_response', 'Valid WebAuthn authentication response is required')
    }

    const [cred] = await db
      .select()
      .from(identityCredentials)
      .where(
        and(
          eq(identityCredentials.identityId, ceremony.identityId),
          eq(identityCredentials.credentialId, params.response.id),
          eq(identityCredentials.kind, 'webauthn'),
          eq(identityCredentials.status, 'active'),
        ),
      )
      .limit(1)
    if (!cred) {
      throw new ProofError(403, 'credential_not_authorized', 'Credential is not an active signing credential for this identity')
    }
    if (proofVersion === 2 && ctx.webauthnCredentialRowId && cred.id !== ctx.webauthnCredentialRowId) {
      throw new ProofError(
        403,
        'credential_mismatch',
        'WebAuthn response came from a different credential than committed in v2 requiredSignatures',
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
    verifiedWebAuthnCred = cred
    nextWebAuthnSignCount = counterCheck.nextCount
  }

  let proof: VirviProofArtifact
  if (proofVersion === 2) {
    if (!Array.isArray(params.pqSignatures) || params.pqSignatures.length === 0) {
      throw new ProofError(400, 'pq_signature_required', 'Virvi Proof v2 requires FIPS 204 ML-DSA pqSignatures')
    }
    const baseV2 = ctx.proofClaims as unknown as Omit<VirviProofV2, 'webauthn' | 'pqSignatures'>
    proof = {
      ...baseV2,
      ...(verifiedWebAuthnCred && params.response
        ? {
            webauthn: {
              credentialId: `cred_${verifiedWebAuthnCred.id}`,
              keyFingerprint: verifiedWebAuthnCred.keyFingerprint,
              assertion: {
                authenticatorData: params.response.response.authenticatorData,
                clientDataJSON: params.response.response.clientDataJSON,
                signature: params.response.response.signature,
                ...(params.response.response.userHandle ? { userHandle: params.response.response.userHandle } : {}),
              },
            },
          }
        : {}),
      pqSignatures: params.pqSignatures,
    }
  } else {
    const baseV1 = ctx.proofClaims as unknown as Omit<VirviProofV1, 'credentialId' | 'keyFingerprint' | 'assertion'>
    proof = {
      ...baseV1,
      credentialId: `cred_${verifiedWebAuthnCred!.id}`,
      keyFingerprint: verifiedWebAuthnCred!.keyFingerprint,
      assertion: {
        authenticatorData: params.response!.response.authenticatorData,
        clientDataJSON: params.response!.response.clientDataJSON,
        signature: params.response!.response.signature,
        ...(params.response!.response.userHandle ? { userHandle: params.response!.response.userHandle } : {}),
      },
    }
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
    requirePostQuantum: proofVersion === 2,
  })
  if (!selfCheck.cryptographicallyValid) {
    const clientErrCodes = new Set([
      'PQ_SIGNATURE_INVALID',
      'PQ_KEY_INVALID',
      'SIGNATURE_SET_MISMATCH',
      'SIGNATURE_INVALID',
      'SCHEMA_INVALID',
      'UNSIGNED_EXTRA_CLAIMS',
    ])
    const status = selfCheck.errorCode && clientErrCodes.has(selfCheck.errorCode) ? 400 : 500
    throw new ProofError(
      status,
      selfCheck.errorCode === 'PQ_SIGNATURE_INVALID' ? 'pq_signature_invalid' : 'proof_self_check_failed',
      `Issued live proof failed cryptographic self-check: ${selfCheck.errorCode}`,
    )
  }

  const shortCode = randomBytes(17).toString('base64url')
  const now = new Date()
  const proofExpiresAt = new Date(proof.expiresAt * 1000)
  const retainUntil = new Date(proofExpiresAt.getTime() + ARTIFACT_RETAIN_AFTER_EXPIRY_MS)
  const fulfillingCredId = verifiedWebAuthnCred?.id ?? ctx.pqCredentialRowId ?? null

  // Atomic single-use challenge consumption (race-safe under concurrent requests)
  const [consumed] = await db
    .update(identityChallenges)
    .set({
      status: 'fulfilled',
      consumedAt: now,
      proofArtifact: proof as unknown as Record<string, unknown>,
      proofShortCode: shortCode,
      fulfilledByCredentialId: fulfillingCredId,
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

  if (verifiedWebAuthnCred && nextWebAuthnSignCount !== null) {
    await db
      .update(identityCredentials)
      .set({ signCount: nextWebAuthnSignCount, lastUsedAt: now })
      .where(eq(identityCredentials.id, verifiedWebAuthnCred.id))
    await syncUserPasskeyCounter(db, params.userId, verifiedWebAuthnCred.credentialId, nextWebAuthnSignCount, now)
  }
  if (proofVersion === 2 && ctx.pqCredentialRowId) {
    await db
      .update(identityCredentials)
      .set({ lastUsedAt: now })
      .where(eq(identityCredentials.id, ctx.pqCredentialRowId))
  }

  await db.insert(identityProofArtifacts).values({
    shortCode,
    identityId: ceremony.identityId,
    proofId: proof.proofId,
    mode: 'live',
    artifact: proof as unknown as Record<string, unknown>,
    proofExpiresAt,
    retainUntil,
  })

  // Silently evaluate duress triggers without altering response payload or timing
  await evaluateAndRecordDuressTrigger({
    identityId: ceremony.identityId,
    credentialId: fulfillingCredId,
    proofId: proof.proofId,
    proofShortCode: shortCode,
    challengeCode: consumed.challengeCode,
    mode: 'live',
    purpose: consumed.purpose,
    recipient: consumed.context?.recipient,
    platform: consumed.context?.platform,
    description: consumed.context?.description,
    headers: params.headers,
    clientGeo: params.clientGeo,
  })

  return {
    challengeCode: consumed.challengeCode,
    status: 'fulfilled' as const,
    proof,
    securityLevel: selfCheck.securityLevel,
    shortCode,
    fragmentUrl: `${config.proof.issuer}/proof/verify/#proof=${encodeProofFragment(proof)}`,
    verifyUrl: `${config.proof.issuer}/proof/v/${encodeURIComponent(shortCode)}/`,
  }
}

// ── 9. Server-Assisted Live Proof Verification (LIV-270 + v2 PQ) ───────────

export async function verifyProofServerAssisted(params: {
  proof: string | VirviProofArtifact
  expectedChallenge?: string
  expectedIdentity?: string
  expectedRecipient?: string
  expectedContentSha256?: string
  requirePostQuantum?: boolean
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
    expectedContentSha256: params.expectedContentSha256?.trim() || undefined,
    requirePostQuantum: params.requirePostQuantum === true,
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

  const expectedContentSha256 = params.expectedContentSha256?.trim().toLowerCase()
  const actualContentSha256 = verification.proof?.context?.contentSha256?.trim().toLowerCase()
  const contentHashMatch: 'matched' | 'mismatch' | 'not_checked' = !expectedContentSha256
    ? 'not_checked'
    : actualContentSha256 && actualContentSha256 === expectedContentSha256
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
    contentHashMatch,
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
  }).then((result) => {
    if (!result.disputed) {
      onProofBindingVerified(params.userId)
    }
    return result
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
  if (!isUuid(params.bindingId)) {
    throw new ProofError(404, 'binding_not_found', 'Binding not found on this identity')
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

  const out = await db.transaction(async (tx) => {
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

  await emitWebhook(
    params.userId,
    'proof.binding_compromised',
    {
      identityId: identity.id,
      identityUrn: identity.urn,
      handle: identity.handle,
      bindingId: out.binding.id,
      kind: out.binding.kind,
      displayLabel: out.binding.displayLabel,
      note,
      attachedBeatReissueId: out.attachedBeatReissueId,
      eventSeq: out.events[0].seq,
      eventHash: out.events[0].eventHash,
      occurredAt: out.events[0].occurredAt,
    },
    `proof.binding_compromised:${identity.id}:${out.events[0].seq}`,
  )

  return out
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
  requirePostQuantumProofs?: unknown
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
  const nextRequirePq =
    typeof params.requirePostQuantumProofs === 'boolean'
      ? params.requirePostQuantumProofs
      : currentPolicy.requirePostQuantumProofs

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
    if (nextRequirePq && !factorSummary.hasPostQuantumKey) {
      throw new ProofError(
        409,
        'no_active_pq_credentials',
        'Cannot require post-quantum proofs before enrolling an active FIPS 204 ML-DSA credential on this identity.',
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
        requirePostQuantumProofs: nextRequirePq,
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
          requirePostQuantumProofs: nextRequirePq,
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
        requirePostQuantumProofs: nextRequirePq,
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
        requirePostQuantumProofs: nextRequirePq,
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

  await emitWebhook(
    params.userId,
    'proof.policy_updated',
    {
      identityId: identity.id,
      identityUrn: identity.urn,
      handle: identity.handle,
      policy: out.policy,
      eventSeq: out.event.seq,
      eventHash: out.event.eventHash,
      occurredAt: out.event.occurredAt,
    },
    `proof.policy_updated:${identity.id}:${out.event.seq}`,
  )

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
  pqSignature?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  if (!params.ceremonyId || typeof params.ceremonyId !== 'string') {
    throw new ProofError(400, 'invalid_ceremony', 'ceremonyId is required')
  }
  if (!isUuid(params.ceremonyId)) {
    throw new ProofError(410, 'ceremony_expired_or_used', 'Recovery enrollment ceremony expired or already used')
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

  if (validatedKey.pqAlgorithm && validatedKey.pqPublicKey) {
    if (typeof params.pqSignature !== 'string' || !params.pqSignature.trim()) {
      throw new ProofError(
        400,
        'invalid_pq_recovery_signature',
        `Post-quantum ${validatedKey.pqAlgorithm} proof-of-possession signature (pqSignature) is required when registering a PQ recovery key`,
      )
    }
    const pqOk = verifyPqRecoverySignature({
      pqAlgorithm: validatedKey.pqAlgorithm as AllowedPqAlgorithm,
      pqPublicKey: validatedKey.pqPublicKey,
      signingBytes: buildRecoverySigningBytes(envelope),
      pqSignatureBase64Url: params.pqSignature.trim(),
    })
    if (!pqOk) {
      throw new ProofError(
        400,
        'invalid_pq_recovery_signature',
        `Post-quantum ${validatedKey.pqAlgorithm} recovery proof-of-possession signature verification failed`,
      )
    }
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
  if (!isUuid(params.recoveryMethodId)) {
    throw new ProofError(
      404,
      'recovery_method_not_found',
      'Active registered Offline Recovery Kit not found on this identity',
    )
  }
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
  pqSignature?: unknown
  reason?: unknown
  initiatedChannel?: 'authenticated' | 'public_lockout' | 'guardian_quorum'
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  if (await isIdentityDuressSoftLocked(identity.id)) {
    throw new ProofError(
      403,
      'security_hold',
      'Identity recovery is temporarily unavailable due to a security hold.',
    )
  }
  if (!params.ceremonyId || typeof params.ceremonyId !== 'string') {
    throw new ProofError(400, 'invalid_ceremony', 'ceremonyId is required')
  }
  if (!isUuid(params.ceremonyId)) {
    throw new ProofError(410, 'ceremony_expired_or_used', 'Recovery challenge expired or already used')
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

  let verifiedPqSig: string | null = null
  if (method.pqAlgorithm && method.pqPublicKey && isAllowedPqAlgorithm(method.pqAlgorithm)) {
    if (typeof params.pqSignature !== 'string' || !params.pqSignature.trim()) {
      throw new ProofError(
        403,
        'invalid_pq_recovery_signature',
        `Post-quantum ${method.pqAlgorithm} recovery co-signature (pqSignature) is required for this PQ-protected Offline Recovery Kit`,
      )
    }
    const pqOk = verifyPqRecoverySignature({
      pqAlgorithm: method.pqAlgorithm,
      pqPublicKey: method.pqPublicKey,
      signingBytes: buildRecoverySigningBytes(envelope),
      pqSignatureBase64Url: params.pqSignature.trim(),
    })
    if (!pqOk) {
      throw new ProofError(
        403,
        'invalid_pq_recovery_signature',
        `Post-quantum ${method.pqAlgorithm} recovery co-signature verification failed`,
      )
    }
    verifiedPqSig = params.pqSignature.trim()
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
      ...(verifiedPqSig ? { pqAlgorithm: method.pqAlgorithm, pqDomain: PROOF_V2_RECOVERY_DOMAIN, pqSignature: verifiedPqSig } : {}),
    }

    const [requestRow] = await tx
      .insert(identityRecoveryRequests)
      .values({
        identityId: identity.id,
        recoveryMethodId: method.id,
        initiatedByUserId: params.userId,
        initiatedChannel: params.initiatedChannel ?? 'authenticated',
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

  await emitWebhook(
    params.userId,
    'proof.recovery_initiated',
    {
      identityId: identity.id,
      identityUrn: identity.urn,
      handle: identity.handle,
      recoveryRequestId: out.recoveryRequest.id,
      recoveryMethodId: method.id,
      recoveryMethodLabel: method.label,
      holdHours: out.recoveryRequest.holdHours,
      executableAt: out.recoveryRequest.executableAt,
      expiresAt: out.recoveryRequest.expiresAt,
      reason,
      eventSeq: out.event.seq,
      eventHash: out.event.eventHash,
      occurredAt: out.event.occurredAt,
    },
    `proof.recovery_initiated:${out.recoveryRequest.id}`,
  )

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
  if (!isUuid(params.requestId)) {
    throw new ProofError(404, 'recovery_request_not_found', 'Recovery request not found on this identity')
  }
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

  await emitWebhook(
    params.userId,
    'proof.recovery_objected',
    {
      identityId: identity.id,
      identityUrn: identity.urn,
      handle: identity.handle,
      recoveryRequestId: out.recoveryRequest.id,
      reason,
      eventSeq: out.events[0].seq,
      eventHash: out.events[0].eventHash,
      occurredAt: out.events[0].occurredAt,
    },
    `proof.recovery_objected:${out.recoveryRequest.id}`,
  )

  return out
}

export async function startRecoveryCompletion(params: {
  userId: string
  identityId: string
  requestId: string
  signature: unknown
  pqSignature?: unknown
  label?: unknown
}) {
  const identity = await loadOwnedIdentity(params.userId, params.identityId)
  if (await isIdentityDuressSoftLocked(identity.id)) {
    throw new ProofError(
      403,
      'security_hold',
      'Identity recovery completion is temporarily unavailable due to a security hold.',
    )
  }
  if (!isUuid(params.requestId)) {
    throw new ProofError(404, 'recovery_request_not_found', 'Recovery request not found on this identity')
  }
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

  let verifiedPqCompSig: string | null = null
  if (method.pqAlgorithm && method.pqPublicKey && isAllowedPqAlgorithm(method.pqAlgorithm)) {
    if (typeof params.pqSignature !== 'string' || !params.pqSignature.trim()) {
      throw new ProofError(
        403,
        'invalid_pq_recovery_signature',
        `Post-quantum ${method.pqAlgorithm} completion co-signature (pqSignature) is required`,
      )
    }
    const pqOk = verifyPqRecoverySignature({
      pqAlgorithm: method.pqAlgorithm,
      pqPublicKey: method.pqPublicKey,
      signingBytes: buildRecoverySigningBytes(envelope),
      pqSignatureBase64Url: params.pqSignature.trim(),
    })
    if (!pqOk) {
      throw new ProofError(
        403,
        'invalid_pq_recovery_signature',
        `Post-quantum ${method.pqAlgorithm} recovery completion co-signature verification failed`,
      )
    }
    verifiedPqCompSig = params.pqSignature.trim()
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
      ...(verifiedPqCompSig
        ? { pqAlgorithm: method.pqAlgorithm, pqDomain: PROOF_V2_RECOVERY_DOMAIN, pqSignature: verifiedPqCompSig }
        : {}),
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
  if (await isIdentityDuressSoftLocked(identity.id)) {
    throw new ProofError(
      403,
      'security_hold',
      'Identity recovery completion is temporarily unavailable due to a security hold.',
    )
  }
  if (!isUuid(params.requestId)) {
    throw new ProofError(404, 'recovery_request_not_found', 'Recovery request not found on this identity')
  }
  if (!params.ceremonyId || typeof params.ceremonyId !== 'string') {
    throw new ProofError(400, 'invalid_ceremony', 'ceremonyId is required')
  }
  if (!isUuid(params.ceremonyId)) {
    throw new ProofError(410, 'ceremony_expired_or_used', 'Recovery completion ceremony expired or invalid')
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

    // Re-check request status, expiry, and recovery method active status inside the lock so a last-second objection or revocation ALWAYS wins!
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
    if (now >= reqRow.expiresAt) {
      await tx
        .update(identityRecoveryRequests)
        .set({ status: 'expired', updatedAt: now })
        .where(eq(identityRecoveryRequests.id, reqRow.id))
      throw new ProofError(410, 'recovery_expired', 'Recovery completion window expired; initiate a new recovery request')
    }
    const [activeMethod] = await tx
      .select({ id: identityRecoveryMethods.id })
      .from(identityRecoveryMethods)
      .where(
        and(
          eq(identityRecoveryMethods.id, reqRow.recoveryMethodId),
          eq(identityRecoveryMethods.identityId, identity.id),
          eq(identityRecoveryMethods.status, 'active'),
        ),
      )
      .limit(1)
    if (!activeMethod) {
      throw new ProofError(409, 'recovery_method_revoked', 'The recovery method for this request is no longer active')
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

  await emitWebhook(
    params.userId,
    'proof.recovery_completed',
    {
      identityId: identity.id,
      identityUrn: identity.urn,
      handle: identity.handle,
      recoveryRequestId: out.recoveryRequest.id,
      enrolledCredentialRef: out.credential.reference,
      enrolledCredentialLabel: out.credential.label,
      enrolledKeyFingerprint: out.credential.keyFingerprint,
      eventSeq: out.events[0].seq,
      eventHash: out.events[0].eventHash,
      occurredAt: out.events[0].occurredAt,
    },
    `proof.recovery_completed:${out.recoveryRequest.id}`,
  )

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

// ── Unauthenticated Total-Lockout Recovery (/proof/recover/) ──────────────────
// Allows a user who lost ALL WebAuthn passkey devices to prove possession of their
// registered 24-word Offline Recovery Phrase or JSON Kit without an active session.
// Never discloses whether a handle has recovery kits unless BOTH handle + keyFingerprint match.

async function resolvePublicRecoveryTarget(handleRaw: unknown, keyFingerprintRaw: unknown) {
  const handle = typeof handleRaw === 'string' ? handleRaw.trim().toLowerCase().replace(/^@/, '') : ''
  const keyFingerprint = typeof keyFingerprintRaw === 'string' ? keyFingerprintRaw.trim().toLowerCase() : ''
  if (!handle || !/^[0-9a-f]{96}$/.test(keyFingerprint)) {
    throw new ProofError(404, 'recovery_not_found', 'No matching active recovery kit found for that handle')
  }
  const [identity] = await db
    .select()
    .from(identities)
    .where(and(eq(identities.handle, handle), eq(identities.status, 'active')))
    .limit(1)
  if (!identity) {
    throw new ProofError(404, 'recovery_not_found', 'No matching active recovery kit found for that handle')
  }
  const [method] = await db
    .select()
    .from(identityRecoveryMethods)
    .where(
      and(
        eq(identityRecoveryMethods.identityId, identity.id),
        eq(identityRecoveryMethods.keyFingerprint, keyFingerprint),
        eq(identityRecoveryMethods.status, 'active'),
      ),
    )
    .limit(1)
  if (!method) {
    throw new ProofError(404, 'recovery_not_found', 'No matching active recovery kit found for that handle')
  }
  return { identity, method }
}

export async function startPublicRecoveryChallenge(params: {
  handle: unknown
  keyFingerprint: unknown
}) {
  const { identity, method } = await resolvePublicRecoveryTarget(params.handle, params.keyFingerprint)
  if (await isIdentityDuressSoftLocked(identity.id)) {
    throw new ProofError(403, 'security_hold', 'Identity recovery is temporarily unavailable due to a security hold.')
  }
  const challenge = await startRecoveryChallenge({
    userId: identity.ownerUserId,
    identityId: identity.id,
    recoveryMethodId: method.id,
  })
  return {
    ...challenge,
    pqAlgorithm: method.pqAlgorithm ?? null,
    label: method.label,
  }
}

export async function initiatePublicTimeDelayedRecovery(params: {
  ceremonyId: unknown
  signature: unknown
  pqSignature?: unknown
  reason?: unknown
}) {
  const ceremonyId = typeof params.ceremonyId === 'string' ? params.ceremonyId.trim() : ''
  if (!isUuid(ceremonyId)) {
    throw new ProofError(410, 'ceremony_expired_or_used', 'Recovery challenge expired or already used')
  }
  const [ceremony] = await db
    .select({
      userId: identityWebauthnCeremonies.userId,
      identityId: identityWebauthnCeremonies.identityId,
    })
    .from(identityWebauthnCeremonies)
    .where(
      and(
        eq(identityWebauthnCeremonies.id, ceremonyId),
        eq(identityWebauthnCeremonies.purpose, 'recovery_challenge'),
        isNull(identityWebauthnCeremonies.consumedAt),
      ),
    )
    .limit(1)
  if (!ceremony || !ceremony.identityId) {
    throw new ProofError(410, 'ceremony_expired_or_used', 'Recovery challenge expired or already used')
  }

  return initiateTimeDelayedRecovery({
    userId: ceremony.userId,
    identityId: ceremony.identityId,
    ceremonyId,
    signature: params.signature,
    pqSignature: params.pqSignature,
    reason: params.reason,
    initiatedChannel: 'public_lockout',
  })
}

export async function getPublicRecoveryStatus(params: {
  handle: unknown
  keyFingerprint: unknown
}) {
  const { identity, method } = await resolvePublicRecoveryTarget(params.handle, params.keyFingerprint)
  const [latest] = await db
    .select()
    .from(identityRecoveryRequests)
    .where(
      and(
        eq(identityRecoveryRequests.identityId, identity.id),
        eq(identityRecoveryRequests.recoveryMethodId, method.id),
      ),
    )
    .orderBy(desc(identityRecoveryRequests.createdAt))
    .limit(1)

  return {
    identityUrn: identity.urn,
    handle: identity.handle,
    genesisFingerprint: identity.genesisFingerprint,
    recoveryMethodId: method.id,
    algorithm: method.algorithm,
    pqAlgorithm: method.pqAlgorithm ?? null,
    label: method.label,
    recoveryRequest: latest
      ? {
          ...formatPublicRecoveryRequest(latest),
          challengeNonce: latest.challengeNonce,
        }
      : null,
  }
}

export async function startPublicRecoveryCompletion(params: {
  requestId: unknown
  signature: unknown
  pqSignature?: unknown
  label?: unknown
}) {
  const requestId = typeof params.requestId === 'string' ? params.requestId.trim() : ''
  if (!isUuid(requestId)) {
    throw new ProofError(404, 'recovery_request_not_found', 'Recovery request not found')
  }
  const [reqRow] = await db
    .select({ identityId: identityRecoveryRequests.identityId })
    .from(identityRecoveryRequests)
    .where(eq(identityRecoveryRequests.id, requestId))
    .limit(1)
  if (!reqRow) {
    throw new ProofError(404, 'recovery_request_not_found', 'Recovery request not found')
  }
  const [identity] = await db
    .select()
    .from(identities)
    .where(eq(identities.id, reqRow.identityId))
    .limit(1)
  if (!identity) {
    throw new ProofError(404, 'recovery_request_not_found', 'Recovery request not found')
  }

  return startRecoveryCompletion({
    userId: identity.ownerUserId,
    identityId: identity.id,
    requestId,
    signature: params.signature,
    pqSignature: params.pqSignature,
    label: params.label,
  })
}

export async function finishPublicRecoveryCompletion(params: {
  requestId: unknown
  ceremonyId: unknown
  response: RegistrationResponseJSON
}) {
  const requestId = typeof params.requestId === 'string' ? params.requestId.trim() : ''
  const ceremonyId = typeof params.ceremonyId === 'string' ? params.ceremonyId.trim() : ''
  if (!isUuid(requestId) || !isUuid(ceremonyId)) {
    throw new ProofError(404, 'recovery_request_not_found', 'Recovery request or ceremony not found')
  }
  const [reqRow] = await db
    .select({ identityId: identityRecoveryRequests.identityId })
    .from(identityRecoveryRequests)
    .where(eq(identityRecoveryRequests.id, requestId))
    .limit(1)
  if (!reqRow) {
    throw new ProofError(404, 'recovery_request_not_found', 'Recovery request not found')
  }
  const [identity] = await db
    .select()
    .from(identities)
    .where(eq(identities.id, reqRow.identityId))
    .limit(1)
  if (!identity) {
    throw new ProofError(404, 'recovery_request_not_found', 'Recovery request not found')
  }

  const completed = await finishRecoveryCompletion({
    userId: identity.ownerUserId,
    identityId: identity.id,
    requestId,
    ceremonyId,
    response: params.response,
  })

  const [owner] = await db
    .select({
      id: users.id,
      email: users.email,
      role: users.role,
      activeOrgId: users.activeOrgId,
      displayName: users.displayName,
      suspendedAt: users.suspendedAt,
    })
    .from(users)
    .where(eq(users.id, identity.ownerUserId))
    .limit(1)

  return {
    ...completed,
    owner: owner && !owner.suspendedAt ? owner : null,
  }
}
