import {
  STUDIO_SELECTION_MAX_INDICES,
  computeSelectionGeometry,
  expandBlenderVerticesToBrowser,
  mapBrowserVerticesToBlender,
  validateStudioSelection,
  type StudioSelectionWearableCategory,
  type StudioVertexSelection,
} from '@virvixr/shared'

/**
 * Pure vertex selection helpers for the Design Studio 3D clay editor (LIV-179 Phase 1).
 * Kept free of React and WebGL so every selection tool and seam-mapping behavior tests cleanly in Node.
 */

export type VertexSelectionTool = 'orbit' | 'click' | 'brush' | 'box'
export type VertexSelectionMode = 'add' | 'remove' | 'replace'

export interface ScreenBox {
  x0: number
  y0: number
  x1: number
  y1: number
}

export interface ProjectedVertex {
  x: number
  y: number
  visible: boolean
}

/** Finds the single closest browser vertex to a 3D hit point, or -1 if positions is empty. */
export function findNearestVertex(
  positions: ArrayLike<number>,
  hitPoint: readonly [number, number, number],
  maxDistance = Infinity,
): number {
  const count = Math.floor(positions.length / 3)
  if (count <= 0) return -1
  const [hx, hy, hz] = hitPoint
  const maxDistSq = maxDistance * maxDistance
  let bestIdx = -1
  let bestDistSq = maxDistSq
  for (let i = 0; i < count; i++) {
    const dx = positions[i * 3] - hx
    const dy = positions[i * 3 + 1] - hy
    const dz = positions[i * 3 + 2] - hz
    const d2 = dx * dx + dy * dy + dz * dz
    if (bestIdx === -1 ? d2 <= maxDistSq : d2 < bestDistSq) {
      bestDistSq = d2
      bestIdx = i
    }
  }
  return bestIdx
}

/** Selects all browser vertices whose 3D position lies within `radius` of `center`. */
export function selectVerticesInBrush(
  positions: ArrayLike<number>,
  center: readonly [number, number, number],
  radius: number,
): number[] {
  if (!(radius > 0)) return []
  const count = Math.floor(positions.length / 3)
  const [cx, cy, cz] = center
  const rSq = radius * radius
  const hits: number[] = []
  for (let i = 0; i < count; i++) {
    const dx = positions[i * 3] - cx
    const dy = positions[i * 3 + 1] - cy
    const dz = positions[i * 3 + 2] - cz
    if (dx * dx + dy * dy + dz * dz <= rSq) hits.push(i)
  }
  return hits
}

/** Selects all visible projected vertices falling inside a 2D screen-space marquee rectangle. */
export function selectVerticesInBox(
  projected: readonly ProjectedVertex[],
  rect: ScreenBox,
): number[] {
  const minX = Math.min(rect.x0, rect.x1)
  const maxX = Math.max(rect.x0, rect.x1)
  const minY = Math.min(rect.y0, rect.y1)
  const maxY = Math.max(rect.y0, rect.y1)
  const hits: number[] = []
  for (let i = 0; i < projected.length; i++) {
    const p = projected[i]
    if (!p.visible) continue
    if (p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY) {
      hits.push(i)
    }
  }
  return hits
}

/**
 * Updates a canonical Blender vertex-index selection set from browser-side hits,
 * deduplicating across UV seams and split hard normals via `_BLENDER_VERTEX_INDEX`.
 */
export function applyVertexSelection(
  currentBlenderIndices: ReadonlySet<number>,
  hitBrowserVertices: Iterable<number>,
  blenderIndexAttr: ArrayLike<number>,
  mode: VertexSelectionMode,
): Set<number> {
  const mapped = mapBrowserVerticesToBlender(hitBrowserVertices, blenderIndexAttr)
  if (mode === 'replace') {
    return new Set(mapped.slice(0, STUDIO_SELECTION_MAX_INDICES))
  }
  const next = new Set(currentBlenderIndices)
  if (mode === 'remove') {
    for (const idx of mapped) next.delete(idx)
    return next
  }
  for (const idx of mapped) {
    if (next.size >= STUDIO_SELECTION_MAX_INDICES) break
    next.add(idx)
  }
  return next
}

/**
 * Converts the active Blender vertex-index selection into a validated `StudioVertexSelection`
 * payload (including seam-unbiased bounding box, centroid, and averaged surface normal).
 */
export function buildPromptSelection(params: {
  category: string
  bodyShape: 'male' | 'female'
  revision?: number
  object: string
  selectedBlenderIndices: ReadonlySet<number>
  positions: ArrayLike<number>
  normals?: ArrayLike<number>
  blenderIndexAttr: ArrayLike<number>
}): StudioVertexSelection | null {
  if (params.selectedBlenderIndices.size === 0) return null
  const blenderIndices = Array.from(params.selectedBlenderIndices).sort((a, b) => a - b)
  const browserIndices = expandBlenderVerticesToBrowser(blenderIndices, params.blenderIndexAttr)
  const geo = computeSelectionGeometry(params.positions, browserIndices, {
    normals: params.normals,
    blenderIndexAttr: params.blenderIndexAttr,
  })
  const validated = validateStudioSelection({
    category: params.category as StudioSelectionWearableCategory,
    bodyShape: params.bodyShape,
    ...(params.revision ? { revision: params.revision } : {}),
    object: params.object,
    blenderIndices,
    ...(geo ? { bounds: geo.bounds, centroid: geo.centroid, ...(geo.normal ? { normal: geo.normal } : {}) } : {}),
  })
  return validated.ok ? validated.value : null
}
