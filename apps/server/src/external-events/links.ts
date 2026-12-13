import { createHash } from 'crypto'
import { and, eq, inArray, or, sql } from 'drizzle-orm'
import { BUILT_IN_SOURCES } from './sources.js'
import { db } from '../db/connection.js'
import { eventExternalLinks, eventFeeds, events, externalEvents } from '../db/schema.js'
import { isVirviAdmin } from '../auth/admin.js'
import { syncEventSchedules } from '../scenes/preset-schedules.js'
import { syncEventShowings } from '../scenes/showings.js'
import { notifyListingChanged } from '../notifications/notifications.js'

/**
 * Virvi events linked to listings elsewhere (LIV-90 part 2). A Virvi event can be made from a Discover listing, or an
 * existing one linked to a listing. When a listing moves or is cancelled, its links show the change and offer Update to
 * match; Virvi never changes the event by itself (presets and showings may hang off its times).
 */
export class LinkError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message)
  }
}
type User = { id: string; role: string; orgId?: string | null }
type Listing = typeof externalEvents.$inferSelect

const UUID_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_EXACT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A listing the user may see in Discover: Decentraland's, a shared calendar's, or one of their own calendars'. */
async function visibleListing(user: User, where: ReturnType<typeof eq>): Promise<Listing | null> {
  const [row] = await db.select({ e: externalEvents }).from(externalEvents)
    .leftJoin(eventFeeds, eq(eventFeeds.id, externalEvents.feedId))
    .where(and(where, or(inArray(externalEvents.sourceKey, [...BUILT_IN_SOURCES]), eq(eventFeeds.public, true), eq(eventFeeds.addedBy, user.id))))
    .limit(1)
  return row?.e ?? null
}

function extractDclEventId(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') return undefined
    const host = parsed.hostname.toLowerCase()
    if (host !== 'decentraland.org' && !host.endsWith('.decentraland.org')) return undefined
    return UUID_IN_TEXT.exec(`${parsed.pathname}${parsed.search}${parsed.hash}`)?.[0]
  } catch {
    return undefined
  }
}

/** A listing by id, or by a pasted link: a Decentraland event page (its id) or the listing's own link. */
export async function findListing(user: User, ref: { externalEventId?: unknown; url?: unknown }): Promise<Listing> {
  let found: Listing | null = null
  if (typeof ref.externalEventId === 'string' && UUID_EXACT.test(ref.externalEventId)) {
    found = await visibleListing(user, eq(externalEvents.id, ref.externalEventId))
  } else if (typeof ref.url === 'string' && ref.url.trim() && ref.url.trim().length <= 2048) {
    const url = ref.url.trim()
    const dclId = extractDclEventId(url)
    found = dclId
      ? await visibleListing(user, and(eq(externalEvents.sourceKey, 'decentraland'), eq(externalEvents.externalId, dclId))!)
      : await visibleListing(user, eq(externalEvents.url, url))
  }
  if (!found) throw new LinkError(404, 'listing_not_found', "Virvi doesn't know that event. Find it in Discover, or add its calendar there first.")
  return found
}

async function ownEvent(user: User, eventId: string) {
  if (!UUID_EXACT.test(eventId)) throw new LinkError(404, 'not_found', 'Event not found')
  const ev = await db.query.events.findFirst({ where: eq(events.id, eventId) })
  if (!ev) throw new LinkError(404, 'not_found', 'Event not found')
  if (ev.ownerId !== user.id && !(await isVirviAdmin(user.id))) throw new LinkError(403, 'forbidden', 'Forbidden')
  return ev
}

/** A Virvi event made from a listing, with the same name, description, cover image and times, linked to it. */
export async function createEventFromListing(user: User, externalEventId: string) {
  const l = await findListing(user, { externalEventId })
  return db.transaction(async (tx) => {
    const [event] = await tx.insert(events).values({
      ownerId: user.id, orgId: user.orgId ?? null, name: l.title.slice(0, 200), description: l.description || null,
      imageUrl: l.imageUrl ?? null, startTime: l.startsAt, endTime: l.endsAt, timezone: 'UTC',
    }).returning()
    await tx.insert(eventExternalLinks).values({ eventId: event.id, externalEventId: l.id, relation: 'mirrors', seenStartsAt: l.startsAt, seenEndsAt: l.endsAt, seenStatus: l.status })
    return event
  })
}

const PLATFORM_SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/

/** Validates a public https:// listing URL pasted by a host after manually submitting an event on another platform. */
export function normalizeManualListingUrl(raw: unknown): string {
  if (typeof raw !== 'string') throw new LinkError(400, 'bad_url', 'Paste the listing URL starting with https://.')
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048 || /[\x00-\x1f\x7f\s]/.test(trimmed)) {
    throw new LinkError(400, 'bad_url', 'Paste a valid listing URL starting with https://.')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new LinkError(400, 'bad_url', 'Paste a valid listing URL starting with https://.')
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new LinkError(400, 'bad_url', 'Listing URLs must start with https:// and contain no credentials.')
  }
  const host = parsed.hostname.toLowerCase()
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) ||
    host === '::1' ||
    host.startsWith('[')
  ) {
    throw new LinkError(400, 'bad_url', 'Paste a public https:// listing URL.')
  }
  return parsed.toString()
}

export async function linkListing(
  user: User,
  eventId: string,
  ref: { externalEventId?: unknown; url?: unknown; relation?: unknown; platform?: unknown; manual?: unknown },
) {
  const ev = await ownEvent(user, eventId)
  if (ref.manual === true) {
    const url = normalizeManualListingUrl(ref.url)
    // Prefer an existing visible synced listing if Virvi already knows this URL
    let l: Listing | null = null
    try {
      l = await findListing(user, { url })
    } catch {
      l = null
    }
    const relation = ref.relation === 'related' ? 'related' : ref.relation === 'mirrors' ? 'mirrors' : 'published'
    if (!l) {
      const platformRaw = typeof ref.platform === 'string' ? ref.platform.trim().toLowerCase() : ''
      const platform = PLATFORM_SLUG.test(platformRaw) ? platformRaw : 'other'
      const now = new Date()
      const startsAt = ev.startTime ?? now
      const sourceKey = `manual:${user.id}`
      const externalId = createHash('sha256').update(url).digest('hex')
      const [inserted] = await db.insert(externalEvents).values({
        sourceKey,
        platform,
        externalId,
        title: ev.name.slice(0, 200),
        description: ev.description ?? '',
        startsAt,
        endsAt: ev.endTime,
        url,
        status: 'active',
        lastSeenAt: now,
      }).onConflictDoUpdate({
        target: [externalEvents.sourceKey, externalEvents.externalId],
        set: { title: ev.name.slice(0, 200), startsAt, endsAt: ev.endTime, platform, status: 'active', lastSeenAt: now },
      }).returning()
      l = inserted
    }
    const [row] = await db.insert(eventExternalLinks).values({
      eventId, externalEventId: l.id, relation, seenStartsAt: l.startsAt, seenEndsAt: l.endsAt, seenStatus: l.status,
    }).onConflictDoNothing().returning()
    if (!row) throw new LinkError(409, 'already_linked', 'This event is already linked to that listing.')
    return row
  }
  const l = await findListing(user, ref)
  const relation = ref.relation === 'related' ? 'related' : 'mirrors'
  const [row] = await db.insert(eventExternalLinks).values({ eventId, externalEventId: l.id, relation, seenStartsAt: l.startsAt, seenEndsAt: l.endsAt, seenStatus: l.status })
    .onConflictDoNothing().returning()
  if (!row) throw new LinkError(409, 'already_linked', 'This event is already linked to that listing.')
  return row
}

export async function unlinkListing(user: User, eventId: string, linkId: string): Promise<void> {
  await ownEvent(user, eventId)
  const done = UUID_EXACT.test(linkId) ? await db.delete(eventExternalLinks).where(and(eq(eventExternalLinks.id, linkId), eq(eventExternalLinks.eventId, eventId))).returning() : []
  if (!done.length) throw new LinkError(404, 'not_found', 'Link not found')
}

const same = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null)

/** The event's linked listings, each with what changed since the owner last saw it. */
export async function linkedListings(eventId: string) {
  if (!UUID_EXACT.test(eventId)) return []
  const rows = await db.select({ link: eventExternalLinks, l: externalEvents }).from(eventExternalLinks)
    .innerJoin(externalEvents, eq(externalEvents.id, eventExternalLinks.externalEventId))
    .where(eq(eventExternalLinks.eventId, eventId))
  return rows.map(({ link, l }) => ({
    id: link.id,
    relation: link.relation,
    listing: { id: l.id, platform: l.platform, title: l.title, startsAt: l.startsAt, endsAt: l.endsAt, url: l.url, location: l.location, status: l.status },
    changed: {
      times: !same(l.startsAt, link.seenStartsAt) || !same(l.endsAt, link.seenEndsAt),
      cancelled: l.status === 'cancelled' && link.seenStatus !== 'cancelled',
      wasStartsAt: link.seenStartsAt,
      wasEndsAt: link.seenEndsAt,
    },
  }))
}

/** Update to match: the event takes the listing's times (presets and showings that follow the event move too). */
export async function matchListing(user: User, eventId: string, linkId: string) {
  const ev = await ownEvent(user, eventId)
  if (!UUID_EXACT.test(linkId)) throw new LinkError(404, 'not_found', 'Link not found')
  const [row] = await db.select({ link: eventExternalLinks, l: externalEvents }).from(eventExternalLinks)
    .innerJoin(externalEvents, eq(externalEvents.id, eventExternalLinks.externalEventId))
    .where(and(eq(eventExternalLinks.id, linkId), eq(eventExternalLinks.eventId, eventId)))
  if (!row) throw new LinkError(404, 'not_found', 'Link not found')
  await db.transaction(async (tx) => {
    await tx.update(events).set({
      startTime: row.l.startsAt,
      endTime: row.l.endsAt,
      ...(!ev.imageUrl && row.l.imageUrl ? { imageUrl: row.l.imageUrl } : {}),
      updatedAt: new Date(),
    }).where(eq(events.id, eventId))
    await tx.update(eventExternalLinks).set({ seenStartsAt: row.l.startsAt, seenEndsAt: row.l.endsAt, seenStatus: row.l.status, notifiedFor: null }).where(eq(eventExternalLinks.id, linkId))
  })
  await syncEventSchedules(eventId)
  await syncEventShowings(eventId)
}

/** Keep mine: the change is noted as seen, and the event stays as it is. */
export async function acknowledgeListing(user: User, eventId: string, linkId: string) {
  await ownEvent(user, eventId)
  if (!UUID_EXACT.test(linkId)) throw new LinkError(404, 'not_found', 'Link not found')
  const [row] = await db.select({ l: externalEvents }).from(eventExternalLinks)
    .innerJoin(externalEvents, eq(externalEvents.id, eventExternalLinks.externalEventId))
    .where(and(eq(eventExternalLinks.id, linkId), eq(eventExternalLinks.eventId, eventId)))
  if (!row) throw new LinkError(404, 'not_found', 'Link not found')
  await db.update(eventExternalLinks).set({ seenStartsAt: row.l.startsAt, seenEndsAt: row.l.endsAt, seenStatus: row.l.status, notifiedFor: null }).where(eq(eventExternalLinks.id, linkId))
}

/** After a sync: owners hear once about each change to a listing their events are linked to. */
export async function notifyChangedListings(): Promise<number> {
  const rows = await db.select({ link: eventExternalLinks, l: externalEvents, ownerId: events.ownerId, eventName: events.name }).from(eventExternalLinks)
    .innerJoin(externalEvents, eq(externalEvents.id, eventExternalLinks.externalEventId))
    .innerJoin(events, eq(events.id, eventExternalLinks.eventId))
    .where(or(
      sql`${externalEvents.startsAt} <> ${eventExternalLinks.seenStartsAt}`,
      sql`${externalEvents.endsAt} is distinct from ${eventExternalLinks.seenEndsAt}`,
      sql`${externalEvents.status} <> ${eventExternalLinks.seenStatus}`,
    ))
  let sent = 0
  for (const { link, l, ownerId, eventName } of rows) {
    // A listing published from Virvi that was just approved: not a change, so no notice
    if (link.seenStatus === 'pending' && l.status === 'active' && same(l.startsAt, link.seenStartsAt) && same(l.endsAt, link.seenEndsAt)) {
      await db.update(eventExternalLinks).set({ seenStatus: 'active' }).where(eq(eventExternalLinks.id, link.id))
      continue
    }
    const key = `${l.status}:${l.startsAt.toISOString()}:${l.endsAt?.toISOString() ?? ''}`
    if (link.notifiedFor === key) continue
    await notifyListingChanged(ownerId, { eventId: link.eventId, eventName, listingTitle: l.title, platform: l.platform, cancelled: l.status === 'cancelled' })
    await db.update(eventExternalLinks).set({ notifiedFor: key }).where(eq(eventExternalLinks.id, link.id))
    sent++
  }
  return sent
}

