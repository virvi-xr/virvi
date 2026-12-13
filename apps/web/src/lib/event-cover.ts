/**
 * Event cover image crop & validation helpers (LIV-289).
 * Matches Decentraland's exact Event Calendar specs: 2:1 landscape, 1340 x 670 px recommended, up to 10 MB.
 */

export const EVENT_COVER_RECOMMENDED = { width: 1340, height: 670 } as const
export const EVENT_COVER_MIN = { width: 400, height: 200 } as const
export const EVENT_COVER_MAX_BYTES = 10 * 1024 * 1024
export const EVENT_COVER_RATIO = 2 // 2:1 landscape (1340 / 670)

export const EVENT_COVER_ALLOWED_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp'])
const ALLOWED_EXT_RE = /\.(png|jpe?g|webp)$/i

export interface CoverCropPosition {
  /** 1 = widest 2:1 box that fits; higher zooms in. */
  zoom: number
  /** 0 = left edge, 0.5 = centred, 1 = right edge. */
  x: number
  /** 0 = top edge, 0.5 = centred, 1 = bottom edge. */
  y: number
}

export const COVER_CENTRED: CoverCropPosition = { zoom: 1, x: 0.5, y: 0.5 }

export interface CoverCropRect {
  sx: number
  sy: number
  sw: number
  sh: number
}

export function coverPickedFileError(file: { type: string; size: number; name?: string }): string | null {
  const mime = file.type.toLowerCase()
  const okType = mime ? EVENT_COVER_ALLOWED_TYPES.has(mime) : Boolean(file.name && ALLOWED_EXT_RE.test(file.name))
  if (!okType) {
    return 'Use a PNG, JPEG, or WebP image.'
  }
  if (file.size > EVENT_COVER_MAX_BYTES) {
    return 'That image is over 10 MB. Use a smaller file.'
  }
  return null
}

export function coverSourceTooSmall(width: number, height: number): boolean {
  return width < EVENT_COVER_MIN.width || height < EVENT_COVER_MIN.height
}

export function coverMaxZoom(width: number, height: number): number {
  const baseW = Math.min(width, height * EVENT_COVER_RATIO)
  const baseH = baseW / EVENT_COVER_RATIO
  const byW = baseW / EVENT_COVER_MIN.width
  const byH = baseH / EVENT_COVER_MIN.height
  return Math.max(1, Math.min(byW, byH, 4))
}

export function coverCropRect(width: number, height: number, pos: CoverCropPosition): CoverCropRect {
  const baseW = Math.min(width, height * EVENT_COVER_RATIO)
  const baseH = baseW / EVENT_COVER_RATIO
  const zoom = Math.max(1, Math.min(pos.zoom, coverMaxZoom(width, height)))
  const sw = baseW / zoom
  const sh = baseH / zoom
  const maxX = Math.max(0, width - sw)
  const maxY = Math.max(0, height - sh)
  const x = Math.max(0, Math.min(1, pos.x))
  const y = Math.max(0, Math.min(1, pos.y))
  return { sx: maxX * x, sy: maxY * y, sw, sh }
}

/** Exact 2:1 output size up to 1340 x 670 px (never enlarges smaller crops). */
export function coverOutputSize(rect: Pick<CoverCropRect, 'sw' | 'sh'>): { width: number; height: number } {
  const width = Math.max(EVENT_COVER_MIN.width, Math.min(EVENT_COVER_RECOMMENDED.width, Math.round(rect.sw)))
  const height = Math.max(EVENT_COVER_MIN.height, Math.round(width / EVENT_COVER_RATIO))
  return { width, height }
}

export function coverOutputType(inputType: string): 'image/png' | 'image/jpeg' {
  return inputType.toLowerCase() === 'image/png' ? 'image/png' : 'image/jpeg'
}

export function coverErrorMessage(err: unknown): string {
  const bodyMsg = (err as { body?: { message?: unknown } })?.body?.message
  if (typeof bodyMsg === 'string' && bodyMsg) return bodyMsg
  const msg = (err as Error)?.message
  if (msg === 'too_large') return 'The cropped image is over 10 MB. Try a smaller image.'
  return 'Could not save the cover image. Try again.'
}
