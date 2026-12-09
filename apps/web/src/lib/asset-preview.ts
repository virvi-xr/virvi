/**
 * Pure helpers for the interactive 3D asset preview on AssetDetail (LIV-21 Phase 2).
 */

/** Warn when a GLB/GLTF is large enough that mobile or metered users may want to know before loading. */
export const LARGE_PREVIEW_MODEL_BYTES = 15 * 1024 * 1024

export interface PreviewBounds {
  min: [number, number, number]
  max: [number, number, number]
}

export interface ModelFraming {
  /** Offset to apply to the loaded scene so X/Z are centered at 0 and the base rests on y = 0. */
  offset: [number, number, number]
  /** Center of the framed model in world space (OrbitControls target). */
  target: [number, number, number]
  /** Ideal initial camera position looking at `target`. */
  cameraPosition: [number, number, number]
  /** Bounding sphere radius (clamped to a safe minimum). */
  radius: number
  /** Recommended floor grid size in world units. */
  gridSize: number
  /** Camera far plane so even giant multi-parcel buildings never clip. */
  far: number
}

const PREVIEWABLE_EXT_RE = /\.(glb|gltf)$/i

/**
 * True when `url` is a safe HTTP(S) or root-relative URL pointing to a `.glb` or `.gltf` model.
 * Rejects `javascript:`, `data:`, non-model files, and malformed URLs.
 */
export function isPreviewableModelUrl(url: string | null | undefined): boolean {
  if (typeof url !== 'string') return false
  const trimmed = url.trim()
  if (!trimmed) return false
  try {
    const parsed = trimmed.startsWith('/')
      ? new URL(trimmed, 'https://virvi.local')
      : new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
    return PREVIEWABLE_EXT_RE.test(parsed.pathname)
  } catch {
    return false
  }
}

/** True when the asset file size meets or exceeds the large-model advisory threshold (15 MB). */
export function isLargePreviewModel(fileSizeBytes: number | null | undefined): boolean {
  return typeof fileSizeBytes === 'number' && Number.isFinite(fileSizeBytes) && fileSizeBytes >= LARGE_PREVIEW_MODEL_BYTES
}

/**
 * Computes centering offset and camera framing from a model's axis-aligned bounding box.
 * Works across scales from tiny props (0.1 m) to multi-parcel buildings (64 m+).
 */
export function computeModelFraming(bounds: PreviewBounds, fovDeg = 40): ModelFraming {
  const [minX, minY, minZ] = bounds.min
  const [maxX, maxY, maxZ] = bounds.max
  const finite =
    Number.isFinite(minX) && Number.isFinite(minY) && Number.isFinite(minZ) &&
    Number.isFinite(maxX) && Number.isFinite(maxY) && Number.isFinite(maxZ)

  if (!finite || maxX < minX || maxY < minY || maxZ < minZ) {
    return {
      offset: [0, 0, 0],
      target: [0, 0.5, 0],
      cameraPosition: [2.2, 1.6, 2.2],
      radius: 1,
      gridSize: 4,
      far: 200,
    }
  }

  const sizeX = maxX - minX
  const sizeY = maxY - minY
  const sizeZ = maxZ - minZ
  const centerX = (minX + maxX) / 2
  const centerZ = (minZ + maxZ) / 2

  // Center X/Z around origin and rest the bottom of the model on y = 0.
  const offset: [number, number, number] = [-centerX, -minY, -centerZ]
  const radius = Math.max(Math.hypot(sizeX, sizeY, sizeZ) / 2, 0.25)
  const target: [number, number, number] = [0, sizeY / 2, 0]

  const fovRad = (Math.max(15, Math.min(90, fovDeg)) * Math.PI) / 180
  const distance = (radius / Math.sin(fovRad / 2)) * 1.15
  // 3/4 hero angle slightly above the model's midpoint.
  const azimuth = Math.PI / 4
  const elevation = Math.PI / 7
  const horiz = distance * Math.cos(elevation)
  const cameraPosition: [number, number, number] = [
    horiz * Math.sin(azimuth),
    target[1] + distance * Math.sin(elevation),
    horiz * Math.cos(azimuth),
  ]

  const footprint = Math.max(sizeX, sizeZ, 1)
  const gridSize = Math.max(2, Math.ceil(footprint * 2.2))
  const far = Math.max(200, distance * 20)

  return { offset, target, cameraPosition, radius, gridSize, far }
}
