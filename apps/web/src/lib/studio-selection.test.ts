import { describe, expect, it } from 'vitest'
import {
  applyDeltaMapToPositions,
  applyVertexSelection,
  buildPromptSelection,
  buildVertexEditPayload,
  createVertexEditHistory,
  findNearestVertex,
  pushVertexEditStep,
  redoVertexEdit,
  selectVerticesInBox,
  selectVerticesInBrush,
  undoVertexEdit,
} from './studio-selection'

describe('studio-selection (LIV-179 Phase 1B browser vertex selection logic)', () => {
  // 4 browser vertices where v1 and v3 are UV-seam / hard-normal copies of Blender vertex 1
  const positions = new Float32Array([
    0, 0, 0, // browser 0 -> blender 0
    1, 0, 0, // browser 1 -> blender 1 (copy A)
    0, 1, 0, // browser 2 -> blender 2
    1, 0, 0, // browser 3 -> blender 1 (copy B)
  ])
  const normals = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
    0, 1, 0,
  ])
  const blenderAttr = new Float32Array([0, 1, 2, 1])

  it('picks nearest vertex and brush neighborhood cleanly', () => {
    expect(findNearestVertex(positions, [0.95, 0.05, 0])).toBe(1)
    expect(findNearestVertex(positions, [5, 5, 5], 0.5)).toBe(-1)
    expect(selectVerticesInBrush(positions, [1, 0, 0], 0.25)).toEqual([1, 3])
    expect(selectVerticesInBrush(positions, [0, 0, 0], 0)).toEqual([])
  })

  it('selects visible projected vertices inside a 2D marquee box regardless of drag direction', () => {
    const projected = [
      { x: 10, y: 10, visible: true },
      { x: 50, y: 50, visible: true },
      { x: 55, y: 55, visible: false }, // behind camera
      { x: 90, y: 90, visible: true },
    ]
    // Dragged bottom-right to top-left
    expect(selectVerticesInBox(projected, { x0: 70, y0: 70, x1: 20, y1: 20 })).toEqual([1])
  })

  it('applies add, remove, and replace modes with seam deduplication', () => {
    const s1 = applyVertexSelection(new Set(), [0, 3], blenderAttr, 'add')
    expect([...s1].sort((a, b) => a - b)).toEqual([0, 1])

    // Removing browser vertex 1 (copy A) removes canonical Blender vertex 1 cleanly
    const s2 = applyVertexSelection(s1, [1], blenderAttr, 'remove')
    expect([...s2]).toEqual([0])

    const s3 = applyVertexSelection(s2, [2, 3], blenderAttr, 'replace')
    expect([...s3].sort((a, b) => a - b)).toEqual([1, 2])
  })

  it('builds a validated StudioVertexSelection with seam-unbiased centroid and unit normal', () => {
    const sel = buildPromptSelection({
      category: 'hat',
      bodyShape: 'male',
      revision: 3,
      object: 'Cap_Brim',
      selectedBlenderIndices: new Set([0, 1]),
      positions,
      normals,
      blenderIndexAttr: blenderAttr,
    })
    expect(sel).not.toBeNull()
    expect(sel!.blenderIndices).toEqual([0, 1])
    // Unbiased centroid between (0,0,0) and (1,0,0) is (0.5, 0, 0), not (2/3, 0, 0)
    expect(sel!.centroid).toEqual([0.5, 0, 0])
    expect(sel!.bounds).toEqual({ min: [0, 0, 0], max: [1, 0, 0] })
    expect(sel!.normal).toBeDefined()

    expect(buildPromptSelection({
      category: 'hat',
      bodyShape: 'male',
      object: 'Cap_Brim',
      selectedBlenderIndices: new Set(),
      positions,
      blenderIndexAttr: blenderAttr,
    })).toBeNull()
  })

  it('tracks manual vertex edit deltas with undo/redo, seam-aligned deformation, and validated payload', () => {
    let h = createVertexEditHistory()
    h = pushVertexEditStep(h, [{ index: 1, delta: [0, 0.1, 0] }])
    h = pushVertexEditStep(h, [{ index: 1, delta: [0, 0.05, 0.2] }])
    expect(h.present.get(1)).toEqual([0, 0.15, 0.2])

    // Both seam copies (browser 1 and browser 3) deform identically
    const deformed = applyDeltaMapToPositions(positions, blenderAttr, h.present)
    expect(deformed[3]).toBeCloseTo(1, 5)
    expect(deformed[4]).toBeCloseTo(0.15, 5)
    expect(deformed[5]).toBeCloseTo(0.2, 5)
    expect(deformed[9]).toBeCloseTo(1, 5)
    expect(deformed[10]).toBeCloseTo(0.15, 5)
    expect(deformed[11]).toBeCloseTo(0.2, 5)

    // Undo and redo restore exact snapshots
    h = undoVertexEdit(h)
    expect(h.present.get(1)).toEqual([0, 0.1, 0])
    h = redoVertexEdit(h)
    expect(h.present.get(1)).toEqual([0, 0.15, 0.2])

    // Builds valid server payload
    const payload = buildVertexEditPayload({
      category: 'hat',
      bodyShape: 'male',
      revision: 2,
      object: 'Cap_Brim',
      mirrorX: true,
      deltas: h.present,
    })
    expect(payload).toEqual({
      category: 'hat',
      bodyShape: 'male',
      revision: 2,
      object: 'Cap_Brim',
      mirrorX: true,
      deltas: [{ index: 1, delta: [0, 0.15, 0.2] }],
    })
  })
})
