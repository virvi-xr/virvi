/**
 * Multi-location & decoupled event places (LIV-289).
 * Combines:
 *   1. Auto-derived locations from linked Virvi scenes (dcl_world_destinations, scene_deployments,
 *      hyperfy_worlds, ar_spaces, streaming_servers) — automatically stays current when scenes redeploy.
 *   2. Explicit organizer-defined locations (event_locations) across any built-in or custom metaverse platform,
 *      with zero linked scenes required.
 */
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '../db/connection.js'
import {
  arSpaces,
  dclWorldDestinations,
  eventLocations,
  eventSceneLinks,
  events,
  hyperfyWorlds,
  metaversePlatforms,
  sceneDeployments,
  scenes,
  streamingServers,
  type EventLocationMetadata,
} from '../db/schema.js'
import { isUuid } from '../auth/scene-from.js'
import { BUILT_IN_PLATFORMS, ensureBuiltInPlatforms } from './platforms.js'

export class LocationError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message)
  }
}

export interface DerivedEventLocation {
  sourceKey: string
  sceneId: string
  sceneName: string
  platformSlug: string
  platformName: string
  accentColor: string | null
  label: string
  joinUrl: string | null
  metadata: EventLocationMetadata | null
  hidden: boolean
}

export interface ExplicitEventLocation {
  id: string
  eventId: string
  platformId: string | null
  platformSlug: string
  platformName: string
  accentColor: string | null
  customPlatformName: string | null
  label: string | null
  joinUrl: string | null
  metadata: EventLocationMetadata | null
  sortOrder: number
  isPrimary: boolean
}

export interface PublicEventLocation {
  platform: string
  platformName: string
  accentColor: string | null
  label: string | null
  url: string | null
  source: 'scene' | 'manual'
  sceneName?: string | null
}

export interface EventLocationsBundle {
  derived: DerivedEventLocation[]
  explicit: ExplicitEventLocation[]
  hiddenDerived: string[]
}

export interface ExplicitLocationInput {
  platformId?: unknown
  platformSlug?: unknown
  customPlatformName?: unknown
  label?: unknown
  joinUrl?: unknown
  metadata?: unknown
  isPrimary?: unknown
}

const MAX_LOCATIONS_PER_EVENT = 15
const LABEL_MAX = 160
const URL_MAX = 1000
const PARCEL_RE = /^(-?\d{1,4})\s*,\s*(-?\d{1,4})$/
const WORLD_RE = /^[a-z0-9][a-z0-9-]{0,62}(\.[a-z0-9-]{1,63})+$/i

const BUILT_IN_BY_SLUG = new Map(BUILT_IN_PLATFORMS.map((p) => [p.slug, p]))

export function validateHttpsJoinUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > URL_MAX || /[\x00-\x1f\x7f\s]/.test(trimmed)) {
    throw new LocationError(400, 'bad_url', 'Join URL must be a valid https:// address.')
  }
  let u: URL
  try {
    u = new URL(trimmed)
  } catch {
    throw new LocationError(400, 'bad_url', 'Join URL must be a valid https:// address.')
  }
  if (u.protocol !== 'https:' || u.username || u.password || !u.hostname.includes('.')) {
    throw new LocationError(400, 'bad_url', 'Join URL must start with https:// (for example https://example.com).')
  }
  return trimmed
}

export function buildDclPlayUrl(meta: EventLocationMetadata): string | null {
  if (meta.kind === 'world' && meta.worldName) {
    return `https://decentraland.org/play/?realm=${encodeURIComponent(meta.worldName)}`
  }
  if (meta.kind === 'parcels' && typeof meta.x === 'number' && typeof meta.y === 'number') {
    return `https://decentraland.org/play/?position=${encodeURIComponent(`${meta.x},${meta.y}`)}`
  }
  return null
}

/** Parse Decentraland parcel ("10,-20") or World ("name.dcl.eth") from metadata, label, or joinUrl. */
export function parseDclLocation(input: {
  metadata?: EventLocationMetadata | null
  label?: string | null
  joinUrl?: string | null
}): { x: number; y: number; world?: true; server?: string; label: string } | null {
  const m = input.metadata
  if (m?.kind === 'world' && typeof m.worldName === 'string' && m.worldName.trim()) {
    const server = m.worldName.trim().toLowerCase()
    return { x: 0, y: 0, world: true, server, label: server }
  }
  if (m?.kind === 'parcels' && typeof m.x === 'number' && typeof m.y === 'number' && Number.isFinite(m.x) && Number.isFinite(m.y)) {
    const x = Math.trunc(m.x)
    const y = Math.trunc(m.y)
    return { x, y, label: `${x},${y}` }
  }
  if (input.label) {
    const pm = PARCEL_RE.exec(input.label.trim())
    if (pm) {
      const x = Number(pm[1])
      const y = Number(pm[2])
      return { x, y, label: `${x},${y}` }
    }
    const wm = WORLD_RE.exec(input.label.trim())
    if (wm) {
      const server = input.label.trim().toLowerCase()
      return { x: 0, y: 0, world: true, server, label: server }
    }
  }
  if (input.joinUrl) {
    try {
      const u = new URL(input.joinUrl)
      if (/decentraland\.org$/i.test(u.hostname)) {
        const realm = u.searchParams.get('realm')?.trim()
        if (realm && WORLD_RE.test(realm)) {
          return { x: 0, y: 0, world: true, server: realm.toLowerCase(), label: realm.toLowerCase() }
        }
        const pos = u.searchParams.get('position')?.trim()
        const pm = pos ? PARCEL_RE.exec(pos) : null
        if (pm) {
          const x = Number(pm[1])
          const y = Number(pm[2])
          return { x, y, label: `${x},${y}` }
        }
      }
    } catch {
      // ignore invalid URL
    }
  }
  return null
}

/** Auto-derive live locations from all non-deleted Virvi scenes linked to an event. */
export async function deriveEventLocations(eventId: string, hiddenSet: ReadonlySet<string> = new Set()): Promise<DerivedEventLocation[]> {
  if (!isUuid(eventId)) return []
  const linked = await db
    .select({ sceneId: eventSceneLinks.sceneId, sceneName: scenes.name })
    .from(eventSceneLinks)
    .innerJoin(scenes, eq(scenes.id, eventSceneLinks.sceneId))
    .where(and(eq(eventSceneLinks.eventId, eventId), isNull(scenes.deletedAt)))

  if (!linked.length) return []

  const sceneIds = linked.map((l) => l.sceneId)
  const sceneNameById = new Map(linked.map((l) => [l.sceneId, l.sceneName]))
  const out: DerivedEventLocation[] = []

  // 1. Decentraland destinations (Worlds + Genesis City parcels)
  const dclDests = await db
    .select({
      id: dclWorldDestinations.id,
      sceneId: dclWorldDestinations.sceneId,
      kind: dclWorldDestinations.kind,
      worldName: dclWorldDestinations.worldName,
      base: dclWorldDestinations.base,
      lastEntityId: dclWorldDestinations.lastEntityId,
      status: dclWorldDestinations.status,
    })
    .from(dclWorldDestinations)
    .where(inArray(dclWorldDestinations.sceneId, sceneIds))

  const scenesWithDclDest = new Set<string>()
  for (const d of dclDests) {
    scenesWithDclDest.add(d.sceneId)
    const sceneName = sceneNameById.get(d.sceneId) ?? 'Scene'
    const sourceKey = `dcl:${d.id}`
    if (d.kind === 'world' && d.worldName) {
      const metadata: EventLocationMetadata = { kind: 'world', worldName: d.worldName }
      out.push({
        sourceKey,
        sceneId: d.sceneId,
        sceneName,
        platformSlug: 'decentraland',
        platformName: 'Decentraland',
        accentColor: BUILT_IN_BY_SLUG.get('decentraland')?.accentColor ?? '#ff2d55',
        label: d.worldName,
        joinUrl: buildDclPlayUrl(metadata),
        metadata,
        hidden: hiddenSet.has(sourceKey),
      })
    } else if (d.base && PARCEL_RE.test(d.base)) {
      const [, xs, ys] = PARCEL_RE.exec(d.base)!
      const metadata: EventLocationMetadata = { kind: 'parcels', x: Number(xs), y: Number(ys) }
      out.push({
        sourceKey,
        sceneId: d.sceneId,
        sceneName,
        platformSlug: 'decentraland',
        platformName: 'Decentraland',
        accentColor: BUILT_IN_BY_SLUG.get('decentraland')?.accentColor ?? '#ff2d55',
        label: `${metadata.x},${metadata.y}`,
        joinUrl: buildDclPlayUrl(metadata),
        metadata,
        hidden: hiddenSet.has(sourceKey),
      })
    }
  }

  // Fallback: scenes with legacy scene_deployments (status = deployed) and no dcl_world_destinations row
  const remainingForLegacyDcl = sceneIds.filter((id) => !scenesWithDclDest.has(id))
  if (remainingForLegacyDcl.length) {
    const deployments = await db
      .select({
        id: sceneDeployments.id,
        sceneId: sceneDeployments.sceneId,
        target: sceneDeployments.target,
      })
      .from(sceneDeployments)
      .where(
        and(
          inArray(sceneDeployments.sceneId, remainingForLegacyDcl),
          eq(sceneDeployments.platform, 'decentraland'),
          eq(sceneDeployments.status, 'deployed'),
        ),
      )
      .orderBy(desc(sceneDeployments.createdAt))

    const seenScene = new Set<string>()
    for (const dep of deployments) {
      if (seenScene.has(dep.sceneId)) continue
      const t = (dep.target ?? {}) as { world?: unknown; parcels?: unknown }
      const sceneName = sceneNameById.get(dep.sceneId) ?? 'Scene'
      const sourceKey = `dcl-dep:${dep.sceneId}`
      if (typeof t.world === 'string' && t.world) {
        seenScene.add(dep.sceneId)
        const metadata: EventLocationMetadata = { kind: 'world', worldName: t.world }
        out.push({
          sourceKey,
          sceneId: dep.sceneId,
          sceneName,
          platformSlug: 'decentraland',
          platformName: 'Decentraland',
          accentColor: '#ff2d55',
          label: t.world,
          joinUrl: `https://decentraland.org/jump/?realm=${encodeURIComponent(t.world)}`,
          metadata,
          hidden: hiddenSet.has(sourceKey),
        })
      } else if (Array.isArray(t.parcels)) {
        const first = t.parcels.find((p): p is string => typeof p === 'string' && PARCEL_RE.test(p))
        if (first) {
          seenScene.add(dep.sceneId)
          const [, xs, ys] = PARCEL_RE.exec(first)!
          const metadata: EventLocationMetadata = { kind: 'parcels', x: Number(xs), y: Number(ys) }
          out.push({
            sourceKey,
            sceneId: dep.sceneId,
            sceneName,
            platformSlug: 'decentraland',
            platformName: 'Decentraland',
            accentColor: '#ff2d55',
            label: `${metadata.x},${metadata.y}`,
            joinUrl: `https://decentraland.org/jump/?position=${encodeURIComponent(`${metadata.x},${metadata.y}`)}`,
            metadata,
            hidden: hiddenSet.has(sourceKey),
          })
        }
      }
    }
  }

  // 2. Hyperfy worlds (hosted & self-run, not ended)
  const worlds = await db
    .select({
      id: hyperfyWorlds.id,
      sceneId: hyperfyWorlds.sceneId,
      name: hyperfyWorlds.name,
      address: hyperfyWorlds.address,
      status: hyperfyWorlds.status,
    })
    .from(hyperfyWorlds)
    .where(inArray(hyperfyWorlds.sceneId, sceneIds))

  for (const w of worlds) {
    if (w.status === 'ended') continue
    const sourceKey = `hyperfy:${w.id}`
    out.push({
      sourceKey,
      sceneId: w.sceneId,
      sceneName: sceneNameById.get(w.sceneId) ?? 'Scene',
      platformSlug: 'hyperfy',
      platformName: 'Hyperfy',
      accentColor: BUILT_IN_BY_SLUG.get('hyperfy')?.accentColor ?? '#38bdf8',
      label: w.name,
      joinUrl: w.address ? `https://${w.address}/` : null,
      metadata: { kind: 'url' },
      hidden: hiddenSet.has(sourceKey),
    })
  }

  // 3. Published physical AR spaces
  const spaces = await db
    .select({
      id: arSpaces.id,
      sceneId: arSpaces.sceneId,
      name: arSpaces.name,
      place: arSpaces.place,
      lat: arSpaces.lat,
      lng: arSpaces.lng,
      published: arSpaces.published,
    })
    .from(arSpaces)
    .where(and(inArray(arSpaces.sceneId, sceneIds), eq(arSpaces.published, true)))

  for (const s of spaces) {
    const sourceKey = `ar:${s.id}`
    const mapUrl =
      typeof s.lat === 'number' && typeof s.lng === 'number'
        ? `https://maps.google.com/?q=${encodeURIComponent(`${s.lat},${s.lng}`)}`
        : null
    out.push({
      sourceKey,
      sceneId: s.sceneId,
      sceneName: sceneNameById.get(s.sceneId) ?? 'Scene',
      platformSlug: 'virvi-ar',
      platformName: 'Virvi AR / In-Person',
      accentColor: BUILT_IN_BY_SLUG.get('virvi-ar')?.accentColor ?? '#34d399',
      label: s.place ? `${s.name} · ${s.place}` : s.name,
      joinUrl: mapUrl,
      metadata: { kind: 'physical', address: s.place ?? undefined },
      hidden: hiddenSet.has(sourceKey),
    })
  }

  // 4. Live streaming servers linked to a scene
  const streams = await db
    .select({
      id: streamingServers.id,
      sceneId: streamingServers.sceneId,
      name: streamingServers.name,
      status: streamingServers.status,
      hlsPlaylistUrl: streamingServers.hlsPlaylistUrl,
    })
    .from(streamingServers)
    .where(inArray(streamingServers.sceneId, sceneIds))

  for (const st of streams) {
    if (!st.sceneId || !st.hlsPlaylistUrl || (st.status !== 'live' && st.status !== 'ready')) continue
    const sourceKey = `stream:${st.id}`
    out.push({
      sourceKey,
      sceneId: st.sceneId,
      sceneName: sceneNameById.get(st.sceneId) ?? 'Scene',
      platformSlug: 'custom-web',
      platformName: 'Livestream',
      accentColor: '#a855f7',
      label: st.name,
      joinUrl: st.hlsPlaylistUrl.startsWith('https://') ? st.hlsPlaylistUrl : null,
      metadata: { kind: 'url' },
      hidden: hiddenSet.has(sourceKey),
    })
  }

  return out
}

export async function getEventLocations(eventId: string): Promise<EventLocationsBundle> {
  if (!isUuid(eventId)) return { derived: [], explicit: [], hiddenDerived: [] }
  await ensureBuiltInPlatforms()

  const ev = await db.query.events.findFirst({
    where: eq(events.id, eventId),
    columns: { id: true, hiddenDerivedLocations: true },
  })
  const hiddenDerived = ev?.hiddenDerivedLocations ?? []
  const hiddenSet = new Set(hiddenDerived)

  const [derived, rows] = await Promise.all([
    deriveEventLocations(eventId, hiddenSet),
    db
      .select({
        loc: eventLocations,
        platformName: metaversePlatforms.name,
        accentColor: metaversePlatforms.accentColor,
      })
      .from(eventLocations)
      .leftJoin(metaversePlatforms, eq(metaversePlatforms.id, eventLocations.platformId))
      .where(eq(eventLocations.eventId, eventId))
      .orderBy(asc(eventLocations.sortOrder), asc(eventLocations.createdAt)),
  ])

  const explicit: ExplicitEventLocation[] = rows.map(({ loc, platformName, accentColor }) => {
    const builtIn = BUILT_IN_BY_SLUG.get(loc.platformSlug)
    return {
      id: loc.id,
      eventId: loc.eventId,
      platformId: loc.platformId,
      platformSlug: loc.platformSlug,
      platformName: loc.customPlatformName || platformName || builtIn?.name || loc.platformSlug,
      accentColor: accentColor ?? builtIn?.accentColor ?? '#60a5fa',
      customPlatformName: loc.customPlatformName,
      label: loc.label,
      joinUrl: loc.joinUrl,
      metadata: loc.metadata ?? null,
      sortOrder: loc.sortOrder,
      isPrimary: loc.isPrimary,
    }
  })

  return { derived, explicit, hiddenDerived }
}

/** Validate & normalize explicit location inputs and replace them atomically on the event. */
export async function saveEventLocations(
  eventId: string,
  userId: string,
  input: {
    locations?: ExplicitLocationInput[]
    hiddenDerived?: unknown
  },
): Promise<EventLocationsBundle> {
  if (!isUuid(eventId)) throw new LocationError(404, 'not_found', 'Event not found')
  await ensureBuiltInPlatforms()

  const hasLocations = input.locations !== undefined
  const hasHidden = input.hiddenDerived !== undefined
  if (!hasLocations && !hasHidden) return getEventLocations(eventId)

  let normalizedHidden: string[] | undefined
  if (hasHidden) {
    if (!Array.isArray(input.hiddenDerived) || input.hiddenDerived.length > 100) {
      throw new LocationError(400, 'bad_request', 'hiddenDerived must be an array of strings.')
    }
    normalizedHidden = input.hiddenDerived
      .filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 120)
  }

  let rowsToInsert: Array<typeof eventLocations.$inferInsert> | undefined
  let primaryJoinUrl: string | null | undefined

  if (hasLocations) {
    if (!Array.isArray(input.locations)) {
      throw new LocationError(400, 'bad_request', 'locations must be an array.')
    }
    if (input.locations.length > MAX_LOCATIONS_PER_EVENT) {
      throw new LocationError(400, 'too_many', `An event can have up to ${MAX_LOCATIONS_PER_EVENT} locations.`)
    }

    // Load accessible platforms (verified + caller's own)
    const platforms = await db.select().from(metaversePlatforms)
    const byId = new Map(platforms.map((p) => [p.id, p]))
    const bySlug = new Map(platforms.map((p) => [p.slug, p]))

    rowsToInsert = []
    let primaryIndex = -1

    for (let i = 0; i < input.locations.length; i++) {
      const item = input.locations[i]
      if (!item || typeof item !== 'object') {
        throw new LocationError(400, 'bad_location', 'Each location must be an object.')
      }

      let platform = typeof item.platformId === 'string' && isUuid(item.platformId) ? byId.get(item.platformId) : undefined
      if (!platform && typeof item.platformSlug === 'string' && item.platformSlug.trim()) {
        platform = bySlug.get(item.platformSlug.trim().toLowerCase())
      }
      if (platform && !platform.verified && platform.createdByUserId && platform.createdByUserId !== userId) {
        platform = undefined
      }

      const customPlatformName =
        typeof item.customPlatformName === 'string' && item.customPlatformName.trim()
          ? item.customPlatformName.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 80)
          : null

      const platformSlug = platform?.slug ?? (typeof item.platformSlug === 'string' && item.platformSlug.trim()
        ? item.platformSlug.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 48)
        : 'custom-web')

      let label =
        typeof item.label === 'string' && item.label.trim()
          ? item.label.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, LABEL_MAX)
          : null

      let joinUrl: string | null = null
      const rawUrl = typeof item.joinUrl === 'string' ? item.joinUrl.trim() : ''
      if (rawUrl) {
        joinUrl = validateHttpsJoinUrl(rawUrl)
      }

      let metadata: EventLocationMetadata | null = null
      if (item.metadata && typeof item.metadata === 'object' && !Array.isArray(item.metadata)) {
        const rawMeta = item.metadata as Record<string, unknown>
        if (rawMeta.kind === 'parcels' && typeof rawMeta.x === 'number' && typeof rawMeta.y === 'number' && Number.isFinite(rawMeta.x) && Number.isFinite(rawMeta.y)) {
          metadata = { kind: 'parcels', x: Math.trunc(rawMeta.x), y: Math.trunc(rawMeta.y) }
        } else if (rawMeta.kind === 'world' && typeof rawMeta.worldName === 'string' && rawMeta.worldName.trim()) {
          const worldName = rawMeta.worldName.trim().toLowerCase()
          if (!WORLD_RE.test(worldName)) {
            throw new LocationError(400, 'bad_dcl_world', 'Decentraland World name should look like myworld.dcl.eth.')
          }
          metadata = { kind: 'world', worldName }
        } else if (rawMeta.kind === 'physical') {
          metadata = {
            kind: 'physical',
            address: typeof rawMeta.address === 'string' ? rawMeta.address.trim().slice(0, LABEL_MAX) || undefined : undefined,
            city: typeof rawMeta.city === 'string' ? rawMeta.city.trim().slice(0, 80) || undefined : undefined,
          }
        } else if (rawMeta.kind === 'slurl' || rawMeta.kind === 'url') {
          metadata = { kind: rawMeta.kind }
        }
      }

      // Platform-specific smart normalization
      if (platformSlug === 'decentraland') {
        const parsed = parseDclLocation({ metadata, label, joinUrl })
        if (parsed) {
          metadata = parsed.world
            ? { kind: 'world', worldName: parsed.server! }
            : { kind: 'parcels', x: parsed.x, y: parsed.y }
          if (!label) label = parsed.label
          if (!joinUrl) joinUrl = buildDclPlayUrl(metadata)
        }
        if (!joinUrl) {
          throw new LocationError(400, 'bad_dcl_location', 'Enter a Decentraland parcel (e.g. 10,-20), World name (e.g. myworld.dcl.eth), or https:// join link.')
        }
      } else if (platformSlug === 'virvi-ar' || platform?.category === 'physical') {
        if (!label && !joinUrl) {
          throw new LocationError(400, 'bad_location', 'Enter a venue name, city, or map link for an in-person location.')
        }
      } else {
        if (!joinUrl) {
          throw new LocationError(400, 'bad_url', `Add an https:// join link for ${platform?.name ?? customPlatformName ?? platformSlug}.`)
        }
      }

      if (item.isPrimary === true && primaryIndex === -1) primaryIndex = i

      rowsToInsert.push({
        eventId,
        platformId: platform?.id ?? null,
        platformSlug,
        customPlatformName,
        label,
        joinUrl,
        metadata,
        sortOrder: i,
        isPrimary: false,
      })
    }

    if (rowsToInsert.length > 0) {
      const idx = primaryIndex >= 0 ? primaryIndex : 0
      rowsToInsert[idx].isPrimary = true
      primaryJoinUrl = rowsToInsert[idx].joinUrl ?? rowsToInsert.find((r) => r.joinUrl)?.joinUrl ?? null
    } else {
      primaryJoinUrl = null
    }
  }

  await db.transaction(async (tx) => {
    if (rowsToInsert !== undefined) {
      await tx.delete(eventLocations).where(eq(eventLocations.eventId, eventId))
      if (rowsToInsert.length > 0) {
        await tx.insert(eventLocations).values(rowsToInsert)
      }
    }
    const eventUpdates: Partial<typeof events.$inferInsert> = { updatedAt: new Date() }
    if (normalizedHidden !== undefined) {
      eventUpdates.hiddenDerivedLocations = normalizedHidden
    }
    // Keep legacy go_url synced with the primary explicit location when explicit locations are provided
    if (primaryJoinUrl !== undefined && primaryJoinUrl !== null) {
      eventUpdates.goUrl = primaryJoinUrl
    }
    await tx.update(events).set(eventUpdates).where(eq(events.id, eventId))
  })

  return getEventLocations(eventId)
}

/** Flatten all active (non-hidden derived + explicit) locations for public display & What's On. */
export async function activePublicLocations(eventId: string): Promise<PublicEventLocation[]> {
  const bundle = await getEventLocations(eventId)
  const visibleDerived: PublicEventLocation[] = bundle.derived
    .filter((d) => !d.hidden)
    .map((d) => ({
      platform: d.platformSlug,
      platformName: d.platformName,
      accentColor: d.accentColor,
      label: d.label,
      url: d.joinUrl,
      source: 'scene',
      sceneName: d.sceneName,
    }))

  const explicit: PublicEventLocation[] = bundle.explicit.map((e) => ({
    platform: e.platformSlug,
    platformName: e.platformName,
    accentColor: e.accentColor,
    label: e.label,
    url: e.joinUrl,
    source: 'manual',
  }))

  // Put explicit primary location first if one is explicitly marked primary, otherwise preserve explicit + derived
  const primaryExplicitIdx = bundle.explicit.findIndex((e) => e.isPrimary)
  if (primaryExplicitIdx >= 0) {
    const orderedExplicit = [
      explicit[primaryExplicitIdx],
      ...explicit.filter((_, idx) => idx !== primaryExplicitIdx),
    ]
    return [...orderedExplicit, ...visibleDerived]
  }
  return [...visibleDerived, ...explicit]
}

/** Find a Decentraland coordinate/World from explicit event_locations (used as fallback/override in publish.ts). */
export async function explicitDecentralandLocation(
  eventId: string,
): Promise<{ x: number; y: number; world?: true; server?: string; label: string } | null> {
  if (!isUuid(eventId)) return null
  const rows = await db
    .select()
    .from(eventLocations)
    .where(and(eq(eventLocations.eventId, eventId), eq(eventLocations.platformSlug, 'decentraland')))
    .orderBy(desc(eventLocations.isPrimary), asc(eventLocations.sortOrder))
  for (const r of rows) {
    const parsed = parseDclLocation({ metadata: r.metadata, label: r.label, joinUrl: r.joinUrl })
    if (parsed) return parsed
  }
  return null
}
