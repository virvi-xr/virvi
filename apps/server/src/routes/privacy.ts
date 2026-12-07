import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { eq } from 'drizzle-orm'
import { DEFAULT_PRIVACY_BUTTON, normalizePrivacyButtonConfig, validatePrivacyButtonConfig } from '@virvixr/shared'
import { db } from '../db/connection.js'
import { users } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { BadPrivacyDecisionError, StalePrivacyError, privacyStatus, recordPrivacyDecision } from '../auth/privacy.js'

/** Legal privacy decisions & account-wide Privacy button defaults require a real account session (never API keys or linked-service passes). */
async function requireAccountSession(request: FastifyRequest, reply: FastifyReply) {
  const u = request.user
  if (u.kind !== 'account' || u.guest || u.trial || u.viaApiKey || u.readOnlyKey || u.via) {
    return reply.status(403).send({ error: 'forbidden', message: 'Account session required.' })
  }
}

/** The dashboard privacy notice (GDPR notice): the account's decision on the notice in force, and making one. */
export default async function privacyRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  app.get('/api/auth/privacy', { preHandler: [authenticate, requireAccountSession] }, async (request) => privacyStatus(request.user.id))

  app.post<{ Body: { decision?: unknown; version?: unknown; via?: unknown } }>('/api/auth/privacy', { preHandler: [authenticate, requireAccountSession], config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
    const via = request.body?.via === 'settings' ? 'settings' : 'prompt'
    try {
      await recordPrivacyDecision(request.user.id, request.body?.decision, request.body?.version, via)
    } catch (err) {
      if (err instanceof BadPrivacyDecisionError) return reply.status(400).send({ error: 'bad_decision', message: err.message })
      if (!(err instanceof StalePrivacyError)) throw err
      return reply.status(400).send({ error: 'stale_version', message: err.message, ...(await privacyStatus(request.user.id)) })
    }
    return reply.send(await privacyStatus(request.user.id))
  })

  // Account-wide default for the in-scene "Privacy" button (visibility, anchor, px/% offset)
  app.get('/api/auth/privacy-button', { preHandler: [authenticate, requireAccountSession] }, async (request, reply) => {
    const row = await db.query.users.findFirst({
      where: eq(users.id, request.user.id),
      columns: { privacyButtonDefault: true },
    })
    const customized = row?.privacyButtonDefault !== null && row?.privacyButtonDefault !== undefined
    return reply.send({
      privacyButton: customized ? normalizePrivacyButtonConfig(row?.privacyButtonDefault) : { ...DEFAULT_PRIVACY_BUTTON },
      customized,
    })
  })

  app.put<{ Body: { privacyButton?: unknown } }>('/api/auth/privacy-button', { preHandler: [authenticate, requireAccountSession] }, async (request, reply) => {
    if (request.user.kind !== 'account' || request.user.guest || request.user.viaApiKey || request.user.readOnlyKey || request.user.via) {
      return reply.status(403).send({ error: 'forbidden', message: 'Account session required to update Privacy button default.' })
    }
    const raw = request.body?.privacyButton
    let next: ReturnType<typeof validatePrivacyButtonConfig> | null = null
    if (raw === null) {
      next = null
    } else {
      next = validatePrivacyButtonConfig(raw)
      if (!next) {
        return reply.status(400).send({
          error: 'bad_privacy_button',
          message: 'Invalid Privacy button configuration. Check visibility, position, unit (px or %), and offset limits.',
        })
      }
    }
    await db
      .update(users)
      .set({ privacyButtonDefault: next, updatedAt: new Date() })
      .where(eq(users.id, request.user.id))
    return reply.send({
      privacyButton: next ?? { ...DEFAULT_PRIVACY_BUTTON },
      customized: next !== null,
    })
  })
}
