import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm'
import { isDclStream, validBookingSource } from '@virvixr/shared'
import type { Actor } from '../auth/actor.js'
import { accessFromGrant, activeGrantWhere, canWriteElement, liveWindowEnd, liveWindowStart } from '../auth/permissions.js'
import { isUuid } from '../auth/scene-from.js'
import { db } from '../db/connection.js'
import { accessGrants, bookings, sceneElements, scenePresets, scenes, streamingServers, venues } from '../db/schema.js'
import { flatProperties } from '../services/scene-serializer.js'
import { VenueError } from './service.js'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]
type Element = typeof sceneElements.$inferSelect

// Never resolve this through the scene's strongest role or nearest booking. Even an
// editor using a booking link is limited to that reservation's grant and its copy.
async function bookingContext(tx: Tx, actor: Actor, bookingId: string) {
  if (!isUuid(bookingId)) throw new VenueError(404, 'Booking not found')
  const now = new Date()
  const [row] = await tx
    .select({ booking: bookings, grant: accessGrants, venue: venues, presetId: scenePresets.id, activeId: scenes.activePresetId })
    .from(bookings)
    .innerJoin(accessGrants, eq(accessGrants.bookingId, bookings.id))
    .innerJoin(venues, eq(venues.id, bookings.venueId))
    .innerJoin(scenes, eq(scenes.id, venues.sceneId))
    .innerJoin(scenePresets, eq(scenePresets.id, bookings.bookingPresetId))
    .where(and(
      eq(bookings.id, bookingId), activeGrantWhere(actor, now), isNull(scenes.deletedAt),
      eq(accessGrants.sceneId, scenes.id), eq(scenePresets.sceneId, scenes.id), ne(scenePresets.id, venues.defaultPresetId),
    ))
    .limit(1)
    .for('share')
  if (!row) throw new VenueError(403, 'Booking access unavailable')
  const access = accessFromGrant(row, now)
  if (!access.scopes.has('screens')) throw new VenueError(403, 'Screen access required')
  return { ...row, access }
}

function mediaFields({ id, name, type, properties }: Element) {
  const props = flatProperties(properties)
  if (type === 'video') {
    return {
      id, name, type, liveSrc: typeof props.liveSrc === 'string' ? props.liveSrc : '',
      enableLiveStream: props.enableLiveStream === true,
    }
  }
  if (type === 'image') return { id, name, type, textureSrc: typeof props.textureSrc === 'string' ? props.textureSrc : '' }
  throw new VenueError(404, 'Booking media not found')
}

export async function getBookingPreset(actor: Actor, bookingId: string) {
  return db.transaction(async (tx) => {
    const { booking, venue, presetId, activeId, access } = await bookingContext(tx, actor, bookingId)
    const media = await tx.select().from(sceneElements)
      .where(and(eq(sceneElements.presetId, presetId), inArray(sceneElements.type, ['video', 'image'])))
      .orderBy(asc(sceneElements.name), asc(sceneElements.id))
    return {
      id: presetId, title: booking.title, venueName: venue.name, startsAt: booking.startsAt, endsAt: booking.endsAt,
      liveFrom: liveWindowStart(booking, venue.rules), liveUntil: liveWindowEnd(booking, venue.rules),
      active: activeId === presetId && access.booking?.window === 'live',
      elements: media.filter((el) => canWriteElement(access, el, { fieldKeys: [], propertyKeys: [] })).map(mediaFields),
    }
  })
}

function mediaSource(type: 'video' | 'image', value: unknown) {
  if (typeof value !== 'string' || !validBookingSource(type, value.trim())) throw new VenueError(400, 'Invalid media source')
  return value.trim()
}

function mediaChanges(type: Element['type'], body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.keys(body).length) {
    throw new VenueError(400, 'Expected media changes')
  }
  const changes: Record<string, string | boolean> = {}
  for (const [key, value] of Object.entries(body)) {
    if (type === 'video' && key === 'enableLiveStream' && typeof value === 'boolean') changes.enableLiveStream = value
    else if (type === 'video' && key === 'liveSrc') changes.liveSrc = mediaSource(type, value)
    else if (type === 'image' && key === 'textureSrc') changes.textureSrc = mediaSource(type, value)
    else throw new VenueError(400, 'Invalid booking media field')
  }
  return changes
}

export async function updateBookingMedia(actor: Actor, bookingId: string, elementId: string, body: unknown) {
  if (!isUuid(elementId)) throw new VenueError(404, 'Booking media not found')
  return db.transaction(async (tx) => {
    const { venue, presetId, access } = await bookingContext(tx, actor, bookingId)
    const target = and(eq(sceneElements.id, elementId), eq(sceneElements.presetId, presetId), inArray(sceneElements.type, ['video', 'image']))
    const [element] = await tx.select().from(sceneElements).where(target).for('update')
    const propertyKeys = body && typeof body === 'object' ? Object.keys(body) : []
    if (!element || !canWriteElement(access, element, { fieldKeys: [], propertyKeys })) {
      throw new VenueError(404, 'Booking media not found')
    }
    // Merge with the locked copy so a feed switch preserves its playlist, fallback and other settings.
    const changes = mediaChanges(element.type, body)
    const properties: Record<string, unknown> = { ...flatProperties(element.properties), ...changes }
    if (element.type === 'video') {
      // Virvi and Decentraland report their own live status. An external feed has
      // no status events, so the host's switch tells the player when to play it.
      const source = typeof properties.liveSrc === 'string' ? properties.liveSrc.trim() : ''
      delete properties.isLive
      if (properties.enableLiveStream === true && !isDclStream(source)) {
        if (!validBookingSource('video', source)) throw new VenueError(400, 'Invalid media source')
        const [managed] = await tx.select({ id: streamingServers.id }).from(streamingServers)
          .where(eq(streamingServers.hlsPlaylistUrl, source)).limit(1)
        if (!managed) properties.isLive = true
      }
    }
    const [updated] = await tx.update(sceneElements).set({ properties, updatedAt: new Date() }).where(target).returning()
    return { sceneId: venue.sceneId, presetId, element: mediaFields(updated), changed: Object.keys(changes) }
  })
}
