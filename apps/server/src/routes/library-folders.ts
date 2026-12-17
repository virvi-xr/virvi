import type { FastifyInstance } from 'fastify'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { assetLibraryItems, libraryFolders, mediaAssets } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { isUuid } from '../auth/scene-from.js'
import {
  computeFolderPath,
  depthUnderParent,
  hasSiblingNameCollision,
  MAX_FOLDER_DEPTH,
  MAX_MOVE_BATCH,
  subtreeHeight,
  validateFolderName,
  wouldCreateCycle,
} from '../library/folders.js'

export default async function libraryFolderRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate)
  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  // GET /api/library/folders — List caller's folders & subfolders
  app.get('/api/library/folders', async (request, reply) => {
    const folders = await db
      .select()
      .from(libraryFolders)
      .where(eq(libraryFolders.ownerId, request.user.id))
      .orderBy(asc(libraryFolders.name), asc(libraryFolders.createdAt))
    return reply.send({ folders })
  })

  // POST /api/library/folders — Create a folder or subfolder
  app.post<{ Body: { name?: unknown; parentId?: unknown } }>(
    '/api/library/folders',
    async (request, reply) => {
      const parsed = validateFolderName(request.body?.name)
      if (!parsed.ok) return reply.status(400).send({ error: 'invalid_folder_name', message: parsed.error })

      let parentId: string | null = null
      if (request.body?.parentId !== undefined && request.body.parentId !== null && request.body.parentId !== '') {
        if (typeof request.body.parentId !== 'string' || !isUuid(request.body.parentId)) {
          return reply.status(400).send({ error: 'invalid_parent', message: 'Invalid parent folder ID' })
        }
        parentId = request.body.parentId
      }

      const existing = await db
        .select()
        .from(libraryFolders)
        .where(eq(libraryFolders.ownerId, request.user.id))
      const byId = new Map(existing.map((f) => [f.id, f]))

      if (parentId && !byId.has(parentId)) {
        return reply.status(404).send({ error: 'parent_not_found', message: 'Parent folder not found' })
      }
      if (depthUnderParent(parentId, byId) > MAX_FOLDER_DEPTH) {
        return reply.status(400).send({
          error: 'max_depth_exceeded',
          message: `Folders can be nested up to ${MAX_FOLDER_DEPTH} levels deep`,
        })
      }
      if (hasSiblingNameCollision(existing, parentId, parsed.value)) {
        return reply.status(409).send({
          error: 'folder_exists',
          message: `A folder named "${parsed.value}" already exists here`,
        })
      }

      const [folder] = await db
        .insert(libraryFolders)
        .values({
          ownerId: request.user.id,
          parentId,
          name: parsed.value,
        })
        .returning()
      return reply.status(201).send({ folder })
    },
  )

  // PATCH /api/library/folders/:folderId — Rename and/or move a folder
  app.patch<{ Params: { folderId: string }; Body: { name?: unknown; parentId?: unknown } }>(
    '/api/library/folders/:folderId',
    async (request, reply) => {
      const { folderId } = request.params
      if (!isUuid(folderId)) return reply.status(404).send({ error: 'folder_not_found', message: 'Folder not found' })

      const existing = await db
        .select()
        .from(libraryFolders)
        .where(eq(libraryFolders.ownerId, request.user.id))
      const byId = new Map(existing.map((f) => [f.id, f]))
      const current = byId.get(folderId)
      if (!current) return reply.status(404).send({ error: 'folder_not_found', message: 'Folder not found' })

      let nextName = current.name
      if (request.body?.name !== undefined) {
        const parsed = validateFolderName(request.body.name)
        if (!parsed.ok) return reply.status(400).send({ error: 'invalid_folder_name', message: parsed.error })
        nextName = parsed.value
      }

      let nextParentId = current.parentId
      if (request.body && 'parentId' in request.body) {
        const rawParent = request.body.parentId
        if (rawParent === null || rawParent === '') {
          nextParentId = null
        } else if (typeof rawParent === 'string' && isUuid(rawParent)) {
          if (!byId.has(rawParent)) {
            return reply.status(404).send({ error: 'parent_not_found', message: 'Target parent folder not found' })
          }
          nextParentId = rawParent
        } else {
          return reply.status(400).send({ error: 'invalid_parent', message: 'Invalid parent folder ID' })
        }
      }

      if (wouldCreateCycle(folderId, nextParentId, byId)) {
        return reply.status(400).send({
          error: 'folder_cycle',
          message: 'A folder cannot be moved into itself or one of its own subfolders',
        })
      }

      const nextDepth = depthUnderParent(nextParentId, byId)
      const subH = subtreeHeight(folderId, existing)
      if (nextDepth + subH > MAX_FOLDER_DEPTH) {
        return reply.status(400).send({
          error: 'max_depth_exceeded',
          message: `Folders can be nested up to ${MAX_FOLDER_DEPTH} levels deep`,
        })
      }

      if (hasSiblingNameCollision(existing, nextParentId, nextName, folderId)) {
        return reply.status(409).send({
          error: 'folder_exists',
          message: `A folder named "${nextName}" already exists here`,
        })
      }

      const [updated] = await db
        .update(libraryFolders)
        .set({ name: nextName, parentId: nextParentId, updatedAt: new Date() })
        .where(and(eq(libraryFolders.id, folderId), eq(libraryFolders.ownerId, request.user.id)))
        .returning()

      // Keep legacy mediaAssets.folder path string in sync for items in this folder
      const updatedMap = new Map(byId)
      updatedMap.set(updated.id, updated)
      const nextPath = computeFolderPath(updated.id, updatedMap)
      await db
        .update(mediaAssets)
        .set({ folder: nextPath })
        .where(and(eq(mediaAssets.ownerId, request.user.id), eq(mediaAssets.folderId, updated.id)))

      return reply.send({ folder: updated })
    },
  )

  // DELETE /api/library/folders/:folderId — Delete folder safely (moves children & items up to parentId)
  app.delete<{ Params: { folderId: string } }>(
    '/api/library/folders/:folderId',
    async (request, reply) => {
      const { folderId } = request.params
      if (!isUuid(folderId)) return reply.status(404).send({ error: 'folder_not_found', message: 'Folder not found' })

      const existing = await db
        .select()
        .from(libraryFolders)
        .where(eq(libraryFolders.ownerId, request.user.id))
      const byId = new Map(existing.map((f) => [f.id, f]))
      const target = byId.get(folderId)
      if (!target) return reply.status(404).send({ error: 'folder_not_found', message: 'Folder not found' })

      const fallbackParentId = target.parentId ?? null
      const fallbackPath = computeFolderPath(fallbackParentId, byId)

      await db.transaction(async (tx) => {
        // Move direct child folders up to parentId
        await tx
          .update(libraryFolders)
          .set({ parentId: fallbackParentId, updatedAt: new Date() })
          .where(and(eq(libraryFolders.ownerId, request.user.id), eq(libraryFolders.parentId, folderId)))

        // Move media assets up to parentId
        await tx
          .update(mediaAssets)
          .set({ folderId: fallbackParentId, folder: fallbackPath })
          .where(and(eq(mediaAssets.ownerId, request.user.id), eq(mediaAssets.folderId, folderId)))

        // Move owned 3D models up to parentId
        await tx
          .update(assetLibraryItems)
          .set({ folderId: fallbackParentId })
          .where(and(eq(assetLibraryItems.uploadedBy, request.user.id), eq(assetLibraryItems.folderId, folderId)))

        await tx
          .delete(libraryFolders)
          .where(and(eq(libraryFolders.id, folderId), eq(libraryFolders.ownerId, request.user.id)))
      })

      return reply.send({ deletedId: folderId, movedToParentId: fallbackParentId })
    },
  )

  // POST /api/library/folders/move — Move media assets and/or 3D models into a folder (or root when folderId is null)
  app.post<{ Body: { mediaIds?: unknown; assetIds?: unknown; folderId?: unknown } }>(
    '/api/library/folders/move',
    async (request, reply) => {
      const body = request.body ?? {}
      const rawMedia = Array.isArray(body.mediaIds) ? body.mediaIds : []
      const rawAssets = Array.isArray(body.assetIds) ? body.assetIds : []
      const mediaIds = [...new Set(rawMedia.filter((x): x is string => typeof x === 'string' && isUuid(x)))]
      const assetIds = [...new Set(rawAssets.filter((x): x is string => typeof x === 'string' && isUuid(x)))]

      if (mediaIds.length + assetIds.length === 0) {
        return reply.status(400).send({ error: 'nothing_to_move', message: 'Select at least one item to move' })
      }
      if (mediaIds.length + assetIds.length > MAX_MOVE_BATCH) {
        return reply.status(400).send({ error: 'too_many_items', message: `Move up to ${MAX_MOVE_BATCH} items at a time` })
      }

      let targetFolderId: string | null = null
      if (body.folderId !== undefined && body.folderId !== null && body.folderId !== '') {
        if (typeof body.folderId !== 'string' || !isUuid(body.folderId)) {
          return reply.status(400).send({ error: 'invalid_folder', message: 'Invalid folder ID' })
        }
        targetFolderId = body.folderId
      }

      let targetPath = '/'
      if (targetFolderId) {
        const ownedFolders = await db
          .select()
          .from(libraryFolders)
          .where(eq(libraryFolders.ownerId, request.user.id))
        const byId = new Map(ownedFolders.map((f) => [f.id, f]))
        if (!byId.has(targetFolderId)) {
          return reply.status(404).send({ error: 'folder_not_found', message: 'Folder not found' })
        }
        targetPath = computeFolderPath(targetFolderId, byId)
      }

      let movedMedia = 0
      let movedAssets = 0

      if (mediaIds.length > 0) {
        const updated = await db
          .update(mediaAssets)
          .set({ folderId: targetFolderId, folder: targetPath })
          .where(and(eq(mediaAssets.ownerId, request.user.id), inArray(mediaAssets.id, mediaIds)))
          .returning({ id: mediaAssets.id })
        movedMedia = updated.length
      }

      if (assetIds.length > 0) {
        const updated = await db
          .update(assetLibraryItems)
          .set({ folderId: targetFolderId })
          .where(and(eq(assetLibraryItems.uploadedBy, request.user.id), inArray(assetLibraryItems.id, assetIds)))
          .returning({ id: assetLibraryItems.id })
        movedAssets = updated.length
      }

      return reply.send({ movedMedia, movedAssets, folderId: targetFolderId, folderPath: targetPath })
    },
  )
}
