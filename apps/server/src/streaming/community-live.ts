import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { communityStreams, users } from '../db/schema.js'
import { config } from '../config.js'
import { publishStreamStatus } from '../realtime/bus.js'
import { sendEmail } from '../services/email.js'
import { withLock } from '../errors/jobs.js'
import { escapeHtml } from '../library/moderation-log.js'
import { fetchPlaylist } from './community.js'
import { touchScenesListing } from './fallback.js'

/**
 * Outside community streams' liveness (LIV-163). Every minute each approved outside stream's playlist is fetched: it
 * counts as live while it answers, isn't marked ended, and has new segments since the last check (a stalled playlist
 * isn't live). A change wakes the screens that list it. One unreachable for 30 days is reported to support, once.
 */
export const OUTSIDE_CHECK_MS = 60_000
export const UNREACHABLE_DAYS = 30

export type PlaylistFetch = (url: string) => Promise<string | null>
let fetcher: PlaylistFetch = fetchPlaylist
/** Test hook. */
export function setPlaylistFetch(f: PlaylistFetch | null): void {
  fetcher = f ?? fetchPlaylist
}

/** What a playlist says: ended (#EXT-X-ENDLIST), its first variant if it's a master playlist, and where it's up to. */
export function readPlaylist(text: string): { ended: boolean; variant: string | null; seq: string | null } {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const inf = lines.findIndex((l) => l.startsWith('#EXT-X-STREAM-INF'))
  if (inf >= 0) return { ended: false, variant: lines.slice(inf + 1).find((l) => !l.startsWith('#')) ?? null, seq: null }
  const media = lines.find((l) => l.startsWith('#EXT-X-MEDIA-SEQUENCE:'))?.split(':')[1] ?? '0'
  const last = [...lines].reverse().find((l) => !l.startsWith('#')) ?? ''
  return { ended: lines.includes('#EXT-X-ENDLIST'), variant: null, seq: last ? `${media}:${last}` : null }
}

/** One stream's check: reachable, live, and where its playlist is up to. */
export async function checkOutside(url: string, prevSeq: string | null): Promise<{ ok: boolean; live: boolean; seq: string | null }> {
  let text = await fetcher(url)
  if (text === null) return { ok: false, live: false, seq: null }
  let read = readPlaylist(text)
  if (read.variant) {
    let variantUrl: string
    try {
      variantUrl = new URL(read.variant, url).toString()
    } catch {
      return { ok: true, live: false, seq: null }
    }
    text = await fetcher(variantUrl)
    if (text === null) return { ok: false, live: false, seq: null }
    read = readPlaylist(text)
  }
  if (read.ended || !read.seq) return { ok: true, live: false, seq: read.seq }
  return { ok: true, live: prevSeq === null || read.seq !== prevSeq, seq: read.seq }
}

/** One pass over the approved outside streams. Returns the ids whose liveness changed. */
export async function sweepOutsideStreams(now = new Date()): Promise<string[]> {
  const rows = (await db.select({ s: communityStreams }).from(communityStreams)
    .innerJoin(users, eq(users.id, communityStreams.ownerId))
    .where(and(eq(communityStreams.kind, 'outside'), eq(communityStreams.status, 'approved'), isNull(users.suspendedAt))))
    .map((r) => r.s)
  const changed: string[] = []
  for (const r of rows) {
    if (!r.url) continue
    const c = await checkOutside(r.url, r.outsideSeq)
    const set: Partial<typeof communityStreams.$inferInsert> = { outsideCheckedAt: now, outsideSeq: c.seq, outsideLive: c.live }
    if (c.ok) set.outsideLastOkAt = now
    if (c.ok && r.unreachableReportedAt) set.unreachableReportedAt = null
    if (c.live && !r.outsideLive) Object.assign(set, { outsideLiveSince: now, outsideDownSince: null })
    if (!c.live && r.outsideLive) set.outsideDownSince = now
    // Unreachable for a long time: support hears about it once
    const lastOk = (c.ok ? now : r.outsideLastOkAt ?? r.createdAt).getTime()
    if (!c.ok && !r.unreachableReportedAt && now.getTime() - lastOk >= UNREACHABLE_DAYS * 86_400_000) {
      set.unreachableReportedAt = now
      if (config.arReportsEmail) {
        void sendEmail(config.arReportsEmail, `Virvi community stream unreachable for ${UNREACHABLE_DAYS} days: ${r.name}`, `
          <p>The community stream <b>${escapeHtml(r.name)}</b> (${escapeHtml(r.url)}) hasn't answered for ${UNREACHABLE_DAYS} days.
          Screens skip it while it's down. Review it in the admin area: suspend it, or ask its creator about it.</p>`).catch((err) => console.error('[community] unreachable email failed:', err instanceof Error ? err.message : err))
      }
    }
    await db.update(communityStreams).set(set).where(eq(communityStreams.id, r.id))
    if (c.live !== r.outsideLive) {
      changed.push(r.id)
      await publishStreamStatus({ playlistUrl: r.url, live: c.live }).catch(() => {})
    }
  }
  if (changed.length) await touchScenesListing(changed)
  return changed
}

/** Every minute, one server at a time. Returns a stop function. */
export function startOutsideStreamSweep(): () => void {
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      await withLock('community-outside-streams', () => sweepOutsideStreams())
    } catch (err) {
      console.error('[community] outside stream sweep failed:', err instanceof Error ? err.message : err)
    } finally {
      running = false
    }
  }
  const timer = setInterval(tick, OUTSIDE_CHECK_MS)
  return () => clearInterval(timer)
}
