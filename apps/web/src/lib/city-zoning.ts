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

export const DEFAULT_UNBOUNDED_HEIGHT_M = 8

const round2 = (n: number) => Math.round(n * 100) / 100

export function parseDraftArea(fields: {
  minX: string
  maxX: string
  minZ: string
  maxZ: string
  minY?: string
  maxY?: string
}): EditArea | null {
  const minX = Number(fields.minX)
  const maxX = Number(fields.maxX)
  const minZ = Number(fields.minZ)
  const maxZ = Number(fields.maxZ)
  if (![minX, maxX, minZ, maxZ].every((n) => Number.isFinite(n))) return null
  if (minX >= maxX || minZ >= maxZ) return null

  const rawMinY = (fields.minY ?? '').trim()
  const rawMaxY = (fields.maxY ?? '').trim()
  if (!rawMinY && !rawMaxY) {
    return { minX: round2(minX), maxX: round2(maxX), minZ: round2(minZ), maxZ: round2(maxZ) }
  }
  if (!rawMaxY) return null
  const minY = rawMinY ? Number(rawMinY) : 0
  const maxY = Number(rawMaxY)
  if (!Number.isFinite(minY) || !Number.isFinite(maxY) || minY >= maxY) return null
  return {
    minX: round2(minX),
    maxX: round2(maxX),
    minZ: round2(minZ),
    maxZ: round2(maxZ),
    minY: round2(minY),
    maxY: round2(maxY),
  }
}

export function effectiveAreaY(area: EditArea): { minY: number; maxY: number; bounded: boolean } {
  if (typeof area.minY === 'number' && typeof area.maxY === 'number' && area.maxY > area.minY) {
    return { minY: area.minY, maxY: area.maxY, bounded: true }
  }
  return { minY: 0, maxY: DEFAULT_UNBOUNDED_HEIGHT_M, bounded: false }
}

/** True when two areas share positive 3D interior volume (touching walls or stacked floors are allowed). */
export function areasOverlap(a: EditArea, b: EditArea): boolean {
  const horiz = a.minX < b.maxX && a.maxX > b.minX && a.minZ < b.maxZ && a.maxZ > b.minZ
  if (!horiz) return false
  const aVert = typeof a.minY === 'number' && typeof a.maxY === 'number'
  const bVert = typeof b.minY === 'number' && typeof b.maxY === 'number'
  if (aVert && bVert) {
    return a.minY! < b.maxY! && a.maxY! > b.minY!
  }
  return true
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
  if (typeof area.minY === 'number' && typeof area.maxY === 'number') {
    const h = round2(area.maxY - area.minY)
    const vol = round2(w * d * h)
    return `${w} × ${d} × ${h} m (${vol} m³)`
  }
  const sq = round2(w * d)
  return `${w} × ${d} m (${sq} m²)`
}

/** Nudges a single edge while keeping at least 1 m of width/depth/height. */
export function nudgeAreaEdge(
  area: EditArea,
  edge: 'minX' | 'maxX' | 'minZ' | 'maxZ' | 'minY' | 'maxY',
  delta: number,
  minSpan = 1,
): EditArea {
  const next = { ...area }
  if (edge === 'minY' || edge === 'maxY') {
    const curMin = typeof next.minY === 'number' ? next.minY : 0
    const curMax = typeof next.maxY === 'number' ? next.maxY : DEFAULT_UNBOUNDED_HEIGHT_M
    next.minY = curMin
    next.maxY = curMax
    next[edge] = round2(next[edge]! + delta)
    if (edge === 'minY' && next.minY > next.maxY - minSpan) next.minY = round2(next.maxY - minSpan)
    if (edge === 'maxY' && next.maxY < next.minY + minSpan) next.maxY = round2(next.minY + minSpan)
    return next
  }
  next[edge] = round2(next[edge] + delta)
  if (edge === 'minX' && next.minX > next.maxX - minSpan) next.minX = round2(next.maxX - minSpan)
  if (edge === 'maxX' && next.maxX < next.minX + minSpan) next.maxX = round2(next.minX + minSpan)
  if (edge === 'minZ' && next.minZ > next.maxZ - minSpan) next.minZ = round2(next.maxZ - minSpan)
  if (edge === 'maxZ' && next.maxZ < next.minZ + minSpan) next.maxZ = round2(next.minZ + minSpan)
  return next
}

/** Shifts an entire building volume by `(dx, dz, dy)` metres. */
export function shiftArea(area: EditArea, dx: number, dz: number, dy = 0): EditArea {
  const next: EditArea = {
    minX: round2(area.minX + dx),
    maxX: round2(area.maxX + dx),
    minZ: round2(area.minZ + dz),
    maxZ: round2(area.maxZ + dz),
  }
  if (typeof area.minY === 'number' && typeof area.maxY === 'number') {
    next.minY = round2(area.minY + dy)
    next.maxY = round2(area.maxY + dy)
  } else if (dy !== 0) {
    next.minY = round2(dy)
    next.maxY = round2(DEFAULT_UNBOUNDED_HEIGHT_M + dy)
  }
  return next
}

export interface Scene3DElementPreview {
  id: string
  elementId: string
  name: string
  type: 'model' | 'image' | 'video' | 'ad_space'
  modelSrc?: string
  position: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number }
  scale: { x: number; y: number; z: number }
  parentInstanceId: string | null
}

function numOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function vec3Or(v: unknown, fallback: { x: number; y: number; z: number }) {
  if (!v || typeof v !== 'object') return fallback
  const r = v as Record<string, unknown>
  return { x: numOr(r.x, fallback.x), y: numOr(r.y, fallback.y), z: numOr(r.z, fallback.z) }
}

/**
 * Extracts enabled 3D models & screens from a scene's active preset for rendering inside the
 * City Zoning 3D viewer so admins can inspect building models alongside editable rental boxes.
 */
export function extractScene3DPreviews(scene: {
  activePresetId?: string | null
  presets?: Array<{
    id: string
    elements?: Array<{
      id: string
      type: string
      name?: string | null
      enabled?: boolean
      properties?: Record<string, unknown> | null
      instances?: Array<{
        id: string
        enabled?: boolean
        parentInstanceId?: string | null
        position?: unknown
        rotation?: unknown
        scale?: unknown
      }>
    }>
  }>
} | null | undefined): Scene3DElementPreview[] {
  if (!scene?.presets?.length) return []
  const preset = scene.presets.find((p) => p.id === scene.activePresetId) ?? scene.presets[0]
  if (!preset?.elements?.length) return []

  const out: Scene3DElementPreview[] = []
  for (const el of preset.elements) {
    if (el.enabled === false) continue
    if (el.type !== 'model' && el.type !== 'image' && el.type !== 'video' && el.type !== 'ad_space') continue
    const props = el.properties ?? {}
    const modelSrc = typeof props.modelSrc === 'string' && props.modelSrc.trim() ? props.modelSrc.trim() : undefined
    if (el.type === 'model' && !modelSrc) continue

    for (const inst of el.instances ?? []) {
      if (inst.enabled === false) continue
      out.push({
        id: inst.id,
        elementId: el.id,
        name: el.name || el.type,
        type: el.type,
        modelSrc,
        position: vec3Or(inst.position, { x: 0, y: 0, z: 0 }),
        rotation: vec3Or(inst.rotation, { x: 0, y: 0, z: 0 }),
        scale: vec3Or(inst.scale, { x: 1, y: 1, z: 1 }),
        parentInstanceId: typeof inst.parentInstanceId === 'string' ? inst.parentInstanceId : null,
      })
    }
  }
  return out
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
