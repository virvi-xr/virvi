import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { dclWorldDestinations, eventSceneLinks, hyperfyWorlds, users } from '../src/db/schema.js'
import { noteSuspension } from '../src/auth/suspensions.js'
import { resetDb } from './helpers/db.js'
import { testApp, createUser, createScene, tokenFor } from './helpers/factories.js'
import { addGrant, createBooking, createVenue, getBookingWithVenue, getGrant, listGrants, revokeGrant, updateGrant, updateVenue } from '../src/venues/service.js'

const H = 3_600_000
const as = (u: any) => ({ authorization: `Bearer ${tokenFor(u)}` })

describe('Public Virvi City venues & self-serve booking (IA-6 / LIV-265)', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); app = await testApp() })
  afterEach(() => app.close())

  async function createListedVenue(listed = true) {
    const admin = await createUser({ role: 'admin' })
    const { scene } = await createScene(admin, 'Virvi Gallery')
    const suffix = Math.random().toString(36).slice(2, 7)
    await db.insert(dclWorldDestinations).values({
      sceneId: scene.id,
      ownerUserId: admin.id,
      ownerWallet: '0x00000000000000000000000000000000000000aa',
      kind: 'world',
      worldName: `virvicity-${suffix}.dcl.eth`,
      base: '0,0',
      parcels: ['0,0'],
      mode: 'virvi',
      status: 'ok',
    })
    await db.insert(hyperfyWorlds).values({
      sceneId: scene.id,
      ownerId: admin.id,
      name: 'Virvi City Hyperfy',
      kind: 'hosted',
      keyHash: `kh_${suffix}_${Math.random().toString(36).slice(2, 10)}`,
      keyPrefix: 'vw_test00000',
      slug: `virvi-city-${suffix}`,
      address: `virvi-city-${suffix}.virvi.world`,
      status: 'running',
    })
    const res = await app.inject({
      method: 'POST',
      url: '/api/venues',
      headers: as(admin),
      payload: {
        sceneId: scene.id,
        name: 'Virvi City Gallery',
        slug: `virvi-gallery-${suffix}`,
        description: 'Multi-platform showcase space in Virvi City.',
        timezone: 'America/New_York',
        isListed: listed,
      },
    })
    expect(res.statusCode).toBe(201)
    return { admin, scene, venue: res.json().venue }
  }

  it('serves a listed venue by its link name, and hides unlisted or unknown ones', async () => {
    const listed = await createListedVenue(true)
    const unlisted = await createListedVenue(false)

    const ok = await app.inject({ method: 'GET', url: `/api/public/venues/by-slug/${listed.venue.slug}` })
    expect(ok.statusCode).toBe(200)
    expect(ok.json().venue.id).toBe(listed.venue.id)
    expect(ok.json().venue.slug).toBe(listed.venue.slug)
    expect(ok.json().venue.places).toHaveLength(2)
    expect(ok.json().venue.upcomingBooked).toEqual([])

    // Link names are stored lowercase; a shared link typed in capitals still finds the venue
    const upper = await app.inject({ method: 'GET', url: `/api/public/venues/by-slug/${listed.venue.slug.toUpperCase()}` })
    expect(upper.statusCode).toBe(200)

    for (const slug of [unlisted.venue.slug, 'no-such-venue', 'not%20a%20slug']) {
      const res = await app.inject({ method: 'GET', url: `/api/public/venues/by-slug/${slug}` })
      expect(res.statusCode, slug).toBe(404)
    }
  })

  it("lets the venue's owner cancel a booking at their venue, and still refuses a stranger (LIV-335)", async () => {
    const owner = await createUser()
    const stranger = await createUser()
    const { scene } = await createScene(owner, 'Owner Hall')
    const made = await app.inject({
      method: 'POST',
      url: '/api/venues',
      headers: as(owner),
      payload: { sceneId: scene.id, name: 'Owner Hall', slug: `owner-hall-${Math.random().toString(36).slice(2, 7)}` },
    })
    expect(made.statusCode).toBe(201)
    const renter = await createUser()
    const { booking } = await createBooking({
      venueId: made.json().venue.id,
      renterUserId: renter.id,
      title: 'Somebody Else\'s Show',
      startsAt: new Date(Date.now() + 24 * H).toISOString(),
      endsAt: new Date(Date.now() + 26 * H).toISOString(),
      createdByUserId: renter.id,
    })

    const refused = await app.inject({ method: 'POST', url: `/api/venues/bookings/${booking.id}/cancel`, headers: as(stranger) })
    expect(refused.statusCode).toBe(403)

    const canceled = await app.inject({ method: 'POST', url: `/api/venues/bookings/${booking.id}/cancel`, headers: as(owner) })
    expect(canceled.statusCode).toBe(200)
    expect(canceled.json().booking.status).toBe('canceled')
  })

  it('lets the host of a booking made for a wallet cancel it (LIV-338)', async () => {
    const { admin, venue } = await createListedVenue(true)
    const wallet = '0x00000000000000000000000000000000000000b7'
    const host = await createUser({ wallet })
    const { booking } = await createBooking({
      venueId: venue.id,
      renterWallet: wallet,
      title: 'Wallet Booking',
      startsAt: new Date(Date.now() + 24 * H).toISOString(),
      endsAt: new Date(Date.now() + 26 * H).toISOString(),
      createdByUserId: admin.id,
    })
    expect(booking.renterUserId).toBeNull()

    const canceled = await app.inject({ method: 'POST', url: `/api/venues/bookings/${booking.id}/cancel`, headers: as(host) })
    expect(canceled.statusCode).toBe(200)
    expect(canceled.json().booking.status).toBe('canceled')
  })

  it('refuses a self-serve booking that has already started (LIV-337)', async () => {
    const { venue } = await createListedVenue(true)
    const creator = await createUser()
    const res = await app.inject({
      method: 'POST',
      url: `/api/venues/${venue.id}/book`,
      headers: as(creator),
      payload: {
        title: 'Already Started',
        startsAt: new Date(Date.now() - 1 * H).toISOString(),
        endsAt: new Date(Date.now() + 2 * H).toISOString(),
      },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toBe('Booking must start in the future')
  })

  it('refuses a time zone that is not a real one, for a venue and for a booking (LIV-339)', async () => {
    const { admin, venue } = await createListedVenue(true)
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/venues/${venue.id}`,
      headers: as(admin),
      payload: { timezone: 'Mars/Olympus_Mons' },
    })
    expect(patched.statusCode).toBe(400)
    const ok = await app.inject({ method: 'PATCH', url: `/api/venues/${venue.id}`, headers: as(admin), payload: { timezone: 'Europe/Madrid' } })
    expect(ok.statusCode).toBe(200)

    const creator = await createUser()
    const booked = await app.inject({
      method: 'POST',
      url: `/api/venues/${venue.id}/book`,
      headers: as(creator),
      payload: {
        title: 'Bad Zone',
        startsAt: new Date(Date.now() + 24 * H).toISOString(),
        endsAt: new Date(Date.now() + 26 * H).toISOString(),
        timezone: 'Mars/Olympus_Mons',
      },
    })
    expect(booked.statusCode).toBe(400)
  })

  it('serves only listed venues publicly with live places, platforms, and anonymized booked slots', async () => {
    const listed = await createListedVenue(true)
    await createListedVenue(false)

    const pub = await app.inject({ method: 'GET', url: '/api/public/venues' })
    expect(pub.statusCode).toBe(200)
    const list = pub.json().venues
    expect(list).toHaveLength(1)
    expect(list[0].id).toBe(listed.venue.id)
    expect(list[0].platforms.sort()).toEqual(['decentraland', 'hyperfy'])
    expect(list[0].places).toHaveLength(2)
    expect(list[0].places.map((p: any) => p.kind).sort()).toEqual(['dcl_world', 'hyperfy'])
    expect(list[0].upcomingBooked).toEqual([])
  })

  it('allows verified creators to self-book listed venues, creates a linked Event, blocks overlaps, and lets renter cancel', async () => {
    const { venue, scene } = await createListedVenue(true)
    const creator = await createUser()
    const stranger = await createUser()

    const startsAt = new Date(Date.now() + 24 * H).toISOString()
    const endsAt = new Date(Date.now() + 26 * H).toISOString()

    const booked = await app.inject({
      method: 'POST',
      url: `/api/venues/${venue.id}/book`,
      headers: as(creator),
      payload: {
        title: 'Neon Jacket Launch',
        description: 'Showing off my Design Studio collection.',
        startsAt,
        endsAt,
        timezone: 'America/New_York',
      },
    })
    expect(booked.statusCode).toBe(201)
    const { booking, hostGrant, event } = booked.json()
    expect(booking.renterUserId).toBe(creator.id)
    expect(hostGrant.role).toBe('host')
    expect(event.name).toBe('Neon Jacket Launch')

    const links = await db.select().from(eventSceneLinks).where(eq(eventSceneLinks.eventId, event.id))
    expect(links.map((l) => l.sceneId)).toEqual([scene.id])

    // Public availability exposes only the booked window (no renter title/wallet)
    const avail = await app.inject({ method: 'GET', url: `/api/public/venues/${venue.id}/availability` })
    expect(avail.statusCode).toBe(200)
    expect(avail.headers['cache-control']).toBe('public, max-age=60')
    expect(avail.json().bookedSlots).toHaveLength(1)
    expect(avail.json().bookedSlots[0]).not.toHaveProperty('title')
    expect(avail.json().bookedSlots[0]).not.toHaveProperty('renterWallet')

    // Overlapping self-serve booking is rejected with 409
    const clash = await app.inject({
      method: 'POST',
      url: `/api/venues/${venue.id}/book`,
      headers: as(stranger),
      payload: {
        title: 'Overlap Attempt',
        startsAt: new Date(Date.now() + 25 * H).toISOString(),
        endsAt: new Date(Date.now() + 27 * H).toISOString(),
      },
    })
    expect(clash.statusCode).toBe(409)

    // Stranger cannot cancel; renter can cancel their own booking
    const badCancel = await app.inject({
      method: 'POST',
      url: `/api/venues/bookings/${booking.id}/cancel`,
      headers: as(stranger),
    })
    expect(badCancel.statusCode).toBe(403)

    const okCancel = await app.inject({
      method: 'POST',
      url: `/api/venues/bookings/${booking.id}/cancel`,
      headers: as(creator),
    })
    expect(okCancel.statusCode).toBe(200)
    expect(okCancel.json().booking.status).toBe('canceled')
  })

  it('rejects self-serve booking on unlisted venues', async () => {
    const { venue } = await createListedVenue(false)
    const creator = await createUser()
    const res = await app.inject({
      method: 'POST',
      url: `/api/venues/${venue.id}/book`,
      headers: as(creator),
      payload: {
        title: 'Sneaky',
        startsAt: new Date(Date.now() + 24 * H).toISOString(),
        endsAt: new Date(Date.now() + 26 * H).toISOString(),
      },
    })
    expect(res.statusCode).toBe(404)
  })

  it('rejects non-UUID ids, extreme venue rules, and updates to revoked grants cleanly', async () => {
    await expect(createVenue({ sceneId: 'not-a-uuid', name: 'X', slug: 'x' })).rejects.toMatchObject({ status: 404 })
    await expect(updateVenue('not-a-uuid', { name: 'Y' })).rejects.toMatchObject({ status: 404 })
    await expect(getBookingWithVenue('not-a-uuid')).rejects.toMatchObject({ status: 404 })
    await expect(getGrant('not-a-uuid')).rejects.toMatchObject({ status: 404 })
    expect(await listGrants('not-a-uuid')).toEqual([])

    const admin = await createUser({ role: 'admin' })
    const { scene } = await createScene(admin, 'Rules Check')
    await expect(
      createVenue({ sceneId: scene.id, name: 'Overflow', slug: 'overflow', rules: { setupLeadMinutes: 1_000_000 } }),
    ).rejects.toMatchObject({ status: 400 })
    await expect(
      createVenue({ sceneId: scene.id, name: 'BadIds', slug: 'bad-ids', rentableElementIds: ['not-a-uuid'] }),
    ).rejects.toMatchObject({ status: 400 })

    const { venue } = await createListedVenue(true)
    const { booking } = await createBooking({
      venueId: venue.id,
      renterWallet: '0x00000000000000000000000000000000000000a1',
      title: 'Test Booking',
      startsAt: new Date(Date.now() + 24 * H),
      endsAt: new Date(Date.now() + 26 * H),
      createdByUserId: admin.id,
    })
    const crew = await addGrant({
      bookingId: booking.id,
      walletAddress: '0x00000000000000000000000000000000000000b2',
      role: 'vj',
      grantedByUserId: admin.id,
    })
    await revokeGrant(crew.id)
    await expect(updateGrant(crew.id, { role: 'lighting' })).rejects.toMatchObject({ status: 409 })
  })

  it('hides suspended owners venues from public showcase/booking and rejects control chars on self-booking', async () => {
    const { admin, venue } = await createListedVenue(true)
    const renter = await createUser()

    const badTitle = await app.inject({
      method: 'POST',
      url: `/api/venues/${venue.id}/book`,
      headers: as(renter),
      payload: {
        title: 'Bad\nTitle',
        startsAt: new Date(Date.now() + 24 * H).toISOString(),
        endsAt: new Date(Date.now() + 26 * H).toISOString(),
      },
    })
    expect(badTitle.statusCode).toBe(400)

    await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, admin.id))
    noteSuspension(admin.id, true)
    try {
      const pub = await app.inject({ method: 'GET', url: '/api/public/venues' })
      expect(pub.statusCode).toBe(200)
      expect(pub.json().venues).toHaveLength(0)

      const avail = await app.inject({ method: 'GET', url: `/api/public/venues/${venue.id}/availability` })
      expect(avail.statusCode).toBe(404)

      const bookBlocked = await app.inject({
        method: 'POST',
        url: `/api/venues/${venue.id}/book`,
        headers: as(renter),
        payload: {
          title: 'Valid Booking',
          startsAt: new Date(Date.now() + 24 * H).toISOString(),
          endsAt: new Date(Date.now() + 26 * H).toISOString(),
        },
      })
      expect(bookBlocked.statusCode).toBe(404)
    } finally {
      noteSuspension(admin.id, false)
    }
  })
})
