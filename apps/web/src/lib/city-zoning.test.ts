import { describe, expect, it } from 'vitest'
import {
  areasOverlap,
  computeCityMapProjection,
  findOverlappingBuildings,
  formatAreaDimensions,
  nudgeAreaEdge,
  parseDraftArea,
  shiftArea,
} from './city-zoning'

describe('city-zoning helpers', () => {
  it('parses valid draft areas and rejects inverted or non-numeric bounds', () => {
    expect(parseDraftArea({ minX: '0', maxX: '12.5', minZ: '-4', maxZ: '8' })).toEqual({
      minX: 0,
      maxX: 12.5,
      minZ: -4,
      maxZ: 8,
    })
    expect(parseDraftArea({ minX: '12', maxX: '12', minZ: '0', maxZ: '8' })).toBeNull()
    expect(parseDraftArea({ minX: '14', maxX: '10', minZ: '0', maxZ: '8' })).toBeNull()
    expect(parseDraftArea({ minX: 'abc', maxX: '10', minZ: '0', maxZ: '8' })).toBeNull()
  })

  it('detects strictly overlapping areas while allowing touching borders', () => {
    const a = { minX: 0, maxX: 16, minZ: 0, maxZ: 16 }
    const touching = { minX: 16, maxX: 32, minZ: 0, maxZ: 16 }
    const overlapping = { minX: 12, maxX: 24, minZ: 4, maxZ: 12 }

    expect(areasOverlap(a, touching)).toBe(false)
    expect(areasOverlap(a, overlapping)).toBe(true)

    const hits = findOverlappingBuildings(
      overlapping,
      [
        { id: 'b1', name: 'Plaza Shop', area: a },
        { id: 'b2', name: 'East Stage', area: touching },
      ],
      'b2',
    )
    expect(hits).toEqual([{ id: 'b1', name: 'Plaza Shop' }])
  })

  it('nudges edges safely and shifts entire footprints', () => {
    const base = { minX: 0, maxX: 10, minZ: 0, maxZ: 10 }
    expect(nudgeAreaEdge(base, 'maxX', 2)).toEqual({ minX: 0, maxX: 12, minZ: 0, maxZ: 10 })
    expect(nudgeAreaEdge(base, 'minX', 15)).toEqual({ minX: 9, maxX: 10, minZ: 0, maxZ: 10 })
    expect(shiftArea(base, 4, -2)).toEqual({ minX: 4, maxX: 14, minZ: -2, maxZ: 8 })
    expect(formatAreaDimensions(base)).toBe('10 × 10 m (100 m²)')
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

    // Squares stay square and +Z is higher (smaller SVG y)
    expect(Math.abs(southWest.width - southWest.height)).toBeLessThan(0.01)
    expect(northEast.x).toBeGreaterThan(southWest.x)
    expect(northEast.y).toBeLessThan(southWest.y)
    expect(proj.gridStep).toBe(8)
  })
})
