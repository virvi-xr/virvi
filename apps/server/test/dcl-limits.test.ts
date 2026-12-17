import { describe, it, expect } from 'vitest'
import { computePlotResize, MAX_PLOT_SIDE, plotBounds, plotParcels, parseParcel, dclBudget, validPlot } from '@virvixr/shared'
import { shiftArea, shiftPosition } from '../src/scenes/shift-layout.js'

describe('Decentraland plot geometry and budget', () => {
  it('plotParcels lists every parcel from the base', () => {
    expect(plotParcels({ width: 2, depth: 2, base: { x: 0, y: 0 } })).toEqual(['0,0', '1,0', '0,1', '1,1'])
    expect(plotParcels({ width: 1, depth: 1, base: { x: -3, y: 5 } })).toEqual(['-3,5'])
  })
  it('dclBudget scales per parcel and reserves runtime entities', () => {
    expect(dclBudget(4)).toEqual({ triangles: 40_000, entities: 780, files: 800, maxFileBytes: 52_428_800 })
  })
  it('validPlot refuses fractional, zero and oversized plots', () => {
    expect(validPlot({ width: 3, depth: 3, base: { x: 0, y: 0 } })).toBe(true)
    expect(validPlot({ width: MAX_PLOT_SIDE, depth: MAX_PLOT_SIDE, base: { x: 0, y: 0 } })).toBe(true)
    for (const p of [{ width: 0, depth: 1 }, { width: 1.5, depth: 1 }, { width: MAX_PLOT_SIDE + 1, depth: 1 }, null, 'x'])
      expect(validPlot(p && typeof p === 'object' ? { ...p, base: { x: 0, y: 0 } } : p)).toBe(false)
  })
  it('parseParcel', () => {
    expect(parseParcel('-3,5')).toEqual({ x: -3, y: 5 })
    expect(parseParcel('a,b')).toBeNull()
  })

  describe('computePlotResize', () => {
    const plot2x2 = plotParcels({ width: 2, depth: 2, base: { x: 0, y: 0 } })
    const plot10x10 = plotParcels({ width: 10, depth: 10, base: { x: 0, y: 0 } })

    it('expands a World East without shifting existing content', () => {
      const res = computePlotResize(plot2x2, '0,0', { east: 1 }, { kind: 'world' })
      expect(res.ok).toBe(true)
      if (!res.ok) return
      expect(res.plan.base).toBe('0,0')
      expect(res.plan.after.width).toBe(3)
      expect(res.plan.after.depth).toBe(2)
      expect(res.plan.shiftM).toEqual({ x: 0, z: 0 })
      expect(res.plan.addedParcels).toEqual(['2,0', '2,1'])
      expect(res.plan.removedParcels).toEqual([])
    })

    it('expands a World West and shifts content +16m East', () => {
      const res = computePlotResize(plot2x2, '0,0', { west: 1 }, { kind: 'world' })
      expect(res.ok).toBe(true)
      if (!res.ok) return
      expect(res.plan.base).toBe('0,0')
      expect(res.plan.after.width).toBe(3)
      expect(res.plan.after.depth).toBe(2)
      expect(res.plan.shiftM).toEqual({ x: 16, z: 0 })
    })

    it('expands a World East and West keeping content horizontally centered', () => {
      const res = computePlotResize(plot2x2, '0,0', { east: 1, west: 1 }, { kind: 'world' })
      expect(res.ok).toBe(true)
      if (!res.ok) return
      expect(res.plan.after.width).toBe(4)
      expect(res.plan.after.depth).toBe(2)
      expect(res.plan.shiftM).toEqual({ x: 16, z: 0 })
    })

    it('expands a World West and South shifting content +16m East and +16m North', () => {
      const res = computePlotResize(plot2x2, '0,0', { west: 1, south: 1 }, { kind: 'world' })
      expect(res.ok).toBe(true)
      if (!res.ok) return
      expect(res.plan.after.width).toBe(3)
      expect(res.plan.after.depth).toBe(3)
      expect(res.plan.shiftM).toEqual({ x: 16, z: 16 })
    })

    it('expands a 10x10 World outwards on all sides to 12x12 keeping center aligned', () => {
      const res = computePlotResize(plot10x10, '0,0', { north: 1, south: 1, east: 1, west: 1 }, { kind: 'world' })
      expect(res.ok).toBe(true)
      if (!res.ok) return
      expect(res.plan.base).toBe('0,0')
      expect(res.plan.after.width).toBe(12)
      expect(res.plan.after.depth).toBe(12)
      expect(res.plan.parcels).toHaveLength(144)
      expect(res.plan.addedParcels).toHaveLength(44)
      expect(res.plan.removedParcels).toHaveLength(0)
      expect(res.plan.shiftM).toEqual({ x: 16, z: 16 })
    })

    it('shrinks a World West without adding any parcels', () => {
      const res = computePlotResize(plot2x2, '0,0', { west: -1 }, { kind: 'world' })
      expect(res.ok).toBe(true)
      if (!res.ok) return
      expect(res.plan.after.width).toBe(1)
      expect(res.plan.after.depth).toBe(2)
      expect(res.plan.shiftM).toEqual({ x: -16, z: 0 })
      expect(res.plan.addedParcels).toEqual([])
      expect(res.plan.removedParcels).toEqual(['1,0', '1,1'])
    })

    it('expands Genesis City parcels West and South by shifting physical base coordinates', () => {
      const land = plotParcels({ width: 2, depth: 2, base: { x: 10, y: -20 } })
      const res = computePlotResize(land, '10,-20', { west: 1, south: 1 }, { kind: 'parcels' })
      expect(res.ok).toBe(true)
      if (!res.ok) return
      expect(res.plan.base).toBe('9,-21')
      expect(res.plan.after.width).toBe(3)
      expect(res.plan.after.depth).toBe(3)
      expect(res.plan.shiftM).toEqual({ x: 16, z: 16 })
      expect(res.plan.addedParcels).toEqual(['9,-21', '10,-21', '11,-21', '9,-20', '9,-19'])
    })

    it('rejects no-op, too-small, oversized, and out-of-bounds resizes', () => {
      expect(computePlotResize(plot2x2, '0,0', {}, { kind: 'world' })).toMatchObject({ ok: false, code: 'no_change' })
      expect(computePlotResize(plot2x2, '0,0', { west: -2 }, { kind: 'world' })).toMatchObject({ ok: false, code: 'too_small' })
      expect(computePlotResize(plot10x10, '0,0', { east: 11 }, { kind: 'world' })).toMatchObject({ ok: false, code: 'too_large' })
      expect(computePlotResize(['150,0'], '150,0', { east: 1 }, { kind: 'parcels' })).toMatchObject({ ok: false, code: 'out_of_bounds' })
      expect(plotBounds([])).toBeNull()
    })
  })

  describe('layout shift helpers', () => {
    it('shifts X/Z position and EditArea while preserving Y and vertical bounds', () => {
      expect(shiftPosition({ x: 80, y: 3.5, z: 80 }, 16, 32)).toEqual({ x: 96, y: 3.5, z: 112 })
      expect(shiftArea({ minX: 24, maxX: 40, minZ: 24, maxZ: 40, minY: 0, maxY: 18 }, 16, -16)).toEqual({
        minX: 40, maxX: 56, minZ: 8, maxZ: 24, minY: 0, maxY: 18,
      })
    })
  })
})
