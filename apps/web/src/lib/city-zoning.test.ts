import { describe, expect, it } from 'vitest'
import {
  areasOverlap,
  computeCityMapProjection,
  effectiveAreaY,
  extractScene3DPreviews,
  findOverlappingBuildings,
  formatAreaDimensions,
  nudgeAreaEdge,
  parseDraftArea,
  shiftArea,
} from './city-zoning'

describe('city-zoning helpers', () => {
  it('parses valid draft areas with optional vertical bounds and rejects invalid bounds', () => {
    expect(parseDraftArea({ minX: '0', maxX: '12.5', minZ: '-4', maxZ: '8' })).toEqual({
      minX: 0,
      maxX: 12.5,
      minZ: -4,
      maxZ: 8,
    })
    expect(parseDraftArea({ minX: '0', maxX: '12', minZ: '0', maxZ: '12', minY: '2', maxY: '8' })).toEqual({
      minX: 0,
      maxX: 12,
      minZ: 0,
      maxZ: 12,
      minY: 2,
      maxY: 8,
    })
    // Max Y alone defaults floor elevation to 0
    expect(parseDraftArea({ minX: '0', maxX: '12', minZ: '0', maxZ: '12', minY: '', maxY: '6' })).toEqual({
      minX: 0,
      maxX: 12,
      minZ: 0,
      maxZ: 12,
      minY: 0,
      maxY: 6,
    })
    expect(parseDraftArea({ minX: '0', maxX: '12', minZ: '0', maxZ: '12', minY: '8', maxY: '4' })).toBeNull()
    expect(parseDraftArea({ minX: '0', maxX: '12', minZ: '0', maxZ: '12', minY: '2', maxY: '' })).toBeNull()
    expect(parseDraftArea({ minX: '12', maxX: '12', minZ: '0', maxZ: '8' })).toBeNull()
    expect(parseDraftArea({ minX: 'abc', maxX: '10', minZ: '0', maxZ: '8' })).toBeNull()
  })

  it('detects 3D overlapping volumes while allowing touching walls and stacked floors', () => {
    const floor1 = { minX: 0, maxX: 16, minZ: 0, maxZ: 16, minY: 0, maxY: 5 }
    const floor2 = { minX: 0, maxX: 16, minZ: 0, maxZ: 16, minY: 5, maxY: 10 }
    const touching = { minX: 16, maxX: 32, minZ: 0, maxZ: 16, minY: 0, maxY: 5 }
    const overlapping = { minX: 12, maxX: 24, minZ: 4, maxZ: 12, minY: 2, maxY: 7 }

    expect(areasOverlap(floor1, floor2)).toBe(false)
    expect(areasOverlap(floor1, touching)).toBe(false)
    expect(areasOverlap(floor1, overlapping)).toBe(true)
    expect(areasOverlap(floor2, overlapping)).toBe(true)

    const hits = findOverlappingBuildings(
      overlapping,
      [
        { id: 'b1', name: 'Ground Shop', area: floor1 },
        { id: 'b2', name: 'East Stage', area: touching },
      ],
      'b2',
    )
    expect(hits).toEqual([{ id: 'b1', name: 'Ground Shop' }])
  })

  it('nudges horizontal/vertical edges safely, shifts volumes, and formats 2D vs 3D dimensions', () => {
    const base = { minX: 0, maxX: 10, minZ: 0, maxZ: 10 }
    expect(nudgeAreaEdge(base, 'maxX', 2)).toEqual({ minX: 0, maxX: 12, minZ: 0, maxZ: 10 })
    expect(nudgeAreaEdge(base, 'minX', 15)).toEqual({ minX: 9, maxX: 10, minZ: 0, maxZ: 10 })
    expect(nudgeAreaEdge(base, 'maxY', 2)).toEqual({ minX: 0, maxX: 10, minZ: 0, maxZ: 10, minY: 0, maxY: 10 })
    expect(shiftArea({ ...base, minY: 0, maxY: 6 }, 4, -2, 3)).toEqual({
      minX: 4,
      maxX: 14,
      minZ: -2,
      maxZ: 8,
      minY: 3,
      maxY: 9,
    })
    expect(formatAreaDimensions(base)).toBe('10 × 10 m (100 m²)')
    expect(formatAreaDimensions({ ...base, minY: 0, maxY: 6 })).toBe('10 × 10 × 6 m (600 m³)')
    expect(effectiveAreaY(base)).toEqual({ minY: 0, maxY: 8, bounded: false })
    expect(effectiveAreaY({ ...base, minY: 4, maxY: 9 })).toEqual({ minY: 4, maxY: 9, bounded: true })
  })

  it('extracts enabled 3D models and screens from the active scene preset', () => {
    const items = extractScene3DPreviews({
      activePresetId: 'p2',
      presets: [
        { id: 'p1', elements: [] },
        {
          id: 'p2',
          elements: [
            {
              id: 'e1',
              type: 'model',
              name: 'Main Tower',
              enabled: true,
              properties: { modelSrc: 'https://cdn.example/tower.glb' },
              instances: [{ id: 'i1', enabled: true, position: { x: 8, y: 0, z: 8 }, rotation: { x: 0, y: 90, z: 0 }, scale: { x: 1, y: 1, z: 1 } }],
            },
            {
              id: 'e2',
              type: 'model',
              name: 'Hidden Model',
              enabled: false,
              properties: { modelSrc: 'https://cdn.example/off.glb' },
              instances: [{ id: 'i2', enabled: true }],
            },
            {
              id: 'e3',
              type: 'sound',
              name: 'Audio',
              enabled: true,
              properties: { audioSrc: 'https://cdn.example/song.mp3' },
              instances: [{ id: 'i3', enabled: true }],
            },
          ],
        },
      ],
    })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ id: 'i1', name: 'Main Tower', type: 'model', modelSrc: 'https://cdn.example/tower.glb' })
  })

  it('projects areas into an aspect-preserving top-down SVG map (+X right, +Z up)', () => {
    const proj = computeCityMapProjection(
      [
        { minX: 0, maxX: 16, minZ: 0, maxZ: 16 },
        { minX: 16, maxX: 32, minZ: 16, maxZ: 32 },
      ],
      400,
      260,
    )
    const southWest = proj.rectOf({ minX: 0, maxX: 16, minZ: 0, maxZ: 16 })
    const northEast = proj.rectOf({ minX: 16, maxX: 32, minZ: 16, maxZ: 32 })

    expect(Math.abs(southWest.width - southWest.height)).toBeLessThan(0.01)
    expect(northEast.x).toBeGreaterThan(southWest.x)
    expect(northEast.y).toBeLessThan(southWest.y)
    expect(proj.gridStep).toBe(8)
  })
})
