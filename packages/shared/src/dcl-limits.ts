/**
 * Decentraland land geometry and per-parcel scene budget. A plot is a
 * rectangle of whole parcels; the server and web both derive limits from here.
 */

/** Edge length of one parcel in metres. */
export const DCL_PARCEL_M = 16
/** Largest single file a Decentraland scene deployment accepts. */
export const DCL_MAX_FILE_BYTES = 52_428_800
/** Decentraland's entity limit per parcel. */
export const DCL_ENTITIES_PER_PARCEL = 200
/**
 * Entities the runtime itself needs on top of the scene's own. Frames around images and video screens (LIV-129) are
 * made by the runtime too, but per framed copy: count them with `frameEntitiesIn` (frames.ts).
 */
export const RUNTIME_ENTITY_RESERVE = 20
/** Longest side of a plot, in parcels (20×20 = 400 parcels, 320 m × 320 m). */
export const MAX_PLOT_SIDE = 20

const BASE_LIMIT = 150

export interface Plot {
  width: number
  depth: number
  base: { x: number; y: number }
}

export interface PlotResizeDelta {
  /** Rows added (+) or removed (-) on the North (+Z / +Y) side. */
  north: number
  /** Rows added (+) or removed (-) on the South (-Z / -Y) side. */
  south: number
  /** Columns added (+) or removed (-) on the East (+X) side. */
  east: number
  /** Columns added (+) or removed (-) on the West (-X) side. */
  west: number
}

export interface PlotBounds {
  minX: number
  maxX: number
  minY: number
  maxY: number
  width: number
  depth: number
  base: { x: number; y: number }
  isRectangle: boolean
}

export interface PlotResizePlan {
  before: PlotBounds
  after: PlotBounds
  delta: PlotResizeDelta
  /** New base parcel `"x,y"`. */
  base: string
  /** New full list of `"x,y"` parcels. */
  parcels: string[]
  /** Scene-local metre offset to apply to root instances, zoned buildings, edit areas, and spawn. */
  shiftM: { x: number; z: number }
  /** Parcels newly added compared to the previous parcel set. */
  addedParcels: string[]
  /** Parcels removed compared to the previous parcel set. */
  removedParcels: string[]
}

export type PlotResizeErrorCode = 'invalid_plot' | 'no_change' | 'too_small' | 'too_large' | 'out_of_bounds'

export type PlotResizeResult =
  | { ok: true; plan: PlotResizePlan }
  | { ok: false; code: PlotResizeErrorCode; message: string }

/** Every parcel of the plot as `"x,y"`, row-major from `base`. */
export function plotParcels(plot: Plot): string[] {
  const out: string[] = []
  for (let dy = 0; dy < plot.depth; dy++)
    for (let dx = 0; dx < plot.width; dx++) out.push(`${plot.base.x + dx},${plot.base.y + dy}`)
  return out
}

/** Parses an `"x,y"` parcel string; null when it is not two integers. */
export function parseParcel(p: string): { x: number; y: number } | null {
  const m = /^(-?\d+),(-?\d+)$/.exec(p)
  if (!m) return null
  return { x: Number(m[1]), y: Number(m[2]) }
}

/** Scene budget for a deployment covering `parcelCount` parcels. */
export function dclBudget(parcelCount: number): {
  triangles: number
  entities: number
  files: number
  maxFileBytes: number
} {
  return {
    triangles: parcelCount * 10_000,
    entities: parcelCount * DCL_ENTITIES_PER_PARCEL - RUNTIME_ENTITY_RESERVE,
    files: parcelCount * 200,
    maxFileBytes: DCL_MAX_FILE_BYTES,
  }
}

/** Plot footprint in metres along x and z. */
export function plotSizeM(plot: Plot): { x: number; z: number } {
  return { x: plot.width * DCL_PARCEL_M, z: plot.depth * DCL_PARCEL_M }
}

/** True when `plot` is a whole-parcel rectangle within the size and base limits. */
export function validPlot(plot: unknown): plot is Plot {
  if (!plot || typeof plot !== 'object') return false
  const p = plot as Partial<Plot>
  const side = (n: unknown) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= MAX_PLOT_SIDE
  const coord = (n: unknown) => Number.isInteger(n) && Math.abs(n as number) <= BASE_LIMIT
  return (
    side(p.width) &&
    side(p.depth) &&
    !!p.base &&
    typeof p.base === 'object' &&
    coord(p.base.x) &&
    coord(p.base.y)
  )
}

/** Bounding box and base parcel for an array of `"x,y"` parcel strings, or null when empty/invalid. */
export function plotBounds(parcels: readonly string[], base?: string | null): PlotBounds | null {
  if (!Array.isArray(parcels) || parcels.length === 0) return null
  const seen = new Set<string>()
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const raw of parcels) {
    const pt = parseParcel(raw.trim())
    if (!pt) return null
    const key = `${pt.x},${pt.y}`
    if (!seen.has(key)) {
      seen.add(key)
      if (pt.x < minX) minX = pt.x
      if (pt.x > maxX) maxX = pt.x
      if (pt.y < minY) minY = pt.y
      if (pt.y > maxY) maxY = pt.y
    }
  }
  if (seen.size === 0) return null
  const parsedBase = typeof base === 'string' ? parseParcel(base.trim()) : null
  const basePt = parsedBase && seen.has(`${parsedBase.x},${parsedBase.y}`) ? parsedBase : { x: minX, y: minY }
  const width = maxX - minX + 1
  const depth = maxY - minY + 1
  return { minX, maxX, minY, maxY, width, depth, base: basePt, isRectangle: seen.size === width * depth }
}

/**
 * Computes a directional plot resize (expand or shrink on North/South/East/West edges) and the exact scene-local
 * metre shift `(shiftM.x, shiftM.z)` needed to keep existing content aligned:
 * - For Worlds (`kind: 'world'`), the SW origin parcel stays at `(minX, minY)` (e.g. `0,0`) while West/South expansion
 *   shifts existing content by `(+west * 16 m, +south * 16 m)` so the new rows appear on the West/South edges.
 * - For Genesis City parcels (`kind: 'parcels'`), physical parcel coordinates expand/shrink in each direction
 *   (`newMinX = minX - west`, `newMinY = minY - south`) and content shifts by the same metre delta so objects remain
 *   in their exact real-world Genesis City positions.
 */
export function computePlotResize(
  currentParcels: readonly string[],
  currentBase: string | null | undefined,
  rawDelta: Partial<PlotResizeDelta>,
  opts: { kind: 'world' | 'parcels' },
): PlotResizeResult {
  const north = rawDelta.north ?? 0
  const south = rawDelta.south ?? 0
  const east = rawDelta.east ?? 0
  const west = rawDelta.west ?? 0
  if (!Number.isInteger(north) || !Number.isInteger(south) || !Number.isInteger(east) || !Number.isInteger(west)) {
    return { ok: false, code: 'invalid_plot', message: 'Directional adjustments must be whole numbers of parcels.' }
  }
  if (north === 0 && south === 0 && east === 0 && west === 0) {
    return { ok: false, code: 'no_change', message: 'Choose at least one direction to expand or shrink.' }
  }
  const before = plotBounds(currentParcels, currentBase)
  if (!before) {
    return { ok: false, code: 'invalid_plot', message: 'Current plot has no valid parcels.' }
  }
  const newWidth = before.width + east + west
  const newDepth = before.depth + north + south
  if (newWidth < 1 || newDepth < 1) {
    return { ok: false, code: 'too_small', message: 'A plot must stay at least 1×1 parcel.' }
  }
  if (newWidth > MAX_PLOT_SIDE || newDepth > MAX_PLOT_SIDE) {
    return {
      ok: false,
      code: 'too_large',
      message: `Each side can be at most ${MAX_PLOT_SIDE} parcels (${MAX_PLOT_SIDE * DCL_PARCEL_M} m).`,
    }
  }
  const newMinX = opts.kind === 'parcels' ? before.minX - west : before.minX
  const newMinY = opts.kind === 'parcels' ? before.minY - south : before.minY
  const newMaxX = newMinX + newWidth - 1
  const newMaxY = newMinY + newDepth - 1
  if (
    Math.abs(newMinX) > BASE_LIMIT ||
    Math.abs(newMaxX) > BASE_LIMIT ||
    Math.abs(newMinY) > BASE_LIMIT ||
    Math.abs(newMaxY) > BASE_LIMIT
  ) {
    return { ok: false, code: 'out_of_bounds', message: `Parcels must stay between -${BASE_LIMIT} and ${BASE_LIMIT}.` }
  }
  const newBase = { x: newMinX, y: newMinY }
  const parcels = plotParcels({ width: newWidth, depth: newDepth, base: newBase })
  const shiftX = (west + (before.base.x - before.minX)) * DCL_PARCEL_M
  const shiftZ = (south + (before.base.y - before.minY)) * DCL_PARCEL_M
  const oldSet = new Set(
    currentParcels
      .map((p) => parseParcel(p.trim()))
      .filter((pt): pt is { x: number; y: number } => !!pt)
      .map((pt) => `${pt.x},${pt.y}`),
  )
  const newSet = new Set(parcels)
  const addedParcels = parcels.filter((p) => !oldSet.has(p))
  const removedParcels = [...oldSet].filter((p) => !newSet.has(p))
  return {
    ok: true,
    plan: {
      before,
      after: {
        minX: newMinX,
        maxX: newMaxX,
        minY: newMinY,
        maxY: newMaxY,
        width: newWidth,
        depth: newDepth,
        base: newBase,
        isRectangle: true,
      },
      delta: { north, south, east, west },
      base: `${newBase.x},${newBase.y}`,
      parcels,
      shiftM: { x: shiftX === 0 ? 0 : shiftX, z: shiftZ === 0 ? 0 : shiftZ },
      addedParcels,
      removedParcels,
    },
  }
}
