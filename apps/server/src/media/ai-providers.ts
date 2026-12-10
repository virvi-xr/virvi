/**
 * Swappable AI image & short-video provider abstraction for Media Library and Design Studio (LIV-187).
 *
 * Image providers (auto-selected from env or explicit `AI_IMAGE_PROVIDER`):
 *   - `openai`  (OPENAI_API_KEY, default model `gpt-image-1` — commercial use, built-in moderation, reference-image editing)
 *   - `gemini`  (GEMINI_API_KEY, default model `imagen-3.0-generate-002` — Imagen 3 REST API)
 *
 * Video providers (auto-selected from env or explicit `AI_VIDEO_PROVIDER`):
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

export interface AiImageProvider {
  readonly id: string
  readonly model: string
  generateImages(req: AiImageRequest): Promise<AiGeneratedBuffer[]>
}

export interface AiVideoProvider {
  readonly id: string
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

// ── OpenAI Image Provider (gpt-image-1 / dall-e-3) ──────────────────────────

export class OpenAiImageProvider implements AiImageProvider {
  readonly id = 'openai'
  readonly model: string
  private readonly apiKey: string
  private readonly baseUrl: string

  constructor(apiKey: string, model = process.env.AI_IMAGE_MODEL?.trim() || 'gpt-image-1') {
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
        contentType: 'image/png',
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

// ── Provider Resolution & Test Overrides ────────────────────────────────────

let testImageProvider: AiImageProvider | null | undefined = undefined
let testVideoProvider: AiVideoProvider | null | undefined = undefined

/** Tests only: override the active AI image provider (`null` disables, `undefined` restores env resolution). */
export function setAiImageProviderForTest(provider: AiImageProvider | null | undefined): void {
  testImageProvider = provider
}

/** Tests only: override the active AI video provider (`null` disables, `undefined` restores env resolution). */
export function setAiVideoProviderForTest(provider: AiVideoProvider | null | undefined): void {
  testVideoProvider = provider
}

export function resolveAiImageProvider(): AiImageProvider | null {
  if (testImageProvider !== undefined) return testImageProvider
  const forced = process.env.AI_IMAGE_PROVIDER?.trim().toLowerCase()
  const openaiKey = process.env.OPENAI_API_KEY?.trim()
  const geminiKey = process.env.GEMINI_API_KEY?.trim()

  if (forced === 'openai') return openaiKey ? new OpenAiImageProvider(openaiKey) : null
  if (forced === 'gemini') return geminiKey ? new GeminiImageProvider(geminiKey) : null
  if (openaiKey) return new OpenAiImageProvider(openaiKey)
  if (geminiKey) return new GeminiImageProvider(geminiKey)
  return null
}

export function resolveAiVideoProvider(): AiVideoProvider | null {
  if (testVideoProvider !== undefined) return testVideoProvider
  const forced = process.env.AI_VIDEO_PROVIDER?.trim().toLowerCase()
  const falKey = process.env.FAL_KEY?.trim()
  const replicateToken = process.env.REPLICATE_API_TOKEN?.trim()

  if (forced === 'fal') return falKey ? new FalVideoProvider(falKey) : null
  if (forced === 'replicate') return replicateToken ? new ReplicateVideoProvider(replicateToken) : null
  if (falKey) return new FalVideoProvider(falKey)
  if (replicateToken) return new ReplicateVideoProvider(replicateToken)
  return null
}
