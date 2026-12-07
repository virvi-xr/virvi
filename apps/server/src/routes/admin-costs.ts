import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { authenticate } from '../middleware/auth.js'
import { requireAdmin } from '../auth/admin.js'
import {
  AdminCostError,
  createAdminCostEntry,
  deleteAdminCostEntry,
  getAdminMonthlyCostsReport,
  renderAdminCostsCsv,
  updateAdminCostEntry,
} from '../admin/costs.js'

/**
 * Admin Monthly Costs & P&L routes (`/api/admin/costs/*`).
 * Interactive admin session only (blocks API keys, trials, guests, and in-world passes).
 */
export default async function adminCostsRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  const requireInteractiveAdmin = async (request: FastifyRequest, reply: FastifyReply) => {
    const u = request.user
    if (!u || u.kind !== 'account' || u.trial || u.guest || u.via || u.viaApiKey || u.readOnlyKey) {
      return reply.status(403).send({
        error: 'admin_session_required',
        message: 'Cost tracking requires an interactive admin account session.',
      })
    }
  }

  const adminPre = { preHandler: [authenticate, requireInteractiveAdmin, requireAdmin] }
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof AdminCostError) {
      return reply.status(err.statusCode).send({ error: err.code, message: err.message })
    }
    throw err
  }

  app.get<{ Querystring: { month?: string; live?: string } }>('/api/admin/costs', adminPre, async (request, reply) => {
    try {
      const includeLive = request.query?.live === '1' || request.query?.live === 'true'
      return reply.send(await getAdminMonthlyCostsReport(request.query?.month, { includeLive }))
    } catch (err) {
      return fail(reply, err)
    }
  })

  app.get<{ Querystring: { month?: string } }>('/api/admin/costs/export.csv', adminPre, async (request, reply) => {
    try {
      const report = await getAdminMonthlyCostsReport(request.query?.month, { includeLive: false })
      const csv = renderAdminCostsCsv(report)
      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Cache-Control', 'private, no-store')
        .header('Content-Disposition', `attachment; filename="virvi-costs-${report.month}.csv"`)
        .send(csv)
    } catch (err) {
      return fail(reply, err)
    }
  })

  app.post('/api/admin/costs/entries', adminPre, async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>
      const entry = await createAdminCostEntry(request.user.id, body)
      return reply.status(201).send({ entry })
    } catch (err) {
      return fail(reply, err)
    }
  })

  app.patch<{ Params: { id: string } }>('/api/admin/costs/entries/:id', adminPre, async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>
      const entry = await updateAdminCostEntry(request.params.id, body)
      return reply.send({ entry })
    } catch (err) {
      return fail(reply, err)
    }
  })

  app.delete<{ Params: { id: string } }>('/api/admin/costs/entries/:id', adminPre, async (request, reply) => {
    try {
      await deleteAdminCostEntry(request.params.id)
      return reply.status(204).send()
    } catch (err) {
      return fail(reply, err)
    }
  })
}
