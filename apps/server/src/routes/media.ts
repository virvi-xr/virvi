import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { beats, libraryFolders, mediaAssets } from '../db/schema.js'
import { computeFolderPath } from '../library/folders.js'
import { authenticate } from '../middleware/auth.js'
import { isAdminRequest } from '../auth/admin.js'
import { isUuid } from '../auth/scene-from.js'
import { config } from '../config.js'
import { createStorage } from '../storage/index.js'
import { storeMedia, StoreMediaError, USE_ASSET_LIBRARY } from '../media/store.js'
import { isModelFile, VIDEO_MAX_BYTES } from '../storage/upload-policy.js'
import { addCaption, CaptionError, captionsOf, deleteCaption, deleteCaptionFiles } from '../media/captions.js'
import { AiMediaError, generateAiMedia, getAiMediaConfig, saveAiMediaCandidates } from '../media/ai-generate.js'
import { editMediaImage } from '../media/image-edit.js'
import { planVideoEdit, renderVideoEdit } from '../media/video-edit.js'

export { USE_ASSET_LIBRARY }

const storage = createStorage()
const MAX_UPLOAD_BASE64_LEN = Math.ceil((VIDEO_MAX_BYTES * 4) / 3) + 16

/** Whitelist optional client provenance & accessibility metadata (LIV-255 Studio Creator). */
function sanitizeUploadMetadata(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const src = raw as Record<string, unknown>
  const out: Record<string, unknown> = {}
  const strField = (k: string, max: number) => {
    const v = src[k]
    if (typeof v === 'string' && v.trim()) out[k] = v.trim().slice(0, max)
  }
  const intField = (k: string, min: number, max: number) => {
    const v = Number(src[k])
    if (Number.isInteger(v) && v >= min && v <= max) out[k] = v
  }
  strField('source', 60)
  strField('preset', 60)
  strField('sizeId', 60)
  strField('style', 60)
  strField('prompt', 500)
  strField('model', 120)
  strField('altText', 400)
  if (typeof src.aiGenerated === 'boolean') out.aiGenerated = src.aiGenerated
  intField('width', 1, 8192)
  intField('height', 1, 8192)
  if (typeof src.eventId === 'string' && isUuid(src.eventId)) out.eventId = src.eventId
  if (typeof src.sceneId === 'string' && isUuid(src.sceneId)) out.sceneId = src.sceneId
  return Object.keys(out).length ? out : undefined
}

export default async function mediaRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate)
  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  /** AI media generation requires a signed-in account or guest trial session (blocks API keys & scene passes). */
  const requireAiMediaCaller = async (request: FastifyRequest, reply: FastifyReply) => {
    const u = request.user
    if (!u || u.viaApiKey || u.readOnlyKey || (u.kind !== 'account' && u.kind !== 'trial') || u.via) {
      return reply.status(403).send({
        error: 'account_session_required',
        message: 'AI media generation requires a signed-in Virvi dashboard session.',
      })
    }
  }

  // GET /api/media/generate/config — Pricing, provider availability, presets & per-account quota (LIV-187)
  app.get(
    '/api/media/generate/config',
    { preHandler: requireAiMediaCaller, config: { trial: true, rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const isAdmin = await isAdminRequest(request)
      const cfg = await getAiMediaConfig(request.user.id, { isAdmin })
      return reply.send(cfg)
    },
  )

  // POST /api/media/generate — Generate AI image(s) or short video preview options (LIV-187)
  app.post<{ Body: Record<string, unknown> }>(
    '/api/media/generate',
    { preHandler: requireAiMediaCaller, config: { trial: true, rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      try {
        const isAdmin = await isAdminRequest(request)
        const b = (request.body ?? {}) as Record<string, unknown>
        const result = await generateAiMedia(
          request.user.id,
          {
            kind: b.kind,
            prompt: b.prompt,
            preset: b.preset,
            style: b.style,
            count: b.count,
            provider: b.provider,
            referenceAssetId: b.referenceAssetId,
            autoSave: b.autoSave,
          },
          { isAdmin },
        )
        return reply.status(201).send(result)
      } catch (e) {
        if (e instanceof AiMediaError) {
          return reply.status(e.status).send({ error: e.code, message: e.message, ...(e.extra ?? {}) })
        }
        throw e
      }
    },
  )

  // POST /api/media/generate/:generationId/save — Persist selected AI preview option(s) into Media Library (LIV-187)
  app.post<{ Params: { generationId: string }; Body: { candidateIds?: unknown } }>(
    '/api/media/generate/:generationId/save',
    { preHandler: requireAiMediaCaller, config: { trial: true, rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      try {
        const result = await saveAiMediaCandidates(
          request.user.id,
          request.params.generationId,
          request.body?.candidateIds,
        )
        return reply.status(201).send(result)
      } catch (e) {
        if (e instanceof AiMediaError) {
          return reply.status(e.status).send({ error: e.code, message: e.message, ...(e.extra ?? {}) })
        }
        throw e
      }
    },
  )

  // POST /api/media/:assetId/edit — Edit an existing owned image (crop/fit, 2x upscale, remove background, AI variations/extend) (LIV-187)
  app.post<{ Params: { assetId: string }; Body: Record<string, unknown> }>(
    '/api/media/:assetId/edit',
    { preHandler: requireAiMediaCaller, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      try {
        const isAdmin = await isAdminRequest(request)
        const b = (request.body ?? {}) as Record<string, unknown>
        const result = await editMediaImage(
          request.user.id,
          request.params.assetId,
          {
            operation: b.operation,
            preset: b.preset,
            fit: b.fit,
            tolerance: b.tolerance,
            prompt: b.prompt,
          },
          { isAdmin },
        )
        return reply.status(201).send(result)
      } catch (e) {
        if (e instanceof AiMediaError) {
          return reply.status(e.status).send({ error: e.code, message: e.message, ...(e.extra ?? {}) })
        }
        throw e
      }
    },
  )

  // POST /api/media/:assetId/video-edit/plan — Natural-language AI video edit planner (LIV-188)
  app.post<{ Params: { assetId: string }; Body: { prompt?: unknown; defaultLogoAssetId?: unknown } }>(
    '/api/media/:assetId/video-edit/plan',
    { preHandler: requireAiMediaCaller, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      try {
        const b = request.body ?? {}
        const plan = await planVideoEdit(
          request.user.id,
          request.params.assetId,
          typeof b.prompt === 'string' ? b.prompt : '',
          typeof b.defaultLogoAssetId === 'string' ? b.defaultLogoAssetId : null,
        )
        return reply.send({ plan })
      } catch (e) {
        if (e instanceof AiMediaError) {
          return reply.status(e.status).send({ error: e.code, message: e.message, ...(e.extra ?? {}) })
        }
        throw e
      }
    },
  )

  // POST /api/media/:assetId/video-edit/render — Execute FFmpeg edit plan (save new or live-sync replace) (LIV-188)
  app.post<{ Params: { assetId: string }; Body: { operations?: unknown; mode?: unknown; outputName?: unknown; prompt?: unknown } }>(
    '/api/media/:assetId/video-edit/render',
    { preHandler: requireAiMediaCaller, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      try {
        const b = request.body ?? {}
        const result = await renderVideoEdit(request.user.id, request.params.assetId, b.operations, {
          mode: b.mode === 'replace' ? 'replace' : 'new',
          outputName: typeof b.outputName === 'string' ? b.outputName : undefined,
          prompt: typeof b.prompt === 'string' ? b.prompt : undefined,
        })
        return reply.status(201).send(result)
      } catch (e) {
        if (e instanceof AiMediaError) {
          return reply.status(e.status).send({ error: e.code, message: e.message, ...(e.extra ?? {}) })
        }
        throw e
      }
    },
  )

  // POST /api/media/upload — Upload a file
  // Accepts multipart/form-data with a 'file' field
  // For simplicity in MVP, accept base64-encoded file in JSON body
  app.post<{ Body: { filename?: unknown; contentType?: unknown; data?: unknown; metadata?: unknown; folderId?: unknown } }>(
    '/api/media/upload',
    { config: { rateLimit: { max: config.uploadRateLimitMax, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { filename, contentType, data, metadata, folderId: rawFolderId } = request.body ?? {}
      if (typeof filename !== 'string' || !filename || typeof contentType !== 'string' || !contentType || typeof data !== 'string' || !data) {
        return reply.status(400).send({ error: 'filename, contentType, and data (base64) are required' })
      }

      // Images & Video takes no models (storeMedia refuses them too; this answers before the bytes are decoded)
      if (isModelFile(filename, contentType)) return reply.status(415).send(USE_ASSET_LIBRARY)
      if (data.length > MAX_UPLOAD_BASE64_LEN) {
        return reply.status(413).send({ error: 'too_large', message: 'File exceeds the maximum upload size.' })
      }

      let folderId: string | null = null
      let folderPath = '/'
      if (rawFolderId !== undefined && rawFolderId !== null && rawFolderId !== '') {
        if (typeof rawFolderId !== 'string' || !isUuid(rawFolderId)) {
          return reply.status(400).send({ error: 'invalid_folder', message: 'Invalid folder ID' })
        }
        const owned = await db.select().from(libraryFolders).where(eq(libraryFolders.ownerId, request.user.id))
        const byId = new Map(owned.map((f) => [f.id, f]))
        if (!byId.has(rawFolderId)) {
          return reply.status(404).send({ error: 'folder_not_found', message: 'Folder not found' })
        }
        folderId = rawFolderId
        folderPath = computeFolderPath(rawFolderId, byId)
      }

      try {
        const asset = await storeMedia(request.user.id, {
          filename,
          contentType,
          data: Buffer.from(data, 'base64'),
          metadata: sanitizeUploadMetadata(metadata),
          folderId,
          folder: folderPath,
        })
        return reply.status(201).send({ asset })
      } catch (e) {
        if (e instanceof StoreMediaError) return reply.status(e.status).send(e.body)
        throw e
      }
    },
  )

  // GET /api/media — List user's media assets
  app.get('/api/media', async (request, reply) => {
    const assets = await db.query.mediaAssets.findMany({
      // Unfinished (in-flight or failed) companion uploads have no file to pick yet
      where: and(eq(mediaAssets.ownerId, request.user.id), eq(mediaAssets.status, 'ready')),
      orderBy: (mediaAssets, { desc }) => [desc(mediaAssets.createdAt)],
    })
    // Videos list their captions (LIV-42)
    const captions = await captionsOf(assets.filter((a) => a.contentType.startsWith('video/')).map((a) => a.id))
    return reply.send({ assets: assets.map((a) => (a.contentType.startsWith('video/') ? { ...a, captions: captions.get(a.id) ?? [] } : a)) })
  })

  // Captions for a video (LIV-42): one WebVTT or SRT file per language, sent as text
  app.post<{ Params: { assetId: string }; Body: { lang?: unknown; label?: unknown; text?: unknown } }>(
    '/api/media/:assetId/captions',
    async (request, reply) => {
      try {
        return reply.status(201).send({ caption: await addCaption(request.user, request.params.assetId, request.body ?? {}) })
      } catch (e) {
        if (e instanceof CaptionError) return reply.status(e.status).send({ error: e.code, message: e.message })
        throw e
      }
    },
  )

  app.delete<{ Params: { assetId: string; captionId: string } }>(
    '/api/media/:assetId/captions/:captionId',
    async (request, reply) => {
      try {
        await deleteCaption(request.user, request.params.assetId, request.params.captionId)
        return reply.status(204).send()
      } catch (e) {
        if (e instanceof CaptionError) return reply.status(e.status).send({ error: e.code, message: e.message })
        throw e
      }
    },
  )

  // DELETE /api/media/:assetId — Delete a media asset
  app.delete<{ Params: { assetId: string } }>(
    '/api/media/:assetId',
    async (request, reply) => {
      const { assetId } = request.params
      if (!isUuid(assetId)) return reply.status(404).send({ error: 'Asset not found' })
      const asset = await db.query.mediaAssets.findFirst({
        where: eq(mediaAssets.id, assetId),
      })
      const isAdmin = await isAdminRequest(request)
      if (!asset || (asset.ownerId !== request.user.id && !isAdmin)) {
        return reply.status(404).send({ error: 'Asset not found' })
      }
      // A paid or live BEAT's art (standards I1), or an ended one's not yet frozen: deleting it would orphan the token art
      const [usedBy] = await db.select({ id: beats.id }).from(beats).where(and(
        eq(beats.imageMediaId, assetId),
        or(inArray(beats.status, ['paid', 'live']), and(eq(beats.status, 'ended'), isNull(beats.imageUrl))),
      )).limit(1)
      if (usedBy) {
        return reply.status(409).send({ error: 'in_use_by_beat', message: 'This image is the art of a paid or running BEAT, so it can\'t be deleted.', beatId: usedBy.id })
      }

      if (asset.storageKey) await storage.delete(asset.storageKey)
      await deleteCaptionFiles(assetId)
      await db.delete(mediaAssets).where(eq(mediaAssets.id, assetId))
      return reply.status(204).send()
    },
  )
}
