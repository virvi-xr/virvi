import type { FastifyInstance, FastifyReply } from 'fastify'
import { authenticate } from '../middleware/auth.js'
import { requireAdmin } from '../auth/admin.js'
import { isCommunityRating } from '@virvixr/shared'
import { boundScene, isScenePass } from '../auth/scene-from.js'
import { sceneMaxRating } from '../streaming/fallback.js'
import {
  CommunityError, editCommunityStream, listCommunityStreams, myCommunityStreams, reviewCommunityStream, reviewQueue,
  submitCommunityStream, withdrawCommunityStream,
} from '../streaming/community.js'

/** Community streams (LIV-163): creators share, venues browse, support reviews. */
const fail = (reply: FastifyReply, e: unknown) => {
  if (e instanceof CommunityError) return reply.status(e.status).send({ error: e.code, message: e.message })
  throw e
}

export default async function communityStreamRoutes(app: FastifyInstance) {
  app.register(async (r) => {
    r.addHook('preHandler', authenticate)
    // ?maxRating= narrows it to what a scene allows (LIV-163)
    // The in-world HUD reads it with its scene pass (LIV-163), limited to that scene's rating; read-only either way
    r.get<{ Querystring: { maxRating?: string } }>('/api/community-streams', { config: { scenePass: { sceneFrom: boundScene, hyperfy: true } } }, async (request) => {
      if (isScenePass(request.user)) return { streams: await listCommunityStreams(await sceneMaxRating(request.user.sceneId)) }
      const max = request.query.maxRating
      return { streams: await listCommunityStreams(isCommunityRating(max) ? max : undefined) }
    })
    r.get('/api/community-streams/mine', async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      return { streams: await myCommunityStreams(request.user) }
    })
    r.post<{ Body: Record<string, unknown> }>('/api/community-streams', { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (request, reply) => {
      try {
        return reply.status(201).send({ stream: await submitCommunityStream(request.user, request.body ?? {}) })
      } catch (e) {
        return fail(reply, e)
      }
    })
    r.patch<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/community-streams/:id', async (request, reply) => {
      try {
        return reply.send({ stream: await editCommunityStream(request.user, request.params.id, request.body ?? {}) })
      } catch (e) {
        return fail(reply, e)
      }
    })
    r.post<{ Params: { id: string } }>('/api/community-streams/:id/withdraw', async (request, reply) => {
      try {
        return reply.send({ stream: await withdrawCommunityStream(request.user, request.params.id) })
      } catch (e) {
        return fail(reply, e)
      }
    })
  })

  app.register(async (r) => {
    r.addHook('preHandler', authenticate)
    r.addHook('preHandler', requireAdmin)
    r.addHook('onSend', async (_request, reply, payload) => {
      reply.header('Cache-Control', 'private, no-store')
      return payload
    })
    r.get('/api/admin/community-streams', async () => ({ queue: await reviewQueue() }))
    r.post<{ Params: { id: string }; Body: { action?: unknown; note?: unknown } }>('/api/admin/community-streams/:id/review', async (request, reply) => {
      try {
        return reply.send({ stream: await reviewCommunityStream(request.user, request.params.id, request.body?.action, request.body?.note) })
      } catch (e) {
        return fail(reply, e)
      }
    })
  })
}
