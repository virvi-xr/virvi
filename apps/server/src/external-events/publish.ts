import { and, desc, eq, inArray, isNull } from 'drizzle-orm'
import { fetch as undiciFetch } from 'undici'
import { db } from '../db/connection.js'
import { dclWorldDestinations, eventExternalLinks, eventSceneLinks, events, externalEvents, sceneDeployments, scenes } from '../db/schema.js'
import { isVirviAdmin } from '../auth/admin.js'
import { isUuid } from '../auth/scene-from.js'
import { explicitDecentralandLocation } from '../events/locations.js'
import { LinkError } from './links.js'

/**
 * Publishing a Virvi event to Decentraland's events calendar (LIV-90 part 3). Decentraland takes new events as a request
 * signed by the user's own wallet (signed fetch). Its API only lets decentraland.org's pages call it from a browser, so
 * the user's browser signs the request's header and Virvi forwards that one request, with a body Virvi builds from the
 * event itself, to Decentraland's fixed address. Virvi never holds a key; the signature is good for this request only.
 * New events wait for Decentraland's moderators; the sync turns the listing active once it's approved.
 */
export const DCL_EVENTS_POST = 'https://events.decentraland.org/api/events'
export const DCL_SIGNED_PATH = '/api/events'
const MAX_MS = 24 * 3_600_000
const DEFAULT_MS = 2 * 3_600_000

export interface DclListing {
  name: string
  description: string
  start_at: string
  duration: number
  x: number
  y: number
  world?: true
  server?: string
  image?: string
}

/**
 * Where the event is in Decentraland: its linked scene's Decentraland destination or latest live deployment,
 * or an explicit Decentraland location added to the event (LIV-289).
 */
export async function locationOf(eventId: string): Promise<{ x: number; y: number; world?: true; server?: string; label: string } | null> {
  if (!isUuid(eventId)) return null
  const links = await db
    .select({ sceneId: eventSceneLinks.sceneId })
    .from(eventSceneLinks)
    .innerJoin(scenes, eq(scenes.id, eventSceneLinks.sceneId))
    .where(and(eq(eventSceneLinks.eventId, eventId), isNull(scenes.deletedAt)))
  if (links.length) {
    const sceneIds = links.map((l) => l.sceneId)
    const [d] = await db.select({ type: sceneDeployments.deploymentType, target: sceneDeployments.target }).from(sceneDeployments)
      .where(and(inArray(sceneDeployments.sceneId, sceneIds), eq(sceneDeployments.platform, 'decentraland'), eq(sceneDeployments.status, 'deployed')))
      .orderBy(desc(sceneDeployments.createdAt)).limit(1)
    if (d) {
      const t = d.target as { world?: unknown; parcels?: unknown }
      if (typeof t.world === 'string' && t.world) return { x: 0, y: 0, world: true, server: t.world, label: t.world }
      const first = Array.isArray(t.parcels) ? t.parcels.find((p): p is string => typeof p === 'string' && /^-?\d+,-?\d+$/.test(p)) : undefined
      if (first) {
        const [x, y] = first.split(',').map(Number)
        return { x, y, label: first }
      }
    }
    const [dest] = await db
      .select({ kind: dclWorldDestinations.kind, worldName: dclWorldDestinations.worldName, base: dclWorldDestinations.base })
      .from(dclWorldDestinations)
      .where(inArray(dclWorldDestinations.sceneId, sceneIds))
      .orderBy(desc(dclWorldDestinations.updatedAt))
      .limit(1)
    if (dest) {
      if (dest.kind === 'world' && dest.worldName) {
        return { x: 0, y: 0, world: true, server: dest.worldName, label: dest.worldName }
      }
      if (dest.base && /^-?\d+,-?\d+$/.test(dest.base)) {
        const [x, y] = dest.base.split(',').map(Number)
        return { x, y, label: dest.base }
      }
    }
  }
  return explicitDecentralandLocation(eventId)
}

export interface PublishPrep {
  listing: DclListing | null
  where: string | null
  problems: string[]
  published: { externalId: string; status: string; url: string | null } | null
}

/** What would be published, why it can't be yet, or where it already is. */
export async function prepareDclPublish(user: { id: string; role: string }, eventId: string, now = new Date()): Promise<PublishPrep> {
  if (!isUuid(eventId)) throw new LinkError(404, 'not_found', 'Event not found')
  const ev = await db.query.events.findFirst({ where: eq(events.id, eventId) })
  if (!ev) throw new LinkError(404, 'not_found', 'Event not found')
  if (ev.ownerId !== user.id && !(await isVirviAdmin(user.id))) throw new LinkError(403, 'forbidden', 'Forbidden')
  const [pub] = await db.select({ l: externalEvents }).from(eventExternalLinks)
    .innerJoin(externalEvents, eq(externalEvents.id, eventExternalLinks.externalEventId))
    .where(and(eq(eventExternalLinks.eventId, eventId), eq(eventExternalLinks.relation, 'published'), eq(externalEvents.platform, 'decentraland')))
  const published = pub ? { externalId: pub.l.externalId, status: pub.l.status, url: pub.l.url } : null
  const problems: string[] = []
  if (published) problems.push("It's already on Decentraland's calendar.")
  const loc = await locationOf(eventId)
  if (!loc) problems.push('Add a Decentraland location (parcel or World), or link a scene deployed to Decentraland.')
  if (!ev.startTime) problems.push('Give the event a start time.')
  const start = ev.startTime
  const end = ev.endTime ?? (start ? new Date(start.getTime() + DEFAULT_MS) : null)
  const duration = start && end ? end.getTime() - start.getTime() : 0
  if (start && end && end.getTime() <= now.getTime()) problems.push('The event has already ended.')
  if (start && duration <= 0) problems.push('The event must end after it starts.')
  if (duration > MAX_MS) problems.push("Decentraland lists events of up to 24 hours. Shorten the event, or split it into days.")
  const listing = loc && start ? {
    name: ev.name.slice(0, 150),
    description: (ev.description ?? '').slice(0, 5000),
    start_at: start.toISOString(),
    duration,
    x: loc.x,
    y: loc.y,
    ...(loc.world ? { world: true as const, server: loc.server } : {}),
    ...(ev.imageUrl ? { image: ev.imageUrl } : {}),
  } : null
  return { listing, where: loc?.label ?? null, problems, published }
}

/** The signed-fetch headers a browser may hand over: the auth chain, its timestamp and empty metadata. Nothing else. */
export function signedHeaders(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object') throw new LinkError(400, 'bad_signature', 'Sign the request with your wallet.')
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.toLowerCase()
    if (!/^x-identity-(auth-chain-\d{1,2}|timestamp|metadata)$/.test(key) || typeof v !== 'string' || v.length > 4000 || /[\x00-\x1f\x7f]/.test(v)) continue
    out[key] = v
  }
  if (!out['x-identity-auth-chain-0'] || !out['x-identity-timestamp'] || out['x-identity-metadata'] !== '{}') {
    throw new LinkError(400, 'bad_signature', 'Sign the request with your wallet.')
  }
  return out
}

export type DclPost = (body: DclListing, headers: Record<string, string>) => Promise<{ status: number; body: unknown }>
const MAX_DCL_RESPONSE_BYTES = 128 * 1024
const realPost: DclPost = async (body, headers) => {
  const res = await undiciFetch(DCL_EVENTS_POST, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(15_000) })
  let parsed: unknown = null
  if (res.body) {
    try {
      const reader = res.body.getReader()
      const chunks: Buffer[] = []
      let total = 0
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > MAX_DCL_RESPONSE_BYTES) {
          await reader.cancel().catch(() => {})
          break
        }
        chunks.push(Buffer.from(value))
      }
      if (total <= MAX_DCL_RESPONSE_BYTES) parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      parsed = null
    }
  }
  return { status: res.status, body: parsed }
}
let post: DclPost = realPost
/** Test hook. */
export function setDclPost(p: DclPost | null): void {
  post = p ?? realPost
}

/** Decentraland's refusals, in words a host can act on. */
function refusal(status: number, body: unknown): LinkError {
  const msg = typeof (body as { error?: unknown })?.error === 'string' ? String((body as { error: string }).error) : ''
  if (status === 401 || status === 403) return new LinkError(400, 'dcl_signature', "Decentraland didn't accept the signature. Sign again.")
  if (status === 404 && /profile/i.test(msg)) return new LinkError(400, 'dcl_no_profile', 'That wallet has no Decentraland profile yet. Open Decentraland once with it, then publish again.')
  if (status === 429) return new LinkError(503, 'dcl_busy', 'Decentraland is busy. Try again in a minute.')
  return new LinkError(400, 'dcl_refused', `Decentraland refused the event${msg ? `: ${msg.slice(0, 200)}` : '.'}`)
}

const publishingEvents = new Set<string>()

/** Forwards the signed request; on success the listing is stored as pending and linked as `published`. */
export async function publishToDcl(user: { id: string; role: string }, eventId: string, rawHeaders: unknown, now = new Date()) {
  if (!isUuid(eventId)) throw new LinkError(404, 'not_found', 'Event not found')
  if (publishingEvents.has(eventId)) {
    throw new LinkError(409, 'already_publishing', 'This event is already being published to Decentraland.')
  }
  publishingEvents.add(eventId)
  try {
    const prep = await prepareDclPublish(user, eventId, now)
    if (prep.problems.length || !prep.listing) throw new LinkError(409, 'not_ready', prep.problems[0] ?? 'This event is not ready to publish.')
    const headers = signedHeaders(rawHeaders)
    const res = await post(prep.listing, headers)
    if (res.status < 200 || res.status >= 300) throw refusal(res.status, res.body)
    const rawId = (res.body as { data?: { id?: unknown } })?.data?.id
    const id = typeof rawId === 'string' ? rawId.trim() : ''
    if (!id || id.length > 200 || /[\x00-\x1f\x7f]/.test(id)) {
      throw new LinkError(502, 'dcl_unclear', 'Decentraland took the event but didn\'t say its id. Check your events on Decentraland.')
    }
    const l = prep.listing
    const startsAt = new Date(l.start_at)
    const endsAt = new Date(startsAt.getTime() + l.duration)
    const row = await db.transaction(async (tx) => {
      const [inserted] = await tx.insert(externalEvents).values({
        sourceKey: 'decentraland', platform: 'decentraland', externalId: id, title: l.name, description: l.description, startsAt, endsAt,
        location: l.server ?? `${l.x},${l.y}`, url: `https://decentraland.org/events/event/?id=${encodeURIComponent(id)}`, status: 'pending', lastSeenAt: now,
      }).onConflictDoUpdate({ target: [externalEvents.sourceKey, externalEvents.externalId], set: { status: 'pending' } }).returning()
      await tx.insert(eventExternalLinks).values({ eventId, externalEventId: inserted.id, relation: 'published', seenStartsAt: startsAt, seenEndsAt: endsAt, seenStatus: 'pending' }).onConflictDoNothing()
      return inserted
    })
    return { externalId: id, status: 'pending' as const, url: row.url }
  } finally {
    publishingEvents.delete(eventId)
  }
}
