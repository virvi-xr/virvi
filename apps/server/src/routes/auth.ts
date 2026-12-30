import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { ACCOUNT_SUSPENDED } from '../auth/suspensions.js'
import { isUuid } from '../auth/scene-from.js'
import bcrypt from 'bcryptjs'
import crypto from 'node:crypto'
import { OAuth2Client } from 'google-auth-library'
import { eq, and, gt, isNull, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { users, userAuthMethods, passwordResetTokens, scenes } from '../db/schema.js'
import { deleteUserWithModels, releaseModelFiles } from '../library/user-models.js'
import { deleteMyBeatData } from '../beats/retention.js'
import { deleteMyGiveawayData, giveawaysBlockingDelete } from '../giveaways/account.js'
import { handOverDesigns } from '../studio/handover.js'
import { authenticate } from '../middleware/auth.js'
import { config } from '../config.js'
import { sendPasswordResetEmail } from '../services/email.js'
import { initialRoleForNewUser } from '../auth/roles.js'
import { linkWalletGrants } from '../auth/permissions.js'
import { resolveVerifiedWalletUser } from '../auth/wallet-users.js'
import { walletBlockedOn, walletSignInBlocked } from '../auth/wallet-blocks.js'
import { verifyDclSceneRequest, hasDclAuthHeaders } from '../middleware/dcl-auth.js'
import { bindSceneRequest, explainBinding, type SceneBinding } from '../auth/scene-binding.js'
import type { SessionClaims } from '../auth/tokens.js'
import { issuePreviewPass, issueScenePass, issueStudioPass, sceneClaims } from '../auth/scene-pass.js'
import { isLocalPreviewRealm, isOfficialRealm, isWorldRealm } from '../auth/official-realms.js'
import type { SceneRequestContext } from '../middleware/dcl-auth.js'
import { approverRole, liveApproval } from '../preview/approvals.js'
import { verifiedWalletsOf } from '../analytics/claims.js'
import { walletSceneRole } from './setup.js'
import { trialClaims } from '../auth/trial.js'
import { issueAccountSession } from '../auth/sessions.js'
import { createOAuthCode } from './auth-handoff.js'
import { recordTrialEvent, cleanAction } from '../auth/trial-events.js'
import { convertTrial, finishOAuth, isEmailRegistered, isOAuthEmailConflict, isTrialGone, mergeTrial, movedHeadsetsField, refuseExpiredTrial, trialFromBearer } from '../auth/trial-convert.js'
import { hostedWorldsBlockingDelete } from '../hyperfy/hosting.js'
import { deleteImportFiles, importsGoingWith } from '../services/import/imports.js'
import { CREDENTIAL_RATE_LIMIT } from '../auth/credential-rate-limit.js'
import { countSignInMethods } from '../auth/sign-in-methods.js'
import { deletionRefused } from '../beats/reissue.js'
import { markVerifiedByReset, sendVerification } from '../auth/email-verification.js'
import { acceptTerms } from '../auth/terms.js'
import { appleClient, appleConfigured, appleNameFromUserField, verifyAppleIdTokenFresh } from '../auth/apple.js'
import { parse as parseForm } from 'node:querystring'
import { TERMS_VERSION, normalizeLocale, SUPPORTED_LOCALES, type EditingStatus } from '@virvixr/shared'

/** Precomputed cost-12 bcrypt hash for constant-time unknown-email login rejection. */
const DUMMY_BCRYPT_HASH = '$2a$12$.ra2KV5b8bbrLnFzOeLvoOdxuR1xKEVtd0qUvu9dwe2BMXt/FZobS'
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
const MAX_PASSWORD_LEN = 256
const MAX_DISPLAY_NAME_LEN = 120
const MAX_EMAIL_LEN = 254

function safeOAuthError(raw: string | undefined): string {
  const cleaned = typeof raw === 'string' ? raw.replace(CONTROL_CHAR_RE, '').trim().slice(0, 80) : ''
  return encodeURIComponent(cleaned || 'missing_code')
}

/**
 * Sign-in rule 1: the live dashboard approval for this preview (wallet and signed scene id) on the scene, with the
 * approving user still able to edit it and the wallet still on their account; null otherwise. The role is recomputed now.
 */
async function previewGrant(wallet: string, signedSceneId: string, sceneId: string) {
  const approval = await liveApproval({ wallet, signedSceneId, sceneId })
  if (!approval?.userId || !approval.expiresAt) return null
  const user = await db.query.users.findFirst({ where: eq(users.id, approval.userId) })
  if (!user || user.suspendedAt) return null
  if (!(await verifiedWalletsOf(user.id)).includes(wallet)) return null
  const role = await approverRole({ userId: user.id, role: user.role, wallet, verified: true }, sceneId)
  if (!role) return null
  return { user, role, approval: { id: approval.id, sceneId: approval.sceneId, expiresAt: approval.expiresAt } }
}

/**
 * Sign-in rules 2 and 3: a deployed (or self-hosted preview) request, bound to the scene it named or not.
 * A wallet with no role on the scene at a deployed place is `no_role` whatever the binding (the HUD shows nothing):
 * why the place isn't bound is only told to wallets with a role. A self-hosted preview keeps the reason for anyone.
 */
async function deployedEditing(ctx: SceneRequestContext, wallet: string, wantedSceneId: string, binding: SceneBinding | null, preview: boolean): Promise<EditingStatus> {
  const bound = binding?.sceneId === wantedSceneId
  if (bound || !preview) {
    // What POST /api/setup/status computes for a member
    const { role, editAreas } = await walletSceneRole(wantedSceneId, wallet)
    if (!role) return { state: 'off', reason: 'no_role', preview: false }
    if (bound) return { state: 'on', role, editAreas: editAreas ?? null }
  }
  // null would mean nothing stands in the way, yet the binding failed (a race, or an error binding swallowed): try again
  const reason = (await explainBinding(ctx, wallet, wantedSceneId, { preview })) ?? 'directory_down'
  return { state: 'off', reason, preview: false }
}

function isPgUniqueViolation(err: unknown): boolean {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null
  return e?.code === '23505' || e?.cause?.code === '23505'
}

interface RegisterBody {
  email: string
  password: string
  displayName: string
  fromAction?: string
  /** The Terms version the sign-up form showed, when its box was ticked */
  acceptTerms?: unknown
  /** Optional preferred UI/email language (LIV-28) */
  locale?: unknown
}

interface LoginBody {
  email: string
  password: string
  fromAction?: string
}

/** An OAuth `state` from the web app: an opaque random per-tab value, echoed back to /auth/callback. */
const OAUTH_STATE = /^[A-Za-z0-9_-]{16,64}$/
/** How long a social sign-in may take between leaving for the provider and coming back. */
const OAUTH_STATE_TTL_SEC = 600

/**
 * The `state` a social sign-in leaves with: the web app's, or a fresh random one. It is also set as a cookie named for
 * it on this browser, so the callback can tell that the browser that started the sign-in is the one finishing it (a
 * sign-in started elsewhere and sent to someone, a login CSRF, has no such cookie). One cookie per state, so two tabs
 * signing in at once don't undo each other. SameSite=None over HTTPS: Apple returns with a cross-site form POST.
 */
function startOAuthState(request: FastifyRequest<{ Querystring: { state?: string } }>, reply: FastifyReply): string {
  const given = request.query.state
  const state = OAUTH_STATE.test(given ?? '') ? given! : crypto.randomBytes(24).toString('base64url')
  reply.header('set-cookie', stateCookie(request, state, OAUTH_STATE_TTL_SEC))
  return state
}

function stateCookie(request: FastifyRequest, state: string, maxAge: number): string {
  const secure = request.protocol === 'https'
  return `virvi_oauth_${state}=1; Path=/api/auth; Max-Age=${maxAge}; HttpOnly; ${secure ? 'Secure; SameSite=None' : 'SameSite=Lax'}`
}

function linkStateCookie(request: FastifyRequest, state: string, value: string, maxAge: number): string {
  const secure = request.protocol === 'https'
  return `virvi_oauth_link_${state}=${value}; Path=/api/auth; Max-Age=${maxAge}; HttpOnly; ${secure ? 'Secure; SameSite=None' : 'SameSite=Lax'}`
}

function readCookie(request: FastifyRequest, name: string): string | null {
  const prefix = `${name}=`
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const trimmed = part.trim()
    if (trimmed.startsWith(prefix)) return trimmed.slice(prefix.length)
  }
  return null
}

function sanitizeLinkReturnTo(raw: unknown): string {
  if (typeof raw !== 'string') return '/settings'
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || /[\\\r\n]/.test(trimmed)) return '/settings'
  return trimmed
}

function sanitizeLinkReturnOrigin(request: FastifyRequest): string {
  const allowed = new Set<string>()
  for (const raw of [config.webAppUrl, config.publicUrl, config.proof.issuer, ...config.proof.expectedOrigins]) {
    if (!raw) continue
    try {
      allowed.add(new URL(raw).origin)
    } catch {
      // ignore invalid
    }
  }
  const reqOrigin = request.headers.origin
  if (typeof reqOrigin === 'string') {
    try {
      const origin = new URL(reqOrigin).origin
      if (allowed.has(origin)) return origin
    } catch {
      // ignore invalid
    }
  }
  try {
    return new URL(config.webAppUrl).origin
  } catch {
    return config.publicUrl
  }
}

function appendQuery(baseUrl: string, path: string, params: Record<string, string>): string {
  const url = new URL(path, baseUrl)
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v)
  }
  return url.toString()
}

function signDiscordLinkToken(payload: Record<string, unknown>, ttlMs: number): string {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + ttlMs })).toString('base64url')
  const sig = crypto.createHmac('sha256', `${config.jwtSecret}:discord-link-v1`).update(body).digest('base64url')
  return `${body}.${sig}`
}

function verifyDiscordLinkToken<T extends Record<string, unknown>>(token: string): T | null {
  const dot = token.indexOf('.')
  if (dot <= 0 || dot === token.length - 1) return null
  const body = token.slice(0, dot)
  const sig = token.slice(dot + 1)
  const expected = crypto.createHmac('sha256', `${config.jwtSecret}:discord-link-v1`).update(body).digest('base64url')
  const a = Buffer.from(sig)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T & { exp?: unknown }
    if (typeof parsed.exp !== 'number' || parsed.exp <= Date.now()) return null
    return parsed
  } catch {
    return null
  }
}

/** Whether the callback's `state` is one this browser started (its cookie is present); the cookie is cleared either way. */
function oauthStateMatches(request: FastifyRequest, reply: FastifyReply, state: string | undefined): boolean {
  if (!state || !OAUTH_STATE.test(state)) return false
  reply.header('set-cookie', stateCookie(request, state, 0))
  const cookies = (request.headers.cookie ?? '').split(';').map((c) => c.trim())
  return cookies.includes(`virvi_oauth_${state}=1`)
}

/** Where a finished social sign-in sends the browser: the website, with a single-use hand-off code and its state. */
async function oauthDone(userId: string, state: string): Promise<string> {
  const params = new URLSearchParams({ code: await createOAuthCode(userId), state })
  return `${config.publicUrl}/auth/callback?${params.toString()}`
}

const STATE_MISMATCH = () => `${config.publicUrl}/auth/callback?error=state_mismatch`

const hashResetToken = (t: string) => crypto.createHash('sha256').update(t).digest('hex')

export default async function authRoutes(app: FastifyInstance) {
  // ── GET /api/auth/providers — which OAuth providers are configured ──────

  app.get('/api/auth/providers', async () => ({
    google: !!(config.googleClientId && config.googleClientSecret),
    discord: !!(config.discordClientId && config.discordClientSecret),
    apple: appleConfigured(),
  }))

  // ── POST /api/auth/register ──────────────────────────────────────────────

  app.post<{ Body: RegisterBody }>('/api/auth/register', { preHandler: refuseExpiredTrial(app), config: { rateLimit: CREDENTIAL_RATE_LIMIT } }, async (request, reply) => {
    const { email, password, displayName } = request.body ?? ({} as RegisterBody)

    if (typeof email !== 'string' || typeof password !== 'string' || typeof displayName !== 'string' || !email.trim() || !password || !displayName.trim()) {
      return reply.status(400).send({ error: 'email, password, and displayName are required' })
    }
    const cleanEmail = email.trim().toLowerCase()
    const cleanName = displayName.trim()
    if (
      cleanEmail.length > MAX_EMAIL_LEN ||
      CONTROL_CHAR_RE.test(cleanEmail) ||
      cleanName.length > MAX_DISPLAY_NAME_LEN ||
      CONTROL_CHAR_RE.test(cleanName) ||
      password.length > MAX_PASSWORD_LEN
    ) {
      return reply.status(400).send({ error: 'Invalid registration input' })
    }

    // Check if email is already registered (password, passkey, or OAuth account)
    if (await isEmailRegistered(cleanEmail)) {
      return reply.status(409).send({ error: 'Email already registered' })
    }

    const initialLocale =
      normalizeLocale(request.body?.locale) ??
      normalizeLocale(typeof request.headers['accept-language'] === 'string' ? request.headers['accept-language'].split(',')[0]?.split(';')[0] : null)

    const passwordHash = await bcrypt.hash(password, 12)

    // A trial visitor's sign-up turns the same row into the account (it keeps everything); otherwise a new user
    const trialId = await trialFromBearer(app, request)
    let user: typeof users.$inferSelect | undefined
    if (trialId) {
      // A concurrent sign-up may have converted the trial first: then this one is a sign-up without a trial
      user = await db.transaction(async (tx) => {
        const converted = await convertTrial(trialId, { email: cleanEmail, displayName: cleanName }, tx)
        if (initialLocale) {
          await tx.update(users).set({ locale: initialLocale }).where(eq(users.id, trialId))
        }
        await tx.insert(userAuthMethods).values({ userId: trialId, type: 'email', identifier: cleanEmail, credentialHash: passwordHash })
        return converted
      }).catch((e) => {
        if (isTrialGone(e)) return undefined
        throw e
      })
      if (user) recordTrialEvent('signed_up', trialId, cleanAction(request.body.fromAction))
    }
    if (!user) {
      if (trialId && (await isEmailRegistered(cleanEmail))) {
        return reply.status(409).send({ error: 'Email already registered' })
      }
      const role = await initialRoleForNewUser()
      try {
        user = await db.transaction(async (tx) => {
          const [created] = await tx.insert(users).values({ displayName: cleanName, email: cleanEmail, role, locale: initialLocale }).returning()
          await tx.insert(userAuthMethods).values({
            userId: created.id,
            type: 'email',
            identifier: cleanEmail,
            credentialHash: passwordHash,
          })
          return created
        })
      } catch (err) {
        if (isPgUniqueViolation(err)) return reply.status(409).send({ error: 'Email already registered' })
        throw err
      }
    }

    // The sign-up form's Terms box sends the version it showed; anything else leaves the account to be asked on first visit
    if (request.body.acceptTerms === TERMS_VERSION) {
      // Never fails the sign-up: an account whose agreement wasn't recorded is just asked on its first visit
      await acceptTerms(user.id, TERMS_VERSION, 'sign-up').catch((err) => request.log.error(err, 'terms agreement not recorded'))
    }

    // LIV-161: the account works now; a link confirms the address. Not waited for: a slow mail server never holds sign-up
    void sendVerification(user.id, cleanEmail).catch((err) => request.log.error(err, 'verification link failed'))
    return reply
      .header('Cache-Control', 'no-store')
      .header('Pragma', 'no-cache')
      .status(201)
      .send(issueAccountSession(app, user))
  })

  // ── POST /api/auth/login ─────────────────────────────────────────────────

  app.post<{ Body: LoginBody }>('/api/auth/login', { preHandler: refuseExpiredTrial(app), config: { rateLimit: CREDENTIAL_RATE_LIMIT } }, async (request, reply) => {
    const { email, password } = request.body ?? ({} as LoginBody)

    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      return reply.status(400).send({ error: 'email and password are required' })
    }
    const cleanEmail = email.trim().toLowerCase()
    if (cleanEmail.length > MAX_EMAIL_LEN || CONTROL_CHAR_RE.test(cleanEmail) || password.length > MAX_PASSWORD_LEN) {
      return reply.status(401).send({ error: 'Invalid email or password' })
    }

    const authMethod = await db.query.userAuthMethods.findFirst({
      where: and(
        eq(userAuthMethods.type, 'email'),
        eq(userAuthMethods.identifier, cleanEmail),
      ),
    })

    if (!authMethod || !authMethod.credentialHash) {
      // Equalize response timing against known-email bcrypt checks to prevent email enumeration
      await bcrypt.compare(password, DUMMY_BCRYPT_HASH)
      return reply.status(401).send({ error: 'Invalid email or password' })
    }

    const valid = await bcrypt.compare(password, authMethod.credentialHash)
    if (!valid) {
      return reply.status(401).send({ error: 'Invalid email or password' })
    }

    let user: any
    try {
      const [row] = await db.select().from(users).where(eq(users.id, authMethod.userId))
      user = row
    } catch {
      // Fallback if active_org_id column doesn't exist yet (pre-migration)
      const [row] = await db.select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        role: users.role,
        suspendedAt: users.suspendedAt,
      }).from(users).where(eq(users.id, authMethod.userId))
      user = row ? { ...row, activeOrgId: null } : null
    }
    if (!user) {
      return reply.status(401).send({ error: 'Invalid email or password' })
    }
    // LIV-34: a suspended account cannot sign in or absorb a trial
    if (user.suspendedAt) {
      return reply.status(403).send(ACCOUNT_SUSPENDED)
    }

    // Signing in from a trial moves the trial's work into this account
    const trialId = await trialFromBearer(app, request)
    const merged = trialId && trialId !== user.id ? await mergeTrial(trialId, user.id, request.body.fromAction) : false

    return reply
      .header('Cache-Control', 'no-store')
      .header('Pragma', 'no-cache')
      .send({ ...issueAccountSession(app, user), ...movedHeadsetsField(merged) })
  })

  // ── POST /api/auth/refresh ───────────────────────────────────────────────

  app.post('/api/auth/refresh', async (request, reply) => {
    reply.header('Cache-Control', 'no-store').header('Pragma', 'no-cache')
    const authHeader = request.headers.authorization
    if (!authHeader?.startsWith('Bearer ')) {
      return reply.status(401).send({ error: 'Refresh token required' })
    }

    const token = authHeader.slice(7)

    try {
      const decoded = app.jwt.verify<{ id: string; email: string | null; role: string; wallet?: string | null; verified?: boolean; refresh?: boolean; kind?: 'account' | 'scene' | 'trial'; sceneId?: string | null; locationId?: string | null; am?: 'wallet' | 'email' | 'oauth' | 'passkey' | 'unknown' }>(token)

      if (!decoded.refresh) {
        return reply.status(401).send({ error: 'Not a refresh token' })
      }
      // LIV-34: a suspended account gets no new session
      const [state] = await db.select({ suspendedAt: users.suspendedAt }).from(users).where(eq(users.id, decoded.id)).limit(1)
      if (state?.suspendedAt) return reply.status(403).send(ACCOUNT_SUSPENDED)
      if (decoded.kind !== 'account' && decoded.kind !== 'scene' && decoded.kind !== 'trial') {
        return reply.status(401).send({ error: 'Invalid or expired refresh token' })
      }
      // Verified scene passes are never refreshed (none are issued); only local-preview passes are.
      if (decoded.kind === 'scene' && decoded.verified !== false) {
        return reply.status(401).send({ error: 'Invalid or expired refresh token' })
      }

      // Verify user still exists
      const user = await db.query.users.findFirst({
        where: eq(users.id, decoded.id),
      })

      if (!user) {
        return reply.status(401).send({ error: 'User not found' })
      }

      // A wallet session lives only while its wallet is unblocked on this account and still on it (LIV-11 reissue: an approved
      // reissue blocks the old wallet; an admin unlink blocks and removes one)
      if (decoded.kind === 'account' && decoded.wallet) {
        const w = decoded.wallet.toLowerCase()
        let blocked: boolean
        try {
          blocked = await walletBlockedOn(w, user.id)
        } catch {
          return reply.status(503).send({ error: 'auth_unavailable' })
        }
        if (blocked) return reply.status(401).send({ error: 'wallet_blocked' })
        const method = await db.query.userAuthMethods.findFirst({
          where: and(eq(userAuthMethods.type, 'wallet'), eq(userAuthMethods.identifier, w), eq(userAuthMethods.userId, user.id)),
          columns: { id: true },
        })
        if (!method) return reply.status(401).send({ error: 'wallet_unlinked' })
      }

      if (decoded.kind === 'trial') {
        // A converted (or swept) trial's tokens end here; the web app swaps to its account tokens.
        if (!user.isTrial) return reply.status(401).send({ error: 'trial_ended' })
        return reply.send({ accessToken: app.jwt.sign(trialClaims(user), { expiresIn: config.jwtAccessExpiry }) })
      }

      const claims =
        decoded.kind === 'scene'
          ? {
              ...sceneClaims({ id: user.id, role: user.role }, decoded.wallet ?? '', {
                sceneId: decoded.sceneId ?? null,
                locationId: decoded.locationId ?? null,
              }),
              // Unverified local-preview passes stay unverified and walletless.
              ...(decoded.verified === false ? { verified: false, wallet: decoded.wallet ?? null } : {}),
            }
          : {
              id: user.id,
              email: user.email,
              role: user.role,
              orgId: user.activeOrgId || null,
              wallet: decoded.wallet ?? null,
              verified: true,
              kind: 'account' as const,
              ...(decoded.am ? { am: decoded.am } : {}),
            }
      const accessToken = app.jwt.sign(claims, { expiresIn: config.jwtAccessExpiry })

      return reply.send({ accessToken })
    } catch {
      return reply.status(401).send({ error: 'Invalid or expired refresh token' })
    }
  })

  // ── POST /api/auth/platform — Platform-specific auth ───────────────────
  // Verifies Decentraland signed fetch headers. Unverified requests get a guest token unless ALLOW_UNVERIFIED_PLATFORM_AUTH=true (local preview).

  app.post<{ Body: { sceneId?: string; user?: any; world?: string; [key: string]: any } }>(
    '/api/auth/platform',
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store').header('Pragma', 'no-cache')
      const { sceneId, user: platformUser, world } = request.body ?? {}

      let verifiedWallet: string | null = null
      let binding: SceneBinding | null = null
      let studio = false
      // The scene the HUD named. Packages that predate `editing` may send one too (old cores send `config.sceneId ||
      // sceneInfo.sceneId`): they read only the fields they know, which this answer leaves as they were, and ignore `editing`
      const wantedSceneId = isUuid(sceneId) ? sceneId : null
      let signedScene: SceneRequestContext | null = null
      let localPreview = false
      // Cloud mode, a localhost realm, a scene named: only a dashboard approval can bind it (sign-in rule 1)
      let approvalPreview = false
      let guestInPreview = false
      // Postgres text can't hold NUL: a name carrying one would fail the sign-in with a 500
      const suppliedName = String(platformUser?.displayName || platformUser?.name || '').replace(/\u0000/g, '')
      let displayName = suppliedName || 'Guest'
      // The name the pass carries (raffle entries copy it): only one the visitor's signed body supplied; else the short wallet stands in
      let signInName: string | null = suppliedName || null

      // ── Try to verify DCL signed fetch headers ────────────────────────────
      if (hasDclAuthHeaders(request.headers as Record<string, string | string[] | undefined>)) {
        try {
          const raw = ((request as any).rawBody as string | undefined) ?? null
          const signed = await verifyDclSceneRequest(
            request.method,
            request.url.split('?')[0],
            request.headers as Record<string, string | string[] | undefined>,
            raw,
            // The web explorer signs the request but not its body; only the display name comes from it
            { allowUnsignedBody: true },
          )
          if (signed.scene.isGuest) guestInPreview = isLocalPreviewRealm(signed.scene)
          if (!signed.scene.isGuest) {
            verifiedWallet = signed.wallet.toLowerCase()
            signedScene = signed.scene
            if (!signed.bodySigned) {
              displayName = `${verifiedWallet.slice(0, 6)}…${verifiedWallet.slice(-4)}`
              signInName = null
            }
            request.log.info({ bodySigned: signed.bodySigned }, 'DCL signed fetch verified')
            localPreview = (config.mode !== 'cloud' || config.studioLocalPreview) && isLocalPreviewRealm(signed.scene)
            approvalPreview = config.mode === 'cloud' && isLocalPreviewRealm(signed.scene) && !!wantedSceneId
            // The studio scene: its Genesis City parcel, on an official realm (a World or a stranger's realm can claim any parcel).
            studio =
              config.studioSceneParcels.includes(signed.scene.parcel) &&
              (localPreview || (!isWorldRealm(signed.scene) && (await isOfficialRealm(signed.scene))))
            if (studio) {
              request.log.info({ ctx: { parcel: signed.scene.parcel, realm: signed.scene.realm } }, 'studio scene sign-in')
            } else if (approvalPreview) {
              // No location binding in cloud mode for a preview (it would be a visitor anyway): the approval decides, below
            } else {
              try {
                binding = await bindSceneRequest(signed.scene, verifiedWallet, { preview: localPreview })
                request.log.info({ ctx: { sceneId: signed.scene.sceneId, parcel: signed.scene.parcel, realm: signed.scene.realm }, binding }, 'scene binding')
              } catch (err) {
                // Binding trouble degrades to a visitor pass, never a 500 or an account token.
                request.log.warn({ err: (err as Error).message }, 'scene binding failed; issuing visitor pass')
                binding = null
              }
            }
          }
        } catch (err) {
          request.log.warn({ err: (err as Error).message }, 'DCL scene signed fetch refused')
          // Don't reject — fall through to the guest / preview path
        }
      }

      // ── No verified wallet: guest (or preview identity in local dev) ──────
      if (!verifiedWallet && !(config.allowUnverifiedPlatformAuth && config.mode !== 'cloud')) {
        const guestId = `guest:${crypto.randomUUID()}`
        const accessToken = app.jwt.sign(
          { id: guestId, email: null, role: 'viewer', orgId: null, wallet: null, verified: false, guest: true },
          { expiresIn: config.jwtAccessExpiry },
        )
        return reply.send({
          user: { id: guestId, displayName, email: null, role: 'viewer' },
          accessToken,
          refreshToken: null,
          verified: false,
          guest: true,
          // A guest can't edit: in preview the HUD says so; anywhere else (deployed, or a realm we can't tell) it shows nothing
          ...(wantedSceneId ? { editing: { state: 'off', reason: 'guest', preview: guestInPreview } satisfies EditingStatus } : {}),
        })
      }

      const identifier =
        verifiedWallet ??
        `preview:${platformUser?.id || platformUser?.walletAddress || crypto.randomUUID()}`

      let dbUser
      // Still on the account that blocked it (LIV-11): no sign-in. Once off it, it signs up as a new account
      if (verifiedWallet && (await walletSignInBlocked(verifiedWallet))) {
        return reply.status(403).send({ error: 'wallet_blocked', message: 'This wallet can no longer sign in to this account.' })
      }
      if (verifiedWallet) {
        dbUser = await resolveVerifiedWalletUser(verifiedWallet, displayName, 'visitor')
      } else {
        const authMethod = await db.query.userAuthMethods.findFirst({
          where: and(eq(userAuthMethods.type, 'wallet'), eq(userAuthMethods.identifier, identifier)),
          with: { user: true },
        })
        if (authMethod) {
          dbUser = authMethod.user
        } else {
          const [newUser] = await db
            .insert(users)
            .values({ displayName, email: null, role: await initialRoleForNewUser() })
            .returning()
          await db.insert(userAuthMethods).values({
            userId: newUser.id,
            type: 'wallet',
            identifier,
            metadata: { world, sceneId, verified: false },
          })
          dbUser = newUser
        }
      }

      if (dbUser.suspendedAt) {
        return reply.status(403).send(ACCOUNT_SUSPENDED)
      }

      if (verifiedWallet) await linkWalletGrants(dbUser.id, verifiedWallet)

      if (verifiedWallet && studio) {
        return reply.send({ ...issueStudioPass(app, dbUser, verifiedWallet), verified: true, studio: true })
      }

      if (verifiedWallet && approvalPreview && signedScene && wantedSceneId) {
        let grant: Awaited<ReturnType<typeof previewGrant>> = null
        try {
          grant = await previewGrant(verifiedWallet, signedScene.sceneId, wantedSceneId)
        } catch (err) {
          // Fails closed, as a retry: never a preview pass, and not a visitor pass either, which would end a working
          // preview's editing on a database blip. No approval (none, revoked, expired, approver lost access) is null, not a throw.
          request.log.warn({ err: (err as Error).message }, 'preview approval check failed')
          return reply.status(503).send({ error: 'auth_unavailable', message: 'Try again in a moment.' })
        }
        if (grant) {
          const { approval, user, role } = grant
          const editing: EditingStatus = { state: 'on', role, editAreas: null, preview: { approvalId: approval.id, expiresAt: approval.expiresAt.toISOString() } }
          return reply.send({ ...issuePreviewPass(app, user, verifiedWallet, approval, signInName ?? undefined), verified: true, editing })
        }
        const editing: EditingStatus = { state: 'off', reason: 'preview_unapproved', preview: true }
        return reply.send({
          ...issueScenePass(app, dbUser, verifiedWallet, { sceneId: null, locationId: null }, undefined, signInName ?? undefined),
          verified: true,
          editing,
        })
      }

      if (verifiedWallet) {
        const pass = issueScenePass(app, dbUser, verifiedWallet, binding ?? { sceneId: null, locationId: null }, undefined, signInName ?? undefined)
        if (!wantedSceneId || !signedScene) return reply.send({ ...pass, verified: true })
        let editing: EditingStatus
        try {
          editing = await deployedEditing(signedScene, verifiedWallet, wantedSceneId, binding, localPreview)
        } catch (err) {
          request.log.warn({ err: (err as Error).message }, 'editing state check failed')
          editing = { state: 'off', reason: 'directory_down', preview: false }
        }
        return reply.send({ ...pass, verified: true, editing })
      }

      // Local-preview identity (self-declared by design): bind to an existing scene named in the body.
      let previewSceneId: string | null = null
      if (isUuid(sceneId)) {
        const row = await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId) })
        previewSceneId = row && !row.deletedAt ? row.id : null
      }
      const claims = {
        ...sceneClaims(dbUser, '', { sceneId: previewSceneId, locationId: null }),
        wallet: null,
        verified: false,
      } as unknown as SessionClaims
      const accessToken = app.jwt.sign(claims, { expiresIn: config.jwtAccessExpiry })
      const refreshToken = app.jwt.sign({ ...claims, refresh: true }, { expiresIn: config.jwtRefreshExpiry })

      return reply.send({
        user: { id: dbUser.id, displayName: dbUser.displayName, email: dbUser.email, role: dbUser.role },
        accessToken,
        refreshToken,
        verified: false,
      })
    },
  )

  // ── GET /api/auth/google — Redirect to Google OAuth consent screen ───────

  app.get<{ Querystring: { state?: string } }>('/api/auth/google', async (request, reply) => {
    if (!config.googleClientId || !config.googleClientSecret) {
      return reply.status(501).send({ error: 'Google OAuth is not configured' })
    }

    const redirectUri = `${config.oauthCallbackUrl}/api/auth/google/callback`

    const params = new URLSearchParams({
      client_id: config.googleClientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'email profile',
      access_type: 'offline',
      prompt: 'consent',
    })

    // The web app's random per-tab state rides through and comes back to /auth/callback (see trial hand-over)
    params.set('state', startOAuthState(request, reply))

    return reply.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`)
  })

  // ── GET /api/auth/google/callback — Handle the OAuth callback ────────────

  app.get<{ Querystring: { code?: string; error?: string; state?: string } }>(
    '/api/auth/google/callback',
    async (request, reply) => {
      if (!config.googleClientId || !config.googleClientSecret) {
        return reply.status(501).send({ error: 'Google OAuth is not configured' })
      }

      const { code, error: oauthError, state } = request.query

      if (oauthError || !code) {
        return reply.redirect(`${config.publicUrl}/auth/callback?error=${safeOAuthError(oauthError)}`)
      }
      if (!oauthStateMatches(request, reply, state)) return reply.redirect(STATE_MISMATCH())

      const redirectUri = `${config.oauthCallbackUrl}/api/auth/google/callback`
      const oauthClient = new OAuth2Client(config.googleClientId, config.googleClientSecret, redirectUri)

      try {
        // Exchange code for tokens
        const { tokens } = await oauthClient.getToken(code)
        oauthClient.setCredentials(tokens)

        // Verify and decode the id_token
        const ticket = await oauthClient.verifyIdToken({
          idToken: tokens.id_token!,
          audience: config.googleClientId,
        })
        const payload = ticket.getPayload()

        if (!payload || !payload.sub) {
          return reply.redirect(`${config.publicUrl}/auth/callback?error=invalid_token`)
        }

        const googleUserId = payload.sub
        const email = payload.email || null
        const displayName = payload.name || payload.email || 'Google User'
        const identifier = `google:${googleUserId}`

        const session = await finishOAuth(
          app,
          {
            type: 'oauth',
            identifier,
            email,
            emailVerified: payload.email_verified === true,
            displayName,
            metadata: { provider: 'google', googleUserId, email, name: payload.name, picture: payload.picture },
          },
        )

        // To the website with a single-use code it exchanges for the session (never the tokens themselves)
        return reply.redirect(await oauthDone(session.user.id, state!))
      } catch (err) {
        if (isOAuthEmailConflict(err)) {
          return reply.redirect(`${config.publicUrl}/auth/callback?error=email_already_registered`)
        }
        request.log.error(err, 'Google OAuth callback error')
        return reply.redirect(`${config.publicUrl}/auth/callback?error=oauth_failed`)
      }
    },
  )

  // ── Sign in with Apple ─────────────────────────────────────────────────────
  // Apple posts the result back as a form body (response_mode=form_post), so the callback gets its own parser.

  app.get<{ Querystring: { state?: string } }>('/api/auth/apple', async (request, reply) => {
    if (!appleConfigured()) return reply.status(501).send({ error: 'Apple sign-in is not configured' })
    const params = new URLSearchParams({
      client_id: config.appleSigninServiceId!,
      redirect_uri: `${config.oauthCallbackUrl}/api/auth/apple/callback`,
      response_type: 'code',
      response_mode: 'form_post',
      scope: 'name email',
    })
    params.set('state', startOAuthState(request, reply))
    return reply.redirect(`https://appleid.apple.com/auth/authorize?${params.toString()}`)
  })

  await app.register(async (apple) => {
    apple.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 64 * 1024 }, (_req, body, done) => {
      try { done(null, { ...parseForm(body as string) }) } catch (e) { done(e as Error) }
    })

    apple.post<{ Body: { code?: string; error?: string; state?: string; user?: string } | undefined }>('/api/auth/apple/callback', async (request, reply) => {
      if (!appleConfigured()) return reply.status(501).send({ error: 'Apple sign-in is not configured' })
      const form = request.body && typeof request.body === 'object' ? request.body : {}
      const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
      const code = str(form.code)
      const oauthError = str(form.error)
      const state = str(form.state)
      if (oauthError || !code) {
        return reply.redirect(`${config.publicUrl}/auth/callback?error=${encodeURIComponent(oauthError || 'missing_code')}`)
      }
      if (!oauthStateMatches(request, reply, state)) return reply.redirect(STATE_MISMATCH())
      try {
        const { idToken, refreshToken } = await appleClient.exchangeCode(code, `${config.oauthCallbackUrl}/api/auth/apple/callback`)
        const identity = await verifyAppleIdTokenFresh(idToken)
        const name = appleNameFromUserField(form.user)
        const session = await finishOAuth(app, {
          type: 'oauth',
          identifier: `apple:${identity.sub}`,
          email: identity.email,
          emailVerified: identity.emailVerified,
          displayName: name ?? 'Apple User',
          metadata: { provider: 'apple', appleUserId: identity.sub, email: identity.email },
        })
        // Kept server-side only (never sent to any client) so deleting the account can revoke it, as Apple requires.
        // The newest one each sign-in; a sign-in that brings none keeps the one held.
        if (refreshToken) {
          await db.update(userAuthMethods)
            .set({ metadata: sql`coalesce(${userAuthMethods.metadata}, '{}'::jsonb) || ${JSON.stringify({ appleRefreshToken: refreshToken })}::jsonb` })
            .where(and(eq(userAuthMethods.type, 'oauth'), eq(userAuthMethods.identifier, `apple:${identity.sub}`)))
        }
        return reply.redirect(await oauthDone(session.user.id, state!))
      } catch (err) {
        if (isOAuthEmailConflict(err)) {
          return reply.redirect(`${config.publicUrl}/auth/callback?error=email_already_registered`)
        }
        // The message names the step that failed; it never carries the key or the client secret
        request.log.error({ msg: (err as Error).message }, 'Apple OAuth callback error')
        return reply.redirect(`${config.publicUrl}/auth/callback?error=oauth_failed`)
      }
    })
  })

  // ── GET /api/auth/linked-accounts — OAuth accounts linked to this user ───

  app.get('/api/auth/linked-accounts', { preHandler: [authenticate] }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const methods = await db
      .select({ identifier: userAuthMethods.identifier, metadata: userAuthMethods.metadata })
      .from(userAuthMethods)
      .where(and(eq(userAuthMethods.userId, request.user.id), eq(userAuthMethods.type, 'oauth')))

    let discord: { id: string; username: string | null } | null = null
    let google: { email: string | null } | null = null
    let apple = false

    for (const m of methods) {
      const meta = (m.metadata ?? {}) as { username?: unknown; email?: unknown }
      if (m.identifier.startsWith('discord:')) {
        discord = {
          id: m.identifier.slice('discord:'.length),
          username: typeof meta.username === 'string' && meta.username.trim() ? meta.username.trim() : null,
        }
      } else if (m.identifier.startsWith('google:')) {
        google = {
          email: typeof meta.email === 'string' && meta.email.trim() ? meta.email.trim() : null,
        }
      } else if (m.identifier.startsWith('apple:')) {
        apple = true
      }
    }

    return {
      discord,
      google,
      apple,
      providers: {
        google: !!(config.googleClientId && config.googleClientSecret),
        discord: !!(config.discordClientId && config.discordClientSecret),
        apple: appleConfigured(),
      },
    }
  })

  // ── POST /api/auth/discord/link/start — Start authenticated Discord link ─

  app.post<{ Body: { returnTo?: unknown } }>(
    '/api/auth/discord/link/start',
    { preHandler: [authenticate] },
    async (request, reply) => {
      if (request.user.viaApiKey || request.user.via || request.user.guest || request.user.trial) {
        return reply.status(403).send({ error: 'Only an interactive account session can link Discord' })
      }
      if (!config.discordClientId || !config.discordClientSecret) {
        return reply.status(501).send({ error: 'Discord OAuth is not configured' })
      }
      const returnTo = sanitizeLinkReturnTo(request.body?.returnTo)
      const returnOrigin = sanitizeLinkReturnOrigin(request)
      const linkToken = signDiscordLinkToken(
        { purpose: 'discord_link_start', userId: request.user.id, returnTo, returnOrigin },
        5 * 60_000,
      )
      return reply
        .header('Cache-Control', 'no-store')
        .header('Pragma', 'no-cache')
        .send({
          url: `/api/auth/discord?linkToken=${encodeURIComponent(linkToken)}`,
        })
    },
  )

  // ── DELETE /api/auth/discord/link — Disconnect Discord from this account ─

  app.delete('/api/auth/discord/link', { preHandler: [authenticate] }, async (request, reply) => {
    if (request.user.viaApiKey || request.user.via || request.user.guest || request.user.trial) {
      return reply.status(403).send({ error: 'Only an interactive account session can disconnect Discord' })
    }
    const outcome = await db.transaction(async (tx) => {
      // Lock the user row consistently with passkey/password removal routes so concurrent
      // sign-in method deletions cannot race into an account lockout.
      await tx.select({ id: users.id }).from(users).where(eq(users.id, request.user.id)).for('update')
      const methods = await tx
        .select({ id: userAuthMethods.id, type: userAuthMethods.type, identifier: userAuthMethods.identifier })
        .from(userAuthMethods)
        .where(eq(userAuthMethods.userId, request.user.id))

      const discordMethod = methods.find((m) => m.type === 'oauth' && m.identifier.startsWith('discord:'))
      if (!discordMethod) return { status: 404 as const }
      const counts = await countSignInMethods(request.user.id, tx)
      if (counts.totalMethods <= 1) return { status: 409 as const }
      await tx.delete(userAuthMethods).where(eq(userAuthMethods.id, discordMethod.id))
      return { status: 200 as const }
    })

    if (outcome.status === 404) {
      return reply.status(404).send({ error: 'discord_not_linked', message: 'No Discord account is linked.' })
    }
    if (outcome.status === 409) {
      return reply.status(409).send({
        error: 'last_auth_method',
        message: 'Discord is the only sign-in method on this account. Add another sign-in method or delete this account in Settings to free up this Discord.',
      })
    }

    return reply.header('Cache-Control', 'private, no-store').send({ disconnected: true })
  })

  // ── GET /api/auth/discord — Redirect to Discord OAuth consent screen ──────

  app.get<{ Querystring: { state?: string; linkToken?: string } }>('/api/auth/discord', async (request, reply) => {
    if (!config.discordClientId || !config.discordClientSecret) {
      return reply.status(501).send({ error: 'Discord OAuth is not configured' })
    }

    const redirectUri = `${config.oauthCallbackUrl}/api/auth/discord/callback`

    const params = new URLSearchParams({
      client_id: config.discordClientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'identify email',
    })

    const state = OAUTH_STATE.test(request.query.state ?? '')
      ? request.query.state!
      : crypto.randomBytes(24).toString('base64url')

    const cookies = [stateCookie(request, state, OAUTH_STATE_TTL_SEC)]

    if (request.query.linkToken) {
      const decoded = verifyDiscordLinkToken<{
        purpose?: string
        userId?: string
        returnTo?: string
        returnOrigin?: string
      }>(request.query.linkToken)
      if (!decoded || decoded.purpose !== 'discord_link_start' || !decoded.userId) {
        return reply.redirect(appendQuery(config.webAppUrl, '/settings', { discord_error: 'link_expired' }))
      }
      const returnTo = sanitizeLinkReturnTo(decoded.returnTo)
      const returnOrigin = typeof decoded.returnOrigin === 'string' && decoded.returnOrigin ? decoded.returnOrigin : config.webAppUrl
      const signedLinkState = signDiscordLinkToken(
        { purpose: 'discord_link', userId: decoded.userId, state, returnTo, returnOrigin },
        10 * 60_000,
      )
      cookies.push(linkStateCookie(request, state, signedLinkState, OAUTH_STATE_TTL_SEC))
    }

    reply.header('set-cookie', cookies)
    params.set('state', state)

    return reply.redirect(`https://discord.com/api/oauth2/authorize?${params.toString()}`)
  })

  // ── GET /api/auth/discord/callback — Handle the OAuth callback ────────────

  app.get<{ Querystring: { code?: string; error?: string; state?: string } }>(
    '/api/auth/discord/callback',
    async (request, reply) => {
      if (!config.discordClientId || !config.discordClientSecret) {
        return reply.status(501).send({ error: 'Discord OAuth is not configured' })
      }

      const { code, error: oauthError, state } = request.query

      // Inspect optional account-link cookie before clearing cookies
      let linkCtx: { userId: string; returnTo: string; returnOrigin: string } | null = null
      if (state && OAUTH_STATE.test(state)) {
        const rawLinkCookie = readCookie(request, `virvi_oauth_link_${state}`)
        if (rawLinkCookie) {
          const decoded = verifyDiscordLinkToken<{
            purpose?: string
            userId?: string
            state?: string
            returnTo?: string
            returnOrigin?: string
          }>(rawLinkCookie)
          if (decoded && decoded.purpose === 'discord_link' && decoded.userId && decoded.state === state) {
            linkCtx = {
              userId: decoded.userId,
              returnTo: sanitizeLinkReturnTo(decoded.returnTo),
              returnOrigin:
                typeof decoded.returnOrigin === 'string' && decoded.returnOrigin
                  ? decoded.returnOrigin
                  : config.webAppUrl,
            }
          }
        }
      }

      const clearCookies = () => {
        if (!state || !OAUTH_STATE.test(state)) return
        reply.header('set-cookie', [
          stateCookie(request, state, 0),
          linkStateCookie(request, state, '', 0),
        ])
      }

      if (oauthError || !code) {
        clearCookies()
        if (linkCtx) {
          return reply.redirect(
            appendQuery(linkCtx.returnOrigin, linkCtx.returnTo, { discord_error: (oauthError || 'missing_code').replace(CONTROL_CHAR_RE, '').slice(0, 80) }),
          )
        }
        return reply.redirect(`${config.publicUrl}/auth/callback?error=${safeOAuthError(oauthError)}`)
      }
      const stateOk = Boolean(
        state &&
          OAUTH_STATE.test(state) &&
          (request.headers.cookie ?? '').split(';').map((c) => c.trim()).includes(`virvi_oauth_${state}=1`),
      )
      clearCookies()
      if (!stateOk) {
        if (linkCtx) {
          return reply.redirect(appendQuery(linkCtx.returnOrigin, linkCtx.returnTo, { discord_error: 'state_mismatch' }))
        }
        return reply.redirect(STATE_MISMATCH())
      }

      const redirectUri = `${config.oauthCallbackUrl}/api/auth/discord/callback`

      try {
        // Exchange code for access token
        const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: config.discordClientId,
            client_secret: config.discordClientSecret,
            code,
            grant_type: 'authorization_code',
            redirect_uri: redirectUri,
          }),
        })

        if (!tokenRes.ok) {
          request.log.error({ status: tokenRes.status }, 'Discord token exchange failed')
          if (linkCtx) {
            return reply.redirect(
              appendQuery(linkCtx.returnOrigin, linkCtx.returnTo, { discord_error: 'token_exchange_failed' }),
            )
          }
          return reply.redirect(`${config.publicUrl}/auth/callback?error=token_exchange_failed`)
        }

        const tokenData = (await tokenRes.json()) as { access_token: string; token_type: string }

        // Get user profile from Discord
        const userRes = await fetch('https://discord.com/api/users/@me', {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
        })

        if (!userRes.ok) {
          request.log.error({ status: userRes.status }, 'Discord user fetch failed')
          if (linkCtx) {
            return reply.redirect(
              appendQuery(linkCtx.returnOrigin, linkCtx.returnTo, { discord_error: 'user_fetch_failed' }),
            )
          }
          return reply.redirect(`${config.publicUrl}/auth/callback?error=user_fetch_failed`)
        }

        const discordUser = (await userRes.json()) as {
          id: string
          username: string
          email: string | null
          verified?: boolean
          avatar: string | null
        }

        const discordUserId = discordUser.id
        const email = discordUser.email || null
        const displayName = discordUser.username || 'Discord User'
        const identifier = `discord:${discordUserId}`
        const metadata = {
          provider: 'discord',
          discordUserId,
          email,
          username: discordUser.username,
          avatar: discordUser.avatar,
        }

        // Account-linking mode: attach Discord OAuth to the currently authenticated Virvi user
        if (linkCtx) {
          const [targetUser] = await db
            .select({ id: users.id, suspendedAt: users.suspendedAt })
            .from(users)
            .where(eq(users.id, linkCtx.userId))
            .limit(1)
          if (!targetUser || targetUser.suspendedAt) {
            return reply.redirect(
              appendQuery(linkCtx.returnOrigin, linkCtx.returnTo, { discord_error: 'account_unavailable' }),
            )
          }
          const existing = await db.query.userAuthMethods.findFirst({
            where: and(eq(userAuthMethods.type, 'oauth'), eq(userAuthMethods.identifier, identifier)),
          })
          if (existing && existing.userId !== linkCtx.userId) {
            return reply.redirect(
              appendQuery(linkCtx.returnOrigin, linkCtx.returnTo, { discord_error: 'already_linked' }),
            )
          }
          if (existing) {
            await db
              .update(userAuthMethods)
              .set({ metadata, updatedAt: new Date() })
              .where(eq(userAuthMethods.id, existing.id))
          } else {
            await db.insert(userAuthMethods).values({
              userId: linkCtx.userId,
              type: 'oauth',
              identifier,
              metadata,
            })
          }
          return reply.redirect(
            appendQuery(linkCtx.returnOrigin, linkCtx.returnTo, {
              discord_linked: '1',
              discord_user: discordUser.username,
            }),
          )
        }

        const session = await finishOAuth(
          app,
          {
            type: 'oauth',
            identifier,
            email,
            emailVerified: discordUser.verified === true,
            displayName,
            metadata,
          },
        )

        // To the website with a single-use code it exchanges for the session (never the tokens themselves)
        return reply.redirect(await oauthDone(session.user.id, state!))
      } catch (err) {
        if (isOAuthEmailConflict(err)) {
          return reply.redirect(`${config.publicUrl}/auth/callback?error=email_already_registered`)
        }
        request.log.error(err, 'Discord OAuth callback error')
        if (linkCtx) {
          return reply.redirect(appendQuery(linkCtx.returnOrigin, linkCtx.returnTo, { discord_error: 'oauth_failed' }))
        }
        return reply.redirect(`${config.publicUrl}/auth/callback?error=oauth_failed`)
      }
    },
  )

  // ── PUT /api/auth/profile — Update display name ──────────────────────────

  app.put<{ Body: { displayName: string } }>(
    '/api/auth/profile',
    { preHandler: [authenticate] },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      if (request.user.viaApiKey || request.user.readOnlyKey || request.user.guest || request.user.trial || request.user.via) {
        return reply.status(403).send({ error: 'Only an interactive account session can update profile settings' })
      }
      const { displayName } = request.body ?? ({} as { displayName?: unknown })

      if (typeof displayName !== 'string' || !displayName.trim() || displayName.trim().length > MAX_DISPLAY_NAME_LEN || CONTROL_CHAR_RE.test(displayName)) {
        return reply.status(400).send({ error: 'displayName is required' })
      }

      const [updated] = await db
        .update(users)
        .set({ displayName: displayName.trim(), updatedAt: new Date() })
        .where(eq(users.id, request.user.id))
        .returning()

      if (!updated) {
        return reply.status(404).send({ error: 'User not found' })
      }

      return reply.send({
        user: { id: updated.id, displayName: updated.displayName, email: updated.email, role: updated.role, locale: updated.locale ?? null },
      })
    },
  )

  // ── GET / PUT /api/auth/locale — Preferred language (LIV-28) ─────────────

  app.get('/api/auth/locale', { preHandler: [authenticate] }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const row = await db.query.users.findFirst({ where: eq(users.id, request.user.id), columns: { locale: true } })
    return reply.send({ locale: row?.locale ?? null })
  })

  app.put<{ Body: { locale?: unknown } }>('/api/auth/locale', { preHandler: [authenticate] }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    if (request.user.viaApiKey || request.user.readOnlyKey || request.user.guest || request.user.trial || request.user.via) {
      return reply.status(403).send({ error: 'account_required', message: 'Sign in with a Virvi account to save your language preference.' })
    }
    const raw = request.body?.locale
    let next: string | null
    if (raw === null || raw === '') {
      next = null
    } else {
      const normalized = normalizeLocale(raw)
      if (!normalized) {
        return reply.status(400).send({ error: 'unsupported_locale', supported: SUPPORTED_LOCALES })
      }
      next = normalized
    }
    const [updated] = await db
      .update(users)
      .set({ locale: next, updatedAt: new Date() })
      .where(eq(users.id, request.user.id))
      .returning({ locale: users.locale })
    if (!updated) return reply.status(404).send({ error: 'User not found' })
    return reply.send({ locale: updated.locale ?? null })
  })

  // ── PUT /api/auth/password — Change password ─────────────────────────────

  app.put<{ Body: { currentPassword: string; newPassword: string } }>(
    '/api/auth/password',
    { preHandler: [authenticate], config: { rateLimit: CREDENTIAL_RATE_LIMIT } },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store').header('Pragma', 'no-cache')
      if (request.user.viaApiKey || request.user.via || request.user.guest || request.user.trial) {
        return reply.status(403).send({ error: 'Only an interactive account session can change password' })
      }
      const { currentPassword, newPassword } = request.body ?? ({} as { currentPassword?: unknown; newPassword?: unknown })

      if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword || !newPassword) {
        return reply.status(400).send({ error: 'currentPassword and newPassword are required' })
      }

      if (newPassword.length < 8 || newPassword.length > MAX_PASSWORD_LEN || currentPassword.length > MAX_PASSWORD_LEN) {
        return reply.status(400).send({ error: 'New password must be between 8 and 256 characters' })
      }

      // Find email auth method for this user
      const authMethod = await db.query.userAuthMethods.findFirst({
        where: and(
          eq(userAuthMethods.userId, request.user.id),
          eq(userAuthMethods.type, 'email'),
        ),
      })

      if (!authMethod || !authMethod.credentialHash) {
        return reply.status(400).send({ error: 'No password-based auth method found for this account' })
      }

      const valid = await bcrypt.compare(currentPassword, authMethod.credentialHash)
      if (!valid) {
        return reply.status(401).send({ error: 'Current password is incorrect' })
      }

      const newHash = await bcrypt.hash(newPassword, 12)

      await db
        .update(userAuthMethods)
        .set({ credentialHash: newHash, updatedAt: new Date() })
        .where(eq(userAuthMethods.id, authMethod.id))

      return reply.send({ success: true })
    },
  )

  // ── POST /api/auth/forgot-password — Request password reset ──────────────

  app.post<{ Body: { email: string } }>(
    '/api/auth/forgot-password',
    { config: { rateLimit: CREDENTIAL_RATE_LIMIT } },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store').header('Pragma', 'no-cache')
      const { email } = request.body ?? ({} as { email?: unknown })

      // Always return 200 to prevent email enumeration
      if (typeof email !== 'string' || !email.trim() || email.length > MAX_EMAIL_LEN || CONTROL_CHAR_RE.test(email)) {
        return reply.send({ message: 'If an account with that email exists, a reset link has been sent.' })
      }
      const cleanEmail = email.trim().toLowerCase()

      const authMethod = await db.query.userAuthMethods.findFirst({
        where: and(
          eq(userAuthMethods.type, 'email'),
          eq(userAuthMethods.identifier, cleanEmail),
        ),
      })

      if (!authMethod) {
        return reply.send({ message: 'If an account with that email exists, a reset link has been sent.' })
      }

      const [owner] = await db.select({ suspendedAt: users.suspendedAt, locale: users.locale }).from(users).where(eq(users.id, authMethod.userId)).limit(1)
      if (!owner || owner.suspendedAt) {
        return reply.send({ message: 'If an account with that email exists, a reset link has been sent.' })
      }

      const token = crypto.randomBytes(32).toString('hex')
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000) // 1 hour

      // Only the token's hash is stored: a database read never yields a working reset link
      await db.insert(passwordResetTokens).values({
        userId: authMethod.userId,
        token: hashResetToken(token),
        expiresAt,
      })

      await sendPasswordResetEmail(cleanEmail, token, owner.locale)

      return reply.send({
        message: 'If an account with that email exists, a reset link has been sent.',
      })
    },
  )

  // ── POST /api/auth/reset-password — Reset password with token ────────────

  app.post<{ Body: { token: string; newPassword: string } }>(
    '/api/auth/reset-password',
    { config: { rateLimit: CREDENTIAL_RATE_LIMIT } },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store').header('Pragma', 'no-cache')
      const { token, newPassword } = request.body ?? ({} as { token?: unknown; newPassword?: unknown })

      if (typeof token !== 'string' || typeof newPassword !== 'string' || !token || token.length > 256 || !newPassword) {
        return reply.status(400).send({ error: 'token and newPassword are required' })
      }

      if (newPassword.length < 8 || newPassword.length > MAX_PASSWORD_LEN) {
        return reply.status(400).send({ error: 'New password must be between 8 and 256 characters' })
      }

      const resetToken = await db.query.passwordResetTokens.findFirst({
        where: eq(passwordResetTokens.token, hashResetToken(token)),
      })

      if (!resetToken) {
        return reply.status(400).send({ error: 'Invalid or expired reset token' })
      }

      if (resetToken.usedAt) {
        return reply.status(400).send({ error: 'This reset token has already been used' })
      }

      if (new Date(resetToken.expiresAt) < new Date()) {
        return reply.status(400).send({ error: 'Invalid or expired reset token' })
      }

      const [targetUser] = await db.select({ suspendedAt: users.suspendedAt }).from(users).where(eq(users.id, resetToken.userId)).limit(1)
      if (!targetUser) {
        return reply.status(400).send({ error: 'Invalid or expired reset token' })
      }
      if (targetUser.suspendedAt) {
        return reply.status(403).send(ACCOUNT_SUSPENDED)
      }

      const newHash = await bcrypt.hash(newPassword, 12)
      const now = new Date()

      // Atomically claim the single-use reset token and update the password in one transaction
      // so concurrent requests racing across the bcrypt window cannot reuse the same token.
      const claimed = await db.transaction(async (tx) => {
        const [consumed] = await tx
          .update(passwordResetTokens)
          .set({ usedAt: now })
          .where(
            and(
              eq(passwordResetTokens.id, resetToken.id),
              isNull(passwordResetTokens.usedAt),
              gt(passwordResetTokens.expiresAt, now),
            ),
          )
          .returning({ id: passwordResetTokens.id })

        if (!consumed) return false

        await tx
          .update(userAuthMethods)
          .set({ credentialHash: newHash, updatedAt: now })
          .where(
            and(
              eq(userAuthMethods.userId, resetToken.userId),
              eq(userAuthMethods.type, 'email'),
            ),
          )
        return true
      })

      if (!claimed) {
        return reply.status(400).send({ error: 'This reset token has already been used' })
      }

      // The link was mailed to the sign-in email, so opening it proves that address (LIV-161)
      const method = await db.query.userAuthMethods.findFirst({
        where: and(eq(userAuthMethods.userId, resetToken.userId), eq(userAuthMethods.type, 'email')),
      })
      if (method) await markVerifiedByReset(resetToken.userId, method.identifier)

      return reply.send({ success: true })
    },
  )

  // ── DELETE /api/auth/account — Delete account ────────────────────────────

  // ── GET /api/auth/account — whether deleting asks for a password or for DELETE ──

  app.get('/api/auth/account', { preHandler: [authenticate] }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const method = await db.query.userAuthMethods.findFirst({
      where: and(eq(userAuthMethods.userId, request.user.id), eq(userAuthMethods.type, 'email')),
    })
    return { hasPassword: !!method?.credentialHash }
  })

  app.delete<{ Body: { password?: string; confirm?: string } }>(
    '/api/auth/account',
    { preHandler: [authenticate], config: { rateLimit: CREDENTIAL_RATE_LIMIT } },
    async (request, reply) => {
      // I-3: not from an API key, nor a session signed in with an open reissue request's old wallet (the thief may hold it)
      const refused = await deletionRefused(request.user)
      if (refused) return reply.status(refused.status).send({ error: refused.code, message: refused.message })

      const { password, confirm } = request.body ?? {}

      // Find email auth method for this user
      const authMethod = await db.query.userAuthMethods.findFirst({
        where: and(
          eq(userAuthMethods.userId, request.user.id),
          eq(userAuthMethods.type, 'email'),
        ),
      })

      if (authMethod?.credentialHash) {
        if (typeof password !== 'string' || !password) {
          return reply.status(400).send({ error: 'Password is required to delete account' })
        }
        if (password.length > MAX_PASSWORD_LEN) {
          return reply.status(401).send({ error: 'Incorrect password' })
        }
        const valid = await bcrypt.compare(password, authMethod.credentialHash)
        if (!valid) {
          return reply.status(401).send({ error: 'Incorrect password' })
        }
      } else if (confirm !== 'DELETE') {
        // An account with no password (Google, Discord, Apple, a wallet, a code) confirms by typing DELETE
        return reply.status(400).send({ error: 'confirm_required', message: 'Type DELETE to confirm.' })
      }

      // Apple's refresh tokens, read before the account goes, to revoke once it has
      const appleTokens = (await db.select({ metadata: userAuthMethods.metadata }).from(userAuthMethods)
        .where(and(eq(userAuthMethods.userId, request.user.id), eq(userAuthMethods.type, 'oauth'))))
        .map((m) => (m.metadata as { appleRefreshToken?: unknown } | null)?.appleRefreshToken)
        .filter((t): t is string => typeof t === 'string' && t.length > 0)

      // Hosted worlds' rows would cascade away with it, leaving their Fly app, database and files running untracked.
      // Giveaways hold their wallet's sealed key: they never cascade away with the account (LIV-194)
      const giveawaysLeft = await giveawaysBlockingDelete(request.user.id)
      if (giveawaysLeft) return reply.status(409).send(giveawaysLeft)
      const blocked = await hostedWorldsBlockingDelete({ userId: request.user.id })
      if (blocked) return reply.status(409).send(blocked)
      // Delete user — cascading deletes handle related data
      const imports = await importsGoingWith({ userId: request.user.id })
      // Their private 3D Models go in the same transaction (public ones stay, ownerless)
      const models = await deleteUserWithModels(request.user.id, async (tx) => {
        // Designs they share pass to a member first (LIV-159); the rest go with them
        await handOverDesigns(tx, request.user.id, new Date())
        // BEAT claims: unminted go, minted lose name and link (the FK alone would leave a name behind), minting are flagged
        await deleteMyBeatData(request.user.id, new Date(), tx)
        // Giveaway check-ins not yet claimed go; queued and settled claims stay, unlinked
        await deleteMyGiveawayData(request.user.id, tx)
        return (await tx.delete(users).where(eq(users.id, request.user.id)).returning({ id: users.id })).length > 0
      })
      // Their imports' rows cascaded; the private files go too
      await deleteImportFiles(imports)
      await releaseModelFiles(models ?? [])
      // Best effort: the account is gone whatever Apple answers. The log names the step, never the token
      if (appleConfigured()) {
        for (const t of appleTokens) {
          try { await appleClient.revoke(t) } catch (err) { request.log.error({ msg: (err as Error).message }, 'Apple token revoke failed') }
        }
      }

      return reply.status(204).send()
    },
  )
}
