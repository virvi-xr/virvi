import { MAX_PLOT_SIDE, parseParcel, plotParcels, type Plot } from '@virvixr/shared'

export const MAX_PARCEL_COUNT = MAX_PLOT_SIDE * MAX_PLOT_SIDE
export const PARCEL_COORD_LIMIT = 150

export const PLOT_PRESETS: ReadonlyArray<{ label: string; width: number; depth: number }> = [
  { label: '1 × 1', width: 1, depth: 1 },
  { label: '2 × 2', width: 2, depth: 2 },
  { label: '3 × 3', width: 3, depth: 3 },
  { label: '4 × 4', width: 4, depth: 4 },
]

/** Builds a rectangular plot's parcels starting at (baseX, baseY). Returns null if out of Decentraland bounds. */
export function buildRectParcels(baseX: number, baseY: number, width: number, depth: number): { base: string; parcels: string[]; plot: Plot } | null {
  if (!Number.isInteger(baseX) || !Number.isInteger(baseY) || !Number.isInteger(width) || !Number.isInteger(depth)) return null
  if (width < 1 || width > MAX_PLOT_SIDE || depth < 1 || depth > MAX_PLOT_SIDE) return null
  if (Math.abs(baseX) > PARCEL_COORD_LIMIT || Math.abs(baseY) > PARCEL_COORD_LIMIT) return null
  if (Math.abs(baseX + width - 1) > PARCEL_COORD_LIMIT || Math.abs(baseY + depth - 1) > PARCEL_COORD_LIMIT) return null
  const plot: Plot = { width, depth, base: { x: baseX, y: baseY } }
  const parcels = plotParcels(plot)
  return { base: parcels[0], parcels, plot }
}

/**
 * Parses a user-entered Genesis City parcel list such as `"10,-20"`, `"0,0; 0,1"`, `"0,0 0,1"`, or one parcel per line.
 * Tolerates spaces around commas (e.g. `"10, -20"`). Deduplicates while keeping the first parcel as base.
 */
export function parseParcelList(raw: string): { parcels: string[]; base: string | null; error: string | null } {
  const trimmed = raw.trim()
  if (!trimmed) return { parcels: [], base: null, error: 'Enter at least one parcel coordinate (for example 10,-20).' }

  // Normalize spaces around the comma inside a coordinate pair: "10, -20" -> "10,-20"
  const normalized = trimmed.replace(/(-?\d+)\s*,\s*(-?\d+)/g, '$1,$2')
  const tokens = normalized.split(/[;\s]+/).map((t) => t.trim()).filter(Boolean)
  if (!tokens.length) return { parcels: [], base: null, error: 'Enter at least one parcel coordinate (for example 10,-20).' }

  const seen = new Set<string>()
  const parcels: string[] = []
  for (const token of tokens) {
    const pt = parseParcel(token)
    if (!pt || Math.abs(pt.x) > PARCEL_COORD_LIMIT || Math.abs(pt.y) > PARCEL_COORD_LIMIT) {
      return { parcels: [], base: null, error: `"${token}" is not a valid parcel coordinate. Use x,y between -150 and 150.` }
    }
    const coord = `${pt.x},${pt.y}`
    if (!seen.has(coord)) {
      seen.add(coord)
      parcels.push(coord)
    }
  }
  if (parcels.length > MAX_PARCEL_COUNT) {
    return { parcels: [], base: null, error: `A single scene can cover at most ${MAX_PARCEL_COUNT} parcels.` }
  }
  return { parcels, base: parcels[0], error: null }
}
