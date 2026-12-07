/**
 * Shared read of every live place a scene is published to (LIV-291).
 *
 * Used by both the scene's Venue tab and the public `/cities` showcase so a venue
 * ("one scene, many places") always shows the exact set of active Decentraland Worlds,
 * Genesis City parcels, Hyperfy worlds, and published AR spaces where it can be visited.
 * Ended, unpublished, and failing places are excluded.
 */
import { and, asc, eq, inArray, isNotNull, isNull } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { arFloors, arMarkers, arSpaces, dclWorldDestinations, hyperfyWorlds } from '../db/schema.js'
import { config } from '../config.js'

export type ScenePlaceKind = 'dcl_world' | 'dcl_parcels' | 'hyperfy' | 'ar'

export interface SceneLivePlace {
  kind: ScenePlaceKind
  label: string
  detail: string | null
  url: string | null
}

function hyperfyVisitUrl(address: string | null): string | null {
  if (!address) return null
  const trimmed = address.trim()
  if (!trimmed || /[\x00-\x1f\x7f\s]/.test(trimmed)) return null
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}/`
  try {
    const u = new URL(candidate)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    if (u.username || u.password) return null
    return u.toString()
  } catch {
    return null
  }
}

/** Batch-loads every live place for the given scene IDs across Decentraland, Hyperfy, and AR. */
export async function livePlacesByScene(sceneIds: string[]): Promise<Map<string, SceneLivePlace[]>> {
  const result = new Map<string, SceneLivePlace[]>()
  const uniqueIds = [...new Set(sceneIds.filter(Boolean))]
  for (const id of uniqueIds) result.set(id, [])
  if (uniqueIds.length === 0) return result

  const [dclRows, hyperfyRows, arSpaceRows] = await Promise.all([
    db
      .select({
        sceneId: dclWorldDestinations.sceneId,
        kind: dclWorldDestinations.kind,
        worldName: dclWorldDestinations.worldName,
        base: dclWorldDestinations.base,
        parcels: dclWorldDestinations.parcels,
      })
      .from(dclWorldDestinations)
      .where(and(inArray(dclWorldDestinations.sceneId, uniqueIds), eq(dclWorldDestinations.status, 'ok')))
      .orderBy(asc(dclWorldDestinations.createdAt)),
    db
      .select({
        sceneId: hyperfyWorlds.sceneId,
        name: hyperfyWorlds.name,
        kind: hyperfyWorlds.kind,
        address: hyperfyWorlds.address,
      })
      .from(hyperfyWorlds)
      .where(
        and(
          inArray(hyperfyWorlds.sceneId, uniqueIds),
          eq(hyperfyWorlds.status, 'running'),
          isNull(hyperfyWorlds.endedAt),
          isNull(hyperfyWorlds.purgedAt),
        ),
      )
      .orderBy(asc(hyperfyWorlds.createdAt)),
    db
      .select({
        id: arSpaces.id,
        sceneId: arSpaces.sceneId,
        name: arSpaces.name,
        place: arSpaces.place,
      })
      .from(arSpaces)
      .where(and(inArray(arSpaces.sceneId, uniqueIds), eq(arSpaces.published, true)))
      .orderBy(asc(arSpaces.createdAt)),
  ])

  // Load earliest marker code per published AR space for /s/<code> visit links
  const markerCodeBySpace = new Map<string, string>()
  if (arSpaceRows.length > 0) {
    const spaceIds = arSpaceRows.map((s) => s.id)
    const markerRows = await db
      .select({
        spaceId: arFloors.spaceId,
        code: arMarkers.code,
      })
      .from(arMarkers)
      .innerJoin(arFloors, eq(arMarkers.floorId, arFloors.id))
      .where(and(inArray(arFloors.spaceId, spaceIds), isNotNull(arMarkers.code)))
      .orderBy(asc(arFloors.sortOrder), asc(arMarkers.createdAt))
    for (const m of markerRows) {
      if (!markerCodeBySpace.has(m.spaceId)) markerCodeBySpace.set(m.spaceId, m.code)
    }
  }

  for (const row of dclRows) {
    const list = result.get(row.sceneId)
    if (!list) continue
    if (row.kind === 'world') {
      const worldName = row.worldName?.trim()
      if (!worldName) continue
      list.push({
        kind: 'dcl_world',
        label: worldName,
        detail: row.base || null,
        url: `https://decentraland.org/play/?realm=${encodeURIComponent(worldName)}`,
      })
    } else if (row.kind === 'parcels') {
      const base = row.base?.trim()
      if (!base) continue
      const parcelCount = Array.isArray(row.parcels) ? row.parcels.length : 1
      list.push({
        kind: 'dcl_parcels',
        label: base,
        detail: parcelCount > 1 ? `${parcelCount} parcels` : 'Genesis City',
        url: `https://decentraland.org/play/?position=${encodeURIComponent(base)}`,
      })
    }
  }

  for (const row of hyperfyRows) {
    const list = result.get(row.sceneId)
    if (!list) continue
    const addr = row.address?.trim() || null
    const visitUrl = hyperfyVisitUrl(addr)
    list.push({
      kind: 'hyperfy',
      label: addr ?? row.name,
      detail: addr && row.name && row.name !== addr ? row.name : row.kind === 'self' ? 'Self-hosted' : null,
      url: visitUrl,
    })
  }

  const webBase = config.webAppUrl.replace(/\/+$/, '')
  for (const space of arSpaceRows) {
    const list = result.get(space.sceneId)
    if (!list) continue
    const placeName = space.place?.trim() || space.name.trim()
    const detail = space.place?.trim() && space.name.trim() && space.place.trim() !== space.name.trim() ? space.name.trim() : null
    const code = markerCodeBySpace.get(space.id)
    list.push({
      kind: 'ar',
      label: placeName || 'AR Space',
      detail,
      url: code ? `${webBase}/s/${encodeURIComponent(code)}` : null,
    })
  }

  return result
}

/** Convenience wrapper returning live places for a single scene. */
export async function livePlacesForScene(sceneId: string): Promise<SceneLivePlace[]> {
  const map = await livePlacesByScene([sceneId])
  return map.get(sceneId) ?? []
}

/** Derives unique coarse platform tags from live places (for backwards-compatible consumers). */
export function platformsFromPlaces(places: SceneLivePlace[]): string[] {
  const out = new Set<string>()
  for (const p of places) {
    if (p.kind === 'dcl_world' || p.kind === 'dcl_parcels') out.add('decentraland')
    else if (p.kind === 'hyperfy') out.add('hyperfy')
    else if (p.kind === 'ar') out.add('ar')
  }
  return [...out]
}
