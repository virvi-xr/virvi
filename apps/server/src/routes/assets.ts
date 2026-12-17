/**
 * Asset Library Routes — Browse, search, and manage 3D assets.
 *
 * GET    /api/assets            — Browse/search asset catalog (?mine=all|studio|uploads, ?scope=public|community)
 * GET    /api/assets/:id        — Get single asset details
 * POST   /api/assets            — Upload a new asset (authenticated)
 * PUT    /api/assets/:id        — Update asset metadata (authenticated)
 * DELETE /api/assets/:id        — Delete an asset (authenticated)
 * GET    /api/assets/categories — List all categories
 * POST   /api/assets/:id/share  — Share your model under a license (LIV-20); /unshare makes it private again
 * POST   /api/assets/:id/report — Report a shared model
 * Admin: GET /api/admin/asset-reports, POST /api/admin/asset-reports/:id/dismiss, POST /api/admin/assets/:id/takedown
 */

import { FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { eq, ilike, and, or, sql, arrayContains, inArray, isNull, like, notLike, desc } from 'drizzle-orm'
import type { FastifyReply, FastifyRequest } from 'fastify'

/** The `mine` filter's values: the caller's assets (plus purchases), only Design Studio's, only uploads, or only marketplace purchases. */
const MINE = ['all', 'studio', 'uploads', 'purchased']
const ASSET_NAME_MAX = 200
const ASSET_DESC_MAX = 4000
const ASSET_SHORT_MAX = 120
const ASSET_MAX_TAGS = 30
const ASSET_TAG_MAX = 60
import { db } from '../db/connection.js'
import { assetLibraryItems, catalogPacks, libraryFolders, modelStats, sceneElements, scenePresets, scenes, users } from '../db/schema.js'
import { actorFromClaims } from '../auth/actor.js'
import { getSceneAccess, hasScope } from '../auth/permissions.js'
import { elementChanged } from './scenes.js'
import { browsableAsset } from '../catalog/visibility.js'
import { authenticate } from '../middleware/auth.js'
import { createStorage } from '../storage/index.js'
import { classifyUpload, extensionFor, IMAGE_MAX_BYTES, MODEL_MAX_BYTES } from '../storage/upload-policy.js'
import { config } from '../config.js'

const MAX_MODEL_BASE64_LEN = Math.ceil((MODEL_MAX_BYTES * 4) / 3) + 16
const MAX_THUMBNAIL_BASE64_LEN = Math.ceil((IMAGE_MAX_BYTES * 4) / 3) + 16

async function requireDashboardSession(request: FastifyRequest, reply: FastifyReply) {
  const u = request.user
  if (u.viaApiKey || u.readOnlyKey || u.guest || Boolean(u.via) || u.kind !== 'account') {
    return reply.status(403).send({ error: 'api_key_not_allowed', message: 'Sign in on the web dashboard to manage 3D models.' })
  }
}

function parseOptionalString(value: unknown, field: string, max: number): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === null || value === '') return { ok: true, value: null }
  if (typeof value !== 'string' || value.length > max) return { ok: false, error: `${field} must be a string up to ${max} characters` }
  return { ok: true, value }
}

function parseOptionalTags(value: unknown): { ok: true; value: string[] | null } | { ok: false; error: string } {
  if (value === null) return { ok: true, value: null }
  if (!Array.isArray(value) || value.length > ASSET_MAX_TAGS) {
    return { ok: false, error: `tags must be an array of up to ${ASSET_MAX_TAGS} strings` }
  }
  const clean: string[] = []
  for (const t of value) {
    if (typeof t !== 'string' || t.length > ASSET_TAG_MAX) {
      return { ok: false, error: `each tag must be a string up to ${ASSET_TAG_MAX} characters` }
    }
    const trimmed = t.trim()
    if (trimmed) clean.push(trimmed)
  }
  return { ok: true, value: clean }
}

function parseOptionalNonNegInt(value: unknown, field: string): { ok: true; value: number | null } | { ok: false; error: string } {
  if (value === null || value === undefined) return { ok: true, value: null }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 2_000_000_000) {
    return { ok: false, error: `${field} must be a non-negative integer` }
  }
  return { ok: true, value }
}

function parseOptionalDimensions(value: unknown): { ok: true; value: { width: number; height: number; depth: number } | null } | { ok: false; error: string } {
  if (value === null || value === undefined) return { ok: true, value: null }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, error: 'dimensions must be an object with width, height, depth' }
  const d = value as Record<string, unknown>
  if (
    typeof d.width !== 'number' || !Number.isFinite(d.width) || d.width < 0
    || typeof d.height !== 'number' || !Number.isFinite(d.height) || d.height < 0
    || typeof d.depth !== 'number' || !Number.isFinite(d.depth) || d.depth < 0
  ) {
    return { ok: false, error: 'dimensions width, height, and depth must be non-negative numbers' }
  }
  return { ok: true, value: { width: d.width, height: d.height, depth: d.depth } }
}
import { assertStorageQuota } from '../media/quota.js'
import { StoreMediaError } from '../media/store.js'
import { verifySessionToken } from '../auth/tokens.js'
import { freshSuspensions, isSuspended } from '../auth/suspensions.js'
import { isVirviAdmin, requireAdmin } from '../auth/admin.js'
import { generateThumbnail, isValidThumbnailImage } from '../services/thumbnails.js'
import { releaseRoomSetObject } from '../room-scan/sets.js'
import { isUuid } from '../auth/scene-from.js'
import { appealOf, appealTakedown, decideAppeal, moderationOverview } from '../library/moderation.js'
import {
  dismissReport, forViewer, isRoomAsset, listOpenReports, releaseToUsers, reportModel, shareModel, ShareError, takeDownModel,
  unshareModel, usedByOthers,
} from '../library/sharing.js'
import {
  createMarketplaceAssetCheckout,
  deleteAssetReview,
  getAssetRatingSummaries,
  getPurchasedAssetIds,
  listAssetReviews,
  listBuyerMarketplacePurchases,
  MarketplaceError,
  upsertAssetReview,
} from '../library/marketplace.js'

/** Whether a model is public and what license it's under change only through sharing (LIV-20). */
const USE_SHARE = { error: 'use_share', message: 'Share or unshare the model to change who can use it and its license' }

function shareRefusal(reply: FastifyReply, err: unknown) {
  if (err instanceof ShareError) return reply.status(err.status).send({ error: err.code, message: err.message })
  throw err
}

const CATALOG_MODEL = { error: 'catalog_model', message: "Catalog models can't be changed or deleted; switch the pack off in Admin → Catalog packs instead" }

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

/** Optional bearer: scene-pass, API-key, trial, guest, suspended and bad tokens count as anonymous (null). */
async function optionalAccount(authorization: string | undefined) {
  const bearer = authorization?.startsWith('Bearer ') ? authorization.slice(7) : null
  const claims = bearer && !bearer.startsWith('virvi_') ? verifySessionToken(bearer) : null
  if (!claims || claims.kind !== 'account' || claims.guest) return null
  await freshSuspensions()
  if (isSuspended(claims.id)) return null
  return claims
}

export default async function assetRoutes(app: FastifyInstance) {
  const storage = createStorage()
  app.addHook('onSend', async (request, reply, payload) => {
    if ((request.user || request.headers.authorization) && !reply.getHeader('Cache-Control')) {
      reply.header('Cache-Control', 'private, no-store')
    }
    return payload
  })

  // ── Browse / Search ───────────────────────────────────────────────────
  // Browsing is public; a trial bearer reads as signed out (public assets only). `config.trial` marks it as open to trials.
  app.get('/api/assets', { config: { trial: true } }, async (request, reply) => {
    const query = request.query as {
      q?: string
      category?: string
      tag?: string
      style?: string
      venue?: string
      pack?: string
      author?: string
      mine?: string
      scope?: string
      maxTriangles?: string
      maxFileSize?: string
      limit?: string
      offset?: string
    }

    const conditions: any[] = []

    // Public assets, plus the caller's own private ones when authenticated. `scope=public` (the Asset Library's All Assets
    // view) keeps to public assets only, so it stays clearly different from My Assets; `scope=community` is the models
    // people shared (LIV-20), without Virvi's catalog.
    if (query.scope !== undefined && query.scope !== 'public' && query.scope !== 'community') return reply.status(400).send({ error: 'scope must be public or community' })
    const caller = await optionalAccount(request.headers.authorization)
    const callerPurchasedIds = caller && (query.mine === 'all' || query.mine === 'purchased')
      ? [...(await getPurchasedAssetIds(caller.id))]
      : []
    if (query.scope === 'community') conditions.push(isNull(assetLibraryItems.packId))
    conditions.push(
      caller && query.scope === undefined
        ? or(
            eq(assetLibraryItems.isPublic, true),
            eq(assetLibraryItems.uploadedBy, caller.id),
            ...(callerPurchasedIds.length ? [inArray(assetLibraryItems.id, callerPurchasedIds)] : []),
          )
        : eq(assetLibraryItems.isPublic, true),
    )

    // Only the caller's own assets: `all` (uploads + studio + purchased), `studio`, `uploads`, or `purchased`.
    // Signed out, there is nothing of theirs to show.
    if (query.mine) {
      if (!MINE.includes(query.mine)) return reply.status(400).send({ error: 'mine must be all, studio, uploads or purchased' })
      if (!caller) return reply.send({ assets: [], total: 0, limit: 0, offset: 0 })
      if (query.mine === 'purchased') {
        if (callerPurchasedIds.length === 0) return reply.send({ assets: [], total: 0, limit: 0, offset: 0 })
        conditions.push(inArray(assetLibraryItems.id, callerPurchasedIds))
      } else if (query.mine === 'all') {
        conditions.push(
          callerPurchasedIds.length > 0
            ? or(eq(assetLibraryItems.uploadedBy, caller.id), inArray(assetLibraryItems.id, callerPurchasedIds))
            : eq(assetLibraryItems.uploadedBy, caller.id),
        )
      } else {
        conditions.push(eq(assetLibraryItems.uploadedBy, caller.id))
        if (query.mine === 'studio') conditions.push(like(assetLibraryItems.sourceRef, 'studio:%'))
        if (query.mine === 'uploads') conditions.push(or(isNull(assetLibraryItems.sourceRef), notLike(assetLibraryItems.sourceRef, 'studio:%')))
      }
    }

    if (query.q) {
      const qSafe = escapeLike(query.q.trim().slice(0, 200))
      if (qSafe) {
        conditions.push(
          or(
            ilike(assetLibraryItems.name, `%${qSafe}%`),
            ilike(assetLibraryItems.description, `%${qSafe}%`),
          ),
        )
      }
    }

    if (query.category) {
      // Comma-separated: matches any of the listed categories
      const cats = query.category.split(',').map((c) => c.trim()).filter(Boolean)
      if (cats.length) conditions.push(cats.length === 1 ? eq(assetLibraryItems.category, cats[0]) : inArray(assetLibraryItems.category, cats))
    }

    if (query.tag) {
      conditions.push(arrayContains(assetLibraryItems.tags, [query.tag]))
    }

    // Catalog: switched-off packs are hidden from browsing. In-world uploads still in flight (or failed) have no file
    // to place yet: the scene's library shows those
    conditions.push(browsableAsset())
    conditions.push(eq(assetLibraryItems.status, 'ready'))
    if (query.style) conditions.push(eq(assetLibraryItems.style, query.style))
    if (query.venue) conditions.push(arrayContains(assetLibraryItems.venueTags, [query.venue]))
    if (query.pack) conditions.push(eq(assetLibraryItems.packId, query.pack))

    if (query.author !== undefined && query.author !== '') {
      const trimmed = query.author.trim()
      if (trimmed.length > ASSET_SHORT_MAX) return reply.status(400).send({ error: `author must be at most ${ASSET_SHORT_MAX} characters` })
      if (trimmed) {
        conditions.push(sql`lower(${assetLibraryItems.author}) = lower(${trimmed})`)
      }
    }

    if (query.maxTriangles !== undefined && query.maxTriangles !== '') {
      const n = Number(query.maxTriangles)
      if (!Number.isInteger(n) || n < 0) return reply.status(400).send({ error: 'maxTriangles must be a non-negative integer' })
      conditions.push(sql`${assetLibraryItems.triangleCount} <= ${n}`)
    }

    if (query.maxFileSize !== undefined && query.maxFileSize !== '') {
      const n = Number(query.maxFileSize)
      if (!Number.isInteger(n) || n < 0) return reply.status(400).send({ error: 'maxFileSize must be a non-negative integer' })
      conditions.push(sql`${assetLibraryItems.fileSizeBytes} <= ${n}`)
    }

    const rawLimit = query.limit === undefined || query.limit === '' ? 50 : Number(query.limit)
    const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 100) : 50
    const rawOffset = query.offset === undefined || query.offset === '' ? 0 : Number(query.offset)
    const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0

    const rows = await db
      .select({
        a: assetLibraryItems,
        pack: { id: catalogPacks.id, name: catalogPacks.name, license: catalogPacks.license, attribution: catalogPacks.attribution },
      })
      .from(assetLibraryItems)
      .leftJoin(catalogPacks, eq(catalogPacks.id, assetLibraryItems.packId))
      .where(and(...conditions))
      .limit(limit)
      .offset(offset)
      // Your own models newest first (a just-uploaded one is on the first page); browsing keeps the catalog's order
      .orderBy(...(query.mine ? [desc(assetLibraryItems.createdAt), desc(assetLibraryItems.id)] : [assetLibraryItems.createdAt]))
    const [purchasedIds, ratingsMap] = await Promise.all([
      caller ? getPurchasedAssetIds(caller.id, rows.map((r) => r.a.id)) : Promise.resolve(new Set<string>()),
      getAssetRatingSummaries(rows.map((r) => r.a.id)),
    ])
    const items = rows.map((r) => {
      const viewed = forViewer(r.a, caller?.id ?? null)
      const purchased = purchasedIds.has(r.a.id)
      const canUse = !r.a.priceCents || r.a.priceCents <= 0 || viewed.mine || purchased
      const rating = ratingsMap.get(r.a.id)
      return {
        ...viewed,
        purchased,
        canUse,
        ratingAvg: rating?.average ?? null,
        ratingCount: rating?.count ?? 0,
        pack: r.pack?.id ? r.pack : null,
      }
    })

    const [countResult] = await db
      .select({ count: sql<number>`count(*)` })
      .from(assetLibraryItems)
      .where(and(...conditions))

    return reply.send({
      assets: items,
      total: Number(countResult.count),
      limit,
      offset,
    })
  })

  // ── Get Single Asset ──────────────────────────────────────────────────
  app.get('/api/assets/:id', { config: { trial: true } }, async (request, reply) => {
    const { id } = request.params as { id: string }
    if (!isUuid(id)) {
      return reply.status(404).send({ error: 'Asset not found' })
    }

    const asset = await db.query.assetLibraryItems.findFirst({
      where: eq(assetLibraryItems.id, id),
    })

    // Private assets are visible to their uploader and admins only; a suspended uploader's public
    // models are also hidden from non-admins until suspension is lifted.
    const caller = await optionalAccount(request.headers.authorization)
    await freshSuspensions()
    const isAdmin = Boolean(caller && caller.role === 'admin' && await isVirviAdmin(caller.id))
    const uploaderSuspended = Boolean(asset?.uploadedBy && isSuspended(asset.uploadedBy))
    const purchased = Boolean(asset && caller && (await getPurchasedAssetIds(caller.id, [asset.id])).has(asset.id))
    const visible = Boolean(
      asset && (
        isAdmin
        || (!uploaderSuspended && (asset.isPublic || purchased || (caller && asset.uploadedBy === caller.id)))
      ),
    )
    if (!asset || !visible) {
      return reply.status(404).send({ error: 'Asset not found' })
    }

    // Catalog models carry their pack's credit (shown even when the pack is switched off: the model may be in use)
    const pack = asset.packId
      ? (await db
          .select({ id: catalogPacks.id, name: catalogPacks.name, license: catalogPacks.license, attribution: catalogPacks.attribution })
          .from(catalogPacks)
          .where(eq(catalogPacks.id, asset.packId)))[0] ?? null
      : null
    const viewed = forViewer(asset, caller?.id ?? null)
    const canUse = !asset.priceCents || asset.priceCents <= 0 || viewed.mine || purchased
    const rating = (await getAssetRatingSummaries([asset.id])).get(asset.id)
    return reply.send({
      asset: {
        ...viewed,
        purchased,
        canUse,
        ratingAvg: rating?.average ?? null,
        ratingCount: rating?.count ?? 0,
        pack,
      },
    })
  })

  // ── Upload New Asset ──────────────────────────────────────────────────
  app.post(
    '/api/assets',
    { preHandler: [authenticate], config: { rateLimit: { max: config.uploadRateLimitMax, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = (request.body ?? {}) as Record<string, unknown>

      const name = typeof body.name === 'string' ? body.name.trim() : ''
      if (!name || name.length > ASSET_NAME_MAX || typeof body.fileData !== 'string' || !body.fileData || typeof body.contentType !== 'string' || !body.contentType) {
        return reply.status(400).send({
          error: 'Missing required fields: name, fileData, contentType',
        })
      }
      if (body.fileData.length > MAX_MODEL_BASE64_LEN) {
        return reply.status(413).send({ error: 'too_large' })
      }
      const desc = body.description !== undefined ? parseOptionalString(body.description, 'description', ASSET_DESC_MAX) : { ok: true as const, value: null }
      if (!desc.ok) return reply.status(400).send({ error: desc.error })
      const category = body.category !== undefined ? parseOptionalString(body.category, 'category', ASSET_SHORT_MAX) : { ok: true as const, value: null }
      if (!category.ok) return reply.status(400).send({ error: category.error })
      const author = body.author !== undefined ? parseOptionalString(body.author, 'author', ASSET_SHORT_MAX) : { ok: true as const, value: null }
      if (!author.ok) return reply.status(400).send({ error: author.error })
      const tags = body.tags !== undefined ? parseOptionalTags(body.tags) : { ok: true as const, value: null }
      if (!tags.ok) return reply.status(400).send({ error: tags.error })
      const triangleCount = parseOptionalNonNegInt(body.triangleCount, 'triangleCount')
      if (!triangleCount.ok) return reply.status(400).send({ error: triangleCount.error })
      const textureCount = parseOptionalNonNegInt(body.textureCount, 'textureCount')
      if (!textureCount.ok) return reply.status(400).send({ error: textureCount.error })
      const materialCount = parseOptionalNonNegInt(body.materialCount, 'materialCount')
      if (!materialCount.ok) return reply.status(400).send({ error: materialCount.error })
      const dimensions = parseOptionalDimensions(body.dimensions)
      if (!dimensions.ok) return reply.status(400).send({ error: dimensions.error })

      let folderId: string | null = null
      if (body.folderId !== undefined && body.folderId !== null && body.folderId !== '') {
        if (typeof body.folderId !== 'string' || !isUuid(body.folderId)) {
          return reply.status(400).send({ error: 'Invalid folder ID' })
        }
        const [ownedFolder] = await db
          .select({ id: libraryFolders.id })
          .from(libraryFolders)
          .where(and(eq(libraryFolders.id, body.folderId), eq(libraryFolders.ownerId, request.user.id)))
          .limit(1)
        if (!ownedFolder) return reply.status(404).send({ error: 'Folder not found' })
        folderId = ownedFolder.id
      }

      const buffer = Buffer.from(body.fileData, 'base64')
      const verdict = classifyUpload(typeof body.filename === 'string' && body.filename ? body.filename : 'asset.glb', body.contentType, buffer.length)
      if (!verdict.ok) return reply.status(verdict.status).send({ error: verdict.error })
      // The asset library holds 3D models only
      if (verdict.contentType !== 'model/gltf-binary') return reply.status(415).send({ error: 'unsupported_type' })

      try {
        await assertStorageQuota(request.user.id, buffer.length)
      } catch (err) {
        if (err instanceof StoreMediaError) return reply.status(err.status).send(err.body)
        throw err
      }

      const key = `assets/${request.user.id}/${randomUUID()}.${extensionFor(verdict.contentType)}`
      const publicUrl = await storage.upload(key, buffer, verdict.contentType)

      const [asset] = await db
        .insert(assetLibraryItems)
        .values({
          name,
          description: desc.value,
          category: category.value,
          tags: tags.value,
          storageKey: key,
          cdnUrl: publicUrl,
          thumbnailUrl: null,
          fileSizeBytes: buffer.length,
          triangleCount: triangleCount.value,
          textureCount: textureCount.value,
          materialCount: materialCount.value,
          dimensions: dimensions.value,
          // New uploads are private, with no license until they're shared (LIV-20)
          license: null,
          author: author.value,
          isPublic: false,
          uploadedBy: request.user.id,
          folderId,
        })
        .returning()

      // Generate thumbnail after insert so we can use the real asset ID.
      // Uses client-rendered/uploaded preview image if provided; otherwise falls back to file bytes (for images).
      try {
        let thumbnailUrl: string | null = null
        if (
          typeof body.thumbnailData === 'string'
          && body.thumbnailData
          && body.thumbnailData.length <= MAX_THUMBNAIL_BASE64_LEN
          && typeof body.thumbnailContentType === 'string'
          && body.thumbnailContentType
        ) {
          const thumbBuffer = Buffer.from(body.thumbnailData, 'base64')
          if (isValidThumbnailImage(body.thumbnailContentType, thumbBuffer.length)) {
            thumbnailUrl = await generateThumbnail(thumbBuffer, body.thumbnailContentType, `assets-${asset.id}`)
          }
        }
        if (!thumbnailUrl) {
          thumbnailUrl = await generateThumbnail(buffer, verdict.contentType, asset.id)
        }
        if (thumbnailUrl) {
          await db
            .update(assetLibraryItems)
            .set({ thumbnailUrl })
            .where(eq(assetLibraryItems.id, asset.id))
          asset.thumbnailUrl = thumbnailUrl
        }
      } catch (err) {
        // Thumbnail generation is non-critical; log and continue
        request.log.warn({ err }, 'Failed to generate thumbnail')
      }

      return reply.status(201).send({ asset: forViewer(asset, request.user.id) })
    },
  )

  // ── Update Asset Metadata ─────────────────────────────────────────────
  app.put(
    '/api/assets/:id',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      if (!isUuid(id)) {
        return reply.status(404).send({ error: 'Asset not found' })
      }
      const body = (request.body ?? {}) as Record<string, unknown>

      const existing = await db.query.assetLibraryItems.findFirst({
        where: eq(assetLibraryItems.id, id),
      })

      if (!existing) {
        return reply.status(404).send({ error: 'Asset not found' })
      }

      // Only owner or active DB-verified admin can update; hide existence of other users' private assets
      const isAdmin = request.user.role === 'admin' && await isVirviAdmin(request.user.id)
      if (existing.uploadedBy !== request.user.id && !isAdmin) {
        return reply.status(existing.isPublic ? 403 : 404).send({ error: existing.isPublic ? 'Forbidden' : 'Asset not found' })
      }
      // Catalog models are shared by every scene that uses them: they change only through the importer
      if (existing.packId) return reply.status(409).send(CATALOG_MODEL)
      if (body.isPublic !== undefined || body.license !== undefined) return reply.status(400).send(USE_SHARE)

      const updates: Record<string, unknown> = {}
      if (body.name !== undefined) {
        const trimmed = typeof body.name === 'string' ? body.name.trim() : ''
        if (!trimmed || trimmed.length > ASSET_NAME_MAX) {
          return reply.status(400).send({ error: `name must be 1-${ASSET_NAME_MAX} characters` })
        }
        updates.name = trimmed
      }
      if (body.description !== undefined) {
        const desc = parseOptionalString(body.description, 'description', ASSET_DESC_MAX)
        if (!desc.ok) return reply.status(400).send({ error: desc.error })
        updates.description = desc.value
      }
      if (body.category !== undefined) {
        const cat = parseOptionalString(body.category, 'category', ASSET_SHORT_MAX)
        if (!cat.ok) return reply.status(400).send({ error: cat.error })
        updates.category = cat.value
      }
      if (body.tags !== undefined) {
        const tags = parseOptionalTags(body.tags)
        if (!tags.ok) return reply.status(400).send({ error: tags.error })
        updates.tags = tags.value
      }
      if (body.author !== undefined) {
        const author = parseOptionalString(body.author, 'author', ASSET_SHORT_MAX)
        if (!author.ok) return reply.status(400).send({ error: author.error })
        updates.author = author.value
      }
      if (Object.keys(updates).length === 0) {
        return reply.send({ asset: forViewer(existing, request.user.id) })
      }

      const [updated] = await db
        .update(assetLibraryItems)
        .set(updates)
        .where(eq(assetLibraryItems.id, id))
        .returning()

      return reply.send({ asset: forViewer(updated, request.user.id) })
    },
  )

  // ── Stream Asset File (CORS-safe model bytes for browser preview rendering) ──
  app.get('/api/assets/:id/file', async (request, reply) => {
    const { id } = request.params as { id: string }
    if (!isUuid(id)) {
      return reply.status(404).send({ error: 'Asset not found' })
    }

    const asset = await db.query.assetLibraryItems.findFirst({
      where: eq(assetLibraryItems.id, id),
    })

    const caller = await optionalAccount(request.headers.authorization)
    await freshSuspensions()
    const isAdmin = Boolean(caller && caller.role === 'admin' && await isVirviAdmin(caller.id))
    const uploaderSuspended = Boolean(asset?.uploadedBy && isSuspended(asset.uploadedBy))
    const purchased = Boolean(asset && caller && (await getPurchasedAssetIds(caller.id, [asset.id])).has(asset.id))
    const visible = Boolean(
      asset && (
        isAdmin
        || (!uploaderSuspended && (asset.isPublic || purchased || (caller && asset.uploadedBy === caller.id)))
      ),
    )
    if (!asset || !visible) {
      return reply.status(404).send({ error: 'Asset not found' })
    }

    const data = await storage.read(asset.storageKey)
    if (!data) {
      return reply.status(404).send({ error: 'Asset file not found in storage' })
    }

    const contentType = asset.storageKey.toLowerCase().endsWith('.gltf')
      ? 'model/gltf+json'
      : 'model/gltf-binary'
    return reply.header('Content-Type', contentType).send(data)
  })

  // ── Replace Asset GLB File (propagates to all editable scenes using it) ──
  app.put(
    '/api/assets/:id/file',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: config.uploadRateLimitMax, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      if (!isUuid(id)) {
        return reply.status(404).send({ error: 'Asset not found' })
      }
      const body = (request.body ?? {}) as Record<string, unknown>

      if (typeof body.fileData !== 'string' || !body.fileData || typeof body.contentType !== 'string' || !body.contentType) {
        return reply.status(400).send({ error: 'Missing required fields: fileData, contentType' })
      }
      if (body.fileData.length > MAX_MODEL_BASE64_LEN) {
        return reply.status(413).send({ error: 'too_large' })
      }

      const existing = await db.query.assetLibraryItems.findFirst({
        where: eq(assetLibraryItems.id, id),
      })
      if (!existing) {
        return reply.status(404).send({ error: 'Asset not found' })
      }

      const isAdmin = request.user.role === 'admin' && await isVirviAdmin(request.user.id)
      if (existing.uploadedBy !== request.user.id && !isAdmin) {
        return reply.status(existing.isPublic ? 403 : 404).send({ error: existing.isPublic ? 'Forbidden' : 'Asset not found' })
      }
      if (existing.packId) return reply.status(409).send(CATALOG_MODEL)

      const triangleCount = parseOptionalNonNegInt(body.triangleCount, 'triangleCount')
      if (!triangleCount.ok) return reply.status(400).send({ error: triangleCount.error })
      const textureCount = parseOptionalNonNegInt(body.textureCount, 'textureCount')
      if (!textureCount.ok) return reply.status(400).send({ error: textureCount.error })
      const materialCount = parseOptionalNonNegInt(body.materialCount, 'materialCount')
      if (!materialCount.ok) return reply.status(400).send({ error: materialCount.error })
      const dimensions = parseOptionalDimensions(body.dimensions)
      if (!dimensions.ok) return reply.status(400).send({ error: dimensions.error })

      let folderId: string | null = null
      if (body.folderId !== undefined && body.folderId !== null && body.folderId !== '') {
        if (typeof body.folderId !== 'string' || !isUuid(body.folderId)) {
          return reply.status(400).send({ error: 'Invalid folder ID' })
        }
        const [ownedFolder] = await db
          .select({ id: libraryFolders.id })
          .from(libraryFolders)
          .where(and(eq(libraryFolders.id, body.folderId), eq(libraryFolders.ownerId, request.user.id)))
          .limit(1)
        if (!ownedFolder) return reply.status(404).send({ error: 'Folder not found' })
        folderId = ownedFolder.id
      }

      const buffer = Buffer.from(body.fileData, 'base64')
      const verdict = classifyUpload(
        typeof body.filename === 'string' && body.filename ? body.filename : `${existing.name || 'asset'}.glb`,
        body.contentType,
        buffer.length,
      )
      if (!verdict.ok) return reply.status(verdict.status).send({ error: verdict.error })
      if (verdict.contentType !== 'model/gltf-binary') return reply.status(415).send({ error: 'unsupported_type' })

      const deltaBytes = Math.max(0, buffer.length - (existing.fileSizeBytes ?? 0))
      if (deltaBytes > 0) {
        try {
          await assertStorageQuota(request.user.id, deltaBytes)
        } catch (err) {
          if (err instanceof StoreMediaError) return reply.status(err.status).send(err.body)
          throw err
        }
      }

      const ownerSegment = existing.uploadedBy ?? request.user.id
      const newKey = `assets/${ownerSegment}/${randomUUID()}.${extensionFor(verdict.contentType)}`
      const newUrl = await storage.upload(newKey, buffer, verdict.contentType)

      let nextThumbnailUrl = existing.thumbnailUrl
      try {
        if (
          typeof body.thumbnailData === 'string'
          && body.thumbnailData
          && body.thumbnailData.length <= MAX_THUMBNAIL_BASE64_LEN
          && typeof body.thumbnailContentType === 'string'
          && body.thumbnailContentType
        ) {
          const thumbBuffer = Buffer.from(body.thumbnailData, 'base64')
          if (isValidThumbnailImage(body.thumbnailContentType, thumbBuffer.length)) {
            const generated = await generateThumbnail(thumbBuffer, body.thumbnailContentType, `assets-${id}-${Date.now()}`)
            if (generated) nextThumbnailUrl = generated
          }
        }
      } catch (err) {
        request.log.warn({ err }, 'Failed to regenerate thumbnail during model replacement')
      }

      const [updated] = await db
        .update(assetLibraryItems)
        .set({
          storageKey: newKey,
          cdnUrl: newUrl,
          fileSizeBytes: buffer.length,
          ...(body.triangleCount !== undefined ? { triangleCount: triangleCount.value } : {}),
          ...(body.textureCount !== undefined ? { textureCount: textureCount.value } : {}),
          ...(body.materialCount !== undefined ? { materialCount: materialCount.value } : {}),
          ...(body.dimensions !== undefined ? { dimensions: dimensions.value } : {}),
          thumbnailUrl: nextThumbnailUrl,
        })
        .where(eq(assetLibraryItems.id, id))
        .returning()

      // Swap modelSrc across every scene/preset element referencing the replaced model that the caller can edit.
      let updatedElements = 0
      const updatedSceneIds = new Set<string>()
      const oldUrl = existing.cdnUrl
      let keptOldRefs = 0

      if (oldUrl && oldUrl !== newUrl) {
        const refs = await db
          .select({
            elementId: sceneElements.id,
            elementName: sceneElements.name,
            presetId: sceneElements.presetId,
            properties: sceneElements.properties,
            sceneId: scenePresets.sceneId,
            ownerId: scenes.ownerId,
          })
          .from(sceneElements)
          .innerJoin(scenePresets, eq(scenePresets.id, sceneElements.presetId))
          .innerJoin(scenes, eq(scenes.id, scenePresets.sceneId))
          .where(and(eq(sceneElements.type, 'model'), sql`${sceneElements.properties}->>'modelSrc' = ${oldUrl}`))

        const actor = actorFromClaims(request.user)
        const sceneEditCache = new Map<string, boolean>()
        const canEditScene = async (sceneId: string, ownerId: string): Promise<boolean> => {
          const cached = sceneEditCache.get(sceneId)
          if (cached !== undefined) return cached
          let allowed = isAdmin || ownerId === request.user.id || !existing.isPublic
          if (!allowed) {
            const access = await getSceneAccess(actor, sceneId)
            allowed = hasScope(access, 'scene.edit')
          }
          sceneEditCache.set(sceneId, allowed)
          return allowed
        }

        for (const ref of refs) {
          if (!(await canEditScene(ref.sceneId, ref.ownerId))) {
            keptOldRefs++
            continue
          }
          const prevProps = (ref.properties && typeof ref.properties === 'object' ? ref.properties : {}) as Record<string, unknown>
          const nextProps = { ...prevProps, modelSrc: newUrl }
          await db
            .update(sceneElements)
            .set({ properties: nextProps, updatedAt: new Date() })
            .where(eq(sceneElements.id, ref.elementId))
          updatedElements++
          updatedSceneIds.add(ref.sceneId)
          await elementChanged(
            { sceneId: ref.sceneId, presetId: ref.presetId, elementId: ref.elementId, elementType: 'model', deleted: false },
            { user: request.user, action: 'element.updated', name: ref.elementName, detail: { replacedAssetId: id } },
          ).catch((err) => request.log.warn({ err, elementId: ref.elementId }, 'Failed to broadcast replaced model element'))
        }
      }

      // Clean up the old stored GLB only when no scene still points to it (preserves other users' public placements).
      if (existing.storageKey && existing.storageKey !== newKey && keptOldRefs === 0) {
        await storage.delete(existing.storageKey).catch((err) => request.log.warn({ err, key: existing.storageKey }, 'Failed to delete superseded model file'))
        if (oldUrl) {
          await db.delete(modelStats).where(eq(modelStats.url, oldUrl)).catch(() => {})
        }
      }

      return reply.send({
        asset: forViewer(updated, request.user.id),
        updatedElements,
        updatedScenes: updatedSceneIds.size,
      })
    },
  )

  // ── Update Asset Preview Thumbnail ────────────────────────────────────
  app.put(
    '/api/assets/:id/thumbnail',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: config.uploadRateLimitMax, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      if (!isUuid(id)) {
        return reply.status(404).send({ error: 'Asset not found' })
      }
      const body = (request.body ?? {}) as {
        thumbnailData?: unknown
        thumbnailContentType?: unknown
        remove?: unknown
      }

      const existing = await db.query.assetLibraryItems.findFirst({
        where: eq(assetLibraryItems.id, id),
      })

      if (!existing) {
        return reply.status(404).send({ error: 'Asset not found' })
      }

      const isAdmin = request.user.role === 'admin' && await isVirviAdmin(request.user.id)
      if (existing.uploadedBy !== request.user.id && !isAdmin) {
        return reply.status(existing.isPublic ? 403 : 404).send({ error: existing.isPublic ? 'Forbidden' : 'Asset not found' })
      }
      if (existing.packId) return reply.status(409).send(CATALOG_MODEL)

      let thumbnailUrl: string | null = null
      if (body.remove !== true) {
        if (
          typeof body.thumbnailData !== 'string'
          || !body.thumbnailData
          || typeof body.thumbnailContentType !== 'string'
          || !body.thumbnailContentType
        ) {
          return reply.status(400).send({ error: 'thumbnailData and thumbnailContentType are required' })
        }
        if (body.thumbnailData.length > MAX_THUMBNAIL_BASE64_LEN) {
          return reply.status(413).send({ error: 'too_large' })
        }
        const thumbBuffer = Buffer.from(body.thumbnailData, 'base64')
        if (!isValidThumbnailImage(body.thumbnailContentType, thumbBuffer.length)) {
          return reply.status(415).send({ error: 'unsupported_type' })
        }
        thumbnailUrl = await generateThumbnail(
          thumbBuffer,
          body.thumbnailContentType,
          `assets-${id}-${Date.now()}`,
        )
      }

      const [updated] = await db
        .update(assetLibraryItems)
        .set({ thumbnailUrl })
        .where(eq(assetLibraryItems.id, id))
        .returning()

      return reply.send({ asset: forViewer(updated, request.user.id) })
    },
  )

  // ── Delete Asset ──────────────────────────────────────────────────────
  app.delete(
    '/api/assets/:id',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      if (!isUuid(id)) {
        return reply.status(404).send({ error: 'Asset not found' })
      }

      const existing = await db.query.assetLibraryItems.findFirst({
        where: eq(assetLibraryItems.id, id),
      })

      if (!existing) {
        return reply.status(404).send({ error: 'Asset not found' })
      }

      const isAdmin = request.user.role === 'admin' && await isVirviAdmin(request.user.id)
      if (existing.uploadedBy !== request.user.id && !isAdmin) {
        return reply.status(existing.isPublic ? 403 : 404).send({ error: existing.isPublic ? 'Forbidden' : 'Asset not found' })
      }
      // Deleting would break every scene that placed it; switch its pack off instead
      if (existing.packId) return reply.status(409).send(CATALOG_MODEL)
      // An in-world upload still arriving: its file is being stored right now (dismiss it in-world once it's done or failed)
      if (existing.status === 'uploading' || existing.status === 'processing') return reply.status(409).send({ error: 'upload_in_progress', message: "This model is still uploading. Try again once it's finished." })

      // Another account's scene has it (it was shared): it stays for them, private and no longer yours (LIV-20). An admin
      // deleting someone else's model removes it for everyone
      if (existing.uploadedBy === request.user.id && (await usedByOthers(id, request.user.id))) {
        await releaseToUsers(id)
        return reply.send({ deleted: true })
      }

      // A room set's GLB may still be placed by URL somewhere (a scene that placed it after its scan was deleted)
      if (await isRoomAsset(existing)) {
        await releaseRoomSetObject({ storageKey: existing.storageKey, glbUrl: existing.cdnUrl ?? '' }, { assetItemId: id })
      } else {
        await storage.delete(existing.storageKey)
      }
      await db.delete(assetLibraryItems).where(eq(assetLibraryItems.id, id))

      return reply.send({ deleted: true })
    },
  )

  // ── List Categories ───────────────────────────────────────────────────
  app.get('/api/assets/categories', { config: { trial: true } }, async (_request, reply) => {
    const result = await db
      .select({ category: assetLibraryItems.category })
      .from(assetLibraryItems)
      .where(and(eq(assetLibraryItems.isPublic, true), browsableAsset()))
      .groupBy(assetLibraryItems.category)

    const categories = result
      .map((r) => r.category)
      .filter(Boolean)

    return reply.send({ categories })
  })

  // ── Marketplace Purchases & Card Checkout (LIV-21 + LIV-31) ──────────
  app.get(
    '/api/assets/purchases',
    { preHandler: [authenticate, requireDashboardSession], config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request, reply) => {
      return reply.send({ purchases: await listBuyerMarketplacePurchases(request.user.id) })
    },
  )

  app.post(
    '/api/assets/:id/checkout',
    { preHandler: [authenticate, requireDashboardSession], config: { rateLimit: { max: 15, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      try {
        return reply.status(201).send(await createMarketplaceAssetCheckout(id, request.user.id))
      } catch (err) {
        if (err instanceof MarketplaceError) {
          return reply.status(err.status).send({ error: err.code, message: err.message })
        }
        throw err
      }
    },
  )

  // ── Marketplace Ratings & Reviews (LIV-21) ───────────────────────────
  app.get('/api/assets/:id/reviews', { config: { trial: true } }, async (request, reply) => {
    const { id } = request.params as { id: string }
    const caller = await optionalAccount(request.headers.authorization)
    try {
      return reply.send(await listAssetReviews(id, caller?.id ?? null))
    } catch (err) {
      if (err instanceof MarketplaceError) {
        return reply.status(err.status).send({ error: err.code, message: err.message })
      }
      throw err
    }
  })

  app.post(
    '/api/assets/:id/reviews',
    { preHandler: [authenticate, requireDashboardSession], config: { rateLimit: { max: 15, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      const body = (request.body ?? {}) as { rating?: unknown; comment?: unknown }
      try {
        await upsertAssetReview(id, request.user.id, body)
        return reply.status(201).send(await listAssetReviews(id, request.user.id))
      } catch (err) {
        if (err instanceof MarketplaceError) {
          return reply.status(err.status).send({ error: err.code, message: err.message })
        }
        throw err
      }
    },
  )

  app.delete(
    '/api/assets/:id/reviews/mine',
    { preHandler: [authenticate, requireDashboardSession], config: { rateLimit: { max: 15, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { id } = request.params as { id: string }
      try {
        const deleted = await deleteAssetReview(id, request.user.id)
        if (!deleted) return reply.status(404).send({ error: 'review_not_found' })
        return reply.send({ deleted: true })
      } catch (err) {
        if (err instanceof MarketplaceError) {
          return reply.status(err.status).send({ error: err.code, message: err.message })
        }
        throw err
      }
    },
  )

  // ── Sharing (LIV-20) ──────────────────────────────────────────────────
  app.post('/api/assets/:id/share', { preHandler: [authenticate] }, async (request, reply) => {
    const { id } = request.params as { id: string }
    if (!isUuid(id)) return reply.status(404).send({ error: 'not_found' })
    const [me] = await db.select({ id: users.id, displayName: users.displayName }).from(users).where(eq(users.id, request.user.id))
    if (!me) return reply.status(401).send({ error: 'unauthorized' })
    try {
      return reply.send({ asset: forViewer(await shareModel(id, me, (request.body ?? {}) as Record<string, unknown>), me.id) })
    } catch (err) { return shareRefusal(reply, err) }
  })

  app.post('/api/assets/:id/unshare', { preHandler: [authenticate] }, async (request, reply) => {
    const { id } = request.params as { id: string }
    if (!isUuid(id)) return reply.status(404).send({ error: 'not_found' })
    try {
      return reply.send({ asset: forViewer(await unshareModel(id, request.user.id), request.user.id) })
    } catch (err) { return shareRefusal(reply, err) }
  })

  app.post('/api/assets/:id/report', { preHandler: [authenticate], config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (request, reply) => {
    const { id } = request.params as { id: string }
    if (!isUuid(id)) return reply.status(404).send({ error: 'not_found' })
    const body = (request.body ?? {}) as { reason?: unknown; details?: unknown }
    try {
      const { created } = await reportModel(id, request.user.id, body.reason, body.details)
      return reply.status(created ? 201 : 200).send({ reported: true })
    } catch (err) { return shareRefusal(reply, err) }
  })

  // ── Appeals (LIV-34): the owner of a model Virvi took down asks it to look again ──
  app.post('/api/assets/:id/appeal', { preHandler: [authenticate, requireDashboardSession] }, async (request, reply) => {
    const { id } = request.params as { id: string }
    if (!isUuid(id)) return reply.status(404).send({ error: 'not_found' })
    try {
      const appeal = await appealTakedown(id, request.user.id, (request.body as { message?: unknown } | undefined)?.message)
      return reply.status(201).send({ appeal: { id: appeal.id, status: appeal.status, createdAt: appeal.createdAt } })
    } catch (err) { return shareRefusal(reply, err) }
  })

  app.get('/api/assets/:id/appeal', { preHandler: [authenticate, requireDashboardSession] }, async (request, reply) => {
    const { id } = request.params as { id: string }
    if (!isUuid(id)) return reply.status(404).send({ error: 'not_found' })
    try {
      const appeal = await appealOf(id, request.user.id)
      return reply.send({ appeal: appeal && { id: appeal.id, status: appeal.status, response: appeal.response, createdAt: appeal.createdAt, resolvedAt: appeal.resolvedAt } })
    } catch (err) { return shareRefusal(reply, err) }
  })

  const admin = { preHandler: [authenticate, requireAdmin] }

  app.get('/api/admin/asset-reports', admin, async (_request, reply) => reply.send({ reports: await listOpenReports() }))

  app.post('/api/admin/asset-reports/:id/dismiss', admin, async (request, reply) => {
    const { id } = request.params as { id: string }
    if (!isUuid(id)) return reply.status(404).send({ error: 'not_found' })
    try {
      await dismissReport(id, request.user.id)
      return reply.send({ dismissed: true })
    } catch (err) { return shareRefusal(reply, err) }
  })

  app.post('/api/admin/assets/:id/takedown', admin, async (request, reply) => {
    const { id } = request.params as { id: string }
    if (!isUuid(id)) return reply.status(404).send({ error: 'not_found' })
    try {
      await takeDownModel(id, (request.body as { reason?: unknown } | undefined)?.reason, request.user.id)
      return reply.send({ takenDown: true })
    } catch (err) { return shareRefusal(reply, err) }
  })

  app.get('/api/admin/moderation', admin, async (_request, reply) => reply.send(await moderationOverview()))

  for (const decision of ['restored', 'rejected'] as const) {
    app.post(`/api/admin/appeals/:id/${decision === 'restored' ? 'restore' : 'reject'}`, admin, async (request, reply) => {
      const { id } = request.params as { id: string }
      if (!isUuid(id)) return reply.status(404).send({ error: 'not_found' })
      try {
        const appeal = await decideAppeal(id, decision, (request.body as { response?: unknown } | undefined)?.response, request.user.id)
        return reply.send({ appeal: { id: appeal.id, status: appeal.status } })
      } catch (err) { return shareRefusal(reply, err) }
    })
  }
}
