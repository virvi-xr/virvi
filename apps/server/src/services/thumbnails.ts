import sharp from 'sharp'
import { createStorage } from '../storage/index.js'
import { IMAGE_MAX_BYTES } from '../storage/upload-policy.js'

/**
 * Generate a thumbnail for an uploaded image (or client-rendered 3D model preview).
 *
 * - For raster image files (png, jpg, webp, gif) we resize to 512x512 cover crop WebP.
 * - For non-image content types (e.g., raw GLB bytes without a preview image) callers receive `null`.
 */
const MAX_THUMBNAIL_INPUT_PIXELS = 40_000_000
const ALLOWED_THUMBNAIL_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

export function isValidThumbnailImage(contentType: string, sizeBytes: number): boolean {
  const mime = (contentType || '').split(';')[0].trim().toLowerCase()
  return ALLOWED_THUMBNAIL_TYPES.has(mime) && sizeBytes > 0 && sizeBytes <= IMAGE_MAX_BYTES
}

export async function generateThumbnail(
  data: Buffer,
  contentType: string,
  assetId: string,
): Promise<string | null> {
  // Only generate thumbnails for raster image content types (skip SVG to avoid XML/librsvg decoding hazards)
  if (!isValidThumbnailImage(contentType, data.length)) {
    return null
  }

  const storage = createStorage()

  const thumbnail = await sharp(data, { failOn: 'error', limitInputPixels: MAX_THUMBNAIL_INPUT_PIXELS })
    .rotate()
    .resize(512, 512, { fit: 'cover' })
    .webp({ quality: 84 })
    .toBuffer()

  const key = `thumbnails/${assetId}.webp`
  return storage.upload(key, thumbnail, 'image/webp')
}
