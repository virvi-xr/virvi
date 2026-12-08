import type { FastifyInstance, FastifyReply } from 'fastify'
import { and, asc, eq, gte, ilike, inArray, lte, or, sql } from 'drizzle-orm'
import { BUILT_IN_LABELS, BUILT_IN_SOURCES, listIcal } from '../external-events/sources.js'
import { db } from '../db/connection.js'
import { eventFeeds, externalEvents } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { isAdminRequest } from '../auth/admin.js'
import { isUuid } from '../auth/scene-from.js'
import { storeFeedEvents } from '../external-events/sync.js'
import { acknowledgeListing, createEventFromListing, LinkError, linkedListings, linkListing, matchListing, unlinkListing } from '../external-events/links.js'
import { prepareDclPublish, publishToDcl, updateDclEvent } from '../external-events/publish.js'
import { getListing, setListing } from '../external-events/virvi-listings.js'
import { events } from '../db/schema.js'

/**
 * Discover (LIV-90): upcoming events on other platforms. Decentraland's for everyone; iCal feeds for whoever added them,
 * or everyone once a site admin makes one public.
 */
const PLATFORMS = ['decentraland', 'hyperfy', 'vrchat', 'secondlife', 'other'] as const
const FEED_NAME_MAX = 60
const escapeLike = (s: string) => s.replace(/[\\%_]/g, '\\$&')

export default async function externalEventRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate)
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  const requireAccountSession = async (request: { user?: { id?: string; kind?: string; guest?: boolean; trial?: boolean; viaApiKey?: boolean; readOnlyKey?: boolean; via?: string } }, reply: FastifyReply) => {
    const u = request.user
    if (!u?.id || u.kind !== 'account' || u.guest || u.trial || u.viaApiKey || u.readOnlyKey || u.via) {
      return reply.status(403).send({ error: 'Forbidden' })
    }
  }

  app.get<{ Querystring: { platform?: string; q?: string; live?: string; from?: string; to?: string } }>('/api/external-events', async (request) => {
    const now = new Date()
    const { platform, q, live } = request.query
    const from = request.query.from ? new Date(request.query.from) : null
    const to = request.query.to ? new Date(request.query.to) : null
    const search = q?.trim() ? escapeLike(q.trim().slice(0, 80)) : ''
    const visible = or(inArray(externalEvents.sourceKey, [...BUILT_IN_SOURCES]), eq(eventFeeds.public, true), eq(eventFeeds.addedBy, request.user.id))
    const upcoming = sql`coalesce(${externalEvents.endsAt}, ${externalEvents.startsAt} + interval '2 hours') >= ${now.toISOString()}::timestamptz`
    // Which platforms have anything coming up, whatever the filters: the page offers only those
    const counts = await db.select({ platform: externalEvents.platform, n: sql<number>`count(*)::int` }).from(externalEvents)
      .leftJoin(eventFeeds, eq(eventFeeds.id, externalEvents.feedId))
      .where(and(visible, eq(externalEvents.status, 'active'), upcoming)).groupBy(externalEvents.platform)
    const rows = await db.select({ e: externalEvents, feedName: eventFeeds.name }).from(externalEvents)
      .leftJoin(eventFeeds, eq(eventFeeds.id, externalEvents.feedId))
      .where(and(
        visible, eq(externalEvents.status, 'active'),
        upcoming,
        ...(platform && (PLATFORMS as readonly string[]).includes(platform) ? [eq(externalEvents.platform, platform)] : []),
        ...(search ? [or(ilike(externalEvents.title, `%${search}%`), ilike(externalEvents.organiser, `%${search}%`))] : []),
        ...(live === 'true' ? [lte(externalEvents.startsAt, now)] : []),
        ...(from && !Number.isNaN(from.getTime()) ? [gte(externalEvents.startsAt, from)] : []),
        ...(to && !Number.isNaN(to.getTime()) ? [lte(externalEvents.startsAt, to)] : []),
      ))
      .orderBy(asc(externalEvents.startsAt)).limit(200)
    return {
      platforms: Object.fromEntries(counts.map((c) => [c.platform, Number(c.n)])),
      events: rows.map(({ e, feedName }) => ({
        id: e.id, platform: e.platform, title: e.title, description: e.description, startsAt: e.startsAt, endsAt: e.endsAt,
        imageUrl: e.imageUrl, location: e.location, url: e.url, organiser: e.organiser, categories: e.categories, attendees: e.attendees,
        live: e.startsAt.getTime() <= now.getTime(), source: BUILT_IN_LABELS[e.sourceKey] ?? feedName ?? 'A feed',
      })),
    }
  })

  // Feeds: yours (with their links) and the public ones (names only, unless you're an admin)
  app.get('/api/event-feeds', async (request) => {
    const admin = await isAdminRequest(request)
    const rows = await db.select().from(eventFeeds).where(or(eq(eventFeeds.addedBy, request.user.id), eq(eventFeeds.public, true))).orderBy(asc(eventFeeds.name))
    return {
      feeds: rows.map((f) => {
        const mine = f.addedBy === request.user.id
        return { id: f.id, name: f.name, platform: f.platform, public: f.public, mine, url: mine || admin ? f.url : null, lastSyncedAt: f.lastSyncedAt, lastError: mine || admin ? f.lastError : null }
      }),
    }
  })

  app.post<{ Body: { url?: unknown; name?: unknown; platform?: unknown } }>('/api/event-feeds', { preHandler: [requireAccountSession], config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (request, reply) => {
    const raw = typeof request.body?.url === 'string' ? request.body.url.trim().replace(/^webcal:\/\//i, 'https://') : ''
    let validUrl = false
    if (/^https:\/\/\S+$/.test(raw) && raw.length <= 1000 && !/[\x00-\x1f\x7f]/.test(raw)) {
      try {
        const u = new URL(raw)
        validUrl = u.protocol === 'https:' && !u.username && !u.password
      } catch {
        validUrl = false
      }
    }
    if (!validUrl) return reply.status(400).send({ error: 'bad_url', message: 'Paste the calendar\'s link: it starts with https:// or webcal://.' })
    const name = typeof request.body?.name === 'string'
      ? request.body.name.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, FEED_NAME_MAX)
      : ''
    if (!name) return reply.status(400).send({ error: 'bad_name', message: 'Give the calendar a name.' })
    const platform = (PLATFORMS as readonly string[]).includes(String(request.body?.platform)) ? String(request.body?.platform) : 'other'
    // Validate & read the iCal feed before writing to the DB so unreadable/SSRF URLs are never stored even transiently
    let parsedEvents
    try {
      parsedEvents = await listIcal(raw)
    } catch (err) {
      const reason = (err instanceof Error ? err.message : String(err)).slice(0, 200)
      return reply.status(400).send({ error: 'unreadable', message: `Virvi couldn't read that calendar (${reason}). Check it's a public iCal (.ics) link.` })
    }
    const feed = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`event_feeds:${request.user.id}`}))`)
      const mineCount = await tx.select({ n: sql<number>`count(*)::int` }).from(eventFeeds).where(eq(eventFeeds.addedBy, request.user.id))
      if (Number(mineCount[0]?.n ?? 0) >= 20) return null
      const [inserted] = await tx.insert(eventFeeds).values({ url: raw, name, platform, addedBy: request.user.id }).returning()
      return inserted
    })
    if (!feed) return reply.status(409).send({ error: 'too_many', message: 'You can add up to 20 calendars.' })
    const count = await storeFeedEvents(feed.id, feed.platform, parsedEvents)
    return reply.status(201).send({ feed: { id: feed.id, name: feed.name, platform: feed.platform, public: false, mine: true, url: feed.url }, events: count })
  })

  app.patch<{ Params: { id: string }; Body: { public?: unknown } }>('/api/event-feeds/:id', async (request, reply) => {
    if (!(await isAdminRequest(request))) return reply.status(403).send({ error: 'forbidden', message: 'Only Virvi admins can share a calendar with everyone.' })
    if (!isUuid(request.params.id) || typeof request.body?.public !== 'boolean') return reply.status(400).send({ error: 'bad_request' })
    const [feed] = await db.update(eventFeeds).set({ public: request.body.public }).where(eq(eventFeeds.id, request.params.id)).returning()
    if (!feed) return reply.status(404).send({ error: 'not_found' })
    return { feed: { id: feed.id, public: feed.public } }
  })

  app.delete<{ Params: { id: string } }>('/api/event-feeds/:id', { preHandler: [requireAccountSession] }, async (request, reply) => {
    if (!isUuid(request.params.id)) return reply.status(404).send({ error: 'not_found' })
    const [feed] = await db.select().from(eventFeeds).where(eq(eventFeeds.id, request.params.id))
    if (!feed || (feed.addedBy !== request.user.id && !(await isAdminRequest(request)))) return reply.status(404).send({ error: 'not_found' })
    await db.delete(eventFeeds).where(eq(eventFeeds.id, feed.id))
    return reply.status(204).send()
  })

  // ── Linking Virvi events to listings (LIV-90 part 2) ──
  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof LinkError) return reply.status(e.status).send({ error: e.code, message: e.message })
    throw e
  }
  app.post<{ Params: { id: string } }>('/api/external-events/:id/create-event', async (request, reply) => {
    try { return reply.status(201).send({ event: await createEventFromListing(request.user, request.params.id) }) } catch (e) { return fail(reply, e) }
  })
  app.get<{ Params: { eventId: string } }>('/api/events/:eventId/external-links', async (request, reply) => {
    if (!isUuid(request.params.eventId)) return reply.status(404).send({ error: 'Event not found' })
    const ev = await db.query.events.findFirst({ where: eq(events.id, request.params.eventId) })
    if (!ev) return reply.status(404).send({ error: 'Event not found' })
    if (ev.ownerId !== request.user.id && !(await isAdminRequest(request))) return reply.status(403).send({ error: 'Forbidden' })
    return { links: await linkedListings(ev.id) }
  })
  app.post<{ Params: { eventId: string }; Body: { externalEventId?: unknown; url?: unknown; relation?: unknown; platform?: unknown; manual?: unknown } }>('/api/events/:eventId/external-links', async (request, reply) => {
    try { return reply.status(201).send({ link: await linkListing(request.user, request.params.eventId, request.body ?? {}) }) } catch (e) { return fail(reply, e) }
  })
  app.delete<{ Params: { eventId: string; linkId: string } }>('/api/events/:eventId/external-links/:linkId', async (request, reply) => {
    try { await unlinkListing(request.user, request.params.eventId, request.params.linkId); return reply.status(204).send() } catch (e) { return fail(reply, e) }
  })
  app.post<{ Params: { eventId: string; linkId: string } }>('/api/events/:eventId/external-links/:linkId/match', async (request, reply) => {
    try { await matchListing(request.user, request.params.eventId, request.params.linkId); return { ok: true } } catch (e) { return fail(reply, e) }
  })
  app.post<{ Params: { eventId: string; linkId: string } }>('/api/events/:eventId/external-links/:linkId/keep', async (request, reply) => {
    try { await acknowledgeListing(request.user, request.params.eventId, request.params.linkId); return { ok: true } } catch (e) { return fail(reply, e) }
  })

  // ── Publishing to Decentraland (LIV-90 part 3): prepared here, signed in the browser, forwarded here ──
  app.get<{ Params: { eventId: string } }>('/api/events/:eventId/decentraland', { preHandler: [requireAccountSession] }, async (request, reply) => {
    if (!isUuid(request.params.eventId)) return reply.status(404).send({ error: 'Event not found' })
    try { return await prepareDclPublish(request.user, request.params.eventId) } catch (e) { return fail(reply, e) }
  })
  app.post<{ Params: { eventId: string }; Body: { headers?: unknown } }>('/api/events/:eventId/decentraland', { preHandler: [requireAccountSession], config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    if (!isUuid(request.params.eventId)) return reply.status(404).send({ error: 'Event not found' })
    try { return reply.status(201).send({ published: await publishToDcl(request.user, request.params.eventId, request.body?.headers) }) } catch (e) { return fail(reply, e) }
  })
  app.patch<{ Params: { eventId: string }; Body: { headers?: unknown } }>('/api/events/:eventId/decentraland', { preHandler: [requireAccountSession], config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    if (!isUuid(request.params.eventId)) return reply.status(404).send({ error: 'Event not found' })
    try { return reply.status(200).send({ published: await updateDclEvent(request.user, request.params.eventId, request.body?.headers) }) } catch (e) { return fail(reply, e) }
  })

  // ── Listing a Virvi event on the public What's on board (LIV-244) ──
  app.get<{ Params: { eventId: string } }>('/api/events/:eventId/listing', async (request, reply) => {
    if (!isUuid(request.params.eventId)) return reply.status(404).send({ error: 'Event not found' })
    try { return await getListing(request.user, request.params.eventId) } catch (e) { return fail(reply, e) }
  })
  app.put<{ Params: { eventId: string }; Body: { listed?: unknown; goUrl?: unknown } }>('/api/events/:eventId/listing', async (request, reply) => {
    if (!isUuid(request.params.eventId)) return reply.status(404).send({ error: 'Event not found' })
    try { return await setListing(request.user, request.params.eventId, request.body ?? {}) } catch (e) { return fail(reply, e) }
  })
}
