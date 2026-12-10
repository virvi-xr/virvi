/**
 * Media Library Image Editor (LIV-187 Phase 2 — "Edit what you have"):
 * - `crop`: smart attention crop or padded fit to exact Virvi aspect ratios (Screen 16:9, Billboard 2:1, BEAT 1:1, Vertical 9:16, Share Card)
 * - `upscale`: 2x Lanczos3 sharpening upscale (bounded at 4096px max edge)
 * - `remove_background`: edge-connected alpha cutout with soft border feathering (transparent PNG)
 * - `variations` / `ai_extend`: AI-powered variations or aspect-ratio extension via the swappable `AiImageProvider`
 *   (charges Studio credits with automatic refund on failure/moderation)
 *
 * Every edit saves non-destructively as a new `media_assets` row in R2 with provenance metadata.
 */

import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { and, eq } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { mediaAssets } from '../db/schema.js'
import { isUuid } from '../auth/scene-from.js'
import { LocalStorage, createStorage, resolveStorageProvider } from '../storage/index.js'
import { readBoundedResponseBytes } from '../net/public-agent.js'
import { storeMedia, StoreMediaError } from './store.js'
import { AiMediaError, generateAiMedia } from './ai-generate.js'
import type { AiMediaPresetId } from './ai-providers.js'

export type ImageEditOperation = 'crop' | 'upscale' | 'remove_background' | 'variations' | 'ai_extend'

export type CropPresetId = 'screen' | 'billboard' | 'beat' | 'vertical' | 'og'

export const CROP_PRESETS: Record<CropPresetId, { width: number; height: number; aiPreset: AiMediaPresetId }> = {
  screen: { width: 1920, height: 1080, aiPreset: 'screen' },
  billboard: { width: 1920, height: 960, aiPreset: 'billboard' },
  beat: { width: 1024, height: 1024, aiPreset: 'beat' },
  vertical: { width: 1080, height: 1920, aiPreset: 'vertical' },
  og: { width: 1200, height: 630, aiPreset: 'billboard' },
}

const MAX_SOURCE_BYTES = 15 * 1024 * 1024
const MAX_UPSCALE_EDGE = 4096
const MAX_BG_REMOVE_EDGE = 2048

function isCropPreset(v: unknown): v is CropPresetId {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(CROP_PRESETS, v)
}

async function loadOwnedImageAsset(userId: string, assetId: string) {
  if (!isUuid(assetId)) {
    throw new AiMediaError(404, 'asset_not_found', 'Image asset not found.')
  }
  const asset = await db.query.mediaAssets.findFirst({
    where: and(
      eq(mediaAssets.id, assetId),
      eq(mediaAssets.ownerId, userId),
      eq(mediaAssets.status, 'ready'),
    ),
  })
  if (!asset || !asset.contentType.startsWith('image/')) {
    throw new AiMediaError(404, 'asset_not_found', 'Image asset not found.')
  }

  let data: Buffer | null = null
  if (resolveStorageProvider() === 'local' && asset.storageKey) {
    try {
      const local = new LocalStorage()
      data = readFileSync(local.resolveKeyPath(asset.storageKey))
    } catch {
      data = null
    }
  } else if (asset.publicUrl && asset.storageKey) {
    // Defense-in-depth SSRF check: only fetch from our own configured storage origin, with redirects disabled
    const expectedOrigin = new URL(createStorage().getPublicUrl(asset.storageKey)).origin
    const actualUrl = new URL(asset.publicUrl)
    if (actualUrl.origin !== expectedOrigin) {
      throw new AiMediaError(400, 'asset_unreadable', 'Could not read image data for editing.')
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15_000)
    try {
      const res = await fetch(actualUrl.toString(), { signal: controller.signal, redirect: 'error' })
      if (res.ok) {
        data = await readBoundedResponseBytes(res, MAX_SOURCE_BYTES)
      } else {
        await res.body?.cancel().catch(() => {})
      }
    } catch {
      data = null
    } finally {
      clearTimeout(timer)
    }
  }

  if (!data || data.length === 0 || data.length > MAX_SOURCE_BYTES) {
    throw new AiMediaError(400, 'asset_unreadable', 'Could not read image data for editing.')
  }
  return { asset, data }
}

function baseName(filename: string): string {
  return filename.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'image'
}

/**
 * Edge-connected background removal: estimates the border backdrop color from image corners,
 * flood-fills all 4-connected pixels within Euclidean RGB distance `tolerance`, and applies a
 * gentle 1-pixel alpha feather along the foreground edge for clean transparent PNG cutouts.
 */
export async function removeEdgeBackground(input: Buffer, tolerance = 32): Promise<{ data: Buffer; width: number; height: number }> {
  const clampedTol = Math.max(8, Math.min(90, Math.round(tolerance)))
  const tolSq = clampedTol * clampedTol * 3
  const featherTolSq = (clampedTol + 18) * (clampedTol + 18) * 3

  const { data: raw, info } = await sharp(input)
    .rotate()
    .resize({ width: MAX_BG_REMOVE_EDGE, height: MAX_BG_REMOVE_EDGE, fit: 'inside', withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })

  const { width, height } = info
  const out = Buffer.from(raw)
  const pxCount = width * height
  const visited = new Uint8Array(pxCount)
  const removed = new Uint8Array(pxCount)

  const sampleCorner = (x: number, y: number): [number, number, number] => {
    const idx = (y * width + x) * 4
    return [raw[idx], raw[idx + 1], raw[idx + 2]]
  }
  const refs: Array<[number, number, number]> = [
    sampleCorner(0, 0),
    sampleCorner(width - 1, 0),
    sampleCorner(0, height - 1),
    sampleCorner(width - 1, height - 1),
  ]

  const minDistSq = (idx4: number): number => {
    const r = raw[idx4]
    const g = raw[idx4 + 1]
    const b = raw[idx4 + 2]
    let best = Number.POSITIVE_INFINITY
    for (const [rr, rg, rb] of refs) {
      const d = (r - rr) * (r - rr) + (g - rg) * (g - rg) + (b - rb) * (b - rb)
      if (d < best) best = d
    }
    return best
  }

  // BFS queue seeded from all 4 image edges
  const queue = new Int32Array(pxCount)
  let head = 0
  let tail = 0

  const trySeed = (p: number) => {
    if (visited[p]) return
    const idx4 = p * 4
    if (raw[idx4 + 3] === 0 || minDistSq(idx4) <= tolSq) {
      visited[p] = 1
      queue[tail++] = p
    }
  }

  for (let x = 0; x < width; x++) {
    trySeed(x)
    trySeed((height - 1) * width + x)
  }
  for (let y = 1; y < height - 1; y++) {
    trySeed(y * width)
    trySeed(y * width + (width - 1))
  }

  while (head < tail) {
    const p = queue[head++]
    removed[p] = 1
    out[p * 4 + 3] = 0
    const x = p % width
    const y = (p - x) / width
    const neighbors = [
      x > 0 ? p - 1 : -1,
      x + 1 < width ? p + 1 : -1,
      y > 0 ? p - width : -1,
      y + 1 < height ? p + width : -1,
    ]
    for (const n of neighbors) {
      if (n < 0 || visited[n]) continue
      const idx4 = n * 4
      if (raw[idx4 + 3] === 0 || minDistSq(idx4) <= tolSq) {
        visited[n] = 1
        queue[tail++] = n
      }
    }
  }

  // Soft 1-pixel edge feather on pixels immediately bordering the removed background
  for (let p = 0; p < pxCount; p++) {
    if (removed[p]) continue
    const x = p % width
    const y = (p - x) / width
    const touchesRemoved =
      (x > 0 && removed[p - 1]) ||
      (x + 1 < width && removed[p + 1]) ||
      (y > 0 && removed[p - width]) ||
      (y + 1 < height && removed[p + width])
    if (!touchesRemoved) continue
    const idx4 = p * 4
    const dSq = minDistSq(idx4)
    if (dSq <= featherTolSq) {
      const ratio = Math.max(0, Math.min(1, (dSq - tolSq) / Math.max(1, featherTolSq - tolSq)))
      out[idx4 + 3] = Math.round(out[idx4 + 3] * (0.25 + 0.75 * ratio))
    }
  }

  const png = await sharp(out, { raw: { width, height, channels: 4 } }).png({ compressionLevel: 8 }).toBuffer()
  return { data: png, width, height }
}

export interface EditMediaImageInput {
  operation?: unknown
  preset?: unknown
  fit?: unknown
  tolerance?: unknown
  prompt?: unknown
}

export async function editMediaImage(
  userId: string,
  assetId: string,
  input: EditMediaImageInput,
  opts: { isAdmin?: boolean; now?: Date } = {},
) {
  const now = opts.now ?? new Date()
  const op = input.operation
  if (op !== 'crop' && op !== 'upscale' && op !== 'remove_background' && op !== 'variations' && op !== 'ai_extend') {
    throw new AiMediaError(400, 'invalid_operation', 'operation must be crop, upscale, remove_background, variations, or ai_extend.')
  }

  const { asset, data } = await loadOwnedImageAsset(userId, assetId)
  const sourceMeta = asset.metadata && typeof asset.metadata === 'object' && !Array.isArray(asset.metadata)
    ? (asset.metadata as Record<string, unknown>)
    : {}

  // AI-powered variations or aspect-ratio extension delegate cleanly to generateAiMedia()
  if (op === 'variations' || op === 'ai_extend') {
    const presetKey: CropPresetId = isCropPreset(input.preset) ? input.preset : 'screen'
    const aiPreset = CROP_PRESETS[presetKey].aiPreset
    const userPrompt = typeof input.prompt === 'string' && input.prompt.trim() ? input.prompt.trim() : ''
    const prompt =
      op === 'variations'
        ? userPrompt || `Create a polished visual variation preserving the core subject, mood, and style of this artwork.`
        : userPrompt || `Seamlessly extend and adapt this artwork to fill the ${presetKey} frame naturally with matching lighting and style.`

    const gen = await generateAiMedia(
      userId,
      {
        kind: 'image',
        prompt,
        preset: aiPreset,
        count: 1,
        referenceAssetId: asset.id,
        autoSave: true,
      },
      { isAdmin: opts.isAdmin, now },
    )
    const saved = gen.savedAssets[0]
    if (!saved) throw new AiMediaError(500, 'save_failed', 'Could not save edited AI image.')
    return { asset: saved, creditCents: gen.creditCents, chargedCents: gen.generation.chargedCents }
  }

  let outBuf: Buffer
  let outWidth: number
  let outHeight: number
  let suffix: string

  if (op === 'crop') {
    const presetKey: CropPresetId = isCropPreset(input.preset) ? input.preset : 'screen'
    const target = CROP_PRESETS[presetKey]
    const fitMode = input.fit === 'contain' ? 'contain' : 'cover'
    const res = await sharp(data)
      .rotate()
      .resize(target.width, target.height, {
        fit: fitMode,
        position: fitMode === 'cover' ? sharp.strategy.attention : 'center',
        background: { r: 9, g: 11, b: 18, alpha: 1 },
      })
      .png({ compressionLevel: 8 })
      .toBuffer({ resolveWithObject: true })
    outBuf = res.data
    outWidth = res.info.width
    outHeight = res.info.height
    suffix = `${presetKey}-${fitMode}`
  } else if (op === 'upscale') {
    const meta = await sharp(data).metadata()
    const origW = meta.width ?? 512
    const origH = meta.height ?? 512
    const scale = Math.min(2, MAX_UPSCALE_EDGE / Math.max(origW, origH, 1))
    const targetW = Math.max(1, Math.round(origW * scale))
    const targetH = Math.max(1, Math.round(origH * scale))
    const res = await sharp(data)
      .rotate()
      .resize(targetW, targetH, { kernel: sharp.kernel.lanczos3, fit: 'fill' })
      .sharpen({ sigma: 0.8 })
      .png({ compressionLevel: 8 })
      .toBuffer({ resolveWithObject: true })
    outBuf = res.data
    outWidth = res.info.width
    outHeight = res.info.height
    suffix = '2x'
  } else {
    // remove_background
    const tol = typeof input.tolerance === 'number' ? input.tolerance : Number(input.tolerance ?? 32)
    const cut = await removeEdgeBackground(data, Number.isFinite(tol) ? tol : 32)
    outBuf = cut.data
    outWidth = cut.width
    outHeight = cut.height
    suffix = 'nobg'
  }

  const filename = `${baseName(asset.filename)}-${suffix}.png`
  try {
    const saved = await storeMedia(userId, {
      filename,
      contentType: 'image/png',
      data: outBuf,
      metadata: {
        source: 'media_image_editor',
        editOperation: op,
        sourceAssetId: asset.id,
        ...(sourceMeta.aiGenerated === true ? { aiGenerated: true } : {}),
        ...(typeof sourceMeta.model === 'string' ? { model: sourceMeta.model } : {}),
        ...(typeof sourceMeta.prompt === 'string' ? { prompt: sourceMeta.prompt } : {}),
        width: outWidth,
        height: outHeight,
        generatedAt: now.toISOString(),
        altText: typeof sourceMeta.altText === 'string' ? sourceMeta.altText : `${asset.filename} (${op})`,
      },
    })
    return { asset: saved, chargedCents: 0 }
  } catch (err) {
    if (err instanceof StoreMediaError) {
      throw new AiMediaError(err.status, typeof err.body.error === 'string' ? err.body.error : 'save_failed', String(err.body.message || err.body.error || 'Could not save edited image.'))
    }
    throw err
  }
}
