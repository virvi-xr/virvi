import { createHash } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { AR_FEED, checkHyperfyAnalyticsBatch, type ArFeedResponse, type ArSceneFeedResponse, type ArMarkerLookup } from '@virvixr/shared'
import { authenticate } from '../middleware/auth.js'
import { actorFromClaims } from '../auth/actor.js'
import { getSceneAccess } from '../auth/permissions.js'
import { fromSpace, markerByCode, markerSceneByCode, mayBuild, spaceScene } from '../ar/access.js'
import { fromParam, isUuid } from '../auth/scene-from.js'
import { sceneSnapshot } from '../hyperfy/snapshot.js'
import { feedShowings } from '../hyperfy/showings.js'
import { arSpaceSnapshot } from '../ar/snapshot.js'
import { longPoll } from '../http/long-poll.js'
import { rateKey } from '../http/rate-key.js'
import { TokenBucketLimiter } from '../analytics/limiter.js'
import { getSpace } from '../ar/spaces.js'
import { lookupArc } from '../ar/arcs.js'
import { AR_ANALYTICS_PLATFORMS, recordArBatch } from '../ar/analytics.js'
import { AR_REPORT_REASONS, createArReport } from '../ar/reports.js'
import { arLiveSince, markArLive } from '../beats/live.js'
import { appBeatCard } from '../beats/app.js'

let holdMs: number = AR_FEED.holdMs

// Per signed-in account, else per IP (rateKey): a headset polls about 3 times a minute, plus bursts on edits and errors.
export const AR_FEED_LIMIT = { capacity: 120, refillPerSec: 2 }
let limiter = new TokenBucketLimiter()

// Per IP: a headset flushes a batch every few seconds while someone is inside.
export const AR_ANALYTICS_LIMIT = { capacity: 60, refillPerSec: 1 }
let analyticsLimiter = new TokenBucketLimiter()

// Per IP: a visitor sends a report rarely; this stops a flood into the admin page and the support inbox.
export const AR_REPORT_LIMIT = { capacity: 5, refillPerSec: 5 / 3600 }
let reportLimiter = new TokenBucketLimiter()

/** Test hook. */
export function setArReportLimiter(l: TokenBucketLimiter): void {
  reportLimiter = l
}

/** Test hook. */
export function setArAnalyticsLimiter(l: TokenBucketLimiter): void {
  analyticsLimiter = l
}

/** Test hook. */
export function setArFeedLimiter(l: TokenBucketLimiter): void {
  limiter = l
}

/** Test hook. */
export function setArFeedHoldMs(ms: number): void {
  holdMs = ms
}

/**
 * Sign-in is optional here: no Authorization header is a visitor. A header is checked like any other, before
 * anything else is looked up (`authenticate`, which also holds a scene pass to this route's scene and refuses
 * the other kinds of pass). Returns false when `authenticate` already answered.
 *
 * A scene pass for another scene gets 403 here, not a visitor's answer: the headset must only send its pass for the
 * space it was minted for, and call other spaces with no Authorization header.
 */
async function signInIfPresent(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  if (!request.headers.authorization) return true
  await authenticate(request, reply)
  return !reply.sent
}

/**
 * A signed-in visitor's poll marks them live in the space (beats/live.ts), keeping the first poll's time while the mark
 * lives: what the app's BEAT check-ins credit. Only account sessions (the Virvi app, a signed-in Quest), not headset
 * passes. Never fails or slows the feed beyond the mark: an error is logged.
 */
async function markPresent(request: FastifyRequest, spaceId: string): Promise<void> {
  if (!request.headers.authorization || request.user?.kind !== 'account') return
  try {
    await markArLive(spaceId, request.user.id, (await arLiveSince(spaceId, request.user.id)) ?? Date.now())
  } catch (err) {
    request.log.warn({ err }, 'AR presence mark failed')
  }
}

/** Whether the signed-in caller (if any) may build in the scene. */
async function isBuilder(request: FastifyRequest, sceneId: string): Promise<boolean> {
  if (!request.headers.authorization) return false
  return mayBuild(await getSceneAccess(actorFromClaims(request.user), sceneId))
}

/**
 * The scene's scheduled showings and the server clock (LIV-87), as the Hyperfy feed sends them. Showings change the
 * version (the clock doesn't), so a held poll answers when a showing is edited. None: the version stays the snapshot's.
 */
async function withShowings(version: string, scene: Parameters<typeof feedShowings>[0]) {
  const showings = await feedShowings(scene)
  if (!showings.length) return { version, extra: {} }
  return {
    version: createHash('sha256').update(version).update(JSON.stringify(showings)).digest('hex'),
    extra: { showings, serverTime: Date.now() },
  }
}

export default async function arFeedRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (request, reply) => {
    if (request.headers.authorization && !reply.getHeader('Cache-Control')) {
      reply.header('Cache-Control', 'private, no-store')
    }
  })

  app.get<{ Params: { code: string } }>(
    '/api/ar/markers/by-code/:code',
    { config: { scenePass: { sceneFrom: markerSceneByCode, ar: true } } },
    async (request, reply) => {
      if (!(await signInIfPresent(request, reply))) return
      if (!request.params.code || request.params.code.length > 64) return reply.status(404).send({ error: 'not_found' })
      const marker = await markerByCode(request.params.code)
      if (!marker) return reply.status(404).send({ error: 'not_found' })
      if (!marker.published && !(await isBuilder(request, marker.sceneId))) return reply.status(404).send({ error: 'not_found' })
      const body: ArMarkerLookup = {
        spaceId: marker.spaceId,
        floorId: marker.floorId,
        markerId: marker.markerId,
        spaceName: marker.spaceName,
        whereText: marker.whereText,
      }
      return reply.send(body)
    },
  )

  // The Virvi app's ARC lookup: a space marker (by-code's published / builder rule) or the ARC of an event BEAT.
  app.get<{ Params: { code: string } }>('/api/app/arcs/:code', async (request, reply) => {
    if (!(await signInIfPresent(request, reply))) return
    if (!request.params.code || request.params.code.length > 64) return reply.status(404).send({ error: 'not_found' })
    const arc = await lookupArc(request.params.code, (sceneId) => isBuilder(request, sceneId))
    if (!arc) return reply.status(404).send({ error: 'not_found' })
    // A signed-in caller gets the BEAT's card with the ARC (their claim and wallets); anonymous callers get the bare answer
    if (arc.kind === 'beat' && request.user?.kind === 'account') {
      return reply.header('Cache-Control', 'private, no-store').send({ ...arc, card: await appBeatCard(arc.beatId, request.user.id) })
    }
    return reply.send(arc)
  })

  app.get<{ Params: { id: string }; Querystring: { since?: string } }>(
    '/api/ar/spaces/:id/feed',
    // Its own limit, per account or per IP (bad tokens count against the IP); keep polls out of per-request logs.
    { logLevel: 'warn', config: { rateLimit: false, scenePass: { sceneFrom: fromSpace, ar: true } } },
    async (request, reply) => {
      const limit = limiter.take(rateKey(app, request), 1, AR_FEED_LIMIT.capacity, AR_FEED_LIMIT.refillPerSec)
      if (!limit.ok) return reply.status(429).send({ error: 'rate_limited', retryAfter: Math.ceil(limit.retryAfterMs / 1000) })
      if (!(await signInIfPresent(request, reply))) return
      const spaceId = request.params.id
      const sceneId = await spaceScene(spaceId)
      if (!sceneId) return reply.status(404).send({ error: 'not_found' })
      const builder = await isBuilder(request, sceneId)
      await markPresent(request, spaceId)

      return longPoll(
        request,
        reply,
        sceneId,
        request.query.since,
        holdMs,
        async () => {
          const snap = await arSpaceSnapshot(spaceId)
          // Re-checked on every read, so unpublishing ends a visitor's hold with a 404.
          if (!snap || (!snap.space.published && !builder)) return null
          const { version, extra } = await withShowings(snap.version, snap.scene)
          const body: ArFeedResponse = { v: AR_FEED.version, version, space: snap.space, scene: snap.scene, ...extra }
          return { version, body }
        },
        'not_found',
      )
    },
  )

  app.get<{ Params: { id: string }; Querystring: { since?: string } }>(
    '/api/ar/scenes/:id/feed',
    // Shares the space feed's limit; keep polls out of per-request logs.
    { logLevel: 'warn', config: { rateLimit: false, scenePass: { sceneFrom: fromParam('id'), ar: 'personal' } } },
    async (request, reply) => {
      const limit = limiter.take(rateKey(app, request), 1, AR_FEED_LIMIT.capacity, AR_FEED_LIMIT.refillPerSec)
      if (!limit.ok) return reply.status(429).send({ error: 'rate_limited', retryAfter: Math.ceil(limit.retryAfterMs / 1000) })
      if (!(await signInIfPresent(request, reply))) return
      const sceneId = request.params.id
      if (!isUuid(sceneId)) return reply.status(404).send({ error: 'not_found' })
      // Builders only: a visitor, or a signed-in caller who may not build, gets the same 404 as a missing scene.
      if (!(await isBuilder(request, sceneId))) return reply.status(404).send({ error: 'not_found' })

      return longPoll(
        request,
        reply,
        sceneId,
        request.query.since,
        holdMs,
        async () => {
          const snap = await sceneSnapshot(sceneId)
          if (!snap) return null
          const { version, extra } = await withShowings(createHash('sha256').update(JSON.stringify({ scene: snap.scene })).digest('hex'), snap.scene)
          const body: ArSceneFeedResponse = { v: AR_FEED.version, version, scene: snap.scene, ...extra }
          return { version, body }
        },
        'not_found',
      )
    },
  )

  app.post<{ Params: { id: string } }>(
    '/api/ar/spaces/:id/analytics',
    // Public for a published space; its own per-IP limit.
    { logLevel: 'warn', config: { rateLimit: false } },
    async (request, reply) => {
      const limit = analyticsLimiter.take(`ip:${request.ip}`, 1, AR_ANALYTICS_LIMIT.capacity, AR_ANALYTICS_LIMIT.refillPerSec)
      if (!limit.ok) return reply.status(429).send({ error: 'rate_limited', retryAfter: Math.ceil(limit.retryAfterMs / 1000) })
      const space = await getSpace(request.params.id)
      if (!space || !space.published) return reply.status(404).send({ error: 'not_found' })
      const { platform, ...rest } = (request.body ?? {}) as Record<string, unknown>
      if (typeof platform !== 'string' || !AR_ANALYTICS_PLATFORMS.has(platform)) return reply.status(400).send({ error: 'bad_platform' })
      const checked = checkHyperfyAnalyticsBatch(rest, Date.now())
      if (!checked.ok) return reply.status(400).send({ error: checked.error })
      return reply.send(await recordArBatch(space, platform, checked.batch))
    },
  )

  app.post<{ Params: { id: string } }>(
    '/api/ar/spaces/:id/report',
    // Public for a published space; its own per-IP limit. The IP is only the limiter's key: it is not stored.
    { logLevel: 'warn', config: { rateLimit: false } },
    async (request, reply) => {
      const limit = reportLimiter.take(`ip:${request.ip}`, 1, AR_REPORT_LIMIT.capacity, AR_REPORT_LIMIT.refillPerSec)
      if (!limit.ok) return reply.status(429).send({ error: 'rate_limited', retryAfter: Math.ceil(limit.retryAfterMs / 1000) })
      const space = await getSpace(request.params.id)
      if (!space || !space.published) return reply.status(404).send({ error: 'not_found' })
      const { reason, platform } = (request.body ?? {}) as Record<string, unknown>
      if (typeof reason !== 'string' || !AR_REPORT_REASONS.has(reason)) return reply.status(400).send({ error: 'bad_reason' })
      if (typeof platform !== 'string' || !AR_ANALYTICS_PLATFORMS.has(platform)) return reply.status(400).send({ error: 'bad_platform' })
      await createArReport(space, reason, platform)
      return reply.status(201).send({ ok: true })
    },
  )
}
