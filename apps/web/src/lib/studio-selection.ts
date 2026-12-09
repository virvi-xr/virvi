import {
  STUDIO_SELECTION_MAX_INDICES,
  STUDIO_VERTEX_EDIT_MAX_DELTA_METERS,
  computeSelectionGeometry,
  expandBlenderVerticesToBrowser,
  mapBrowserVerticesToBlender,
  validateStudioSelection,
  validateStudioVertexEdit,
  type StudioSelectionWearableCategory,
  type StudioVec3,
  type StudioVertexDelta,
  type StudioVertexEdit,
  type StudioVertexSelection,
} from '@virvixr/shared'

/**
 * Pure vertex selection and manual edit helpers for the Design Studio 3D clay editor (LIV-179 Phases 1 & 2).
 * Kept free of React and WebGL so every selection tool, seam-mapping, and undo/redo operation tests cleanly in Node.
 */

export type VertexSelectionTool = 'orbit' | 'click' | 'brush' | 'box' | 'move' | 'rotate' | 'scale'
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

// ── Phase 2: Manual vertex edit cumulative delta map, undo/redo history, and live buffer deformation ──

export type VertexDeltaMap = ReadonlyMap<number, StudioVec3>

export interface VertexEditHistory {
  past: VertexDeltaMap[]
  present: VertexDeltaMap
  future: VertexDeltaMap[]
}

export const MAX_VERTEX_UNDO_STEPS = 50

export function createVertexEditHistory(): VertexEditHistory {
  return { past: [], present: new Map(), future: [] }
}

const clampDelta = (v: number) =>
  Math.round(Math.max(-STUDIO_VERTEX_EDIT_MAX_DELTA_METERS, Math.min(STUDIO_VERTEX_EDIT_MAX_DELTA_METERS, v)) * 1e6) / 1e6

/** Merges incremental per-Blender-vertex deltas onto an existing cumulative delta map. */
export function mergeVertexDeltas(
  base: VertexDeltaMap,
  stepDeltas: readonly StudioVertexDelta[],
): Map<number, StudioVec3> {
  const next = new Map<number, StudioVec3>(base)
  for (const { index, delta } of stepDeltas) {
    const prev = next.get(index) ?? [0, 0, 0]
    const merged: StudioVec3 = [
      clampDelta(prev[0] + delta[0]),
      clampDelta(prev[1] + delta[1]),
      clampDelta(prev[2] + delta[2]),
    ]
    if (Math.hypot(merged[0], merged[1], merged[2]) < 1e-6) {
      next.delete(index)
    } else {
      next.set(index, merged)
    }
  }
  return next
}

export function pushVertexEditStep(
  history: VertexEditHistory,
  stepDeltas: readonly StudioVertexDelta[],
): VertexEditHistory {
  if (stepDeltas.length === 0) return history
  const nextPresent = mergeVertexDeltas(history.present, stepDeltas)
  const past = [...history.past, history.present].slice(-MAX_VERTEX_UNDO_STEPS)
  return { past, present: nextPresent, future: [] }
}

export function undoVertexEdit(history: VertexEditHistory): VertexEditHistory {
  if (history.past.length === 0) return history
  const previous = history.past[history.past.length - 1]
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future].slice(0, MAX_VERTEX_UNDO_STEPS),
  }
}

export function redoVertexEdit(history: VertexEditHistory): VertexEditHistory {
  if (history.future.length === 0) return history
  const next = history.future[0]
  return {
    past: [...history.past, history.present].slice(-MAX_VERTEX_UNDO_STEPS),
    present: next,
    future: history.future.slice(1),
  }
}

/**
 * Applies a cumulative Blender-vertex delta map onto rest-pose browser positions, moving every
 * UV-seam / hard-normal split copy of each Blender vertex by the exact same delta.
 */
export function applyDeltaMapToPositions(
  restPositions: Float32Array,
  blenderIndexAttr: ArrayLike<number>,
  deltas: VertexDeltaMap,
): Float32Array {
  const out = new Float32Array(restPositions)
  if (deltas.size === 0) return out
  const count = Math.min(Math.floor(restPositions.length / 3), blenderIndexAttr.length)
  for (let i = 0; i < count; i++) {
    const bIdx = Math.round(blenderIndexAttr[i])
    const d = deltas.get(bIdx)
    if (!d) continue
    out[i * 3] = restPositions[i * 3] + d[0]
    out[i * 3 + 1] = restPositions[i * 3 + 1] + d[1]
    out[i * 3 + 2] = restPositions[i * 3 + 2] + d[2]
  }
  return out
}

/** Converts cumulative manual vertex deltas into a validated `StudioVertexEdit` payload ready for the server. */
export function buildVertexEditPayload(params: {
  category: string
  bodyShape: 'male' | 'female'
  revision?: number
  object: string
  mirrorX?: boolean
  deltas: VertexDeltaMap
}): StudioVertexEdit | null {
  if (params.deltas.size === 0) return null
  const deltas: StudioVertexDelta[] = Array.from(params.deltas.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([index, delta]) => ({ index, delta }))
  const validated = validateStudioVertexEdit({
    category: params.category as StudioSelectionWearableCategory,
    bodyShape: params.bodyShape,
    ...(params.revision ? { revision: params.revision } : {}),
    object: params.object,
    ...(params.mirrorX !== undefined ? { mirrorX: params.mirrorX } : {}),
    deltas,
  })
  return validated.ok ? validated.value : null
}
