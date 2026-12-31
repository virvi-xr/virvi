import { and, desc, eq, gte, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { fetch as undiciFetch } from 'undici'
import {
  COMMUNITY_CONSENT_VERSION, COMMUNITY_LIMITS, isCommunityRating, outsideStreamProblem, ratingAllowed,
  type CommunityRating, type CommunityStreamListing,
} from '@virvixr/shared'
import { db } from '../db/connection.js'
import { analyticsSessions, communityStreams, locationSetups, sceneElements, scenes, streamingServers, users } from '../db/schema.js'
import { resolveScreenStreams } from './fallback.js'
import { withLiveStatus } from './live-status.js'
import { serializeSingleElement } from '../services/scene-serializer.js'
import { assertPublicHttpUrl } from '../net/public-url.js'
import { guardedAgent } from '../net/public-agent.js'
import { dashboardUrl } from '../http/dashboard-url.js'
import { emailOwner, escapeHtml, logModeration, oneLine } from '../library/moderation-log.js'
import { notifyCommunityStreamReviewed } from '../notifications/notifications.js'

/**
 * Community streams (LIV-163): creators share a stream for other venues to show while their own screen is off air.
 * Support reviews every submission, and every later edit of an approved one (the approved version stays in place until
 * the edit is approved). Venues browse the approved ones; they never see a stream key, nor an outside stream's link.
 */
export class CommunityError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message)
  }
}
type Row = typeof communityStreams.$inferSelect
type Caller = { id: string; role?: string }

/** What an edit can change, all of it reviewed again. */
const EDITABLE = ['name', 'description', 'thumbnailUrl', 'rating', 'schedule', 'url', 'streamingServerId'] as const
type Fields = Partial<Pick<Row, (typeof EDITABLE)[number]>>

// ── Checking an outside stream once (and, in phase 3, for liveness) ────────────────────────────────────────────────
const agent = guardedAgent()
export type HlsProbe = (url: string) => Promise<boolean>
/**
 * The start of a playlist (up to `max` bytes), fetched only from a public address with no redirects and a 5 s limit;
 * null when it doesn't answer, or answers with something other than an HLS playlist (#EXTM3U).
 */
export async function fetchPlaylist(url: string, max = 64_000): Promise<string | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    await assertPublicHttpUrl(url)
    const res = await undiciFetch(url, { signal: controller.signal, redirect: 'manual', dispatcher: agent, headers: { accept: 'application/vnd.apple.mpegurl, */*' } })
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => {})
      return null
    }
    const reader = res.body.getReader()
    const chunks: Buffer[] = []
    let total = 0
    while (total < max) {
      const { value, done } = await reader.read()
      if (done) break
      const slice = value.byteLength > max - total ? value.subarray(0, max - total) : value
      chunks.push(Buffer.from(slice))
      total += slice.byteLength
    }
    await reader.cancel().catch(() => {})
    const text = Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '')
    return text.trimStart().startsWith('#EXTM3U') ? text : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
/** Whether the link answers with an HLS playlist. */
export const probeHls: HlsProbe = async (url) => (await fetchPlaylist(url, 64)) !== null
let probe: HlsProbe = probeHls
/** Test hook. */
export function setHlsProbe(p: HlsProbe | null): void {
  probe = p ?? probeHls
}

// ── Checking what's sent ──────────────────────────────────────────────────────────────────────────────────────────
const text = (v: unknown, max: number, field: string, required = false): string => {
  if (v === undefined || v === null) {
    if (required) throw new CommunityError(400, 'bad_request', `Give the stream a ${field}.`)
    return ''
  }
  if (typeof v !== 'string') throw new CommunityError(400, 'bad_request', `The ${field} must be text.`)
  const t = v.trim()
  if (required && !t) throw new CommunityError(400, 'bad_request', `Give the stream a ${field}.`)
  if (t.length > max) throw new CommunityError(400, 'bad_request', `The ${field} can be up to ${max} characters.`)
  return t
}
const thumbnail = (v: unknown): string | null => {
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'string') throw new CommunityError(400, 'bad_thumbnail', 'The thumbnail must be an https:// image link.')
  const raw = v.trim()
  if (raw.length > 1000 || /[\x00-\x1f\x7f]/.test(raw) || !/^https:\/\/\S+$/.test(raw)) {
    throw new CommunityError(400, 'bad_thumbnail', 'The thumbnail must be an https:// image link.')
  }
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:' || u.username || u.password) throw new Error('bad')
  } catch {
    throw new CommunityError(400, 'bad_thumbnail', 'The thumbnail must be an https:// image link.')
  }
  return raw
}
const rating = (v: unknown): CommunityRating => {
  if (!isCommunityRating(v)) throw new CommunityError(400, 'bad_rating', 'Choose a content rating.')
  return v
}

/** The stream's source: one of the caller's own Virvi streams, or an outside HLS link that answers as one. */
async function source(caller: Caller, kind: unknown, body: { streamingServerId?: unknown; url?: unknown }): Promise<{ kind: 'virvi' | 'outside'; streamingServerId: string | null; url: string | null }> {
  if (kind === 'virvi') {
    if (typeof body.streamingServerId !== 'string') throw new CommunityError(400, 'bad_stream', 'Choose one of your streams.')
    const s = await db.query.streamingServers.findFirst({ where: eq(streamingServers.id, body.streamingServerId), columns: { ownerId: true, status: true } }).catch(() => undefined)
    if (!s || s.ownerId !== caller.id) throw new CommunityError(404, 'not_found', 'Stream not found.')
    if (s.status === 'terminated') throw new CommunityError(400, 'bad_stream', 'That stream was deleted.')
    return { kind, streamingServerId: body.streamingServerId, url: null }
  }
  if (kind === 'outside') {
    const problem = outsideStreamProblem(body.url)
    if (problem) throw new CommunityError(400, 'bad_url', problem)
    const url = (body.url as string).trim()
    if (!(await probe(url))) {
      throw new CommunityError(400, 'unplayable', "Virvi couldn't load that link as a stream. Check it's an HLS playlist (.m3u8) that plays in a browser, then try again.")
    }
    return { kind, streamingServerId: null, url }
  }
  throw new CommunityError(400, 'bad_kind', 'Choose a Virvi stream or an outside link.')
}

// ── Creators ──────────────────────────────────────────────────────────────────────────────────────────────────────
export async function submitCommunityStream(caller: Caller, b: Record<string, unknown>, now = new Date()): Promise<Row> {
  if (b.consentVersion !== COMMUNITY_CONSENT_VERSION) throw new CommunityError(400, 'bad_consent', 'Agree to the text on the form to share the stream.')
  const src = await source(caller, b.kind, b)
  const [row] = await db.insert(communityStreams).values({
    ownerId: caller.id, ...src,
    name: text(b.name, COMMUNITY_LIMITS.name, 'name', true),
    description: text(b.description, COMMUNITY_LIMITS.description, 'description'),
    thumbnailUrl: thumbnail(b.thumbnailUrl),
    rating: rating(b.rating),
    schedule: text(b.schedule, COMMUNITY_LIMITS.schedule, 'schedule'),
    consentVersion: COMMUNITY_CONSENT_VERSION, consentedAt: now, createdAt: now, updatedAt: now,
  }).returning()
  return row
}

async function mine(caller: Caller, id: string): Promise<Row> {
  const row = await db.query.communityStreams.findFirst({ where: eq(communityStreams.id, id) }).catch(() => undefined)
  if (!row || row.ownerId !== caller.id) throw new CommunityError(404, 'not_found', 'Stream not found.')
  return row
}

/**
 * An edit goes back to review. A stream never approved (or sent back) just changes and waits again; an approved one
 * keeps its approved version live and holds the edit in `pendingChanges`. Suspended and withdrawn ones can't change.
 */
export async function editCommunityStream(caller: Caller, id: string, b: Record<string, unknown>, now = new Date()): Promise<Row> {
  const row = await mine(caller, id)
  if (row.status === 'suspended' || row.status === 'withdrawn') throw new CommunityError(409, 'not_editable', row.status === 'suspended' ? 'Virvi suspended this stream, so it can\'t be changed.' : 'You withdrew this stream. Share it again instead.')
  const fields: Fields = {}
  if (b.name !== undefined) fields.name = text(b.name, COMMUNITY_LIMITS.name, 'name', true)
  if (b.description !== undefined) fields.description = text(b.description, COMMUNITY_LIMITS.description, 'description')
  if (b.thumbnailUrl !== undefined) fields.thumbnailUrl = thumbnail(b.thumbnailUrl)
  if (b.rating !== undefined) fields.rating = rating(b.rating)
  if (b.schedule !== undefined) fields.schedule = text(b.schedule, COMMUNITY_LIMITS.schedule, 'schedule')
  if (b.kind !== undefined || b.url !== undefined || b.streamingServerId !== undefined) {
    const src = await source(caller, b.kind ?? row.kind, b)
    if (src.kind !== row.kind) throw new CommunityError(400, 'bad_kind', 'A stream can\'t change between a Virvi stream and an outside link. Share the other one separately.')
    fields.url = src.url
    fields.streamingServerId = src.streamingServerId
  }
  if (!Object.keys(fields).length) return row
  const [next] = row.status === 'approved'
    ? await db.update(communityStreams).set({ pendingChanges: { ...(row.pendingChanges ?? {}), ...fields }, updatedAt: now }).where(eq(communityStreams.id, id)).returning()
    : await db.update(communityStreams).set({ ...fields, status: 'pending', updatedAt: now }).where(eq(communityStreams.id, id)).returning()
  return next
}

export async function withdrawCommunityStream(caller: Caller, id: string, now = new Date()): Promise<Row> {
  await mine(caller, id)
  const [row] = await db.update(communityStreams).set({ status: 'withdrawn', pendingChanges: null, updatedAt: now }).where(eq(communityStreams.id, id)).returning()
  return row
}

/**
 * The caller's own submissions, newest first, with the review note, any edit waiting, and where venues list it
 * (scene names, for the creator; not who watches).
 */
export async function myCommunityStreams(caller: Caller): Promise<Array<Row & { live: boolean; shownIn: string[]; watching: { venues: number; people: number } }>> {
  const rows = await db.select().from(communityStreams).where(eq(communityStreams.ownerId, caller.id)).orderBy(desc(communityStreams.createdAt))
  const live = await liveIds(rows)
  const approved = rows.filter((r) => r.status === 'approved').map((r) => r.id)
  const shown = await shownIn(approved)
  const watching = await watchingNow(approved.filter((id) => live.has(id)))
  return rows.map((r) => ({ ...r, live: live.has(r.id), shownIn: shown.get(r.id) ?? [], watching: watching.get(r.id) ?? { venues: 0, people: 0 } }))
}

// ── Venues ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Which of these streams are live now: Virvi streams from the stream server, outside ones from the minute check. */
async function liveIds(rows: Row[]): Promise<Set<string>> {
  const ids = rows.map((r) => r.streamingServerId).filter((x): x is string => !!x)
  const live = ids.length ? await db.select({ id: streamingServers.id }).from(streamingServers).where(and(inArray(streamingServers.id, ids), eq(streamingServers.status, 'live'))) : []
  const on = new Set(live.map((l) => l.id))
  return new Set(rows.filter((r) => (r.kind === 'outside' ? r.outsideLive : !!r.streamingServerId && on.has(r.streamingServerId))).map((r) => r.id))
}

/** Where each of these streams is listed: scenes whose live preset has a screen listing it (live streaming on). */
async function shownIn(ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  if (!ids.length) return out
  const rows = await db.select({ name: scenes.name, list: sql<unknown>`${sceneElements.properties}->'fallbackStreams'` }).from(sceneElements)
    .innerJoin(scenes, eq(scenes.activePresetId, sceneElements.presetId))
    .where(and(eq(sceneElements.type, 'video'), isNull(scenes.deletedAt), sql`(${sceneElements.properties}->>'enableLiveStream') = 'true'`,
      sql`(${sceneElements.properties}->'fallbackStreams') ?| ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::text[]`))
  for (const r of rows) {
    for (const id of Array.isArray(r.list) ? r.list : []) {
      if (typeof id !== 'string' || !ids.includes(id)) continue
      const names = out.get(id) ?? []
      if (!names.includes(r.name)) names.push(r.name)
      out.set(id, names)
    }
  }
  return out
}

/**
 * Roughly how many people are watching each of these streams now: for every venue whose screen is playing it right
 * now, the visitors seen there in the last minute. Visitors who declined analytics aren't counted, so it's a floor.
 */
export async function watchingNow(ids: string[], now = Date.now()): Promise<Map<string, { venues: number; people: number }>> {
  const out = new Map<string, { venues: number; people: number }>()
  if (!ids.length) return out
  const rows = await db.select({ sceneId: scenes.id, maxRating: scenes.communityMaxRating, element: sceneElements }).from(sceneElements)
    .innerJoin(scenes, eq(scenes.activePresetId, sceneElements.presetId))
    .where(and(eq(sceneElements.type, 'video'), isNull(scenes.deletedAt), sql`(${sceneElements.properties}->>'enableLiveStream') = 'true'`,
      sql`(${sceneElements.properties}->'fallbackStreams') ?| ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::text[]`))
  // Which venues play which stream now, worked out as the scene would be sent
  const playing = new Map<string, Set<string>>()
  const bySceneRows = new Map<string, typeof rows>()
  for (const r of rows) bySceneRows.set(r.sceneId, [...(bySceneRows.get(r.sceneId) ?? []), r])
  for (const [sceneId, list] of bySceneRows) {
    const videos = (await withLiveStatus({ videos: list.map((r) => serializeSingleElement(r.element)) })).videos
    const resolved = await resolveScreenStreams(videos, now, list[0].maxRating)
    for (const s of resolved.values()) {
      if (s?.kind !== 'community' || !ids.includes(s.id)) continue
      playing.set(s.id, new Set([...(playing.get(s.id) ?? []), sceneId]))
    }
  }
  const venues = [...new Set([...playing.values()].flatMap((v) => [...v]))]
  const counts = new Map<string, number>()
  if (venues.length) {
    // A Virvi scene's visitors are counted at the locations it's set up on now (location_setups)
    const live = await db.select({ sceneId: locationSetups.virviSceneId, n: sql<number>`count(*)::int` }).from(analyticsSessions)
      .innerJoin(locationSetups, and(eq(locationSetups.analyticsSceneId, analyticsSessions.sceneId), isNull(locationSetups.endedAt)))
      .where(and(inArray(locationSetups.virviSceneId, venues), gte(analyticsSessions.lastSeenAt, new Date(now - 60_000))))
      .groupBy(locationSetups.virviSceneId)
    for (const l of live) counts.set(l.sceneId, Number(l.n))
  }
  for (const [id, set] of playing) out.set(id, { venues: set.size, people: [...set].reduce((n, sid) => n + (counts.get(sid) ?? 0), 0) })
  return out
}

/** Approved streams venues can pick (up to `maxRating`, when given), live ones first. */
export async function listCommunityStreams(maxRating?: CommunityRating): Promise<CommunityStreamListing[]> {
  const rows = (await db.select({ s: communityStreams, creator: users.displayName }).from(communityStreams)
    .innerJoin(users, eq(users.id, communityStreams.ownerId))
    .where(and(eq(communityStreams.status, 'approved'), isNull(users.suspendedAt))).orderBy(communityStreams.name))
    .filter((r) => !maxRating || ratingAllowed(r.s.rating, maxRating))
  const live = await liveIds(rows.map((r) => r.s))
  return rows
    .map(({ s, creator }) => ({ id: s.id, name: s.name, description: s.description, thumbnailUrl: s.thumbnailUrl, rating: s.rating, schedule: s.schedule, live: live.has(s.id), creator: creator ?? null }))
    .sort((a, b) => Number(b.live) - Number(a.live))
}

// ── Support ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** Waiting for review: new submissions, and approved streams with an edit waiting. */
export async function reviewQueue(): Promise<Array<Row & { ownerName: string | null; streamUrl: string | null }>> {
  const rows = await db.select({ s: communityStreams, ownerName: users.displayName, hls: streamingServers.hlsPlaylistUrl }).from(communityStreams)
    .leftJoin(users, eq(users.id, communityStreams.ownerId))
    .leftJoin(streamingServers, eq(streamingServers.id, communityStreams.streamingServerId))
    .where(or(eq(communityStreams.status, 'pending'), and(eq(communityStreams.status, 'approved'), isNotNull(communityStreams.pendingChanges))))
    .orderBy(communityStreams.updatedAt)
  return rows.map(({ s, ownerName, hls }) => ({ ...s, ownerName: ownerName ?? null, streamUrl: s.url ?? hls ?? null }))
}

export type ReviewAction = 'approve' | 'reject' | 'changes' | 'suspend'
const DONE: Record<ReviewAction, Row['status']> = { approve: 'approved', reject: 'rejected', changes: 'changes_requested', suspend: 'suspended' }
const SAY: Record<ReviewAction, string> = {
  approve: 'is approved: venues can now show it',
  reject: 'wasn\'t approved',
  changes: 'needs changes before it can be approved',
  suspend: 'was suspended: venues no longer show it',
}

/**
 * Support's decision. Rejecting, asking for changes and suspending need a note for the creator. An approved stream's
 * waiting edit: approve applies it; reject or changes drop it and keep the approved version live.
 */
export async function reviewCommunityStream(admin: Caller, id: string, action: unknown, noteRaw: unknown, now = new Date()): Promise<Row> {
  if (action !== 'approve' && action !== 'reject' && action !== 'changes' && action !== 'suspend') throw new CommunityError(400, 'bad_action', 'Choose approve, reject, changes or suspend.')
  const note = text(noteRaw, COMMUNITY_LIMITS.note, 'note')
  if (action !== 'approve' && !note) throw new CommunityError(400, 'note_required', 'Tell the creator why.')
  const row = await db.query.communityStreams.findFirst({ where: eq(communityStreams.id, id) }).catch(() => undefined)
  if (!row) throw new CommunityError(404, 'not_found', 'Stream not found.')
  if (row.status === 'withdrawn') throw new CommunityError(409, 'withdrawn', 'Its creator withdrew it.')
  const editWaiting = row.status === 'approved' && !!row.pendingChanges
  let set: Partial<Row>
  if (editWaiting && action === 'approve') set = { ...(row.pendingChanges as Fields), pendingChanges: null }
  else if (editWaiting && (action === 'reject' || action === 'changes')) set = { pendingChanges: null }
  else set = { status: DONE[action], pendingChanges: action === 'suspend' ? null : row.pendingChanges }
  const [next] = await db.update(communityStreams).set({ ...set, reviewNote: note || null, reviewedBy: admin.id, reviewedAt: now, updatedAt: now }).where(eq(communityStreams.id, id)).returning()
  await logModeration({ targetType: 'community_stream', targetId: id, action: `community_stream_${action}${editWaiting ? '_edit' : ''}`, reason: note || null, actorId: admin.id, ownerId: row.ownerId })
  const what = editWaiting ? `Your edit to ${next.name}` : next.name
  const said = editWaiting && action !== 'approve' ? 'wasn\'t approved; the approved version stays live' : SAY[action]
  await notifyCommunityStreamReviewed(row.ownerId, { id, name: next.name, action, edit: editWaiting, note: note || null })
  await emailOwner(row.ownerId, `Virvi community streams: ${oneLine(what)} ${said}`, `
    <p>${escapeHtml(what)} ${escapeHtml(said)}.</p>
    ${note ? `<p>From Virvi: ${escapeHtml(note)}</p>` : ''}
    <p>See it on your <a href="${dashboardUrl('/streaming/')}">Streaming page</a>.</p>`)
  return next
}
