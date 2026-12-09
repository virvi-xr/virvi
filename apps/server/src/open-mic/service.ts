/**
 * Open Mic for Venues & Scenes service (LIV-288):
 * - Recurring series & automatic upcoming occurrence generation
 * - Configurable advance sign-up window, max/min set length, and self-service lineup + waitlist promotion
 * - Multi-key RTMP stream key minting & private soundcheck preview with concurrency cap
 * - Crew controls (Sound / Lighting / VJ / Host / Co-host): soundcheck pass, cut-to-stage, reorder, timer extend/pause/end
 * - Scoped backstage chat & 1-click crew cues
 */
import { randomBytes } from 'node:crypto'
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import {
  DEFAULT_OPEN_MIC_CONFIG,
  OPEN_MIC_CREW_ROLES,
  findOpenMicCue,
  isOpenMicControlMode,
  isOpenMicFrequency,
  isOpenMicSessionStatus,
  isOpenMicSlotStatus,
  type OpenMicControlMode,
  type OpenMicCrewRole,
  type OpenMicFrequency,
  type OpenMicSessionStatus,
  type OpenMicSlotStatus,
  type PublicOpenMicSnapshot,
} from '@virvixr/shared'
import { db } from '../db/connection.js'
import {
  eventSceneLinks,
  events,
  openMicMessages,
  openMicSeries,
  openMicSessions,
  openMicSlots,
  sceneElements,
  scenePresets,
  scenes,
  users,
  venues,
} from '../db/schema.js'
import { isUuid } from '../auth/scene-from.js'
import { publishElementChanged, publishStreamStatus, publishVenueEvent } from '../realtime/bus.js'
import { isFullAccess, type SceneAccess } from '../auth/permissions.js'

export class OpenMicError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message)
  }
}

const SOUNDCHECK_LEAD_MS = 60 * 60_000 // stream keys activate up to 60 min before start (or anytime session is soundcheck/live)
const MAX_CONCURRENT_INGESTS_PER_SESSION = 4 // 1 live + up to 3 soundchecking performers

const rtmpIngestBase = () => (process.env.RTMP_INGEST_URL || 'rtmp://localhost:1935/live').replace(/\/+$/, '')
const hlsBaseUrl = () => (process.env.HLS_BASE_URL || 'http://localhost:8000/streams').replace(/\/+$/, '')
export const openMicPlaylistUrl = (playbackId: string) => `${hlsBaseUrl()}/${playbackId}/playlist.m3u8`

const CONTROL_RE = /[\x00-\x1f\x7f]/
const TIME_HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

function cleanText(raw: unknown, field: string, max: number, required: boolean): string {
  if (raw === undefined || raw === null) {
    if (required) throw new OpenMicError(400, 'invalid_input', `${field} is required`)
    return ''
  }
  if (typeof raw !== 'string') throw new OpenMicError(400, 'invalid_input', `${field} must be text`)
  const trimmed = raw.trim()
  if (required && !trimmed) throw new OpenMicError(400, 'invalid_input', `${field} is required`)
  if (trimmed.length > max || CONTROL_RE.test(trimmed)) {
    throw new OpenMicError(400, 'invalid_input', `${field} must be at most ${max} characters without control characters`)
  }
  return trimmed
}

function cleanInt(raw: unknown, field: string, min: number, max: number, fallback: number): number {
  if (raw === undefined || raw === null || raw === '') return fallback
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new OpenMicError(400, 'invalid_input', `${field} must be a whole number between ${min} and ${max}`)
  }
  return n
}

/** Resolves a caller's Open Mic crew role on a scene, or null if they are not crew. */
export function resolveCrewRole(access: SceneAccess): OpenMicCrewRole | null {
  if (isFullAccess(access)) return access.level === 'cohost' ? 'cohost' : 'host'
  if (access.level === 'editor') return 'cohost'
  if (access.level === 'grant' && access.booking) {
    const r = access.booking.role
    if ((OPEN_MIC_CREW_ROLES as readonly string[]).includes(r)) return r as OpenMicCrewRole
  }
  return null
}

/** Computes upcoming occurrence start times from an initial start date and recurrence frequency. */
export function generateOccurrenceStarts(firstStartsAt: Date, frequency: OpenMicFrequency, count = 4): Date[] {
  if (frequency === 'once') return [firstStartsAt]
  const out: Date[] = []
  for (let i = 0; i < count; i++) {
    if (frequency === 'weekly') {
      out.push(new Date(firstStartsAt.getTime() + i * 7 * 86_400_000))
    } else if (frequency === 'biweekly') {
      out.push(new Date(firstStartsAt.getTime() + i * 14 * 86_400_000))
    } else {
      // Monthly: preserve day-of-month where possible
      const next = new Date(firstStartsAt.getTime())
      next.setUTCMonth(next.getUTCMonth() + i)
      out.push(next)
    }
  }
  return out
}

export interface CreateSeriesInput {
  sceneId: string
  ownerId: string
  orgId?: string | null
  title: unknown
  description?: unknown
  timezone?: unknown
  frequency?: unknown
  startsAt: unknown
  durationMinutes?: unknown
  signupOpensHoursBefore?: unknown
  signupClosesAtStart?: unknown
  maxSetMinutes?: unknown
  minSetMinutes?: unknown
  defaultSetMinutes?: unknown
  bufferMinutes?: unknown
  maxSlots?: unknown
  requireApproval?: unknown
  controlMode?: unknown
  autoAdvanceGraceSeconds?: unknown
  targetElementId?: unknown
  occurrenceCount?: unknown
  createEvents?: unknown
}

export async function createOpenMicSeries(input: CreateSeriesInput, now = new Date()) {
  if (!isUuid(input.sceneId)) throw new OpenMicError(404, 'scene_not_found', 'Scene not found')
  const scene = await db.query.scenes.findFirst({ where: eq(scenes.id, input.sceneId) })
  if (!scene || scene.deletedAt) throw new OpenMicError(404, 'scene_not_found', 'Scene not found')

  const title = cleanText(input.title, 'title', 120, true)
  const description = cleanText(input.description, 'description', 1000, false)
  const timezone = cleanText(input.timezone ?? 'UTC', 'timezone', 100, true)
  const frequency: OpenMicFrequency =
    input.frequency === undefined || input.frequency === null || input.frequency === ''
      ? 'once'
      : isOpenMicFrequency(input.frequency)
        ? input.frequency
        : (() => {
            throw new OpenMicError(400, 'invalid_frequency', 'frequency must be once, weekly, biweekly, or monthly')
          })()

  const firstStart = new Date(String(input.startsAt ?? ''))
  if (Number.isNaN(firstStart.getTime())) throw new OpenMicError(400, 'invalid_starts_at', 'startsAt must be a valid ISO date')
  const durationMinutes = cleanInt(input.durationMinutes, 'durationMinutes', 15, 720, DEFAULT_OPEN_MIC_CONFIG.durationMinutes)
  const signupOpensHoursBefore = cleanInt(
    input.signupOpensHoursBefore,
    'signupOpensHoursBefore',
    0,
    720,
    DEFAULT_OPEN_MIC_CONFIG.signupOpensHoursBefore,
  )
  const signupClosesAtStart = Boolean(input.signupClosesAtStart)
  const minSetMinutes = cleanInt(input.minSetMinutes, 'minSetMinutes', 1, 60, DEFAULT_OPEN_MIC_CONFIG.minSetMinutes)
  const maxSetMinutes = cleanInt(input.maxSetMinutes, 'maxSetMinutes', 3, 60, DEFAULT_OPEN_MIC_CONFIG.maxSetMinutes)
  if (minSetMinutes > maxSetMinutes) {
    throw new OpenMicError(400, 'invalid_set_length', 'minSetMinutes must not exceed maxSetMinutes')
  }
  const defaultSetMinutes = cleanInt(
    input.defaultSetMinutes,
    'defaultSetMinutes',
    minSetMinutes,
    maxSetMinutes,
    Math.min(maxSetMinutes, Math.max(minSetMinutes, DEFAULT_OPEN_MIC_CONFIG.defaultSetMinutes)),
  )
  const bufferMinutes = cleanInt(input.bufferMinutes, 'bufferMinutes', 0, 30, DEFAULT_OPEN_MIC_CONFIG.bufferMinutes)
  const maxSlots = cleanInt(input.maxSlots, 'maxSlots', 1, 100, DEFAULT_OPEN_MIC_CONFIG.maxSlots)
  const requireApproval = Boolean(input.requireApproval)
  const controlMode: OpenMicControlMode =
    input.controlMode === undefined || input.controlMode === null || input.controlMode === ''
      ? DEFAULT_OPEN_MIC_CONFIG.controlMode
      : isOpenMicControlMode(input.controlMode)
        ? input.controlMode
        : (() => {
            throw new OpenMicError(400, 'invalid_control_mode', 'controlMode must be host_marshalled or self_service')
          })()
  const autoAdvanceGraceSeconds = cleanInt(
    input.autoAdvanceGraceSeconds,
    'autoAdvanceGraceSeconds',
    0,
    600,
    DEFAULT_OPEN_MIC_CONFIG.autoAdvanceGraceSeconds,
  )
  const occurrenceCount = cleanInt(input.occurrenceCount, 'occurrenceCount', 1, 8, frequency === 'once' ? 1 : 4)

  let targetElementId: string | null = null
  if (input.targetElementId !== undefined && input.targetElementId !== null && input.targetElementId !== '') {
    if (typeof input.targetElementId !== 'string' || !isUuid(input.targetElementId)) {
      throw new OpenMicError(400, 'invalid_target_element', 'targetElementId must be a valid video screen ID in this scene')
    }
    const [el] = await db
      .select({ id: sceneElements.id })
      .from(sceneElements)
      .innerJoin(scenePresets, eq(sceneElements.presetId, scenePresets.id))
      .where(
        and(
          eq(sceneElements.id, input.targetElementId),
          eq(scenePresets.sceneId, scene.id),
          eq(sceneElements.type, 'video'),
        ),
      )
      .limit(1)
    if (!el) throw new OpenMicError(400, 'invalid_target_element', 'targetElementId must be a video screen in this scene')
    targetElementId = input.targetElementId
  }

  const venue = await db.query.venues.findFirst({ where: eq(venues.sceneId, scene.id), columns: { id: true } })
  const pad = (n: number) => String(n).padStart(2, '0')
  const startTimeLocal = `${pad(firstStart.getUTCHours())}:${pad(firstStart.getUTCMinutes())}`
  const dayOfWeek = firstStart.getUTCDay()

  const [series] = await db
    .insert(openMicSeries)
    .values({
      sceneId: scene.id,
      venueId: venue?.id ?? null,
      ownerId: input.ownerId,
      title,
      description,
      timezone,
      frequency,
      dayOfWeek,
      startTimeLocal: TIME_HHMM_RE.test(startTimeLocal) ? startTimeLocal : '20:00',
      durationMinutes,
      signupOpensHoursBefore,
      signupClosesAtStart,
      maxSetMinutes,
      minSetMinutes,
      defaultSetMinutes,
      bufferMinutes,
      maxSlots,
      requireApproval,
      controlMode,
      autoAdvanceGraceSeconds,
      targetElementId,
      active: true,
      createdAt: now,
      updatedAt: now,
    })
    .returning()

  const starts = generateOccurrenceStarts(firstStart, frequency, occurrenceCount)
  const sessions: Array<typeof openMicSessions.$inferSelect> = []
  for (const startsAt of starts) {
    const endsAt = new Date(startsAt.getTime() + durationMinutes * 60_000)
    const signupOpensAt =
      signupOpensHoursBefore === 0
        ? now
        : new Date(startsAt.getTime() - signupOpensHoursBefore * 3_600_000)

    let eventId: string | null = null
    if (input.createEvents !== false) {
      const [ev] = await db
        .insert(events)
        .values({
          ownerId: input.ownerId,
          orgId: input.orgId ?? null,
          name: title,
          description: description || `Open Mic night at ${scene.name}.`,
          startTime: startsAt,
          endTime: endsAt,
          timezone,
        })
        .returning({ id: events.id })
      await db.insert(eventSceneLinks).values({ eventId: ev.id, sceneId: scene.id })
      eventId = ev.id
    }

    const [session] = await db
      .insert(openMicSessions)
      .values({
        seriesId: series.id,
        sceneId: scene.id,
        venueId: venue?.id ?? null,
        eventId,
        title,
        description,
        timezone,
        startsAt,
        endsAt,
        signupOpensAt,
        signupClosesAtStart,
        maxSetMinutes,
        minSetMinutes,
        defaultSetMinutes,
        bufferMinutes,
        maxSlots,
        requireApproval,
        controlMode,
        autoAdvanceGraceSeconds,
        targetElementId,
        status: 'scheduled',
        createdByUserId: input.ownerId,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    sessions.push(session)
  }

  return { series, sessions }
}

export async function listSceneOpenMic(sceneId: string) {
  if (!isUuid(sceneId)) return { series: [], sessions: [], videoScreens: [] }
  const scene = await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId) })
  if (!scene || scene.deletedAt) return { series: [], sessions: [], videoScreens: [] }

  const [seriesRows, sessionRows, videoScreens] = await Promise.all([
    db.select().from(openMicSeries).where(eq(openMicSeries.sceneId, sceneId)).orderBy(desc(openMicSeries.createdAt)).limit(50),
    db.select().from(openMicSessions).where(eq(openMicSessions.sceneId, sceneId)).orderBy(asc(openMicSessions.startsAt)).limit(100),
    scene.activePresetId
      ? db
          .select({ id: sceneElements.id, name: sceneElements.name })
          .from(sceneElements)
          .where(and(eq(sceneElements.presetId, scene.activePresetId), eq(sceneElements.type, 'video')))
          .orderBy(asc(sceneElements.name))
      : Promise.resolve([]),
  ])

  const slotCounts = new Map<string, { queued: number; waitlist: number }>()
  if (sessionRows.length > 0) {
    const slots = await db
      .select({ sessionId: openMicSlots.sessionId, status: openMicSlots.status })
      .from(openMicSlots)
      .where(inArray(openMicSlots.sessionId, sessionRows.map((s) => s.id)))
    for (const s of slots) {
      const c = slotCounts.get(s.sessionId) ?? { queued: 0, waitlist: 0 }
      if (s.status === 'queued' || s.status === 'on_deck' || s.status === 'live') c.queued++
      else if (s.status === 'waitlist') c.waitlist++
      slotCounts.set(s.sessionId, c)
    }
  }

  return {
    series: seriesRows,
    sessions: sessionRows.map((s) => ({
      ...s,
      queuedCount: slotCounts.get(s.id)?.queued ?? 0,
      waitlistCount: slotCounts.get(s.id)?.waitlist ?? 0,
    })),
    videoScreens,
  }
}

export async function updateOpenMicSeries(
  seriesId: string,
  patch: Partial<{
    title: unknown
    description: unknown
    active: unknown
    maxSetMinutes: unknown
    minSetMinutes: unknown
    signupOpensHoursBefore: unknown
    maxSlots: unknown
    controlMode: unknown
    autoAdvanceGraceSeconds: unknown
  }>,
) {
  if (!isUuid(seriesId)) throw new OpenMicError(404, 'series_not_found', 'Open Mic series not found')
  const [existing] = await db.select().from(openMicSeries).where(eq(openMicSeries.id, seriesId)).limit(1)
  if (!existing) throw new OpenMicError(404, 'series_not_found', 'Open Mic series not found')

  const nextMin = patch.minSetMinutes !== undefined ? cleanInt(patch.minSetMinutes, 'minSetMinutes', 1, 60, existing.minSetMinutes) : existing.minSetMinutes
  const nextMax = patch.maxSetMinutes !== undefined ? cleanInt(patch.maxSetMinutes, 'maxSetMinutes', 3, 60, existing.maxSetMinutes) : existing.maxSetMinutes
  if (nextMin > nextMax) throw new OpenMicError(400, 'invalid_set_length', 'minSetMinutes must not exceed maxSetMinutes')

  let nextControlMode: OpenMicControlMode | undefined
  if (patch.controlMode !== undefined) {
    if (!isOpenMicControlMode(patch.controlMode)) {
      throw new OpenMicError(400, 'invalid_control_mode', 'controlMode must be host_marshalled or self_service')
    }
    nextControlMode = patch.controlMode
  }
  const nextGrace =
    patch.autoAdvanceGraceSeconds !== undefined
      ? cleanInt(patch.autoAdvanceGraceSeconds, 'autoAdvanceGraceSeconds', 0, 600, existing.autoAdvanceGraceSeconds)
      : undefined

  const now = new Date()
  const [updated] = await db
    .update(openMicSeries)
    .set({
      ...(patch.title !== undefined && { title: cleanText(patch.title, 'title', 120, true) }),
      ...(patch.description !== undefined && { description: cleanText(patch.description, 'description', 1000, false) }),
      ...(patch.active !== undefined && { active: Boolean(patch.active) }),
      ...(patch.signupOpensHoursBefore !== undefined && {
        signupOpensHoursBefore: cleanInt(patch.signupOpensHoursBefore, 'signupOpensHoursBefore', 0, 720, existing.signupOpensHoursBefore),
      }),
      ...(patch.maxSlots !== undefined && { maxSlots: cleanInt(patch.maxSlots, 'maxSlots', 1, 100, existing.maxSlots) }),
      ...(nextControlMode !== undefined && { controlMode: nextControlMode }),
      ...(nextGrace !== undefined && { autoAdvanceGraceSeconds: nextGrace }),
      minSetMinutes: nextMin,
      maxSetMinutes: nextMax,
      updatedAt: now,
    })
    .where(eq(openMicSeries.id, seriesId))
    .returning()

  // Propagate controlMode / autoAdvanceGraceSeconds to non-closed sessions in this series
  if (nextControlMode !== undefined || nextGrace !== undefined) {
    await db
      .update(openMicSessions)
      .set({
        ...(nextControlMode !== undefined && { controlMode: nextControlMode }),
        ...(nextGrace !== undefined && { autoAdvanceGraceSeconds: nextGrace }),
        updatedAt: now,
      })
      .where(
        and(
          eq(openMicSessions.seriesId, seriesId),
          inArray(openMicSessions.status, ['scheduled', 'soundcheck', 'live']),
        ),
      )
  }

  return updated
}

/**
 * Deletes an Open Mic series together with all of its sessions (and cascaded slots/messages)
 * plus any Virvi Events rows auto-created for those sessions.
 */
export async function deleteOpenMicSeries(seriesId: string) {
  if (!isUuid(seriesId)) throw new OpenMicError(404, 'series_not_found', 'Open Mic series not found')
  const [existing] = await db.select().from(openMicSeries).where(eq(openMicSeries.id, seriesId)).limit(1)
  if (!existing) throw new OpenMicError(404, 'series_not_found', 'Open Mic series not found')

  const result = await db.transaction(async (tx) => {
    const sessionRows = await tx
      .select({ id: openMicSessions.id, eventId: openMicSessions.eventId })
      .from(openMicSessions)
      .where(eq(openMicSessions.seriesId, seriesId))

    const eventIds = [...new Set(sessionRows.map((s) => s.eventId).filter((id): id is string => Boolean(id)))]

    if (sessionRows.length > 0) {
      await tx.delete(openMicSessions).where(eq(openMicSessions.seriesId, seriesId))
    }
    if (eventIds.length > 0) {
      await tx.delete(events).where(inArray(events.id, eventIds))
    }
    await tx.delete(openMicSeries).where(eq(openMicSeries.id, seriesId))

    return {
      deleted: true as const,
      seriesId,
      sceneId: existing.sceneId,
      deletedSessions: sessionRows.length,
      deletedEvents: eventIds.length,
    }
  })

  return result
}

/** True when a session is in its active pre-show/soundcheck/live window where stream keys may be issued. */
export function isSoundcheckWindowOpen(session: Pick<typeof openMicSessions.$inferSelect, 'status' | 'startsAt' | 'endsAt'>, now = new Date()): boolean {
  if (session.status === 'ended' || session.status === 'cancelled') return false
  if (session.status === 'soundcheck' || session.status === 'live') return true
  return now.getTime() >= session.startsAt.getTime() - SOUNDCHECK_LEAD_MS && now.getTime() < session.endsAt.getTime()
}

/** Ensures up to `maxConcurrentSoundchecks` top active/on-deck slots (plus any live slot) have minted stream keys. */
export async function ensureOnDeckStreamKeys(sessionId: string, now = new Date()): Promise<void> {
  const [session] = await db.select().from(openMicSessions).where(eq(openMicSessions.id, sessionId)).limit(1)
  if (!session || !isSoundcheckWindowOpen(session, now)) return

  const slots = await db
    .select()
    .from(openMicSlots)
    .where(and(eq(openMicSlots.sessionId, sessionId), inArray(openMicSlots.status, ['live', 'on_deck', 'queued'])))
    .orderBy(asc(openMicSlots.position))

  let soundcheckBudget = DEFAULT_OPEN_MIC_CONFIG.maxConcurrentSoundchecks
  for (const slot of slots) {
    if (!slot.approved && slot.status !== 'live') continue
    const eligible = slot.status === 'live' || slot.status === 'on_deck' || soundcheckBudget > 0
    if (slot.status !== 'live' && eligible) soundcheckBudget--
    if (eligible && (!slot.streamKey || !slot.playbackId)) {
      await db
        .update(openMicSlots)
        .set({
          streamKey: slot.streamKey ?? `om_${randomBytes(16).toString('hex')}`,
          playbackId: slot.playbackId ?? `omp_${randomBytes(12).toString('hex')}`,
          updatedAt: now,
        })
        .where(eq(openMicSlots.id, slot.id))
    }
  }
}

function signupEligibility(
  session: typeof openMicSessions.$inferSelect,
  now: Date,
): { open: boolean; reason: string | null } {
  if (session.status === 'ended' || session.status === 'cancelled') {
    return { open: false, reason: `This Open Mic has ${session.status}.` }
  }
  if (now >= session.endsAt) {
    return { open: false, reason: 'This Open Mic has ended.' }
  }
  if (now < session.signupOpensAt) {
    return { open: false, reason: `Sign-ups open at ${session.signupOpensAt.toISOString()}.` }
  }
  if (session.signupClosesAtStart && now >= session.startsAt) {
    return { open: false, reason: 'Sign-ups closed when the show started.' }
  }
  return { open: true, reason: null }
}

/** Returns the live, non-deleted scene whose owner is not suspended, or null. */
async function activeOpenMicScene(sceneId: string): Promise<{ id: string; name: string } | null> {
  const [row] = await db
    .select({ id: scenes.id, name: scenes.name })
    .from(scenes)
    .innerJoin(users, eq(users.id, scenes.ownerId))
    .where(and(eq(scenes.id, sceneId), isNull(scenes.deletedAt), isNull(users.suspendedAt)))
    .limit(1)
  return row ?? null
}

/** Promotes the next approved queued slot to `on_deck` if none is already on deck, returning its ID. */
async function promoteNextOnDeck(sessionId: string, now: Date): Promise<string | null> {
  const active = await db
    .select({ id: openMicSlots.id, status: openMicSlots.status, approved: openMicSlots.approved })
    .from(openMicSlots)
    .where(and(eq(openMicSlots.sessionId, sessionId), inArray(openMicSlots.status, ['on_deck', 'queued'])))
    .orderBy(asc(openMicSlots.position))

  const existingOnDeck = active.find((s) => s.status === 'on_deck' && s.approved)
  if (existingOnDeck) return existingOnDeck.id
  const nextQueued = active.find((s) => s.status === 'queued' && s.approved)
  if (!nextQueued) return null

  await db
    .update(openMicSlots)
    .set({ status: 'on_deck', updatedAt: now })
    .where(eq(openMicSlots.id, nextQueued.id))
  return nextQueued.id
}

/**
 * In `self_service` mode (LIV-305), auto-completes an unpaused live slot that has exceeded its set timer
 * plus `autoAdvanceGraceSeconds`, revoking its stream key and advancing the next approved performer to `on_deck`.
 * Prevents a stalled or AFK performer from blocking an unhosted show.
 */
export async function reconcileSelfServiceOverrun(sessionId: string, now = new Date()): Promise<boolean> {
  const [session] = await db.select().from(openMicSessions).where(eq(openMicSessions.id, sessionId)).limit(1)
  if (!session || session.controlMode !== 'self_service' || session.autoAdvanceGraceSeconds <= 0 || !session.activeSlotId) {
    return false
  }
  const [liveSlot] = await db
    .select()
    .from(openMicSlots)
    .where(and(eq(openMicSlots.id, session.activeSlotId), eq(openMicSlots.status, 'live')))
    .limit(1)
  if (!liveSlot || liveSlot.pausedRemainingSeconds !== null || !liveSlot.liveEndsAt) return false

  const cutoffMs = liveSlot.liveEndsAt.getTime() + session.autoAdvanceGraceSeconds * 1000
  if (now.getTime() < cutoffMs) return false

  await db
    .update(openMicSlots)
    .set({
      status: 'completed',
      liveEndedAt: now,
      pausedRemainingSeconds: null,
      streamKey: null,
      ingestStatus: 'offline',
      updatedAt: now,
    })
    .where(eq(openMicSlots.id, liveSlot.id))
  await db.update(openMicSessions).set({ activeSlotId: null, updatedAt: now }).where(eq(openMicSessions.id, session.id))
  await promoteNextOnDeck(session.id, now)
  await ensureOnDeckStreamKeys(session.id, now)
  return true
}

/** Publicly shareable view of an Open Mic session & lineup (NEVER exposes stream keys, playback IDs, or private messages). */
export async function getPublicOpenMicSession(sessionId: string, now = new Date()) {
  if (!isUuid(sessionId)) return null
  await reconcileSelfServiceOverrun(sessionId, now)
  const [session] = await db.select().from(openMicSessions).where(eq(openMicSessions.id, sessionId)).limit(1)
  if (!session) return null
  const scene = await activeOpenMicScene(session.sceneId)
  if (!scene) return null

  const slots = await db
    .select({
      id: openMicSlots.id,
      position: openMicSlots.position,
      stageName: openMicSlots.stageName,
      setTitle: openMicSlots.setTitle,
      requestedMinutes: openMicSlots.requestedMinutes,
      status: openMicSlots.status,
      approved: openMicSlots.approved,
      soundcheckPassed: openMicSlots.soundcheckPassed,
      liveStartedAt: openMicSlots.liveStartedAt,
      liveEndsAt: openMicSlots.liveEndsAt,
      pausedRemainingSeconds: openMicSlots.pausedRemainingSeconds,
    })
    .from(openMicSlots)
    .where(and(eq(openMicSlots.sessionId, session.id), ne(openMicSlots.status, 'cancelled')))
    .orderBy(asc(openMicSlots.position))

  const { open: signupOpen, reason: signupReason } = signupEligibility(session, now)
  const activeSlot = slots.find((s) => s.status === 'live') ?? null

  return {
    session: {
      id: session.id,
      sceneId: session.sceneId,
      sceneName: scene.name,
      venueId: session.venueId,
      title: session.title,
      description: session.description,
      timezone: session.timezone,
      startsAt: session.startsAt.toISOString(),
      endsAt: session.endsAt.toISOString(),
      signupOpensAt: session.signupOpensAt.toISOString(),
      signupClosesAtStart: session.signupClosesAtStart,
      minSetMinutes: session.minSetMinutes,
      maxSetMinutes: session.maxSetMinutes,
      defaultSetMinutes: session.defaultSetMinutes,
      bufferMinutes: session.bufferMinutes,
      maxSlots: session.maxSlots,
      requireApproval: session.requireApproval,
      controlMode: session.controlMode,
      autoAdvanceGraceSeconds: session.autoAdvanceGraceSeconds,
      status: session.status,
      activeSlotId: session.activeSlotId,
      signupOpen,
      signupReason,
    },
    activeSlot: activeSlot
      ? {
          id: activeSlot.id,
          stageName: activeSlot.stageName,
          setTitle: activeSlot.setTitle,
          requestedMinutes: activeSlot.requestedMinutes,
          liveStartedAt: activeSlot.liveStartedAt?.toISOString() ?? null,
          liveEndsAt: activeSlot.liveEndsAt?.toISOString() ?? null,
          pausedRemainingSeconds: activeSlot.pausedRemainingSeconds,
        }
      : null,
    lineup: slots.map((s) => ({
      id: s.id,
      position: s.position,
      stageName: s.stageName,
      setTitle: s.setTitle,
      requestedMinutes: s.requestedMinutes,
      status: s.status,
      approved: s.approved,
      soundcheckPassed: s.soundcheckPassed,
    })),
    serverNow: now.toISOString(),
  }
}

export async function signUpForOpenMic(input: {
  sessionId: string
  userId: string
  walletAddress?: string | null
  stageName: unknown
  setTitle?: unknown
  requestedMinutes?: unknown
}, now = new Date()) {
  if (!isUuid(input.sessionId)) throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')
  const [session] = await db.select().from(openMicSessions).where(eq(openMicSessions.id, input.sessionId)).limit(1)
  if (!session || !(await activeOpenMicScene(session.sceneId))) {
    throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')
  }

  const elig = signupEligibility(session, now)
  if (!elig.open) throw new OpenMicError(400, 'signup_closed', elig.reason ?? 'Sign-ups are not open.')

  const stageName = cleanText(input.stageName, 'stageName', 80, true)
  const setTitle = cleanText(input.setTitle, 'setTitle', 120, false) || null
  const requestedMinutes = cleanInt(
    input.requestedMinutes,
    'requestedMinutes',
    session.minSetMinutes,
    session.maxSetMinutes,
    session.defaultSetMinutes,
  )

  const slot = await db.transaction(async (tx) => {
    // Serialize sign-ups per session so concurrent requests cannot race past maxSlots, duplicate positions, or double-book a user.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`open-mic-signup:${session.id}`}))`)

    const existing = await tx
      .select({ id: openMicSlots.id })
      .from(openMicSlots)
      .where(
        and(
          eq(openMicSlots.sessionId, session.id),
          eq(openMicSlots.userId, input.userId),
          inArray(openMicSlots.status, ['queued', 'waitlist', 'on_deck', 'live']),
        ),
      )
      .limit(1)
    if (existing.length > 0) {
      throw new OpenMicError(409, 'already_signed_up', 'You already have an active slot in this Open Mic lineup.')
    }

    const allSlots = await tx
      .select({ position: openMicSlots.position, status: openMicSlots.status })
      .from(openMicSlots)
      .where(eq(openMicSlots.sessionId, session.id))
    const maxPos = allSlots.reduce((m, s) => Math.max(m, s.position), 0)
    const activeCount = allSlots.filter((s) => s.status === 'queued' || s.status === 'on_deck' || s.status === 'live').length
    const status: OpenMicSlotStatus = activeCount < session.maxSlots ? 'queued' : 'waitlist'

    const [inserted] = await tx
      .insert(openMicSlots)
      .values({
        sessionId: session.id,
        userId: input.userId,
        walletAddress: input.walletAddress?.toLowerCase() ?? null,
        stageName,
        setTitle,
        requestedMinutes,
        position: maxPos + 1,
        status,
        approved: !session.requireApproval,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    return inserted
  })

  await ensureOnDeckStreamKeys(session.id, now)
  const [fresh] = await db.select().from(openMicSlots).where(eq(openMicSlots.id, slot.id)).limit(1)
  return fresh ?? slot
}

export async function cancelOwnSlot(sessionId: string, userId: string, now = new Date()) {
  if (!isUuid(sessionId)) throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')
  const [slot] = await db
    .select()
    .from(openMicSlots)
    .where(
      and(
        eq(openMicSlots.sessionId, sessionId),
        eq(openMicSlots.userId, userId),
        inArray(openMicSlots.status, ['queued', 'waitlist', 'on_deck']),
      ),
    )
    .limit(1)
  if (!slot) throw new OpenMicError(404, 'slot_not_found', 'No cancellable slot found for your account.')

  const wasInLineup = slot.status === 'queued' || slot.status === 'on_deck'
  await db
    .update(openMicSlots)
    .set({ status: 'cancelled', streamKey: null, ingestStatus: 'offline', updatedAt: now })
    .where(eq(openMicSlots.id, slot.id))

  let promotedSlotId: string | null = null
  if (wasInLineup) {
    const [nextWait] = await db
      .select({ id: openMicSlots.id })
      .from(openMicSlots)
      .where(and(eq(openMicSlots.sessionId, sessionId), eq(openMicSlots.status, 'waitlist')))
      .orderBy(asc(openMicSlots.position))
      .limit(1)
    if (nextWait) {
      await db.update(openMicSlots).set({ status: 'queued', updatedAt: now }).where(eq(openMicSlots.id, nextWait.id))
      promotedSlotId = nextWait.id
    }
    await ensureOnDeckStreamKeys(sessionId, now)
  }

  return { cancelled: true, promotedSlotId }
}

/** Private performer backstage payload: returns ONLY the caller's own stream key, test preview URL, countdown, and scoped messages. */
export async function getPerformerBackstage(sessionId: string, userId: string, now = new Date()) {
  if (!isUuid(sessionId)) throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')
  const pub = await getPublicOpenMicSession(sessionId, now)
  if (!pub) throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')

  await ensureOnDeckStreamKeys(sessionId, now)

  const [mySlot] = await db
    .select()
    .from(openMicSlots)
    .where(and(eq(openMicSlots.sessionId, sessionId), eq(openMicSlots.userId, userId), ne(openMicSlots.status, 'cancelled')))
    .orderBy(desc(openMicSlots.createdAt))
    .limit(1)

  const messages = mySlot
    ? await db
        .select()
        .from(openMicMessages)
        .where(
          and(
            eq(openMicMessages.sessionId, sessionId),
            or(isNull(openMicMessages.slotId), eq(openMicMessages.slotId, mySlot.id)),
          ),
        )
        .orderBy(asc(openMicMessages.createdAt))
        .limit(100)
    : []

  const canStream = Boolean(
    mySlot &&
      mySlot.streamKey &&
      mySlot.playbackId &&
      (mySlot.approved || mySlot.status === 'live') &&
      ['queued', 'on_deck', 'live'].includes(mySlot.status),
  )

  // Compute self-service performer control eligibility (LIV-305)
  let canSelfStart = false
  let canSelfEnd = false
  let selfStartBlockedReason: string | null = null
  if (mySlot && pub.session.controlMode === 'self_service') {
    const windowOpen = isSoundcheckWindowOpen(
      {
        status: pub.session.status,
        startsAt: new Date(pub.session.startsAt),
        endsAt: new Date(pub.session.endsAt),
      },
      now,
    )
    if (mySlot.status === 'live' && pub.session.activeSlotId === mySlot.id) {
      canSelfEnd = true
    } else if (mySlot.status === 'queued' || mySlot.status === 'on_deck') {
      if (!windowOpen) {
        selfStartBlockedReason = 'show_not_open'
      } else if (!mySlot.approved) {
        selfStartBlockedReason = 'pending_approval'
      } else if (pub.activeSlot) {
        selfStartBlockedReason = 'stage_occupied'
      } else {
        const eligibleStarter =
          pub.lineup.find((s) => s.status === 'on_deck' && s.approved) ??
          pub.lineup.find((s) => s.status === 'queued' && s.approved)
        if (eligibleStarter && eligibleStarter.id === mySlot.id) {
          canSelfStart = true
        } else {
          selfStartBlockedReason = 'not_your_turn'
        }
      }
    }
  }

  return {
    ...pub,
    mySlot: mySlot
      ? {
          id: mySlot.id,
          position: mySlot.position,
          stageName: mySlot.stageName,
          setTitle: mySlot.setTitle,
          requestedMinutes: mySlot.requestedMinutes,
          status: mySlot.status,
          approved: mySlot.approved,
          ingestStatus: mySlot.ingestStatus,
          soundcheckPassed: mySlot.soundcheckPassed,
          liveStartedAt: mySlot.liveStartedAt?.toISOString() ?? null,
          liveEndsAt: mySlot.liveEndsAt?.toISOString() ?? null,
          pausedRemainingSeconds: mySlot.pausedRemainingSeconds,
          canSelfStart,
          canSelfEnd,
          selfStartBlockedReason,
          streaming: canStream
            ? {
                rtmpServerUrl: rtmpIngestBase(),
                streamKey: mySlot.streamKey!,
                previewPlaylistUrl: openMicPlaylistUrl(mySlot.playbackId!),
              }
            : null,
        }
      : null,
    messages: messages.map((m) => ({
      id: m.id,
      slotId: m.slotId,
      senderName: m.senderName,
      senderRole: m.senderRole,
      kind: m.kind,
      cueCode: m.cueCode,
      body: m.body,
      createdAt: m.createdAt.toISOString(),
    })),
  }
}

/** Full crew console view: all slots with soundcheck preview URLs (never raw stream keys of others unless needed), ingest status, and all backstage messages. */
export async function getCrewConsole(sessionId: string, now = new Date()) {
  if (!isUuid(sessionId)) throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')
  const pub = await getPublicOpenMicSession(sessionId, now)
  if (!pub) throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')

  await ensureOnDeckStreamKeys(sessionId, now)

  const [slots, messages] = await Promise.all([
    db.select().from(openMicSlots).where(eq(openMicSlots.sessionId, sessionId)).orderBy(asc(openMicSlots.position)),
    db.select().from(openMicMessages).where(eq(openMicMessages.sessionId, sessionId)).orderBy(asc(openMicMessages.createdAt)).limit(200),
  ])

  return {
    ...pub,
    slots: slots.map((s) => ({
      id: s.id,
      userId: s.userId,
      position: s.position,
      stageName: s.stageName,
      setTitle: s.setTitle,
      requestedMinutes: s.requestedMinutes,
      status: s.status,
      approved: s.approved,
      hasStreamKey: Boolean(s.streamKey),
      previewPlaylistUrl: s.playbackId ? openMicPlaylistUrl(s.playbackId) : null,
      ingestStatus: s.ingestStatus,
      soundcheckPassed: s.soundcheckPassed,
      liveStartedAt: s.liveStartedAt?.toISOString() ?? null,
      liveEndsAt: s.liveEndsAt?.toISOString() ?? null,
      liveEndedAt: s.liveEndedAt?.toISOString() ?? null,
      pausedRemainingSeconds: s.pausedRemainingSeconds,
    })),
    messages: messages.map((m) => ({
      id: m.id,
      slotId: m.slotId,
      senderName: m.senderName,
      senderRole: m.senderRole,
      kind: m.kind,
      cueCode: m.cueCode,
      body: m.body,
      createdAt: m.createdAt.toISOString(),
    })),
  }
}

export async function markSoundcheck(
  sessionId: string,
  slotId: string,
  opts: { passed?: boolean; moveOnDeck?: boolean },
  now = new Date(),
) {
  if (!isUuid(sessionId) || !isUuid(slotId)) throw new OpenMicError(404, 'slot_not_found', 'Slot not found')
  const [slot] = await db
    .select()
    .from(openMicSlots)
    .where(and(eq(openMicSlots.id, slotId), eq(openMicSlots.sessionId, sessionId)))
    .limit(1)
  if (!slot) throw new OpenMicError(404, 'slot_not_found', 'Slot not found')

  const nextStatus = opts.moveOnDeck && (slot.status === 'queued' || slot.status === 'waitlist') ? 'on_deck' : slot.status
  const mintKey = nextStatus === 'on_deck' || opts.moveOnDeck
  const [updated] = await db
    .update(openMicSlots)
    .set({
      ...(opts.passed !== undefined && { soundcheckPassed: Boolean(opts.passed) }),
      status: nextStatus,
      ...(mintKey && !slot.streamKey ? { streamKey: `om_${randomBytes(16).toString('hex')}` } : {}),
      ...(mintKey && !slot.playbackId ? { playbackId: `omp_${randomBytes(12).toString('hex')}` } : {}),
      updatedAt: now,
    })
    .where(eq(openMicSlots.id, slot.id))
    .returning()
  return updated
}

/** Cuts a performer slot live to stage, revoking the previous live slot's stream key and starting the server-synced countdown. */
export async function cutSlotLive(sessionId: string, slotId: string, now = new Date()) {
  if (!isUuid(sessionId) || !isUuid(slotId)) throw new OpenMicError(404, 'slot_not_found', 'Slot not found')
  const [session] = await db.select().from(openMicSessions).where(eq(openMicSessions.id, sessionId)).limit(1)
  if (!session) throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')
  if (session.status === 'ended' || session.status === 'cancelled') {
    throw new OpenMicError(409, 'session_closed', `Cannot go live: session is ${session.status}`)
  }

  const [slot] = await db
    .select()
    .from(openMicSlots)
    .where(and(eq(openMicSlots.id, slotId), eq(openMicSlots.sessionId, sessionId)))
    .limit(1)
  if (!slot) throw new OpenMicError(404, 'slot_not_found', 'Slot not found')
  if (slot.status === 'cancelled') throw new OpenMicError(409, 'slot_cancelled', 'Cancelled slot cannot go live')

  const playbackId = slot.playbackId ?? `omp_${randomBytes(12).toString('hex')}`
  const streamKey = slot.streamKey ?? `om_${randomBytes(16).toString('hex')}`
  const liveEndsAt = new Date(now.getTime() + slot.requestedMinutes * 60_000)

  // Complete any currently live slot and revoke its stream key
  await db
    .update(openMicSlots)
    .set({
      status: 'completed',
      liveEndedAt: now,
      pausedRemainingSeconds: null,
      streamKey: null,
      ingestStatus: 'offline',
      updatedAt: now,
    })
    .where(and(eq(openMicSlots.sessionId, sessionId), eq(openMicSlots.status, 'live'), ne(openMicSlots.id, slot.id)))

  const [liveSlot] = await db
    .update(openMicSlots)
    .set({
      status: 'live',
      approved: true,
      streamKey,
      playbackId,
      liveStartedAt: now,
      liveEndsAt,
      liveEndedAt: null,
      pausedRemainingSeconds: null,
      ingestStatus: slot.ingestStatus === 'testing' ? 'live' : slot.ingestStatus,
      updatedAt: now,
    })
    .where(eq(openMicSlots.id, slot.id))
    .returning()

  await db
    .update(openMicSessions)
    .set({ status: 'live', activeSlotId: liveSlot.id, updatedAt: now })
    .where(eq(openMicSessions.id, session.id))

  // Route the venue's configured stage video screen to this performer's HLS URL seamlessly (verified against session.sceneId)
  if (session.targetElementId) {
    const playlistUrl = openMicPlaylistUrl(playbackId)
    const [el] = await db
      .select({
        id: sceneElements.id,
        presetId: sceneElements.presetId,
        type: sceneElements.type,
        properties: sceneElements.properties,
      })
      .from(sceneElements)
      .innerJoin(scenePresets, eq(sceneElements.presetId, scenePresets.id))
      .where(
        and(
          eq(sceneElements.id, session.targetElementId),
          eq(scenePresets.sceneId, session.sceneId),
          eq(sceneElements.type, 'video'),
        ),
      )
      .limit(1)
    if (el) {
      const nextProps = { ...((el.properties as Record<string, unknown>) ?? {}), src: playlistUrl, liveSrc: playlistUrl, isLive: true }
      await db.update(sceneElements).set({ properties: nextProps, updatedAt: now }).where(eq(sceneElements.id, el.id))
      await publishElementChanged({
        sceneId: session.sceneId,
        presetId: el.presetId,
        elementId: el.id,
        elementType: el.type,
        deleted: false,
      }).catch(() => {})
      await publishStreamStatus({ playlistUrl, live: true }).catch(() => {})
    }
  }

  await ensureOnDeckStreamKeys(session.id, now)
  return { slot: liveSlot, serverNow: now.toISOString() }
}

/**
 * Self-service performer start (LIV-305): in `self_service` mode, lets the next eligible approved performer
 * start their own set (auto-switching the stage video screen & starting the synced countdown), without allowing
 * line-jumping or hijacking another live performer's slot.
 */
export async function startOwnOpenMicSlot(sessionId: string, userId: string, now = new Date()) {
  if (!isUuid(sessionId)) throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')
  const [session] = await db.select().from(openMicSessions).where(eq(openMicSessions.id, sessionId)).limit(1)
  if (!session || !(await activeOpenMicScene(session.sceneId))) {
    throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')
  }
  if (session.controlMode !== 'self_service') {
    throw new OpenMicError(403, 'host_controlled', 'This Open Mic is host-marshalled; the host or stage crew will cut you live.')
  }
  if (session.status === 'ended' || session.status === 'cancelled') {
    throw new OpenMicError(409, 'session_closed', `Cannot start set: session is ${session.status}.`)
  }
  if (!isSoundcheckWindowOpen(session, now)) {
    throw new OpenMicError(409, 'show_not_open', 'The stage is not open yet. Wait until the show window begins.')
  }

  await reconcileSelfServiceOverrun(session.id, now)

  const eligibleSlotId = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`open-mic-stage:${session.id}`}))`)

    const slots = await tx
      .select()
      .from(openMicSlots)
      .where(and(eq(openMicSlots.sessionId, session.id), ne(openMicSlots.status, 'cancelled')))
      .orderBy(asc(openMicSlots.position))

    const mySlot = slots.find((s) => s.userId === userId && ['queued', 'on_deck', 'live'].includes(s.status))
    if (!mySlot) {
      throw new OpenMicError(403, 'slot_not_eligible', 'You do not have an active lineup slot in this Open Mic.')
    }
    if (mySlot.status === 'live') {
      throw new OpenMicError(409, 'already_live', 'Your set is already live on stage.')
    }
    if (!mySlot.approved) {
      throw new OpenMicError(403, 'slot_pending_approval', 'Your slot is awaiting host approval before going live.')
    }
    const currentLive = slots.find((s) => s.status === 'live')
    if (currentLive) {
      throw new OpenMicError(409, 'stage_occupied', `${currentLive.stageName} is currently live on stage.`)
    }

    const nextStarter =
      slots.find((s) => s.status === 'on_deck' && s.approved) ??
      slots.find((s) => s.status === 'queued' && s.approved)
    if (!nextStarter || nextStarter.id !== mySlot.id) {
      throw new OpenMicError(409, 'not_your_turn', 'Another performer is ahead of you in the lineup.')
    }
    return mySlot.id
  })

  return cutSlotLive(session.id, eligibleSlotId, now)
}

/**
 * Self-service performer stop (LIV-305): in `self_service` mode, lets the currently live performer end their
 * own set, revoking their stream key, releasing the stage, and automatically advancing the next performer to `on_deck`.
 */
export async function endOwnOpenMicSlot(sessionId: string, userId: string, now = new Date()) {
  if (!isUuid(sessionId)) throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')
  const [session] = await db.select().from(openMicSessions).where(eq(openMicSessions.id, sessionId)).limit(1)
  if (!session || !(await activeOpenMicScene(session.sceneId))) {
    throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')
  }
  if (session.controlMode !== 'self_service') {
    throw new OpenMicError(403, 'host_controlled', 'This Open Mic is host-marshalled; the host or stage crew manages set transitions.')
  }
  if (!session.activeSlotId) {
    throw new OpenMicError(409, 'not_live_performer', 'You are not currently live on stage.')
  }

  const [myLive] = await db
    .select()
    .from(openMicSlots)
    .where(and(eq(openMicSlots.id, session.activeSlotId), eq(openMicSlots.userId, userId), eq(openMicSlots.status, 'live')))
    .limit(1)
  if (!myLive) {
    throw new OpenMicError(403, 'not_live_performer', 'Only the performer currently live on stage can end their own set.')
  }

  const ended = await controlLiveTimer(session.id, { type: 'end_set' }, now)
  const nextUpSlotId = await promoteNextOnDeck(session.id, now)
  await ensureOnDeckStreamKeys(session.id, now)
  return { ...ended, nextUpSlotId }
}

export async function controlLiveTimer(
  sessionId: string,
  action: { type: 'extend'; minutes: number } | { type: 'pause' } | { type: 'resume' } | { type: 'end_set' },
  now = new Date(),
) {
  if (!isUuid(sessionId)) throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')
  const [session] = await db.select().from(openMicSessions).where(eq(openMicSessions.id, sessionId)).limit(1)
  if (!session || !session.activeSlotId) throw new OpenMicError(404, 'no_live_slot', 'No performer is currently live on stage.')

  const [slot] = await db
    .select()
    .from(openMicSlots)
    .where(and(eq(openMicSlots.id, session.activeSlotId), eq(openMicSlots.status, 'live')))
    .limit(1)
  if (!slot) throw new OpenMicError(404, 'no_live_slot', 'No performer is currently live on stage.')

  if (action.type === 'extend') {
    const addMin = cleanInt(action.minutes, 'minutes', 1, 30, 2)
    if (slot.pausedRemainingSeconds !== null) {
      const [updated] = await db
        .update(openMicSlots)
        .set({ pausedRemainingSeconds: slot.pausedRemainingSeconds + addMin * 60, updatedAt: now })
        .where(eq(openMicSlots.id, slot.id))
        .returning()
      return { slot: updated, serverNow: now.toISOString() }
    }
    const baseMs = Math.max(now.getTime(), slot.liveEndsAt?.getTime() ?? now.getTime())
    const [updated] = await db
      .update(openMicSlots)
      .set({ liveEndsAt: new Date(baseMs + addMin * 60_000), updatedAt: now })
      .where(eq(openMicSlots.id, slot.id))
      .returning()
    return { slot: updated, serverNow: now.toISOString() }
  }

  if (action.type === 'pause') {
    const remSec = slot.pausedRemainingSeconds ?? Math.max(0, Math.ceil(((slot.liveEndsAt?.getTime() ?? now.getTime()) - now.getTime()) / 1000))
    const [updated] = await db
      .update(openMicSlots)
      .set({ pausedRemainingSeconds: remSec, updatedAt: now })
      .where(eq(openMicSlots.id, slot.id))
      .returning()
    return { slot: updated, serverNow: now.toISOString() }
  }

  if (action.type === 'resume') {
    if (slot.pausedRemainingSeconds === null) return { slot, serverNow: now.toISOString() }
    const [updated] = await db
      .update(openMicSlots)
      .set({ liveEndsAt: new Date(now.getTime() + slot.pausedRemainingSeconds * 1000), pausedRemainingSeconds: null, updatedAt: now })
      .where(eq(openMicSlots.id, slot.id))
      .returning()
    return { slot: updated, serverNow: now.toISOString() }
  }

  // end_set
  const [ended] = await db
    .update(openMicSlots)
    .set({
      status: 'completed',
      liveEndedAt: now,
      pausedRemainingSeconds: null,
      streamKey: null,
      ingestStatus: 'offline',
      updatedAt: now,
    })
    .where(eq(openMicSlots.id, slot.id))
    .returning()
  await db.update(openMicSessions).set({ activeSlotId: null, updatedAt: now }).where(eq(openMicSessions.id, session.id))
  return { slot: ended, serverNow: now.toISOString() }
}

export async function updateSlotByCrew(
  sessionId: string,
  slotId: string,
  patch: { status?: unknown; approved?: unknown },
  now = new Date(),
) {
  if (!isUuid(sessionId) || !isUuid(slotId)) throw new OpenMicError(404, 'slot_not_found', 'Slot not found')
  const [slot] = await db
    .select()
    .from(openMicSlots)
    .where(and(eq(openMicSlots.id, slotId), eq(openMicSlots.sessionId, sessionId)))
    .limit(1)
  if (!slot) throw new OpenMicError(404, 'slot_not_found', 'Slot not found')

  let nextStatus: OpenMicSlotStatus = slot.status as OpenMicSlotStatus
  if (patch.status !== undefined) {
    if (!isOpenMicSlotStatus(patch.status) || patch.status === 'live') {
      throw new OpenMicError(400, 'invalid_status', 'Use go-live to put a performer on stage, or choose queued/on_deck/waitlist/completed/skipped/cancelled')
    }
    nextStatus = patch.status
  }

  const revokeKey =
    nextStatus === 'completed' ||
    nextStatus === 'skipped' ||
    nextStatus === 'cancelled' ||
    nextStatus === 'waitlist' ||
    patch.approved === false
  const leavingLive = slot.status === 'live' && nextStatus !== 'live'
  const [updated] = await db
    .update(openMicSlots)
    .set({
      status: nextStatus,
      ...(patch.approved !== undefined && { approved: Boolean(patch.approved) }),
      ...(revokeKey ? { streamKey: null, ingestStatus: 'offline' } : {}),
      ...(leavingLive ? { liveEndedAt: now, pausedRemainingSeconds: null } : {}),
      updatedAt: now,
    })
    .where(eq(openMicSlots.id, slot.id))
    .returning()

  if (leavingLive) {
    await db
      .update(openMicSessions)
      .set({ activeSlotId: null, updatedAt: now })
      .where(and(eq(openMicSessions.id, sessionId), eq(openMicSessions.activeSlotId, slot.id)))
  }

  if (nextStatus === 'on_deck' || revokeKey || patch.approved === true) {
    await ensureOnDeckStreamKeys(sessionId, now)
  }
  return updated
}

export async function reorderSessionSlots(sessionId: string, orderedSlotIds: unknown, now = new Date()) {
  if (!isUuid(sessionId)) throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')
  if (!Array.isArray(orderedSlotIds) || orderedSlotIds.length === 0 || orderedSlotIds.length > 200 || !orderedSlotIds.every((id) => typeof id === 'string' && isUuid(id))) {
    throw new OpenMicError(400, 'invalid_order', 'slotIds must be an array of slot UUIDs')
  }
  const existing = await db.select({ id: openMicSlots.id }).from(openMicSlots).where(eq(openMicSlots.sessionId, sessionId))
  const validSet = new Set(existing.map((e) => e.id))
  const uniqueIds = [...new Set(orderedSlotIds as string[])]
  if (!uniqueIds.every((id) => validSet.has(id))) {
    throw new OpenMicError(400, 'invalid_order', 'Every slotId must belong to this Open Mic session')
  }
  await db.transaction(async (tx) => {
    for (let i = 0; i < uniqueIds.length; i++) {
      await tx.update(openMicSlots).set({ position: i + 1, updatedAt: now }).where(eq(openMicSlots.id, uniqueIds[i]))
    }
  })
  await ensureOnDeckStreamKeys(sessionId, now)
}

export async function setSessionStatus(sessionId: string, status: unknown, now = new Date()) {
  if (!isUuid(sessionId)) throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')
  if (!isOpenMicSessionStatus(status)) throw new OpenMicError(400, 'invalid_status', 'Invalid session status')
  const [session] = await db.select().from(openMicSessions).where(eq(openMicSessions.id, sessionId)).limit(1)
  if (!session) throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')

  const [updated] = await db
    .update(openMicSessions)
    .set({
      status: status as OpenMicSessionStatus,
      ...(status === 'ended' || status === 'cancelled' ? { activeSlotId: null } : {}),
      ...(status === 'cancelled' ? { eventId: null } : {}),
      updatedAt: now,
    })
    .where(eq(openMicSessions.id, session.id))
    .returning()

  if (status === 'cancelled' && session.eventId) {
    await db.delete(events).where(eq(events.id, session.eventId))
  }

  if (status === 'ended' || status === 'cancelled') {
    await db
      .update(openMicSlots)
      .set({
        status: 'completed',
        liveEndedAt: now,
        pausedRemainingSeconds: null,
        streamKey: null,
        ingestStatus: 'offline',
        updatedAt: now,
      })
      .where(and(eq(openMicSlots.sessionId, session.id), eq(openMicSlots.status, 'live')))
    await db
      .update(openMicSlots)
      .set({ streamKey: null, ingestStatus: 'offline', updatedAt: now })
      .where(eq(openMicSlots.sessionId, session.id))
  } else if (status === 'soundcheck' || status === 'live') {
    await ensureOnDeckStreamKeys(session.id, now)
  }

  return updated
}

export async function sendBackstageMessage(input: {
  sessionId: string
  slotId?: string | null
  senderUserId: string
  senderName: string
  senderRole: OpenMicCrewRole | 'performer'
  kind?: 'chat' | 'cue'
  cueCode?: unknown
  body?: unknown
}, now = new Date()) {
  if (!isUuid(input.sessionId)) throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')
  const [session] = await db.select({ id: openMicSessions.id }).from(openMicSessions).where(eq(openMicSessions.id, input.sessionId)).limit(1)
  if (!session) throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')

  let targetSlotId: string | null = null
  if (input.slotId) {
    if (!isUuid(input.slotId)) throw new OpenMicError(400, 'invalid_slot', 'Invalid slotId')
    const [slot] = await db
      .select({ id: openMicSlots.id })
      .from(openMicSlots)
      .where(and(eq(openMicSlots.id, input.slotId), eq(openMicSlots.sessionId, input.sessionId)))
      .limit(1)
    if (!slot) throw new OpenMicError(404, 'slot_not_found', 'Slot not found')
    targetSlotId = slot.id
  }

  let kind: 'chat' | 'cue' = input.kind === 'cue' ? 'cue' : 'chat'
  let cueCode: string | null = null
  let body: string

  if (kind === 'cue') {
    if (input.senderRole === 'performer') {
      throw new OpenMicError(403, 'crew_only', 'Only stage crew can send stage cues')
    }
    const cue = findOpenMicCue(input.cueCode)
    if (!cue) throw new OpenMicError(400, 'invalid_cue', 'Unknown stage cue code')
    cueCode = cue.code
    body = typeof input.body === 'string' && input.body.trim() ? cleanText(input.body, 'body', 500, true) : cue.body
  } else {
    body = cleanText(input.body, 'body', 500, true)
  }

  const [msg] = await db
    .insert(openMicMessages)
    .values({
      sessionId: input.sessionId,
      slotId: targetSlotId,
      senderUserId: input.senderUserId,
      senderName: cleanText(input.senderName || 'Crew', 'senderName', 80, true),
      senderRole: input.senderRole,
      kind,
      cueCode,
      body,
      createdAt: now,
    })
    .returning()

  return {
    id: msg.id,
    slotId: msg.slotId,
    senderName: msg.senderName,
    senderRole: msg.senderRole,
    kind: msg.kind,
    cueCode: msg.cueCode,
    body: msg.body,
    createdAt: msg.createdAt.toISOString(),
  }
}

// ── Multi-key RTMP ingest hooks for @virvixr/streaming ──────────────────────

/** Called by POST /api/streaming/authorize when a streamKey belongs to an Open Mic performer slot. */
export async function authorizeOpenMicStreamKey(streamKey: string, now = new Date()): Promise<string | null> {
  if (!streamKey.startsWith('om_')) return null
  const [slot] = await db.select().from(openMicSlots).where(eq(openMicSlots.streamKey, streamKey)).limit(1)
  if (!slot || !slot.playbackId) return null
  if (!['queued', 'on_deck', 'live'].includes(slot.status)) return null
  if (!slot.approved && slot.status !== 'live') return null

  const [session] = await db.select().from(openMicSessions).where(eq(openMicSessions.id, slot.sessionId)).limit(1)
  if (!session || !isSoundcheckWindowOpen(session, now)) return null

  // Enforce per-session concurrent ingest cap (1 live + up to 3 soundcheck slots)
  const activeIngests = await db
    .select({ id: openMicSlots.id })
    .from(openMicSlots)
    .where(and(eq(openMicSlots.sessionId, slot.sessionId), ne(openMicSlots.ingestStatus, 'offline')))
  const alreadyActive = activeIngests.some((a) => a.id === slot.id)
  if (!alreadyActive && activeIngests.length >= MAX_CONCURRENT_INGESTS_PER_SESSION) {
    return null
  }

  return slot.playbackId
}

/** Called by POST /api/streaming/webhook when a streamKey belongs to an Open Mic performer slot. Returns true if handled. */
export async function handleOpenMicStreamWebhook(streamKey: string, status: 'live' | 'offline', now = new Date()): Promise<boolean> {
  if (!streamKey.startsWith('om_')) return false
  const [slot] = await db.select().from(openMicSlots).where(eq(openMicSlots.streamKey, streamKey)).limit(1)
  if (!slot) return false

  const nextIngest = status === 'offline' ? 'offline' : slot.status === 'live' ? 'live' : 'testing'
  await db
    .update(openMicSlots)
    .set({ ingestStatus: nextIngest, updatedAt: now })
    .where(eq(openMicSlots.id, slot.id))

  if (slot.playbackId && slot.status === 'live') {
    await publishStreamStatus({ playlistUrl: openMicPlaylistUrl(slot.playbackId), live: status === 'live' }).catch(() => {})
  }
  const [sess] = await db.select({ sceneId: openMicSessions.sceneId }).from(openMicSessions).where(eq(openMicSessions.id, slot.sessionId)).limit(1)
  if (sess) void publishOpenMicChanged(sess.sceneId)
  return true
}

/**
 * Returns the scene's active or soonest upcoming Open Mic session in visitor-safe `PublicOpenMicSnapshot` form
 * (live → soundcheck → scheduled with open signup or starting within 24h), or null if none. Zero secrets.
 */
export async function getActiveSceneOpenMic(sceneId: string, now = new Date()): Promise<PublicOpenMicSnapshot | null> {
  if (!isUuid(sceneId)) return null
  if (!(await activeOpenMicScene(sceneId))) return null
  const rows = await db
    .select()
    .from(openMicSessions)
    .where(and(eq(openMicSessions.sceneId, sceneId), inArray(openMicSessions.status, ['live', 'soundcheck', 'scheduled'])))
    .orderBy(asc(openMicSessions.startsAt))

  const live = rows.find((r) => r.status === 'live')
  const soundcheck = rows.find((r) => r.status === 'soundcheck')
  const upcoming = rows.find(
    (r) =>
      r.status === 'scheduled' &&
      r.endsAt.getTime() > now.getTime() &&
      (now.getTime() >= r.signupOpensAt.getTime() || r.startsAt.getTime() - now.getTime() <= 24 * 3_600_000),
  )
  const chosen = live ?? soundcheck ?? upcoming ?? null
  if (!chosen) return null

  await reconcileSelfServiceOverrun(chosen.id, now)

  const slots = await db
    .select({
      id: openMicSlots.id,
      position: openMicSlots.position,
      stageName: openMicSlots.stageName,
      setTitle: openMicSlots.setTitle,
      requestedMinutes: openMicSlots.requestedMinutes,
      status: openMicSlots.status,
      soundcheckPassed: openMicSlots.soundcheckPassed,
      liveStartedAt: openMicSlots.liveStartedAt,
      liveEndsAt: openMicSlots.liveEndsAt,
      pausedRemainingSeconds: openMicSlots.pausedRemainingSeconds,
    })
    .from(openMicSlots)
    .where(and(eq(openMicSlots.sessionId, chosen.id), ne(openMicSlots.status, 'cancelled')))
    .orderBy(asc(openMicSlots.position))

  const toPublicSlot = (s: (typeof slots)[number]) => ({
    id: s.id,
    position: s.position,
    stageName: s.stageName,
    setTitle: s.setTitle,
    requestedMinutes: s.requestedMinutes,
    status: s.status,
    soundcheckPassed: s.soundcheckPassed,
    liveStartedAt: s.liveStartedAt?.toISOString() ?? null,
    liveEndsAt: s.liveEndsAt?.toISOString() ?? null,
    pausedRemainingSeconds: s.pausedRemainingSeconds,
  })

  const lineup = slots.filter((s) => s.status === 'live' || s.status === 'on_deck' || s.status === 'queued').map(toPublicSlot)
  const liveSlot = lineup.find((s) => s.status === 'live') ?? null
  const upNext = lineup.find((s) => s.status === 'on_deck') ?? lineup.find((s) => s.status === 'queued') ?? null
  const waitlistCount = slots.filter((s) => s.status === 'waitlist').length
  const elig = signupEligibility(chosen, now)

  return {
    session: {
      id: chosen.id,
      seriesId: chosen.seriesId ?? '',
      sceneId: chosen.sceneId,
      title: chosen.title,
      description: chosen.description,
      status: chosen.status,
      startsAt: chosen.startsAt.toISOString(),
      endsAt: chosen.endsAt.toISOString(),
      timezone: chosen.timezone,
      maxSetMinutes: chosen.maxSetMinutes,
      minSetMinutes: chosen.minSetMinutes,
      defaultSetMinutes: chosen.defaultSetMinutes,
      maxSlots: chosen.maxSlots,
      requireApproval: chosen.requireApproval,
      controlMode: chosen.controlMode,
      autoAdvanceGraceSeconds: chosen.autoAdvanceGraceSeconds,
      signupOpen: elig.open,
      signupReason: elig.reason,
    },
    liveSlot,
    upNext,
    lineup,
    waitlistCount,
    serverNow: now.toISOString(),
  }
}

/** Broadcasts the scene's updated public Open Mic snapshot to every connected HUD and visitor card. */
export async function publishOpenMicChanged(sceneId: string): Promise<void> {
  try {
    const openMic = await getActiveSceneOpenMic(sceneId)
    await publishVenueEvent({ type: 'open_mic_changed', sceneId, openMic })
  } catch (err) {
    console.error('[open-mic] open_mic_changed publish failed:', (err as Error)?.message)
  }
}

/** Called by GET /api/streaming/live-keys so startup sweep clears stale Open Mic ingest flags after media-server restart. */
export async function listLiveOpenMicStreamKeys(): Promise<string[]> {
  const rows = await db
    .select({ streamKey: openMicSlots.streamKey })
    .from(openMicSlots)
    .where(and(isNotNull(openMicSlots.streamKey), ne(openMicSlots.ingestStatus, 'offline')))
  return rows.flatMap((r) => (r.streamKey ? [r.streamKey] : []))
}
