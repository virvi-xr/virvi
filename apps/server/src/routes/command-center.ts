/**
 * Command Center Routes — Multi-world status and cross-world actions.
 *
 * GET   /api/command-center/:eventId/status   — Get current status for all worlds in event
 * POST  /api/command-center/:eventId/broadcast — Send an action to all worlds in event
 */

import { FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { events, eventSceneLinks } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { isAdminRequest } from '../auth/admin.js'
import { isUuid } from '../auth/scene-from.js'
import { dispatchCrossWorldAction, eventWorldsStatus } from '../realtime/cross-world.js'
import { getSceneAccess, isFullAccess } from '../auth/permissions.js'
import { actorFromClaims, type Actor } from '../auth/actor.js'

/** The scenes of `sceneIds` the actor fully controls; an event's links alone never grant a fan-out. */
export async function accessibleSceneIds(actor: Actor, sceneIds: string[]): Promise<string[]> {
  const checks = await Promise.all(sceneIds.map(async (id) => isFullAccess(await getSceneAccess(actor, id))))
  return sceneIds.filter((_, i) => checks[i])
}

/** The scenes of `sceneIds` the actor can view; an event's links alone never disclose another user's scene. */
export async function viewableSceneIds(actor: Actor, sceneIds: string[]): Promise<string[]> {
  const checks = await Promise.all(sceneIds.map(async (id) => {
    const { level } = await getSceneAccess(actor, id)
    return level === 'admin' || level === 'owner' || level === 'cohost' || level === 'editor' || level === 'viewer'
  }))
  return sceneIds.filter((_, i) => checks[i])
}

const MAX_TARGET_SCENES = 200

export default async function commandCenterRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  // ── Event Status ──────────────────────────────────────────────────────
  app.get(
    '/api/command-center/:eventId/status',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const { eventId } = request.params as { eventId: string }
      if (!isUuid(eventId)) {
        return reply.status(404).send({ error: 'Event not found' })
      }

      const event = await db.query.events.findFirst({
        where: eq(events.id, eventId),
      })

      if (!event) {
        return reply.status(404).send({ error: 'Event not found' })
      }
      const isAdmin = await isAdminRequest(request)
      if (event.ownerId !== request.user.id && !isAdmin) {
        return reply.status(404).send({ error: 'Event not found' })
      }

      const links = await db
        .select({ sceneId: eventSceneLinks.sceneId })
        .from(eventSceneLinks)
        .where(eq(eventSceneLinks.eventId, eventId))
      const actor = actorFromClaims(request.user)
      const effectiveActor: Actor = isAdmin ? actor : actor.role === 'admin' ? { ...actor, role: 'viewer' } : actor
      const allowedSceneIds = await viewableSceneIds(effectiveActor, links.map((l) => l.sceneId))

      const { worlds, aggregate } = await eventWorldsStatus(eventId, allowedSceneIds)

      return reply.header('Cache-Control', 'private, no-store').send({
        event: {
          id: event.id,
          name: event.name,
          startTime: event.startTime,
          endTime: event.endTime,
        },
        worlds,
        aggregate,
      })
    },
  )

  // ── Cross-World Broadcast ─────────────────────────────────────────────
  app.post(
    '/api/command-center/:eventId/broadcast',
    { preHandler: [authenticate], config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { eventId } = request.params as { eventId: string }
      if (!isUuid(eventId)) {
        return reply.status(404).send({ error: 'Event not found' })
      }
      const body = (request.body ?? {}) as {
        action?: unknown
        targetScenes?: unknown
      }

      if (!body.action || typeof body.action !== 'object' || Array.isArray(body.action)) {
        return reply.status(400).send({ error: 'Missing required field: action' })
      }
      if (
        body.targetScenes !== undefined &&
        body.targetScenes !== 'all' &&
        (
          !Array.isArray(body.targetScenes) ||
          body.targetScenes.length > MAX_TARGET_SCENES ||
          !body.targetScenes.every((s) => typeof s === 'string' && s.length > 0 && s.length <= 128)
        )
      ) {
        return reply.status(400).send({ error: `targetScenes must be "all" or an array of up to ${MAX_TARGET_SCENES} scene IDs` })
      }

      const event = await db.query.events.findFirst({
        where: eq(events.id, eventId),
      })

      if (!event) {
        return reply.status(404).send({ error: 'Event not found' })
      }

      // Verify user owns the event
      const isAdmin = await isAdminRequest(request)
      if (event.ownerId !== request.user.id && !isAdmin) {
        return reply.status(403).send({ error: 'Forbidden' })
      }

      // Get all scenes linked to event
      const links = await db
        .select({ sceneId: eventSceneLinks.sceneId })
        .from(eventSceneLinks)
        .where(eq(eventSceneLinks.eventId, eventId))

      const actor = actorFromClaims(request.user)
      const effectiveActor: Actor = isAdmin ? actor : actor.role === 'admin' ? { ...actor, role: 'viewer' } : actor
      let sceneIds = await accessibleSceneIds(effectiveActor, links.map((l) => l.sceneId))

      // Filter to specific scenes if requested
      if (Array.isArray(body.targetScenes)) {
        sceneIds = sceneIds.filter((id) => (body.targetScenes as string[]).includes(id))
      }

      // Fan out to live Colyseus scene rooms (DCL/Hyperfy/AR) AND HTTP callbacks (Second Life)
      const { appliedScenes } = await dispatchCrossWorldAction(eventId, sceneIds, body.action as Record<string, unknown>)

      return reply.header('Cache-Control', 'private, no-store').send({
        dispatched: sceneIds.length,
        sceneIds,
        appliedScenes,
      })
    },
  )
}
