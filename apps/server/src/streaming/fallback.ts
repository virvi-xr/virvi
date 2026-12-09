import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { communityStreams, sceneElements, scenes, streamingServers, streamingSessions, users } from '../db/schema.js'
import { config } from '../config.js'
import { publishSceneTouched } from '../realtime/bus.js'
import { normalizeUrl } from './live-status.js'
import { ratingAllowed, type CommunityRating } from '@virvixr/shared'

/**
 * A screen's fallback list (LIV-163). A video screen with live streaming on can list community streams to show while its
 * own stream is off: it plays its own stream when that's live, else the first listed community stream that's live, else
 * its usual off-air content. The server works this out when it sends the scene (swapping the playing stream into
 * `liveSrc`), so every platform's player follows it unchanged.
 *
 * Grace, so a flaky stream doesn't make screens flicker: a community stream must have been live for communityStreamUpS
 * before a screen switches up to it, and a stream that just dropped is kept for communityStreamHoldS in case it's back.
 */
type Video = Record<string, unknown>
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const fallbackIds = (v: Video): string[] =>
  Array.isArray(v.fallbackStreams) ? [...new Set(v.fallbackStreams.filter((x): x is string => typeof x === 'string' && UUID.test(x)))] : []
const wantsFallback = (v: Video) => v.enableLiveStream === true && fallbackIds(v).length > 0

export type ScreenStream =
  | { kind: 'own'; url: string; held: boolean }
  | { kind: 'community'; url: string; id: string; name: string }
  | null

interface StreamNow { live: boolean; startedAt: Date | null; endedAt: Date | null }

/** Each server's status and its latest session, by server id. */
async function serverStates(serverIds: string[]): Promise<Map<string, StreamNow & { url: string | null }>> {
  const out = new Map<string, StreamNow & { url: string | null }>()
  if (!serverIds.length) return out
  const servers = await db.select({ id: streamingServers.id, status: streamingServers.status, url: streamingServers.hlsPlaylistUrl }).from(streamingServers).where(inArray(streamingServers.id, serverIds))
  const sessions = await db.selectDistinctOn([streamingSessions.serverId], { serverId: streamingSessions.serverId, startedAt: streamingSessions.startedAt, endedAt: streamingSessions.endedAt })
    .from(streamingSessions).where(inArray(streamingSessions.serverId, serverIds))
    .orderBy(streamingSessions.serverId, desc(streamingSessions.startedAt))
  const last = new Map(sessions.map((s) => [s.serverId, s]))
  for (const s of servers) out.set(s.id, { live: s.status === 'live', url: s.url, startedAt: last.get(s.id)?.startedAt ?? null, endedAt: last.get(s.id)?.endedAt ?? null })
  return out
}

const upFor = (s: StreamNow, now: number) => s.live && (!s.startedAt || now - s.startedAt.getTime() >= config.communityStreamUpS * 1000)
const heldFor = (s: StreamNow, now: number) => !s.live && !!s.endedAt && now - s.endedAt.getTime() < config.communityStreamHoldS * 1000

/**
 * What each screen (by `sk`) with a fallback list plays now. Screens without one are left out. Community streams rated
 * above the scene's `maxRating` are skipped.
 */
export async function resolveScreenStreams(videos: Video[], now = Date.now(), maxRating: CommunityRating = 'all'): Promise<Map<string, ScreenStream>> {
  const want = videos.filter(wantsFallback)
  const out = new Map<string, ScreenStream>()
  if (!want.length) return out
  const ids = [...new Set(want.flatMap(fallbackIds))]
  const rows = (await db.select({
    id: communityStreams.id, name: communityStreams.name, serverId: communityStreams.streamingServerId, rating: communityStreams.rating,
    kind: communityStreams.kind, url: communityStreams.url, outsideLive: communityStreams.outsideLive,
    outsideLiveSince: communityStreams.outsideLiveSince, outsideDownSince: communityStreams.outsideDownSince,
  }).from(communityStreams)
    .innerJoin(users, eq(users.id, communityStreams.ownerId))
    .where(and(inArray(communityStreams.id, ids), eq(communityStreams.status, 'approved'), isNull(users.suspendedAt))))
    .filter((r) => ratingAllowed(r.rating, maxRating))
  const community = new Map(rows.map((r) => [r.id, r]))
  // The screens' own Virvi streams, by playback URL, to hold one that just dropped
  const ownUrls = [...new Set(want.map((v) => normalizeUrl(v.liveSrc)).filter(Boolean))]
  const owned = ownUrls.length ? await db.select({ id: streamingServers.id, url: streamingServers.hlsPlaylistUrl }).from(streamingServers).where(inArray(streamingServers.hlsPlaylistUrl, ownUrls)) : []
  const states = await serverStates([...new Set([...rows.map((r) => r.serverId), ...owned.map((o) => o.id)].filter((x): x is string => !!x))])
  const ownState = new Map(owned.map((o) => [normalizeUrl(o.url), states.get(o.id)]))

  for (const v of want) {
    const own = normalizeUrl(v.liveSrc)
    const ownNow = own ? ownState.get(own) : undefined
    if (own && (v.isLive === true || (ownNow && heldFor(ownNow, now)))) {
      out.set(String(v.sk), { kind: 'own', url: own, held: v.isLive !== true })
      continue
    }
    let pick: ScreenStream = null
    for (const id of fallbackIds(v)) {
      const c = community.get(id)
      if (!c) continue
      // Outside streams: their liveness from the minute-by-minute check (community-live.ts)
      const s = c.kind === 'outside'
        ? (c.url ? { url: c.url, live: c.outsideLive, startedAt: c.outsideLiveSince, endedAt: c.outsideDownSince } : undefined)
        : c.serverId ? states.get(c.serverId) : undefined
      if (s?.url && (upFor(s, now) || heldFor(s, now))) {
        pick = { kind: 'community', url: s.url, id, name: c.name }
        break
      }
    }
    out.set(String(v.sk), pick)
  }
  return out
}

/** A screen's sent fields for what it plays: the stream in liveSrc and isLive, and which community stream it is. */
export function applyScreenStream<E extends Video>(v: E, s: ScreenStream): E {
  if (s?.kind === 'community') return { ...v, liveSrc: s.url, isLive: true, streamSource: { kind: 'community', id: s.id, name: s.name } }
  if (s?.kind === 'own') return { ...v, isLive: true }
  return { ...v, isLive: false }
}

/** A scene's rating limit for community streams. */
export async function sceneMaxRating(sceneId: string | null | undefined): Promise<CommunityRating> {
  if (!sceneId) return 'all'
  const s = await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId), columns: { communityMaxRating: true } })
  return s?.communityMaxRating ?? 'all'
}

/** A serialized preset with each fallback-listing screen's stream worked out. Run after withLiveStatus. */
export async function withStreamFallbacks<P extends { videos: Video[] }>(preset: P, maxRating: CommunityRating = 'all'): Promise<P> {
  const resolved = await resolveScreenStreams(preset.videos, Date.now(), maxRating)
  if (!resolved.size) return preset
  return { ...preset, videos: preset.videos.map((v) => (resolved.has(String(v.sk)) ? applyScreenStream(v, resolved.get(String(v.sk))!) : v)) }
}

/** Same for one serialized video element. */
export async function withStreamFallbackVideo<E extends Video>(element: E, maxRating: CommunityRating = 'all'): Promise<E> {
  const resolved = await resolveScreenStreams([element], Date.now(), maxRating)
  return resolved.has(String(element.sk)) ? applyScreenStream(element, resolved.get(String(element.sk))!) : element
}

/**
 * Community streams went live or offline: scenes whose screens list them hear about it now, and again once the grace
 * times have passed (Hyperfy's feed and any other snapshot reader follow these touches).
 */
export async function touchScenesListing(communityIds: string[]): Promise<string[]> {
  try {
    if (!communityIds.length) return []
    const rows = await db.select({ sceneId: scenes.id }).from(sceneElements)
      .innerJoin(scenes, eq(scenes.activePresetId, sceneElements.presetId))
      .where(and(eq(sceneElements.type, 'video'), sql`(${sceneElements.properties}->'fallbackStreams') ?| ARRAY[${sql.join(communityIds.map((i) => sql`${i}`), sql`, `)}]::text[]`))
    const sceneIds = [...new Set(rows.map((r) => r.sceneId))]
    const touch = () => { for (const id of sceneIds) void publishSceneTouched(id) }
    touch()
    for (const s of [config.communityStreamUpS, config.communityStreamHoldS]) setTimeout(touch, (s + 1) * 1000).unref?.()
    return sceneIds
  } catch (err) {
    console.error('[fallback] scene touch failed:', err)
    return []
  }
}

/** A Virvi stream went live or offline: the scenes listing it as a community stream hear about it. */
export async function touchScenesWithFallback(serverId: string): Promise<string[]> {
  const ids = (await db.select({ id: communityStreams.id }).from(communityStreams).where(eq(communityStreams.streamingServerId, serverId))).map((r) => r.id)
  return touchScenesListing(ids)
}
