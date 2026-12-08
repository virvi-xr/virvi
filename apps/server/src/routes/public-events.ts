import type { FastifyInstance } from 'fastify'
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { eventFeeds, externalEvents, whatsOnHidden } from '../db/schema.js'
import { isUuid } from '../auth/scene-from.js'
import { BUILT_IN_LABELS, BUILT_IN_SOURCES } from '../external-events/sources.js'
import { publicVirviEvents } from '../external-events/virvi-listings.js'
import { BUILT_IN_PLATFORMS, listPlatforms } from '../events/platforms.js'
import type { PublicEventLocation } from '../events/locations.js'

/**
 * What's on (LIV-244): the public, signed-out side of Discover. Only public sources: the built-in ones (Decentraland,
 * Second Life) and calendars a site admin has shared with everyone; never a person's own calendars. The list is the
 * same for everyone, so it's cached for a minute; the sync only changes it every 15.
 */
const CACHE_MS = 60_000
const AHEAD_DAYS = 14
const PLATFORM_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

export interface PublicEvent {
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
  attendees: number | null
  source: string
}

const publicOnly = () => or(inArray(externalEvents.sourceKey, [...BUILT_IN_SOURCES]), eq(eventFeeds.public, true))
const shape = (e: typeof externalEvents.$inferSelect, feedName: string | null): PublicEvent => ({
  id: e.id, platform: e.platform, title: e.title, description: e.description, startsAt: e.startsAt.toISOString(), endsAt: e.endsAt?.toISOString() ?? null,
  imageUrl: e.imageUrl, location: e.location, url: e.url, organiser: e.organiser, categories: e.categories ?? [], attendees: e.attendees,
  source: BUILT_IN_LABELS[e.sourceKey] ?? feedName ?? 'A shared calendar',
})

let cache: { at: number; events: PublicEvent[] } | null = null

/** LIV-34: the ids of listings a site admin hid from What's on. */
export async function hiddenListings(): Promise<Set<string>> {
  return new Set((await db.select({ id: whatsOnHidden.listingId }).from(whatsOnHidden)).map((r) => r.id))
}
/** Test hook. */
export function clearPublicEventsCache(): void {
  cache = null
}

/** Everything public that's on now or in the next two weeks, soonest first. */
export async function publicEvents(now = new Date()): Promise<PublicEvent[]> {
  if (cache && now.getTime() - cache.at < CACHE_MS) return cache.events
  const rows = await db.select({ e: externalEvents, feedName: eventFeeds.name }).from(externalEvents)
    .leftJoin(eventFeeds, eq(eventFeeds.id, externalEvents.feedId))
    .where(and(
      publicOnly(), eq(externalEvents.status, 'active'),
      sql`coalesce(${externalEvents.endsAt}, ${externalEvents.startsAt} + interval '2 hours') >= ${now.toISOString()}::timestamptz`,
      sql`${externalEvents.startsAt} <= ${new Date(now.getTime() + AHEAD_DAYS * 86_400_000).toISOString()}::timestamptz`,
    ))
    .orderBy(asc(externalEvents.startsAt)).limit(500)
  // Virvi's own events their owners list (LIV-244), among the rest by start time
  const own = await publicVirviEvents(now).catch((err) => { console.error('[whats-on] Virvi events failed:', err instanceof Error ? err.message : err); return [] })
  // LIV-34: listings a site admin hid stay off the board
  const hidden = await hiddenListings()
  const events = [...rows.map(({ e, feedName }) => shape(e, feedName)), ...own].filter((e) => !hidden.has(e.id)).sort((a, b) => a.startsAt.localeCompare(b.startsAt))
  cache = { at: now.getTime(), events }
  return events
}

/** One public event (on now, coming up or recently over), or null: a private calendar's event is never found. */
export async function publicEvent(id: string): Promise<PublicEvent | null> {
  if (!isUuid(id)) return null
  if ((await hiddenListings()).has(id)) return null
  const [row] = await db.select({ e: externalEvents, feedName: eventFeeds.name }).from(externalEvents)
    .leftJoin(eventFeeds, eq(eventFeeds.id, externalEvents.feedId))
    .where(and(eq(externalEvents.id, id), publicOnly(), inArray(externalEvents.status, ['active', 'cancelled'])))
  if (row) return shape(row.e, row.feedName)
  const [own] = await publicVirviEvents(new Date(), id)
  return own ?? null
}

export default async function publicEventRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { platform?: string } }>('/api/public/events', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (request, reply) => {
    const now = new Date()
    const all = await publicEvents(now)
    const rawPlatform = request.query.platform?.trim().toLowerCase()
    const platform = rawPlatform && PLATFORM_SLUG_RE.test(rawPlatform) ? rawPlatform : null
    const platforms: Record<string, number> = {}
    const platformNames: Record<string, string> = {}
    for (const e of all) {
      const seen = new Set<string>([e.platform])
      if (e.platformName) platformNames[e.platform] = e.platformName
      else if (PLATFORM_NAMES[e.platform]) platformNames[e.platform] = PLATFORM_NAMES[e.platform]
      if (e.locations?.length) {
        for (const loc of e.locations) {
          seen.add(loc.platform)
          if (loc.platformName) platformNames[loc.platform] = loc.platformName
        }
      }
      for (const slug of seen) {
        platforms[slug] = (platforms[slug] ?? 0) + 1
      }
    }
    reply.header('cache-control', 'public, max-age=60')
    return {
      now: now.toISOString(),
      platforms,
      platformNames,
      events: platform
        ? all.filter((e) => e.platform === platform || !!e.locations?.some((l) => l.platform === platform))
        : all,
    }
  })

  app.get<{ Params: { id: string } }>('/api/public/events/:id', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (request, reply) => {
    const e = await publicEvent(request.params.id)
    if (!e) return reply.status(404).send({ error: 'not_found', message: "That event isn't listed, or has gone." })
    reply.header('cache-control', 'public, max-age=60')
    return { event: e }
  })

  // Public verified World / Metaverse registry for /whats-on/submit (LIV-292)
  app.get('/api/public/platforms', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (_request, reply) => {
    const platforms = await listPlatforms({ includeUnverified: false })
    reply.header('cache-control', 'public, max-age=300')
    return { platforms }
  })
}

const PLATFORM_NAMES: Record<string, string> = {
  ...Object.fromEntries(BUILT_IN_PLATFORMS.map((p) => [p.slug, p.name])),
  other: 'another world',
}
const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** A one-line summary for link previews: "Sat, Dec 5, 20:00 UTC in Decentraland, at Mega City." */
export function eventPreviewLine(e: Pick<PublicEvent, 'platform' | 'platformName' | 'startsAt' | 'location' | 'description'>): string {
  const when = new Date(e.startsAt).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' })
  const where = e.location ? `, at ${e.location}` : ''
  const more = e.description ? ` ${e.description.replace(/\s+/g, ' ').slice(0, 140)}` : ''
  const worldName = e.platformName || PLATFORM_NAMES[e.platform] || 'another world'
  return `${when} UTC in ${worldName}${where}.${more}`.slice(0, 300)
}

/**
 * The exported event page with the event's own title, description and image for link previews: the generic ones the
 * static export carries are taken out and the event's put in their place.
 */
function safeOgImage(raw: string | null): string {
  if (!raw || /[\x00-\x1f\x7f\s]/.test(raw) || !raw.startsWith('https://')) return 'https://virvi.io/og.png'
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:' || u.username || u.password) return 'https://virvi.io/og.png'
    return raw
  } catch {
    return 'https://virvi.io/og.png'
  }
}

export function withEventMeta(html: string, e: PublicEvent, pageUrl: string): string {
  const title = `${e.title} · What's on`
  const desc = eventPreviewLine(e)
  const image = safeOgImage(e.imageUrl)
  const stripped = html
    .replace(/<title>[\s\S]*?<\/title>/, '')
    .replace(/<meta (?:name|property)="(?:description|og:title|og:description|og:url|og:image[^"]*|og:type|twitter:title|twitter:description|twitter:image[^"]*)"[^>]*>/g, '')
  const tags = [
    `<title>${attr(title)}</title>`,
    `<meta name="description" content="${attr(desc)}"/>`,
    `<meta property="og:type" content="website"/>`,
    `<meta property="og:title" content="${attr(e.title)}"/>`,
    `<meta property="og:description" content="${attr(desc)}"/>`,
    `<meta property="og:url" content="${attr(pageUrl)}"/>`,
    `<meta property="og:image" content="${attr(image)}"/>`,
    `<meta name="twitter:title" content="${attr(e.title)}"/>`,
    `<meta name="twitter:description" content="${attr(desc)}"/>`,
    `<meta name="twitter:image" content="${attr(image)}"/>`,
  ].join('')
  return stripped.replace(/<head([^>]*)>/, (_match, attrs: string) => `<head${attrs}>${tags}`)
}
