import { describe, expect, it } from 'vitest'
import {
  cityZoneLabel,
  formatHudAreaSummary,
  nextCityZone,
  normalizeHudCityBuilding,
  nudgeCityArea,
  setCornerFromPosition,
  zonePerimeterGeometry,
} from '../src/city-zones.js'

describe('in-world city zone helpers', () => {
  it('normalizes city building payloads and cycles zones cleanly', () => {
    const b = normalizeHudCityBuilding({
      id: 'b-1',
      name: 'Neon Club',
      zone: 'club',
      status: 'available',
      area: { minX: 0, maxX: 16, minZ: 4, maxZ: 20 },
      zoneRules: { allowAudio: true, allowVideo: true, allowModels: true, allowImages: true, maxItems: 80 },
    })
    expect(b).not.toBeNull()
    expect(cityZoneLabel(b!.zone)).toBe('Club')
    expect(nextCityZone('storefront')).toBe('music_venue')
    expect(nextCityZone('office')).toBe('storefront')
    expect(normalizeHudCityBuilding({ id: 'bad' })).toBeNull()
  })

  it('nudges bounds and snaps corners from admin avatar position with minimum 1m span', () => {
    const base = { minX: 0, maxX: 12, minZ: 0, maxZ: 12 }
    expect(nudgeCityArea(base, 'maxX', 1)).toEqual({ minX: 0, maxX: 13, minZ: 0, maxZ: 12 })
    expect(nudgeCityArea(base, 'minX', 20)).toEqual({ minX: 11, maxX: 12, minZ: 0, maxZ: 12 })

    expect(setCornerFromPosition(base, 'min', { x: 2.3, z: 3.8 })).toEqual({
      minX: 2.5,
      maxX: 12,
      minZ: 4,
      maxZ: 12,
    })
    // Setting min past max expands max to keep valid positive span
    expect(setCornerFromPosition(base, 'min', { x: 15.1, z: 14.9 })).toEqual({
      minX: 15,
      maxX: 16,
      minZ: 15,
      maxZ: 16,
    })
    expect(formatHudAreaSummary(base)).toBe('X 0..12 · Z 0..12 (12×12m)')
  })

  it('computes 12 wireframe perimeter bars using exact vertical bounds when minY/maxY are set', () => {
    const geom = zonePerimeterGeometry({ minX: 0, maxX: 16, minZ: 10, maxZ: 26 }, { baseY: 0.1, height: 4, thickness: 0.08 })
    expect(geom.bars).toHaveLength(12)
    expect(geom.labelPosition).toEqual({ x: 8, y: 4.75, z: 18 })

    const tall = zonePerimeterGeometry({ minX: 0, maxX: 16, minZ: 10, maxZ: 26, minY: 4, maxY: 12 })
    expect(tall.bars).toHaveLength(12)
    expect(tall.labelPosition).toEqual({ x: 8, y: 12.65, z: 18 })

    const nudged = nudgeCityArea({ minX: 0, maxX: 10, minZ: 0, maxZ: 10 }, 'maxY', 2)
    expect(nudged).toEqual({ minX: 0, maxX: 10, minZ: 0, maxZ: 10, minY: 0, maxY: 10 })
    expect(formatHudAreaSummary(nudged)).toBe('X 0..10 · Z 0..10 · Y 0..10m')
  })
})
