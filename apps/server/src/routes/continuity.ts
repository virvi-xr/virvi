import type { FastifyInstance } from 'fastify'
import { authenticate } from '../middleware/auth.js'
import { requireAdmin } from '../auth/admin.js'
import { validateContinuitySettingsPatch } from '../continuity/evaluate.js'
import {
  getAdminContinuityStatus,
  getPublicContinuityStatus,
  recordAdminCheckIn,
  sendAdminTestReminder,
  updateContinuitySettings,
  type PublicContinuityStatus,
} from '../continuity/watchdog.js'

const PUBLIC_CACHE_MS = 30_000

/**
 * Operator Continuity Check-in ("dead man's switch") routes:
 * - Public GET /api/continuity/status (cached 30s, no auth, no admin PII)
 * - Admin GET /api/admin/continuity, POST /api/admin/continuity/check-in,
 *   PATCH /api/admin/continuity/settings, POST /api/admin/continuity/test-reminder
 */
export default async function continuityRoutes(app: FastifyInstance) {
  let cached: { at: number; body: PublicContinuityStatus } | null = null

  app.get(
    '/api/continuity/status',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (_request, reply) => {
      if (!cached || Date.now() - cached.at > PUBLIC_CACHE_MS) {
        cached = { at: Date.now(), body: await getPublicContinuityStatus() }
      }
      reply.header('Cache-Control', 'public, max-age=30')
      return reply.send(cached.body)
    },
  )

  await app.register(async (admin) => {
    admin.addHook('preHandler', authenticate)
    admin.addHook('preHandler', requireAdmin)
    admin.addHook('onSend', async (_request, reply, payload) => {
      reply.header('Cache-Control', 'private, no-store')
      return payload
    })

    admin.get('/api/admin/continuity', async (_request, reply) => {
      return reply.send(await getAdminContinuityStatus())
    })

    admin.post<{ Body: { note?: unknown } }>('/api/admin/continuity/check-in', async (request, reply) => {
      const note = typeof request.body?.note === 'string' ? request.body.note : null
      const status = await recordAdminCheckIn({
        userId: request.user.id,
        method: 'manual',
        note,
      })
      cached = null
      return reply.send(status)
    })

    admin.patch<{ Body: Record<string, unknown> }>('/api/admin/continuity/settings', async (request, reply) => {
      const current = await getAdminContinuityStatus()
      const check = validateContinuitySettingsPatch(request.body ?? {}, {
        enabled: current.enabled,
        reminderDays: current.reminderDays,
        warningDays: current.warningDays,
      })
      if (!check.ok) {
        return reply.status(400).send({ error: 'bad_input', message: check.error })
      }
      const status = await updateContinuitySettings(check.next)
      cached = null
      return reply.send(status)
    })

    admin.post('/api/admin/continuity/test-reminder', async (request, reply) => {
      const result = await sendAdminTestReminder(request.user.id)
      return reply.send(result)
    })
  })
}
