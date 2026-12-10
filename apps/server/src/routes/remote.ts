import type { FastifyInstance } from 'fastify'
import { createRequire } from 'node:module'
import { and, eq, gte, inArray, isNull, sql } from 'drizzle-orm'
import { HUDPanelType, type RemoteSceneRole, type RemoteSceneRow } from '@virvixr/shared'
import { db } from '../db/connection.js'
import {
  analyticsRollupHourly,
  analyticsScenes,
  analyticsSessions,
  locationSetups,
  remotePanelPrefs,
  sceneElements,
  scenePresets,
  streamingServers,
} from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { actorFromClaims } from '../auth/actor.js'
import { verifiedWalletsOf } from '../analytics/claims.js'
import { isUuid } from '../auth/scene-from.js'
import { listScenesForActor, type ListedSceneRole } from '../services/scene-list.js'
import { normalizeUrl } from '../streaming/live-status.js'

const _require = createRequire(import.meta.url)
const { matchMaker } = _require('colyseus') as any

const VALID_PANELS = new Set<string>(Object.values(HUDPanelType))

function utcMidnight(): Date {
  const d = new Date()
  d.setUTCHours(0, 0, 0, 0)
  return d
}

function toRemoteRole(role: ListedSceneRole): RemoteSceneRole {
  return role === 'owner' ? 'host' : role
}

/**
 * Smart Wearable & Remote HUD routes (LIV-192):
 * - `GET /api/remote/overview` — returns all scenes where the caller has a role, with live
 *   non-wearable visitor counts, today's unique visitors & peak concurrency, live stream status,
 *   active preset, active in-scene HUD presence, and last open panel preference.
 * - `PUT /api/remote/last-panel` — persists the last open HUD panel per (user, scene) for
 *   seamless in-scene ↔ wearable hand-off.
 */
export default async function remoteRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate)

  app.get(
    '/api/remote/overview',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      const actor = actorFromClaims(request.user)
      if (!actor.userId || !actor.verified) {
        return reply.send({ scenes: [] })
      }

      const listed = await listScenesForActor(actor)
      if (listed.length === 0) {
        return reply.send({ scenes: [] })
      }

      const sceneIds = listed.map((x) => x.scene.id)
      const activePresetIds = listed
        .map((x) => x.scene.activePresetId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0)

      const midnight = utcMidnight()

      const [setups, presets, videoEls, liveStreams, prefs, wallets, rooms] = await Promise.all([
        db
          .select({
            virviSceneId: locationSetups.virviSceneId,
            analyticsSceneId: locationSetups.analyticsSceneId,
            startedAt: locationSetups.startedAt,
            parcels: analyticsScenes.parcels,
            baseParcel: analyticsScenes.baseParcel,
            worldName: analyticsScenes.worldName,
          })
          .from(locationSetups)
          .innerJoin(analyticsScenes, eq(locationSetups.analyticsSceneId, analyticsScenes.id))
          .where(and(inArray(locationSetups.virviSceneId, sceneIds), isNull(locationSetups.endedAt))),
        activePresetIds.length > 0
          ? db
              .select({ id: scenePresets.id, name: scenePresets.name })
              .from(scenePresets)
              .where(inArray(scenePresets.id, activePresetIds))
          : Promise.resolve([] as Array<{ id: string; name: string }>),
        activePresetIds.length > 0
          ? db
              .select({ presetId: sceneElements.presetId, properties: sceneElements.properties })
              .from(sceneElements)
              .where(and(inArray(sceneElements.presetId, activePresetIds), eq(sceneElements.type, 'video')))
          : Promise.resolve([] as Array<{ presetId: string; properties: unknown }>),
        db
          .select({ hlsPlaylistUrl: streamingServers.hlsPlaylistUrl })
          .from(streamingServers)
          .where(eq(streamingServers.status, 'live')),
        db
          .select({ sceneId: remotePanelPrefs.sceneId, panel: remotePanelPrefs.panel })
          .from(remotePanelPrefs)
          .where(and(eq(remotePanelPrefs.userId, actor.userId), inArray(remotePanelPrefs.sceneId, sceneIds))),
        verifiedWalletsOf(actor.userId),
        matchMaker.query({ name: 'virvi_scene' }).catch(() => []) as Promise<Array<{ metadata?: { sceneId?: string; visitors?: number; hudWallets?: string[] } }>>,
      ])

      const setupByScene = new Map<string, (typeof setups)[number]>()
      for (const s of setups) {
        if (!setupByScene.has(s.virviSceneId)) setupByScene.set(s.virviSceneId, s)
      }

      const analyticsIds = [...new Set(setups.map((s) => s.analyticsSceneId))]
      const [todaySessionRows, todayPeakRows] = analyticsIds.length > 0
        ? await Promise.all([
            db
              .select({
                analyticsSceneId: analyticsSessions.sceneId,
                visitors: sql<number>`count(distinct ${analyticsSessions.visitorHash})::int`,
              })
              .from(analyticsSessions)
              .innerJoin(
                locationSetups,
                and(eq(locationSetups.analyticsSceneId, analyticsSessions.sceneId), isNull(locationSetups.endedAt)),
              )
              .where(
                and(
                  inArray(analyticsSessions.sceneId, analyticsIds),
                  sql`${analyticsSessions.startedAt} >= GREATEST(${midnight.toISOString()}::timestamptz, ${locationSetups.startedAt})`,
                ),
              )
              .groupBy(analyticsSessions.sceneId),
            db
              .select({
                analyticsSceneId: analyticsRollupHourly.sceneId,
                peak: sql<number>`coalesce(max(${analyticsRollupHourly.peakConcurrency}), 0)::int`,
              })
              .from(analyticsRollupHourly)
              .where(and(inArray(analyticsRollupHourly.sceneId, analyticsIds), gte(analyticsRollupHourly.hour, midnight)))
              .groupBy(analyticsRollupHourly.sceneId),
          ])
        : [[], []]

      const todayVisitorsByAnalytics = new Map(todaySessionRows.map((r) => [r.analyticsSceneId, r.visitors]))
      const todayPeakByAnalytics = new Map(todayPeakRows.map((r) => [r.analyticsSceneId, r.peak]))
      const presetById = new Map<string, { id: string; name: string }>(
        presets.map((p) => [p.id, { id: p.id, name: p.name }] as const),
      )
      const prefByScene = new Map(prefs.map((p) => [p.sceneId, p.panel]))

      const liveUrls = new Set<string>()
      for (const s of liveStreams) {
        const n = normalizeUrl(s.hlsPlaylistUrl)
        if (n) liveUrls.add(n)
      }

      const livePresets = new Set<string>()
      for (const el of videoEls) {
        const props = (el.properties ?? {}) as Record<string, unknown>
        const candidate = normalizeUrl(typeof props.liveSrc === 'string' ? props.liveSrc : typeof props.src === 'string' ? props.src : null)
        if (candidate && liveUrls.has(candidate)) livePresets.add(el.presetId)
      }

      const actorWallets = new Set<string>(wallets)
      if (actor.wallet) actorWallets.add(actor.wallet.toLowerCase())

      const roomByScene = new Map<string, { visitors: number; hudWallets: Set<string> }>()
      for (const r of rooms) {
        const sid = r.metadata?.sceneId
        if (!sid) continue
        const cur = roomByScene.get(sid) ?? { visitors: 0, hudWallets: new Set<string>() }
        cur.visitors += typeof r.metadata?.visitors === 'number' ? r.metadata.visitors : 0
        for (const w of r.metadata?.hudWallets ?? []) cur.hudWallets.add(w.toLowerCase())
        roomByScene.set(sid, cur)
      }

      const rows: RemoteSceneRow[] = listed.map(({ scene, role }) => {
        const setup = setupByScene.get(scene.id)
        const room = roomByScene.get(scene.id)
        let hudActive = false
        if (room) {
          for (const w of actorWallets) {
            if (room.hudWallets.has(w)) {
              hudActive = true
              break
            }
          }
        }
        return {
          sceneId: scene.id,
          name: scene.name,
          role: toRemoteRole(role),
          parcels: setup?.parcels ?? [],
          baseParcel: setup?.baseParcel ?? null,
          world: setup?.worldName ?? null,
          visitorsNow: room?.visitors ?? 0,
          todayVisitors: setup ? (todayVisitorsByAnalytics.get(setup.analyticsSceneId) ?? 0) : 0,
          todayPeak: setup ? (todayPeakByAnalytics.get(setup.analyticsSceneId) ?? 0) : 0,
          streamLive: scene.activePresetId ? livePresets.has(scene.activePresetId) : false,
          activePreset: scene.activePresetId ? (presetById.get(scene.activePresetId) ?? null) : null,
          hudActive,
          lastPanel: prefByScene.get(scene.id) ?? null,
        }
      })

      return reply.send({ scenes: rows })
    },
  )

  app.put<{ Body: { sceneId?: string; panel?: string } }>(
    '/api/remote/last-panel',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      const { sceneId, panel } = request.body ?? {}
      if (typeof sceneId !== 'string' || !isUuid(sceneId) || typeof panel !== 'string' || !VALID_PANELS.has(panel)) {
        return reply.status(400).send({ error: 'Valid sceneId and HUD panel are required' })
      }
      const actor = actorFromClaims(request.user)
      if (!actor.userId || !actor.verified) {
        return reply.status(403).send({ error: 'Forbidden' })
      }
      const hasAccess = (await listScenesForActor(actor)).some((x) => x.scene.id === sceneId)
      if (!hasAccess) {
        return reply.status(403).send({ error: 'Forbidden' })
      }

      await db
        .insert(remotePanelPrefs)
        .values({ userId: actor.userId, sceneId, panel, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: [remotePanelPrefs.userId, remotePanelPrefs.sceneId],
          set: { panel, updatedAt: new Date() },
        })

      return reply.status(204).send()
    },
  )
}
