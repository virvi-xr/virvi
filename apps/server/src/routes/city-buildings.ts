/**
 * Virvi City Zoned Buildings, Tenant Leases & Saved Archives Routes (LIV-19).
 *
 * Public:
 *   GET  /api/city/buildings                             — Browse listed zoned buildings across Virvi City scenes
 *
 * Scene host / co-host / admin:
 *   GET    /api/scenes/:sceneId/city-buildings           — List all buildings configured on a city scene
 *   POST   /api/scenes/:sceneId/city-buildings           — Create a zoned building with boundary & zone rules
 *   PATCH  /api/city/buildings/:id                       — Update building name, zone, rules, price, or listing
 *   DELETE /api/city/buildings/:id                       — Delete an unleased building
 *
 * Tenant (interactive account session):
 *   GET  /api/city/my-leases                             — List tenant's active/past leases and saved item archives
 *   POST /api/city/buildings/:id/lease                   — Claim a free building or start Stripe Checkout rental
 *   POST /api/city/leases/:id/renew                      — Renew an active lease (free or Stripe Checkout)
 *   POST /api/city/leases/:id/release                    — Release a lease & archive placed items non-destructively
 *   POST /api/city/leases/:id/restore-archive/:archiveId — Restore archived items into an active leased building
 */

import type { FastifyInstance, FastifyReply } from 'fastify'
import { eq } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { cityBuildingLeases, cityBuildings } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { actorFromClaims } from '../auth/actor.js'
import { getSceneAccess, isFullAccess } from '../auth/permissions.js'
import { isUuid } from '../auth/scene-from.js'
import {
  CityBuildingError,
  createCityBuilding,
  deleteCityBuilding,
  listMyCityLeases,
  listPublicCityBuildings,
  listSceneCityBuildings,
  releaseOrExpireCityLease,
  renewCityLease,
  restoreCityArchive,
  startCityBuildingLease,
  updateCityBuilding,
  type CreateCityBuildingInput,
} from '../city/buildings.js'

function handleCityError(reply: FastifyReply, err: unknown) {
  if (err instanceof CityBuildingError) {
    return reply.status(err.status).send({ error: err.code, message: err.message })
  }
  throw err
}

export default async function cityBuildingRoutes(app: FastifyInstance) {
  const requireAccount = async (
    request: { user?: { kind?: string; trial?: boolean; guest?: boolean; via?: string } },
    reply: FastifyReply,
  ) => {
    const u = request.user
    if (!u || u.kind !== 'account' || u.trial || u.guest || u.via) {
      return reply.status(403).send({
        error: 'account_required',
        message: 'Sign in with a Virvi account or API key to view Virvi City leases.',
      })
    }
  }

  const requireWritableAccount = async (
    request: { user?: { kind?: string; trial?: boolean; guest?: boolean; via?: string; readOnlyKey?: boolean } },
    reply: FastifyReply,
  ) => {
    const u = request.user
    if (!u || u.kind !== 'account' || u.trial || u.guest || u.via) {
      return reply.status(403).send({
        error: 'account_required',
        message: 'Sign in with a Virvi account or full API key to claim or manage Virvi City buildings.',
      })
    }
    if (u.readOnlyKey) {
      return reply.status(403).send({
        error: 'read_only_key',
        message: 'A read-only API key cannot create, modify, or lease Virvi City buildings.',
      })
    }
  }

  // Allows host/co-host/admin edits from either the web dashboard or a verified in-world HUD wallet session
  // (preview passes, guests, trials, and read-only keys remain blocked).
  const requireBuildingEditor = async (
    request: { user?: { kind?: string; trial?: boolean; guest?: boolean; via?: string; viaApiKey?: boolean; readOnlyKey?: boolean } },
    reply: FastifyReply,
  ) => {
    const u = request.user
    if (!u || u.trial || u.guest || u.via === 'preview' || u.readOnlyKey) {
      return reply.status(403).send({
        error: 'account_required',
        message: 'Sign in as a scene host or co-host to reconfigure Virvi City buildings.',
      })
    }
  }

  // Public catalog of listed Virvi City buildings
  app.get<{ Querystring: { zone?: string; sceneId?: string } }>('/api/city/buildings', async (request, reply) => {
    reply.header('Cache-Control', 'public, max-age=30')
    const buildings = await listPublicCityBuildings({
      zone: request.query.zone,
      sceneId: request.query.sceneId,
    })
    return reply.send({ buildings })
  })

  // Owner / co-host: list buildings in a scene
  app.get<{ Params: { sceneId: string } }>(
    '/api/scenes/:sceneId/city-buildings',
    { preHandler: [authenticate] },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      const { sceneId } = request.params
      if (!isUuid(sceneId)) return reply.status(404).send({ error: 'scene_not_found' })
      const access = await getSceneAccess(actorFromClaims(request.user), sceneId)
      if (!isFullAccess(access)) return reply.status(403).send({ error: 'Forbidden' })
      try {
        return reply.send({ buildings: await listSceneCityBuildings(sceneId) })
      } catch (err) {
        return handleCityError(reply, err)
      }
    },
  )

  // Owner / co-host: create a zoned building in a scene
  app.post<{ Params: { sceneId: string }; Body: CreateCityBuildingInput }>(
    '/api/scenes/:sceneId/city-buildings',
    { preHandler: [authenticate, requireWritableAccount] },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      const { sceneId } = request.params
      if (!isUuid(sceneId)) return reply.status(404).send({ error: 'scene_not_found' })
      const access = await getSceneAccess(actorFromClaims(request.user), sceneId)
      if (!isFullAccess(access)) return reply.status(403).send({ error: 'Forbidden' })
      try {
        const building = await createCityBuilding(sceneId, request.user.id, request.body ?? {})
        return reply.status(201).send({ building })
      } catch (err) {
        return handleCityError(reply, err)
      }
    },
  )

  // Owner / co-host: update a building (dashboard or verified in-world HUD host/co-host)
  app.patch<{ Params: { id: string }; Body: Partial<CreateCityBuildingInput> & { status?: unknown } }>(
    '/api/city/buildings/:id',
    { preHandler: [authenticate, requireBuildingEditor] },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      const { id } = request.params
      if (!isUuid(id)) return reply.status(404).send({ error: 'building_not_found' })
      const [existing] = await db.select({ sceneId: cityBuildings.sceneId }).from(cityBuildings).where(eq(cityBuildings.id, id)).limit(1)
      if (!existing) return reply.status(404).send({ error: 'building_not_found' })
      const access = await getSceneAccess(actorFromClaims(request.user), existing.sceneId)
      if (!isFullAccess(access)) return reply.status(403).send({ error: 'Forbidden' })
      try {
        return reply.send({ building: await updateCityBuilding(id, request.body ?? {}) })
      } catch (err) {
        return handleCityError(reply, err)
      }
    },
  )

  // Owner / co-host: delete an unleased building
  app.delete<{ Params: { id: string } }>(
    '/api/city/buildings/:id',
    { preHandler: [authenticate, requireWritableAccount] },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      const { id } = request.params
      if (!isUuid(id)) return reply.status(404).send({ error: 'building_not_found' })
      const [existing] = await db.select({ sceneId: cityBuildings.sceneId }).from(cityBuildings).where(eq(cityBuildings.id, id)).limit(1)
      if (!existing) return reply.status(404).send({ error: 'building_not_found' })
      const access = await getSceneAccess(actorFromClaims(request.user), existing.sceneId)
      if (!isFullAccess(access)) return reply.status(403).send({ error: 'Forbidden' })
      try {
        return reply.send(await deleteCityBuilding(id))
      } catch (err) {
        return handleCityError(reply, err)
      }
    },
  )

  // Tenant: list own leases & saved archives
  app.get(
    '/api/city/my-leases',
    {
      preHandler: [authenticate, requireAccount],
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      return reply.send(await listMyCityLeases(request.user.id))
    },
  )

  // Tenant: claim a free building or start Stripe Checkout for a paid building
  app.post<{ Params: { id: string } }>(
    '/api/city/buildings/:id/lease',
    {
      preHandler: [authenticate, requireWritableAccount],
      config: { rateLimit: { max: 15, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      try {
        const res = await startCityBuildingLease(request.params.id, request.user.id)
        return reply.status(201).send(res)
      } catch (err) {
        return handleCityError(reply, err)
      }
    },
  )

  // Tenant: renew an active lease
  app.post<{ Params: { id: string } }>(
    '/api/city/leases/:id/renew',
    {
      preHandler: [authenticate, requireWritableAccount],
      config: { rateLimit: { max: 15, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      try {
        return reply.send(await renewCityLease(request.params.id, request.user.id))
      } catch (err) {
        return handleCityError(reply, err)
      }
    },
  )

  // Tenant or scene host: release a lease & archive placed items non-destructively
  app.post<{ Params: { id: string } }>(
    '/api/city/leases/:id/release',
    {
      preHandler: [authenticate, requireWritableAccount],
      config: { rateLimit: { max: 15, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      const { id } = request.params
      if (!isUuid(id)) return reply.status(404).send({ error: 'lease_not_found' })
      const [lease] = await db
        .select({ tenantUserId: cityBuildingLeases.tenantUserId, sceneId: cityBuildingLeases.sceneId })
        .from(cityBuildingLeases)
        .where(eq(cityBuildingLeases.id, id))
        .limit(1)
      if (!lease) return reply.status(404).send({ error: 'lease_not_found' })

      const isTenant = lease.tenantUserId === request.user.id
      if (!isTenant) {
        const access = await getSceneAccess(actorFromClaims(request.user), lease.sceneId)
        if (!isFullAccess(access)) return reply.status(404).send({ error: 'lease_not_found' })
      }

      try {
        return reply.send(await releaseOrExpireCityLease(id, 'released'))
      } catch (err) {
        return handleCityError(reply, err)
      }
    },
  )

  // Tenant: restore a saved item archive into an active leased building
  app.post<{ Params: { id: string; archiveId: string } }>(
    '/api/city/leases/:id/restore-archive/:archiveId',
    {
      preHandler: [authenticate, requireWritableAccount],
      config: { rateLimit: { max: 15, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      try {
        const result = await restoreCityArchive(request.params.id, request.params.archiveId, request.user.id)
        return reply.send(result)
      } catch (err) {
        return handleCityError(reply, err)
      }
    },
  )
}
