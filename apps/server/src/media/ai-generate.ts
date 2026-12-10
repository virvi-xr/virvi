/**
 * AI Media Studio service (LIV-187):
 * - Pre-generation pricing & quota quotes (Studio credits + daily cap + LIV-91 guest trial limits)
 * - Virvi deterministic prompt safety screen (LIV-34) + provider safety moderation
 * - Atomic Studio credit deduction with automatic refund on provider failure or moderation refusal
 * - Bounded per-user preview candidate cache so users can inspect multiple options and save the ones they like
 * - Persistence into R2 / local storage via `storeMedia()` with server-enforced AI provenance metadata
 */

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { and, eq, gte, inArray, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { aiMediaGenerations, mediaAssets } from '../db/schema.js'
import { config } from '../config.js'
import { isUuid } from '../auth/scene-from.js'
import { addCredit, creditBalance, takeCredit } from '../studio/credit.js'
import { isTrialUser } from '../studio/quota.js'
import { screenUploadDeterministic } from '../moderation/content-reports.js'
import { LocalStorage, createStorage, resolveStorageProvider } from '../storage/index.js'
import { readBoundedResponseBytes } from '../net/public-agent.js'
import { storeMedia, StoreMediaError } from './store.js'
import {
  AI_MEDIA_PRESETS,
  AiModerationRefusalError,
  AiProviderError,
  getAiMediaPreset,
  isAiMediaPreset,
  listAiImageProviders,
  listAiVideoProviders,
  resolveAiImageProvider,
  resolveAiVideoProvider,
  type AiMediaKind,
  type AiMediaPresetId,
} from './ai-providers.js'

export class AiMediaError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public extra?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'AiMediaError'
  }
}

const CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/
const ALLOWED_STYLES = new Set(['neon_club', 'gallery', 'festival', 'minimal', 'pixel', 'cinematic'])
const CANDIDATE_TTL_MS = 15 * 60_000
const MAX_CACHED_GENERATIONS = 60
const MAX_REFERENCE_IMAGE_BYTES = 10 * 1024 * 1024

interface CachedCandidate {
  id: string
  data: Buffer
  contentType: string
  width: number
  height: number
  revisedPrompt?: string
}

interface CachedGeneration {
  generationId: string
  userId: string
  kind: AiMediaKind
  preset: AiMediaPresetId
  prompt: string
  style: string | null
  provider: string
  model: string
  referenceAssetId: string | null
  generatedAt: string
  expiresAt: number
  candidates: CachedCandidate[]
}

const candidateCache = new Map<string, CachedGeneration>()

function pruneCandidateCache(nowMs = Date.now()) {
  for (const [key, entry] of candidateCache) {
    if (entry.expiresAt <= nowMs) candidateCache.delete(key)
  }
  while (candidateCache.size > MAX_CACHED_GENERATIONS) {
    const oldest = candidateCache.keys().next().value
    if (!oldest) break
    candidateCache.delete(oldest)
  }
}

/** Tests only: clear cached in-memory candidate previews. */
export function clearAiCandidateCacheForTest(): void {
  candidateCache.clear()
}

function intEnv(key: string, fallback: number, min = 0): number {
  const raw = process.env[key]?.trim()
  if (!raw) return fallback
  const n = Number(raw)
  return Number.isInteger(n) && n >= min ? n : fallback
}

export function aiMediaPricing() {
  const free = config.studioFree
  return {
    imageCents: free ? 0 : intEnv('AI_IMAGE_PRICE_CENTS', 8, 0),
    videoCents: free ? 0 : intEnv('AI_VIDEO_PRICE_CENTS', 45, 0),
    dailyLimit: intEnv('AI_MEDIA_DAILY_LIMIT', 25, 1),
    trialLimit: intEnv('AI_MEDIA_TRIAL_LIMIT', 2, 0),
    maxVariants: 4,
  }
}

function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0))
}

async function countUsedGenerations(userId: string, trial: boolean, now: Date): Promise<number> {
  const conditions = [
    eq(aiMediaGenerations.userId, userId),
    inArray(aiMediaGenerations.status, ['pending', 'succeeded', 'moderated']),
  ]
  if (!trial) {
    conditions.push(gte(aiMediaGenerations.createdAt, utcDayStart(now)))
  }
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(aiMediaGenerations)
    .where(and(...conditions))
  return Number(row?.count ?? 0)
}

export async function getAiMediaConfig(userId: string, opts: { isAdmin?: boolean; now?: Date } = {}) {
  const now = opts.now ?? new Date()
  const imageProviders = listAiImageProviders()
  const videoProviders = listAiVideoProviders()
  const imageProvider = imageProviders[0] ?? null
  const videoProvider = videoProviders[0] ?? null
  const pricing = aiMediaPricing()
  const trial = await isTrialUser(userId)
  const used = await countUsedGenerations(userId, trial, now)
  const limit = trial ? pricing.trialLimit : pricing.dailyLimit
  const balance = trial ? 0 : await creditBalance(userId)
  const adminFree = Boolean(opts.isAdmin)

  return {
    imageEnabled: imageProviders.length > 0,
    videoEnabled: videoProviders.length > 0,
    imageProvider: imageProvider?.id ?? null,
    imageModel: imageProvider?.model ?? null,
    videoProvider: videoProvider?.id ?? null,
    videoModel: videoProvider?.model ?? null,
    imageProviders,
    videoProviders,
    presets: AI_MEDIA_PRESETS.map((p) => ({
      id: p.id,
      aspectRatio: p.aspectRatio,
      width: p.width,
      height: p.height,
      supportsVideo: p.supportsVideo,
    })),
    pricing: {
      imageCents: adminFree || trial ? 0 : pricing.imageCents,
      videoCents: adminFree ? 0 : pricing.videoCents,
      maxVariants: trial ? 1 : pricing.maxVariants,
      trialVideoAllowed: false,
    },
    account: {
      trial,
      isAdmin: adminFree,
      creditCents: balance,
      used,
      limit,
      remaining: Math.max(0, limit - used),
    },
  }
}

async function loadOwnedReferenceImage(
  userId: string,
  assetId: string,
): Promise<{ id: string; data: Buffer; contentType: string; filename: string; publicUrl: string | null }> {
  if (!isUuid(assetId)) {
    throw new AiMediaError(404, 'reference_not_found', 'Reference image not found in your Media Library.')
  }
  const asset = await db.query.mediaAssets.findFirst({
    where: and(
      eq(mediaAssets.id, assetId),
      eq(mediaAssets.ownerId, userId),
      eq(mediaAssets.status, 'ready'),
    ),
  })
  if (!asset || !asset.contentType.startsWith('image/')) {
    throw new AiMediaError(404, 'reference_not_found', 'Reference image not found in your Media Library.')
  }

  let data: Buffer | null = null
  if (resolveStorageProvider() === 'local' && asset.storageKey) {
    try {
      const local = new LocalStorage()
      const filePath = local.resolveKeyPath(asset.storageKey)
      data = readFileSync(filePath)
    } catch {
      data = null
    }
  } else if (asset.publicUrl && asset.storageKey) {
    // Defense-in-depth SSRF check: only fetch from our own configured storage origin, with redirects disabled
    const expectedOrigin = new URL(createStorage().getPublicUrl(asset.storageKey)).origin
    const actualUrl = new URL(asset.publicUrl)
    if (actualUrl.origin !== expectedOrigin) {
      throw new AiMediaError(400, 'reference_unreadable', 'Could not read the selected reference image.')
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15_000)
    try {
      const res = await fetch(actualUrl.toString(), { signal: controller.signal, redirect: 'error' })
      if (res.ok) {
        data = await readBoundedResponseBytes(res, MAX_REFERENCE_IMAGE_BYTES)
      } else {
        await res.body?.cancel().catch(() => {})
      }
    } catch {
      data = null
    } finally {
      clearTimeout(timer)
    }
  }

  if (!data || data.length === 0 || data.length > MAX_REFERENCE_IMAGE_BYTES) {
    throw new AiMediaError(400, 'reference_unreadable', 'Could not read the selected reference image.')
  }
  return {
    id: asset.id,
    data,
    contentType: asset.contentType,
    filename: asset.filename,
    publicUrl: asset.publicUrl,
  }
}

function makeSlugFilename(prompt: string, kind: AiMediaKind, ext: string, index: number): string {
  const slug = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || (kind === 'video' ? 'ai-video' : 'ai-image')
  const suffix = index > 0 ? `-${index + 1}` : ''
  return `${slug}${suffix}.${ext}`
}

export interface GenerateAiMediaInput {
  kind?: unknown
  prompt?: unknown
  preset?: unknown
  style?: unknown
  count?: unknown
  provider?: unknown
  referenceAssetId?: unknown
  autoSave?: unknown
}

export async function generateAiMedia(
  userId: string,
  input: GenerateAiMediaInput,
  opts: { isAdmin?: boolean; now?: Date } = {},
) {
  const now = opts.now ?? new Date()
  const kind: AiMediaKind = input.kind === 'video' ? 'video' : 'image'
  if (input.kind !== undefined && input.kind !== 'image' && input.kind !== 'video') {
    throw new AiMediaError(400, 'invalid_kind', 'kind must be image or video.')
  }

  if (typeof input.prompt !== 'string') {
    throw new AiMediaError(400, 'invalid_prompt', 'Prompt is required.')
  }
  const prompt = input.prompt.trim()
  if (prompt.length < 3 || prompt.length > 1000 || CONTROL_RE.test(prompt)) {
    throw new AiMediaError(400, 'invalid_prompt', 'Prompt must be between 3 and 1,000 characters.')
  }

  const presetId: AiMediaPresetId =
    input.preset === undefined || input.preset === null || input.preset === ''
      ? 'screen'
      : isAiMediaPreset(input.preset)
        ? input.preset
        : (() => {
            throw new AiMediaError(400, 'invalid_preset', 'Invalid preset.')
          })()
  const preset = getAiMediaPreset(presetId)

  let style: string | null = null
  if (typeof input.style === 'string' && input.style.trim()) {
    const clean = input.style.trim().toLowerCase()
    if (!ALLOWED_STYLES.has(clean)) {
      throw new AiMediaError(400, 'invalid_style', 'Invalid style.')
    }
    style = clean
  }

  const trial = await isTrialUser(userId)
  if (trial && kind === 'video') {
    throw new AiMediaError(403, 'account_required', 'Create a free Virvi account to generate AI videos.')
  }

  const rawCount = input.count === undefined || input.count === null ? 1 : Number(input.count)
  const maxVariants = kind === 'video' || trial ? 1 : 4
  if (!Number.isInteger(rawCount) || rawCount < 1 || rawCount > maxVariants) {
    throw new AiMediaError(400, 'invalid_count', `count must be between 1 and ${maxVariants}.`)
  }
  const count = rawCount

  let requestedProvider: string | null = null
  if (input.provider !== undefined && input.provider !== null && input.provider !== '') {
    if (typeof input.provider !== 'string' || !/^[a-z0-9_-]{1,32}$/i.test(input.provider.trim())) {
      throw new AiMediaError(400, 'invalid_provider', 'Invalid AI provider.')
    }
    requestedProvider = input.provider.trim().toLowerCase()
  }

  const defaultProvider = kind === 'image' ? resolveAiImageProvider() : resolveAiVideoProvider()
  if (!defaultProvider) {
    throw new AiMediaError(
      503,
      'provider_not_configured',
      kind === 'image'
        ? 'AI image generation is not configured on this server yet.'
        : 'AI video generation is not configured on this server yet.',
    )
  }
  const imageProvider = kind === 'image' ? resolveAiImageProvider(requestedProvider) : null
  const videoProvider = kind === 'video' ? resolveAiVideoProvider(requestedProvider) : null
  const activeProvider = kind === 'image' ? imageProvider : videoProvider
  if (!activeProvider) {
    throw new AiMediaError(400, 'invalid_provider', 'Selected AI provider is not available for this media type.')
  }

  // Reference image ownership verification (prevents cross-account IDOR)
  let refImage: Awaited<ReturnType<typeof loadOwnedReferenceImage>> | null = null
  if (typeof input.referenceAssetId === 'string' && input.referenceAssetId.trim()) {
    refImage = await loadOwnedReferenceImage(userId, input.referenceAssetId.trim())
  }

  // Virvi deterministic moderation BEFORE charging credits or calling provider (LIV-34)
  const safety = screenUploadDeterministic({
    filename: makeSlugFilename(prompt, kind, kind === 'video' ? 'mp4' : 'png', 0),
    contentType: kind === 'video' ? 'video/mp4' : 'image/png',
    metadata: { prompt },
  })
  if (safety.flagged) {
    await db.insert(aiMediaGenerations).values({
      userId,
      kind,
      preset: preset.id,
      prompt,
      style,
      referenceAssetId: refImage?.id ?? null,
      provider: activeProvider.id,
      model: activeProvider.model,
      variantCount: count,
      costCents: 0,
      chargedCents: 0,
      refundedCents: 0,
      status: 'moderated',
      error: `Blocked by Virvi safety check (${safety.reasons.join(', ')})`,
      createdAt: now,
      completedAt: now,
    })
    throw new AiMediaError(400, 'content_moderated', 'Your prompt cannot be generated because it violates Virvi safety rules.')
  }

  // Per-account daily / trial cap check
  const pricing = aiMediaPricing()
  const used = await countUsedGenerations(userId, trial, now)
  const limit = trial ? pricing.trialLimit : pricing.dailyLimit
  if (used >= limit) {
    throw new AiMediaError(
      429,
      trial ? 'trial_limit_reached' : 'daily_limit_reached',
      trial
        ? 'You reached the guest preview limit for AI media. Create a free account to continue.'
        : `You reached your daily limit of ${limit} AI media generations. Try again tomorrow (UTC).`,
      { used, limit },
    )
  }

  // Compute exact price & atomically reserve Studio credits
  const unitCents = opts.isAdmin || trial ? 0 : kind === 'video' ? pricing.videoCents : pricing.imageCents
  const totalCostCents = unitCents * count
  const generationId = randomUUID()

  let chargedCents = 0
  await db.transaction(async (tx) => {
    if (totalCostCents > 0) {
      const bal = await creditBalance(userId, tx)
      if (bal < totalCostCents) {
        throw new AiMediaError(
          402,
          'insufficient_credits',
          `This generation costs $${(totalCostCents / 100).toFixed(2)}, and your Studio credit balance is $${(bal / 100).toFixed(2)}.`,
          { requiredCents: totalCostCents, creditCents: bal },
        )
      }
      const taken = await takeCredit(tx, userId, totalCostCents, 'ai_media', generationId, now)
      if (taken < totalCostCents) {
        throw new AiMediaError(
          402,
          'insufficient_credits',
          `This generation costs $${(totalCostCents / 100).toFixed(2)}.`,
          { requiredCents: totalCostCents, creditCents: taken },
        )
      }
      chargedCents = taken
    }

    await tx.insert(aiMediaGenerations).values({
      id: generationId,
      userId,
      kind,
      preset: preset.id,
      prompt,
      style,
      referenceAssetId: refImage?.id ?? null,
      provider: activeProvider.id,
      model: activeProvider.model,
      variantCount: count,
      costCents: totalCostCents,
      chargedCents,
      refundedCents: 0,
      status: 'pending',
      createdAt: now,
    })
  })

  // Call the swappable AI provider; automatically refund credits on any failure or moderation refusal
  let generated: Array<{ data: Buffer; contentType: string; width: number; height: number; revisedPrompt?: string }>
  try {
    if (kind === 'image' && imageProvider) {
      generated = await imageProvider.generateImages({
        prompt,
        preset,
        count,
        style,
        referenceImage: refImage
          ? { data: refImage.data, contentType: refImage.contentType, filename: refImage.filename }
          : null,
      })
    } else if (kind === 'video' && videoProvider) {
      const clip = await videoProvider.generateVideo({
        prompt,
        preset,
        style,
        referenceImageUrl: refImage?.publicUrl ?? null,
      })
      generated = [clip]
    } else {
      throw new AiProviderError('AI provider unavailable.', 503)
    }
  } catch (err) {
    const completedAt = new Date()
    const isModeration = err instanceof AiModerationRefusalError
    const errMsg = err instanceof Error ? err.message : 'AI generation failed.'

    await db.transaction(async (tx) => {
      if (chargedCents > 0) {
        await addCredit(tx, userId, chargedCents, 'refund', generationId, completedAt)
      }
      await tx
        .update(aiMediaGenerations)
        .set({
          status: isModeration ? 'moderated' : 'failed',
          refundedCents: chargedCents,
          error: errMsg.slice(0, 400),
          completedAt,
        })
        .where(eq(aiMediaGenerations.id, generationId))
    })

    if (isModeration) {
      throw new AiMediaError(400, 'content_moderated', errMsg, { refundedCents: chargedCents })
    }
    const status = err instanceof AiProviderError ? err.statusCode : 502
    throw new AiMediaError(status, 'provider_error', errMsg, { refundedCents: chargedCents })
  }

  const completedAt = new Date()
  await db
    .update(aiMediaGenerations)
    .set({ status: 'succeeded', completedAt })
    .where(eq(aiMediaGenerations.id, generationId))

  const generatedAt = completedAt.toISOString()
  const candidates: CachedCandidate[] = generated.map((g) => ({
    id: randomUUID(),
    data: g.data,
    contentType: g.contentType,
    width: g.width,
    height: g.height,
    revisedPrompt: g.revisedPrompt,
  }))

  pruneCandidateCache(completedAt.getTime())
  candidateCache.set(generationId, {
    generationId,
    userId,
    kind,
    preset: preset.id,
    prompt,
    style,
    provider: activeProvider.id,
    model: activeProvider.model,
    referenceAssetId: refImage?.id ?? null,
    generatedAt,
    expiresAt: completedAt.getTime() + CANDIDATE_TTL_MS,
    candidates,
  })

  const remainingBalance = trial ? 0 : await creditBalance(userId)

  if (input.autoSave === true) {
    const saved = await saveAiMediaCandidates(userId, generationId, candidates.map((c) => c.id))
    return {
      generation: {
        id: generationId,
        kind,
        preset: preset.id,
        prompt,
        provider: activeProvider.id,
        model: activeProvider.model,
        costCents: totalCostCents,
        chargedCents,
        generatedAt,
      },
      creditCents: remainingBalance,
      candidates: candidates.map((c) => ({
        id: c.id,
        contentType: c.contentType,
        width: c.width,
        height: c.height,
        sizeBytes: c.data.length,
        dataUrl: `data:${c.contentType};base64,${c.data.toString('base64')}`,
      })),
      savedAssets: saved.assets,
    }
  }

  return {
    generation: {
      id: generationId,
      kind,
      preset: preset.id,
      prompt,
      provider: activeProvider.id,
      model: activeProvider.model,
      costCents: totalCostCents,
      chargedCents,
      generatedAt,
    },
    creditCents: remainingBalance,
    candidates: candidates.map((c) => ({
      id: c.id,
      contentType: c.contentType,
      width: c.width,
      height: c.height,
      sizeBytes: c.data.length,
      dataUrl: `data:${c.contentType};base64,${c.data.toString('base64')}`,
    })),
    savedAssets: [] as Array<typeof mediaAssets.$inferSelect>,
  }
}

export async function saveAiMediaCandidates(
  userId: string,
  generationId: string,
  candidateIds?: unknown,
) {
  if (!isUuid(generationId)) {
    throw new AiMediaError(404, 'generation_not_found', 'Generated preview not found.')
  }
  pruneCandidateCache()
  const entry = candidateCache.get(generationId)
  if (!entry || entry.userId !== userId) {
    // Check if the generation belongs to this user but its preview cache expired
    const [row] = await db
      .select({ id: aiMediaGenerations.id })
      .from(aiMediaGenerations)
      .where(and(eq(aiMediaGenerations.id, generationId), eq(aiMediaGenerations.userId, userId)))
      .limit(1)
    if (row) {
      throw new AiMediaError(410, 'preview_expired', 'This preview expired after 15 minutes. Generate a fresh option to save it.')
    }
    throw new AiMediaError(404, 'generation_not_found', 'Generated preview not found.')
  }

  let wanted: CachedCandidate[]
  if (Array.isArray(candidateIds) && candidateIds.length > 0) {
    const idSet = new Set(candidateIds.filter((id): id is string => typeof id === 'string'))
    wanted = entry.candidates.filter((c) => idSet.has(c.id))
    if (wanted.length === 0) {
      throw new AiMediaError(400, 'invalid_candidates', 'Select at least one valid preview option to save.')
    }
  } else {
    wanted = entry.candidates
  }

  const savedAssets: Array<typeof mediaAssets.$inferSelect> = []
  for (let i = 0; i < wanted.length; i++) {
    const c = wanted[i]
    const ext =
      c.contentType === 'video/mp4'
        ? 'mp4'
        : c.contentType === 'image/jpeg'
          ? 'jpg'
          : c.contentType === 'image/webp'
            ? 'webp'
            : 'png'
    const filename = makeSlugFilename(entry.prompt, entry.kind, ext, i)
    const altText = `AI generated (${entry.model}): ${entry.prompt}`.slice(0, 400)
    try {
      const asset = await storeMedia(userId, {
        filename,
        contentType: c.contentType,
        data: c.data,
        metadata: {
          source: 'ai_media_studio',
          aiGenerated: true,
          prompt: entry.prompt.slice(0, 500),
          model: entry.model.slice(0, 120),
          provider: entry.provider.slice(0, 60),
          preset: entry.preset,
          ...(entry.style ? { style: entry.style } : {}),
          width: c.width,
          height: c.height,
          generatedAt: entry.generatedAt,
          generationId: entry.generationId,
          ...(entry.referenceAssetId ? { referenceAssetId: entry.referenceAssetId } : {}),
          altText,
        },
      })
      savedAssets.push(asset)
    } catch (err) {
      if (err instanceof StoreMediaError) {
        throw new AiMediaError(err.status, typeof err.body.error === 'string' ? err.body.error : 'save_failed', String(err.body.message || err.body.error || 'Could not save asset.'))
      }
      throw err
    }
  }

  const savedIds = savedAssets.map((a) => a.id)
  if (savedIds.length > 0) {
    const [existing] = await db
      .select({ savedAssetIds: aiMediaGenerations.savedAssetIds })
      .from(aiMediaGenerations)
      .where(eq(aiMediaGenerations.id, generationId))
      .limit(1)
    const merged = [...new Set([...(existing?.savedAssetIds ?? []), ...savedIds])]
    await db
      .update(aiMediaGenerations)
      .set({ savedAssetIds: merged })
      .where(eq(aiMediaGenerations.id, generationId))
  }

  return { assets: savedAssets }
}
