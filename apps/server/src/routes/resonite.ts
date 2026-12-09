/**
 * Resonite connector & world management routes (LIV-210).
 *
 * Dashboard world management (signed-in dashboard session with full scene access):
 *   POST   /api/resonite/worlds                — Connect a Resonite world (returns world key once)
 *   GET    /api/resonite/worlds?sceneId=       — List connected Resonite worlds for a scene
 *   PATCH  /api/resonite/worlds/:id            — Rename a connected Resonite world
 *   POST   /api/resonite/worlds/:id/rotate-key — Replace the world key (returns new key once)
 *   DELETE /api/resonite/worlds/:id            — Disconnect a Resonite world
 *
 * In-world ProtoFlux endpoints:
 *   GET    /api/resonite/world/state           — Poll active BEAT (rotating .r code + QR PNG URL) & active preset media
 *   GET    /api/resonite/beat-qr.png?c=        — Public QR PNG for a fresh Resonite BEAT code (for StaticTexture2D)
 */

import { randomBytes } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import {
  RESONITE_CONNECTOR_VERSION,
  RESONITE_WORLD_KEY_PREFIX,
  type ResoniteWorldState,
  type ResoniteWorldSummary,
} from '@virvixr/shared'
import { db } from '../db/connection.js'
import { resoniteWorlds, sceneElements, scenes } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { actorFromClaims } from '../auth/actor.js'
import { sha256 } from '../auth/hash.js'
import { getSceneAccess, isFullAccess } from '../auth/permissions.js'
import { isUuid } from '../auth/scene-from.js'
import { ACCOUNT_SUSPENDED, freshSuspensions, isSuspended } from '../auth/suspensions.js'
import { resoniteBeatQr, resoniteWorldBeat } from '../beats/resonite.js'

const MAX_NAME = 100
const MAX_WORLDS_PER_SCENE = 50
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
const LAST_SEEN_THROTTLE_MS = 60_000
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

function generateWorldKey(): { key: string; keyHash: string; keyPrefix: string } {
  const key = `${RESONITE_WORLD_KEY_PREFIX}${randomBytes(24).toString('base64url')}`
  return { key, keyHash: sha256(key), keyPrefix: key.slice(0, 14) }
}

function summarize(row: typeof resoniteWorlds.$inferSelect): ResoniteWorldSummary {
  return {
    id: row.id,
    sceneId: row.sceneId,
    name: row.name,
    keyPrefix: row.keyPrefix,
    lastSeenAt: row.lastSeenAt ? row.lastSeenAt.toISOString() : null,
    appVersion: row.appVersion ?? null,
    createdAt: row.createdAt.toISOString(),
  }
}

async function requireDashboardSession(request: FastifyRequest, reply: FastifyReply) {
  const user = request.user
  if (!user || user.viaApiKey || user.readOnlyKey || user.guest || user.trial || Boolean(user.via) || user.kind === 'scene') {
    return reply.status(403).send({
      error: 'dashboard_session_required',
      message: 'Resonite world management requires a signed-in dashboard session.',
    })
  }
}

const hasFullAccess = async (request: FastifyRequest, sceneId: string) =>
  isUuid(sceneId) && isFullAccess(await getSceneAccess(actorFromClaims(request.user), sceneId))

async function worldForCaller(request: FastifyRequest, id: string) {
  if (!isUuid(id)) return null
  const [world] = await db.select().from(resoniteWorlds).where(eq(resoniteWorlds.id, id)).limit(1)
  if (!world || !(await hasFullAccess(request, world.sceneId))) return null
  return world
}

function extractWorldKey(request: FastifyRequest): string | null {
  const auth = request.headers.authorization
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim()
    if (token.startsWith(RESONITE_WORLD_KEY_PREFIX)) return token
  }
  const hdr = request.headers['x-virvi-world-key']
  if (typeof hdr === 'string' && hdr.trim().startsWith(RESONITE_WORLD_KEY_PREFIX)) {
    return hdr.trim()
  }
  return null
}

function cleanVersion(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim().slice(0, 32)
  return SEMVER.test(s) ? s : null
}

export default async function resoniteRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (request, reply, payload) => {
    if (request.user && !reply.getHeader('Cache-Control')) {
      reply.header('Cache-Control', 'private, no-store')
    }
    return payload
  })

  const preHandler = [authenticate, requireDashboardSession]

  // ── Dashboard: list connected Resonite worlds for a scene ──────────────
  app.get<{ Querystring: { sceneId?: string } }>('/api/resonite/worlds', { preHandler }, async (request, reply) => {
    const sceneId = request.query.sceneId?.trim() ?? ''
    if (!(await hasFullAccess(request, sceneId))) {
      return reply.status(404).send({ error: 'scene_not_found' })
    }
    const rows = await db
      .select()
      .from(resoniteWorlds)
      .where(eq(resoniteWorlds.sceneId, sceneId))
      .orderBy(asc(resoniteWorlds.createdAt))
    return reply.send({ worlds: rows.map(summarize), latestConnectorVersion: RESONITE_CONNECTOR_VERSION })
  })

  // ── Dashboard: connect a Resonite world ────────────────────────────────
  app.post<{ Body: { sceneId?: unknown; name?: unknown } }>(
    '/api/resonite/worlds',
    { preHandler, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const sceneId = typeof request.body?.sceneId === 'string' ? request.body.sceneId.trim() : ''
      const rawName = typeof request.body?.name === 'string' ? request.body.name : ''
      const name = rawName.trim()
      if (!name || name.length > MAX_NAME || CONTROL_CHAR_RE.test(rawName)) {
        return reply.status(400).send({ error: 'invalid_name', message: `Give the Resonite world a name (1–${MAX_NAME} characters).` })
      }
      if (!(await hasFullAccess(request, sceneId))) {
        return reply.status(404).send({ error: 'scene_not_found' })
      }
      const { key, keyHash, keyPrefix } = generateWorldKey()
      const world = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`resonite_worlds:${sceneId}`}))`)
        const [{ n }] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(resoniteWorlds)
          .where(eq(resoniteWorlds.sceneId, sceneId))
        if (n >= MAX_WORLDS_PER_SCENE) return null
        const [inserted] = await tx
          .insert(resoniteWorlds)
          .values({
            sceneId,
            ownerId: request.user.id,
            name,
            keyHash,
            keyPrefix,
          })
          .returning()
        return inserted
      })
      if (!world) {
        return reply.status(409).send({ error: 'too_many_worlds', message: `You can connect at most ${MAX_WORLDS_PER_SCENE} Resonite worlds per scene.` })
      }
      return reply
        .header('Cache-Control', 'no-store')
        .header('Pragma', 'no-cache')
        .status(201)
        .send({ world: summarize(world), key })
    },
  )

  // ── Dashboard: rename a connected Resonite world ───────────────────────
  app.patch<{ Params: { id: string }; Body: { name?: unknown } }>('/api/resonite/worlds/:id', { preHandler }, async (request, reply) => {
    const existing = await worldForCaller(request, request.params.id)
    if (!existing) return reply.status(404).send({ error: 'world_not_found' })
    const rawName = typeof request.body?.name === 'string' ? request.body.name : ''
    const name = rawName.trim()
    if (!name || name.length > MAX_NAME || CONTROL_CHAR_RE.test(rawName)) {
      return reply.status(400).send({ error: 'invalid_name', message: `Give the Resonite world a name (1–${MAX_NAME} characters).` })
    }
    const [updated] = await db
      .update(resoniteWorlds)
      .set({ name, updatedAt: new Date() })
      .where(eq(resoniteWorlds.id, existing.id))
      .returning()
    return reply.send({ world: summarize(updated) })
  })

  // ── Dashboard: rotate world key ────────────────────────────────────────
  app.post<{ Params: { id: string } }>(
    '/api/resonite/worlds/:id/rotate-key',
    { preHandler, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const existing = await worldForCaller(request, request.params.id)
      if (!existing) return reply.status(404).send({ error: 'world_not_found' })
      const { key, keyHash, keyPrefix } = generateWorldKey()
      const [updated] = await db
        .update(resoniteWorlds)
        .set({ keyHash, keyPrefix, updatedAt: new Date() })
        .where(eq(resoniteWorlds.id, existing.id))
        .returning()
      return reply
        .header('Cache-Control', 'no-store')
        .header('Pragma', 'no-cache')
        .send({ world: summarize(updated), key })
    },
  )

  // ── Dashboard: disconnect a Resonite world ─────────────────────────────
  app.delete<{ Params: { id: string } }>('/api/resonite/worlds/:id', { preHandler }, async (request, reply) => {
    const existing = await worldForCaller(request, request.params.id)
    if (!existing) return reply.status(404).send({ error: 'world_not_found' })
    await db.delete(resoniteWorlds).where(eq(resoniteWorlds.id, existing.id))
    return reply.send({ ok: true })
  })

  // ── In-world ProtoFlux: poll scene state + active BEAT rotating code ───
  app.get('/api/resonite/world/state', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (request, reply) => {
    const rawKey = extractWorldKey(request)
    if (!rawKey) return reply.status(401).send({ error: 'world_key_required' })

    const [world] = await db
      .select()
      .from(resoniteWorlds)
      .where(eq(resoniteWorlds.keyHash, sha256(rawKey)))
      .limit(1)
    if (!world) return reply.status(401).send({ error: 'invalid_world_key' })

    const [scene] = await db
      .select({ id: scenes.id, name: scenes.name, ownerId: scenes.ownerId, activePresetId: scenes.activePresetId })
      .from(scenes)
      .where(and(eq(scenes.id, world.sceneId), isNull(scenes.deletedAt)))
      .limit(1)
    if (!scene) return reply.status(404).send({ error: 'scene_not_found' })

    await freshSuspensions()
    if (isSuspended(world.ownerId) || isSuspended(scene.ownerId)) {
      return reply.status(403).send(ACCOUNT_SUSPENDED)
    }

    const now = new Date()
    const reportedVersion = cleanVersion(request.headers['x-virvi-app-version'])
    const shouldStamp =
      !world.lastSeenAt ||
      now.getTime() - world.lastSeenAt.getTime() >= LAST_SEEN_THROTTLE_MS ||
      (reportedVersion && reportedVersion !== world.appVersion)
    if (shouldStamp) {
      await db
        .update(resoniteWorlds)
        .set({
          lastSeenAt: now,
          ...(reportedVersion ? { appVersion: reportedVersion } : {}),
          updatedAt: now,
        })
        .where(eq(resoniteWorlds.id, world.id))
        .catch(() => {})
    }

    const beat = await resoniteWorldBeat(scene.id, now.getTime())

    const elements = scene.activePresetId
      ? await db
          .select({
            id: sceneElements.id,
            name: sceneElements.name,
            type: sceneElements.type,
            enabled: sceneElements.enabled,
            properties: sceneElements.properties,
          })
          .from(sceneElements)
          .where(eq(sceneElements.presetId, scene.activePresetId))
          .orderBy(asc(sceneElements.createdAt))
      : []

    const videos: ResoniteWorldState['videos'] = []
    const images: ResoniteWorldState['images'] = []
    const models: ResoniteWorldState['models'] = []

    for (const el of elements) {
      const props = (el.properties ?? {}) as Record<string, unknown>
      if (el.type === 'video') {
        const isLive = Boolean(props.isLive)
        const src = isLive
          ? String(props.liveSrc ?? '')
          : Array.isArray(props.playlist) && typeof props.playlist[0] === 'string'
            ? props.playlist[0]
            : String(props.liveSrc ?? '')
        videos.push({ id: el.id, name: el.name, enabled: el.enabled, isLive, src })
      } else if (el.type === 'image') {
        images.push({ id: el.id, name: el.name, enabled: el.enabled, src: String(props.imageSrc ?? props.src ?? '') })
      } else if (el.type === 'model') {
        models.push({ id: el.id, name: el.name, enabled: el.enabled, src: String(props.modelSrc ?? props.src ?? '') })
      }
    }

    const payload: ResoniteWorldState = {
      connectorVersion: RESONITE_CONNECTOR_VERSION,
      world: { id: world.id, name: world.name },
      scene: { id: scene.id, name: scene.name, activePresetId: scene.activePresetId },
      beat,
      videos,
      images,
      models,
    }
    reply.header('Cache-Control', 'no-store')
    return reply.send(payload)
  })

  // ── Public: QR PNG for a fresh Resonite BEAT code (loadable by StaticTexture2D) ──
  app.get<{ Querystring: { c?: string } }>(
    '/api/resonite/beat-qr.png',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const png = await resoniteBeatQr(request.query.c)
      if (!png) return reply.status(410).send({ error: 'code_expired' })
      reply.header('Content-Type', 'image/png')
      reply.header('Cache-Control', 'private, max-age=15')
      return reply.send(png)
    },
  )
}
