import { and, eq, gte, inArray, isNotNull, lte, sql, isNull } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { eventExternalLinks, eventSceneLinks, events, externalEvents, hyperfyWorlds, scenes, users } from '../db/schema.js'
import { isVirviAdmin } from '../auth/admin.js'
import { isUuid } from '../auth/scene-from.js'
import { activePublicLocations, type PublicEventLocation } from '../events/locations.js'
import { LinkError } from './links.js'
import { locationOf } from './publish.js'

/**
 * Virvi's own events on What's on (LIV-244): an owner turns listing on. Where it is and the Go there link come from
 * the event's scenes (a Decentraland deployment, a hosted Hyperfy world), or from the link the owner gives (a self-run
 * Hyperfy world, anything else). An event already on Decentraland's calendar from Virvi shows there instead, once.
 */
const DEFAULT_MS = 2 * 3_600_000
const AHEAD_MS = 14 * 86_400_000
const GO_URL_MAX = 1000

export interface VirviPlace {
  platform: string
  platformName?: string | null
  location: string | null
  url: string | null
  locations?: PublicEventLocation[]
}

/**
 * Where an event happens: combines explicit locations (LIV-289) and auto-derived locations from linked scenes.
 * Preserves backwards compatibility with legacy `goUrl` overrides.
 */
export async function placeOfEvent(ev: { id: string; goUrl: string | null }): Promise<VirviPlace> {
  const locs = await activePublicLocations(ev.id)
  if (locs.length > 0) {
    const primary = locs[0]
    // For manual locations, prefer the explicit primary location's joinUrl; for scene-derived locations,
    // allow a legacy goUrl override to win (preserving LIV-244 behavior).
    const derivedOnly = locs.every((l) => l.source === 'scene')
    const url = derivedOnly
      ? (ev.goUrl ?? primary.url ?? locs.find((l) => l.url)?.url ?? null)
      : (primary.url ?? locs.find((l) => l.url)?.url ?? ev.goUrl)
    return {
      platform: primary.platform,
      platformName: primary.platformName,
      location: primary.label,
      url,
      locations: locs,
    }
  }

  const dcl = await locationOf(ev.id)
  if (dcl) {
    const jump = dcl.world ? `https://decentraland.org/jump/?realm=${encodeURIComponent(dcl.server!)}` : `https://decentraland.org/jump/?position=${encodeURIComponent(`${dcl.x},${dcl.y}`)}`
    return { platform: 'decentraland', location: dcl.label, url: ev.goUrl ?? jump }
  }
  const links = await db
    .select({ sceneId: eventSceneLinks.sceneId })
    .from(eventSceneLinks)
    .innerJoin(scenes, eq(scenes.id, eventSceneLinks.sceneId))
    .where(and(eq(eventSceneLinks.eventId, ev.id), isNull(scenes.deletedAt)))
  if (links.length) {
    const worlds = await db.select({ name: hyperfyWorlds.name, kind: hyperfyWorlds.kind, address: hyperfyWorlds.address, status: hyperfyWorlds.status })
      .from(hyperfyWorlds).where(inArray(hyperfyWorlds.sceneId, links.map((l) => l.sceneId)))
    const hosted = worlds.find((w) => w.address && w.status === 'running')
    const any = hosted ?? worlds.find((w) => w.status !== 'ended')
    if (any) return { platform: 'hyperfy', location: any.name, url: ev.goUrl ?? (hosted ? `https://${hosted.address}/` : null) }
  }
  return { platform: 'other', location: null, url: ev.goUrl }
}

export interface ListingState {
  listed: boolean
  goUrl: string | null
  place: VirviPlace
  problems: string[]
  /** On What's on now (listed, ready, not over): its page there. */
  publicUrl: string | null
}

async function ownEvent(user: { id: string; role: string }, eventId: string) {
  if (!isUuid(eventId)) throw new LinkError(404, 'not_found', 'Event not found')
  const ev = await db.query.events.findFirst({ where: eq(events.id, eventId) })
  if (!ev) throw new LinkError(404, 'not_found', 'Event not found')
  if (ev.ownerId !== user.id && !(await isVirviAdmin(user.id))) throw new LinkError(403, 'forbidden', 'Forbidden')
  return ev
}

/** Why a listed event wouldn't show, in the owner's terms. */
function problemsOf(ev: { startTime: Date | null; endTime: Date | null }, place: VirviPlace, now: Date): string[] {
  const out: string[] = []
  if (!ev.startTime) out.push('Give the event a start time.')
  else if ((ev.endTime ?? new Date(ev.startTime.getTime() + DEFAULT_MS)).getTime() < now.getTime()) out.push('The event is over.')
  const hasPhysicalLocation = !!place.locations?.some((l) => l.platform === 'virvi-ar' && !!l.label)
  if (!place.url && !hasPhysicalLocation) {
    out.push(place.platform === 'hyperfy'
      ? "Add your Hyperfy world's address below: Virvi only knows it for worlds it hosts."
      : 'Link a scene that is in Decentraland or a hosted Hyperfy world, add a location, or add the address where people go.')
  }
  return out
}

export async function getListing(user: { id: string; role: string }, eventId: string, now = new Date()): Promise<ListingState> {
  const ev = await ownEvent(user, eventId)
  const place = await placeOfEvent(ev)
  const problems = problemsOf(ev, place, now)
  return { listed: ev.listedPublic, goUrl: ev.goUrl, place, problems, publicUrl: ev.listedPublic && !problems.length ? `/whats-on/${ev.id}/` : null }
}

export async function setListing(user: { id: string; role: string }, eventId: string, body: { listed?: unknown; goUrl?: unknown }, now = new Date()): Promise<ListingState> {
  await ownEvent(user, eventId)
  const set: Partial<typeof events.$inferInsert> = { updatedAt: now }
  if (body.listed !== undefined) set.listedPublic = body.listed === true
  if (body.goUrl !== undefined) {
    const raw = typeof body.goUrl === 'string' ? body.goUrl.trim() : ''
    let validGoUrl = !raw
    if (raw && raw.length <= GO_URL_MAX && !/[\x00-\x1f\x7f]/.test(raw) && /^https:\/\/[^\s/]+\.[^\s/]+(\/\S*)?$/i.test(raw)) {
      try {
        const u = new URL(raw)
        validGoUrl = u.protocol === 'https:' && !u.username && !u.password
      } catch {
        validGoUrl = false
      }
    }
    if (!validGoUrl) {
      throw new LinkError(400, 'bad_url', 'The address must start with https:// (for example https://myworld.example.com).')
    }
    set.goUrl = raw || null
  }
  await db.update(events).set(set).where(eq(events.id, eventId))
  return getListing(user, eventId, now)
}

export interface VirviPublicRow {
  id: string
  platform: string
  platformName?: string | null
  title: string
  description: string
  startsAt: string
  endsAt: string | null
  imageUrl: string | null
  imageVerticalUrl?: string | null
  location: string | null
  url: string | null
  locations?: PublicEventLocation[]
  organiser: string | null
  categories: string[]
  attendees: null
  source: string
}

/** Listed Virvi events for What's on: ready (a start, somewhere to go), on now or in the next two weeks. */
export async function publicVirviEvents(now = new Date(), onlyId?: string): Promise<VirviPublicRow[]> {
  if (onlyId !== undefined && !isUuid(onlyId)) return []
  const rows = await db.select({ ev: events, host: users.displayName }).from(events).leftJoin(users, eq(users.id, events.ownerId))
    .where(and(
      eq(events.listedPublic, true), isNotNull(events.startTime),
      // LIV-34: a suspended account's events leave What's on
      isNull(users.suspendedAt),
      ...(onlyId ? [eq(events.id, onlyId)] : [
        sql`coalesce(${events.endTime}, ${events.startTime} + interval '2 hours') >= ${now.toISOString()}::timestamptz`,
        lte(events.startTime, new Date(now.getTime() + AHEAD_MS)),
      ]),
    )).limit(300)
  if (!rows.length) return []
  // Already on Decentraland's calendar from Virvi (and approved): that listing shows instead
  const published = await db.select({ eventId: eventExternalLinks.eventId }).from(eventExternalLinks)
    .innerJoin(externalEvents, eq(externalEvents.id, eventExternalLinks.externalEventId))
    .where(and(inArray(eventExternalLinks.eventId, rows.map((r) => r.ev.id)), eq(eventExternalLinks.relation, 'published'), eq(externalEvents.status, 'active'), gte(externalEvents.startsAt, new Date(0))))
  const skip = new Set(published.map((p) => p.eventId))
  const out: VirviPublicRow[] = []
  for (const { ev, host } of rows) {
    if (skip.has(ev.id) || !ev.startTime) continue
    const place = await placeOfEvent(ev)
    const hasPhysicalLocation = !!place.locations?.some((l) => l.platform === 'virvi-ar' && !!l.label)
    if (!place.url && !hasPhysicalLocation) continue
    out.push({
      id: ev.id,
      platform: place.platform,
      platformName: place.platformName ?? null,
      title: ev.name,
      description: (ev.description ?? '').slice(0, 4000),
      startsAt: ev.startTime.toISOString(),
      endsAt: ev.endTime?.toISOString() ?? null,
      imageUrl: ev.imageUrl ?? null,
      imageVerticalUrl: ev.imageVerticalUrl ?? null,
      location: place.location,
      url: place.url,
      locations: place.locations && place.locations.length > 0 ? place.locations : undefined,
      organiser: host ?? null,
      categories: [],
      attendees: null,
      source: 'Virvi',
    })
  }
  return out
}
