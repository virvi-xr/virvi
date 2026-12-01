import { and, eq, gte, inArray, lte, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { beatTrackingGaps, beats, systemFlags } from '../db/schema.js'

/**
 * LIV-252: BEAT attendance through Virvi outages.
 *
 * Attendance only counts what a Virvi server saw (a live room connection from the scene, live.ts): a visitor's own word
 * never counts, which is what keeps bots from claiming. Decentraland scenes have no storage that survives a reload, and
 * a client that kept its own tally offline would be exactly that untrusted word. So while no Virvi server runs, nothing
 * can be counted. What Virvi does instead:
 *
 * - Every server watches each BEAT that's on, every TRACKING_WATCH_MS, and moves its `tracked_through` on. When the watch
 *   finds it more than GAP_AFTER_MS behind, no server was watching for that long: the stretch is recorded as a gap
 *   (beat_tracking_gaps, one row per gap however many servers notice it) and shown to the host.
 * - A visitor who checked in just before a gap and whose room connection came back just after it gets the gap's time
 *   carried across (bridgeSeconds), recorded on the claim as seconds_bridged so the host sees how much.
 */
export const TRACKING_WATCH_MS = 30_000
export const GAP_AFTER_MS = 120_000
/** How near a gap a visitor's last check-in and their reconnect must be for the gap's time to carry across. */
export const BRIDGE_SLACK_MS = 120_000
/** The first watch anywhere: no gap is ever recorded from before Virvi started watching. */
const WATCH_FLAG = 'beat_tracking_since'

let trackingSince: number | null = null
async function watchingSince(now: Date): Promise<number> {
  if (trackingSince !== null) return trackingSince
  await db.insert(systemFlags).values({ key: WATCH_FLAG, setAt: now }).onConflictDoNothing()
  const [f] = await db.select().from(systemFlags).where(eq(systemFlags.key, WATCH_FLAG))
  trackingSince = f.setAt.getTime()
  return trackingSince
}
/** Tests: forget the cached first watch. */
export function resetTrackingWatch(): void { trackingSince = null }

/** One watch: moves every on BEAT's tracked_through to now, recording a gap where it had fallen behind. Returns gaps made. */
export async function watchBeatTracking(now = new Date()): Promise<number> {
  const since = await watchingSince(now)
  // On, or ended since it was last watched (an outage across its end still leaves a gap at the end)
  const rows = await db.select({ id: beats.id }).from(beats).where(and(
    inArray(beats.status, ['paid', 'live', 'ended']),
    lte(beats.startsAt, now),
    gte(beats.endsAt, new Date(now.getTime() - 24 * 3600_000)),
    sql`(${beats.trackedThrough} is null or ${beats.trackedThrough} < ${beats.endsAt})`,
  ))
  let made = 0
  for (const { id } of rows) {
    made += await db.transaction(async (tx) => {
      // One server at a time per BEAT; another one watching skips it this round
      const [b] = await tx.select().from(beats).where(eq(beats.id, id)).for('update', { skipLocked: true })
      if (!b) return 0
      const to = Math.min(now.getTime(), b.endsAt.getTime())
      const from = Math.max(b.trackedThrough?.getTime() ?? b.startsAt.getTime(), b.startsAt.getTime(), since)
      let n = 0
      if (to - from > GAP_AFTER_MS) {
        const r = await tx.insert(beatTrackingGaps).values({ beatId: b.id, startedAt: new Date(from), endedAt: new Date(to) }).onConflictDoNothing().returning({ id: beatTrackingGaps.id })
        n = r.length
      }
      if (!b.trackedThrough || b.trackedThrough.getTime() < to) await tx.update(beats).set({ trackedThrough: new Date(to) }).where(eq(beats.id, b.id))
      return n
    })
  }
  return made
}

export async function trackingGaps(beatId: string): Promise<Array<{ startedAt: Date; endedAt: Date }>> {
  return db.select({ startedAt: beatTrackingGaps.startedAt, endedAt: beatTrackingGaps.endedAt }).from(beatTrackingGaps)
    .where(eq(beatTrackingGaps.beatId, beatId)).orderBy(beatTrackingGaps.startedAt)
}

/**
 * The seconds a check-in carries across a gap: the visitor checked in last at `lastSeenAt`, within BRIDGE_SLACK_MS of
 * when a gap began, and their live room connection opened again at `liveSince`, at most BRIDGE_SLACK_MS after it ended.
 * Then [lastSeenAt, liveSince] inside the BEAT's window counts; the check-in itself credits the time since `liveSince`,
 * so the two never overlap. Anything else: 0.
 */
export async function bridgeSeconds(b: { id: string; startsAt: Date; endsAt: Date }, lastSeenAt: Date | null, liveSince: number | null, now: Date): Promise<number> {
  if (!lastSeenAt || liveSince === null || liveSince <= lastSeenAt.getTime()) return 0
  const [gap] = await db.select().from(beatTrackingGaps).where(and(
    eq(beatTrackingGaps.beatId, b.id),
    gte(beatTrackingGaps.startedAt, new Date(lastSeenAt.getTime() - BRIDGE_SLACK_MS)),
    lte(beatTrackingGaps.startedAt, new Date(lastSeenAt.getTime() + BRIDGE_SLACK_MS)),
    gte(beatTrackingGaps.endedAt, new Date(liveSince - BRIDGE_SLACK_MS)),
    lte(beatTrackingGaps.endedAt, now),
  )).limit(1)
  if (!gap) return 0
  const from = Math.max(lastSeenAt.getTime(), b.startsAt.getTime())
  const to = Math.min(liveSince, b.endsAt.getTime())
  return to > from ? Math.floor((to - from) / 1000) : 0
}

/** Runs the watch every TRACKING_WATCH_MS. Returns a stopper. */
export function startBeatTrackingWatch(): () => void {
  let running = false
  const run = async () => {
    if (running) return
    running = true
    try { await watchBeatTracking(new Date()) } catch (err) { console.error('[beats] tracking watch failed:', (err as Error)?.message) } finally { running = false }
  }
  void run()
  const every = setInterval(run, TRACKING_WATCH_MS)
  every.unref()
  return () => clearInterval(every)
}
