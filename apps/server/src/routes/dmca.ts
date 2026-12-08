import type { FastifyInstance, FastifyReply } from 'fastify'
import { authenticate } from '../middleware/auth.js'
import { requireAdmin } from '../auth/admin.js'
import {
  DmcaError,
  decideDmcaCounterNotice,
  decideDmcaNotice,
  dmcaPolicyInfo,
  listDmcaQueue,
  myDmcaNotices,
  submitDmcaCounterNotice,
  submitDmcaNotice,
} from '../moderation/dmca.js'

/**
 * IP & DMCA Takedown routes (LIV-35):
 * - Public: GET /api/dmca/policy, POST /api/dmca/notices
 * - Signed-in account: GET /api/me/dmca-notices, POST /api/dmca/counter-notices
 * - Site admin moderation queue: GET /api/admin/dmca + uphold/dismiss/forward/restore/reject actions.
 */
export default async function dmcaRoutes(app: FastifyInstance) {
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof DmcaError) return reply.status(err.status).send({ error: err.code, message: err.message })
    throw err
  }

  const requireAccountSession = async (request: { user?: { id?: string; kind?: string; guest?: boolean; trial?: boolean; viaApiKey?: boolean; readOnlyKey?: boolean; via?: string } }, reply: FastifyReply) => {
    const u = request.user
    if (!u?.id || u.kind !== 'account' || u.guest || u.trial || u.viaApiKey || u.readOnlyKey || u.via) {
      return reply.status(403).send({ error: 'Forbidden', message: 'Sign in with your Virvi account.' })
    }
  }

  const admin = { preHandler: [authenticate, requireAdmin] }
  const account = { preHandler: [authenticate, requireAccountSession] }

  // Public DMCA policy & designated agent metadata
  app.get('/api/dmca/policy', async (_request, reply) => {
    reply.header('Cache-Control', 'public, max-age=300')
    return reply.send({ policy: dmcaPolicyInfo() })
  })

  // Public 17 U.S.C. § 512(c)(3) takedown notice submission
  app.post('/api/dmca/notices', { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    try {
      const notice = await submitDmcaNotice((request.body ?? {}) as Record<string, unknown>, request.ip)
      return reply.status(201).send({ notice })
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Signed-in user's own DMCA notices & strike count
  app.get('/api/me/dmca-notices', account, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    return reply.send(await myDmcaNotices(request.user.id))
  })

  // Signed-in user counter-notice submission (17 U.S.C. § 512(g)(3))
  app.post('/api/dmca/counter-notices', { ...account, config: { rateLimit: { max: 5, timeWindow: '1 hour' } } }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    try {
      const counterNotice = await submitDmcaCounterNotice((request.body ?? {}) as Record<string, unknown>, request.user.id)
      return reply.status(201).send({ counterNotice })
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Admin moderation queue for DMCA notices & counter-notices
  app.get('/api/admin/dmca', admin, async (_request, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    return reply.send(await listDmcaQueue())
  })

  for (const decision of ['upheld', 'dismissed'] as const) {
    app.post<{ Params: { id: string } }>(
      `/api/admin/dmca/notices/:id/${decision === 'upheld' ? 'uphold' : 'dismiss'}`,
      admin,
      async (request, reply) => {
        try {
          const body = (request.body ?? {}) as Record<string, unknown>
          const result = await decideDmcaNotice(
            request.params.id,
            decision,
            {
              targetType: body.targetType,
              targetId: body.targetId,
              targetUserId: body.targetUserId,
              targetUserEmail: body.targetUserEmail,
              adminNotes: body.adminNotes,
            },
            request.user.id,
          )
          return reply.send({
            notice: { id: result.notice.id, caseNumber: result.notice.caseNumber, status: result.notice.status, strikeActive: result.notice.strikeActive },
            activeStrikes: result.activeStrikes,
            autoSuspended: result.autoSuspended,
          })
        } catch (err) {
          return fail(reply, err)
        }
      },
    )
  }

  for (const decision of ['forwarded', 'restored', 'rejected'] as const) {
    const slug = decision === 'forwarded' ? 'forward' : decision === 'restored' ? 'restore' : 'reject'
    app.post<{ Params: { id: string } }>(
      `/api/admin/dmca/counter-notices/:id/${slug}`,
      admin,
      async (request, reply) => {
        try {
          const body = (request.body ?? {}) as Record<string, unknown>
          const result = await decideDmcaCounterNotice(request.params.id, decision, body.adminNotes, request.user.id)
          return reply.send({
            counterNotice: { id: result.updatedCounter.id, status: result.updatedCounter.status },
            notice: { id: result.updatedNotice.id, status: result.updatedNotice.status, strikeActive: result.updatedNotice.strikeActive, restoreEligibleAt: result.updatedNotice.restoreEligibleAt?.toISOString() ?? null },
          })
        } catch (err) {
          return fail(reply, err)
        }
      },
    )
  }
}
