import type { FastifyInstance } from 'fastify'
import { eq, and, inArray, gte, lt, lte, isNull, isNotNull, or, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import {
  adEvents,
  analyticsScenes,
  analyticsSessions,
  beatClaims,
  beatScenes,
  events,
  eventSceneLinks,
  eventGiveawayLinks,
  giveawayClaims,
  giveaways,
  locationSetups,
  raffleDraws,
  raffles,
  sceneElements,
  scenePresets,
  scenes,
} from '../db/schema.js'
import { eventAttendance, type AttendanceSession } from '../analytics/event-attendance.js'
import { dropEventSchedules, eventPresetSchedules, syncEventSchedules } from '../scenes/preset-schedules.js'
import { eventShowings, releaseEventShowings, syncEventShowings } from '../scenes/showings.js'
import { authenticate } from '../middleware/auth.js'
import { isAdminRequest } from '../auth/admin.js'
import { getSceneAccess, hasScope, isFullAccess } from '../auth/permissions.js'
import { actorFromClaims, type Actor } from '../auth/actor.js'
import { isUuid } from '../auth/scene-from.js'
import {
  deleteEventCover,
  EVENT_COVER_BODY_LIMIT,
  EVENT_COVER_MAX_BYTES,
  EventCoverError,
  setEventCoverFromLibrary,
  uploadEventCover,
} from '../events/cover.js'
import {
  getEventLocations,
  LocationError,
  saveEventLocations,
  type EventLocationsBundle,
  type ExplicitLocationInput,
} from '../events/locations.js'
import { clearPublicEventsCache } from './public-events.js'

interface CreateEventBody {
  name: string
  description?: string
  startTime?: string
  endTime?: string
  timezone?: string
}

interface UpdateEventBody {
  name?: string
  description?: string
  startTime?: string
  endTime?: string
  timezone?: string
}

/** Who may read and change an event: its owner, or an admin (the rule every event route uses). */
export const mayUseEvent = (event: { ownerId: string }, user: { id: string; role: string }) => event.ownerId === user.id || user.role === 'admin'

async function loadEventAttendance(
  eventId: string,
  from: Date,
  to: Date,
  actor: Actor,
) {
  if (to <= from) return eventAttendance(from, from, [], 0)
  const linked = await db
    .select({ id: scenes.id })
    .from(eventSceneLinks)
    .innerJoin(scenes, eq(scenes.id, eventSceneLinks.sceneId))
    .where(and(eq(eventSceneLinks.eventId, eventId), isNull(scenes.deletedAt)))
  const readable: string[] = []
  for (const { id } of linked) if (hasScope(await getSceneAccess(actor, id), 'analytics.view')) readable.push(id)
  const tenures = readable.length
    ? await db
        .select({ setup: locationSetups, title: analyticsScenes.title, worldName: analyticsScenes.worldName, locationKey: analyticsScenes.locationKey })
        .from(locationSetups)
        .innerJoin(analyticsScenes, eq(analyticsScenes.id, locationSetups.analyticsSceneId))
        .where(and(inArray(locationSetups.virviSceneId, readable), lt(locationSetups.startedAt, to), or(isNull(locationSetups.endedAt), gte(locationSetups.endedAt, from))))
    : []

  const sessions: AttendanceSession[] = []
  for (const t of tenures) {
    const until = t.setup.endedAt && t.setup.endedAt < to ? t.setup.endedAt : to
    const rows = await db
      .select()
      .from(analyticsSessions)
      .where(and(
        eq(analyticsSessions.sceneId, t.setup.analyticsSceneId),
        gte(analyticsSessions.startedAt, t.setup.startedAt),
        lt(analyticsSessions.startedAt, until),
        sql`coalesce(${analyticsSessions.endedAt}, ${analyticsSessions.lastSeenAt}) >= ${from.toISOString()}::timestamptz`,
      ))
      .limit(50_000)
    const location = t.title || t.worldName || t.locationKey
    for (const r of rows) {
      const end = r.endedAt ?? r.lastSeenAt
      sessions.push({
        location,
        visitorKey: r.visitorHash,
        visitorId: r.visitorHash.slice(0, 16),
        displayName: r.displayName,
        wallet: r.wallet,
        verified: r.verified,
        isGuest: r.isGuest,
        startedAt: r.startedAt,
        endAt: end < until ? end : until,
      })
    }
  }
  return eventAttendance(from, to, sessions, new Set(tenures.map((t) => t.setup.analyticsSceneId)).size)
}

const EVENT_NAME_MAX = 200
const EVENT_DESC_MAX = 10_000
const EVENT_TZ_MAX = 100

function parseOptionalDate(value: unknown, field: string): { ok: true; value: Date | null } | { ok: false; error: string } {
  if (value === null || value === '') return { ok: true, value: null }
  if (typeof value !== 'string') return { ok: false, error: `${field} must be a valid date string` }
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return { ok: false, error: `${field} must be a valid date string` }
  return { ok: true, value: d }
}

export default async function eventRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate)
  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  // ── GET /api/events — list user's events ──────────────────────────────────

  app.get('/api/events', async (request, reply) => {
    const userEvents = await db.query.events.findMany({
      where: eq(events.ownerId, request.user.id),
      orderBy: (e, { desc }) => [desc(e.updatedAt)],
    })
    return reply.send({ events: userEvents })
  })

  // ── POST /api/events — create event ───────────────────────────────────────

  app.post<{ Body: CreateEventBody }>('/api/events', async (request, reply) => {
    const body = (request.body ?? {}) as unknown as Record<string, unknown>
    const rawName = typeof body.name === 'string' ? body.name.trim() : ''
    if (!rawName || rawName.length > EVENT_NAME_MAX) {
      return reply.status(400).send({ error: `name is required (1-${EVENT_NAME_MAX} characters)` })
    }
    if (body.description !== undefined && body.description !== null && (typeof body.description !== 'string' || body.description.length > EVENT_DESC_MAX)) {
      return reply.status(400).send({ error: `description must be a string up to ${EVENT_DESC_MAX} characters` })
    }
    if (body.timezone !== undefined && body.timezone !== null && (typeof body.timezone !== 'string' || body.timezone.length > EVENT_TZ_MAX)) {
      return reply.status(400).send({ error: `timezone must be a string up to ${EVENT_TZ_MAX} characters` })
    }
    const parsedStart = body.startTime !== undefined ? parseOptionalDate(body.startTime, 'startTime') : { ok: true as const, value: null }
    if (!parsedStart.ok) return reply.status(400).send({ error: parsedStart.error })
    const parsedEnd = body.endTime !== undefined ? parseOptionalDate(body.endTime, 'endTime') : { ok: true as const, value: null }
    if (!parsedEnd.ok) return reply.status(400).send({ error: parsedEnd.error })

    const [event] = await db
      .insert(events)
      .values({
        ownerId: request.user.id,
        orgId: request.user.orgId ?? null,
        name: rawName,
        description: typeof body.description === 'string' && body.description ? body.description : null,
        startTime: parsedStart.value,
        endTime: parsedEnd.value,
        timezone: typeof body.timezone === 'string' && body.timezone.trim() ? body.timezone.trim() : 'UTC',
      })
      .returning()

    let locationsBundle: EventLocationsBundle | null = null
    if (Array.isArray(body.locations) && body.locations.length > 0) {
      try {
        locationsBundle = await saveEventLocations(event.id, request.user.id, {
          locations: body.locations as ExplicitLocationInput[],
        })
      } catch (err) {
        await db.delete(events).where(eq(events.id, event.id)).catch(() => {})
        if (err instanceof LocationError) {
          return reply.status(err.status).send({ error: err.code, message: err.message })
        }
        throw err
      }
    }

    return reply.status(201).send({ event, ...(locationsBundle ? { locations: locationsBundle } : {}) })
  })

  // ── GET /api/events/:eventId — get event with linked scenes & giveaways ──

  app.get<{ Params: { eventId: string } }>(
    '/api/events/:eventId',
    async (request, reply) => {
      const { eventId } = request.params
      if (!isUuid(eventId)) return reply.status(404).send({ error: 'Event not found' })

      const event = await db.query.events.findFirst({
        where: eq(events.id, eventId),
        with: {
          sceneLinks: {
            with: { scene: true },
          },
          giveawayLinks: {
            // Never the giveaway wallet's sealed key (LIV-194)
            with: { giveaway: { columns: { walletKeyEnc: false } } },
          },
        },
      })

      if (!event) return reply.status(404).send({ error: 'Event not found' })
      if (!mayUseEvent(event, request.user)) {
        return reply.status(403).send({ error: 'Forbidden' })
      }

      // A deleted scene (LIV-83) drops out of its events until it's restored
      event.sceneLinks = event.sceneLinks.filter((l) => !l.scene?.deletedAt)
      // Scheduled presets that follow this event, and the presets of its scenes to pick from (LIV-86)
      const sceneIds = event.sceneLinks.map((l) => l.sceneId)
      const scenePresetRows = sceneIds.length
        ? await db.select({ id: scenePresets.id, sceneId: scenePresets.sceneId, name: scenePresets.name }).from(scenePresets).where(inArray(scenePresets.sceneId, sceneIds))
        : []
      const [presetSchedules, showings, locations] = await Promise.all([
        eventPresetSchedules(eventId),
        eventShowings(eventId),
        getEventLocations(eventId),
      ])
      return reply.send({ event, presetSchedules, scenePresets: scenePresetRows, showings, locations })
    },
  )

  // ── GET /api/events/:eventId/attendance — who came during the event (LIV-38) ──

  app.get<{ Params: { eventId: string } }>('/api/events/:eventId/attendance', async (request, reply) => {
    const { eventId } = request.params
    if (!isUuid(eventId)) return reply.status(404).send({ error: 'Event not found' })
    const event = await db.query.events.findFirst({ where: eq(events.id, eventId) })
    if (!event) return reply.status(404).send({ error: 'Event not found' })
    if (!mayUseEvent(event, request.user)) {
      return reply.status(403).send({ error: 'Forbidden' })
    }
    if (!event.startTime || !event.endTime) {
      return reply.status(400).send({ error: 'Set a start and end time on the event to see who came.' })
    }
    const from = event.startTime
    const now = new Date()
    const to = event.endTime < now ? event.endTime : now
    return reply.send(await loadEventAttendance(eventId, from, to, actorFromClaims(request.user)))
  })

  // ── GET /api/events/:eventId/report — post-event summary (IA-4 / LIV-263) ─

  app.get<{ Params: { eventId: string } }>('/api/events/:eventId/report', async (request, reply) => {
    const { eventId } = request.params
    if (!isUuid(eventId)) return reply.status(404).send({ error: 'Event not found' })
    const event = await db.query.events.findFirst({ where: eq(events.id, eventId) })
    if (!event) return reply.status(404).send({ error: 'Event not found' })
    if (!mayUseEvent(event, request.user)) {
      return reply.status(403).send({ error: 'Forbidden' })
    }

    const actor = actorFromClaims(request.user)
    const linkedSpaces = await db
      .select({ id: scenes.id, name: scenes.name, activePresetId: scenes.activePresetId })
      .from(eventSceneLinks)
      .innerJoin(scenes, eq(scenes.id, eventSceneLinks.sceneId))
      .where(and(eq(eventSceneLinks.eventId, eventId), isNull(scenes.deletedAt)))
    const spaceIds = linkedSpaces.map((s) => s.id)
    const activePresetIds = linkedSpaces.map((s) => s.activePresetId).filter((id): id is string => !!id)

    const now = new Date()
    const windowReady = !!(event.startTime && event.endTime)
    const from = event.startTime ?? null
    const to = event.endTime ? (event.endTime < now ? event.endTime : now) : null

    const attendance =
      from && to
        ? await loadEventAttendance(eventId, from, to, actor)
        : null

    const byLocationMap = new Map<string, number>()
    if (attendance) {
      for (const a of attendance.attendees) {
        byLocationMap.set(a.location, (byLocationMap.get(a.location) ?? 0) + 1)
      }
    }

    // BEAT claims on linked scenes (during window when set)
    let beatClaimsCount = 0
    if (spaceIds.length > 0) {
      const linkedBeats = await db
        .select({ beatId: beatScenes.beatId })
        .from(beatScenes)
        .where(inArray(beatScenes.sceneId, spaceIds))
      const beatIds = [...new Set(linkedBeats.map((b) => b.beatId))]
      if (beatIds.length > 0) {
        const conds = [
          inArray(beatClaims.beatId, beatIds),
          or(inArray(beatClaims.status, ['claimed', 'minting', 'minted', 'waiting']), isNotNull(beatClaims.claimedAt)),
        ]
        if (from && to && to > from) {
          conds.push(sql`coalesce(${beatClaims.claimedAt}, ${beatClaims.createdAt}) >= ${from.toISOString()}::timestamptz`)
          conds.push(sql`coalesce(${beatClaims.claimedAt}, ${beatClaims.createdAt}) <= ${to.toISOString()}::timestamptz`)
        }
        const [{ n }] = await db
          .select({ n: sql<number>`count(*)::int` })
          .from(beatClaims)
          .where(and(...conds))
        beatClaimsCount = Number(n ?? 0)
      }
    }

    // Drop / Giveaway claims linked to this event
    let dropClaimsCount = 0
    const linkedGiveaways = await db
      .select({ giveawayId: eventGiveawayLinks.giveawayId })
      .from(eventGiveawayLinks)
      .where(eq(eventGiveawayLinks.eventId, eventId))
    const giveawayIds = linkedGiveaways.map((g) => g.giveawayId)
    if (giveawayIds.length > 0) {
      const conds = [
        inArray(giveawayClaims.giveawayId, giveawayIds),
        or(inArray(giveawayClaims.status, ['waiting', 'minting', 'sent']), isNotNull(giveawayClaims.claimedAt)),
      ]
      if (from && to && to > from) {
        conds.push(sql`coalesce(${giveawayClaims.claimedAt}, ${giveawayClaims.createdAt}) >= ${from.toISOString()}::timestamptz`)
        conds.push(sql`coalesce(${giveawayClaims.claimedAt}, ${giveawayClaims.createdAt}) <= ${to.toISOString()}::timestamptz`)
      }
      const [{ n }] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(giveawayClaims)
        .where(and(...conds))
      dropClaimsCount = Number(n ?? 0)
    }

    // Raffles drawn & winners on linked scenes
    let rafflesDrawn = 0
    let raffleWinners = 0
    if (spaceIds.length > 0) {
      const conds = [inArray(raffles.sceneId, spaceIds)]
      if (from && to && to > from) {
        conds.push(gte(raffleDraws.drawnAt, from))
        conds.push(lte(raffleDraws.drawnAt, to))
      }
      const draws = await db
        .select({ winnerEntryIds: raffleDraws.winnerEntryIds })
        .from(raffleDraws)
        .innerJoin(raffles, eq(raffles.id, raffleDraws.raffleId))
        .where(and(...conds))
      rafflesDrawn = draws.length
      raffleWinners = draws.reduce((sum, d) => sum + (d.winnerEntryIds?.length ?? 0), 0)
    }

    // Ad impressions on linked scenes
    let adImpressions = 0
    let verifiedAdImpressions = 0
    if (spaceIds.length > 0) {
      const conds = [inArray(adEvents.sceneId, spaceIds)]
      if (from && to && to > from) {
        conds.push(gte(adEvents.occurredAt, from))
        conds.push(lte(adEvents.occurredAt, to))
      }
      const [row] = await db
        .select({
          total: sql<number>`count(*)::int`,
          verified: sql<number>`count(*) filter (where ${adEvents.verified})::int`,
        })
        .from(adEvents)
        .where(and(...conds))
      adImpressions = Number(row?.total ?? 0)
      verifiedAdImpressions = Number(row?.verified ?? 0)
    }

    // Whether any linked scene has an ad_space element placed on its active preset
    let hasAdSpaces = false
    if (activePresetIds.length > 0) {
      const [row] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(sceneElements)
        .where(and(inArray(sceneElements.presetId, activePresetIds), eq(sceneElements.type, 'ad_space')))
      hasAdSpaces = Number(row?.n ?? 0) > 0
    }

    return reply.send({
      event: {
        id: event.id,
        name: event.name,
        description: event.description,
        startTime: event.startTime,
        endTime: event.endTime,
        timezone: event.timezone,
      },
      windowReady,
      spaces: linkedSpaces.map((s) => ({ id: s.id, name: s.name })),
      hasAdSpaces,
      attendance: attendance
        ? {
            locations: attendance.locations,
            visitors: attendance.totals.visitors,
            verifiedVisitors: attendance.totals.verifiedVisitors,
            peakConcurrent: attendance.totals.peakConcurrent,
            avgSecondsPresent: attendance.totals.avgSecondsPresent,
            byLocation: [...byLocationMap.entries()].map(([location, visitors]) => ({ location, visitors })),
          }
        : {
            locations: 0,
            visitors: 0,
            verifiedVisitors: 0,
            peakConcurrent: 0,
            avgSecondsPresent: 0,
            byLocation: [],
          },
      rewards: {
        beatClaims: beatClaimsCount,
        dropClaims: dropClaimsCount,
        rafflesDrawn,
        raffleWinners,
      },
      ads: {
        impressions: adImpressions,
        verifiedImpressions: verifiedAdImpressions,
      },
    })
  })

  // ── PUT /api/events/:eventId — update event ──────────────────────────────

  app.put<{ Params: { eventId: string }; Body: UpdateEventBody }>(
    '/api/events/:eventId',
    async (request, reply) => {
      const { eventId } = request.params
      if (!isUuid(eventId)) return reply.status(404).send({ error: 'Event not found' })
      const body = (request.body ?? {}) as unknown as Record<string, unknown>

      const event = await db.query.events.findFirst({ where: eq(events.id, eventId) })
      if (!event) return reply.status(404).send({ error: 'Event not found' })
      if (!mayUseEvent(event, request.user)) {
        return reply.status(403).send({ error: 'Forbidden' })
      }

      const updates: Record<string, unknown> = { updatedAt: new Date() }
      if (body.name !== undefined) {
        const trimmed = typeof body.name === 'string' ? body.name.trim() : ''
        if (!trimmed || trimmed.length > EVENT_NAME_MAX) {
          return reply.status(400).send({ error: `name must be 1-${EVENT_NAME_MAX} characters` })
        }
        updates.name = trimmed
      }
      if (body.description !== undefined) {
        if (body.description !== null && (typeof body.description !== 'string' || body.description.length > EVENT_DESC_MAX)) {
          return reply.status(400).send({ error: `description must be a string up to ${EVENT_DESC_MAX} characters` })
        }
        updates.description = body.description
      }
      if (body.startTime !== undefined) {
        const parsed = parseOptionalDate(body.startTime, 'startTime')
        if (!parsed.ok) return reply.status(400).send({ error: parsed.error })
        updates.startTime = parsed.value
      }
      if (body.endTime !== undefined) {
        const parsed = parseOptionalDate(body.endTime, 'endTime')
        if (!parsed.ok) return reply.status(400).send({ error: parsed.error })
        updates.endTime = parsed.value
      }
      if (body.timezone !== undefined) {
        if (typeof body.timezone !== 'string' || !body.timezone.trim() || body.timezone.length > EVENT_TZ_MAX) {
          return reply.status(400).send({ error: `timezone must be a non-empty string up to ${EVENT_TZ_MAX} characters` })
        }
        updates.timezone = body.timezone.trim()
      }

      const [updated] = await db.update(events).set(updates).where(eq(events.id, eventId)).returning()
      if (body.startTime !== undefined || body.endTime !== undefined || body.timezone !== undefined) {
        await syncEventSchedules(eventId)
        await syncEventShowings(eventId)
      }
      clearPublicEventsCache()
      return reply.send({ event: updated })
    },
  )

  // ── DELETE /api/events/:eventId ───────────────────────────────────────────

  app.delete<{ Params: { eventId: string } }>(
    '/api/events/:eventId',
    async (request, reply) => {
      const { eventId } = request.params
      if (!isUuid(eventId)) return reply.status(404).send({ error: 'Event not found' })

      const event = await db.query.events.findFirst({ where: eq(events.id, eventId) })
      if (!event) return reply.status(404).send({ error: 'Event not found' })
      if (!mayUseEvent(event, request.user)) {
        return reply.status(403).send({ error: 'Forbidden' })
      }

      await releaseEventShowings(eventId) // paused, not deleted: their programmes stay
      await db.delete(events).where(eq(events.id, eventId))
      return reply.status(204).send()
    },
  )

  // ── POST /api/events/:eventId/link-scene ──────────────────────────────────

  app.post<{ Params: { eventId: string }; Body: { sceneId?: string } }>(
    '/api/events/:eventId/link-scene',
    async (request, reply) => {
      const { eventId } = request.params
      const { sceneId } = (request.body ?? {}) as { sceneId?: string }

      if (!sceneId || typeof sceneId !== 'string') {
        return reply.status(400).send({ error: 'sceneId is required' })
      }
      if (!isUuid(eventId)) return reply.status(404).send({ error: 'Event not found' })

      const event = await db.query.events.findFirst({ where: eq(events.id, eventId) })
      if (!event) return reply.status(404).send({ error: 'Event not found' })
      if (!mayUseEvent(event, request.user)) {
        return reply.status(403).send({ error: 'Forbidden' })
      }

      // Linking pulls the scene into the event's broadcasts, so the caller must run the scene themselves.
      if (!isUuid(sceneId)) return reply.status(400).send({ error: 'sceneId must be a UUID' })
      if (!isFullAccess(await getSceneAccess(actorFromClaims(request.user), sceneId))) {
        return reply.status(404).send({ error: 'Scene not found' })
      }

      const [link] = await db
        .insert(eventSceneLinks)
        .values({ eventId, sceneId })
        .onConflictDoNothing()
        .returning()

      return reply.status(201).send({ link: link || { eventId, sceneId } })
    },
  )

  // ── POST /api/events/:eventId/link-giveaway ──────────────────────────────

  app.post<{ Params: { eventId: string }; Body: { giveawayId?: string } }>(
    '/api/events/:eventId/link-giveaway',
    async (request, reply) => {
      const { eventId } = request.params
      const { giveawayId } = (request.body ?? {}) as { giveawayId?: string }

      if (!giveawayId || typeof giveawayId !== 'string') {
        return reply.status(400).send({ error: 'giveawayId is required' })
      }
      if (!isUuid(eventId)) return reply.status(404).send({ error: 'Event not found' })

      const event = await db.query.events.findFirst({ where: eq(events.id, eventId) })
      if (!event) return reply.status(404).send({ error: 'Event not found' })
      if (!mayUseEvent(event, request.user)) {
        return reply.status(403).send({ error: 'Forbidden' })
      }

      if (!isUuid(giveawayId)) return reply.status(400).send({ error: 'giveawayId must be a UUID' })
      const giveaway = await db.query.giveaways.findFirst({ where: eq(giveaways.id, giveawayId), columns: { ownerId: true } })
      if (!giveaway || (giveaway.ownerId !== request.user.id && !(await isAdminRequest(request)))) {
        return reply.status(404).send({ error: 'Giveaway not found' })
      }

      const [link] = await db
        .insert(eventGiveawayLinks)
        .values({ eventId, giveawayId })
        .onConflictDoNothing()
        .returning()

      return reply.status(201).send({ link: link || { eventId, giveawayId } })
    },
  )

  // ── DELETE /api/events/:eventId/unlink-scene/:sceneId ─────────────────────

  app.delete<{ Params: { eventId: string; sceneId: string } }>(
    '/api/events/:eventId/unlink-scene/:sceneId',
    async (request, reply) => {
      const { eventId, sceneId } = request.params
      if (!isUuid(eventId)) return reply.status(404).send({ error: 'Event not found' })

      const event = await db.query.events.findFirst({ where: eq(events.id, eventId) })
      if (!event) return reply.status(404).send({ error: 'Event not found' })
      if (!mayUseEvent(event, request.user)) {
        return reply.status(403).send({ error: 'Forbidden' })
      }

      if (isUuid(sceneId)) {
        await db
          .delete(eventSceneLinks)
          .where(
            and(
              eq(eventSceneLinks.eventId, eventId),
              eq(eventSceneLinks.sceneId, sceneId),
            ),
          )
        await dropEventSchedules(eventId, sceneId)
        await releaseEventShowings(eventId, sceneId)
      }

      return reply.status(204).send()
    },
  )

  // ── DELETE /api/events/:eventId/unlink-giveaway/:giveawayId ───────────────

  app.delete<{ Params: { eventId: string; giveawayId: string } }>(
    '/api/events/:eventId/unlink-giveaway/:giveawayId',
    async (request, reply) => {
      const { eventId, giveawayId } = request.params
      if (!isUuid(eventId)) return reply.status(404).send({ error: 'Event not found' })

      const event = await db.query.events.findFirst({ where: eq(events.id, eventId) })
      if (!event) return reply.status(404).send({ error: 'Event not found' })
      if (!mayUseEvent(event, request.user)) {
        return reply.status(403).send({ error: 'Forbidden' })
      }

      if (isUuid(giveawayId)) {
        await db
          .delete(eventGiveawayLinks)
          .where(
            and(
              eq(eventGiveawayLinks.eventId, eventId),
              eq(eventGiveawayLinks.giveawayId, giveawayId),
            ),
          )
      }

      return reply.status(204).send()
    },
  )

  // ── POST /api/events/:eventId/image — upload or pick 2:1 event cover (LIV-289) ──

  app.post<{
    Params: { eventId: string }
    Body: { data?: unknown; mediaAssetId?: unknown; variant?: unknown }
  }>(
    '/api/events/:eventId/image',
    {
      bodyLimit: EVENT_COVER_BODY_LIMIT,
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const { eventId } = request.params
      if (!isUuid(eventId)) return reply.status(404).send({ error: 'Event not found' })

      const event = await db.query.events.findFirst({ where: eq(events.id, eventId) })
      if (!event) return reply.status(404).send({ error: 'Event not found' })
      if (!mayUseEvent(event, request.user)) {
        return reply.status(403).send({ error: 'Forbidden' })
      }

      const body = request.body ?? {}
      const variant = body.variant === 'vertical' ? 'vertical' : 'primary'

      try {
        let updated
        if (typeof body.mediaAssetId === 'string' && body.mediaAssetId.trim()) {
          const isAdmin = await isAdminRequest(request)
          updated = await setEventCoverFromLibrary(
            eventId,
            { id: request.user.id, isAdmin },
            body.mediaAssetId.trim(),
            variant,
          )
        } else if (typeof body.data === 'string' && body.data.trim()) {
          const rawBase64 = body.data.trim().replace(/^data:image\/[a-z0-9+.-]+;base64,/i, '')
          if (rawBase64.length > Math.ceil((EVENT_COVER_MAX_BYTES * 4) / 3) + 16) {
            return reply.status(413).send({ error: 'too_large', message: 'The cover image is over 10 MB. Use a smaller file.' })
          }
          const buf = Buffer.from(rawBase64, 'base64')
          updated = await uploadEventCover(eventId, event.ownerId, buf, variant)
        } else {
          return reply.status(400).send({ error: 'bad_request', message: 'Provide a base64 image or a mediaAssetId from My Library.' })
        }
        clearPublicEventsCache()
        return reply.send({ event: updated })
      } catch (err) {
        if (err instanceof EventCoverError) {
          return reply.status(err.status).send({ error: err.code, message: err.message })
        }
        throw err
      }
    },
  )

  // ── DELETE /api/events/:eventId/image — remove event cover (LIV-289) ──────

  app.delete<{ Params: { eventId: string }; Querystring: { variant?: string } }>(
    '/api/events/:eventId/image',
    async (request, reply) => {
      const { eventId } = request.params
      if (!isUuid(eventId)) return reply.status(404).send({ error: 'Event not found' })

      const event = await db.query.events.findFirst({ where: eq(events.id, eventId) })
      if (!event) return reply.status(404).send({ error: 'Event not found' })
      if (!mayUseEvent(event, request.user)) {
        return reply.status(403).send({ error: 'Forbidden' })
      }

      const variant =
        request.query.variant === 'vertical'
          ? 'vertical'
          : request.query.variant === 'all'
            ? 'all'
            : 'primary'
      const updated = await deleteEventCover(eventId, variant)
      clearPublicEventsCache()
      return reply.send({ event: updated })
    },
  )

  // ── GET /api/events/:eventId/locations — derived + explicit locations (LIV-289) ──

  app.get<{ Params: { eventId: string } }>(
    '/api/events/:eventId/locations',
    async (request, reply) => {
      const { eventId } = request.params
      if (!isUuid(eventId)) return reply.status(404).send({ error: 'Event not found' })

      const event = await db.query.events.findFirst({ where: eq(events.id, eventId) })
      if (!event) return reply.status(404).send({ error: 'Event not found' })
      if (!mayUseEvent(event, request.user)) {
        return reply.status(403).send({ error: 'Forbidden' })
      }

      return reply.send(await getEventLocations(eventId))
    },
  )

  // ── PUT /api/events/:eventId/locations — update explicit locations & hidden derived ──

  app.put<{
    Params: { eventId: string }
    Body: { locations?: ExplicitLocationInput[]; hiddenDerived?: unknown }
  }>(
    '/api/events/:eventId/locations',
    async (request, reply) => {
      const { eventId } = request.params
      if (!isUuid(eventId)) return reply.status(404).send({ error: 'Event not found' })

      const event = await db.query.events.findFirst({ where: eq(events.id, eventId) })
      if (!event) return reply.status(404).send({ error: 'Event not found' })
      if (!mayUseEvent(event, request.user)) {
        return reply.status(403).send({ error: 'Forbidden' })
      }

      try {
        const bundle = await saveEventLocations(eventId, request.user.id, request.body ?? {})
        clearPublicEventsCache()
        return reply.send(bundle)
      } catch (err) {
        if (err instanceof LocationError) {
          return reply.status(err.status).send({ error: err.code, message: err.message })
        }
        throw err
      }
    },
  )
}
