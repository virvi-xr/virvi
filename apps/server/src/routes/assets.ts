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
import type { FastifyReply } from 'fastify'

/** The `mine` filter's values: the caller's assets, only the Design Studio's, or only the rest. */
const MINE = ['all', 'studio', 'uploads']
import { db } from '../db/connection.js'
import { assetLibraryItems, catalogPacks, users } from '../db/schema.js'
import { browsableAsset } from '../catalog/visibility.js'
import { authenticate } from '../middleware/auth.js'
import { createStorage } from '../storage/index.js'
import { classifyUpload, extensionFor } from '../storage/upload-policy.js'
import { assertStorageQuota } from '../media/quota.js'
import { StoreMediaError } from '../media/store.js'
import { verifySessionToken } from '../auth/tokens.js'
import { isVirviAdmin, requireAdmin } from '../auth/admin.js'
import { generateThumbnail } from '../services/thumbnails.js'
import { releaseRoomSetObject } from '../room-scan/sets.js'
import { isUuid } from '../auth/scene-from.js'
import { appealOf, appealTakedown, decideAppeal, moderationOverview } from '../library/moderation.js'
import {
  dismissReport, forViewer, isRoomAsset, listOpenReports, releaseToUsers, reportModel, shareModel, ShareError, takeDownModel,
  unshareModel, usedByOthers,
} from '../library/sharing.js'

/** Whether a model is public and what license it's under change only through sharing (LIV-20). */
const USE_SHARE = { error: 'use_share', message: 'Share or unshare the model to change who can use it and its license' }

function shareRefusal(reply: FastifyReply, err: unknown) {
  if (err instanceof ShareError) return reply.status(err.status).send({ error: err.code, message: err.message })
  throw err
}

const CATALOG_MODEL = { error: 'catalog_model', message: "Catalog models can't be changed or deleted; switch the pack off in Admin → Catalog packs instead" }

/** Optional bearer: scene-pass, API-key and bad tokens count as anonymous (null). */
function optionalAccount(authorization: string | undefined) {
  const bearer = authorization?.startsWith('Bearer ') ? authorization.slice(7) : null
  const claims = bearer && !bearer.startsWith('virvi_') ? verifySessionToken(bearer) : null
  return claims?.kind === 'account' ? claims : null
}

export default async function assetRoutes(app: FastifyInstance) {
  const storage = createStorage()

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
    const caller = optionalAccount(request.headers.authorization)
    if (query.scope === 'community') conditions.push(isNull(assetLibraryItems.packId))
    conditions.push(
      caller && query.scope === undefined
        ? or(eq(assetLibraryItems.isPublic, true), eq(assetLibraryItems.uploadedBy, caller.id))
        : eq(assetLibraryItems.isPublic, true),
    )

    // Only the caller's own assets: `all`, `studio` (finalized Design Studio pieces) or `uploads` (everything else they
    // added). Signed out, there is nothing of theirs to show.
    if (query.mine) {
      if (!MINE.includes(query.mine)) return reply.status(400).send({ error: 'mine must be all, studio or uploads' })
      if (!caller) return reply.send({ assets: [], total: 0, limit: 0, offset: 0 })
      conditions.push(eq(assetLibraryItems.uploadedBy, caller.id))
      if (query.mine === 'studio') conditions.push(like(assetLibraryItems.sourceRef, 'studio:%'))
      if (query.mine === 'uploads') conditions.push(or(isNull(assetLibraryItems.sourceRef), notLike(assetLibraryItems.sourceRef, 'studio:%')))
    }

    if (query.q) {
      conditions.push(
        or(
          ilike(assetLibraryItems.name, `%${query.q}%`),
          ilike(assetLibraryItems.description, `%${query.q}%`),
        ),
      )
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
    const items = rows.map((r) => ({ ...forViewer(r.a, caller?.id ?? null), pack: r.pack?.id ? r.pack : null }))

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

    // Private assets are visible to their uploader and admins only
    const caller = optionalAccount(request.headers.authorization)
    // An admin claim is checked against the database, so a demoted admin's old token sees only what anyone sees
    const visible = asset && (asset.isPublic || (caller && (asset.uploadedBy === caller.id
      || (caller.role === 'admin' && await isVirviAdmin(caller.id)))))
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
    return reply.send({ asset: { ...forViewer(asset, caller?.id ?? null), pack } })
  })

  // ── Upload New Asset ──────────────────────────────────────────────────
  app.post(
    '/api/assets',
    { preHandler: [authenticate], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = (request.body ?? {}) as {
        name?: unknown
        description?: string
        category?: string
        tags?: string[]
        fileData?: unknown // base64 encoded
        contentType?: unknown
        filename?: unknown
        triangleCount?: number
        textureCount?: number
        materialCount?: number
        dimensions?: { width: number; height: number; depth: number }
        license?: string
        author?: string
      }

      if (typeof body.name !== 'string' || !body.name.trim() || typeof body.fileData !== 'string' || !body.fileData || typeof body.contentType !== 'string' || !body.contentType) {
        return reply.status(400).send({
          error: 'Missing required fields: name, fileData, contentType',
        })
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
          name: body.name,
          description: body.description || null,
          category: body.category || null,
          tags: body.tags || null,
          storageKey: key,
          cdnUrl: publicUrl,
          thumbnailUrl: null,
          fileSizeBytes: buffer.length,
          triangleCount: body.triangleCount || null,
          textureCount: body.textureCount || null,
          materialCount: body.materialCount || null,
          dimensions: body.dimensions || null,
          // New uploads are private, with no license until they're shared (LIV-20)
          license: null,
          author: body.author || null,
          isPublic: false,
          uploadedBy: request.user.id,
        })
        .returning()

      // Generate thumbnail after insert so we can use the real asset ID
      try {
        const thumbnailUrl = await generateThumbnail(buffer, verdict.contentType, asset.id)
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
      if (body.name !== undefined) updates.name = body.name
      if (body.description !== undefined) updates.description = body.description
      if (body.category !== undefined) updates.category = body.category
      if (body.tags !== undefined) updates.tags = body.tags
      if (body.author !== undefined) updates.author = body.author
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
  app.post('/api/assets/:id/appeal', { preHandler: [authenticate] }, async (request, reply) => {
    const { id } = request.params as { id: string }
    if (!isUuid(id)) return reply.status(404).send({ error: 'not_found' })
    try {
      const appeal = await appealTakedown(id, request.user.id, (request.body as { message?: unknown } | undefined)?.message)
      return reply.status(201).send({ appeal: { id: appeal.id, status: appeal.status, createdAt: appeal.createdAt } })
    } catch (err) { return shareRefusal(reply, err) }
  })

  app.get('/api/assets/:id/appeal', { preHandler: [authenticate] }, async (request, reply) => {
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
