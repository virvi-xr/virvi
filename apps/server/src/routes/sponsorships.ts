import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { isAdminRequest } from '../auth/admin.js'
import { authenticate } from '../middleware/auth.js'
import {
  SponsorshipError,
  createSponsorshipApplication,
  listPublicSponsorshipPitches,
  listSponsorshipsForUser,
  publishSponsorship,
  reviewSponsorshipApplication,
  updateSponsorshipAsApplicant,
} from '../sponsorships/service.js'

const PUBLIC_RATE_LIMIT = { max: 60, timeWindow: '1 minute' }

/**
 * Creator Project Sponsorship routes (LIV-168 + opt-in public pitch board for future philanthropists).
 */
export default async function sponsorshipsRoutes(app: FastifyInstance) {
  const requireFullAccount = async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('Cache-Control', 'private, no-store')
    const u = request.user
    if (u.kind !== 'account' || u.trial || u.guest || u.via || u.viaApiKey || u.readOnlyKey) {
      return reply.status(403).send({
        error: 'account_required',
        message: 'Sign in with a full Virvi account to apply for or manage project sponsorships.',
      })
    }
  }

  const requireAdmin = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await isAdminRequest(request))) {
      return reply.status(403).send({
        error: 'admin_only',
        message: 'Sponsor review actions are currently restricted to Virvi admins.',
      })
    }
  }

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof SponsorshipError) {
      return reply.status(err.statusCode).send({ error: err.code, message: err.message })
    }
    throw err
  }

  // Public opt-in pitches board (no auth required; future community philanthropists can browse)
  app.get('/api/sponsorships/public', { config: { rateLimit: PUBLIC_RATE_LIMIT } }, async (_request, reply) => {
    return reply.send({ pitches: await listPublicSponsorshipPitches() })
  })

  // Authenticated overview: my applications, public pitches, my Studio designs, and (for admins) review queue
  app.get('/api/sponsorships', { preHandler: [authenticate, requireFullAccount] }, async (request, reply) => {
    try {
      return reply.send(await listSponsorshipsForUser(request.user.id, await isAdminRequest(request)))
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Submit a new project sponsorship application
  app.post(
    '/api/sponsorships',
    { preHandler: [authenticate, requireFullAccount], config: { rateLimit: { max: 10, timeWindow: '1 hour' } } },
    async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>
      const sponsorship = await createSponsorshipApplication(request.user.id, body)
      return reply.status(201).send({ sponsorship })
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Applicant updates: toggle public pitch, link Studio design, accept terms, mark ready to publish, or withdraw
  app.patch<{ Params: { id: string } }>(
    '/api/sponsorships/:id',
    { preHandler: [authenticate, requireFullAccount], config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      try {
        const body = (request.body ?? {}) as Record<string, unknown>
        const sponsorship = await updateSponsorshipAsApplicant(request.user.id, request.params.id, body)
        return reply.send({ sponsorship })
      } catch (err) {
        return fail(reply, err)
      }
    },
  )

  // Admin / Sponsor review: move to in_review, decline, or approve (granting Studio prompts & finalizations idempotently)
  app.post<{ Params: { id: string } }>(
    '/api/sponsorships/:id/review',
    { preHandler: [authenticate, requireFullAccount, requireAdmin] },
    async (request, reply) => {
      try {
        const body = (request.body ?? {}) as Record<string, unknown>
        const sponsorship = await reviewSponsorshipApplication(request.user.id, request.params.id, body)
        return reply.send({ sponsorship })
      } catch (err) {
        return fail(reply, err)
      }
    },
  )

  // Admin / Sponsor publication recording: link Waterfall/Split contract + Decentraland collection & tx hashes
  app.post<{ Params: { id: string } }>(
    '/api/sponsorships/:id/publish',
    { preHandler: [authenticate, requireFullAccount, requireAdmin] },
    async (request, reply) => {
      try {
        const body = (request.body ?? {}) as Record<string, unknown>
        const sponsorship = await publishSponsorship(request.user.id, request.params.id, body)
        return reply.send({ sponsorship })
      } catch (err) {
        return fail(reply, err)
      }
    },
  )
}
