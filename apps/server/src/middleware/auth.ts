import type { FastifyRequest, FastifyReply, FastifyInstance } from 'fastify'
import { ACCOUNT_SUSPENDED, freshSuspensions, isSuspended } from '../auth/suspensions.js'
import { resolversFor } from '../auth/deleted-scene-guard.js'
import { recordTrialBlocked } from '../auth/trial-events.js'
import { createHash } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { apiKeys, users } from '../db/schema.js'
import { isUuid } from '../auth/scene-from.js' // FastifyContextConfig.scenePass
import { pairingLive } from '../hyperfy/pairing.js'
import { notePreviewSeen, previewPassLive } from '../preview/approvals.js'
import { actorFromClaims } from '../auth/actor.js'
import { deviceLive, devicePersonal } from '../ar/devices.js'
import { dclHudNeedsRedeploy } from '../auth/hud-protocol.js'
import { noteDclHud } from '../scenes/hud-version.js'
import { config } from '../config.js'
import { sessionRole } from '../auth/admin.js'
import { walletBlockedOn } from '../auth/wallet-blocks.js'
import { HUD_VERSION_HEADER, REDEPLOY_REQUIRED } from '@virvixr/shared'

const TRIAL_TOUCH_MS = 10 * 60_000

declare module 'fastify' {
  interface FastifyContextConfig {
    /** `true`: a read-only API key may send non-GET requests here (LIV-170: /mcp, which offers it read tools only). */
    readOnlyKeyOk?: true
  }
}

export interface AuthUser {
  id: string
  email: string | null
  role: string
  orgId: string | null
  wallet?: string | null
  verified?: boolean
  guest?: boolean
  viaApiKey?: boolean
  /** A read-only API key (LIV-170): every request but GET and HEAD is refused. */
  readOnlyKey?: boolean
  /** A scene-limited API key (LIV-170): the only scenes it may touch. */
  keyScenes?: string[]
  /** The API key this request signed in with (LIV-170: MCP calls are logged against it). */
  apiKeyId?: string
  kind?: 'account' | 'scene' | 'trial'
  /** True for a signed-out visitor's trial session (kind 'trial'), set only on routes that opt in with `config.trial`. */
  trial?: boolean
  sceneId?: string | null
  locationId?: string | null
  via?: 'hyperfy' | 'ar' | 'studio' | 'second_life' | 'preview'
  pairingId?: string
  /** On a preview pass (via 'preview'): the dashboard approval it lives by. */
  approvalId?: string
  worldId?: string
  deviceId?: string
  avatarKey?: string
  avatarName?: string
  /** On a Decentraland scene pass: the name the visitor signed in with. */
  displayName?: string
  /** How an account session signed in (LIV-11): wallet, email (password), oauth, passkey, or unknown; absent on older tokens. */
  am?: 'wallet' | 'email' | 'oauth' | 'passkey' | 'unknown'
}

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser
  }
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: { id: string; email: string | null; role: string; orgId?: string | null; wallet?: string | null; verified?: boolean; guest?: boolean; refresh?: boolean; kind?: 'account' | 'scene' | 'trial'; sceneId?: string | null; locationId?: string | null; via?: 'hyperfy' | 'ar' | 'studio' | 'second_life' | 'preview'; pairingId?: string; approvalId?: string; worldId?: string; deviceId?: string; avatarKey?: string; avatarName?: string; am?: 'wallet' | 'email' | 'oauth' | 'passkey' | 'unknown' }
    user: AuthUser
  }
}

/**
 * Fastify preHandler that verifies the JWT from the Authorization header
 * and attaches the decoded user to request.user.
 *
 * Also supports API key authentication via `Bearer virvi_...` tokens.
 */
/** API key scopes (LIV-170): ['read'] is read-only; null (keys made before scopes) or ['full'] acts as the account. */
export const isReadOnlyKey = (scopes: string[] | null | undefined): boolean => !!scopes && scopes.includes('read') && !scopes.includes('full')

/** A scene-limited key's scenes ('scene:<id>' scopes), or null for a key that may use every scene of its account. */
export function keySceneIds(scopes: string[] | null | undefined): string[] | null {
  const ids = (scopes ?? []).filter((s) => s.startsWith('scene:')).map((s) => s.slice(6))
  return ids.length ? ids : null
}

/**
 * Routes a scene-limited key may use though they name no scene: the scene list (filtered to its scenes) and the MCP
 * server (each tool's own requests run as the same key, so they are checked here again).
 */
const SCENE_KEY_OPEN = new Set(['GET /api/scenes', 'POST /mcp', 'GET /mcp', 'DELETE /mcp'])

/**
 * Default deny for a scene-limited key: the route must name its scene through its url params (scene, preset,
 * element, copy, schedule, showing or raffle ids, as the Trash guard reads them) and every one must be the key's.
 * Account-wide routes (media, events, Design Studio, keys) and routes that take a scene in the body are refused.
 */
async function sceneKeyMayUse(request: FastifyRequest, allowed: string[]): Promise<boolean> {
  const url = request.routeOptions.url ?? ''
  if (SCENE_KEY_OPEN.has(`${request.method} ${url}`)) return true
  const from = resolversFor(url)
  if (!from.length) return false
  for (const f of from) {
    let sceneId: string | null = null
    try { sceneId = await f(request) } catch { sceneId = null }
    if (!sceneId || !allowed.includes(sceneId)) return false
  }
  return true
}

export async function authenticate(request: FastifyRequest, reply: FastifyReply) {
  try {
    const authHeader = request.headers.authorization
    if (!authHeader?.startsWith('Bearer ')) {
      return reply.status(401).send({ error: 'Unauthorized', message: 'Invalid or missing token' })
    }

    const token = authHeader.slice(7)
    if (!token || token.length > 8192) {
      return reply.status(401).send({ error: 'Unauthorized', message: 'Invalid or missing token' })
    }

    // ── API Key auth ──────────────────────────────────────────────────────
    if (token.startsWith('virvi_')) {
      const keyHash = createHash('sha256').update(token).digest('hex')

      const [apiKey] = await db
        .select()
        .from(apiKeys)
        .where(eq(apiKeys.keyHash, keyHash))
        .limit(1)

      if (!apiKey) {
        return reply.status(401).send({ error: 'Unauthorized', message: 'Invalid API key' })
      }

      // Check expiry
      if (apiKey.expiresAt && new Date(apiKey.expiresAt) < new Date()) {
        return reply.status(401).send({ error: 'Unauthorized', message: 'API key has expired' })
      }

      // Look up the user
      const user = await db.query.users.findFirst({
        where: eq(users.id, apiKey.userId),
      })

      if (!user) {
        return reply.status(401).send({ error: 'Unauthorized', message: 'API key owner not found' })
      }
      if (user.suspendedAt) return reply.status(403).send(ACCOUNT_SUSPENDED)

      // Update lastUsedAt (fire-and-forget)
      db.update(apiKeys)
        .set({ lastUsedAt: new Date() })
        .where(eq(apiKeys.id, apiKey.id))
        .then(() => {})
        .catch(() => {})

      // LIV-170: a read-only key reads and never writes, on every route (the MCP server's tools go through these too)
      const readOnlyKey = isReadOnlyKey(apiKey.scopes)
      if (readOnlyKey && request.method !== 'GET' && request.method !== 'HEAD' && !request.routeOptions.config?.readOnlyKeyOk) {
        return reply.status(403).send({ error: 'read_only_key', message: 'This API key can only read. Make a key with full access to change things.' })
      }

      const keyScenes = keySceneIds(apiKey.scopes)
      if (keyScenes && !(await sceneKeyMayUse(request, keyScenes))) {
        return reply.status(403).send({ error: 'key_scene_limited', message: "This API key can only be used for the scenes it was made for." })
      }

      request.user = {
        id: user.id,
        email: user.email,
        role: user.role,
        orgId: apiKey.orgId ?? user.activeOrgId ?? null,
        kind: 'account',
        verified: true,
        viaApiKey: true,
        apiKeyId: apiKey.id,
        ...(readOnlyKey ? { readOnlyKey: true } : {}),
        ...(keyScenes ? { keyScenes } : {}),
      }
      return
    }

    // ── JWT auth (default) ────────────────────────────────────────────────
    const decoded = await request.jwtVerify<AuthUser & { refresh?: boolean }>()
    if (decoded.refresh) {
      return reply.status(401).send({ error: 'Unauthorized', message: 'Refresh tokens cannot access the API' })
    }
    if ((decoded as { kind?: string }).kind === 'trial_claim') {
      return reply.status(401).send({ error: 'Unauthorized', message: 'A claim ticket is not an access token' })
    }
    if (decoded.guest) {
      return reply.status(401).send({ error: 'Unauthorized', message: 'Guest tokens cannot access the API' })
    }
    // LIV-34: a suspended account's sessions and passes stop working
    try {
      await freshSuspensions()
    } catch {
      return reply.status(503).send({ error: 'auth_unavailable', message: 'Try again in a moment.' })
    }
    if (isSuspended(decoded.id)) return reply.status(403).send(ACCOUNT_SUSPENDED)
    if (decoded.kind === 'trial') {
      if (!isUuid(decoded.id)) return reply.status(401).send({ error: 'trial_ended' })
      // The row decides: a converted or deleted trial's token is over, whatever the route.
      const [row] = await db.select({ isTrial: users.isTrial, trialLastActiveAt: users.trialLastActiveAt }).from(users).where(eq(users.id, decoded.id)).limit(1)
      if (!row?.isTrial) return reply.status(401).send({ error: 'trial_ended' })
      // Default closed: only routes that opt in with `config.trial` take a trial token.
      if (!request.routeOptions.config?.trial) {
        recordTrialBlocked(decoded.id, `${request.method} ${request.routeOptions.url}`)
        return reply.status(403).send({ error: 'account_required', action: `${request.method} ${request.routeOptions.url}` })
      }
      if (!row.trialLastActiveAt || Date.now() - row.trialLastActiveAt.getTime() > TRIAL_TOUCH_MS) {
        // Fire-and-forget: activity stamping never slows or fails the request
        db.update(users).set({ trialLastActiveAt: new Date() }).where(eq(users.id, decoded.id)).then(() => {}).catch(() => {})
      }
      request.user = { id: decoded.id, email: null, role: decoded.role, orgId: null, kind: 'trial', verified: false, trial: true }
      return
    }
    if (decoded.kind !== 'account' && decoded.kind !== 'scene') {
      return reply.status(401).send({ error: 'Unauthorized', message: 'Session expired — sign in again' })
    }
    // A blocked wallet's sessions on the account it was taken from end at once (LIV-11 reissue: the compromised
    // wallet, or one an admin unlinked); a separate account it signed up later is not affected
    if (decoded.wallet && decoded.verified !== false) {
      let blocked: boolean
      try {
        blocked = await walletBlockedOn(decoded.wallet, decoded.id)
      } catch {
        // Fails closed, but as a retry: a database blip must not sign every wallet session out
        return reply.status(503).send({ error: 'auth_unavailable', message: 'Try again in a moment.' })
      }
      if (blocked) return reply.status(401).send({ error: 'wallet_blocked', message: 'This wallet can no longer sign in to this account.' })
    }
    // A token claiming admin is checked against the database, so a demotion counts at once for every check that reads
    // request.user.role (src/auth/admin.ts sessionRole); any other claim is used as it is, with no read
    request.user = decoded.role === 'admin' ? { ...decoded, role: await sessionRole(decoded.id, decoded.role) } : decoded
    if (decoded.via === 'hyperfy' && !(decoded.pairingId && (await pairingLive(decoded.pairingId)))) {
      return reply.status(401).send({ error: 'pairing_revoked' })
    }
    // Default deny for Hyperfy passes too: only routes that opt in (the HUD's) take one.
    if (decoded.via === 'hyperfy' && !request.routeOptions.config?.scenePass?.hyperfy) {
      return reply.status(403).send({ error: 'hyperfy_pass_not_allowed' })
    }
    // Second Life HUD passes are only accepted on /api/sl/hud/* (which verifies live pairing state directly).
    if (decoded.via === 'second_life') {
      return reply.status(403).send({ error: 'sl_pass_not_allowed' })
    }
    // An AR pass lives only as long as its headset, and works only on the routes the headset uses (`ar: true`).
    if (decoded.via === 'ar' && !(decoded.deviceId && (await deviceLive(decoded.deviceId)))) {
      return reply.status(401).send({ error: 'device_revoked' })
    }
    if (decoded.via === 'ar' && !request.routeOptions.config?.scenePass?.ar) {
      return reply.status(403).send({ error: 'ar_pass_not_allowed' })
    }
    // `ar: 'personal'` routes (the builder's own) take a personal headset's pass only, as room scans do.
    if (decoded.via === 'ar' && request.routeOptions.config?.scenePass?.ar === 'personal' && !(await devicePersonal(decoded.deviceId))) {
      return reply.status(403).send({ error: 'personal_only' })
    }
    // A preview pass (an approved Decentraland local preview) lives only while its approval is live and its approver
    // can still edit the scene, and opens exactly the Hyperfy HUD's routes (`hyperfy: true`); then the scene check below.
    if (decoded.via === 'preview') {
      let live = false
      if (decoded.kind === 'scene') {
        try {
          live = await previewPassLive(decoded.approvalId, actorFromClaims(request.user), decoded.sceneId)
        } catch {
          // Fails closed, but as a retry: a database blip must not end the preview's editing session
          return reply.status(503).send({ error: 'auth_unavailable', message: 'Try again in a moment.' })
        }
      }
      if (!live) return reply.status(401).send({ error: 'preview_approval_ended' })
      if (!request.routeOptions.config?.scenePass?.hyperfy) {
        return reply.status(403).send({ error: 'preview_pass_not_allowed' })
      }
      notePreviewSeen(decoded.approvalId!)
    }
    // The studio scene's pass opens the studio routes (`studio: true`) and nothing else. It is bound to no scene,
    // so those routes skip the scene check for it; every other route refuses it before the scene check below.
    if (decoded.via === 'studio') {
      if (decoded.kind !== 'scene' || !request.routeOptions.config?.scenePass?.studio) {
        return reply.status(403).send({ error: 'studio_pass_not_allowed' })
      }
      return
    }
    if (decoded.kind === 'scene') {
      // Default deny: a scene pass works only on routes that declare how to find their scene,
      // and only when that scene is the pass's own. A resolver error refuses too (never 401/pass-through).
      const sceneFrom = request.routeOptions.config?.scenePass?.sceneFrom
      let target: string | null = null
      if (sceneFrom && decoded.sceneId) {
        try {
          target = await sceneFrom(request)
        } catch {
          target = null
        }
      }
      if (!decoded.sceneId || !target || target !== decoded.sceneId) {
        return reply.status(403).send({ error: 'scene_pass_not_allowed' })
      }
      // A Decentraland HUD (a scene pass with no `via`): note which release it is (LIV-33), off the request's way
      if (decoded.kind === 'scene' && !decoded.via) void noteDclHud(decoded.sceneId, request.headers[HUD_VERSION_HEADER])
      // After the scene check, so a pass that isn't allowed here still gets its 403.
      if (dclHudNeedsRedeploy(request, decoded, config.minDclHudProtocol)) {
        return reply.status(426).send({ error: REDEPLOY_REQUIRED, message: 'This scene needs a redeploy to edit' })
      }
    }
  } catch (err) {
    return reply.status(401).send({ error: 'Unauthorized', message: 'Invalid or missing token' })
  }
}

/**
 * Register the JWT plugin on a Fastify instance.
 */
export function registerJwt(app: FastifyInstance, secret: string) {
  return app.register(import('@fastify/jwt'), {
    secret,
    sign: { expiresIn: '15m', algorithm: 'HS256' },
    verify: { algorithms: ['HS256'] },
  })
}
