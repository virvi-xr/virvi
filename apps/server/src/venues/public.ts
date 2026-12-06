/**
 * Public Virvi City / Venue showcase queries (IA-6 / LIV-265).
 * Returns listed venues, their deployed platforms, thumbnails, rules, and anonymized
 * upcoming booked time ranges (never exposing renter names, wallets, or private titles).
 */
import { and, asc, desc, eq, gt, inArray } from 'drizzle-orm'
import type { VenueRules } from '@virvixr/shared'
import { db } from '../db/connection.js'
import { bookings, sceneDeployments, scenes, venues } from '../db/schema.js'
import { isSceneDeleted, liveSceneIds } from '../scenes/live.js'
import { isUuid } from '../auth/scene-from.js'

export interface PublicBookedSlot {
  startsAt: string
  endsAt: string
  status: 'confirmed' | 'live'
}

export interface PublicVenue {
  id: string
  sceneId: string
  name: string
  slug: string
  description: string | null
  kind: 'permanent' | 'popup'
  timezone: string
  rules: VenueRules
  thumbnailUrl: string | null
  platforms: string[]
  upcomingBooked: PublicBookedSlot[]
}

/** List all publicly listed venues on live scenes, enriched with platforms and anonymized booked windows. */
export async function listPublicVenues(now = new Date()): Promise<PublicVenue[]> {
  const rows = await db
    .select({
      venue: venues,
      sceneName: scenes.name,
      sceneThumbnailUrl: scenes.thumbnailUrl,
    })
    .from(venues)
    .innerJoin(scenes, eq(venues.sceneId, scenes.id))
    .where(and(eq(venues.isListed, true), inArray(venues.sceneId, liveSceneIds())))
    .orderBy(asc(venues.name))
    .limit(200)

  if (rows.length === 0) return []

  const sceneIds = rows.map((r) => r.venue.sceneId)
  const venueIds = rows.map((r) => r.venue.id)

  const [deploys, activeBookings] = await Promise.all([
    db
      .select({
        sceneId: sceneDeployments.sceneId,
        platform: sceneDeployments.platform,
        status: sceneDeployments.status,
        createdAt: sceneDeployments.createdAt,
      })
      .from(sceneDeployments)
      .where(inArray(sceneDeployments.sceneId, sceneIds))
      .orderBy(desc(sceneDeployments.createdAt)),
    db
      .select({
        venueId: bookings.venueId,
        startsAt: bookings.startsAt,
        endsAt: bookings.endsAt,
        status: bookings.status,
      })
      .from(bookings)
      .where(and(
        inArray(bookings.venueId, venueIds),
        inArray(bookings.status, ['confirmed', 'live']),
        gt(bookings.endsAt, now),
      ))
      .orderBy(asc(bookings.startsAt)),
  ])

  const platformsByScene = new Map<string, Set<string>>()
  for (const d of deploys) {
    if (d.status !== 'deployed' || !d.platform) continue
    let set = platformsByScene.get(d.sceneId)
    if (!set) {
      set = new Set<string>()
      platformsByScene.set(d.sceneId, set)
    }
    set.add(d.platform)
  }

  const slotsByVenue = new Map<string, PublicBookedSlot[]>()
  for (const b of activeBookings) {
    const list = slotsByVenue.get(b.venueId) ?? []
    list.push({
      startsAt: b.startsAt.toISOString(),
      endsAt: b.endsAt.toISOString(),
      status: b.status === 'live' ? 'live' : 'confirmed',
    })
    slotsByVenue.set(b.venueId, list)
  }

  return rows.map(({ venue, sceneThumbnailUrl }) => ({
    id: venue.id,
    sceneId: venue.sceneId,
    name: venue.name,
    slug: venue.slug,
    description: venue.description,
    kind: venue.kind as 'permanent' | 'popup',
    timezone: venue.timezone,
    rules: venue.rules,
    thumbnailUrl: sceneThumbnailUrl,
    platforms: [...(platformsByScene.get(venue.sceneId) ?? [])],
    upcomingBooked: slotsByVenue.get(venue.id) ?? [],
  }))
}

/** Return anonymized booked windows for a single publicly listed venue. */
export async function getPublicVenueAvailability(venueId: string, now = new Date()): Promise<PublicVenue | null> {
  if (!isUuid(venueId)) return null
  const venue = await db.query.venues.findFirst({ where: eq(venues.id, venueId) })
  if (!venue || !venue.isListed || (await isSceneDeleted(venue.sceneId))) return null
  const all = await listPublicVenues(now)
  return all.find((v) => v.id === venueId) ?? null
}
