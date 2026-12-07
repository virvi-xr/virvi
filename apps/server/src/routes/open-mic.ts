/**
 * Open Mic for Venues & Scenes HTTP routes (LIV-288).
 *
 * Public:
 *   GET  /api/open-mic/sessions/:sessionId/public     — Public lineup, rules, and synced live countdown (no secrets)
 *
 * Authenticated account (performer + backstage):
 *   POST   /api/open-mic/sessions/:sessionId/signup    — Self-service performer sign-up (with requested set length)
 *   DELETE /api/open-mic/sessions/:sessionId/my-slot   — Drop own slot (auto-promotes next waitlist performer)
 *   GET    /api/open-mic/sessions/:sessionId/backstage — Own stream key, private test URL, countdown & scoped messages
 *   POST   /api/open-mic/sessions/:sessionId/messages  — Send backstage chat (performer/crew) or 1-click stage cue (crew)
 *
 * Organizer & Stage Crew (host / cohost / sound / vj / lighting):
 *   GET   /api/scenes/:sceneId/open-mic                       — List series & upcoming sessions for scene
 *   POST  /api/scenes/:sceneId/open-mic/series                — Create one-off or recurring Open Mic series
 *   PATCH /api/open-mic/series/:seriesId                      — Update series settings
 *   GET   /api/open-mic/sessions/:sessionId/console           — Full crew console (all slots, preview URLs, ingest status)
 *   POST  /api/open-mic/sessions/:sessionId/slots/:slotId/soundcheck — Toggle Soundcheck Passed / move on-deck + mint key
 *   POST  /api/open-mic/sessions/:sessionId/slots/:slotId/go-live    — Cut performer live to stage + start countdown
 *   POST  /api/open-mic/sessions/:sessionId/slots/:slotId/status     — Skip / complete / approve / waitlist / on_deck
 *   POST  /api/open-mic/sessions/:sessionId/reorder                  — Reorder lineup positions
 *   POST  /api/open-mic/sessions/:sessionId/timer                    — Extend (+min), pause, resume, or end live set
 *   POST  /api/open-mic/sessions/:sessionId/status                   — Move session scheduled → soundcheck → live → ended
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { openMicSeries, openMicSessions, openMicSlots, users } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { actorFromClaims } from '../auth/actor.js'
import { getSceneAccess, isFullAccess } from '../auth/permissions.js'
import { isUuid } from '../auth/scene-from.js'
import {
  OpenMicError,
  cancelOwnSlot,
  controlLiveTimer,
  createOpenMicSeries,
  cutSlotLive,
  getCrewConsole,
  getPerformerBackstage,
  getPublicOpenMicSession,
  listSceneOpenMic,
  markSoundcheck,
  reorderSessionSlots,
  resolveCrewRole,
  sendBackstageMessage,
  setSessionStatus,
  signUpForOpenMic,
  updateOpenMicSeries,
  updateSlotByCrew,
} from '../open-mic/service.js'

function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof OpenMicError) return reply.status(err.status).send({ error: err.code, message: err.message })
  throw err
}

async function requireAccountSession(request: FastifyRequest, reply: FastifyReply) {
  const u = request.user
  if (!u || u.viaApiKey || u.readOnlyKey || u.guest || u.trial || Boolean(u.via) || u.kind !== 'account') {
    return reply.status(403).send({
      error: 'account_session_required',
      message: 'Open Mic requires a signed-in Virvi account session.',
    })
  }
}

export default async function openMicRoutes(app: FastifyInstance) {
  // ── Public shareable lineup & sign-up metadata ──────────────────────────
  app.get<{ Params: { sessionId: string } }>(
    '/api/open-mic/sessions/:sessionId/public',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const data = await getPublicOpenMicSession(request.params.sessionId)
      if (!data) return reply.status(404).send({ error: 'session_not_found', message: 'Open Mic session not found.' })
      return reply.send(data)
    },
  )

  // ── Authenticated routes (performers, organizers, stage crew) ───────────
  await app.register(async (authed) => {
    authed.addHook('preHandler', authenticate)
    authed.addHook('preHandler', requireAccountSession)
    authed.addHook('onSend', async (_request, reply) => {
      if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
    })

    const sessionOf = async (sessionId: string) => {
      if (!isUuid(sessionId)) throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')
      const [s] = await db.select().from(openMicSessions).where(eq(openMicSessions.id, sessionId)).limit(1)
      if (!s) throw new OpenMicError(404, 'session_not_found', 'Open Mic session not found')
      return s
    }

    const requireCrew = async (request: FastifyRequest, sessionId: string) => {
      const session = await sessionOf(sessionId)
      const access = await getSceneAccess(actorFromClaims(request.user), session.sceneId)
      const role = resolveCrewRole(access)
      if (!role) throw new OpenMicError(403, 'crew_required', 'Stage crew or organizer access required.')
      return { session, role }
    }

    // ── Organizer: list & create series on a scene ────────────────────────
    authed.get<{ Params: { sceneId: string } }>('/api/scenes/:sceneId/open-mic', async (request, reply) => {
      try {
        const { sceneId } = request.params
        if (!isUuid(sceneId)) return reply.status(404).send({ error: 'scene_not_found' })
        const access = await getSceneAccess(actorFromClaims(request.user), sceneId)
        if (!resolveCrewRole(access)) return reply.status(403).send({ error: 'forbidden' })
        return reply.send(await listSceneOpenMic(sceneId))
      } catch (err) {
        return fail(reply, err)
      }
    })

    authed.post<{ Params: { sceneId: string }; Body: Record<string, unknown> }>(
      '/api/scenes/:sceneId/open-mic/series',
      { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
      async (request, reply) => {
        try {
          const { sceneId } = request.params
          if (!isUuid(sceneId)) return reply.status(404).send({ error: 'scene_not_found' })
          const access = await getSceneAccess(actorFromClaims(request.user), sceneId)
          if (!isFullAccess(access)) return reply.status(403).send({ error: 'forbidden', message: 'Scene owner or co-host required.' })
          const b = (request.body ?? {}) as Record<string, unknown>
          const created = await createOpenMicSeries({
            sceneId,
            ownerId: request.user.id,
            orgId: request.user.orgId,
            title: b.title,
            description: b.description,
            timezone: b.timezone,
            frequency: b.frequency,
            startsAt: b.startsAt,
            durationMinutes: b.durationMinutes,
            signupOpensHoursBefore: b.signupOpensHoursBefore,
            signupClosesAtStart: b.signupClosesAtStart,
            maxSetMinutes: b.maxSetMinutes,
            minSetMinutes: b.minSetMinutes,
            defaultSetMinutes: b.defaultSetMinutes,
            bufferMinutes: b.bufferMinutes,
            maxSlots: b.maxSlots,
            requireApproval: b.requireApproval,
            targetElementId: b.targetElementId,
            occurrenceCount: b.occurrenceCount,
            createEvents: b.createEvents,
          })
          return reply.status(201).send(created)
        } catch (err) {
          return fail(reply, err)
        }
      },
    )

    authed.patch<{ Params: { seriesId: string }; Body: Record<string, unknown> }>(
      '/api/open-mic/series/:seriesId',
      async (request, reply) => {
        try {
          if (!isUuid(request.params.seriesId)) return reply.status(404).send({ error: 'series_not_found' })
          const [series] = await db.select().from(openMicSeries).where(eq(openMicSeries.id, request.params.seriesId)).limit(1)
          if (!series) return reply.status(404).send({ error: 'series_not_found' })
          const access = await getSceneAccess(actorFromClaims(request.user), series.sceneId)
          if (!isFullAccess(access)) return reply.status(403).send({ error: 'forbidden' })
          const updated = await updateOpenMicSeries(series.id, (request.body ?? {}) as Record<string, unknown>)
          return reply.send({ series: updated })
        } catch (err) {
          return fail(reply, err)
        }
      },
    )

    // ── Performer: self sign-up, drop slot, backstage view ────────────────
    authed.post<{ Params: { sessionId: string }; Body: Record<string, unknown> }>(
      '/api/open-mic/sessions/:sessionId/signup',
      { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
      async (request, reply) => {
        try {
          const b = (request.body ?? {}) as Record<string, unknown>
          const slot = await signUpForOpenMic({
            sessionId: request.params.sessionId,
            userId: request.user.id,
            walletAddress: request.user.wallet ?? null,
            stageName: b.stageName,
            setTitle: b.setTitle,
            requestedMinutes: b.requestedMinutes,
          })
          return reply.status(201).send({
            slot: {
              id: slot.id,
              position: slot.position,
              stageName: slot.stageName,
              setTitle: slot.setTitle,
              requestedMinutes: slot.requestedMinutes,
              status: slot.status,
              approved: slot.approved,
            },
          })
        } catch (err) {
          return fail(reply, err)
        }
      },
    )

    authed.delete<{ Params: { sessionId: string } }>('/api/open-mic/sessions/:sessionId/my-slot', async (request, reply) => {
      try {
        return reply.send(await cancelOwnSlot(request.params.sessionId, request.user.id))
      } catch (err) {
        return fail(reply, err)
      }
    })

    authed.get<{ Params: { sessionId: string } }>('/api/open-mic/sessions/:sessionId/backstage', async (request, reply) => {
      try {
        return reply.send(await getPerformerBackstage(request.params.sessionId, request.user.id))
      } catch (err) {
        return fail(reply, err)
      }
    })

    // ── Backstage chat & 1-click crew cues ────────────────────────────────
    authed.post<{ Params: { sessionId: string }; Body: Record<string, unknown> }>(
      '/api/open-mic/sessions/:sessionId/messages',
      { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
      async (request, reply) => {
        try {
          const session = await sessionOf(request.params.sessionId)
          const access = await getSceneAccess(actorFromClaims(request.user), session.sceneId)
          const crewRole = resolveCrewRole(access)
          const b = (request.body ?? {}) as Record<string, unknown>
          const [userRow] = await db
            .select({ displayName: users.displayName, email: users.email })
            .from(users)
            .where(eq(users.id, request.user.id))
            .limit(1)
          const fallbackName = userRow?.displayName || userRow?.email?.split('@')[0] || 'User'

          if (crewRole) {
            const msg = await sendBackstageMessage({
              sessionId: session.id,
              slotId: typeof b.slotId === 'string' && b.slotId ? b.slotId : null,
              senderUserId: request.user.id,
              senderName: fallbackName,
              senderRole: crewRole,
              kind: b.kind === 'cue' ? 'cue' : 'chat',
              cueCode: b.cueCode,
              body: b.body,
            })
            return reply.status(201).send({ message: msg })
          }

          // Performer: must have an active slot in this session, and messages attach strictly to their own slot
          const [mySlot] = await db
            .select({ id: openMicSlots.id, stageName: openMicSlots.stageName })
            .from(openMicSlots)
            .where(
              and(
                eq(openMicSlots.sessionId, session.id),
                eq(openMicSlots.userId, request.user.id),
                inArray(openMicSlots.status, ['queued', 'waitlist', 'on_deck', 'live']),
              ),
            )
            .limit(1)
          if (!mySlot) {
            return reply.status(403).send({ error: 'performer_slot_required', message: 'Sign up for this Open Mic to message backstage crew.' })
          }
          const msg = await sendBackstageMessage({
            sessionId: session.id,
            slotId: mySlot.id,
            senderUserId: request.user.id,
            senderName: mySlot.stageName,
            senderRole: 'performer',
            kind: b.kind === 'cue' ? 'cue' : 'chat',
            cueCode: b.cueCode,
            body: b.body,
          })
          return reply.status(201).send({ message: msg })
        } catch (err) {
          return fail(reply, err)
        }
      },
    )

    // ── Crew Console & Stage Controls ─────────────────────────────────────
    authed.get<{ Params: { sessionId: string } }>('/api/open-mic/sessions/:sessionId/console', async (request, reply) => {
      try {
        const { role } = await requireCrew(request, request.params.sessionId)
        const data = await getCrewConsole(request.params.sessionId)
        return reply.send({ ...data, crewRole: role })
      } catch (err) {
        return fail(reply, err)
      }
    })

    authed.post<{ Params: { sessionId: string; slotId: string }; Body: Record<string, unknown> }>(
      '/api/open-mic/sessions/:sessionId/slots/:slotId/soundcheck',
      async (request, reply) => {
        try {
          await requireCrew(request, request.params.sessionId)
          const b = (request.body ?? {}) as Record<string, unknown>
          const slot = await markSoundcheck(request.params.sessionId, request.params.slotId, {
            passed: typeof b.passed === 'boolean' ? b.passed : undefined,
            moveOnDeck: Boolean(b.moveOnDeck),
          })
          return reply.send({
            slot: {
              id: slot.id,
              status: slot.status,
              soundcheckPassed: slot.soundcheckPassed,
              hasStreamKey: Boolean(slot.streamKey),
            },
          })
        } catch (err) {
          return fail(reply, err)
        }
      },
    )

    authed.post<{ Params: { sessionId: string; slotId: string } }>(
      '/api/open-mic/sessions/:sessionId/slots/:slotId/go-live',
      async (request, reply) => {
        try {
          await requireCrew(request, request.params.sessionId)
          const out = await cutSlotLive(request.params.sessionId, request.params.slotId)
          return reply.send({
            slot: {
              id: out.slot.id,
              stageName: out.slot.stageName,
              status: out.slot.status,
              liveStartedAt: out.slot.liveStartedAt?.toISOString() ?? null,
              liveEndsAt: out.slot.liveEndsAt?.toISOString() ?? null,
            },
            serverNow: out.serverNow,
          })
        } catch (err) {
          return fail(reply, err)
        }
      },
    )

    authed.post<{ Params: { sessionId: string; slotId: string }; Body: Record<string, unknown> }>(
      '/api/open-mic/sessions/:sessionId/slots/:slotId/status',
      async (request, reply) => {
        try {
          await requireCrew(request, request.params.sessionId)
          const b = (request.body ?? {}) as Record<string, unknown>
          const slot = await updateSlotByCrew(request.params.sessionId, request.params.slotId, {
            status: b.status,
            approved: b.approved,
          })
          return reply.send({ slot: { id: slot.id, status: slot.status, approved: slot.approved } })
        } catch (err) {
          return fail(reply, err)
        }
      },
    )

    authed.post<{ Params: { sessionId: string }; Body: { slotIds?: unknown } }>(
      '/api/open-mic/sessions/:sessionId/reorder',
      async (request, reply) => {
        try {
          await requireCrew(request, request.params.sessionId)
          await reorderSessionSlots(request.params.sessionId, request.body?.slotIds)
          return reply.send({ ok: true })
        } catch (err) {
          return fail(reply, err)
        }
      },
    )

    authed.post<{ Params: { sessionId: string }; Body: { action?: unknown; minutes?: unknown } }>(
      '/api/open-mic/sessions/:sessionId/timer',
      async (request, reply) => {
        try {
          await requireCrew(request, request.params.sessionId)
          const action = request.body?.action
          if (action === 'extend') {
            const out = await controlLiveTimer(request.params.sessionId, {
              type: 'extend',
              minutes: Number(request.body?.minutes ?? 2),
            })
            return reply.send({
              liveEndsAt: out.slot.liveEndsAt?.toISOString() ?? null,
              pausedRemainingSeconds: out.slot.pausedRemainingSeconds,
              serverNow: out.serverNow,
            })
          }
          if (action === 'pause' || action === 'resume' || action === 'end_set') {
            const out = await controlLiveTimer(request.params.sessionId, { type: action })
            return reply.send({
              status: out.slot.status,
              liveEndsAt: out.slot.liveEndsAt?.toISOString() ?? null,
              pausedRemainingSeconds: out.slot.pausedRemainingSeconds,
              serverNow: out.serverNow,
            })
          }
          return reply.status(400).send({ error: 'invalid_action', message: 'action must be extend, pause, resume, or end_set' })
        } catch (err) {
          return fail(reply, err)
        }
      },
    )

    authed.post<{ Params: { sessionId: string }; Body: { status?: unknown } }>(
      '/api/open-mic/sessions/:sessionId/status',
      async (request, reply) => {
        try {
          await requireCrew(request, request.params.sessionId)
          const session = await setSessionStatus(request.params.sessionId, request.body?.status)
          return reply.send({ session })
        } catch (err) {
          return fail(reply, err)
        }
      },
    )
  })
}
