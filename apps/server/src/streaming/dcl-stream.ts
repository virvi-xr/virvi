import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { DCL_STREAM_SRC } from '@virvixr/shared'
import { db } from '../db/connection.js'
import { dclStreamStates, sceneElements, scenes } from '../db/schema.js'
import { publishStreamStatus } from '../realtime/bus.js'
import { notifyDclStream } from '../notifications/notifications.js'

/**
 * Decentraland's own stream (LIV-245 part 2): whether it's on, from what visitors' scenes see, and its key's times,
 * from Virvi staff who are the scene's Decentraland admins. A screen on it counts as live only while it's on (so its
 * fallback list takes over when it stops); with no report yet it counts as live. Owners are warned before
 * Decentraland's 4-hour cut-off and before the key expires, once each.
 */
export const DCL_STREAM_MAX_MS = 4 * 3_600_000
export const DCL_STREAM_WARN_MS = 3.5 * 3_600_000
/** A stream that ran at least this long and then stopped was most likely cut off by Decentraland. */
const CUT_AFTER_MS = 3 * 3_600_000 + 50 * 60_000
/** Reports come every couple of minutes while on: one older than this means nobody is there to see. */
const FRESH_MS = 10 * 60_000
const KEY_SOON_MS = 24 * 3_600_000
/** Key times beyond this are refused (Decentraland's keys last 4 days). */
const KEY_MAX_MS = 30 * 86_400_000

type State = typeof dclStreamStates.$inferSelect

/** Whether each scene's stream is on: true, false, or absent when unknown. */
export async function dclStreamLive(sceneIds: string[]): Promise<Map<string, boolean>> {
  if (!sceneIds.length) return new Map()
  const rows = await db.select({ sceneId: dclStreamStates.sceneId, live: dclStreamStates.live }).from(dclStreamStates).where(inArray(dclStreamStates.sceneId, sceneIds))
  return new Map(rows.map((r) => [r.sceneId, r.live]))
}

async function sceneOf(sceneId: string) {
  const [s] = await db.select({ id: scenes.id, name: scenes.name, ownerId: scenes.ownerId }).from(scenes).where(eq(scenes.id, sceneId))
  return s ?? null
}

/** A visitor's scene saw the stream on or off. Returns true when that changed it. */
export async function recordStreamReport(sceneId: string, live: boolean, now = new Date()): Promise<boolean> {
  const [row] = await db.select().from(dclStreamStates).where(eq(dclStreamStates.sceneId, sceneId))
  if (row && row.live === live) {
    await db.update(dclStreamStates).set({ lastReportAt: now }).where(eq(dclStreamStates.sceneId, sceneId))
    return false
  }
  if (!row) {
    await db.insert(dclStreamStates).values({ sceneId, live, liveSince: live ? now : null, lastReportAt: now }).onConflictDoNothing()
  } else {
    await db.update(dclStreamStates).set({ live, lastReportAt: now, ...(live ? { liveSince: now } : {}) }).where(eq(dclStreamStates.sceneId, sceneId))
    // It stopped after nearly 4 hours: Decentraland's limit, most likely
    if (!live && row.liveSince && now.getTime() - row.liveSince.getTime() >= CUT_AFTER_MS && row.notifiedFor !== `cut:${row.liveSince.getTime()}`) {
      const scene = await sceneOf(sceneId)
      if (scene) {
        await notifyDclStream(scene.ownerId, 'dcl_stream_stopped', { sceneId, sceneName: scene.name })
        await db.update(dclStreamStates).set({ notifiedFor: `cut:${row.liveSince.getTime()}` }).where(eq(dclStreamStates.sceneId, sceneId))
      }
    }
  }
  // The scene's rooms play it, or fall back
  await publishStreamStatus({ playlistUrl: DCL_STREAM_SRC, live, sceneId })
  return true
}

/** Staff read the key's times from Decentraland. False when they don't make sense. */
export async function recordKeyTimes(sceneId: string, createdAt: number, endsAt: number, now = new Date()): Promise<boolean> {
  if (!Number.isFinite(createdAt) || !Number.isFinite(endsAt) || endsAt <= createdAt || endsAt - createdAt > KEY_MAX_MS || createdAt > now.getTime() + 60_000) return false
  const set = { keyCreatedAt: new Date(createdAt), keyEndsAt: new Date(endsAt) }
  await db.insert(dclStreamStates).values({ sceneId, ...set }).onConflictDoUpdate({ target: dclStreamStates.sceneId, set })
  return true
}

/** Scenes whose live preset has a screen on Decentraland's stream. */
async function scenesUsingIt(sceneIds: string[]): Promise<Set<string>> {
  if (!sceneIds.length) return new Set()
  const rows = await db.select({ sceneId: scenes.id }).from(sceneElements)
    .innerJoin(scenes, eq(scenes.activePresetId, sceneElements.presetId))
    .where(and(inArray(scenes.id, sceneIds), eq(sceneElements.type, 'video'), sql`trim(${sceneElements.properties}->>'liveSrc') = ${DCL_STREAM_SRC}`))
  return new Set(rows.map((r) => r.sceneId))
}

/** The warnings: near the 4-hour cut-off, and before and at the key's expiry. Each once. Returns how many went. */
export async function sweepDclStreams(now = new Date()): Promise<number> {
  const rows = await db.select().from(dclStreamStates).where(sql`(${dclStreamStates.live} AND ${dclStreamStates.liveSince} IS NOT NULL) OR ${dclStreamStates.keyEndsAt} IS NOT NULL`)
  if (!rows.length) return 0
  const using = await scenesUsingIt(rows.map((r) => r.sceneId))
  let sent = 0
  for (const r of rows) {
    if (!using.has(r.sceneId)) continue
    const scene = await sceneOf(r.sceneId)
    if (!scene) continue
    const t = now.getTime()
    if (r.live && r.liveSince && t - r.lastReportAt.getTime() < FRESH_MS) {
      const ran = t - r.liveSince.getTime()
      const key = `warn:${r.liveSince.getTime()}`
      if (ran >= DCL_STREAM_WARN_MS && ran < DCL_STREAM_MAX_MS && r.notifiedFor !== key && r.notifiedFor !== `cut:${r.liveSince.getTime()}`) {
        await notifyDclStream(scene.ownerId, 'dcl_stream_ending', { sceneId: r.sceneId, sceneName: scene.name, minutesLeft: Math.max(1, Math.round((DCL_STREAM_MAX_MS - ran) / 60_000)) })
        await db.update(dclStreamStates).set({ notifiedFor: key }).where(eq(dclStreamStates.sceneId, r.sceneId))
        sent++
      }
    }
    if (r.keyEndsAt) {
      const ends = r.keyEndsAt.getTime()
      const expired = `expired:${ends}`
      const soon = `soon:${ends}`
      if (t >= ends && r.keyNotifiedFor !== expired) {
        await notifyDclStream(scene.ownerId, 'dcl_stream_key_expired', { sceneId: r.sceneId, sceneName: scene.name })
        await db.update(dclStreamStates).set({ keyNotifiedFor: expired }).where(eq(dclStreamStates.sceneId, r.sceneId))
        sent++
      } else if (t < ends && ends - t <= KEY_SOON_MS && r.keyNotifiedFor !== soon && r.keyNotifiedFor !== expired) {
        await notifyDclStream(scene.ownerId, 'dcl_stream_key_expiring', { sceneId: r.sceneId, sceneName: scene.name, hoursLeft: Math.max(1, Math.round((ends - t) / 3_600_000)) })
        await db.update(dclStreamStates).set({ keyNotifiedFor: soon }).where(eq(dclStreamStates.sceneId, r.sceneId))
        sent++
      }
    }
  }
  return sent
}

/** For the dashboard's screen card. */
export async function dclStreamState(sceneId: string, now = new Date()): Promise<{
  known: boolean; live: boolean | null; liveSince: string | null; endsBy: string | null; keyEndsAt: string | null; lastReportAt: string | null
}> {
  const [r] = await db.select().from(dclStreamStates).where(eq(dclStreamStates.sceneId, sceneId)) as State[]
  if (!r) return { known: false, live: null, liveSince: null, endsBy: null, keyEndsAt: null, lastReportAt: null }
  const fresh = now.getTime() - r.lastReportAt.getTime() < FRESH_MS
  return {
    known: true,
    live: r.live && !fresh ? null : r.live,
    liveSince: r.live && r.liveSince ? r.liveSince.toISOString() : null,
    endsBy: r.live && r.liveSince ? new Date(r.liveSince.getTime() + DCL_STREAM_MAX_MS).toISOString() : null,
    keyEndsAt: r.keyEndsAt?.toISOString() ?? null,
    lastReportAt: r.lastReportAt.toISOString(),
  }
}

export const DCL_STREAM_SWEEP_MS = 60_000
export function startDclStreamSweep(): () => void {
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try { await sweepDclStreams() } catch (err) { console.error('[dcl-stream] sweep failed:', err instanceof Error ? err.message : err) } finally { running = false }
  }
  const timer = setInterval(tick, DCL_STREAM_SWEEP_MS)
  timer.unref?.()
  return () => clearInterval(timer)
}
void isNotNull
