import { describe, expect, it } from 'vitest'
import { buildRectParcels, parseParcelList } from './dcl-parcels'

describe('buildRectParcels', () => {
  it('builds a 1x1 parcel plot', () => {
    const res = buildRectParcels(10, -20, 1, 1)
    expect(res).toEqual({
      base: '10,-20',
      parcels: ['10,-20'],
      plot: { width: 1, depth: 1, base: { x: 10, y: -20 } },
    })
  })

  it('builds a rectangular multi-parcel plot', () => {
    const res = buildRectParcels(0, 0, 2, 2)
    expect(res?.base).toBe('0,0')
    expect(res?.parcels).toEqual(['0,0', '1,0', '0,1', '1,1'])
  })

  it('rejects out-of-bounds or invalid sizes', () => {
    expect(buildRectParcels(150, 0, 2, 1)).toBeNull()
    expect(buildRectParcels(-151, 0, 1, 1)).toBeNull()
    expect(buildRectParcels(0, 0, 0, 1)).toBeNull()
    expect(buildRectParcels(0, 0, 21, 1)).toBeNull()
    expect(buildRectParcels(1.5, 0, 1, 1)).toBeNull()
  })
})

describe('parseParcelList', () => {
  it('parses single and multi-parcel inputs with flexible separators', () => {
    expect(parseParcelList('10,-20')).toEqual({ parcels: ['10,-20'], base: '10,-20', error: null })
    expect(parseParcelList('10, -20; 10, -21\n11,-20 10,-20')).toEqual({
      parcels: ['10,-20', '10,-21', '11,-20'],
      base: '10,-20',
      error: null,
    })
  })

  it('rejects empty, malformed, out-of-bounds, and oversized inputs', () => {
    expect(parseParcelList('   ').error).toBeTruthy()
    expect(parseParcelList('abc,def').error).toBeTruthy()
    expect(parseParcelList('200,0').error).toBeTruthy()
    const tooMany = Array.from({ length: 401 }, (_, i) => `${i % 25},${Math.floor(i / 25)}`).join(' ')
    expect(parseParcelList(tooMany).error).toBeTruthy()
  })
})
