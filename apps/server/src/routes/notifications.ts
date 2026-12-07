import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { authenticate } from '../middleware/auth.js'
import { isUuid } from '../auth/scene-from.js'
import { isTrialUser } from '../studio/quota.js'
import { isNotificationGroup } from '@virvixr/shared'
import { listNotifications, markAllRead, markRead, notificationSettingsOf, setNotificationGroup, unreadCount } from '../notifications/notifications.js'

/** User-session guard: personal inbox & notification preferences are never accessible via API keys, scene passes, or linked-service tokens. */
async function requireUserSession(request: FastifyRequest, reply: FastifyReply) {
  const u = request.user as { id?: string; guest?: boolean; kind?: string; viaApiKey?: boolean; readOnlyKey?: boolean; via?: string }
  if (!u?.id || u.guest || u.kind === 'scene' || u.viaApiKey || u.readOnlyKey || u.via) {
    return reply.status(403).send({ error: 'Forbidden' })
  }
}

/** The bell: a user's own notifications. A trial has none: its list is empty and its count 0. */
export default async function notificationRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  const trial = { preHandler: [authenticate, requireUserSession], config: { trial: true as const } }
  const account = { preHandler: [authenticate, requireUserSession] }

  app.get('/api/notifications', trial, async (request, reply) => {
    const q = request.query as { before?: string; limit?: string }
    let before: Date | null = null
    if (q.before !== undefined) {
      before = new Date(q.before)
      if (Number.isNaN(before.getTime())) return reply.status(400).send({ error: 'before must be a date' })
    }
    const limit = q.limit === undefined ? 20 : Number(q.limit)
    if (!Number.isInteger(limit) || limit < 1) return reply.status(400).send({ error: 'limit must be a positive number' })
    if (await isTrialUser(request.user.id)) return { items: [], more: false }
    return listNotifications(request.user.id, before, Math.min(limit, 100), new Date())
  })

  app.get('/api/notifications/unread-count', trial, async (request) => {
    if (await isTrialUser(request.user.id)) return { count: 0 }
    return { count: await unreadCount(request.user.id) }
  })

  app.post('/api/notifications/read-all', account, async (request, reply) => {
    await markAllRead(request.user.id, new Date())
    return reply.status(204).send()
  })

  app.post('/api/notifications/:id/read', account, async (request, reply) => {
    const { id } = request.params as { id: string }
    if (!isUuid(id) || !await markRead(request.user.id, id, new Date())) return reply.status(404).send({ error: 'notification_not_found' })
    return reply.status(204).send()
  })

  // LIV-30: which notice groups reach the bell; invitations and moderation notices are always on
  app.get('/api/notifications/settings', account, async (request) => notificationSettingsOf(request.user.id))

  app.put('/api/notifications/settings', account, async (request, reply) => {
    const body = (request.body ?? {}) as { group?: unknown; on?: unknown }
    if (!isNotificationGroup(body.group) || typeof body.on !== 'boolean') return reply.status(400).send({ error: 'bad_setting', message: 'Send a group and on (true or false).' })
    return setNotificationGroup(request.user.id, body.group, body.on)
  })
}
