/**
 * AI Video Editing Agent — Natural-Language Planner, Adjustable Operation List,
 * Sandboxed FFmpeg Execution & Cross-World Live Screen Sync (LIV-188).
 *
 * - `planVideoEdit`: probes an owned video asset (`ffprobe`) and turns plain instructions
 *   (e.g. "trim to 15 seconds, make it a 9:16 vertical teaser, mute audio, add caption 'Live Tonight'")
 *   into a transparent, editable list of operations the user can adjust or undo before rendering.
 * - `renderVideoEdit`: executes the user-approved operation list safely with `execFile('ffmpeg', ...)`
 *   inside an isolated temporary directory (zero shell interpolation, `textfile=` for captions,
 *   same-origin storage reads only, strictly owned logo overlays, bounded duration & file size).
 * - Save modes:
 *   - `new` (default): saves as a brand-new `media_assets` item, keeping the original untouched.
 *   - `replace`: updates the existing `media_assets` row to a fresh storage key and updates every
 *     live video screen (`scene_elements`) owned by the user that references the old URL, broadcasting
 *     realtime updates to Decentraland, Hyperfy, and AR with zero redeploy.
 */

import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { mediaAssets, sceneElements, scenePresets, scenes } from '../db/schema.js'
import { isUuid } from '../auth/scene-from.js'
import { LocalStorage, createStorage, resolveStorageProvider } from '../storage/index.js'
import { VIDEO_MAX_BYTES } from '../storage/upload-policy.js'
import { elementChanged } from '../routes/scenes.js'
import { AiMediaError } from './ai-generate.js'
import { storeMedia, StoreMediaError } from './store.js'

const execFileAsync = promisify(execFile)

const MAX_VIDEO_SOURCE_BYTES = 100 * 1024 * 1024 // 100 MB
const MAX_LOGO_BYTES = 10 * 1024 * 1024 // 10 MB
const MAX_OUTPUT_DURATION_SEC = 300 // 5 min cap
const FFMPEG_TIMEOUT_MS = 90_000
const FFPROBE_TIMEOUT_MS = 15_000

export type VideoAspectPreset = '16:9' | '9:16' | '1:1' | '2:1'
export type VideoCaptionPosition = 'bottom' | 'top' | 'center'
export type VideoLogoCorner = 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right'

export type VideoEditOperation =
  | { id: string; kind: 'trim'; startSec: number; endSec: number }
  | { id: string; kind: 'aspect'; preset: VideoAspectPreset; fit: 'crop' | 'pad' }
  | { id: string; kind: 'caption'; text: string; position: VideoCaptionPosition }
  | { id: string; kind: 'logo'; logoAssetId: string; corner: VideoLogoCorner; scalePct: number }
  | { id: string; kind: 'mute'; enabled: true }
  | { id: string; kind: 'speed'; factor: number }
  | { id: string; kind: 'fade'; inSec: number; outSec: number }

export interface VideoSourceMeta {
  durationSec: number
  width: number
  height: number
  hasAudio: boolean
}

export interface VideoEditPlan {
  summary: string
  operations: VideoEditOperation[]
  sourceMeta: VideoSourceMeta
}

const ASPECT_DIMS: Record<VideoAspectPreset, { width: number; height: number }> = {
  '16:9': { width: 1280, height: 720 },
  '9:16': { width: 720, height: 1280 },
  '1:1': { width: 720, height: 720 },
  '2:1': { width: 1280, height: 640 },
}

const FONT_CANDIDATES = [
  '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/ttf-dejavu/DejaVuSans-Bold.ttf',
  '/System/Library/Fonts/Helvetica.ttc',
]

async function readOwnedAssetBytes(
  userId: string,
  assetId: string,
  kind: 'video' | 'image',
  maxBytes: number,
) {
  if (!isUuid(assetId)) {
    throw new AiMediaError(404, 'asset_not_found', `${kind === 'video' ? 'Video' : 'Image'} asset not found.`)
  }
  const asset = await db.query.mediaAssets.findFirst({
    where: and(eq(mediaAssets.id, assetId), eq(mediaAssets.ownerId, userId), eq(mediaAssets.status, 'ready')),
  })
  const prefix = kind === 'video' ? 'video/' : 'image/'
  if (!asset || !asset.contentType.startsWith(prefix)) {
    throw new AiMediaError(404, 'asset_not_found', `${kind === 'video' ? 'Video' : 'Image'} asset not found.`)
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
    const expectedOrigin = new URL(createStorage().getPublicUrl(asset.storageKey)).origin
    const actualUrl = new URL(asset.publicUrl)
    if (actualUrl.origin !== expectedOrigin) {
      throw new AiMediaError(400, 'asset_unreadable', 'Could not read media file for editing.')
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 25_000)
    try {
      const res = await fetch(actualUrl.toString(), { signal: controller.signal, redirect: 'error' })
      if (res.ok) {
        const cl = Number(res.headers.get('content-length'))
        if (Number.isFinite(cl) && cl > maxBytes) {
          await res.body?.cancel().catch(() => {})
        } else {
          const ab = await res.arrayBuffer()
          if (ab.byteLength > 0 && ab.byteLength <= maxBytes) data = Buffer.from(ab)
        }
      }
    } catch {
      data = null
    } finally {
      clearTimeout(timer)
    }
  }

  if (!data || data.length === 0 || data.length > maxBytes) {
    throw new AiMediaError(400, 'asset_unreadable', 'Could not read media file for editing (or file exceeds size cap).')
  }
  return { asset, data }
}

/** Probes duration, dimensions, and audio presence of a video file on disk using ffprobe. */
export async function probeVideoFile(filePath: string): Promise<VideoSourceMeta> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v', 'error',
        '-print_format', 'json',
        '-show_format',
        '-show_streams',
        filePath,
      ],
      { timeout: FFPROBE_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024 },
    )
    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string }
      streams?: Array<{ codec_type?: string; width?: number; height?: number; duration?: string }>
    }
    const streams = parsed.streams ?? []
    const videoStream = streams.find((s) => s.codec_type === 'video')
    const hasAudio = streams.some((s) => s.codec_type === 'audio')
    const rawDuration = Number(parsed.format?.duration ?? videoStream?.duration ?? 0)
    const durationSec = Number.isFinite(rawDuration) && rawDuration > 0 ? Math.round(rawDuration * 10) / 10 : 10
    const width = videoStream?.width && videoStream.width > 0 ? videoStream.width : 1280
    const height = videoStream?.height && videoStream.height > 0 ? videoStream.height : 720
    return { durationSec, width, height, hasAudio }
  } catch {
    throw new AiMediaError(400, 'video_probe_failed', 'Could not inspect video metadata with ffprobe.')
  }
}

function parseTimestampSec(raw: string): number | null {
  const trimmed = raw.trim().toLowerCase()
  const mmss = /^(\d{1,2}):(\d{2})(?:\.(\d+))?$/.exec(trimmed)
  if (mmss) return Number(mmss[1]) * 60 + Number(mmss[2]) + (mmss[3] ? Number(`0.${mmss[3]}`) : 0)
  const mins = /^(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes|minuto|minutos)$/.exec(trimmed)
  if (mins) return Number(mins[1]) * 60
  const secs = /^(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds|segundo|segundos)?$/.exec(trimmed)
  if (secs) return Number(secs[1])
  return null
}

/**
 * Pure natural-language planner: turns plain English or Spanish instructions into a transparent,
 * editable list of `VideoEditOperation`s bounded to the video's actual duration.
 */
export function buildVideoEditPlanFromPrompt(
  prompt: string,
  meta: VideoSourceMeta,
  opts?: { defaultLogoAssetId?: string | null },
): VideoEditPlan {
  const clean = prompt.trim()
  const lower = clean.toLowerCase()
  const ops: VideoEditOperation[] = []
  const maxDur = Math.max(0.5, Math.min(meta.durationSec, MAX_OUTPUT_DURATION_SEC))

  // 1. Trim range ("from 0:05 to 0:20", "5s to 20s") or duration ("first 15 seconds", "15-second teaser", "best 2 minutes")
  const rangeMatch =
    /(?:from|entre|de)\s+(\d{1,2}:\d{2}|\d+(?:\.\d+)?\s*(?:s|sec|secs|seconds|m|min|mins|minutes|segundos|minutos)?)\s+(?:to|until|a|hasta|-)\s+(\d{1,2}:\d{2}|\d+(?:\.\d+)?\s*(?:s|sec|secs|seconds|m|min|mins|minutes|segundos|minutos)?)/i.exec(
      clean,
    )
  if (rangeMatch) {
    const start = parseTimestampSec(rangeMatch[1])
    const end = parseTimestampSec(rangeMatch[2])
    if (start !== null && end !== null && end > start) {
      const clampedStart = Math.max(0, Math.min(maxDur - 0.5, Math.round(start * 10) / 10))
      const clampedEnd = Math.max(clampedStart + 0.5, Math.min(maxDur, Math.round(end * 10) / 10))
      ops.push({ id: randomUUID(), kind: 'trim', startSec: clampedStart, endSec: clampedEnd })
    }
  } else {
    const durMatch =
      /(?:first|best|cut(?:\s+\w+){0,3}\s+to|trim(?:\s+\w+){0,3}\s+to|recorta(?:\s+\w+){0,3}\s+a|primeros?|\bmake(?:\s+a)?)\s+(?:the\s+)?(\d+(?:\.\d+)?)\s*[-]?\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|segundo|segundos|minuto|minutos)\b/i.exec(
        clean,
      )
    if (durMatch) {
      const rawSec = parseTimestampSec(`${durMatch[1]} ${durMatch[2]}`)
      if (rawSec && rawSec > 0) {
        const clampedEnd = Math.max(0.5, Math.min(maxDur, Math.round(rawSec * 10) / 10))
        ops.push({ id: randomUUID(), kind: 'trim', startSec: 0, endSec: clampedEnd })
      }
    }
  }

  // 2. Aspect ratio ("vertical", "9:16", "square", "1:1", "billboard", "2:1", "widescreen", "16:9")
  const fit: 'crop' | 'pad' = /\b(pad|letterbox|pillarbox|fit|sin recortar)\b/i.test(lower) ? 'pad' : 'crop'
  if (/\b(9:16|vertical|reel|tiktok|shorts|teaser\s+vertical)\b/i.test(lower)) {
    ops.push({ id: randomUUID(), kind: 'aspect', preset: '9:16', fit })
  } else if (/\b(1:1|square|cuadrado)\b/i.test(lower)) {
    ops.push({ id: randomUUID(), kind: 'aspect', preset: '1:1', fit })
  } else if (/\b(2:1|billboard|valla)\b/i.test(lower)) {
    ops.push({ id: randomUUID(), kind: 'aspect', preset: '2:1', fit })
  } else if (/\b(16:9|widescreen|landscape|lobby|screen|pantalla)\b/i.test(lower)) {
    ops.push({ id: randomUUID(), kind: 'aspect', preset: '16:9', fit })
  }

  // 3. Speed ("1.5x", "2x", "half speed", "slow motion")
  const speedMatch = /(\d(?:\.\d+)?)\s*x\b/i.exec(lower)
  if (speedMatch) {
    const factor = Math.max(0.5, Math.min(2.0, Math.round(Number(speedMatch[1]) * 100) / 100))
    if (factor !== 1) ops.push({ id: randomUUID(), kind: 'speed', factor })
  } else if (/\b(slow\s*mo|slow\s*motion|c[aá]mara\s*lenta|half\s*speed)\b/i.test(lower)) {
    ops.push({ id: randomUUID(), kind: 'speed', factor: 0.5 })
  } else if (/\b(timelapse|fast\s*forward|r[aá]pido)\b/i.test(lower)) {
    ops.push({ id: randomUUID(), kind: 'speed', factor: 1.5 })
  }

  // 4. Mute ("mute", "no audio", "silent", "silenciar")
  if (/\b(mute|muted|silent|no audio|remove audio|silenciar|sin audio)\b/i.test(lower)) {
    ops.push({ id: randomUUID(), kind: 'mute', enabled: true })
  }

  // 5. Fade ("fade", "loop")
  if (/\b(fade|loop|lobby|desvanecer|bucle)\b/i.test(lower)) {
    ops.push({ id: randomUUID(), kind: 'fade', inSec: 0.5, outSec: 0.5 })
  }

  // 6. Caption overlay ("caption 'Live Tonight'", "add text \"Doors Open 8PM\"", "subtítulo ...")
  const quotedCaption =
    /(?:caption|captions|subtitle|subtitles|text|title|texto|t[ií]tulo|subt[ií]tulos?)\s*(?::|=|reading|saying|with|con)?\s*["'“”]([^"'“”]{1,120})["'“”]/i.exec(
      clean,
    )
  if (quotedCaption) {
    const pos: VideoCaptionPosition = /\b(top|arriba)\b/i.test(lower)
      ? 'top'
      : /\b(center|middle|centro)\b/i.test(lower)
        ? 'center'
        : 'bottom'
    ops.push({ id: randomUUID(), kind: 'caption', text: quotedCaption[1].trim(), position: pos })
  } else if (/\b(add\s+captions?|add\s+subtitles?|agregar\s+subt[ií]tulos?)\b/i.test(lower)) {
    ops.push({ id: randomUUID(), kind: 'caption', text: 'Virvi Live', position: 'bottom' })
  }

  // 7. Logo overlay if requested and a defaultLogoAssetId was provided
  if (/\b(logo|watermark|marca\s+de\s+agua)\b/i.test(lower) && opts?.defaultLogoAssetId) {
    const corner: VideoLogoCorner = /\b(top[\s-]?left|arriba\s+izquierda)\b/i.test(lower)
      ? 'top_left'
      : /\b(bottom[\s-]?left|abajo\s+izquierda)\b/i.test(lower)
        ? 'bottom_left'
        : /\b(bottom[\s-]?right|abajo\s+derecha)\b/i.test(lower)
          ? 'bottom_right'
          : 'top_right'
    ops.push({
      id: randomUUID(),
      kind: 'logo',
      logoAssetId: opts.defaultLogoAssetId,
      corner,
      scalePct: 16,
    })
  }

  // Fallback: if nothing specific matched, propose a clean 16:9 screen optimization + subtle fade
  if (ops.length === 0) {
    ops.push({ id: randomUUID(), kind: 'trim', startSec: 0, endSec: Math.min(maxDur, 30) })
    ops.push({ id: randomUUID(), kind: 'fade', inSec: 0.5, outSec: 0.5 })
  }

  const labels = ops.map((op) => {
    switch (op.kind) {
      case 'trim':
        return `Trim ${op.startSec}s–${op.endSec}s`
      case 'aspect':
        return `${op.preset} (${op.fit})`
      case 'caption':
        return `Caption "${op.text}"`
      case 'logo':
        return `Logo (${op.corner.replace('_', ' ')})`
      case 'mute':
        return 'Mute audio'
      case 'speed':
        return `Speed ${op.factor}x`
      case 'fade':
        return `Fade ${op.inSec}s in / ${op.outSec}s out`
    }
  })

  return {
    summary: labels.join(' · '),
    operations: ops,
    sourceMeta: meta,
  }
}

/** Validates & normalizes untrusted client-edited operation lists before running FFmpeg. */
export function normalizeVideoEditOperations(raw: unknown, meta: VideoSourceMeta): VideoEditOperation[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10) {
    throw new AiMediaError(400, 'invalid_operations', 'Provide between 1 and 10 video edit operations.')
  }
  const maxDur = Math.max(0.5, Math.min(meta.durationSec, MAX_OUTPUT_DURATION_SEC))
  const out: VideoEditOperation[] = []

  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      throw new AiMediaError(400, 'invalid_operations', 'Each operation must be an object.')
    }
    const o = item as Record<string, unknown>
    const id = typeof o.id === 'string' && o.id.trim() ? o.id.trim().slice(0, 64) : randomUUID()

    switch (o.kind) {
      case 'trim': {
        const start = Number(o.startSec)
        const end = Number(o.endSec)
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
          throw new AiMediaError(400, 'invalid_trim', 'Trim requires valid startSec < endSec.')
        }
        const startSec = Math.max(0, Math.min(maxDur - 0.2, Math.round(start * 10) / 10))
        const endSec = Math.max(startSec + 0.2, Math.min(maxDur, Math.round(end * 10) / 10))
        out.push({ id, kind: 'trim', startSec, endSec })
        break
      }
      case 'aspect': {
        if (o.preset !== '16:9' && o.preset !== '9:16' && o.preset !== '1:1' && o.preset !== '2:1') {
          throw new AiMediaError(400, 'invalid_aspect', 'Aspect preset must be 16:9, 9:16, 1:1, or 2:1.')
        }
        const fit = o.fit === 'pad' ? 'pad' : 'crop'
        out.push({ id, kind: 'aspect', preset: o.preset, fit })
        break
      }
      case 'caption': {
        const text = typeof o.text === 'string' ? o.text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : ''
        if (!text || text.length > 140) {
          throw new AiMediaError(400, 'invalid_caption', 'Caption text must be 1–140 characters.')
        }
        const position: VideoCaptionPosition =
          o.position === 'top' || o.position === 'center' ? o.position : 'bottom'
        out.push({ id, kind: 'caption', text, position })
        break
      }
      case 'logo': {
        if (typeof o.logoAssetId !== 'string' || !isUuid(o.logoAssetId)) {
          throw new AiMediaError(400, 'invalid_logo', 'Logo overlay requires a valid owned image mediaAssetId.')
        }
        const corner: VideoLogoCorner =
          o.corner === 'top_left' || o.corner === 'bottom_left' || o.corner === 'bottom_right'
            ? o.corner
            : 'top_right'
        const scalePct = Math.max(6, Math.min(40, Math.round(Number(o.scalePct) || 16)))
        out.push({ id, kind: 'logo', logoAssetId: o.logoAssetId, corner, scalePct })
        break
      }
      case 'mute': {
        out.push({ id, kind: 'mute', enabled: true })
        break
      }
      case 'speed': {
        const factor = Number(o.factor)
        if (!Number.isFinite(factor) || factor < 0.5 || factor > 2.0) {
          throw new AiMediaError(400, 'invalid_speed', 'Speed factor must be between 0.5 and 2.0.')
        }
        out.push({ id, kind: 'speed', factor: Math.round(factor * 100) / 100 })
        break
      }
      case 'fade': {
        const inSec = Math.max(0, Math.min(5, Math.round((Number(o.inSec) || 0) * 10) / 10))
        const outSec = Math.max(0, Math.min(5, Math.round((Number(o.outSec) || 0) * 10) / 10))
        out.push({ id, kind: 'fade', inSec, outSec })
        break
      }
      default:
        throw new AiMediaError(400, 'invalid_operations', `Unsupported edit operation: ${String(o.kind)}.`)
    }
  }
  return out
}

/** Inspects an owned video asset and generates an editable video edit plan from natural language. */
export async function planVideoEdit(
  userId: string,
  assetId: string,
  prompt: string,
  defaultLogoAssetId?: string | null,
): Promise<VideoEditPlan> {
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.trim().length > 1000) {
    throw new AiMediaError(400, 'invalid_prompt', 'Enter an editing instruction (1–1,000 characters).')
  }
  const { data } = await readOwnedAssetBytes(userId, assetId, 'video', MAX_VIDEO_SOURCE_BYTES)
  const tmpDir = mkdtempSync(join(tmpdir(), 'virvi-vplan-'))
  try {
    const srcPath = join(tmpDir, 'input.mp4')
    writeFileSync(srcPath, data)
    const meta = await probeVideoFile(srcPath)
    return buildVideoEditPlanFromPrompt(prompt, meta, {
      defaultLogoAssetId: defaultLogoAssetId && isUuid(defaultLogoAssetId) ? defaultLogoAssetId : null,
    })
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
}

function baseName(filename: string): string {
  return filename.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'video'
}

/**
 * Updates every scene video element owned by `userId` referencing `oldUrl` to `newUrl`,
 * broadcasting real-time scene updates so screens across every world sync with zero redeploy.
 */
async function syncReplacedVideoAcrossScenes(userId: string, oldUrl: string, newUrl: string): Promise<number> {
  if (!oldUrl || oldUrl === newUrl) return 0
  const rows = await db
    .select({
      elementId: sceneElements.id,
      elementType: sceneElements.type,
      elementName: sceneElements.name,
      presetId: sceneElements.presetId,
      properties: sceneElements.properties,
      sceneId: scenes.id,
    })
    .from(sceneElements)
    .innerJoin(scenePresets, eq(scenePresets.id, sceneElements.presetId))
    .innerJoin(scenes, eq(scenes.id, scenePresets.sceneId))
    .where(and(eq(scenes.ownerId, userId), isNull(scenes.deletedAt), eq(sceneElements.type, 'video')))

  const syncedScenes = new Set<string>()
  for (const row of rows) {
    const props = (row.properties ?? {}) as Record<string, unknown>
    let changed = false
    const next: Record<string, unknown> = { ...props }

    for (const key of ['videoSrc', 'offSrc', 'src', 'liveSrc'] as const) {
      if (next[key] === oldUrl) {
        next[key] = newUrl
        changed = true
      }
    }
    if (Array.isArray(next.playlist)) {
      const updatedList = next.playlist.map((entry) => {
        if (entry === oldUrl) {
          changed = true
          return newUrl
        }
        if (entry && typeof entry === 'object' && (entry as Record<string, unknown>).url === oldUrl) {
          changed = true
          return { ...(entry as Record<string, unknown>), url: newUrl }
        }
        return entry
      })
      if (changed) next.playlist = updatedList
    }

    if (!changed) continue
    await db
      .update(sceneElements)
      .set({ properties: next, updatedAt: new Date() })
      .where(eq(sceneElements.id, row.elementId))

    syncedScenes.add(row.sceneId)
    await elementChanged({
      sceneId: row.sceneId,
      presetId: row.presetId,
      elementId: row.elementId,
      elementType: row.elementType,
      deleted: false,
    })
  }
  return syncedScenes.size
}

/**
 * Executes a validated list of video edit operations using FFmpeg and either stores a new
 * Media Library asset (`mode: 'new'`) or replaces the original in-place & syncs live screens (`mode: 'replace'`).
 */
export async function renderVideoEdit(
  userId: string,
  assetId: string,
  rawOperations: unknown,
  opts?: { mode?: 'new' | 'replace'; outputName?: string; prompt?: string },
) {
  const mode = opts?.mode === 'replace' ? 'replace' : 'new'
  const { asset, data } = await readOwnedAssetBytes(userId, assetId, 'video', MAX_VIDEO_SOURCE_BYTES)

  const tmpDir = mkdtempSync(join(tmpdir(), 'virvi-vedit-'))
  try {
    const srcPath = join(tmpDir, 'input.mp4')
    const outPath = join(tmpDir, 'output.mp4')
    writeFileSync(srcPath, data)

    const meta = await probeVideoFile(srcPath)
    const operations = normalizeVideoEditOperations(rawOperations, meta)

    const trimOp = operations.find((o): o is Extract<VideoEditOperation, { kind: 'trim' }> => o.kind === 'trim')
    const aspectOp = operations.find((o): o is Extract<VideoEditOperation, { kind: 'aspect' }> => o.kind === 'aspect')
    const captionOp = operations.find((o): o is Extract<VideoEditOperation, { kind: 'caption' }> => o.kind === 'caption')
    const logoOp = operations.find((o): o is Extract<VideoEditOperation, { kind: 'logo' }> => o.kind === 'logo')
    const muteOp = operations.find((o): o is Extract<VideoEditOperation, { kind: 'mute' }> => o.kind === 'mute')
    const speedOp = operations.find((o): o is Extract<VideoEditOperation, { kind: 'speed' }> => o.kind === 'speed')
    const fadeOp = operations.find((o): o is Extract<VideoEditOperation, { kind: 'fade' }> => o.kind === 'fade')

    const startSec = trimOp ? trimOp.startSec : 0
    const endSec = trimOp ? trimOp.endSec : Math.min(meta.durationSec, MAX_OUTPUT_DURATION_SEC)
    const rawSpanSec = Math.max(0.2, endSec - startSec)
    const speed = speedOp ? speedOp.factor : 1
    const finalDurSec = Math.max(0.2, Math.round((rawSpanSec / speed) * 10) / 10)
    if (finalDurSec > MAX_OUTPUT_DURATION_SEC) {
      throw new AiMediaError(400, 'duration_too_long', `Edited video exceeds maximum ${MAX_OUTPUT_DURATION_SEC}s duration.`)
    }

    const inputArgs: string[] = ['-y']
    if (trimOp) {
      inputArgs.push('-ss', String(startSec), '-to', String(endSec))
    }
    inputArgs.push('-i', srcPath)

    let logoPath: string | null = null
    if (logoOp) {
      const logoAsset = await readOwnedAssetBytes(userId, logoOp.logoAssetId, 'image', MAX_LOGO_BYTES)
      logoPath = join(tmpDir, 'logo.png')
      writeFileSync(logoPath, logoAsset.data)
      inputArgs.push('-i', logoPath)
    }

    // Build video filter chain
    const vFilters: string[] = []
    if (speed !== 1) {
      vFilters.push(`setpts=${(1 / speed).toFixed(4)}*PTS`)
    }
    if (aspectOp) {
      const { width, height } = ASPECT_DIMS[aspectOp.preset]
      if (aspectOp.fit === 'pad') {
        vFilters.push(
          `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
          `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`,
        )
      } else {
        vFilters.push(
          `scale=${width}:${height}:force_original_aspect_ratio=increase`,
          `crop=${width}:${height}`,
        )
      }
    } else {
      // Ensure even dimensions required by yuv420p / H.264
      vFilters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2')
    }

    if (captionOp) {
      const textFile = join(tmpDir, 'caption.txt')
      writeFileSync(textFile, captionOp.text, 'utf8')
      const yExpr =
        captionOp.position === 'top'
          ? 'h*0.08'
          : captionOp.position === 'center'
            ? '(h-text_h)/2'
            : 'h-text_h-h*0.08'
      const escapedPath = textFile.replace(/\\/g, '/').replace(/:/g, '\\:')
      const fontArg = FONT_CANDIDATES.find((f) => {
        try {
          readFileSync(f)
          return true
        } catch {
          return false
        }
      })
      const fontClause = fontArg ? `fontfile='${fontArg.replace(/:/g, '\\:')}':` : ''
      vFilters.push(
        `drawtext=${fontClause}textfile='${escapedPath}':fontcolor=white:fontsize=max(24\\,h/22):box=1:boxcolor=black@0.65:boxborderw=12:x=(w-text_w)/2:y=${yExpr}`,
      )
    }

    if (fadeOp) {
      if (fadeOp.inSec > 0) {
        vFilters.push(`fade=t=in:st=0:d=${Math.min(fadeOp.inSec, finalDurSec / 2).toFixed(2)}`)
      }
      if (fadeOp.outSec > 0) {
        const d = Math.min(fadeOp.outSec, finalDurSec / 2)
        const st = Math.max(0, finalDurSec - d)
        vFilters.push(`fade=t=out:st=${st.toFixed(2)}:d=${d.toFixed(2)}`)
      }
    }

    const filterComplexParts: string[] = []
    let finalVideoLabel = '0:v'
    if (logoPath && logoOp) {
      const baseChain = vFilters.length ? `[0:v]${vFilters.join(',')}[vbase]` : '[0:v]copy[vbase]'
      const targetW = aspectOp ? ASPECT_DIMS[aspectOp.preset].width : meta.width
      const logoW = Math.max(32, Math.round((targetW * logoOp.scalePct) / 100))
      const overlayPos =
        logoOp.corner === 'top_left'
          ? '24:24'
          : logoOp.corner === 'bottom_left'
            ? '24:H-h-24'
            : logoOp.corner === 'bottom_right'
              ? 'W-w-24:H-h-24'
              : 'W-w-24:24'
      filterComplexParts.push(
        baseChain,
        `[1:v]scale=${logoW}:-1[vlogo]`,
        `[vbase][vlogo]overlay=${overlayPos}:format=auto[vout]`,
      )
      finalVideoLabel = '[vout]'
    } else if (vFilters.length) {
      filterComplexParts.push(`[0:v]${vFilters.join(',')}[vout]`)
      finalVideoLabel = '[vout]'
    }

    const keepAudio = meta.hasAudio && !muteOp
    const aFilters: string[] = []
    if (keepAudio) {
      if (speed !== 1) aFilters.push(`atempo=${speed.toFixed(2)}`)
      if (fadeOp) {
        if (fadeOp.inSec > 0) aFilters.push(`afade=t=in:st=0:d=${Math.min(fadeOp.inSec, finalDurSec / 2).toFixed(2)}`)
        if (fadeOp.outSec > 0) {
          const d = Math.min(fadeOp.outSec, finalDurSec / 2)
          const st = Math.max(0, finalDurSec - d)
          aFilters.push(`afade=t=out:st=${st.toFixed(2)}:d=${d.toFixed(2)}`)
        }
      }
    }

    const ffmpegArgs: string[] = [...inputArgs]
    if (filterComplexParts.length) {
      if (keepAudio && aFilters.length) {
        filterComplexParts.push(`[0:a]${aFilters.join(',')}[aout]`)
        ffmpegArgs.push('-filter_complex', filterComplexParts.join(';'), '-map', finalVideoLabel, '-map', '[aout]')
      } else {
        ffmpegArgs.push('-filter_complex', filterComplexParts.join(';'), '-map', finalVideoLabel)
        if (keepAudio) ffmpegArgs.push('-map', '0:a?')
      }
    } else {
      ffmpegArgs.push('-map', '0:v')
      if (keepAudio) {
        ffmpegArgs.push('-map', '0:a?')
        if (aFilters.length) ffmpegArgs.push('-af', aFilters.join(','))
      }
    }

    if (!keepAudio) {
      ffmpegArgs.push('-an')
    } else {
      ffmpegArgs.push('-c:a', 'aac', '-b:a', '128k')
    }

    ffmpegArgs.push(
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '23',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      '-t', String(MAX_OUTPUT_DURATION_SEC),
      outPath,
    )

    try {
      await execFileAsync('ffmpeg', ffmpegArgs, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 })
    } catch (err: any) {
      const detail = typeof err?.stderr === 'string' ? err.stderr.slice(-300) : String(err?.message ?? 'ffmpeg failed')
      throw new AiMediaError(500, 'video_render_failed', `Video rendering failed: ${detail}`)
    }

    const outBuf = readFileSync(outPath)
    if (outBuf.length === 0 || outBuf.length > VIDEO_MAX_BYTES) {
      throw new AiMediaError(413, 'output_too_large', 'Rendered video exceeded the maximum allowed file size.')
    }

    const outMeta = await probeVideoFile(outPath)
    const editMetadata = {
      source: 'ai_video_edit',
      sourceAssetId: asset.id,
      ...(opts?.prompt ? { prompt: opts.prompt.slice(0, 400) } : {}),
      operations,
      width: outMeta.width,
      height: outMeta.height,
      duration: outMeta.durationSec,
    }

    if (mode === 'replace') {
      const storage = createStorage()
      const newKey = `${userId}/${randomUUID()}.mp4`
      const newUrl = await storage.upload(newKey, outBuf, 'video/mp4')
      const oldKey = asset.storageKey
      const oldUrl = asset.publicUrl

      const [updated] = await db
        .update(mediaAssets)
        .set({
          storageKey: newKey,
          publicUrl: newUrl,
          sizeBytes: outBuf.length,
          contentType: 'video/mp4',
          metadata: {
            ...((asset.metadata && typeof asset.metadata === 'object' ? asset.metadata : {}) as Record<string, unknown>),
            ...editMetadata,
          },
        })
        .where(eq(mediaAssets.id, asset.id))
        .returning()

      if (oldKey && oldKey !== newKey) {
        storage.delete(oldKey).catch(() => {})
      }

      const syncedScenes = oldUrl ? await syncReplacedVideoAcrossScenes(userId, oldUrl, newUrl) : 0
      return { asset: updated, mode: 'replace' as const, syncedScenes, meta: outMeta }
    }

    const filename = `${baseName(opts?.outputName || asset.filename)}-edit.mp4`
    try {
      const stored = await storeMedia(userId, {
        filename,
        contentType: 'video/mp4',
        data: outBuf,
        metadata: editMetadata,
      })
      return { asset: stored, mode: 'new' as const, syncedScenes: 0, meta: outMeta }
    } catch (err) {
      if (err instanceof StoreMediaError) {
        throw new AiMediaError(err.status, String(err.body.error ?? 'store_failed'), String(err.body.message ?? err.message))
      }
      throw err
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
}
