import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { authenticate } from '../middleware/auth.js'
import {
  getMyTrustOverview,
  getTrustLeaderboard,
  getTrustProfile,
  getTrustStats,
  giftKarma,
  syncContributionsForIdentity,
  TrustError,
} from '../trust/service.js'
import { db } from '../db/connection.js'
import { identities } from '../db/schema.js'
import { eq } from 'drizzle-orm'

const PUBLIC_RATE_LIMIT = { max: 60, timeWindow: '1 minute' }
const GIFT_RATE_LIMIT = { max: 20, timeWindow: '1 minute' }

async function requireInteractiveAccount(request: FastifyRequest, reply: FastifyReply) {
  await authenticate(request, reply)
  if (reply.sent) return
  const u = request.user
  if (!u || u.kind !== 'account' || u.guest || u.viaApiKey || u.readOnlyKey) {
    return reply.status(403).send({
      error: 'account_session_required',
      message: 'Virvi Trust reputation actions require an interactive Virvi account session.',
    })
  }
}

function handleTrustError(err: unknown, reply: FastifyReply) {
  if (err instanceof TrustError) {
    return reply.status(err.statusCode).send({ error: err.code, message: err.message })
  }
  throw err
}

export default async function trustRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('Cache-Control', 'no-store')
    return payload
  })

  // ── Public Read Endpoints ─────────────────────────────────────────────────

  app.get('/stats', { config: { rateLimit: PUBLIC_RATE_LIMIT } }, async (_request, reply) => {
    return reply.send(await getTrustStats())
  })

  app.get<{ Querystring: { q?: string; limit?: string } }>(
    '/leaderboard',
    { config: { rateLimit: PUBLIC_RATE_LIMIT } },
    async (request, reply) => {
      const limit = request.query?.limit ? Number(request.query.limit) : undefined
      return reply.send(await getTrustLeaderboard({ q: request.query?.q, limit }))
    },
  )

  app.get<{ Params: { handleOrUrn: string } }>(
    '/profiles/:handleOrUrn',
    { config: { rateLimit: PUBLIC_RATE_LIMIT } },
    async (request, reply) => {
      const profile = await getTrustProfile(request.params.handleOrUrn)
      if (!profile) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Virvi Proof identity not found' })
      }
      return reply.send(profile)
    },
  )

  // ── Authenticated Participant Endpoints ───────────────────────────────────

  app.get('/me', { preHandler: [requireInteractiveAccount] }, async (request, reply) => {
    try {
      return reply.send(await getMyTrustOverview(request.user.id))
    } catch (err) {
      return handleTrustError(err, reply)
    }
  })

  app.post('/sync-contributions', { preHandler: [requireInteractiveAccount], config: { rateLimit: GIFT_RATE_LIMIT } }, async (request, reply) => {
    try {
      const [ident] = await db
        .select({ id: identities.id })
        .from(identities)
        .where(eq(identities.ownerUserId, request.user.id))
        .orderBy(identities.createdAt)
        .limit(1)
      if (!ident) {
        return reply.status(404).send({
          error: 'proof_identity_required',
          message: 'Create a free Virvi Proof identity first to earn Dharma from contributions.',
        })
      }
      const sync = await syncContributionsForIdentity(ident.id)
      const overview = await getMyTrustOverview(request.user.id)
      return reply.send({ ...overview, newlyAwardedCount: sync.newlyAwardedCount, newlyAwardedDharma: sync.newlyAwardedDharma })
    } catch (err) {
      return handleTrustError(err, reply)
    }
  })

  app.post<{
    Body: {
      fromIdentityId?: string
      toIdentity?: string
      amount?: unknown
      category?: unknown
      reason?: unknown
    }
  }>(
    '/gift',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: GIFT_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const body = request.body ?? {}
        if (typeof body.toIdentity !== 'string' || !body.toIdentity.trim()) {
          return reply.status(400).send({ error: 'invalid_input', message: 'toIdentity (handle or URN) is required' })
        }
        const result = await giftKarma({
          userId: request.user.id,
          fromIdentityId: typeof body.fromIdentityId === 'string' ? body.fromIdentityId : undefined,
          toIdentity: body.toIdentity,
          amount: body.amount,
          category: body.category,
          reason: body.reason,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleTrustError(err, reply)
      }
    },
  )
}
