import { and, eq, gte, isNotNull, notInArray, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { eventFeeds, externalEvents } from '../db/schema.js'
import { isUuid } from '../auth/scene-from.js'
import { withLock } from '../errors/jobs.js'
import { listDecentraland, listIcal, listSecondLife, type NormalEvent, type SlDetails } from './sources.js'
import { notifyChangedListings } from './links.js'

/**
 * The 15-minute sync of Discover's sources (LIV-90). Each source on its own: one that fails keeps its last events and
 * doesn't stop the others. Events from the next 30 days (and any running now) are upserted; one that has gone from its
 * source is marked cancelled, not deleted.
 */
export const EXTERNAL_SYNC_MS = 15 * 60_000
const AHEAD_MS = 30 * 86_400_000
const MAX_FEED_EVENTS = 1000

async function store(sourceKey: string, platform: string, feedId: string | null, events: NormalEvent[], now: Date): Promise<number> {
  const upcoming = events.filter((e) => (e.endsAt ?? e.startsAt).getTime() >= now.getTime() && e.startsAt.getTime() <= now.getTime() + AHEAD_MS)
  const keep = feedId !== null ? upcoming.slice(0, MAX_FEED_EVENTS) : upcoming
  for (const e of keep) {
    await db.insert(externalEvents).values({ sourceKey, platform, feedId, ...e, status: 'active', lastSeenAt: now })
      .onConflictDoUpdate({
        target: [externalEvents.sourceKey, externalEvents.externalId],
        set: { ...e, platform, status: 'active', lastSeenAt: now },
      })
  }
  // Gone from the source while still upcoming: cancelled (past ones simply age out of Discover)
  const ids = keep.map((e) => e.externalId)
  await db.update(externalEvents).set({ status: 'cancelled' }).where(and(
    eq(externalEvents.sourceKey, sourceKey), eq(externalEvents.status, 'active'), gte(externalEvents.startsAt, now),
    ...(ids.length ? [notInArray(externalEvents.externalId, ids)] : []),
  ))
  return keep.length
}

/** Details already read for Second Life's events: an event with a host was read (every detail page names one). */
async function secondLifeDetails(): Promise<Map<string, SlDetails>> {
  const rows = await db.select({ id: externalEvents.externalId, imageUrl: externalEvents.imageUrl, organiser: externalEvents.organiser, description: externalEvents.description, startsAt: externalEvents.startsAt, endsAt: externalEvents.endsAt })
    .from(externalEvents).where(and(eq(externalEvents.sourceKey, 'secondlife'), isNotNull(externalEvents.organiser)))
  return new Map(rows.map((r) => [r.id, { imageUrl: r.imageUrl, organiser: r.organiser, description: r.description, lengthMs: r.endsAt ? r.endsAt.getTime() - r.startsAt.getTime() : null }]))
}

export async function syncExternalEvents(now = new Date()): Promise<{ ok: string[]; failed: string[] }> {
  const ok: string[] = []
  const failed: string[] = []
  for (const [key, list] of [['decentraland', () => listDecentraland()], ['secondlife', async () => listSecondLife(now, await secondLifeDetails())]] as const) {
    try {
      await store(key, key, null, await list(), now)
      ok.push(key)
    } catch (err) {
      failed.push(key)
      console.error(`[external-events] ${key} sync failed:`, err instanceof Error ? err.message : err)
    }
  }
  for (const feed of await db.select().from(eventFeeds)) {
    try {
      await store(`feed:${feed.id}`, feed.platform, feed.id, await listIcal(feed.url), now)
      await db.update(eventFeeds).set({ lastSyncedAt: now, lastError: null }).where(eq(eventFeeds.id, feed.id))
      ok.push(feed.id)
    } catch (err) {
      failed.push(feed.id)
      await db.update(eventFeeds).set({ lastError: (err instanceof Error ? err.message : String(err)).slice(0, 200) }).where(eq(eventFeeds.id, feed.id))
    }
  }
  // Owners of events linked to listings that moved or were cancelled hear about it (LIV-90 part 2)
  await notifyChangedListings().catch((err) => console.error('[external-events] change notices failed:', err instanceof Error ? err.message : err))
  // Long past events go after 30 days
  await db.delete(externalEvents).where(sql`coalesce(${externalEvents.endsAt}, ${externalEvents.startsAt}) < ${new Date(now.getTime() - AHEAD_MS).toISOString()}::timestamptz`)
  return { ok, failed }
}

/** Persists already-fetched events for a newly added feed and marks it synced. */
export async function storeFeedEvents(feedId: string, platform: string, events: NormalEvent[], now = new Date()): Promise<number> {
  if (!isUuid(feedId)) return 0
  const n = await store(`feed:${feedId}`, platform, feedId, events, now)
  await db.update(eventFeeds).set({ lastSyncedAt: now, lastError: null }).where(eq(eventFeeds.id, feedId))
  return n
}

/** Syncs one feed now (just added), so it doesn't wait for the next pass. */
export async function syncFeed(feedId: string, now = new Date()): Promise<{ ok: boolean; error: string | null; count: number }> {
  if (!isUuid(feedId)) return { ok: false, error: 'not found', count: 0 }
  const [feed] = await db.select().from(eventFeeds).where(eq(eventFeeds.id, feedId))
  if (!feed) return { ok: false, error: 'not found', count: 0 }
  try {
    const n = await store(`feed:${feed.id}`, feed.platform, feed.id, await listIcal(feed.url), now)
    await db.update(eventFeeds).set({ lastSyncedAt: now, lastError: null }).where(eq(eventFeeds.id, feed.id))
    return { ok: true, error: null, count: n }
  } catch (err) {
    const error = (err instanceof Error ? err.message : String(err)).slice(0, 200)
    await db.update(eventFeeds).set({ lastError: error }).where(eq(eventFeeds.id, feed.id))
    return { ok: false, error, count: 0 }
  }
}

export function startExternalEventSync(): () => void {
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      await withLock('external-events', () => syncExternalEvents())
    } catch (err) {
      console.error('[external-events] sync failed:', err instanceof Error ? err.message : err)
    } finally {
      running = false
    }
  }
  setTimeout(tick, 60_000).unref?.()
  const timer = setInterval(tick, EXTERNAL_SYNC_MS)
  timer.unref?.()
  return () => clearInterval(timer)
}

