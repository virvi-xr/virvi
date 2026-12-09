import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { authenticate, type AuthUser } from '../middleware/auth.js'
import { isAdminRequest, isVirviAdmin } from '../auth/admin.js'
import { freshSuspensions, isSuspended } from '../auth/suspensions.js'
import {
  createCustomPlatform,
  deletePlatform,
  listPlatforms,
  PlatformError,
  updatePlatform,
} from '../events/platforms.js'
import { clearPublicEventsCache } from './public-events.js'

function isInteractiveAccount(u: (AuthUser & { refresh?: boolean }) | undefined): u is AuthUser {
  return Boolean(
    u &&
      u.id &&
      !u.refresh &&
      u.kind === 'account' &&
      !u.guest &&
      !u.trial &&
      !u.via &&
      !u.viaApiKey &&
      !u.readOnlyKey,
  )
}

async function requireInteractiveAccount(request: FastifyRequest, reply: FastifyReply) {
  await authenticate(request, reply)
  if (reply.sent) return
  if (!isInteractiveAccount(request.user)) {
    return reply.status(403).send({
      error: 'account_session_required',
      message: 'Managing event platforms requires a signed-in Virvi account session.',
    })
  }
}

function handlePlatformError(reply: FastifyReply, err: unknown) {
  if (err instanceof PlatformError) {
    return reply.status(err.status).send({ error: err.code, message: err.message })
  }
  throw err
}

export default async function platformRoutes(app: FastifyInstance) {
  // Publicly readable catalog of verified worlds; when authenticated, also includes the caller's custom worlds.
  app.get<{ Querystring: { includeUnverified?: string } }>(
    '/api/platforms',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (request, reply) => {
      let userId: string | null = null
      let includeUnverified = false

      if (request.headers.authorization) {
        try {
          const decoded = await request.jwtVerify<AuthUser & { refresh?: boolean }>()
          if (isInteractiveAccount(decoded)) {
            await freshSuspensions()
            if (!isSuspended(decoded.id)) {
              userId = decoded.id
              if (request.query.includeUnverified === '1' || request.query.includeUnverified === 'true') {
                includeUnverified = await isVirviAdmin(decoded.id)
              }
            }
          }
        } catch {
          // Treat invalid/expired token on public catalog GET as anonymous
        }
      }

      if (userId) {
        reply.header('Cache-Control', 'private, no-store')
      } else {
        reply.header('Cache-Control', 'public, max-age=300')
      }

      const platforms = await listPlatforms({ userId, includeUnverified })
      return reply.send({ platforms })
    },
  )

  // Authenticated: any organizer or metaverse operator can submit a new world/metaverse.
  app.post<{
    Body: {
      name?: unknown
      homepageUrl?: unknown
      category?: unknown
      iconUrl?: unknown
      accentColor?: unknown
      joinUrlTemplate?: unknown
      joinHint?: unknown
    }
  }>(
    '/api/platforms',
    {
      preHandler: [requireInteractiveAccount],
      config: { rateLimit: { max: 10, timeWindow: '1 hour' } },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      const isAdmin = await isAdminRequest(request)
      try {
        const platform = await createCustomPlatform(request.user.id, request.body ?? {}, isAdmin)
        clearPublicEventsCache()
        return reply.status(201).send({ platform })
      } catch (err) {
        return handlePlatformError(reply, err)
      }
    },
  )

  // Admin: approve/verify or edit a submitted world so it appears in the global catalog for everyone.
  app.patch<{
    Params: { id: string }
    Body: {
      name?: unknown
      category?: unknown
      homepageUrl?: unknown
      accentColor?: unknown
      joinHint?: unknown
      verified?: unknown
    }
  }>(
    '/api/platforms/:id',
    { preHandler: [requireInteractiveAccount] },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      if (!(await isAdminRequest(request))) {
        return reply.status(403).send({ error: 'forbidden', message: 'Only Virvi admins can verify or edit global platforms.' })
      }
      try {
        const platform = await updatePlatform(request.params.id, request.body ?? {})
        clearPublicEventsCache()
        return reply.send({ platform })
      } catch (err) {
        return handlePlatformError(reply, err)
      }
    },
  )

  app.delete<{ Params: { id: string } }>(
    '/api/platforms/:id',
    { preHandler: [requireInteractiveAccount] },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      const isAdmin = await isAdminRequest(request)
      try {
        await deletePlatform(request.params.id, { id: request.user.id, isAdmin })
        clearPublicEventsCache()
        return reply.status(204).send()
      } catch (err) {
        return handlePlatformError(reply, err)
      }
    },
  )
}
