import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { config } from '../config.js'
import { authenticate } from '../middleware/auth.js'
import { actorFromClaims } from '../auth/actor.js'
import { getSceneAccess } from '../auth/permissions.js'
import { mayBuild } from '../ar/access.js'
import { issueChallenge, registerKey, requireAssertion } from '../app-attest/verify.js'
import { BeatError } from './errors.js'
import { parseFix } from './geo.js'
import { fulfilOnRead } from './waiting.js'
import { appCheckIn, appClaim, appMyBeats, appSpaceBeat, appStopTracking, appTrack, type AppVia, type MayBuild } from './app.js'

const SPACE_BEAT_URL = '/api/app/spaces/:spaceId/beat'

/**
 * The Virvi app's routes (`/api/app/...`): App Attest registration, and BEATs in AR spaces. Every route needs a signed-in
 * account session (`authenticate`, except a space's BEAT card, where signing in is optional; no route here takes a scene pass, an AR headset pass or a trial), and every BEAT
 * write needs the install's proof over the raw body (`requireAssertion`), so this scope keeps `request.rawBody`. The
 * BEAT routes are dark (404) unless BEAT_ENABLED.
 */
export default async function appBeatRoutes(app: FastifyInstance) {
  app.addHook('onRequest', async (request, reply) => {
    const url = request.routeOptions.url ?? ''
    if (!config.beats.enabled && (url.startsWith('/api/app/beats') || url.startsWith('/api/app/spaces/'))) {
      return reply.status(404).send({ error: 'not_found', message: 'Not found.' })
    }
  })
  // Every route needs the account session, except a space's BEAT card (`SPACE_BEAT_URL`, which a visitor who
  // isn't signed in sees too, as the ARC lookup does): there a header, if sent, is checked like any other.
  app.addHook('preHandler', async (request, reply) => {
    if (request.routeOptions.url === SPACE_BEAT_URL && !request.headers.authorization) return
    return authenticate(request, reply)
  })
  app.addHook('onSend', async (request, reply, payload) => {
    if ((request.user || request.headers.authorization) && !reply.getHeader('Cache-Control')) {
      reply.header('Cache-Control', 'private, no-store')
    }
    return payload
  })

  const requireInteractiveSession = (request: FastifyRequest, reply: FastifyReply): boolean => {
    const u = request.user
    if (u.kind !== 'account' || u.trial || u.via || u.viaApiKey || u.readOnlyKey || u.guest) {
      reply.status(403).send({ error: 'account_required', message: 'Sign in with a Virvi account session to register an app device.' })
      return false
    }
    return true
  }

  const body = (request: FastifyRequest) => (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
  const rawBody = (request: FastifyRequest) => (request as { rawBody?: string }).rawBody
  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof BeatError) return reply.status(e.status).send({ ...e.details, error: e.code, message: e.message })
    throw e
  }
  const builderOf = (request: FastifyRequest): MayBuild => async (sceneId) => mayBuild(await getSceneAccess(actorFromClaims(request.user), sceneId))
  const via = (b: Record<string, unknown>): AppVia | null =>
    typeof b.spaceId === 'string' ? { spaceId: b.spaceId } : typeof b.arcCode === 'string' ? { arcCode: b.arcCode, location: parseFix(b.location) } : null
  type BeatReq = FastifyRequest<{ Params: { beatId: string } }>

  // ── App Attest ─────────────────────────────────────────────────────────────

  app.get(
    '/api/app/attest/challenge',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      if (!requireInteractiveSession(request, reply)) return reply
      return reply
        .header('Cache-Control', 'private, no-store')
        .header('Pragma', 'no-cache')
        .send({ challenge: await issueChallenge(request.user.id) })
    },
  )

  app.post(
    '/api/app/attest/register',
    { config: { rateLimit: { max: 15, timeWindow: '15 minutes' } } },
    async (request, reply) => {
    if (!requireInteractiveSession(request, reply)) return reply
    try {
      return reply.status(201).send(await registerKey(request.user.id, body(request)))
    } catch (e) {
      return fail(reply, e)
    }
  })

  // ── BEATs in AR spaces ─────────────────────────────────────────────────────

  app.get<{ Params: { spaceId: string } }>(SPACE_BEAT_URL, async (request, reply) => {
    try {
      // Signed out: the card with no claim and no wallets, and only a published space (no one builds without signing in)
      const userId = request.headers.authorization ? request.user.id : null
      return reply.send({ beat: await appSpaceBeat(request.params.spaceId, userId, userId ? builderOf(request) : undefined) })
    } catch (e) {
      return fail(reply, e)
    }
  })

  app.post<{ Params: { beatId: string } }>('/api/app/beats/:beatId/track', async (request: BeatReq, reply) => {
    try {
      const installKeyId = await requireAssertion(request, rawBody(request))
      const b = body(request)
      const where = via(b)
      if (!where) return reply.status(400).send({ error: 'bad_request', message: 'Say where you are tracking from.' })
      return reply.send({ beat: await appTrack(request.params.beatId, { userId: request.user.id, installKeyId, consentVersion: b.consentVersion, via: where, mayBuild: builderOf(request), wallet: b.wallet, ip: request.ip }) })
    } catch (e) {
      return fail(reply, e)
    }
  })

  app.post<{ Params: { beatId: string } }>('/api/app/beats/:beatId/checkin', async (request: BeatReq, reply) => {
    try {
      await requireAssertion(request, rawBody(request))
      const { spaceId } = body(request)
      if (typeof spaceId !== 'string') return reply.status(400).send({ error: 'bad_request', message: 'Say which AR space you are in.' })
      return reply.send({ beat: await appCheckIn(request.params.beatId, { userId: request.user.id, spaceId, mayBuild: builderOf(request) }) })
    } catch (e) {
      return fail(reply, e)
    }
  })

  app.post<{ Params: { beatId: string } }>('/api/app/beats/:beatId/claim', async (request: BeatReq, reply) => {
    try {
      const installKeyId = await requireAssertion(request, rawBody(request))
      const b = body(request)
      return reply.send({ beat: await appClaim(request.params.beatId, { userId: request.user.id, installKeyId, wallet: b.wallet, location: parseFix(b.location), ip: request.ip }) })
    } catch (e) {
      return fail(reply, e)
    }
  })

  app.delete<{ Params: { beatId: string } }>('/api/app/beats/:beatId/track', async (request: BeatReq, reply) => {
    try {
      await requireAssertion(request, rawBody(request))
      await appStopTracking(request.params.beatId, request.user.id)
      return reply.status(204).send()
    } catch (e) {
      return fail(reply, e)
    }
  })

  app.get('/api/app/beats/mine', async (request, reply) => {
    // A claim still waiting for a wallet that is already linked goes out now (best effort)
    await fulfilOnRead(request.user.id)
    return reply.send({ beats: await appMyBeats(request.user.id) })
  })
}
