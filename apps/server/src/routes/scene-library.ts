import type { FastifyInstance } from 'fastify'
import { and, desc, eq, inArray, isNotNull, ne, or } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { assetLibraryItems, mediaAssets, sceneLibrary, scenes, streamingServers } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { actorFromClaims } from '../auth/actor.js'
import { getSceneAccess, hasScope, isFullAccess } from '../auth/permissions.js'
import { fromParam, isScenePass, isUuid } from '../auth/scene-from.js'
import { getSceneLibraryItem, linkToScene, listSceneLibrary, resolveMediaNames, uploadDestination } from '../library/scene-library.js'
import { storeMedia, StoreMediaError } from '../media/store.js'
import { storeModel } from '../library/model-uploads.js'
import { isModelFile, VIDEO_MAX_BYTES } from '../storage/upload-policy.js'
import { publishLibraryChanged } from '../realtime/bus.js'
import { dclStreamState } from '../streaming/dcl-stream.js'
import { PackDisabledError } from '../catalog/visibility.js'
import { canUseMarketplaceAsset, getPurchasedAssetIds } from '../library/marketplace.js'
import { freshSuspensions, isSuspended } from '../auth/suspensions.js'
import { config } from '../config.js'

const MAX_NAME_URLS = 500
const MAX_UPLOAD_BASE64_LEN = Math.ceil((VIDEO_MAX_BYTES * 4) / 3) + 16

export default async function sceneLibraryRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate)
  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
    return payload
  })
  // Malformed ids would reach Postgres as invalid uuids (500); they name nothing, so 404.
  app.addHook('preHandler', async (request, reply) => {
    const p = (request.params ?? {}) as Record<string, unknown>
    for (const k of ['sceneId', 'id']) if (k in p && !isUuid(p[k])) return reply.status(404).send({ error: 'Not found' })
  })
  const access = (request: any, sceneId: string) => getSceneAccess(actorFromClaims(request.user), sceneId)

  app.get<{ Params: { sceneId: string } }>('/api/scenes/:sceneId/library', { config: { scenePass: { sceneFrom: fromParam('sceneId'), hyperfy: true, ar: true } } }, async (request, reply) => {
    if ((await access(request, request.params.sceneId)).level === 'none') return reply.status(403).send({ error: 'forbidden' })
    return reply.send({ items: await listSceneLibrary(request.params.sceneId) })
  })

  // The current names of the files behind media URLs (a video playlist stores URLs only), so the editor shows
  // "Intro trailer.mp4" rather than the stored file's id. Account sessions only (no scene pass opts in).
  app.post<{ Params: { sceneId: string }; Body: { urls?: unknown } }>('/api/scenes/:sceneId/media-names', async (request, reply) => {
    const urls = request.body?.urls
    if (!Array.isArray(urls) || urls.length > MAX_NAME_URLS || urls.some((u) => typeof u !== 'string' || u.length > 2048)) {
      return reply.status(400).send({ error: `urls must be up to ${MAX_NAME_URLS} URLs` })
    }
    if ((await access(request, request.params.sceneId)).level === 'none') return reply.status(403).send({ error: 'forbidden' })
    return reply.send(await resolveMediaNames(request.params.sceneId, request.user.id, urls))
  })

  // Decentraland's own stream for the scene (LIV-245): on or off as visitors' scenes last saw it, when it started and
  // will be stopped, and when its key expires. For the dashboard's screen card.
  app.get<{ Params: { sceneId: string } }>('/api/scenes/:sceneId/dcl-stream', async (request, reply) => {
    if (!isUuid(request.params.sceneId)) return reply.status(404).send({ error: 'Not found' })
    const a = await access(request, request.params.sceneId)
    if (!hasScope(a, 'screens')) return reply.status(403).send({ error: 'forbidden' })
    return reply.send(await dclStreamState(request.params.sceneId))
  })

  // Live streams a video screen can play: the scene owner's (for its editors) and the requester's own, by name.
  // Only the public playback URL leaves the server, never the stream key. The Decentraland and Hyperfy HUDs' scene
  // passes may list their own scene's (their Stream panels, LIV-53).
  app.get<{ Params: { sceneId: string } }>('/api/scenes/:sceneId/streams', { config: { scenePass: { sceneFrom: fromParam('sceneId'), hyperfy: true, ar: 'personal' } } }, async (request, reply) => {
    const a = await access(request, request.params.sceneId)
    if (!hasScope(a, 'screens')) return reply.status(403).send({ error: 'forbidden' })
    const scene = await db.query.scenes.findFirst({ where: eq(scenes.id, request.params.sceneId), columns: { ownerId: true } })
    if (!scene) return reply.status(404).send({ error: 'Not found' })
    // A renter (booking grant) picks from their own streams, not the venue owner's
    const owners = [...new Set([request.user.id, ...(hasScope(a, 'scene.edit') ? [scene.ownerId] : [])])]
    const rows = await db
      .select({ id: streamingServers.id, name: streamingServers.name, status: streamingServers.status, hlsPlaylistUrl: streamingServers.hlsPlaylistUrl, ownerId: streamingServers.ownerId })
      .from(streamingServers)
      .where(and(inArray(streamingServers.ownerId, owners), ne(streamingServers.status, 'terminated'), isNotNull(streamingServers.hlsPlaylistUrl)))
      .orderBy(desc(streamingServers.createdAt))
    return reply.send({
      streams: rows.map((r) => ({ id: r.id, name: r.name, hlsPlaylistUrl: r.hlsPlaylistUrl, live: r.status === 'live', mine: r.ownerId === request.user.id })),
    })
  })

  // A scene pass (the Hyperfy HUD) may add public catalog models only: it can't pull the account's own files into a scene.
  app.post<{ Params: { sceneId: string }; Body: { mediaAssetId?: string; assetItemId?: string } }>('/api/scenes/:sceneId/library', { config: { scenePass: { sceneFrom: fromParam('sceneId'), hyperfy: true, ar: true } } }, async (request, reply) => {
    const { sceneId } = request.params
    const { mediaAssetId, assetItemId } = request.body ?? {}
    if (isScenePass(request.user) && !assetItemId) return reply.status(403).send({ error: 'forbidden' })
    if (!!mediaAssetId === !!assetItemId) return reply.status(400).send({ error: 'Give exactly one of mediaAssetId or assetItemId' })
    if (!isUuid(mediaAssetId ?? assetItemId)) return reply.status(400).send({ error: 'Invalid id' })
    if (!hasScope(await access(request, sceneId), 'scene.edit')) return reply.status(403).send({ error: 'forbidden' })
    const purchasedAsset = !isScenePass(request.user) && assetItemId
      ? (await getPurchasedAssetIds(request.user.id, [assetItemId])).has(assetItemId)
      : false
    const owns = mediaAssetId
      ? await db.query.mediaAssets.findFirst({ where: and(eq(mediaAssets.id, mediaAssetId), eq(mediaAssets.ownerId, request.user.id)) })
      : await db.query.assetLibraryItems.findFirst({
          // Your own upload, a purchased marketplace asset (LIV-21), or a public model (LIV-20)
          where: and(
            eq(assetLibraryItems.id, assetItemId!),
            eq(assetLibraryItems.status, 'ready'),
            purchasedAsset
              ? eq(assetLibraryItems.id, assetItemId!)
              : or(...(isScenePass(request.user) ? [] : [eq(assetLibraryItems.uploadedBy, request.user.id)]), eq(assetLibraryItems.isPublic, true)),
          ),
        })
    if (!owns) return reply.status(403).send({ error: 'forbidden' })
    if (assetItemId && 'uploadedBy' in owns && owns.uploadedBy) {
      await freshSuspensions()
      if (isSuspended(owns.uploadedBy)) return reply.status(403).send({ error: 'forbidden' })
    }
    if (assetItemId && 'priceCents' in owns && owns.priceCents && owns.priceCents > 0) {
      const permitted = await canUseMarketplaceAsset(owns, request.user.id)
      if (!permitted) {
        return reply.status(402).send({
          error: 'payment_required',
          message: 'Purchase this marketplace asset before adding it to a scene.',
        })
      }
    }
    try {
      return reply.status(201).send({ id: await linkToScene(sceneId, { mediaAssetId, assetItemId }, request.user.id) })
    } catch (err) {
      if (err instanceof PackDisabledError) return reply.status(409).send({ error: err.code, message: err.message })
      throw err
    }
  })

  // Batch-link multiple 3D models from Library/Catalog into a scene's library in one request.
  app.post<{ Params: { sceneId: string }; Body: { assetItemIds?: unknown } }>(
    '/api/scenes/:sceneId/library/batch',
    async (request, reply) => {
      const { sceneId } = request.params
      const rawIds = request.body?.assetItemIds
      if (!Array.isArray(rawIds) || rawIds.length === 0) {
        return reply.status(400).send({ error: 'assetItemIds must be a non-empty array' })
      }
      if (rawIds.length > 200) {
        return reply.status(400).send({ error: 'Cannot add more than 200 models at once' })
      }
      const uniqueIds: string[] = []
      const seen = new Set<string>()
      for (const raw of rawIds) {
        if (typeof raw !== 'string' || !isUuid(raw)) {
          return reply.status(400).send({ error: 'Invalid asset id' })
        }
        if (!seen.has(raw)) {
          seen.add(raw)
          uniqueIds.push(raw)
        }
      }
      if (!hasScope(await access(request, sceneId), 'scene.edit')) {
        return reply.status(403).send({ error: 'forbidden' })
      }

      const purchasedSet = await getPurchasedAssetIds(request.user.id, uniqueIds)
      const rows = await db
        .select()
        .from(assetLibraryItems)
        .where(and(inArray(assetLibraryItems.id, uniqueIds), eq(assetLibraryItems.status, 'ready')))
      const byId = new Map(rows.map((r) => [r.id, r]))

      await freshSuspensions()
      for (const assetId of uniqueIds) {
        const asset = byId.get(assetId)
        const allowed = Boolean(
          asset && (
            asset.uploadedBy === request.user.id
            || asset.isPublic
            || purchasedSet.has(assetId)
          ),
        )
        if (!asset || !allowed) {
          return reply.status(403).send({ error: 'forbidden' })
        }
        if (asset.uploadedBy && isSuspended(asset.uploadedBy)) {
          return reply.status(403).send({ error: 'forbidden' })
        }
        if (asset.priceCents && asset.priceCents > 0) {
          const permitted = await canUseMarketplaceAsset(asset, request.user.id)
          if (!permitted) {
            return reply.status(402).send({
              error: 'payment_required',
              message: 'Purchase this marketplace asset before adding it to a scene.',
            })
          }
        }
      }

      const added: Array<{ assetItemId: string; id: string }> = []
      try {
        for (const assetItemId of uniqueIds) {
          const id = await linkToScene(sceneId, { assetItemId }, request.user.id)
          added.push({ assetItemId, id })
        }
      } catch (err) {
        if (err instanceof PackDisabledError) return reply.status(409).send({ error: err.code, message: err.message })
        throw err
      }
      return reply.status(201).send({ added })
    },
  )

  app.delete<{ Params: { sceneId: string; id: string } }>('/api/scenes/:sceneId/library/:id', { config: { scenePass: { sceneFrom: fromParam('sceneId'), ar: 'personal' } } }, async (request, reply) => {
    const { sceneId, id } = request.params
    const row = await db.query.sceneLibrary.findFirst({ where: and(eq(sceneLibrary.id, id), eq(sceneLibrary.sceneId, sceneId)) })
    if (!row) return reply.status(404).send({ error: 'Not found' })
    // An upload's status is on its file: a media row (images, video) or an asset-library item (3D models)
    const file = row.mediaAssetId
      ? await db.query.mediaAssets.findFirst({ where: eq(mediaAssets.id, row.mediaAssetId), columns: { status: true } })
      : await db.query.assetLibraryItems.findFirst({ where: eq(assetLibraryItems.id, row.assetItemId!), columns: { status: true } })
    const a = await access(request, sceneId)
    // Any editor may dismiss a failed upload (the HUD shows Dismiss on every failed row)
    const allowed = isFullAccess(a) || (hasScope(a, 'scene.edit') && (row.addedBy === request.user.id || file?.status === 'failed'))
    if (!allowed) return reply.status(403).send({ error: 'forbidden' })
    // Dismissing a failed or abandoned upload removes the file record too (the cascade drops the link)
    if (file && (file.status === 'failed' || file.status === 'uploading')) {
      if (row.mediaAssetId) await db.delete(mediaAssets).where(eq(mediaAssets.id, row.mediaAssetId))
      else await db.delete(assetLibraryItems).where(eq(assetLibraryItems.id, row.assetItemId!))
    } else {
      await db.delete(sceneLibrary).where(eq(sceneLibrary.id, id))
    }
    await publishLibraryChanged(sceneId, id, true)
    return reply.status(204).send()
  })

  // Rename a file in the library (its stored filename). Editors may rename the scene's own files; a renter's
  // booking files only by full access. The extension is kept: GLB detection and the stored type key off it.
  app.patch<{ Params: { sceneId: string; id: string }; Body: { name?: unknown } }>('/api/scenes/:sceneId/library/:id', { config: { scenePass: { sceneFrom: fromParam('sceneId'), ar: 'personal' } } }, async (request, reply) => {
    const { sceneId, id } = request.params
    const raw = request.body?.name
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    if (!trimmed || trimmed.length > 120 || /[\\/\x00-\x1f\x7f]/.test(trimmed)) return reply.status(400).send({ error: 'Name must be 1-120 characters, without slashes' })
    const row = await db.query.sceneLibrary.findFirst({ where: and(eq(sceneLibrary.id, id), eq(sceneLibrary.sceneId, sceneId)) })
    if (!row) return reply.status(404).send({ error: 'Not found' })
    const a = await access(request, sceneId)
    const allowed = isFullAccess(a) || (hasScope(a, 'scene.edit') && row.bookingId === null)
    if (!allowed) return reply.status(403).send({ error: 'forbidden' })
    if (row.assetItemId) {
      // A 3D model: the scene's own uploads (the owner's, or a renter's for their booking) rename here; catalog and
      // other people's shared models don't
      const model = await db.query.assetLibraryItems.findFirst({ where: eq(assetLibraryItems.id, row.assetItemId) })
      if (!model) return reply.status(404).send({ error: 'Not found' })
      if (model.packId) return reply.status(400).send({ error: 'Catalog models can only be renamed on the dashboard' })
      const scene = await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId), columns: { ownerId: true } })
      const ours = model.uploadedBy !== null && (model.uploadedBy === scene?.ownerId || (row.bookingId !== null && model.uploadedBy === row.addedBy))
      if (!ours) return reply.status(400).send({ error: "Only its owner can rename this model, on the dashboard's 3D Models page" })
      if (model.status !== 'ready') return reply.status(409).send({ error: "That file isn't ready yet" })
      await db.update(assetLibraryItems).set({ name: trimmed }).where(eq(assetLibraryItems.id, model.id))
      await publishLibraryChanged(sceneId, id)
      return reply.send({ item: await getSceneLibraryItem(sceneId, id) })
    }
    const media = await db.query.mediaAssets.findFirst({ where: eq(mediaAssets.id, row.mediaAssetId!) })
    if (!media) return reply.status(404).send({ error: 'Not found' })
    if (media.status !== 'ready') return reply.status(409).send({ error: "That file isn't ready yet" })
    const ext = /\.[A-Za-z0-9]{1,5}$/.exec(media.filename)?.[0] ?? ''
    const filename = ext && !trimmed.toLowerCase().endsWith(ext.toLowerCase()) ? `${trimmed}${ext}` : trimmed
    await db.update(mediaAssets).set({ filename }).where(eq(mediaAssets.id, media.id))
    await publishLibraryChanged(sceneId, id)
    return reply.send({ item: await getSceneLibraryItem(sceneId, id) })
  })

  app.post<{ Params: { sceneId: string }; Body: { filename?: unknown; contentType?: unknown; data?: unknown } }>(
    '/api/scenes/:sceneId/library/upload',
    { config: { scenePass: { sceneFrom: fromParam('sceneId') }, rateLimit: { max: config.uploadRateLimitMax, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { sceneId } = request.params
      const { filename, contentType, data } = request.body ?? {}
      if (typeof filename !== 'string' || !filename || typeof contentType !== 'string' || !contentType || typeof data !== 'string' || !data) {
        return reply.status(400).send({ error: 'filename, contentType and data are required' })
      }
      if (data.length > MAX_UPLOAD_BASE64_LEN) {
        return reply.status(413).send({ error: 'too_large', message: 'File exceeds the maximum upload size.' })
      }
      const dest = await uploadDestination(actorFromClaims(request.user), sceneId)
      if (!dest) return reply.status(403).send({ error: 'forbidden' })
      const file = { filename, contentType, data: Buffer.from(data, 'base64') }
      const opts = { quotaStatus: 413, quotaMessage: dest.bookingId ? undefined : "The scene owner's storage is full" }
      try {
        // 3D models go in 3D Models (private to the account they land in), images and video in Images & Video (LIV-132)
        const linkId = isModelFile(filename, contentType)
          ? await linkToScene(sceneId, { assetItemId: (await storeModel(dest.ownerId, file, opts)).id }, request.user.id, dest.bookingId)
          : await linkToScene(sceneId, { mediaAssetId: (await storeMedia(dest.ownerId, file, opts)).id }, request.user.id, dest.bookingId)
        return reply.status(201).send({ item: await getSceneLibraryItem(sceneId, linkId) })
      } catch (e) {
        if (e instanceof StoreMediaError) return reply.status(e.status).send(e.body)
        throw e
      }
    },
  )
}
