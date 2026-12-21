import type { FastifyInstance, FastifyReply } from 'fastify'
import { and, eq, inArray } from 'drizzle-orm'
import { VENUE_ROLE_SCOPES, isVenueRole } from '@virvixr/shared'
import { db } from '../db/connection.js'
import { events, eventSceneLinks, scenes, venues } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { isAdminRequest } from '../auth/admin.js'
import { isSceneDeleted, liveSceneIds } from '../scenes/live.js'
import { freshSuspensions, isSuspended } from '../auth/suspensions.js'
import { actorFromClaims } from '../auth/actor.js'
import { getBookingGrant, getSceneAccess, isFullAccess, isHostAccess } from '../auth/permissions.js'
import { getBookingPreset, updateBookingMedia } from '../venues/booking-preset.js'
import { elementChanged } from './scenes.js'
import { isUuid } from '../auth/scene-from.js'
import {
  type CreateVenueInput,
  VenueError,
  addGrant,
  bookingsForActor,
  cancelBooking,
  createBooking,
  createVenue,
  getBookingWithVenue,
  getGrant,
  getSceneVenueOverview,
  isValidTimeZone,
  listGrants,
  revokeGrant,
  updateGrant,
  updateVenue,
} from '../venues/service.js'

function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof VenueError) return reply.status(err.status).send({ error: err.message })
  throw err
}

export default async function venueRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate)
  app.addHook('preHandler', async (request, reply) => {
    const u = request.user
    if (!u || u.kind !== 'account' || u.trial || u.guest || Boolean(u.via)) {
      return reply.status(403).send({
        error: 'account_required',
        message: 'Venue and booking management requires a signed-in Virvi account or API key',
      })
    }
    if (u.readOnlyKey && request.method !== 'GET' && request.method !== 'HEAD') {
      return reply.status(403).send({
        error: 'read_only_key',
        message: 'A read-only API key cannot create or modify venues, bookings, or crew grants',
      })
    }
  })
  app.addHook('onSend', async (_request, reply) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
  })

  const actorOf = (request: { user: any }) => actorFromClaims(request.user)

  /** Admin, or owner of the scene (LIV-291: owners and admins only — not co-hosts or editors). */
  async function canManageScene(request: { user: any }, sceneId: string) {
    const access = await getSceneAccess(actorOf(request), sceneId)
    return isHostAccess(access)
  }

  /** Crew management: admins/owners always; grant holders only via a `crew` grant on this very booking. */
  async function crewAccess(request: { user: any }, bookingId: string, targetRole?: string) {
    const booking = await getBookingWithVenue(bookingId)
    const actor = actorOf(request)
    const access = await getSceneAccess(actor, booking.venue.sceneId)
    if (isFullAccess(access)) return { booking, grant: null }
    const grant = await getBookingGrant(actor, bookingId)
    if (!grant || !grant.scopes.includes('crew')) throw new VenueError(403, 'You cannot manage crew for this booking')
    if (targetRole === 'host' && grant.role !== 'host') throw new VenueError(403, 'Only the host can change the host')
    return { booking, grant }
  }

  /** A grant holder (not full access) may only hand out scopes they hold themselves, and only the host may hand out `crew`. */
  function assertGrantable(caller: { role: string; scopes: string[] } | null, scopes: unknown) {
    if (!caller || !Array.isArray(scopes)) return
    if (scopes.some((sc) => !caller.scopes.includes(sc) || (sc === 'crew' && caller.role !== 'host'))) {
      throw new VenueError(403, 'forbidden')
    }
  }

  /** Scopes a grant would end up with: the explicit list, else the role's defaults. */
  const requestedScopes = (role: unknown, scopes: unknown) =>
    scopes !== undefined ? scopes : isVenueRole(role) ? VENUE_ROLE_SCOPES[role] : undefined

  app.get<{ Params: { sceneId: string } }>('/api/scenes/:sceneId/venue', async (request, reply) => {
    const { sceneId } = request.params
    if (!isUuid(sceneId)) return reply.status(404).send({ error: 'Scene not found' })
    const scene = await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId), columns: { id: true, deletedAt: true } })
    if (!scene || scene.deletedAt) return reply.status(404).send({ error: 'Scene not found' })
    if (!(await canManageScene(request, sceneId))) return reply.status(403).send({ error: 'Forbidden' })
    const overview = await getSceneVenueOverview(sceneId)
    if (!overview) return reply.status(404).send({ error: 'Scene not found' })
    return reply.send(overview)
  })

  app.post<{ Body: Record<string, any> }>('/api/venues', async (request, reply) => {
    try {
      const sceneId = request.body?.sceneId
      if (typeof sceneId !== 'string' || !isUuid(sceneId)) return reply.status(400).send({ error: 'Invalid sceneId' })
      if (!(await canManageScene(request, sceneId))) return reply.status(403).send({ error: 'Forbidden' })
      return reply.status(201).send({ venue: await createVenue(request.body as CreateVenueInput) })
    } catch (err) {
      return fail(reply, err)
    }
  })

  app.get('/api/venues', async (_request, reply) => {
    // A deleted or suspended owner's venue (LIV-83 / LIV-34) is unlisted
    await freshSuspensions()
    const rows = await db
      .select({ venue: venues, sceneOwnerId: scenes.ownerId })
      .from(venues)
      .innerJoin(scenes, eq(venues.sceneId, scenes.id))
      .where(and(eq(venues.isListed, true), inArray(venues.sceneId, liveSceneIds())))
    return reply.send({ venues: rows.filter((r) => !isSuspended(r.sceneOwnerId)).map((r) => r.venue) })
  })

  app.get('/api/venues/bookings/mine', async (request, reply) => {
    const actor = actorOf(request)
    if (!actor.userId || !actor.verified) return reply.send({ bookings: [] })
    return reply.send({ bookings: await bookingsForActor(actor.userId, actor.wallet) })
  })

  app.get<{ Params: { venueId: string } }>('/api/venues/:venueId', async (request, reply) => {
    if (!isUuid(request.params.venueId)) return reply.status(404).send({ error: 'Venue not found' })
    const venue = await db.query.venues.findFirst({ where: eq(venues.id, request.params.venueId) })
    // Unlisted venues are visible only to people with some access to the venue's scene.
    if (!venue || (await isSceneDeleted(venue.sceneId)) || (!venue.isListed && (await getSceneAccess(actorOf(request), venue.sceneId)).level === 'none')) {
      return reply.status(404).send({ error: 'Venue not found' })
    }
    return reply.send({ venue })
  })

  app.patch<{ Params: { venueId: string }; Body: Record<string, any> }>('/api/venues/:venueId', async (request, reply) => {
    if (!isUuid(request.params.venueId)) return reply.status(404).send({ error: 'Venue not found' })
    try {
      const venue = await db.query.venues.findFirst({ where: eq(venues.id, request.params.venueId) })
      if (!venue) return reply.status(404).send({ error: 'Venue not found' })
      if (!(await canManageScene(request, venue.sceneId))) return reply.status(403).send({ error: 'Forbidden' })
      return reply.send({ venue: await updateVenue(venue.id, request.body ?? {}) })
    } catch (err) {
      return fail(reply, err)
    }
  })

  app.post<{ Params: { venueId: string }; Body: Record<string, any> }>('/api/venues/:venueId/bookings', async (request, reply) => {
    // Admin-only until self-serve booking + payments (sub-project 5).
    const actor = actorOf(request)
    if (!(actor.verified && (await isAdminRequest(request)))) return reply.status(403).send({ error: 'Only admins can create bookings right now' })
    if (!isUuid(request.params.venueId)) return reply.status(404).send({ error: 'Venue not found' })
    try {
      const result = await createBooking({ ...(request.body as any), venueId: request.params.venueId, createdByUserId: request.user.id })
      return reply.status(201).send(result)
    } catch (err) {
      return fail(reply, err)
    }
  })

  // Self-serve booking for listed venues (IA-6 / LIV-265): provisions time-bounded host access,
  // clones the venue preset, and optionally creates a linked Event ready for Live Console & What's On.
  app.post<{ Params: { venueId: string }; Body: Record<string, any> }>(
    '/api/venues/:venueId/book',
    { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } },
    async (request, reply) => {
      const actor = actorOf(request)
      if (!actor.userId || !actor.verified) {
        return reply.status(403).send({ error: 'Verify your account to book a venue' })
      }
      if (!isUuid(request.params.venueId)) return reply.status(404).send({ error: 'Venue not found' })
      const [row] = await db
        .select({ venue: venues, sceneOwnerId: scenes.ownerId, sceneDeletedAt: scenes.deletedAt })
        .from(venues)
        .innerJoin(scenes, eq(venues.sceneId, scenes.id))
        .where(eq(venues.id, request.params.venueId))
        .limit(1)
      await freshSuspensions()
      if (!row || !row.venue.isListed || row.sceneDeletedAt || isSuspended(row.sceneOwnerId)) {
        return reply.status(404).send({ error: 'Venue not found' })
      }
      const venue = row.venue
      try {
        const rawTitle = typeof request.body?.title === 'string' ? request.body.title : ''
        if (/[\x00-\x1f\x7f]/.test(rawTitle)) {
          return reply.status(400).send({ error: 'title cannot contain control characters' })
        }
        const title = rawTitle.trim().slice(0, 120)
        const rawDescription = typeof request.body?.description === 'string' ? request.body.description : ''
        if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(rawDescription)) {
          return reply.status(400).send({ error: 'description contains invalid characters' })
        }
        const description = rawDescription.trim().slice(0, 500) || null
        const rawTz = typeof request.body?.timezone === 'string' ? request.body.timezone : ''
        if (/[\x00-\x1f\x7f]/.test(rawTz) || rawTz.trim().length > 100 || (rawTz.trim() && !isValidTimeZone(rawTz.trim()))) {
          return reply.status(400).send({ error: 'timezone must be a valid timezone name' })
        }
        const timezone = rawTz.trim() || venue.timezone
        const result = await createBooking({
          venueId: venue.id,
          renterUserId: actor.userId,
          title,
          startsAt: request.body?.startsAt,
          endsAt: request.body?.endsAt,
          createdByUserId: actor.userId,
          requireFutureStart: true,
        })

        let linkedEvent: typeof events.$inferSelect | null = null
        if (request.body?.createEvent !== false) {
          const [ev] = await db
            .insert(events)
            .values({
              ownerId: actor.userId,
              orgId: request.user.orgId ?? null,
              name: title,
              description: description || `Booked at ${venue.name} in Virvi City.`,
              startTime: result.booking.startsAt,
              endTime: result.booking.endsAt,
              timezone,
            })
            .returning()
          await db.insert(eventSceneLinks).values({ eventId: ev.id, sceneId: venue.sceneId })
          linkedEvent = ev
        }

        return reply.status(201).send({ ...result, event: linkedEvent })
      } catch (err) {
        return fail(reply, err)
      }
    },
  )

  app.get<{ Params: { bookingId: string } }>('/api/venues/bookings/:bookingId/preset', async (request, reply) => {
    try {
      return reply.send({ preset: await getBookingPreset(actorOf(request), request.params.bookingId) })
    } catch (err) {
      return fail(reply, err)
    }
  })

  app.patch<{ Params: { bookingId: string; elementId: string } }>(
    '/api/venues/bookings/:bookingId/preset/:elementId',
    async (request, reply) => {
      try {
        const { bookingId, elementId } = request.params
        const { sceneId, presetId, element, changed } = await updateBookingMedia(actorOf(request), bookingId, elementId, request.body)
        await elementChanged(
          { sceneId, presetId, elementId: element.id, elementType: element.type, deleted: false },
          { user: request.user, action: 'element.updated', name: element.name, detail: { changed: changed.map((key) => `properties.${key}`) } },
        )
        return reply.send({ element })
      } catch (err) {
        return fail(reply, err)
      }
    },
  )

  app.post<{ Params: { bookingId: string } }>('/api/venues/bookings/:bookingId/cancel', async (request, reply) => {
    const actor = actorOf(request)
    if (!actor.userId || !actor.verified) return reply.status(403).send({ error: 'Forbidden' })
    if (!isUuid(request.params.bookingId)) return reply.status(404).send({ error: 'Booking not found' })
    try {
      const existing = await getBookingWithVenue(request.params.bookingId)
      // Who may cancel: an admin, the renter, the venue's owner (LIV-335), or whoever holds the booking's host role,
      // which covers a booking an admin made for a wallet with no account on it (LIV-338).
      const isRenter = existing.renterUserId === actor.userId
      const allowed =
        isRenter ||
        (await isAdminRequest(request)) ||
        (await canManageScene(request, existing.venue.sceneId)) ||
        (await getBookingGrant(actor, existing.id))?.role === 'host'
      if (!allowed) return reply.status(403).send({ error: 'Forbidden' })
      return reply.send({ booking: await cancelBooking(request.params.bookingId) })
    } catch (err) {
      return fail(reply, err)
    }
  })

  app.get<{ Params: { bookingId: string } }>('/api/venues/bookings/:bookingId/grants', async (request, reply) => {
    if (!isUuid(request.params.bookingId)) return reply.status(404).send({ error: 'Booking not found' })
    try {
      await crewAccess(request, request.params.bookingId)
      return reply.send({ grants: await listGrants(request.params.bookingId) })
    } catch (err) {
      return fail(reply, err)
    }
  })

  app.post<{ Params: { bookingId: string }; Body: Record<string, any> }>('/api/venues/bookings/:bookingId/grants', async (request, reply) => {
    if (!isUuid(request.params.bookingId)) return reply.status(404).send({ error: 'Booking not found' })
    try {
      const { grant: caller } = await crewAccess(request, request.params.bookingId)
      assertGrantable(caller, requestedScopes(request.body?.role, request.body?.scopes))
      const grant = await addGrant({ ...(request.body as any), bookingId: request.params.bookingId, grantedByUserId: request.user.id })
      return reply.status(201).send({ grant })
    } catch (err) {
      return fail(reply, err)
    }
  })

  app.patch<{ Params: { grantId: string }; Body: Record<string, any> }>('/api/venues/grants/:grantId', async (request, reply) => {
    if (!isUuid(request.params.grantId)) return reply.status(404).send({ error: 'Grant not found' })
    try {
      const grant = await getGrant(request.params.grantId)
      const { grant: caller } = await crewAccess(request, grant.bookingId, grant.role)
      if (caller && caller.id === grant.id) throw new VenueError(403, 'forbidden')
      assertGrantable(caller, requestedScopes(request.body?.role, request.body?.scopes))
      return reply.send({ grant: await updateGrant(grant.id, request.body ?? {}) })
    } catch (err) {
      return fail(reply, err)
    }
  })

  app.delete<{ Params: { grantId: string } }>('/api/venues/grants/:grantId', async (request, reply) => {
    if (!isUuid(request.params.grantId)) return reply.status(404).send({ error: 'Grant not found' })
    try {
      const grant = await getGrant(request.params.grantId)
      await crewAccess(request, grant.bookingId, grant.role)
      await revokeGrant(grant.id)
      return reply.status(204).send()
    } catch (err) {
      return fail(reply, err)
    }
  })
}
