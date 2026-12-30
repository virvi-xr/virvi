/**
 * Passkey-first WebAuthn account authentication & management routes (LIV-293).
 *
 * Public signup & login (discoverable resident passkeys, no password required):
 *   POST   /api/auth/passkey/register/options  — Start passkey account creation (email + displayName)
 *   POST   /api/auth/passkey/register/verify   — Verify attestation, create/convert account, return session
 *   POST   /api/auth/passkey/login/options     — Start discoverable (1-tap) or email-hinted passkey sign-in
 *   POST   /api/auth/passkey/login/verify      — Verify assertion + sign-count replay check, return session
 *
 * Signed-in account passkey & passwordless migration (Settings):
 *   GET    /api/auth/passkeys                  — List enrolled passkeys + hasPassword / otherSignInMethods flags
 *   POST   /api/auth/passkeys/add/options      — Start enrolling an additional passkey on this account
 *   POST   /api/auth/passkeys/add/verify       — Verify attestation and attach passkey to this account
 *   PATCH  /api/auth/passkeys/:id              — Rename an enrolled passkey
 *   DELETE /api/auth/passkeys/:id              — Revoke a passkey (refuses if it is the last sign-in method)
 *   DELETE /api/auth/password                  — Remove account password once another sign-in method exists
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { and, desc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransportFuture,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { isoBase64URL } from '@simplewebauthn/server/helpers'
import { TERMS_VERSION, normalizeLocale } from '@virvixr/shared'
import { config } from '../config.js'
import { db } from '../db/connection.js'
import { identities, identityCredentials, passkeyAuthChallenges, userAuthMethods, userPasskeys, users } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { countSignInMethods } from '../auth/sign-in-methods.js'
import { ACCOUNT_SUSPENDED } from '../auth/suspensions.js'
import { CREDENTIAL_RATE_LIMIT } from '../auth/credential-rate-limit.js'
import { sendVerification } from '../auth/email-verification.js'
import { initialRoleForNewUser } from '../auth/roles.js'
import { isUuid } from '../auth/scene-from.js'
import { issueAccountSession } from '../auth/sessions.js'
import { acceptTerms } from '../auth/terms.js'
import { cleanAction, recordTrialEvent } from '../auth/trial-events.js'
import { convertTrial, isEmailRegistered, isTrialGone, mergeTrial, movedHeadsetsField, refuseExpiredTrial, trialFromBearer } from '../auth/trial-convert.js'

const CHALLENGE_TTL_MS = 5 * 60_000
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
const MAX_EMAIL_LEN = 254
const MAX_DISPLAY_NAME_LEN = 120
const MAX_LABEL_LEN = 80
const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function cleanLabel(raw: unknown, fallback = 'Passkey'): string {
  if (typeof raw !== 'string') return fallback
  const s = raw.replace(CONTROL_CHAR_RE, '').trim().slice(0, MAX_LABEL_LEN)
  return s || fallback
}

function isPgUniqueViolation(err: unknown): boolean {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null
  return e?.code === '23505' || e?.cause?.code === '23505'
}

async function requireAccountSession(request: FastifyRequest, reply: FastifyReply) {
  const u = request.user
  if (!u?.id || u.guest || u.kind === 'scene' || u.viaApiKey || u.readOnlyKey || u.via || u.trial) {
    return reply.status(403).send({ error: 'Forbidden', message: 'Passkey management requires a signed-in account session.' })
  }
}

function serializePasskey(
  row: typeof userPasskeys.$inferSelect,
  proofIdentities: Array<{ identityId: string; handle: string }> = [],
) {
  return {
    id: row.id,
    label: row.label,
    deviceType: row.deviceType,
    backedUp: row.backedUp,
    transports: row.transports ?? [],
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    proofIdentities,
  }
}

export default async function passkeyAuthRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'no-store')
    return payload
  })

  // ── 1. Register new account with Passkey (options) ─────────────────────
  app.post<{
    Body: { email?: unknown; displayName?: unknown; acceptTerms?: unknown; locale?: unknown }
  }>(
    '/api/auth/passkey/register/options',
    { preHandler: refuseExpiredTrial(app), config: { rateLimit: CREDENTIAL_RATE_LIMIT } },
    async (request, reply) => {
      const rawEmail = typeof request.body?.email === 'string' ? request.body.email.trim().toLowerCase() : ''
      const rawName = typeof request.body?.displayName === 'string' ? request.body.displayName.trim() : ''
      if (
        !rawEmail ||
        !BASIC_EMAIL_RE.test(rawEmail) ||
        rawEmail.length > MAX_EMAIL_LEN ||
        CONTROL_CHAR_RE.test(rawEmail) ||
        !rawName ||
        rawName.length > MAX_DISPLAY_NAME_LEN ||
        CONTROL_CHAR_RE.test(rawName)
      ) {
        return reply.status(400).send({ error: 'invalid_input', message: 'Enter a valid email and display name.' })
      }

      if (await isEmailRegistered(rawEmail)) {
        return reply.status(409).send({ error: 'Email already registered', message: 'An account with this email already exists. Sign in instead.' })
      }

      const initialLocale =
        normalizeLocale(request.body?.locale) ??
        normalizeLocale(typeof request.headers['accept-language'] === 'string' ? request.headers['accept-language'].split(',')[0]?.split(';')[0] : null)
      const pendingTerms = request.body?.acceptTerms === TERMS_VERSION ? TERMS_VERSION : null

      const options = await generateRegistrationOptions({
        rpName: 'Virvi',
        rpID: config.proof.rpId,
        userName: rawEmail,
        userDisplayName: rawName,
        attestationType: 'none',
        authenticatorSelection: {
          residentKey: 'required',
          requireResidentKey: true,
          userVerification: 'preferred',
        },
        supportedAlgorithmIDs: [-7, -257],
      })

      const [row] = await db
        .insert(passkeyAuthChallenges)
        .values({
          kind: 'register',
          challenge: options.challenge,
          pendingEmail: rawEmail,
          pendingDisplayName: rawName,
          pendingLocale: initialLocale ?? null,
          pendingTermsVersion: pendingTerms,
          expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
        })
        .returning({ id: passkeyAuthChallenges.id })

      return reply.send({ challengeId: row.id, options })
    },
  )

  // ── 2. Register new account with Passkey (verify) ──────────────────────
  app.post<{
    Body: { challengeId?: unknown; response?: unknown; label?: unknown; fromAction?: unknown }
  }>(
    '/api/auth/passkey/register/verify',
    { preHandler: refuseExpiredTrial(app), config: { rateLimit: CREDENTIAL_RATE_LIMIT } },
    async (request, reply) => {
      const challengeId = typeof request.body?.challengeId === 'string' ? request.body.challengeId.trim() : ''
      const response = request.body?.response as RegistrationResponseJSON | undefined
      if (!isUuid(challengeId) || !response || typeof response !== 'object') {
        return reply.status(400).send({ error: 'invalid_request', message: 'Missing passkey registration response.' })
      }

      const now = new Date()
      const [challengeRow] = await db
        .update(passkeyAuthChallenges)
        .set({ consumedAt: now })
        .where(
          and(
            eq(passkeyAuthChallenges.id, challengeId),
            eq(passkeyAuthChallenges.kind, 'register'),
            isNull(passkeyAuthChallenges.consumedAt),
            gt(passkeyAuthChallenges.expiresAt, now),
          ),
        )
        .returning()
      if (!challengeRow || !challengeRow.pendingEmail || !challengeRow.pendingDisplayName) {
        return reply.status(400).send({ error: 'challenge_expired', message: 'Passkey setup expired. Try again.' })
      }

      let verification
      try {
        verification = await verifyRegistrationResponse({
          response,
          expectedChallenge: challengeRow.challenge,
          expectedOrigin: config.proof.expectedOrigins,
          expectedRPID: config.proof.rpId,
          requireUserVerification: false,
        })
      } catch (err: any) {
        return reply.status(400).send({ error: 'verification_failed', message: err?.message ?? 'Could not verify passkey.' })
      }

      if (!verification.verified || !verification.registrationInfo) {
        return reply.status(400).send({ error: 'verification_failed', message: 'Passkey verification failed.' })
      }

      const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo
      const credentialId = credential.id
      const publicKeyB64 = isoBase64URL.fromBuffer(credential.publicKey)
      const transports = Array.isArray(response.response?.transports) ? response.response.transports.slice(0, 8) : []
      const label = cleanLabel(request.body?.label, credentialDeviceType === 'multiDevice' ? 'Synced Passkey' : 'Device Passkey')

      const cleanEmail = challengeRow.pendingEmail
      const cleanName = challengeRow.pendingDisplayName
      const initialLocale = challengeRow.pendingLocale

      if (await isEmailRegistered(cleanEmail)) {
        return reply.status(409).send({ error: 'Email already registered', message: 'An account with this email already exists.' })
      }

      const trialId = await trialFromBearer(app, request)
      let user: typeof users.$inferSelect | undefined

      if (trialId) {
        user = await db.transaction(async (tx) => {
          const converted = await convertTrial(trialId, { email: cleanEmail, displayName: cleanName }, tx)
          if (initialLocale) {
            await tx.update(users).set({ locale: initialLocale }).where(eq(users.id, trialId))
          }
          await tx.insert(userPasskeys).values({
            userId: trialId,
            credentialId,
            publicKey: publicKeyB64,
            counter: credential.counter,
            transports,
            deviceType: credentialDeviceType,
            backedUp: credentialBackedUp,
            label,
          })
          return converted
        }).catch((e) => {
          if (isTrialGone(e)) return undefined
          if (isPgUniqueViolation(e)) throw Object.assign(new Error('duplicate'), { code: '23505' })
          throw e
        })
        if (user) recordTrialEvent('signed_up', trialId, cleanAction(request.body?.fromAction as string | undefined))
      }

      if (!user) {
        if (await isEmailRegistered(cleanEmail)) {
          return reply.status(409).send({ error: 'Email already registered', message: 'An account with this email already exists.' })
        }
        const role = await initialRoleForNewUser()
        try {
          user = await db.transaction(async (tx) => {
            const [created] = await tx
              .insert(users)
              .values({ displayName: cleanName, email: cleanEmail, role, locale: initialLocale })
              .returning()
            await tx.insert(userPasskeys).values({
              userId: created.id,
              credentialId,
              publicKey: publicKeyB64,
              counter: credential.counter,
              transports,
              deviceType: credentialDeviceType,
              backedUp: credentialBackedUp,
              label,
            })
            return created
          })
        } catch (err) {
          if (isPgUniqueViolation(err)) {
            return reply.status(409).send({ error: 'Email already registered', message: 'This email or passkey is already registered.' })
          }
          throw err
        }
      }

      if (challengeRow.pendingTermsVersion === TERMS_VERSION) {
        await acceptTerms(user.id, TERMS_VERSION, 'sign-up').catch((err) => request.log.error(err, 'terms agreement not recorded'))
      }

      void sendVerification(user.id, cleanEmail).catch((err) => request.log.error(err, 'verification link failed'))
      return reply
        .header('Pragma', 'no-cache')
        .status(201)
        .send(issueAccountSession(app, user, 'passkey'))
    },
  )

  // ── 3. Sign in with Passkey (options — always discoverable to prevent email & credentialId enumeration) ──
  app.post<{ Body: { email?: unknown } }>(
    '/api/auth/passkey/login/options',
    { preHandler: refuseExpiredTrial(app), config: { rateLimit: CREDENTIAL_RATE_LIMIT } },
    async (_request, reply) => {
      // All Virvi passkeys are enrolled as resident discoverable credentials (`residentKey: 'required'`).
      // Never return `allowCredentials` based on an unauthenticated email lookup, which would disclose
      // whether an account exists and expose its WebAuthn credential IDs + transports.
      const options = await generateAuthenticationOptions({
        rpID: config.proof.rpId,
        userVerification: 'preferred',
      })

      const [row] = await db
        .insert(passkeyAuthChallenges)
        .values({
          kind: 'login',
          challenge: options.challenge,
          expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
        })
        .returning({ id: passkeyAuthChallenges.id })

      return reply.send({ challengeId: row.id, options })
    },
  )

  // ── 4. Sign in with Passkey (verify) ───────────────────────────────────
  app.post<{ Body: { challengeId?: unknown; response?: unknown; fromAction?: unknown } }>(
    '/api/auth/passkey/login/verify',
    { preHandler: refuseExpiredTrial(app), config: { rateLimit: CREDENTIAL_RATE_LIMIT } },
    async (request, reply) => {
      const challengeId = typeof request.body?.challengeId === 'string' ? request.body.challengeId.trim() : ''
      const response = request.body?.response as AuthenticationResponseJSON | undefined
      if (!isUuid(challengeId) || !response || typeof response.id !== 'string') {
        return reply.status(400).send({ error: 'invalid_request', message: 'Missing passkey sign-in response.' })
      }

      const now = new Date()
      const [challengeRow] = await db
        .update(passkeyAuthChallenges)
        .set({ consumedAt: now })
        .where(
          and(
            eq(passkeyAuthChallenges.id, challengeId),
            eq(passkeyAuthChallenges.kind, 'login'),
            isNull(passkeyAuthChallenges.consumedAt),
            gt(passkeyAuthChallenges.expiresAt, now),
          ),
        )
        .returning()
      if (!challengeRow) {
        return reply.status(400).send({ error: 'challenge_expired', message: 'Sign-in challenge expired. Try again.' })
      }

      const [passkey] = await db
        .select()
        .from(userPasskeys)
        .where(and(eq(userPasskeys.credentialId, response.id), isNull(userPasskeys.revokedAt)))
        .limit(1)
      if (!passkey) {
        const [proofOnly] = await db
          .select({ id: identityCredentials.id })
          .from(identityCredentials)
          .where(and(eq(identityCredentials.credentialId, response.id), eq(identityCredentials.status, 'active')))
          .limit(1)
        if (proofOnly) {
          return reply.status(401).send({
            error: 'proof_only_passkey',
            message: 'This passkey is currently enabled for Virvi Proof only. Sign in with another method, then click "Enable for Sign-In" on it in Virvi Proof.',
          })
        }
        return reply.status(401).send({ error: 'passkey_not_found', message: 'Passkey not recognized or has been revoked.' })
      }

      let verification
      try {
        verification = await verifyAuthenticationResponse({
          response,
          expectedChallenge: challengeRow.challenge,
          expectedOrigin: config.proof.expectedOrigins,
          expectedRPID: config.proof.rpId,
          credential: {
            id: passkey.credentialId,
            publicKey: isoBase64URL.toBuffer(passkey.publicKey),
            counter: Number(passkey.counter),
            transports: (passkey.transports ?? []) as AuthenticatorTransportFuture[],
          },
          requireUserVerification: false,
        })
      } catch (err: any) {
        const msg = String(err?.message ?? '')
        if (/counter/i.test(msg)) {
          return reply.status(401).send({ error: 'passkey_replay_detected', message: 'Passkey counter replay detected. Sign in with another method and revoke this passkey.' })
        }
        return reply.status(401).send({ error: 'verification_failed', message: msg || 'Could not verify passkey.' })
      }

      if (!verification.verified) {
        return reply.status(401).send({ error: 'verification_failed', message: 'Passkey verification failed.' })
      }

      const prevCounter = Number(passkey.counter)
      const newCounter = verification.authenticationInfo.newCounter
      if ((prevCounter > 0 || newCounter > 0) && newCounter <= prevCounter) {
        return reply.status(401).send({ error: 'passkey_replay_detected', message: 'Passkey counter replay detected. Sign in with another method and revoke this passkey.' })
      }

      const [user] = await db.select().from(users).where(eq(users.id, passkey.userId)).limit(1)
      if (!user) return reply.status(401).send({ error: 'passkey_not_found' })
      if (user.suspendedAt) return reply.status(403).send(ACCOUNT_SUSPENDED)

      // Atomic counter advancement & live revocation check (prevents concurrent replay races)
      const counterCondition = newCounter === 0
        ? eq(userPasskeys.counter, 0)
        : or(lt(userPasskeys.counter, newCounter), eq(userPasskeys.counter, 0))
      const [advanced] = await db
        .update(userPasskeys)
        .set({ counter: newCounter, lastUsedAt: now })
        .where(and(eq(userPasskeys.id, passkey.id), isNull(userPasskeys.revokedAt), counterCondition))
        .returning({ id: userPasskeys.id })
      if (!advanced) {
        return reply.status(401).send({ error: 'passkey_replay_detected', message: 'Passkey counter replay detected. Sign in with another method and revoke this passkey.' })
      }

      // Keep any shared Virvi Proof credential's monotonic sign_count in sync with this login assertion
      if (newCounter > 0) {
        await db
          .update(identityCredentials)
          .set({
            signCount: sql`GREATEST(${identityCredentials.signCount}, ${newCounter})`,
            lastUsedAt: now,
          })
          .where(
            and(
              eq(identityCredentials.credentialId, passkey.credentialId),
              eq(identityCredentials.status, 'active'),
            ),
          )
      }

      const trialId = await trialFromBearer(app, request)
      const merged = trialId && trialId !== user.id
        ? await mergeTrial(trialId, user.id, typeof request.body?.fromAction === 'string' ? request.body.fromAction : undefined).catch((e) => {
            if (isTrialGone(e)) return null
            throw e
          })
        : false

      return reply
        .header('Pragma', 'no-cache')
        .send({ ...issueAccountSession(app, user, 'passkey'), ...movedHeadsetsField(merged) })
    },
  )

  // ── 5. Signed-in: list enrolled passkeys & password status ─────────────
  app.get('/api/auth/passkeys', { preHandler: [authenticate, requireAccountSession] }, async (request, reply) => {
    const [rows, counts] = await Promise.all([
      db
        .select()
        .from(userPasskeys)
        .where(and(eq(userPasskeys.userId, request.user.id), isNull(userPasskeys.revokedAt)))
        .orderBy(desc(userPasskeys.createdAt)),
      countSignInMethods(request.user.id),
    ])
    const proofMap = new Map<string, Array<{ identityId: string; handle: string }>>()
    if (rows.length > 0) {
      const linkedProof = await db
        .select({
          credentialId: identityCredentials.credentialId,
          identityId: identities.id,
          handle: identities.handle,
        })
        .from(identityCredentials)
        .innerJoin(identities, eq(identities.id, identityCredentials.identityId))
        .where(
          and(
            eq(identities.ownerUserId, request.user.id),
            eq(identityCredentials.status, 'active'),
            inArray(identityCredentials.credentialId, rows.map((r) => r.credentialId)),
          ),
        )
      for (const item of linkedProof) {
        const list = proofMap.get(item.credentialId) ?? []
        list.push({ identityId: item.identityId, handle: item.handle })
        proofMap.set(item.credentialId, list)
      }
    }
    return reply.send({
      passkeys: rows.map((r) => serializePasskey(r, proofMap.get(r.credentialId) ?? [])),
      hasPassword: counts.hasPassword,
      canRemovePassword: counts.hasPassword && (counts.passkeyCount > 0 || counts.otherMethodsCount > 0),
    })
  })

  // ── 6. Signed-in: start adding a new passkey ───────────────────────────
  app.post('/api/auth/passkeys/add/options', { preHandler: [authenticate, requireAccountSession], config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } }, async (request, reply) => {
    const [user] = await db.select().from(users).where(eq(users.id, request.user.id)).limit(1)
    if (!user) return reply.status(404).send({ error: 'user_not_found' })

    const existing = await db
      .select({ credentialId: userPasskeys.credentialId, transports: userPasskeys.transports })
      .from(userPasskeys)
      .where(and(eq(userPasskeys.userId, user.id), isNull(userPasskeys.revokedAt)))

    const options = await generateRegistrationOptions({
      rpName: 'Virvi',
      rpID: config.proof.rpId,
      userName: user.email || user.displayName || user.id,
      userDisplayName: user.displayName || user.email || 'Virvi Account',
      attestationType: 'none',
      excludeCredentials: existing.map((c) => ({
        id: c.credentialId,
        transports: (c.transports ?? []) as AuthenticatorTransportFuture[],
      })),
      authenticatorSelection: {
        residentKey: 'required',
        requireResidentKey: true,
        userVerification: 'preferred',
      },
      supportedAlgorithmIDs: [-7, -257],
    })

    const [row] = await db
      .insert(passkeyAuthChallenges)
      .values({
        kind: 'add',
        userId: user.id,
        challenge: options.challenge,
        expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
      })
      .returning({ id: passkeyAuthChallenges.id })

    return reply.send({ challengeId: row.id, options })
  })

  // ── 7. Signed-in: verify & save additional passkey ─────────────────────
  app.post<{ Body: { challengeId?: unknown; response?: unknown; label?: unknown } }>(
    '/api/auth/passkeys/add/verify',
    { preHandler: [authenticate, requireAccountSession], config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } },
    async (request, reply) => {
      const challengeId = typeof request.body?.challengeId === 'string' ? request.body.challengeId.trim() : ''
      const response = request.body?.response as RegistrationResponseJSON | undefined
      if (!isUuid(challengeId) || !response || typeof response !== 'object') {
        return reply.status(400).send({ error: 'invalid_request', message: 'Missing passkey response.' })
      }

      const now = new Date()
      const [challengeRow] = await db
        .update(passkeyAuthChallenges)
        .set({ consumedAt: now })
        .where(
          and(
            eq(passkeyAuthChallenges.id, challengeId),
            eq(passkeyAuthChallenges.kind, 'add'),
            eq(passkeyAuthChallenges.userId, request.user.id),
            isNull(passkeyAuthChallenges.consumedAt),
            gt(passkeyAuthChallenges.expiresAt, now),
          ),
        )
        .returning()
      if (!challengeRow) {
        return reply.status(400).send({ error: 'challenge_expired', message: 'Passkey setup expired. Try again.' })
      }

      let verification
      try {
        verification = await verifyRegistrationResponse({
          response,
          expectedChallenge: challengeRow.challenge,
          expectedOrigin: config.proof.expectedOrigins,
          expectedRPID: config.proof.rpId,
          requireUserVerification: false,
        })
      } catch (err: any) {
        return reply.status(400).send({ error: 'verification_failed', message: err?.message ?? 'Could not verify passkey.' })
      }

      if (!verification.verified || !verification.registrationInfo) {
        return reply.status(400).send({ error: 'verification_failed', message: 'Passkey verification failed.' })
      }

      const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo
      const label = cleanLabel(request.body?.label, credentialDeviceType === 'multiDevice' ? 'Synced Passkey' : 'Device Passkey')
      const transports = Array.isArray(response.response?.transports) ? response.response.transports.slice(0, 8) : []

      try {
        const [saved] = await db
          .insert(userPasskeys)
          .values({
            userId: request.user.id,
            credentialId: credential.id,
            publicKey: isoBase64URL.fromBuffer(credential.publicKey),
            counter: credential.counter,
            transports,
            deviceType: credentialDeviceType,
            backedUp: credentialBackedUp,
            label,
          })
          .returning()
        return reply.status(201).send({ passkey: serializePasskey(saved) })
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          return reply.status(409).send({ error: 'passkey_already_registered', message: 'That passkey is already registered.' })
        }
        throw err
      }
    },
  )

  // ── 8. Signed-in: rename passkey ───────────────────────────────────────
  app.patch<{ Params: { id: string }; Body: { label?: unknown } }>(
    '/api/auth/passkeys/:id',
    { preHandler: [authenticate, requireAccountSession] },
    async (request, reply) => {
      if (!isUuid(request.params.id)) return reply.status(404).send({ error: 'not_found' })
      const label = cleanLabel(request.body?.label, '')
      if (!label) return reply.status(400).send({ error: 'invalid_label', message: 'Enter a label (1–80 characters).' })
      const [updated] = await db
        .update(userPasskeys)
        .set({ label })
        .where(and(eq(userPasskeys.id, request.params.id), eq(userPasskeys.userId, request.user.id), isNull(userPasskeys.revokedAt)))
        .returning()
      if (!updated) return reply.status(404).send({ error: 'not_found' })
      return reply.send({ passkey: serializePasskey(updated) })
    },
  )

  // ── 9. Signed-in: revoke passkey (serialized per-user to prevent concurrent lockout TOCTOU) ──
  app.delete<{ Params: { id: string } }>(
    '/api/auth/passkeys/:id',
    { preHandler: [authenticate, requireAccountSession] },
    async (request, reply) => {
      if (!isUuid(request.params.id)) return reply.status(404).send({ error: 'not_found' })
      const outcome = await db.transaction(async (tx) => {
        await tx.select({ id: users.id }).from(users).where(eq(users.id, request.user.id)).for('update')
        const [existing] = await tx
          .select({ id: userPasskeys.id })
          .from(userPasskeys)
          .where(and(eq(userPasskeys.id, request.params.id), eq(userPasskeys.userId, request.user.id), isNull(userPasskeys.revokedAt)))
          .limit(1)
        if (!existing) return 'not_found' as const

        const counts = await countSignInMethods(request.user.id, tx)
        if (counts.totalMethods <= 1) return 'last_sign_in_method' as const

        await tx
          .update(userPasskeys)
          .set({ revokedAt: new Date() })
          .where(eq(userPasskeys.id, existing.id))
        return 'ok' as const
      })
      if (outcome === 'not_found') return reply.status(404).send({ error: 'not_found' })
      if (outcome === 'last_sign_in_method') {
        return reply.status(409).send({
          error: 'last_sign_in_method',
          message: 'Add another passkey or sign-in method before removing your only passkey.',
        })
      }
      return reply.send({ ok: true })
    },
  )

  // ── 10. Signed-in: remove password once another sign-in method exists (serialized per-user) ──
  app.delete('/api/auth/password', { preHandler: [authenticate, requireAccountSession] }, async (request, reply) => {
    const outcome = await db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, request.user.id)).for('update')
      const counts = await countSignInMethods(request.user.id, tx)
      if (!counts.hasPassword) return 'already_removed' as const
      if (counts.passkeyCount === 0 && counts.otherMethodsCount === 0) return 'passkey_required' as const
      await tx
        .delete(userAuthMethods)
        .where(and(eq(userAuthMethods.userId, request.user.id), eq(userAuthMethods.type, 'email')))
      return 'removed' as const
    })
    if (outcome === 'passkey_required') {
      return reply.status(409).send({
        error: 'passkey_required',
        message: 'Add a passkey (or another sign-in method) before removing your password.',
      })
    }
    return reply.send({ ok: true, hasPassword: false })
  })
}
