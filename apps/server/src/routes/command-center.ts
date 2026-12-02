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
import { dispatchCrossWorldAction, eventWorldsStatus } from '../realtime/cross-world.js'
import { getSceneAccess, isFullAccess } from '../auth/permissions.js'
import { actorFromClaims, type Actor } from '../auth/actor.js'

/** The scenes of `sceneIds` the actor fully controls; an event's links alone never grant a fan-out. */
export async function accessibleSceneIds(actor: Actor, sceneIds: string[]): Promise<string[]> {
  const checks = await Promise.all(sceneIds.map(async (id) => isFullAccess(await getSceneAccess(actor, id))))
  return sceneIds.filter((_, i) => checks[i])
}

export default async function commandCenterRoutes(app: FastifyInstance) {
  // ── Event Status ──────────────────────────────────────────────────────
  app.get(
    '/api/command-center/:eventId/status',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const { eventId } = request.params as { eventId: string }

      const event = await db.query.events.findFirst({
        where: eq(events.id, eventId),
      })

      if (!event) {
        return reply.status(404).send({ error: 'Event not found' })
      }
      if (event.ownerId !== request.user.id && request.user.role !== 'admin') {
        return reply.status(404).send({ error: 'Event not found' })
      }

      const { worlds, aggregate } = await eventWorldsStatus(eventId)

      return reply.send({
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
    { preHandler: [authenticate] },
    async (request, reply) => {
      const { eventId } = request.params as { eventId: string }
      const body = request.body as {
        action: Record<string, unknown>
        targetScenes?: string[] | 'all'
      }

      if (!body.action) {
        return reply.status(400).send({ error: 'Missing required field: action' })
      }

      const event = await db.query.events.findFirst({
        where: eq(events.id, eventId),
      })

      if (!event) {
        return reply.status(404).send({ error: 'Event not found' })
      }

      // Verify user owns the event
      if (event.ownerId !== request.user.id && request.user.role !== 'admin') {
        return reply.status(403).send({ error: 'Forbidden' })
      }

      // Get all scenes linked to event
      const links = await db
        .select({ sceneId: eventSceneLinks.sceneId })
        .from(eventSceneLinks)
        .where(eq(eventSceneLinks.eventId, eventId))

      let sceneIds = await accessibleSceneIds(actorFromClaims(request.user), links.map((l) => l.sceneId))

      // Filter to specific scenes if requested
      if (body.targetScenes && body.targetScenes !== 'all') {
        sceneIds = sceneIds.filter((id) => (body.targetScenes as string[]).includes(id))
      }

      // Fan out to live Colyseus scene rooms (DCL/Hyperfy/AR) AND HTTP callbacks (Second Life)
      const { appliedScenes } = await dispatchCrossWorldAction(eventId, sceneIds, body.action)

      return reply.send({
        dispatched: sceneIds.length,
        sceneIds,
        appliedScenes,
      })
    },
  )
}
