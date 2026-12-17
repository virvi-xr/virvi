import { describe, it, expect } from 'vitest'
import {
  computeModelFraming,
  isLargePreviewModel,
  isPreviewableModelUrl,
  LARGE_PREVIEW_MODEL_BYTES,
} from './asset-preview'
import { DEFAULT_THUMBNAIL_YAW_DEG, normalizePreviewYawDeg } from './glb-thumbnail'

describe('isPreviewableModelUrl', () => {
  it('accepts https, http, and root-relative glb/gltf URLs including query params', () => {
    expect(isPreviewableModelUrl('https://cdn.virvi.io/models/chair.glb')).toBe(true)
    expect(isPreviewableModelUrl('https://cdn.virvi.io/models/BUILDING.GLTF?v=2#mesh')).toBe(true)
    expect(isPreviewableModelUrl('http://localhost:3010/uploads/model.glb')).toBe(true)
    expect(isPreviewableModelUrl('/uploads/asset.glb')).toBe(true)
  })

  it('rejects non-model files, unsafe protocols, and empty values', () => {
    expect(isPreviewableModelUrl(null)).toBe(false)
    expect(isPreviewableModelUrl(undefined)).toBe(false)
    expect(isPreviewableModelUrl('')).toBe(false)
    expect(isPreviewableModelUrl('https://cdn.virvi.io/images/thumb.png')).toBe(false)
    expect(isPreviewableModelUrl('javascript:alert(1)//x.glb')).toBe(false)
    expect(isPreviewableModelUrl('data:model/gltf-binary;base64,AAAA.glb')).toBe(false)
  })
})

describe('isLargePreviewModel', () => {
  it('flags models at or above 15 MB and ignores smaller or missing sizes', () => {
    expect(isLargePreviewModel(null)).toBe(false)
    expect(isLargePreviewModel(undefined)).toBe(false)
    expect(isLargePreviewModel(5 * 1024 * 1024)).toBe(false)
    expect(isLargePreviewModel(LARGE_PREVIEW_MODEL_BYTES)).toBe(true)
    expect(isLargePreviewModel(32 * 1024 * 1024)).toBe(true)
  })
})

describe('computeModelFraming', () => {
  it('centers X/Z and rests the base on y = 0 for an off-center prop', () => {
    const framing = computeModelFraming({
      min: [10, -2, -6],
      max: [12, 2, -4],
    })
    expect(framing.offset).toEqual([-11, 2, 5])
    expect(framing.target).toEqual([0, 2, 0])
    expect(framing.radius).toBeGreaterThan(2)
    expect(framing.cameraPosition[0]).toBeGreaterThan(0)
    expect(framing.cameraPosition[1]).toBeGreaterThan(2)
    expect(framing.cameraPosition[2]).toBeGreaterThan(0)
    expect(framing.gridSize).toBeGreaterThanOrEqual(4)
  })

  it('scales camera distance and far plane cleanly for large multi-parcel buildings', () => {
    const small = computeModelFraming({ min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] })
    const building = computeModelFraming({ min: [-16, 0, -16], max: [16, 20, 16] })
    const dist = (p: [number, number, number]) => Math.hypot(p[0], p[1], p[2])
    expect(dist(building.cameraPosition)).toBeGreaterThan(dist(small.cameraPosition) * 10)
    expect(building.far).toBeGreaterThan(500)
  })

  it('returns safe fallback framing for invalid or inverted bounds', () => {
    const fallback = computeModelFraming({
      min: [Infinity, Infinity, Infinity],
      max: [-Infinity, -Infinity, -Infinity],
    })
    expect(fallback.offset).toEqual([0, 0, 0])
    expect(fallback.radius).toBe(1)
  })
})

describe('preview yaw angle defaults', () => {
  it('defaults 3D preview thumbnails to 180 degrees and wraps custom angles to 0..359', () => {
    expect(DEFAULT_THUMBNAIL_YAW_DEG).toBe(180)
    expect(normalizePreviewYawDeg(undefined)).toBe(180)
    expect(normalizePreviewYawDeg(Number.NaN)).toBe(180)
    expect(normalizePreviewYawDeg(0)).toBe(0)
    expect(normalizePreviewYawDeg(270)).toBe(270)
    expect(normalizePreviewYawDeg(360)).toBe(0)
    expect(normalizePreviewYawDeg(-90)).toBe(270)
    expect(normalizePreviewYawDeg(450)).toBe(90)
  })
})
