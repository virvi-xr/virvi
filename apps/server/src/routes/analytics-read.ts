import type { FastifyInstance, FastifyReply } from 'fastify'
import { deleteAttendanceNotices } from '../notifications/notifications.js'
import { and, desc, eq, gte, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { deleteMyBeatData } from '../beats/retention.js'
import { liveScene } from '../scenes/live.js'
import {
  adEvents,
  analyticsCopresenceDaily,
  analyticsEvents,
  analyticsHeatmapDaily,
  analyticsPositions,
  analyticsRollupHourly,
  analyticsScenes,
  raffleEntries,
  analyticsSessions,
  accessGrants,
  locationSetups,
  sceneCollaborators,
  sceneRoles,
  scenes,
} from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { actorFromClaims } from '../auth/actor.js'
import { getAnalyticsAccess } from '../analytics/access.js'
import { verifiedWalletsOf } from '../analytics/claims.js'
import { walletsEverOf } from '../auth/wallet-blocks.js'
import { boundScene, fromAnalyticsLocation, isScenePass } from '../auth/scene-from.js'
import { deleteConsents, walletSubjects } from '../analytics/consent.js'
import { visitorHash } from '../analytics/hash.js'
import { adViewerKeysFor } from '../ads/viewer.js'
import { TokenBucketLimiter } from '../analytics/limiter.js'
import { mergeLegacyEntityTargets, resolveEmoteLabels } from '../analytics/labels.js'
import { heatmap3dFor } from '../analytics/jobs.js'
import { sceneLayout } from '../analytics/layout.js'
import { deletionRefused } from '../beats/reissue.js'

const DAY = 86_400_000
const HOUR = 3_600_000
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_RANGE_DAYS = 400
const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`
const rowsOf = <T>(r: unknown) => r as unknown as T[]
const startedCap = (cap: { started: Date | null; startedFrom: Date | null }) =>
  sql`${cap.started ? sql` and started_at < ${ts(cap.started)}` : sql``}${cap.startedFrom ? sql` and started_at >= ${ts(cap.startedFrom)}` : sql``}`

// delete-my-data walks every scene, so allow it 3 times per hour per user.
const DELETE_LIMIT = { capacity: 3, refillPerSec: 3 / 3600 }
let deleteLimiter = new TokenBucketLimiter()
let deleteSweepTimer: NodeJS.Timeout | null = null

/** Test hook. */
export function setDeleteMyDataLimiter(l: TokenBucketLimiter): void {
  deleteLimiter = l
}

function range(q: { from?: string; to?: string }): { from: Date; to: Date } | null {
  const to = q.to ? new Date(q.to) : new Date()
  const from = q.from ? new Date(q.from) : new Date(to.getTime() - 7 * DAY)
  if (Number.isNaN(to.getTime()) || Number.isNaN(from.getTime()) || from > to) return null
  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * DAY) return null
  return { from, to }
}

/**
 * Bounds for a reader limited to one setup tenure [since, until): whole hourly and daily buckets
 * that start at or after `since` and end by `until`, and sessions that started inside it.
 */
function caps(until: Date | undefined, since?: Date) {
  return {
    hour: until ? new Date(until.getTime() - HOUR) : null,
    day: until ? new Date(until.getTime() - DAY).toISOString().slice(0, 10) : null,
    started: until ?? null,
    fromHour: since ? new Date(Math.ceil(since.getTime() / HOUR) * HOUR) : null,
    fromDay: since ? new Date(Math.ceil(since.getTime() / DAY) * DAY).toISOString().slice(0, 10) : null,
    startedFrom: since ?? null,
  }
}

/** Plays and watch time per screen (the screen's name), across hourly rows; older unnamed entities fold into one row. */
export function mergeVideo(objs: unknown[]): Record<string, { plays: number; watchSec: number }> {
  const out: Record<string, { plays: number; watchSec: number }> = {}
  for (const o of objs) {
    for (const [k, v] of Object.entries((o as Record<string, { plays?: unknown; watchSec?: unknown }>) ?? {})) {
      const key = Object.keys(mergeLegacyEntityTargets({ [k]: 0 }))[0]
      const row = (out[key] ??= { plays: 0, watchSec: 0 })
      row.plays += Number(v?.plays) || 0
      row.watchSec += Number(v?.watchSec) || 0
    }
  }
  return out
}

function mergeCounts(objs: unknown[]): Record<string, number> {
  const out: Record<string, number> = Object.create(null)
  for (const o of objs) {
    for (const [k, v] of Object.entries((o as Record<string, number>) ?? {})) {
      out[k] = (out[k] ?? 0) + Number(v)
    }
  }
  return out
}

export default async function analyticsReadRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate)
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('Cache-Control', 'private, no-store')
    return payload
  })
  if (!deleteSweepTimer) {
    deleteSweepTimer = setInterval(() => deleteLimiter.sweep(), 60_000)
    deleteSweepTimer.unref()
  }

  async function guard(request: { user: any }, reply: FastifyReply, id: string, manage = false) {
    const access = await getAnalyticsAccess(actorFromClaims(request.user), id, undefined, isScenePass(request.user) ? request.user.sceneId ?? null : undefined)
    if (!access.scene) {
      reply.status(404).send({ error: 'Not found' })
      return null
    }
    if (!(manage ? access.canManage : access.canRead)) {
      reply.status(403).send({ error: 'Forbidden' })
      return null
    }
    return { ...access.scene, until: access.until, since: access.since, canDelete: access.canDelete, tenureSceneId: access.virviSceneId ?? null }
  }

  app.get('/api/analytics/locations', { config: { scenePass: { sceneFrom: boundScene } } }, async (request, reply) => {
    const actor = actorFromClaims(request.user)
    if (!actor.userId || !actor.verified) return reply.send({ scenes: [] })
    let candidate
    if (isScenePass(request.user)) {
      // A scene pass lists only its own location.
      candidate = eq(analyticsScenes.id, request.user.locationId ?? '00000000-0000-0000-0000-000000000000')
    } else if (actor.role !== 'admin') {
      const wallets = new Set(await verifiedWalletsOf(actor.userId))
      if (actor.wallet) wallets.add(actor.wallet)
      const reachable = db
        .select({ id: scenes.id })
        .from(scenes)
        .where(and(
          liveScene(),
          or(
            eq(scenes.ownerId, actor.userId),
            inArray(scenes.id, db.select({ id: sceneCollaborators.sceneId }).from(sceneCollaborators).where(eq(sceneCollaborators.userId, actor.userId))),
            inArray(
              scenes.id,
              db
                .select({ id: sceneRoles.sceneId })
                .from(sceneRoles)
                .where(and(isNull(sceneRoles.revokedAt), wallets.size ? or(eq(sceneRoles.userId, actor.userId), inArray(sceneRoles.walletAddress, [...wallets])) : eq(sceneRoles.userId, actor.userId))),
            ),
            inArray(scenes.id, db.select({ id: accessGrants.sceneId }).from(accessGrants).where(eq(accessGrants.userId, actor.userId))),
          ),
        ))
      candidate = inArray(analyticsScenes.id, db.select({ id: locationSetups.analyticsSceneId }).from(locationSetups).where(inArray(locationSetups.virviSceneId, reachable)))
    }
    const all = await db.select().from(analyticsScenes).where(candidate)
    const readable: Array<{ s: typeof analyticsScenes.$inferSelect; since?: Date; until?: Date; virviSceneId?: string; canManage: boolean }> = []
    for (const s of all) {
      const access = await getAnalyticsAccess(actor, s.id, undefined, isScenePass(request.user) ? request.user.sceneId ?? null : undefined)
      if (access.canRead) readable.push({ s, since: access.since, until: access.until, virviSceneId: access.virviSceneId, canManage: access.canManage })
    }
    return reply.send({
      scenes: readable.map(({ s, since, until, virviSceneId, canManage }) => ({
        id: s.id,
        locationKey: s.locationKey,
        kind: s.kind,
        title: s.title,
        walletVisibility: s.walletVisibility,
        verifiedSessionShare: s.verifiedSessionShare,
        since: since ?? null,
        until: until ?? null,
        virviSceneId: virviSceneId ?? null,
        baseParcel: s.baseParcel,
        parcels: s.parcels,
        canManage,
      })),
    })
  })

  app.get<{ Params: { id: string }; Querystring: { from?: string; to?: string } }>('/api/analytics/locations/:id/summary', { config: { scenePass: { sceneFrom: fromAnalyticsLocation } } }, async (request, reply) => {
    const r = range(request.query)
    if (!r) return reply.status(400).send({ error: 'from/to must be ISO dates with from <= to and a range of at most 400 days' })
    const scene = await guard(request, reply, request.params.id)
    if (!scene) return
    const cap = caps(scene.until, scene.since)
    const rows = await db
      .select()
      .from(analyticsRollupHourly)
      .where(
        and(
          eq(analyticsRollupHourly.sceneId, scene.id),
          gte(analyticsRollupHourly.hour, r.from),
          lte(analyticsRollupHourly.hour, r.to),
          cap.hour ? lte(analyticsRollupHourly.hour, cap.hour) : undefined,
          cap.fromHour ? gte(analyticsRollupHourly.hour, cap.fromHour) : undefined,
        ),
      )
    const sessions = rows.reduce((a, x) => a + x.sessions, 0)
    const emotes = mergeCounts(rows.map((x) => x.emotes))
    const [u] = rowsOf<{ n: number }>(
      await db.execute(sql`select count(distinct visitor_hash)::int as n from analytics_sessions where scene_id = ${scene.id} and started_at >= ${ts(r.from)} and started_at <= ${ts(r.to)}${startedCap(cap)}`),
    )
    return reply.send({
      sessions,
      uniqueVisitors: Number(u.n),
      newVisitors: rows.reduce((a, x) => a + x.newVisitors, 0),
      returningVisitors: rows.reduce((a, x) => a + x.returningVisitors, 0),
      peakConcurrency: rows.reduce((a, x) => Math.max(a, x.peakConcurrency), 0),
      dwellAvgSec: sessions ? Math.round(rows.reduce((a, x) => a + x.dwellAvgSec * x.sessions, 0) / sessions) : 0,
      verifiedShare: scene.verifiedSessionShare,
      interactions: mergeLegacyEntityTargets(mergeCounts(rows.map((x) => x.interactions))),
      emotes,
      emoteLabels: await resolveEmoteLabels(Object.keys(emotes).sort((a, b) => emotes[b] - emotes[a])),
      countries: mergeCounts(rows.map((x) => x.countries)),
      platforms: mergeCounts(rows.map((x) => x.platforms)),
      videos: mergeVideo(rows.map((x) => x.video)),
      sounds: mergeLegacyEntityTargets(mergeCounts(rows.map((x) => x.sound))),
    })
  })

  app.get<{ Params: { id: string }; Querystring: { from?: string; to?: string; bucket?: string } }>(
    '/api/analytics/locations/:id/timeseries',
    { config: { scenePass: { sceneFrom: fromAnalyticsLocation } } },
    async (request, reply) => {
      const r = range(request.query)
      const bucket = request.query.bucket === 'day' ? 'day' : 'hour'
      if (!r) return reply.status(400).send({ error: 'from/to must be ISO dates with from <= to and a range of at most 400 days' })
      const scene = await guard(request, reply, request.params.id)
      if (!scene) return
      const cap = caps(scene.until, scene.since)
      const points = rowsOf<{ t: Date; sessions: number; unique_visitors: number; peak: number; dwell: number }>(
        await db.execute(sql`
          select date_trunc(${bucket}, hour) as t, sum(sessions)::int as sessions, sum(unique_visitors)::int as unique_visitors,
                 max(peak_concurrency)::int as peak,
                 coalesce(round(sum(dwell_avg_sec * sessions)::numeric / nullif(sum(sessions), 0)), 0)::int as dwell
          from analytics_rollup_hourly
          where scene_id = ${scene.id} and hour >= ${ts(r.from)} and hour <= ${ts(r.to)}${cap.hour ? sql` and hour <= ${ts(cap.hour)}` : sql``}${cap.fromHour ? sql` and hour >= ${ts(cap.fromHour)}` : sql``}
          group by 1 order by 1`),
      )
      const dayUniques = new Map<number, number>()
      if (bucket === 'day') {
        const rows = rowsOf<{ t: Date; n: number }>(
          await db.execute(sql`
            select date_trunc('day', started_at) as t, count(distinct visitor_hash)::int as n
            from analytics_sessions
            where scene_id = ${scene.id} and started_at >= ${ts(r.from)} and started_at <= ${ts(r.to)}${startedCap(cap)}
            group by 1`),
        )
        for (const u of rows) dayUniques.set(new Date(u.t).getTime(), Number(u.n))
      }
      return reply.send({
        points: points.map((p) => ({
          t: p.t,
          sessions: Number(p.sessions),
          uniqueVisitors: bucket === 'day' ? (dayUniques.get(new Date(p.t).getTime()) ?? 0) : Number(p.unique_visitors),
          peakConcurrency: Number(p.peak),
          dwellAvgSec: Number(p.dwell),
        })),
      })
    },
  )

  app.get<{ Params: { id: string } }>('/api/analytics/locations/:id/live', { config: { scenePass: { sceneFrom: fromAnalyticsLocation } } }, async (request, reply) => {
    const scene = await guard(request, reply, request.params.id)
    if (!scene) return
    // Live data is always after an ended tenure, so a reader limited by `until` sees nothing here.
    if (scene.until) return reply.send({ count: 0, positions: [] })
    const since = new Date(Date.now() - 60_000)
    const live = await db
      .select({ id: analyticsSessions.id })
      .from(analyticsSessions)
      .where(and(eq(analyticsSessions.sceneId, scene.id), gte(analyticsSessions.lastSeenAt, since)))
      .limit(5000)
    const ids = live.map((s) => s.id)
    const positions = ids.length
      ? rowsOf<{ x: number; y: number; z: number }>(
          await db.execute(sql`
            select distinct on (session_id) x, y, z from analytics_positions
            where scene_id = ${scene.id} and session_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
            order by session_id, occurred_at desc`),
        ).sort((a, b) => Number(a.x) - Number(b.x) || Number(a.z) - Number(b.z))
      : []
    // y is as the platform reports it (Decentraland: about 0.9 m above the feet; see heatmap-height in @virvixr/shared).
    // Heights are part of the 3D heatmap, so only plans with it get y.
    const withY = positions.length > 0 && (await heatmap3dFor(scene.tenureSceneId))
    return reply.send({
      count: ids.length,
      positions: positions.map((p) => (withY ? { x: Number(p.x), y: Number(p.y), z: Number(p.z) } : { x: Number(p.x), z: Number(p.z) })),
    })
  })

  app.get<{ Params: { id: string }; Querystring: { from?: string; to?: string; level?: string } }>('/api/analytics/locations/:id/heatmap', { config: { scenePass: { sceneFrom: fromAnalyticsLocation } } }, async (request, reply) => {
    const r = range(request.query)
    if (!r) return reply.status(400).send({ error: 'from/to must be ISO dates with from <= to and a range of at most 400 days' })
    const scene = await guard(request, reply, request.params.id)
    if (!scene) return
    const cap = caps(scene.until, scene.since)
    // Heights and the level filter are for paid plans (LIV-85); free plans get the 2D cells, summed over every floor.
    const heatmap3d = await heatmap3dFor(scene.tenureSceneId)
    let level: number | null = null
    if (heatmap3d && request.query.level !== undefined) {
      level = /^-?\d{1,5}$/.test(request.query.level) ? Number(request.query.level) : NaN
      if (!Number.isInteger(level) || Math.abs(level) > 32767) return reply.status(400).send({ error: 'level must be a whole floor number' })
    }
    const where = sql`scene_id = ${scene.id} and day >= ${r.from.toISOString().slice(0, 10)}::date and day <= ${r.to.toISOString().slice(0, 10)}::date${cap.day ? sql` and day <= ${cap.day}::date` : sql``}${cap.fromDay ? sql` and day >= ${cap.fromDay}::date` : sql``}`
    if (!heatmap3d) {
      const cells = rowsOf<{ x: number; z: number; dwell: number; visits: number }>(
        await db.execute(sql`
          select cell_x as x, cell_z as z, sum(dwell_sec)::int as dwell, sum(visits)::int as visits
          from analytics_heatmap_daily where ${where}
          group by 1, 2 order by 1, 2`),
      )
      return reply.send({ heatmap3d, cells: cells.map((c) => ({ x: Number(c.x), z: Number(c.z), dwellSec: Number(c.dwell), visits: Number(c.visits) })) })
    }
    // Days rolled up before heights were recorded have cell_y null: they draw at ground level, so level 0 includes them.
    const onLevel = level === null ? sql`` : level === 0 ? sql` and (cell_y = 0 or cell_y is null)` : sql` and cell_y = ${level}`
    const cells = rowsOf<{ x: number; y: number | null; z: number; dwell: number; visits: number }>(
      await db.execute(sql`
        select cell_x as x, cell_y as y, cell_z as z, sum(dwell_sec)::int as dwell, sum(visits)::int as visits
        from analytics_heatmap_daily where ${where}${onLevel}
        group by 1, 2, 3 order by 1, 3, 2`),
    )
    return reply.send({
      heatmap3d,
      cells: cells.map((c) => ({ x: Number(c.x), z: Number(c.z), cellY: c.y === null ? null : Number(c.y), dwellSec: Number(c.dwell), visits: Number(c.visits) })),
    })
  })

  // The live preset's layout of the Virvi scene the reader reads through (LIV-85): drawn under the heatmap, on every plan.
  app.get<{ Params: { id: string } }>('/api/analytics/locations/:id/layout', { config: { scenePass: { sceneFrom: fromAnalyticsLocation } } }, async (request, reply) => {
    const scene = await guard(request, reply, request.params.id)
    if (!scene) return
    return reply.send({ layout: scene.tenureSceneId ? await sceneLayout(scene.tenureSceneId) : null })
  })

  app.get<{ Params: { id: string }; Querystring: { cursor?: string; limit?: string } }>('/api/analytics/locations/:id/sessions', { config: { scenePass: { sceneFrom: fromAnalyticsLocation } } }, async (request, reply) => {
    const scene = await guard(request, reply, request.params.id)
    if (!scene) return
    const limit = Math.min(Math.max(parseInt(request.query.limit || '50', 10) || 50, 1), 200)
    let where = and(
      eq(analyticsSessions.sceneId, scene.id),
      scene.until ? lt(analyticsSessions.startedAt, scene.until) : undefined,
      scene.since ? gte(analyticsSessions.startedAt, scene.since) : undefined,
    )!
    if (request.query.cursor) {
      const [ts, id] = request.query.cursor.split('|')
      const t = new Date(ts)
      if (Number.isNaN(t.getTime()) || !id || !UUID_RE.test(id)) return reply.status(400).send({ error: 'invalid cursor' })
      where = and(where, or(lt(analyticsSessions.startedAt, t), and(eq(analyticsSessions.startedAt, t), lt(analyticsSessions.id, id))))!
    }
    const rows = await db
      .select()
      .from(analyticsSessions)
      .where(where)
      .orderBy(desc(analyticsSessions.startedAt), desc(analyticsSessions.id))
      .limit(limit + 1)
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    return reply.send({
      sessions: page.map(({ visitorHash, wallet, ...s }) => ({ ...s, userId: visitorHash.slice(0, 16), walletAddress: wallet })),
      nextCursor: rows.length > limit && last ? `${last.startedAt.toISOString()}|${last.id}` : null,
    })
  })

  app.patch<{ Params: { id: string }; Body: { walletVisibility?: unknown } }>('/api/analytics/locations/:id', { config: { scenePass: { sceneFrom: fromAnalyticsLocation } } }, async (request, reply) => {
    if (typeof request.body?.walletVisibility !== 'boolean') return reply.status(400).send({ error: 'walletVisibility must be a boolean' })
    const scene = await guard(request, reply, request.params.id, true)
    if (!scene) return
    const on = request.body.walletVisibility
    const updated = await db.transaction(async (tx) => {
      const [row] = await tx.update(analyticsScenes).set({ walletVisibility: on, updatedAt: new Date() }).where(eq(analyticsScenes.id, scene.id)).returning()
      // Only the caller's tenure: identities revealed under an earlier tenure stay with that tenure.
      if (!on) {
        await tx
          .update(analyticsSessions)
          .set({ wallet: null, displayName: null })
          .where(
            and(
              eq(analyticsSessions.sceneId, scene.id),
              scene.since ? gte(analyticsSessions.startedAt, scene.since) : undefined,
              scene.until ? lt(analyticsSessions.startedAt, scene.until) : undefined,
            ),
          )
      }
      return row
    })
    return reply.send({ scene: { id: updated.id, walletVisibility: updated.walletVisibility } })
  })

  app.post('/api/analytics/me/delete', async (request, reply) => {
    const actor = actorFromClaims(request.user)
    if (!actor.userId || !actor.verified) return reply.status(403).send({ error: 'Forbidden' })
    // I-3: not from an API key, nor a session signed in with an open reissue request's old wallet (the thief may hold it)
    const refused = await deletionRefused(request.user)
    if (refused) return reply.status(refused.status).send({ error: refused.code, message: refused.message })
    // Every wallet the account has ever had, blocked and unlinked ones too (LIV-11 reissue, P1), read before
    // deleteMyBeatData below clears the blocks' link to the account
    const wallets = new Set([...(await verifiedWalletsOf(actor.userId)), ...(await walletsEverOf(actor.userId))])
    if (actor.wallet) wallets.add(actor.wallet)
    if (!wallets.size) return reply.status(400).send({ error: 'Sign in with your wallet to delete your visitor data' })
    const limit = deleteLimiter.take(`del:${actor.userId}`, 1, DELETE_LIMIT.capacity, DELETE_LIMIT.refillPerSec)
    if (!limit.ok) return reply.status(429).send({ error: 'rate_limited', retryAfter: Math.ceil(limit.retryAfterMs / 1000) })
    const deleted = { sessions: 0, events: 0, positions: 0, copresence: 0, raffleEntries: 0, beatClaims: 0, adViews: 0, consents: 0, notices: 0 }
    const all = await db.select({ id: analyticsScenes.id, salt: analyticsScenes.salt }).from(analyticsScenes)
    for (const scene of all) {
      const hashes = [...wallets].map((w) => visitorHash(scene.salt, w))
      // One transaction per scene; events and positions go by the deleted sessions' ids (session_id index).
      const counts = await db.transaction(async (tx) => {
        const sessions = await tx
          .delete(analyticsSessions)
          .where(and(eq(analyticsSessions.sceneId, scene.id), inArray(analyticsSessions.visitorHash, hashes)))
          .returning({ id: analyticsSessions.id })
        const ids = sessions.map((s) => s.id)
        const events = ids.length
          ? (await tx.delete(analyticsEvents).where(inArray(analyticsEvents.sessionId, ids)).returning({ id: analyticsEvents.id })).length
          : 0
        const positions = ids.length
          ? (await tx.delete(analyticsPositions).where(inArray(analyticsPositions.sessionId, ids)).returning({ id: analyticsPositions.id })).length
          : 0
        const copresence = (
          await tx
            .delete(analyticsCopresenceDaily)
            .where(and(eq(analyticsCopresenceDaily.sceneId, scene.id), or(inArray(analyticsCopresenceDaily.visitorA, hashes), inArray(analyticsCopresenceDaily.visitorB, hashes))))
            .returning({ day: analyticsCopresenceDaily.day })
        ).length
        return { sessions: sessions.length, events, positions, copresence }
      })
      deleted.sessions += counts.sessions
      deleted.events += counts.events
      deleted.positions += counts.positions
      deleted.copresence += counts.copresence
    }
    // Ad views (LIV-167): the wallets' hashed keys in every scene that has ad rows, and any raw-wallet rows from before
    const adScenes = (await db.selectDistinct({ id: adEvents.sceneId }).from(adEvents)).map((r) => r.id)
    const adKeys = adViewerKeysFor(adScenes, [...wallets])
    for (let i = 0; i < adKeys.length; i += 500) {
      deleted.adViews += (await db.delete(adEvents).where(inArray(adEvents.viewerKey, adKeys.slice(i, i + 500))).returning({ id: adEvents.id })).length
    }
    // Analytics-notice decisions (GDPR notice): all of the wallets' rows go, but a final decline stays, so it's still honoured
    deleted.consents = await deleteConsents([...wallets].flatMap(walletSubjects))
    // Raffle entries go by account; draws keep only entry ids, so earlier draws still replay
    deleted.raffleEntries = (await db.delete(raffleEntries).where(eq(raffleEntries.userId, actor.userId)).returning({ id: raffleEntries.id })).length
    // BEAT claims: unminted ones go, minted ones lose their name and account link, minting ones are flagged for the job
    const beat = await deleteMyBeatData(actor.userId, new Date())
    deleted.beatClaims = beat.deleted + beat.unlinked + beat.pending
    // Bell notices that a BEAT or giveaway item arrived say which events they attended (LIV-30)
    deleted.notices = await deleteAttendanceNotices(actor.userId)
    return reply.send({ deleted })
  })
}
