import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { authenticate } from '../middleware/auth.js'
import { requireAdmin } from '../auth/admin.js'
import {
  ContentReportError,
  createContentReport,
  hashReporterIp,
  isContentReportDecision,
  listOpenContentReports,
  resolveContentReport,
} from '../moderation/content-reports.js'

function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof ContentReportError) {
    return reply.status(err.status).send({ error: err.code, message: err.message })
  }
  throw err
}

function reporterIdentity(request: FastifyRequest): { reporterId: string | null; reporterKey: string } {
  const userId = request.user && !request.user.guest && !request.user.trial && request.user.id ? request.user.id : null
  return {
    reporterId: userId,
    reporterKey: userId ? `user:${userId}` : hashReporterIp(request.ip),
  }
}

async function tryOptionalAuth(request: FastifyRequest): Promise<void> {
  if (!request.headers.authorization) return
  try {
    await request.jwtVerify()
  } catch {
    // Anonymous / expired visitor report falls back safely to IP hash
  }
}

/**
 * Unified content reporting routes for scenes & ads + admin moderation queue (LIV-34).
 */
export default async function contentReportRoutes(app: FastifyInstance) {
  const reportConfig = {
    preHandler: [tryOptionalAuth],
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
  }

  app.post<{ Params: { id: string }; Body: { reason?: unknown; details?: unknown } }>(
    '/api/scenes/:id/report',
    reportConfig,
    async (request, reply) => {
      try {
        const { reporterId, reporterKey } = reporterIdentity(request)
        const res = await createContentReport({
          targetType: 'scene',
          targetId: request.params.id,
          reporterId,
          reporterKey,
          reason: request.body?.reason,
          details: request.body?.details,
        })
        return reply.status(res.duplicate ? 200 : 201).send({ reported: true, duplicate: res.duplicate, id: res.report?.id })
      } catch (err) {
        return fail(reply, err)
      }
    },
  )

  app.post<{ Params: { id: string }; Body: { reason?: unknown; details?: unknown } }>(
    '/api/ads/:id/report',
    reportConfig,
    async (request, reply) => {
      try {
        const { reporterId, reporterKey } = reporterIdentity(request)
        const res = await createContentReport({
          targetType: 'ad',
          targetId: request.params.id,
          reporterId,
          reporterKey,
          reason: request.body?.reason,
          details: request.body?.details,
        })
        return reply.status(res.duplicate ? 200 : 201).send({ reported: true, duplicate: res.duplicate, id: res.report?.id })
      } catch (err) {
        return fail(reply, err)
      }
    },
  )

  await app.register(async (admin) => {
    admin.addHook('preHandler', authenticate)
    admin.addHook('preHandler', requireAdmin)
    admin.addHook('onSend', async (_request, reply, payload) => {
      reply.header('Cache-Control', 'private, no-store')
      return payload
    })

    admin.get('/api/admin/content-reports', async (_request, reply) => {
      return reply.send({ reports: await listOpenContentReports() })
    })

    admin.post<{ Params: { id: string }; Body: { decision?: unknown; note?: unknown } }>(
      '/api/admin/content-reports/:id/resolve',
      async (request, reply) => {
        try {
          if (!isContentReportDecision(request.body?.decision)) {
            return reply.status(400).send({
              error: 'invalid_decision',
              message: 'Decision must be dismiss, hide, remove, or warn.',
            })
          }
          const note = typeof request.body?.note === 'string' ? request.body.note : null
          const report = await resolveContentReport(request.params.id, request.body.decision, note, request.user.id)
          return reply.send({ report })
        } catch (err) {
          return fail(reply, err)
        }
      },
    )
  })
}
