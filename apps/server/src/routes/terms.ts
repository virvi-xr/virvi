import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { TERMS_VERSION } from '@virvixr/shared'
import { authenticate } from '../middleware/auth.js'
import { StaleTermsError, acceptTerms, termsStatus } from '../auth/terms.js'

/** Terms of Service status and acceptance require a real interactive account session (never API keys or linked-service passes). */
async function requireAccountSession(request: FastifyRequest, reply: FastifyReply) {
  const u = request.user
  if (u.kind !== 'account' || u.guest || u.trial || u.viaApiKey || u.readOnlyKey || u.via) {
    return reply.status(403).send({ error: 'Forbidden' })
  }
}

/** The Terms of Service agreement: has this account agreed to the version in force, and agree to it. */
export default async function termsRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  app.get('/api/auth/terms', { preHandler: [authenticate, requireAccountSession] }, async (request) => termsStatus(request.user.id))

  app.post<{ Body: { version?: unknown } }>('/api/auth/terms', { preHandler: [authenticate, requireAccountSession], config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
    try {
      await acceptTerms(request.user.id, request.body?.version, 'prompt')
    } catch (err) {
      if (!(err instanceof StaleTermsError)) throw err
      return reply.status(409).send({ error: 'stale_terms', message: err.message, version: TERMS_VERSION })
    }
    return reply.send(await termsStatus(request.user.id))
  })
}
