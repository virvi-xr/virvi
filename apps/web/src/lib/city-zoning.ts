import type { EditArea } from '@virvixr/shared'
import type { CityZone } from './api'

export interface CityZoneVisual {
  fill: string
  stroke: string
  dot: string
}

export const CITY_ZONE_VISUALS: Record<CityZone, CityZoneVisual> = {
  storefront: { fill: 'rgba(56, 189, 248, 0.22)', stroke: '#38bdf8', dot: '#38bdf8' },
  gallery: { fill: 'rgba(167, 139, 250, 0.22)', stroke: '#a78bfa', dot: '#a78bfa' },
  music_venue: { fill: 'rgba(251, 191, 36, 0.24)', stroke: '#fbbf24', dot: '#fbbf24' },
  club: { fill: 'rgba(232, 121, 249, 0.24)', stroke: '#e879f9', dot: '#e879f9' },
  studio: { fill: 'rgba(52, 211, 153, 0.22)', stroke: '#34d399', dot: '#34d399' },
  office: { fill: 'rgba(148, 163, 184, 0.22)', stroke: '#94a3b8', dot: '#94a3b8' },
}

export const CITY_ZONE_DEFAULTS: Record<
  CityZone,
  { allowAudio: boolean; allowVideo: boolean; allowModels: boolean; allowImages: boolean; maxItems: number }
> = {
  storefront: { allowAudio: false, allowVideo: true, allowModels: true, allowImages: true, maxItems: 40 },
  gallery: { allowAudio: false, allowVideo: true, allowModels: true, allowImages: true, maxItems: 50 },
  music_venue: { allowAudio: true, allowVideo: true, allowModels: true, allowImages: true, maxItems: 80 },
  club: { allowAudio: true, allowVideo: true, allowModels: true, allowImages: true, maxItems: 80 },
  studio: { allowAudio: true, allowVideo: true, allowModels: true, allowImages: true, maxItems: 40 },
  office: { allowAudio: false, allowVideo: true, allowModels: true, allowImages: true, maxItems: 30 },
}

const round2 = (n: number) => Math.round(n * 100) / 100

export function parseDraftArea(fields: {
  minX: string
  maxX: string
  minZ: string
  maxZ: string
}): EditArea | null {
  const minX = Number(fields.minX)
  const maxX = Number(fields.maxX)
  const minZ = Number(fields.minZ)
  const maxZ = Number(fields.maxZ)
  if (![minX, maxX, minZ, maxZ].every((n) => Number.isFinite(n))) return null
  if (minX >= maxX || minZ >= maxZ) return null
  return { minX: round2(minX), maxX: round2(maxX), minZ: round2(minZ), maxZ: round2(maxZ) }
}

/** True when two areas share positive interior area (touching edges are allowed). */
export function areasOverlap(a: EditArea, b: EditArea): boolean {
  return a.minX < b.maxX && a.maxX > b.minX && a.minZ < b.maxZ && a.maxZ > b.minZ
}

export function findOverlappingBuildings<T extends { id: string; name: string; area: EditArea }>(
  draft: EditArea | null,
  buildings: readonly T[],
  ignoreId?: string | null,
): Array<{ id: string; name: string }> {
  if (!draft) return []
  return buildings
    .filter((b) => b.id !== ignoreId && areasOverlap(draft, b.area))
    .map((b) => ({ id: b.id, name: b.name }))
}

export function formatAreaDimensions(area: EditArea): string {
  const w = round2(area.maxX - area.minX)
  const d = round2(area.maxZ - area.minZ)
  const sq = round2(w * d)
  return `${w} × ${d} m (${sq} m²)`
}

/** Nudges a single edge while keeping at least 1 m of width/depth. */
export function nudgeAreaEdge(
  area: EditArea,
  edge: 'minX' | 'maxX' | 'minZ' | 'maxZ',
  delta: number,
  minSpan = 1,
): EditArea {
  const next = { ...area }
  next[edge] = round2(next[edge] + delta)
  if (edge === 'minX' && next.minX > next.maxX - minSpan) next.minX = round2(next.maxX - minSpan)
  if (edge === 'maxX' && next.maxX < next.minX + minSpan) next.maxX = round2(next.minX + minSpan)
  if (edge === 'minZ' && next.minZ > next.maxZ - minSpan) next.minZ = round2(next.maxZ - minSpan)
  if (edge === 'maxZ' && next.maxZ < next.minZ + minSpan) next.maxZ = round2(next.minZ + minSpan)
  return next
}

/** Shifts an entire building footprint by `(dx, dz)` metres. */
export function shiftArea(area: EditArea, dx: number, dz: number): EditArea {
  return {
    minX: round2(area.minX + dx),
    maxX: round2(area.maxX + dx),
    minZ: round2(area.minZ + dz),
    maxZ: round2(area.maxZ + dz),
  }
}

export interface CityMapProjection {
  worldMinX: number
  worldMaxX: number
  worldMinZ: number
  worldMaxZ: number
  gridStep: number
  xTicks: number[]
  zTicks: number[]
  toX(x: number): number
  toY(z: number): number
  rectOf(area: EditArea): { x: number; y: number; width: number; height: number }
}

/**
 * Aspect-preserving top-down projection (+X East/right, +Z North/up) for a scene's city buildings.
 */
export function computeCityMapProjection(
  areas: readonly EditArea[],
  svgWidth: number,
  svgHeight: number,
  padPx = 28,
): CityMapProjection {
  let minX = 0
  let maxX = 32
  let minZ = 0
  let maxZ = 32

  if (areas.length > 0) {
    minX = Math.min(...areas.map((a) => a.minX))
    maxX = Math.max(...areas.map((a) => a.maxX))
    minZ = Math.min(...areas.map((a) => a.minZ))
    maxZ = Math.max(...areas.map((a) => a.maxZ))
  }

  const rawSpanX = Math.max(8, maxX - minX)
  const rawSpanZ = Math.max(8, maxZ - minZ)
  const marginX = Math.max(4, rawSpanX * 0.14)
  const marginZ = Math.max(4, rawSpanZ * 0.14)

  const worldMinX = minX - marginX
  const worldMaxX = maxX + marginX
  const worldMinZ = minZ - marginZ
  const worldMaxZ = maxZ + marginZ

  const innerW = Math.max(10, svgWidth - padPx * 2)
  const innerH = Math.max(10, svgHeight - padPx * 2)
  const spanX = worldMaxX - worldMinX
  const spanZ = worldMaxZ - worldMinZ
  const scale = Math.min(innerW / spanX, innerH / spanZ)

  const usedW = spanX * scale
  const usedH = spanZ * scale
  const offsetX = padPx + (innerW - usedW) / 2
  const offsetY = padPx + (innerH - usedH) / 2

  const maxSpan = Math.max(spanX, spanZ)
  const gridStep = maxSpan <= 24 ? 4 : maxSpan <= 56 ? 8 : maxSpan <= 160 ? 16 : 32

  const xTicks: number[] = []
  for (let x = Math.ceil(worldMinX / gridStep) * gridStep; x <= worldMaxX; x += gridStep) {
    xTicks.push(round2(x))
  }
  const zTicks: number[] = []
  for (let z = Math.ceil(worldMinZ / gridStep) * gridStep; z <= worldMaxZ; z += gridStep) {
    zTicks.push(round2(z))
  }

  const toX = (x: number) => offsetX + (x - worldMinX) * scale
  // +Z points upward (North) in top-down Decentraland coordinates
  const toY = (z: number) => offsetY + (worldMaxZ - z) * scale

  const rectOf = (area: EditArea) => {
    const x1 = toX(area.minX)
    const x2 = toX(area.maxX)
    const y1 = toY(area.maxZ)
    const y2 = toY(area.minZ)
    return {
      x: x1,
      y: y1,
      width: Math.max(2, x2 - x1),
      height: Math.max(2, y2 - y1),
    }
  }

  return {
    worldMinX,
    worldMaxX,
    worldMinZ,
    worldMaxZ,
    gridStep,
    xTicks,
    zTicks,
    toX,
    toY,
    rectOf,
  }
}
