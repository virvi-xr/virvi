/**
 * Event cover image processing & storage (LIV-289).
 * Matches Decentraland's exact Event Calendar specs: 2:1 landscape, 1340 x 670 px recommended,
 * PNG/JPEG/WebP up to 10 MB, magic-byte checked, EXIF-rotated & stripped via sharp, stored in R2.
 * Also supports picking an existing image from the user's Media Library (without duplicating storage).
 */
import { createHash } from 'node:crypto'
import sharp, { type Metadata } from 'sharp'
import { eq } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { events, mediaAssets } from '../db/schema.js'
import { isUuid } from '../auth/scene-from.js'
import { assertStorageQuota } from '../media/quota.js'
import { createStorage, type StorageProvider } from '../storage/index.js'

export const EVENT_COVER_RECOMMENDED = { width: 1340, height: 670 } as const
export const EVENT_COVER_MIN = { width: 400, height: 200 } as const
export const EVENT_COVER_MAX = { width: 2680, height: 1340 } as const
export const EVENT_COVER_MAX_BYTES = 10 * 1024 * 1024
export const EVENT_COVER_MAX_INPUT_PIXELS = 4096 * 4096
export const EVENT_COVER_BODY_LIMIT = Math.ceil((EVENT_COVER_MAX_BYTES * 4) / 3) + 8192

export type EventCoverErrorCode =
  | 'not_found'
  | 'forbidden'
  | 'too_large'
  | 'too_many_pixels'
  | 'unsupported_type'
  | 'too_small'
  | 'bad_request'

const MESSAGES: Record<EventCoverErrorCode, string> = {
  not_found: 'Event not found',
  forbidden: 'Forbidden',
  too_large: 'The cover image is over 10 MB. Use a smaller file.',
  too_many_pixels: 'The image is over 16 megapixels. Resize it closer to 1340 × 670 px.',
  unsupported_type: 'Use a PNG, JPEG, or WebP image.',
  too_small: `Cover image must be at least ${EVENT_COVER_MIN.width} × ${EVENT_COVER_MIN.height} px (1340 × 670 px recommended).`,
  bad_request: 'Provide a base64 image or a mediaAssetId from My Library.',
}

const STATUS: Record<EventCoverErrorCode, number> = {
  not_found: 404,
  forbidden: 403,
  too_large: 413,
  too_many_pixels: 413,
  unsupported_type: 415,
  too_small: 400,
  bad_request: 400,
}

export class EventCoverError extends Error {
  public status: number
  constructor(public code: EventCoverErrorCode, message?: string) {
    super(message ?? MESSAGES[code])
    this.status = STATUS[code]
  }
}

type Kind = 'png' | 'jpeg' | 'webp'

function magic(b: Buffer): Kind | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg'
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp'
  return null
}

export interface ProcessedCover {
  data: Buffer
  contentType: 'image/png' | 'image/jpeg'
  ext: 'png' | 'jpg'
  width: number
  height: number
}

/**
 * Validates bytes (magic header, pixel cap, dimensions) and re-encodes as clean PNG/JPEG with metadata stripped.
 * For landscape covers (variant === 'primary'), ensures clean 2:1 output capped at 1340 x 670 (center-cropping if needed,
 * never upscaling tiny images beyond their native width).
 */
export async function processEventCover(
  input: Buffer,
  variant: 'primary' | 'vertical' = 'primary',
): Promise<ProcessedCover> {
  if (!input.length) throw new EventCoverError('bad_request')
  if (input.length > EVENT_COVER_MAX_BYTES) throw new EventCoverError('too_large')
  const kind = magic(input)
  if (!kind) throw new EventCoverError('unsupported_type')

  let meta: Metadata
  try {
    meta = await sharp(input, { failOn: 'error', limitInputPixels: false }).metadata()
  } catch {
    throw new EventCoverError('unsupported_type')
  }
  if (meta.format !== kind || (meta.pages ?? 1) > 1) throw new EventCoverError('unsupported_type')
  if ((meta.width ?? 0) * (meta.height ?? 0) > EVENT_COVER_MAX_INPUT_PIXELS) {
    throw new EventCoverError('too_many_pixels')
  }

  const turned = (meta.orientation ?? 1) >= 5
  const width = (turned ? meta.height : meta.width) ?? 0
  const height = (turned ? meta.width : meta.height) ?? 0

  if (variant === 'primary') {
    if (width < EVENT_COVER_MIN.width || height < EVENT_COVER_MIN.height) {
      throw new EventCoverError('too_small')
    }
  } else if (width < 200 || height < 200) {
    throw new EventCoverError('too_small', 'Vertical cover must be at least 200 × 200 px.')
  }

  const out: 'png' | 'jpeg' = meta.hasAlpha ? 'png' : 'jpeg'
  let data: Buffer
  let size: { width: number; height: number }

  try {
    let pipeline = sharp(input, { failOn: 'error', limitInputPixels: EVENT_COVER_MAX_INPUT_PIXELS }).rotate()
    if (variant === 'primary') {
      // Target Decentraland's exact 2:1 ratio up to 1340x670 (without enlarging smaller sources).
      const targetW = Math.min(width, EVENT_COVER_RECOMMENDED.width)
      const targetH = Math.min(height, Math.max(EVENT_COVER_MIN.height, Math.round(targetW / 2)))
      const finalW = Math.min(targetW, targetH * 2)
      const finalH = Math.round(finalW / 2)
      pipeline = pipeline.resize({ width: finalW, height: finalH, fit: 'cover', position: 'centre' })
    } else {
      pipeline = pipeline.resize({ width: 1080, height: 1920, fit: 'inside', withoutEnlargement: true })
    }
    const { data: buf, info } = await (out === 'png' ? pipeline.png() : pipeline.jpeg({ quality: 90 })).toBuffer({ resolveWithObject: true })
    data = buf
    size = { width: info.width, height: info.height }
  } catch {
    throw new EventCoverError('unsupported_type')
  }

  if (data.length > EVENT_COVER_MAX_BYTES) throw new EventCoverError('too_large')
  return {
    data,
    contentType: out === 'png' ? 'image/png' : 'image/jpeg',
    ext: out === 'png' ? 'png' : 'jpg',
    ...size,
  }
}

let storage: StorageProvider | null = null
const store = () => (storage ??= createStorage())

/** Test hook to swap storage provider. */
export function setEventCoverStorage(s: StorageProvider | null): void {
  storage = s
}

export function eventCoverStorageKey(eventId: string, processed: { data: Buffer; ext: string }, variant: 'primary' | 'vertical' = 'primary'): string {
  const hash = createHash('sha256').update(processed.data).digest('hex').slice(0, 16)
  const prefix = variant === 'vertical' ? 'cover-vertical' : 'cover'
  return `events/${eventId}/${prefix}-${hash}.${processed.ext}`
}

export async function uploadEventCover(
  eventId: string,
  ownerId: string,
  buffer: Buffer,
  variant: 'primary' | 'vertical' = 'primary',
) {
  if (!isUuid(eventId)) throw new EventCoverError('not_found')
  const processed = await processEventCover(buffer, variant)
  await assertStorageQuota(ownerId, processed.data.length)
  const key = eventCoverStorageKey(eventId, processed, variant)
  const publicUrl = await store().upload(key, processed.data, processed.contentType)

  const existing = await db.query.events.findFirst({ where: eq(events.id, eventId) })
  if (!existing) throw new EventCoverError('not_found')

  const updates =
    variant === 'vertical'
      ? { imageVerticalUrl: publicUrl, updatedAt: new Date() }
      : {
          imageUrl: publicUrl,
          imageKey: key,
          imageWidth: processed.width,
          imageHeight: processed.height,
          updatedAt: new Date(),
        }

  const [updated] = await db.update(events).set(updates).where(eq(events.id, eventId)).returning()

  // Clean up old R2 object when replacing a primary uploaded cover
  if (variant === 'primary' && existing.imageKey && existing.imageKey !== key) {
    await store().delete(existing.imageKey).catch(() => {})
  }

  return updated
}

export async function setEventCoverFromLibrary(
  eventId: string,
  user: { id: string; isAdmin: boolean },
  mediaAssetId: string,
  variant: 'primary' | 'vertical' = 'primary',
) {
  if (!isUuid(eventId)) throw new EventCoverError('not_found')
  if (!isUuid(mediaAssetId)) throw new EventCoverError('bad_request', 'Invalid library image id.')

  const asset = await db.query.mediaAssets.findFirst({ where: eq(mediaAssets.id, mediaAssetId) })
  if (!asset || asset.status !== 'ready' || !asset.publicUrl || !asset.contentType.startsWith('image/')) {
    throw new EventCoverError('not_found', 'Image not found in My Library.')
  }
  if (asset.ownerId !== user.id && !user.isAdmin) {
    throw new EventCoverError('forbidden')
  }

  const existing = await db.query.events.findFirst({ where: eq(events.id, eventId) })
  if (!existing) throw new EventCoverError('not_found')

  const updates =
    variant === 'vertical'
      ? { imageVerticalUrl: asset.publicUrl, updatedAt: new Date() }
      : {
          imageUrl: asset.publicUrl,
          imageKey: null, // owned by media_assets, never deleted when removing event cover
          imageWidth: null,
          imageHeight: null,
          updatedAt: new Date(),
        }

  const [updated] = await db.update(events).set(updates).where(eq(events.id, eventId)).returning()

  if (variant === 'primary' && existing.imageKey) {
    await store().delete(existing.imageKey).catch(() => {})
  }

  return updated
}

export async function deleteEventCover(eventId: string, variant: 'primary' | 'vertical' | 'all' = 'primary') {
  if (!isUuid(eventId)) throw new EventCoverError('not_found')
  const existing = await db.query.events.findFirst({ where: eq(events.id, eventId) })
  if (!existing) throw new EventCoverError('not_found')

  const updates: Partial<typeof events.$inferInsert> = { updatedAt: new Date() }
  if (variant === 'primary' || variant === 'all') {
    updates.imageUrl = null
    updates.imageKey = null
    updates.imageWidth = null
    updates.imageHeight = null
  }
  if (variant === 'vertical' || variant === 'all') {
    updates.imageVerticalUrl = null
  }

  const [updated] = await db.update(events).set(updates).where(eq(events.id, eventId)).returning()
  if ((variant === 'primary' || variant === 'all') && existing.imageKey) {
    await store().delete(existing.imageKey).catch(() => {})
  }
  return updated
}
