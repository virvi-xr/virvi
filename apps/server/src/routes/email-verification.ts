import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { authenticate } from '../middleware/auth.js'
import { CREDENTIAL_RATE_LIMIT } from '../auth/credential-rate-limit.js'
import { EmailVerifyError, emailStatus, resendVerification, verifyEmailToken } from '../auth/email-verification.js'

/** Account-only session guard: email verification state and resends are never allowed for API keys, passes, or linked-service tokens. */
async function requireAccountSession(request: FastifyRequest, reply: FastifyReply) {
  const u = request.user as { id?: string; guest?: boolean; kind?: string; viaApiKey?: boolean; readOnlyKey?: boolean; via?: string }
  if (!u?.id || u.guest || u.kind === 'scene' || u.viaApiKey || u.readOnlyKey || u.via) {
    return reply.status(403).send({ error: 'Forbidden' })
  }
}

/** Email verification (LIV-161): open a link, see the status, send another link. */
export default async function emailVerificationRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  const fail = (reply: FastifyReply, err: unknown) => {
    if (!(err instanceof EmailVerifyError)) throw err
    if (err.retryAfterSec) reply.header('retry-after', String(err.retryAfterSec))
    return reply.status(err.status).send({ error: err.code, message: err.message, ...(err.retryAfterSec ? { retryAfterSec: err.retryAfterSec } : {}) })
  }

  // The token is the auth: the link was mailed to the address
  app.post<{ Body: { token?: unknown } }>('/api/auth/verify-email', { config: { rateLimit: CREDENTIAL_RATE_LIMIT } }, async (request, reply) => {
    try {
      return reply.send({ verified: true, ...(await verifyEmailToken(request.body?.token)) })
    } catch (err) {
      return fail(reply, err)
    }
  })

  app.get('/api/auth/email', { preHandler: [authenticate, requireAccountSession] }, async (request) => emailStatus(request.user.id))

  app.post('/api/auth/email/resend', { preHandler: [authenticate, requireAccountSession], config: { rateLimit: CREDENTIAL_RATE_LIMIT } }, async (request, reply) => {
    try {
      return reply.send(await resendVerification(request.user.id))
    } catch (err) {
      return fail(reply, err)
    }
  })
}
