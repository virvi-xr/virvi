import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { eventFeeds, events, externalEvents, notifications, users } from '../src/db/schema.js'
import { notifyChangedListings } from '../src/external-events/links.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

/** LIV-90 part 2: Virvi events linked to listings elsewhere; changes are flagged, never applied by themselves. */
const H = 3_600_000
const DCL_ID = '9093ba72-b92f-4dd3-bb99-1d005587b814'

describe('linking events to listings', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let me: TestUser
  beforeEach(async () => { await resetDb(); app = await testApp(); me = await createUser() })
  afterEach(async () => { await app.close() })
  const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })
  async function listing(over: Partial<typeof externalEvents.$inferInsert> = {}) {
    return (await db.insert(externalEvents).values({ sourceKey: 'decentraland', platform: 'decentraland', externalId: DCL_ID, title: 'Mountain Rush', description: 'Climb', startsAt: new Date(Date.now() + 2 * H), endsAt: new Date(Date.now() + 4 * H), url: 'https://decentraland.org/jump/?position=-22,104', ...over }).returning())[0]
  }

  it('makes a Virvi event from a listing, linked to it, and inherits its cover image (LIV-352)', async () => {
    const cover = 'https://events-assets-099ac00.decentraland.org/poster/mountain-rush.jpg'
    const l = await listing({ imageUrl: cover })
    const res = await app.inject({ method: 'POST', url: `/api/external-events/${l.id}/create-event`, headers: as(me) })
    expect(res.statusCode, res.body).toBe(201)
    const ev = res.json().event
    expect(ev).toMatchObject({ name: 'Mountain Rush', description: 'Climb', ownerId: me.id, imageUrl: cover, imageKey: null })
    expect(new Date(ev.startTime).getTime()).toBe(l.startsAt.getTime())
    const links = (await app.inject({ method: 'GET', url: `/api/events/${ev.id}/external-links`, headers: as(me) })).json().links
    expect(links).toEqual([expect.objectContaining({ relation: 'mirrors', listing: expect.objectContaining({ id: l.id, title: 'Mountain Rush' }), changed: expect.objectContaining({ times: false, cancelled: false }) })])

    // Removing an inherited external cover clears imageUrl cleanly (imageKey is null, no R2 delete)
    const delRes = await app.inject({ method: 'DELETE', url: `/api/events/${ev.id}/image`, headers: as(me) })
    expect(delRes.statusCode, delRes.body).toBe(200)
    expect(delRes.json().event.imageUrl).toBeNull()
  })

  it("links an existing event by a pasted Decentraland link; refuses twice, others' events and hidden calendars", async () => {
    const l = await listing()
    const [ev] = await db.insert(events).values({ ownerId: me.id, name: 'Mine' }).returning()
    const link = (u: TestUser, body: Record<string, unknown>, eventId = ev.id) => app.inject({ method: 'POST', url: `/api/events/${eventId}/external-links`, headers: as(u), payload: body })
    expect((await link(me, { url: `https://decentraland.org/events/event/?id=${DCL_ID}` })).statusCode).toBe(201)
    expect((await link(me, { externalEventId: l.id })).json().error).toBe('already_linked')
    expect((await link(await createUser(), { externalEventId: l.id })).statusCode).toBe(403)
    // A private calendar someone else added isn't linkable
    const other = await createUser()
    const [feed] = await db.insert(eventFeeds).values({ url: 'https://cal.example/x.ics', name: 'X', addedBy: other.id }).returning()
    const hidden = await listing({ sourceKey: `feed:${feed.id}`, feedId: feed.id, platform: 'vrchat', externalId: 'h@x', url: 'https://vrchat.com/e/1' })
    expect((await link(me, { externalEventId: hidden.id })).json().error).toBe('listing_not_found')
    expect((await link(me, { url: 'https://vrchat.com/e/1' })).json().error).toBe('listing_not_found')
  })

  it('a listing that moves is flagged and its owner told once; Update to match moves the event, Keep mine keeps it', async () => {
    const l = await listing()
    const ev = (await app.inject({ method: 'POST', url: `/api/external-events/${l.id}/create-event`, headers: as(me) })).json().event
    const links = async () => (await app.inject({ method: 'GET', url: `/api/events/${ev.id}/external-links`, headers: as(me) })).json().links
    const moved = new Date(Date.now() + 26 * H)
    await db.update(externalEvents).set({ startsAt: moved, endsAt: new Date(moved.getTime() + 2 * H) }).where(eq(externalEvents.id, l.id))
    expect((await links())[0].changed.times).toBe(true)
    // The event itself didn't change
    expect((await db.select().from(events).where(eq(events.id, ev.id)))[0].startTime?.getTime()).toBe(l.startsAt.getTime())
    expect(await notifyChangedListings()).toBe(1)
    expect(await notifyChangedListings()).toBe(0)
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, me.id))
    expect(n).toMatchObject({ kind: 'event_listing_changed', data: expect.objectContaining({ eventId: ev.id, listingTitle: 'Mountain Rush', cancelled: false }) })
    const linkId = (await links())[0].id
    expect((await app.inject({ method: 'POST', url: `/api/events/${ev.id}/external-links/${linkId}/match`, headers: as(me) })).statusCode).toBe(200)
    expect((await db.select().from(events).where(eq(events.id, ev.id)))[0].startTime?.getTime()).toBe(moved.getTime())
    expect((await links())[0].changed.times).toBe(false)
    // Cancelled at the source: flagged; Keep mine clears the flag without touching the event
    await db.update(externalEvents).set({ status: 'cancelled' }).where(eq(externalEvents.id, l.id))
    expect((await links())[0].changed.cancelled).toBe(true)
    await app.inject({ method: 'POST', url: `/api/events/${ev.id}/external-links/${linkId}/keep`, headers: as(me) })
    expect((await links())[0].changed.cancelled).toBe(false)
    expect((await db.select().from(events).where(eq(events.id, ev.id)))[0].startTime?.getTime()).toBe(moved.getTime())
    expect((await app.inject({ method: 'DELETE', url: `/api/events/${ev.id}/external-links/${linkId}`, headers: as(me) })).statusCode).toBe(204)
    expect(await links()).toEqual([])
  })

  it('rejects malformed and unanchored UUIDs cleanly with 404 instead of 500', async () => {
    const l = await listing()
    const [ev] = await db.insert(events).values({ ownerId: me.id, name: 'Mine' }).returning()
    const junkUuid = `${l.id}-extra`
    expect((await app.inject({ method: 'POST', url: `/api/external-events/${junkUuid}/create-event`, headers: as(me) })).statusCode).toBe(404)
    expect((await app.inject({ method: 'POST', url: `/api/events/${ev.id}/external-links`, headers: as(me), payload: { externalEventId: junkUuid } })).statusCode).toBe(404)
    expect((await app.inject({ method: 'POST', url: `/api/events/${ev.id}/external-links/not-a-uuid/match`, headers: as(me) })).statusCode).toBe(404)
    expect((await app.inject({ method: 'POST', url: `/api/events/${ev.id}/external-links/not-a-uuid/keep`, headers: as(me) })).statusCode).toBe(404)
    expect((await app.inject({ method: 'DELETE', url: `/api/events/${ev.id}/external-links/${junkUuid}`, headers: as(me) })).statusCode).toBe(404)
  })

  it('requires real decentraland.org hostname when matching pasted links and enforces live DB admin role', async () => {
    const l = await listing()
    const [ev] = await db.insert(events).values({ ownerId: me.id, name: 'Mine' }).returning()
    // Substring decentraland.org in attacker path must NOT match Decentraland listing
    const spoofed = await app.inject({
      method: 'POST',
      url: `/api/events/${ev.id}/external-links`,
      headers: as(me),
      payload: { url: `https://evil.example/decentraland.org/events/${DCL_ID}` },
    })
    expect(spoofed.statusCode).toBe(404)
    expect(spoofed.json().error).toBe('listing_not_found')

    // Demoted admin with stale admin JWT cannot read or modify another user's event links
    const exAdmin = await createUser({ role: 'admin' })
    const staleAdminJwt = tokenFor(exAdmin)
    await db.update(users).set({ role: 'viewer' }).where(eq(users.id, exAdmin.id))
    expect((await app.inject({ method: 'GET', url: `/api/events/${ev.id}/external-links`, headers: { authorization: `Bearer ${staleAdminJwt}` } })).statusCode).toBe(403)
    expect((await app.inject({
      method: 'POST',
      url: `/api/events/${ev.id}/external-links`,
      headers: { authorization: `Bearer ${staleAdminJwt}` },
      payload: { externalEventId: l.id },
    })).statusCode).toBe(403)
  })

  it('links a manually submitted external listing URL without leaking it to other users, and rejects unsafe URLs', async () => {
    const [ev] = await db.insert(events).values({
      ownerId: me.id,
      name: 'Rooftop Set',
      description: 'Live electronic set',
      startTime: new Date(Date.now() + 2 * H),
      endTime: new Date(Date.now() + 4 * H),
    }).returning()

    // Rejects non-https and internal URLs
    expect((await app.inject({
      method: 'POST',
      url: `/api/events/${ev.id}/external-links`,
      headers: as(me),
      payload: { manual: true, url: 'http://secondlife.com/event/1', platform: 'second-life' },
    })).statusCode).toBe(400)
    expect((await app.inject({
      method: 'POST',
      url: `/api/events/${ev.id}/external-links`,
      headers: as(me),
      payload: { manual: true, url: 'https://127.0.0.1/internal', platform: 'second-life' },
    })).statusCode).toBe(400)

    // Valid manual listing links cleanly as `published`
    const res = await app.inject({
      method: 'POST',
      url: `/api/events/${ev.id}/external-links`,
      headers: as(me),
      payload: { manual: true, url: 'https://secondlife.com/my/community/events/event.php?id=9988', platform: 'second-life', relation: 'published' },
    })
    expect(res.statusCode, res.body).toBe(201)

    // Duplicate manual link returns 409
    const dup = await app.inject({
      method: 'POST',
      url: `/api/events/${ev.id}/external-links`,
      headers: as(me),
      payload: { manual: true, url: 'https://secondlife.com/my/community/events/event.php?id=9988', platform: 'second-life', relation: 'published' },
    })
    expect(dup.statusCode).toBe(409)

    // Visible in the event's linked listings
    const linksRes = await app.inject({ method: 'GET', url: `/api/events/${ev.id}/external-links`, headers: as(me) })
    expect(linksRes.statusCode).toBe(200)
    expect(linksRes.json().links).toHaveLength(1)
    expect(linksRes.json().links[0]).toMatchObject({
      relation: 'published',
      listing: {
        platform: 'second-life',
        title: 'Rooftop Set',
        url: 'https://secondlife.com/my/community/events/event.php?id=9988',
      },
    })

    // Never leaks into another user's Discover list
    const other = await createUser()
    const discoverOther = await app.inject({ method: 'GET', url: '/api/external-events', headers: as(other) })
    expect(discoverOther.statusCode).toBe(200)
    expect(discoverOther.json().events).toEqual([])

    // Another user cannot link on someone else's event
    expect((await app.inject({
      method: 'POST',
      url: `/api/events/${ev.id}/external-links`,
      headers: as(other),
      payload: { manual: true, url: 'https://vrchat.com/home/group/grp_1', platform: 'vrchat' },
    })).statusCode).toBe(403)
  })
})
