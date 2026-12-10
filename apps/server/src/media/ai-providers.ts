/**
 * Swappable AI image & short-video provider abstraction for Media Library and Design Studio (LIV-187).
 *
 * Image providers (auto-selected from env or chosen by the user):
 *   - `openai`  (OPENAI_API_KEY, default model `gpt-image-2.6-flare` — preferred default for images, reference-image editing)
 *   - `xai`     (XAI_API_KEY, default model `grok-imagine-image-2.0` — Grok Imagine image generation & JSON edits)
 *   - `gemini`  (GEMINI_API_KEY, default model `imagen-3.0-generate-002` — Imagen 3 REST API)
 *
 * Video providers (auto-selected from env or chosen by the user):
 *   - `xai`       (XAI_API_KEY, default model `grok-imagine-video-1.5` — preferred default for short video, async polling)
 *   - `fal`       (FAL_KEY, default model `fal-ai/kling-video/v1.6/standard/text-to-video`)
 *   - `replicate` (REPLICATE_API_TOKEN, default model `minimax/video-01`)
 *
 * All providers run behind one internal interface so models/vendors can be swapped without touching routes or UI.
 */

import { isIP } from 'node:net'
import { fetch as undiciFetch } from 'undici'
import { guardedAgent, readBoundedResponseBytes } from '../net/public-agent.js'
import { isPrivateAddress, isPrivateHostname } from '../net/public-url.js'
import { VIDEO_MAX_BYTES } from '../storage/upload-policy.js'

export type AiMediaKind = 'image' | 'video'

export type AiMediaPresetId = 'screen' | 'billboard' | 'beat' | 'vertical' | 'texture'

export interface AiMediaPresetDef {
  id: AiMediaPresetId
  aspectRatio: '16:9' | '1:1' | '9:16'
  width: number
  height: number
  openaiSize: '1536x1024' | '1024x1024' | '1024x1536'
  supportsVideo: boolean
}

export const AI_MEDIA_PRESETS: readonly AiMediaPresetDef[] = [
  { id: 'screen', aspectRatio: '16:9', width: 1536, height: 1024, openaiSize: '1536x1024', supportsVideo: true },
  { id: 'billboard', aspectRatio: '16:9', width: 1536, height: 1024, openaiSize: '1536x1024', supportsVideo: true },
  { id: 'beat', aspectRatio: '1:1', width: 1024, height: 1024, openaiSize: '1024x1024', supportsVideo: false },
  { id: 'vertical', aspectRatio: '9:16', width: 1024, height: 1536, openaiSize: '1024x1536', supportsVideo: true },
  { id: 'texture', aspectRatio: '1:1', width: 1024, height: 1024, openaiSize: '1024x1024', supportsVideo: false },
] as const

export const isAiMediaPreset = (v: unknown): v is AiMediaPresetId =>
  typeof v === 'string' && AI_MEDIA_PRESETS.some((p) => p.id === v)

export const getAiMediaPreset = (id: AiMediaPresetId): AiMediaPresetDef =>
  AI_MEDIA_PRESETS.find((p) => p.id === id) ?? AI_MEDIA_PRESETS[0]

export interface AiGeneratedBuffer {
  data: Buffer
  contentType: string
  width: number
  height: number
  revisedPrompt?: string
}

export interface AiImageRequest {
  prompt: string
  preset: AiMediaPresetDef
  count: number
  style?: string | null
  referenceImage?: { data: Buffer; contentType: string; filename: string } | null
}

export interface AiVideoRequest {
  prompt: string
  preset: AiMediaPresetDef
  style?: string | null
  durationSeconds?: number
  referenceImageUrl?: string | null
}

export interface AiProviderOption {
  id: string
  label: string
  model: string
}

export interface AiImageProvider {
  readonly id: string
  readonly label?: string
  readonly model: string
  generateImages(req: AiImageRequest): Promise<AiGeneratedBuffer[]>
}

export interface AiVideoProvider {
  readonly id: string
  readonly label?: string
  readonly model: string
  generateVideo(req: AiVideoRequest): Promise<AiGeneratedBuffer>
}

/** Thrown when an upstream AI provider rejects a prompt or output under its safety/moderation policy. */
export class AiModerationRefusalError extends Error {
  constructor(message = 'Your prompt was rejected by the AI safety filter.') {
    super(message)
    this.name = 'AiModerationRefusalError'
  }
}

/** Thrown when an upstream AI provider fails transiently or returns an unusable payload. */
export class AiProviderError extends Error {
  constructor(message: string, public readonly statusCode = 502) {
    super(message)
    this.name = 'AiProviderError'
  }
}

const PROVIDER_TIMEOUT_MS = 90_000
const VIDEO_TIMEOUT_MS = 180_000

const STYLE_HINTS: Record<string, string> = {
  neon_club: 'Vibrant cyberpunk neon club lighting, sleek futuristic atmosphere, crisp contrast.',
  gallery: 'Clean contemporary art gallery lighting, refined editorial composition.',
  festival: 'Warm high-energy music festival lighting, rich colors, dynamic atmosphere.',
  minimal: 'Clean minimalist modern aesthetic, uncluttered composition, balanced negative space.',
  pixel: 'Crisp retro pixel-art aesthetic, clean palette, stylized game graphics.',
  cinematic: 'Cinematic dramatic lighting, filmic depth and atmospheric detail.',
}

export function buildProviderPrompt(prompt: string, preset: AiMediaPresetDef, style?: string | null): string {
  const parts: string[] = [prompt.trim()]
  if (preset.id === 'texture') {
    parts.push('Create a clean, flat, usable 3D texture or surface decal with even lighting and no perspective distortion.')
  } else if (preset.id === 'beat') {
    parts.push('Centered square emblem composition suitable for a collectible badge artwork.')
  } else if (preset.id === 'billboard') {
    parts.push('Bold wide-format visual designed to read clearly on an in-world billboard.')
  }
  if (style && STYLE_HINTS[style]) {
    parts.push(STYLE_HINTS[style])
  }
  return parts.join(' ')
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      throw new AiProviderError('The AI provider timed out. Your credits have been refunded.', 504)
    }
    throw new AiProviderError('Could not reach the AI media provider.', 502)
  } finally {
    clearTimeout(timer)
  }
}

const mediaDownloadAgent = guardedAgent()

/**
 * Defense-in-depth SSRF guard for upstream AI media download URLs:
 * requires HTTPS, rejects credentials and control chars, and refuses loopback, private RFC1918,
 * CGNAT (100.64/10), IPv4-mapped IPv6 (::ffff:127.0.0.1), link-local/cloud-metadata, and internal hostnames.
 * Actual network fetches also route through `guardedAgent()` to block DNS rebinding at connect time.
 */
export function assertSafeExternalMediaUrl(rawUrl: string): URL {
  if (typeof rawUrl !== 'string' || /[\u0000-\u001f\u007f]/.test(rawUrl)) {
    throw new AiProviderError('AI provider returned an invalid media URL.', 502)
  }
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new AiProviderError('AI provider returned an invalid media URL.', 502)
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new AiProviderError('AI provider returned a disallowed media URL.', 502)
  }
  const bareHost = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '')
  if (!bareHost || isPrivateHostname(bareHost) || (isIP(bareHost) && isPrivateAddress(bareHost))) {
    throw new AiProviderError('AI provider returned a disallowed media host.', 502)
  }
  return parsed
}

async function downloadBoundedBytes(url: string, maxBytes: number, timeoutMs: number): Promise<Buffer> {
  const safe = assertSafeExternalMediaUrl(url)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let res: Awaited<ReturnType<typeof undiciFetch>>
  try {
    res = await undiciFetch(safe.toString(), {
      method: 'GET',
      redirect: 'error',
      dispatcher: mediaDownloadAgent,
      signal: controller.signal,
    })
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      throw new AiProviderError('The AI provider timed out. Your credits have been refunded.', 504)
    }
    throw new AiProviderError('Could not reach the AI media provider.', 502)
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {})
    throw new AiProviderError(`Failed to download generated media (${res.status}).`, 502)
  }
  const buf = await readBoundedResponseBytes(res, maxBytes)
  if (!buf) {
    throw new AiProviderError('Generated media payload was empty or exceeded maximum allowed file size.', 502)
  }
  return buf
}

export function detectImageContentType(data: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' {
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    data.length >= 12 &&
    data[0] === 0x52 &&
    data[1] === 0x49 &&
    data[2] === 0x46 &&
    data[3] === 0x46 &&
    data[8] === 0x57 &&
    data[9] === 0x45 &&
    data[10] === 0x42 &&
    data[11] === 0x50
  ) {
    return 'image/webp'
  }
  return 'image/png'
}

// ── OpenAI Image Provider (gpt-image-2.6-flare / gpt-image-2.6-sunburst) ────

export class OpenAiImageProvider implements AiImageProvider {
  readonly id = 'openai'
  readonly label = 'OpenAI'
  readonly model: string
  private readonly apiKey: string
  private readonly baseUrl: string

  constructor(
    apiKey: string,
    model = process.env.OPENAI_IMAGE_MODEL?.trim() || process.env.AI_IMAGE_MODEL?.trim() || 'gpt-image-2.6-flare',
  ) {
    this.apiKey = apiKey
    this.model = model
    this.baseUrl = (process.env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '')
  }

  async generateImages(req: AiImageRequest): Promise<AiGeneratedBuffer[]> {
    const prompt = buildProviderPrompt(req.prompt, req.preset, req.style)
    let res: Response

    if (req.referenceImage) {
      const form = new FormData()
      form.append('model', this.model)
      form.append('prompt', prompt)
      form.append('n', String(req.count))
      form.append('size', req.preset.openaiSize)
      form.append(
        'image',
        new Blob([new Uint8Array(req.referenceImage.data)], { type: req.referenceImage.contentType }),
        req.referenceImage.filename || 'reference.png',
      )
      res = await fetchWithTimeout(
        `${this.baseUrl}/images/edits`,
        { method: 'POST', headers: { Authorization: `Bearer ${this.apiKey}` }, body: form },
        PROVIDER_TIMEOUT_MS,
      )
    } else {
      res = await fetchWithTimeout(
        `${this.baseUrl}/images/generations`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: this.model,
            prompt,
            n: req.count,
            size: req.preset.openaiSize,
            output_format: 'png',
          }),
        },
        PROVIDER_TIMEOUT_MS,
      )
    }

    const body = (await res.json().catch(() => null)) as {
      data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>
      error?: { code?: string; type?: string; message?: string }
    } | null

    if (!res.ok) {
      const code = body?.error?.code ?? ''
      const msg = body?.error?.message ?? ''
      if (
        code === 'content_policy_violation' ||
        code === 'moderation_blocked' ||
        /safety|policy|moderat/i.test(msg)
      ) {
        throw new AiModerationRefusalError('Your prompt was rejected by the AI provider safety filter.')
      }
      throw new AiProviderError(msg || `Image generation failed (${res.status}).`, 502)
    }

    const items = body?.data ?? []
    if (items.length === 0) throw new AiProviderError('AI provider returned no images.', 502)

    const out: AiGeneratedBuffer[] = []
    for (const item of items) {
      let data: Buffer
      if (item.b64_json) {
        data = Buffer.from(item.b64_json, 'base64')
      } else if (item.url) {
        data = await downloadBoundedBytes(item.url, 20 * 1024 * 1024, PROVIDER_TIMEOUT_MS)
      } else {
        continue
      }
      out.push({
        data,
        contentType: detectImageContentType(data),
        width: req.preset.width,
        height: req.preset.height,
        revisedPrompt: item.revised_prompt,
      })
    }
    if (out.length === 0) throw new AiProviderError('AI provider returned no image data.', 502)
    return out
  }
}

// ── Google Gemini / Imagen Provider ─────────────────────────────────────────

export class GeminiImageProvider implements AiImageProvider {
  readonly id = 'gemini'
  readonly label = 'Google Imagen'
  readonly model: string
  private readonly apiKey: string

  constructor(apiKey: string, model = process.env.AI_IMAGE_MODEL?.trim() || 'imagen-3.0-generate-002') {
    this.apiKey = apiKey
    this.model = model
  }

  async generateImages(req: AiImageRequest): Promise<AiGeneratedBuffer[]> {
    const prompt = buildProviderPrompt(req.prompt, req.preset, req.style)
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:predict?key=${encodeURIComponent(this.apiKey)}`
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instances: [{ prompt }],
          parameters: {
            sampleCount: req.count,
            aspectRatio: req.preset.aspectRatio,
            personGeneration: 'allow_adult',
            outputOptions: { mimeType: 'image/png' },
          },
        }),
      },
      PROVIDER_TIMEOUT_MS,
    )

    const body = (await res.json().catch(() => null)) as {
      predictions?: Array<{ bytesBase64Encoded?: string; mimeType?: string; raiFilteredReason?: string }>
      error?: { message?: string; status?: string }
    } | null

    if (!res.ok) {
      const msg = body?.error?.message ?? ''
      if (/safety|policy|blocked|filtered/i.test(msg)) {
        throw new AiModerationRefusalError('Your prompt was rejected by the AI provider safety filter.')
      }
      throw new AiProviderError(msg || `Imagen generation failed (${res.status}).`, 502)
    }

    const preds = body?.predictions ?? []
    if (preds.length > 0 && preds.every((p) => !p.bytesBase64Encoded && p.raiFilteredReason)) {
      throw new AiModerationRefusalError('Your prompt was filtered by the AI provider safety filter.')
    }

    const out: AiGeneratedBuffer[] = []
    for (const p of preds) {
      if (!p.bytesBase64Encoded) continue
      out.push({
        data: Buffer.from(p.bytesBase64Encoded, 'base64'),
        contentType: p.mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png',
        width: req.preset.width,
        height: req.preset.height,
      })
    }
    if (out.length === 0) throw new AiProviderError('AI provider returned no images.', 502)
    return out
  }
}

// ── Fal Short-Video Provider ────────────────────────────────────────────────

export class FalVideoProvider implements AiVideoProvider {
  readonly id = 'fal'
  readonly label = 'Fal'
  readonly model: string
  private readonly apiKey: string

  constructor(apiKey: string, model = process.env.AI_VIDEO_MODEL?.trim() || 'fal-ai/kling-video/v1.6/standard/text-to-video') {
    this.apiKey = apiKey
    this.model = model
  }

  async generateVideo(req: AiVideoRequest): Promise<AiGeneratedBuffer> {
    const prompt = buildProviderPrompt(req.prompt, req.preset, req.style)
    const payload: Record<string, unknown> = {
      prompt,
      aspect_ratio: req.preset.aspectRatio,
      duration: String(req.durationSeconds ?? 5),
    }
    if (req.referenceImageUrl) payload.image_url = req.referenceImageUrl

    const res = await fetchWithTimeout(
      `https://fal.run/${this.model}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Key ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      },
      VIDEO_TIMEOUT_MS,
    )

    const body = (await res.json().catch(() => null)) as {
      video?: { url?: string }
      detail?: string | Array<{ msg?: string }>
    } | null

    if (!res.ok) {
      const detail = typeof body?.detail === 'string' ? body.detail : body?.detail?.[0]?.msg ?? ''
      if (/safety|nsfw|content_policy|moderat/i.test(detail)) {
        throw new AiModerationRefusalError('Your video prompt was rejected by the AI provider safety filter.')
      }
      throw new AiProviderError(detail || `Video generation failed (${res.status}).`, 502)
    }

    const videoUrl = body?.video?.url
    if (!videoUrl) throw new AiProviderError('Video provider did not return a video URL.', 502)
    const data = await downloadBoundedBytes(videoUrl, VIDEO_MAX_BYTES, VIDEO_TIMEOUT_MS)
    return { data, contentType: 'video/mp4', width: req.preset.width, height: req.preset.height }
  }
}

// ── Replicate Short-Video Provider ──────────────────────────────────────────

export class ReplicateVideoProvider implements AiVideoProvider {
  readonly id = 'replicate'
  readonly label = 'Replicate'
  readonly model: string
  private readonly apiToken: string

  constructor(apiToken: string, model = process.env.AI_VIDEO_MODEL?.trim() || 'minimax/video-01') {
    this.apiToken = apiToken
    this.model = model
  }

  async generateVideo(req: AiVideoRequest): Promise<AiGeneratedBuffer> {
    const prompt = buildProviderPrompt(req.prompt, req.preset, req.style)
    const input: Record<string, unknown> = { prompt }
    if (req.referenceImageUrl) input.first_frame_image = req.referenceImageUrl

    const res = await fetchWithTimeout(
      `https://api.replicate.com/v1/models/${this.model}/predictions`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiToken}`,
          'Content-Type': 'application/json',
          Prefer: 'wait=60',
        },
        body: JSON.stringify({ input }),
      },
      VIDEO_TIMEOUT_MS,
    )

    const body = (await res.json().catch(() => null)) as {
      status?: string
      output?: string | string[]
      error?: string
      detail?: string
    } | null

    if (!res.ok || body?.status === 'failed' || body?.status === 'canceled') {
      const msg = body?.error || body?.detail || ''
      if (/nsfw|safety|policy|moderat/i.test(msg)) {
        throw new AiModerationRefusalError('Your video prompt was rejected by the AI provider safety filter.')
      }
      throw new AiProviderError(msg || `Video generation failed (${res.status}).`, 502)
    }

    const videoUrl = Array.isArray(body?.output) ? body.output[0] : body?.output
    if (!videoUrl || typeof videoUrl !== 'string') {
      throw new AiProviderError('Video provider did not return a completed clip in time.', 504)
    }
    const data = await downloadBoundedBytes(videoUrl, VIDEO_MAX_BYTES, VIDEO_TIMEOUT_MS)
    return { data, contentType: 'video/mp4', width: req.preset.width, height: req.preset.height }
  }
}

// ── xAI Grok Imagine Image Provider (grok-imagine-image-2.0) ────────────────

export class XaiImageProvider implements AiImageProvider {
  readonly id = 'xai'
  readonly label = 'Grok (xAI)'
  readonly model: string
  private readonly apiKey: string
  private readonly baseUrl: string

  constructor(
    apiKey: string,
    model = process.env.XAI_IMAGE_MODEL?.trim() || 'grok-imagine-image-2.0',
    baseUrl = process.env.XAI_BASE_URL?.trim() || 'https://api.x.ai/v1',
  ) {
    this.apiKey = apiKey
    this.model = model
    this.baseUrl = baseUrl.replace(/\/+$/, '')
  }

  async generateImages(req: AiImageRequest): Promise<AiGeneratedBuffer[]> {
    const prompt = buildProviderPrompt(req.prompt, req.preset, req.style)
    const isEdit = Boolean(req.referenceImage)
    const endpoint = isEdit ? `${this.baseUrl}/images/edits` : `${this.baseUrl}/images/generations`

    const payload: Record<string, unknown> = {
      model: this.model,
      prompt,
      aspect_ratio: req.preset.aspectRatio,
      n: req.count,
      response_format: 'b64_json',
    }
    if (req.referenceImage) {
      const mime = req.referenceImage.contentType || 'image/png'
      payload.image = {
        url: `data:${mime};base64,${req.referenceImage.data.toString('base64')}`,
        type: 'image_url',
      }
    }

    const res = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      },
      PROVIDER_TIMEOUT_MS,
    )

    const body = (await res.json().catch(() => null)) as {
      data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>
      error?: { code?: string; message?: string } | string
    } | null

    if (!res.ok) {
      const errObj = typeof body?.error === 'object' ? body.error : null
      const code = errObj?.code ?? ''
      const msg = typeof body?.error === 'string' ? body.error : (errObj?.message ?? '')
      if (
        code === 'content_policy_violation' ||
        code === 'moderation_blocked' ||
        /safety|policy|moderat|nsfw|blocked/i.test(msg)
      ) {
        throw new AiModerationRefusalError('Your prompt was rejected by the AI provider safety filter.')
      }
      throw new AiProviderError(msg || `Grok image generation failed (${res.status}).`, 502)
    }

    const items = body?.data ?? []
    if (items.length === 0) throw new AiProviderError('AI provider returned no images.', 502)

    const out: AiGeneratedBuffer[] = []
    for (const item of items) {
      let data: Buffer
      if (item.b64_json) {
        data = Buffer.from(item.b64_json, 'base64')
      } else if (item.url) {
        data = await downloadBoundedBytes(item.url, 20 * 1024 * 1024, PROVIDER_TIMEOUT_MS)
      } else {
        continue
      }
      out.push({
        data,
        contentType: detectImageContentType(data),
        width: req.preset.width,
        height: req.preset.height,
        revisedPrompt: item.revised_prompt,
      })
    }
    if (out.length === 0) throw new AiProviderError('AI provider returned no image data.', 502)
    return out
  }
}

// ── xAI Grok Imagine Short-Video Provider (grok-imagine-video-1.5) ──────────

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class XaiVideoProvider implements AiVideoProvider {
  readonly id = 'xai'
  readonly label = 'Grok (xAI)'
  readonly model: string
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly pollIntervalMs: number
  private readonly downloadMedia: (url: string, maxBytes: number, timeoutMs: number) => Promise<Buffer>

  constructor(
    apiKey: string,
    model = process.env.XAI_VIDEO_MODEL?.trim() || 'grok-imagine-video-1.5',
    opts: {
      baseUrl?: string
      pollIntervalMs?: number
      downloadMedia?: (url: string, maxBytes: number, timeoutMs: number) => Promise<Buffer>
    } = {},
  ) {
    this.apiKey = apiKey
    this.model = model
    this.baseUrl = (opts.baseUrl || process.env.XAI_BASE_URL?.trim() || 'https://api.x.ai/v1').replace(/\/+$/, '')
    this.pollIntervalMs = opts.pollIntervalMs ?? 4_000
    this.downloadMedia = opts.downloadMedia ?? downloadBoundedBytes
  }

  async generateVideo(req: AiVideoRequest): Promise<AiGeneratedBuffer> {
    const prompt = buildProviderPrompt(req.prompt, req.preset, req.style)
    const payload: Record<string, unknown> = {
      model: this.model,
      prompt,
      duration: Math.max(1, Math.min(15, Math.round(req.durationSeconds ?? 5))),
      aspect_ratio: req.preset.aspectRatio,
      resolution: '720p',
    }
    if (req.referenceImageUrl) {
      payload.image = { url: req.referenceImageUrl }
    }

    const startRes = await fetchWithTimeout(
      `${this.baseUrl}/videos/generations`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      },
      PROVIDER_TIMEOUT_MS,
    )

    const startBody = (await startRes.json().catch(() => null)) as {
      request_id?: string
      id?: string
      error?: { message?: string; code?: string } | string
    } | null

    if (!startRes.ok) {
      const msg = typeof startBody?.error === 'string' ? startBody.error : (startBody?.error?.message ?? '')
      if (/safety|policy|moderat|nsfw|blocked/i.test(msg)) {
        throw new AiModerationRefusalError('Your video prompt was rejected by the AI provider safety filter.')
      }
      throw new AiProviderError(msg || `Grok video generation failed (${startRes.status}).`, 502)
    }

    const requestId = startBody?.request_id || startBody?.id
    if (!requestId) {
      throw new AiProviderError('Grok video provider did not return a request_id.', 502)
    }

    const deadline = Date.now() + VIDEO_TIMEOUT_MS
    while (Date.now() < deadline) {
      const remainingMs = Math.max(2_000, deadline - Date.now())
      const pollRes = await fetchWithTimeout(
        `${this.baseUrl}/videos/${encodeURIComponent(requestId)}`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${this.apiKey}` },
        },
        Math.min(30_000, remainingMs),
      )

      const pollBody = (await pollRes.json().catch(() => null)) as {
        status?: string
        video?: { url?: string }
        error?: { message?: string; code?: string } | string
      } | null

      if (!pollRes.ok) {
        const msg = typeof pollBody?.error === 'string' ? pollBody.error : (pollBody?.error?.message ?? '')
        if (/safety|policy|moderat|nsfw|blocked/i.test(msg)) {
          throw new AiModerationRefusalError('Your video prompt was rejected by the AI provider safety filter.')
        }
        throw new AiProviderError(msg || `Grok video status check failed (${pollRes.status}).`, 502)
      }

      const status = (pollBody?.status ?? '').toLowerCase()
      if (status === 'done' || status === 'completed' || pollBody?.video?.url) {
        const videoUrl = pollBody?.video?.url
        if (!videoUrl) {
          throw new AiProviderError('Grok video provider completed without a video URL.', 502)
        }
        const data = await this.downloadMedia(videoUrl, VIDEO_MAX_BYTES, Math.min(60_000, Math.max(10_000, deadline - Date.now())))
        return { data, contentType: 'video/mp4', width: req.preset.width, height: req.preset.height }
      }

      if (status === 'moderated' || status === 'rejected') {
        throw new AiModerationRefusalError('Your video prompt was rejected by the AI provider safety filter.')
      }
      if (status === 'failed' || status === 'expired' || status === 'canceled') {
        const msg = typeof pollBody?.error === 'string' ? pollBody.error : (pollBody?.error?.message ?? '')
        if (/safety|policy|moderat|nsfw|blocked/i.test(msg)) {
          throw new AiModerationRefusalError('Your video prompt was rejected by the AI provider safety filter.')
        }
        throw new AiProviderError(msg || `Grok video generation ${status}.`, 502)
      }

      await sleepMs(Math.min(this.pollIntervalMs, Math.max(0, deadline - Date.now())))
    }

    throw new AiProviderError('Grok video generation timed out. Your credits have been refunded.', 504)
  }
}

// ── Provider Resolution & Test Overrides ────────────────────────────────────

const PROVIDER_LABELS: Record<string, string> = {
  openai: 'OpenAI',
  xai: 'Grok (xAI)',
  gemini: 'Google Imagen',
  fal: 'Fal',
  replicate: 'Replicate',
}

function labelFor(p: { id: string; label?: string }): string {
  return p.label || PROVIDER_LABELS[p.id] || p.id
}

let testImageProvider: AiImageProvider | null | undefined = undefined
let testVideoProvider: AiVideoProvider | null | undefined = undefined
let testImageProviders: AiImageProvider[] | undefined = undefined
let testVideoProviders: AiVideoProvider[] | undefined = undefined

/** Tests only: override the active AI image provider (`null` disables, `undefined` restores env resolution). */
export function setAiImageProviderForTest(provider: AiImageProvider | null | undefined): void {
  testImageProvider = provider
  testImageProviders = undefined
}

/** Tests only: override the active AI video provider (`null` disables, `undefined` restores env resolution). */
export function setAiVideoProviderForTest(provider: AiVideoProvider | null | undefined): void {
  testVideoProvider = provider
  testVideoProviders = undefined
}

/** Tests only: override the list of configured AI image providers (first entry is default). */
export function setAiImageProvidersForTest(providers: AiImageProvider[] | undefined): void {
  testImageProviders = providers
  testImageProvider = undefined
}

/** Tests only: override the list of configured AI video providers (first entry is default). */
export function setAiVideoProvidersForTest(providers: AiVideoProvider[] | undefined): void {
  testVideoProviders = providers
  testVideoProvider = undefined
}

function configuredImageProviders(): AiImageProvider[] {
  if (testImageProviders !== undefined) return testImageProviders
  if (testImageProvider !== undefined) return testImageProvider ? [testImageProvider] : []

  const openaiKey = process.env.OPENAI_API_KEY?.trim()
  const xaiKey = process.env.XAI_API_KEY?.trim()
  const geminiKey = process.env.GEMINI_API_KEY?.trim()
  const forced = process.env.AI_IMAGE_PROVIDER?.trim().toLowerCase()

  const list: AiImageProvider[] = []
  if (openaiKey) list.push(new OpenAiImageProvider(openaiKey))
  if (xaiKey) list.push(new XaiImageProvider(xaiKey))
  if (geminiKey) list.push(new GeminiImageProvider(geminiKey))

  if (forced) {
    const idx = list.findIndex((p) => p.id === forced)
    if (idx > 0) {
      const [preferred] = list.splice(idx, 1)
      list.unshift(preferred)
    } else if (idx === -1) {
      return []
    }
  }
  return list
}

function configuredVideoProviders(): AiVideoProvider[] {
  if (testVideoProviders !== undefined) return testVideoProviders
  if (testVideoProvider !== undefined) return testVideoProvider ? [testVideoProvider] : []

  const xaiKey = process.env.XAI_API_KEY?.trim()
  const falKey = process.env.FAL_KEY?.trim()
  const replicateToken = process.env.REPLICATE_API_TOKEN?.trim()
  const forced = process.env.AI_VIDEO_PROVIDER?.trim().toLowerCase()

  const list: AiVideoProvider[] = []
  if (xaiKey) list.push(new XaiVideoProvider(xaiKey))
  if (falKey) list.push(new FalVideoProvider(falKey))
  if (replicateToken) list.push(new ReplicateVideoProvider(replicateToken))

  if (forced) {
    const idx = list.findIndex((p) => p.id === forced)
    if (idx > 0) {
      const [preferred] = list.splice(idx, 1)
      list.unshift(preferred)
    } else if (idx === -1) {
      return []
    }
  }
  return list
}

export function listAiImageProviders(): AiProviderOption[] {
  return configuredImageProviders().map((p) => ({ id: p.id, label: labelFor(p), model: p.model }))
}

export function listAiVideoProviders(): AiProviderOption[] {
  return configuredVideoProviders().map((p) => ({ id: p.id, label: labelFor(p), model: p.model }))
}

export function resolveAiImageProvider(requestedId?: string | null): AiImageProvider | null {
  const list = configuredImageProviders()
  if (requestedId) {
    const clean = requestedId.trim().toLowerCase()
    return list.find((p) => p.id === clean) ?? null
  }
  return list[0] ?? null
}

export function resolveAiVideoProvider(requestedId?: string | null): AiVideoProvider | null {
  const list = configuredVideoProviders()
  if (requestedId) {
    const clean = requestedId.trim().toLowerCase()
    return list.find((p) => p.id === clean) ?? null
  }
  return list[0] ?? null
}
