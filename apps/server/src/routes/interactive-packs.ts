/**
 * Interactive Scene Packs ("Kits") Catalog & Per-Scene Installation Routes (LIV-304).
 *
 *   GET    /api/interactive-packs                    — Public catalog of available interactive scene packs
 *   GET    /api/scenes/:sceneId/packs                — List interactive packs installed on a scene preset
 *   POST   /api/scenes/:sceneId/packs                — Install a pack variant onto a scene preset
 *   PATCH  /api/scenes/:sceneId/packs/:elementId     — Update installed pack name, enabled, placement, or config
 *   DELETE /api/scenes/:sceneId/packs/:elementId     — Remove an installed interactive pack cleanly
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { and, asc, eq, inArray } from 'drizzle-orm'
import {
  getInteractivePack,
  getInteractivePackVariant,
  INTERACTIVE_SCENE_PACKS,
  isInteractivePackElementProperties,
  sanitizeInteractivePackConfig,
  type InteractivePackElementProperties,
} from '@virvixr/shared'
import { db } from '../db/connection.js'
import { sceneElementInstances, sceneElements, scenePresets, scenes } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { actorFromClaims } from '../auth/actor.js'
import { getSceneAccess, hasScope } from '../auth/permissions.js'
import { isUuid } from '../auth/scene-from.js'
import { publishVenueEvent } from '../realtime/bus.js'
import { recordSceneActivity } from '../scenes/activity.js'

interface Vec3 {
  x: number
  y: number
  z: number
}

function cleanVec3(raw: unknown, fallback: Vec3): Vec3 {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback
  const r = raw as Record<string, unknown>
  const x = typeof r.x === 'number' && Number.isFinite(r.x) ? r.x : fallback.x
  const y = typeof r.y === 'number' && Number.isFinite(r.y) ? r.y : fallback.y
  const z = typeof r.z === 'number' && Number.isFinite(r.z) ? r.z : fallback.z
  return { x, y, z }
}

async function requireInteractiveAccount(request: FastifyRequest, reply: FastifyReply) {
  await authenticate(request, reply)
  if (reply.sent) return
  const u = request.user
  if (!u?.id || u.kind !== 'account' || u.guest || u.trial || u.via || u.viaApiKey || u.readOnlyKey) {
    return reply.status(403).send({
      error: 'account_session_required',
      message: 'Managing interactive scene packs requires a signed-in Virvi account session.',
    })
  }
}

async function resolveScenePreset(sceneId: string, presetId?: string | null) {
  const [scene] = await db
    .select({ id: scenes.id, activePresetId: scenes.activePresetId, deletedAt: scenes.deletedAt })
    .from(scenes)
    .where(eq(scenes.id, sceneId))
    .limit(1)
  if (!scene || scene.deletedAt) return null

  const targetPresetId = presetId && isUuid(presetId) ? presetId : scene.activePresetId
  if (targetPresetId) {
    const [preset] = await db
      .select({ id: scenePresets.id })
      .from(scenePresets)
      .where(and(eq(scenePresets.id, targetPresetId), eq(scenePresets.sceneId, scene.id)))
      .limit(1)
    if (preset) return { sceneId: scene.id, presetId: preset.id }
  }

  const [fallback] = await db
    .select({ id: scenePresets.id })
    .from(scenePresets)
    .where(eq(scenePresets.sceneId, scene.id))
    .orderBy(asc(scenePresets.createdAt))
    .limit(1)
  return fallback ? { sceneId: scene.id, presetId: fallback.id } : null
}

function serializeInstalledPack(
  row: typeof sceneElements.$inferSelect,
  primaryInstance: typeof sceneElementInstances.$inferSelect | null,
) {
  const props = row.properties as InteractivePackElementProperties
  const pack = getInteractivePack(props.interactivePackId)
  const variant = pack?.variants.find((v) => v.id === props.variantId) ?? null
  return {
    elementId: row.id,
    instanceId: primaryInstance?.id ?? null,
    presetId: row.presetId,
    name: row.name,
    enabled: row.enabled,
    packId: props.interactivePackId,
    packName: pack?.name ?? props.interactivePackId,
    packVersion: props.packVersion ?? pack?.version ?? '1.0.0',
    variantId: props.variantId,
    variantName: variant?.name ?? props.variantId,
    config: props.config ?? {},
    position: (primaryInstance?.position as Vec3 | null) ?? { x: 8, y: 0, z: 8 },
    rotation: (primaryInstance?.rotation as Vec3 | null) ?? { x: 0, y: 0, z: 0 },
    scale: (primaryInstance?.scale as Vec3 | null) ?? { x: 1, y: 1, z: 1 },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export default async function interactivePackRoutes(app: FastifyInstance) {
  // Public catalog of available interactive scene packs
  app.get(
    '/api/interactive-packs',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (_request, reply) => {
      reply.header('Cache-Control', 'public, max-age=300')
      return reply.send({ packs: INTERACTIVE_SCENE_PACKS })
    },
  )

  // List interactive packs installed on a scene's preset
  app.get<{ Params: { sceneId: string }; Querystring: { presetId?: string } }>(
    '/api/scenes/:sceneId/packs',
    { preHandler: [requireInteractiveAccount] },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      const { sceneId } = request.params
      if (!isUuid(sceneId)) return reply.status(404).send({ error: 'scene_not_found' })

      const access = await getSceneAccess(actorFromClaims(request.user), sceneId)
      if (access.level === 'none') return reply.status(404).send({ error: 'scene_not_found' })

      const resolved = await resolveScenePreset(sceneId, request.query.presetId)
      if (!resolved) return reply.status(404).send({ error: 'scene_not_found' })

      const rows = await db
        .select()
        .from(sceneElements)
        .where(and(eq(sceneElements.presetId, resolved.presetId), eq(sceneElements.type, 'custom')))
        .orderBy(asc(sceneElements.createdAt))

      const packRows = rows.filter((row) => isInteractivePackElementProperties(row.properties))
      const elementIds = packRows.map((r) => r.id)
      const instanceRows =
        elementIds.length > 0
          ? await db
              .select()
              .from(sceneElementInstances)
              .where(inArray(sceneElementInstances.elementId, elementIds))
              .orderBy(asc(sceneElementInstances.createdAt))
          : []
      const firstInstanceByElement = new Map<string, typeof sceneElementInstances.$inferSelect>()
      for (const inst of instanceRows) {
        if (!firstInstanceByElement.has(inst.elementId)) firstInstanceByElement.set(inst.elementId, inst)
      }

      const packs = packRows.map((row) => serializeInstalledPack(row, firstInstanceByElement.get(row.id) ?? null))
      return reply.send({ sceneId, presetId: resolved.presetId, packs })
    },
  )

  // Install an interactive pack variant into a scene preset
  app.post<{
    Params: { sceneId: string }
    Body: {
      packId?: unknown
      variantId?: unknown
      name?: unknown
      presetId?: unknown
      config?: unknown
      position?: unknown
      rotation?: unknown
      scale?: unknown
    }
  }>(
    '/api/scenes/:sceneId/packs',
    {
      preHandler: [requireInteractiveAccount],
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      const { sceneId } = request.params
      if (!isUuid(sceneId)) return reply.status(404).send({ error: 'scene_not_found' })

      const access = await getSceneAccess(actorFromClaims(request.user), sceneId)
      if (!hasScope(access, 'scene.edit')) return reply.status(404).send({ error: 'scene_not_found' })

      const body = request.body ?? {}
      const packId = typeof body.packId === 'string' ? body.packId.trim() : ''
      const variantId = typeof body.variantId === 'string' ? body.variantId.trim() : ''
      const found = getInteractivePackVariant(packId, variantId)
      if (!found) {
        return reply.status(400).send({ error: 'unknown_pack_variant', message: 'Unknown interactive pack or variant.' })
      }

      const requestedPresetId = typeof body.presetId === 'string' ? body.presetId.trim() : null
      const resolved = await resolveScenePreset(sceneId, requestedPresetId)
      if (!resolved) return reply.status(404).send({ error: 'scene_not_found' })

      const rawName = typeof body.name === 'string' ? body.name.trim() : ''
      const name = (rawName || found.variant.name).slice(0, 120)
      const config = sanitizeInteractivePackConfig(found.variant, body.config)
      const properties: InteractivePackElementProperties = {
        interactivePackId: found.pack.id,
        variantId: found.variant.id,
        packVersion: found.pack.version,
        config,
      }

      const position = cleanVec3(body.position, { x: 8, y: 0, z: 8 })
      const rotation = cleanVec3(body.rotation, { x: 0, y: 0, z: 0 })
      const scale = cleanVec3(body.scale, { x: 1, y: 1, z: 1 })

      const { created, inst } = await db.transaction(async (tx) => {
        const [el] = await tx
          .insert(sceneElements)
          .values({
            presetId: resolved.presetId,
            type: 'custom',
            name,
            enabled: true,
            properties,
          })
          .returning()

        const [instanceRow] = await tx
          .insert(sceneElementInstances)
          .values({
            elementId: el.id,
            enabled: true,
            position,
            rotation,
            scale,
            withCollisions: true,
          })
          .returning()

        return { created: el, inst: instanceRow }
      })

      await recordSceneActivity(
        sceneId,
        { userId: request.user.id, wallet: null, via: 'dashboard' },
        'element.created',
        { type: 'interactive_pack', id: created.id, name: created.name },
      ).catch(() => {})
      void publishVenueEvent({ type: 'preset_changed', sceneId, presetId: created.presetId }).catch(() => {})

      return reply.status(201).send({ pack: serializeInstalledPack(created, inst) })
    },
  )

  // Update an installed interactive pack instance
  app.patch<{
    Params: { sceneId: string; elementId: string }
    Body: {
      name?: unknown
      enabled?: unknown
      config?: unknown
      position?: unknown
      rotation?: unknown
      scale?: unknown
    }
  }>(
    '/api/scenes/:sceneId/packs/:elementId',
    {
      preHandler: [requireInteractiveAccount],
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      const { sceneId, elementId } = request.params
      if (!isUuid(sceneId) || !isUuid(elementId)) return reply.status(404).send({ error: 'not_found' })

      const access = await getSceneAccess(actorFromClaims(request.user), sceneId)
      if (!hasScope(access, 'scene.edit')) return reply.status(404).send({ error: 'not_found' })

      const [row] = await db
        .select({ element: sceneElements })
        .from(sceneElements)
        .innerJoin(scenePresets, eq(scenePresets.id, sceneElements.presetId))
        .where(and(eq(sceneElements.id, elementId), eq(scenePresets.sceneId, sceneId), eq(sceneElements.type, 'custom')))
        .limit(1)

      if (!row || !isInteractivePackElementProperties(row.element.properties)) {
        return reply.status(404).send({ error: 'pack_not_found' })
      }

      const currentProps = row.element.properties
      const found = getInteractivePackVariant(currentProps.interactivePackId, currentProps.variantId)
      if (!found) return reply.status(400).send({ error: 'unknown_pack_variant' })

      const body = request.body ?? {}
      const nextName =
        typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 120) : row.element.name
      const nextEnabled = typeof body.enabled === 'boolean' ? body.enabled : row.element.enabled
      const nextConfig =
        body.config !== undefined
          ? sanitizeInteractivePackConfig(found.variant, {
              ...currentProps.config,
              ...(typeof body.config === 'object' && body.config && !Array.isArray(body.config) ? body.config : {}),
            })
          : currentProps.config

      const { updated, updatedInst } = await db.transaction(async (tx) => {
        const [el] = await tx
          .update(sceneElements)
          .set({
            name: nextName,
            enabled: nextEnabled,
            properties: {
              ...currentProps,
              config: nextConfig,
            },
            updatedAt: new Date(),
          })
          .where(eq(sceneElements.id, row.element.id))
          .returning()

        const [existingInst] = await tx
          .select()
          .from(sceneElementInstances)
          .where(eq(sceneElementInstances.elementId, row.element.id))
          .orderBy(asc(sceneElementInstances.createdAt))
          .limit(1)

        let instRow = existingInst ?? null
        if (existingInst) {
          const [patchedInst] = await tx
            .update(sceneElementInstances)
            .set({
              enabled: nextEnabled,
              position:
                body.position !== undefined
                  ? cleanVec3(body.position, (existingInst.position as Vec3 | null) ?? { x: 8, y: 0, z: 8 })
                  : existingInst.position,
              rotation:
                body.rotation !== undefined
                  ? cleanVec3(body.rotation, (existingInst.rotation as Vec3 | null) ?? { x: 0, y: 0, z: 0 })
                  : existingInst.rotation,
              scale:
                body.scale !== undefined
                  ? cleanVec3(body.scale, (existingInst.scale as Vec3 | null) ?? { x: 1, y: 1, z: 1 })
                  : existingInst.scale,
              updatedAt: new Date(),
            })
            .where(eq(sceneElementInstances.id, existingInst.id))
            .returning()
          instRow = patchedInst
        }

        return { updated: el, updatedInst: instRow }
      })

      void publishVenueEvent({ type: 'preset_changed', sceneId, presetId: updated.presetId }).catch(() => {})
      return reply.send({ pack: serializeInstalledPack(updated, updatedInst) })
    },
  )

  // Cleanly uninstall an interactive pack instance from the scene
  app.delete<{ Params: { sceneId: string; elementId: string } }>(
    '/api/scenes/:sceneId/packs/:elementId',
    {
      preHandler: [requireInteractiveAccount],
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      const { sceneId, elementId } = request.params
      if (!isUuid(sceneId) || !isUuid(elementId)) return reply.status(404).send({ error: 'not_found' })

      const access = await getSceneAccess(actorFromClaims(request.user), sceneId)
      if (!hasScope(access, 'scene.edit')) return reply.status(404).send({ error: 'not_found' })

      const [row] = await db
        .select({ element: sceneElements })
        .from(sceneElements)
        .innerJoin(scenePresets, eq(scenePresets.id, sceneElements.presetId))
        .where(and(eq(sceneElements.id, elementId), eq(scenePresets.sceneId, sceneId), eq(sceneElements.type, 'custom')))
        .limit(1)

      if (!row || !isInteractivePackElementProperties(row.element.properties)) {
        return reply.status(404).send({ error: 'pack_not_found' })
      }

      await db.delete(sceneElements).where(eq(sceneElements.id, row.element.id))
      await recordSceneActivity(
        sceneId,
        { userId: request.user.id, wallet: null, via: 'dashboard' },
        'element.deleted',
        { type: 'interactive_pack', id: row.element.id, name: row.element.name },
      ).catch(() => {})
      void publishVenueEvent({ type: 'preset_changed', sceneId, presetId: row.element.presetId }).catch(() => {})

      return reply.status(204).send()
    },
  )
}
