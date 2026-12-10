/**
 * Hyperfy World Virvi Authentication routes (LIV-306):
 *
 * GET  /api/hyperfy/auth/world      — (public) Resolve target hosted world + validate redirect_uri & PKCE challenge
 * POST /api/hyperfy/auth/authorize  — (signed in account session) Mint 60 s single-use PKCE auth code
 * POST /api/hyperfy/auth/exchange   — (world server, VIRVI_WORLD_KEY + VIRVI_WORLD_SECRET) Exchange code + verifier
 * POST /api/hyperfy/auth/session    — (world server, VIRVI_WORLD_KEY + VIRVI_WORLD_SECRET) Re-verify user role & policy
 *
 * Auth codes and world secrets are credentials: never logged, never cached (`Cache-Control: private, no-store`).
 */

import type { FastifyInstance, FastifyReply } from 'fastify'
import { authenticate } from '../middleware/auth.js'
import { findWorldBySecret } from '../hyperfy/worlds.js'
import {
  createWorldAuthCode,
  exchangeWorldAuthCode,
  resolveWorldForAuth,
  validateAuthState,
  validateCodeChallenge,
  validateRedirectUriForWorld,
  verifyWorldSession,
  worldAuthPolicyOf,
} from '../hyperfy/world-auth.js'

const MAX_SECRET = 256
const str = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.length > 0 && v.length <= max ? v : null

/** Per-world and per-IP rate limits for server-to-server auth calls (matches hyperfy-pairing vouch pattern). */
export const worldAuthLimiter = { max: 600, windowMs: 60_000 }
export const worldAuthIpLimiter = { max: 3000, windowMs: 60_000 }
type Window = { count: number; resetAt: number }
const worldWindows = new Map<string, Window>()
const ipWindows = new Map<string, Window>()

function windowAllowed(
  windows: Map<string, Window>,
  key: string,
  limit: { max: number; windowMs: number },
  now = Date.now(),
): boolean {
  if (windows.size > 1000) {
    for (const [k, w] of windows) if (w.resetAt <= now) windows.delete(k)
  }
  let w = windows.get(key)
  if (!w || w.resetAt <= now) windows.set(key, (w = { count: 0, resetAt: now + limit.windowMs }))
  return ++w.count <= limit.max
}

export default async function hyperfyAuthRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  /** World sign-in authorization requires a real Virvi account session (never API keys, guests, or scene passes). */
  const requireAccountSession = async (
    request: { user?: { id?: string; guest?: boolean; kind?: string; viaApiKey?: boolean; readOnlyKey?: boolean; via?: string } },
    reply: FastifyReply,
  ) => {
    const u = request.user
    if (!u?.id || u.guest || u.kind === 'scene' || u.viaApiKey || u.readOnlyKey || u.via) {
      return reply.status(403).send({ error: 'Forbidden' })
    }
  }

  // Public metadata lookup for /auth/world-login (strictly validates world + redirect_uri + PKCE challenge).
  app.get(
    '/api/hyperfy/auth/world',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const q = (request.query ?? {}) as {
        world?: unknown
        redirect_uri?: unknown
        code_challenge?: unknown
        state?: unknown
      }
      const resolved = await resolveWorldForAuth(q.world)
      if (!resolved) {
        return reply.status(404).send({ error: 'world_not_found' })
      }
      const validatedRedirect = validateRedirectUriForWorld(resolved.world, q.redirect_uri)
      if (!validatedRedirect) {
        return reply.status(400).send({ error: 'invalid_redirect_uri' })
      }
      if (!validateCodeChallenge(q.code_challenge)) {
        return reply.status(400).send({ error: 'invalid_code_challenge' })
      }
      if (q.state !== undefined && q.state !== '' && !validateAuthState(q.state)) {
        return reply.status(400).send({ error: 'invalid_state' })
      }
      return reply.send({
        world: {
          id: resolved.world.id,
          name: resolved.world.name,
          slug: resolved.world.slug,
          address: resolved.world.address,
          sceneName: resolved.sceneName,
          authPolicy: worldAuthPolicyOf(resolved.world),
        },
        redirectOrigin: validatedRedirect.origin,
      })
    },
  )

  // Signed-in Virvi user approves "Continue as <Name>" into the target hosted Hyperfy world.
  app.post(
    '/api/hyperfy/auth/authorize',
    {
      preHandler: [authenticate, requireAccountSession],
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const body = (request.body ?? {}) as {
        world?: unknown
        redirectUri?: unknown
        codeChallenge?: unknown
        state?: unknown
      }
      const resolved = await resolveWorldForAuth(body.world)
      if (!resolved) {
        return reply.status(404).send({ error: 'world_not_found' })
      }
      try {
        const result = await createWorldAuthCode({
          world: resolved.world,
          userId: request.user.id,
          codeChallenge: String(body.codeChallenge ?? ''),
          redirectUri: String(body.redirectUri ?? ''),
          state: typeof body.state === 'string' ? body.state : null,
        })
        return reply.send({
          redirectUrl: result.redirectUrl,
          expiresAt: result.expiresAt.toISOString(),
        })
      } catch (err) {
        const code = (err as Error).message
        if (code === 'invalid_redirect_uri' || code === 'invalid_code_challenge' || code === 'invalid_state') {
          return reply.status(400).send({ error: code })
        }
        if (code === 'account_suspended') {
          return reply.status(403).send({ error: 'account_suspended' })
        }
        throw err
      }
    },
  )

  // Server-to-server PKCE code exchange from the Hyperfy world's isolated Node worker.
  app.post(
    '/api/hyperfy/auth/exchange',
    { config: { rateLimit: false } },
    async (request, reply) => {
      if (!windowAllowed(ipWindows, request.ip, worldAuthIpLimiter)) {
        return reply.status(429).send({ error: 'rate_limited' })
      }
      const body = (request.body ?? {}) as {
        worldKey?: unknown
        worldSecret?: unknown
        code?: unknown
        codeVerifier?: unknown
        redirectOrigin?: unknown
        hyperfyPlayerId?: unknown
      }
      const worldKey = str(body.worldKey, MAX_SECRET)
      const worldSecret = str(body.worldSecret, MAX_SECRET)
      if (!worldKey || !worldSecret) {
        return reply.status(401).send({ error: 'invalid_world_secret' })
      }
      const world = await findWorldBySecret(worldKey, worldSecret)
      if (!world) {
        return reply.status(401).send({ error: 'invalid_world_secret' })
      }
      if (!windowAllowed(worldWindows, world.id, worldAuthLimiter)) {
        return reply.status(429).send({ error: 'rate_limited' })
      }
      const code = str(body.code, 128)
      const codeVerifier = str(body.codeVerifier, 128)
      const redirectOrigin = str(body.redirectOrigin, 256)
      if (!code || !codeVerifier || !redirectOrigin) {
        return reply.status(400).send({ error: 'Missing required fields: code, codeVerifier, redirectOrigin' })
      }
      const hyperfyPlayerId =
        body.hyperfyPlayerId === undefined || body.hyperfyPlayerId === null
          ? null
          : str(body.hyperfyPlayerId, 128)

      const result = await exchangeWorldAuthCode({
        world,
        code,
        codeVerifier,
        redirectOrigin,
        hyperfyPlayerId,
      })

      if (!result.ok) {
        const status = result.error === 'account_suspended' ? 403 : 400
        return reply.status(status).send({ error: result.error })
      }

      return reply.send({
        virviUserId: result.virviUserId,
        displayName: result.displayName,
        role: result.role,
        rank: result.rank,
        canEditHud: result.canEditHud,
        authPolicy: result.authPolicy,
      })
    },
  )

  // Server-to-server reconnect role, suspension, and live authPolicy check from the Hyperfy world's worker.
  app.post(
    '/api/hyperfy/auth/session',
    { config: { rateLimit: false } },
    async (request, reply) => {
      if (!windowAllowed(ipWindows, request.ip, worldAuthIpLimiter)) {
        return reply.status(429).send({ error: 'rate_limited' })
      }
      const body = (request.body ?? {}) as {
        worldKey?: unknown
        worldSecret?: unknown
        virviUserId?: unknown
        hyperfyPlayerId?: unknown
      }
      const worldKey = str(body.worldKey, MAX_SECRET)
      const worldSecret = str(body.worldSecret, MAX_SECRET)
      if (!worldKey || !worldSecret) {
        return reply.status(401).send({ error: 'invalid_world_secret' })
      }
      const world = await findWorldBySecret(worldKey, worldSecret)
      if (!world) {
        return reply.status(401).send({ error: 'invalid_world_secret' })
      }
      if (!windowAllowed(worldWindows, world.id, worldAuthLimiter)) {
        return reply.status(429).send({ error: 'rate_limited' })
      }
      const virviUserId =
        body.virviUserId === undefined || body.virviUserId === null || body.virviUserId === ''
          ? null
          : str(body.virviUserId, 64)
      const hyperfyPlayerId =
        body.hyperfyPlayerId === undefined || body.hyperfyPlayerId === null
          ? null
          : str(body.hyperfyPlayerId, 128)

      const result = await verifyWorldSession({ world, virviUserId, hyperfyPlayerId })
      return reply.send(result)
    },
  )
}
