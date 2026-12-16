/**
 * Companion Upload Routes — Phone-to-world asset upload via short-lived tokens.
 *
 * Authenticated (HUD/dashboard):
 *   POST /api/upload-tokens               — Create a short-lived upload token
 *
 * Token-authenticated (no JWT needed — the code IS the auth):
 *   GET  /api/upload/:code                — Validate token (returns expiry, remaining uploads, allowed kinds)
 *   GET  /api/upload/:code/qr.png         — QR code of the token's upload page link
 *   POST /api/upload/:code/start          — Announce a file: checks it, records it as 'uploading', spends one upload
 *   POST /api/upload/:code/:assetId       — Send that file's bytes (base64)
 *
 * Images and video are recorded in Images & Video (media_assets); 3D models in 3D Models (asset_library_items), private
 * to the account they land in (LIV-132). `assetId` is that row's id either way.
 */

import { FastifyInstance } from 'fastify'
import { randomInt } from 'node:crypto'
import { eq, and, gt, isNull, sql } from 'drizzle-orm'
import QRCode from 'qrcode'
import { db } from '../db/connection.js'
import { assetLibraryItems, mediaAssets, scenes, uploadTokens, users } from '../db/schema.js'
import { config } from '../config.js'
import { authenticate } from '../middleware/auth.js'
import { actorFromClaims, type Actor } from '../auth/actor.js'
import { ACCOUNT_SUSPENDED } from '../auth/suspensions.js'
import { getSceneAccess, hasScope } from '../auth/permissions.js'
import { fromBody, isUuid } from '../auth/scene-from.js'
import { linkToScene, uploadDestination } from '../library/scene-library.js'
import { publishLibraryChanged } from '../realtime/bus.js'
import { reserveMedia, fillMedia, StoreMediaError } from '../media/store.js'
import { reserveModel, fillModel, withoutUploadCode } from '../library/model-uploads.js'
import { moveMediaModel } from '../library/move-media-models.js'
import { classifyUpload, isModelFile, MODEL_MAX_BYTES, VIDEO_MAX_BYTES } from '../storage/upload-policy.js'

const KINDS = ['image', 'model', 'video', 'audio'] as const
type UploadKind = (typeof KINDS)[number]
const MAX_UPLOAD_BASE64_LEN = Math.ceil((Math.max(VIDEO_MAX_BYTES, MODEL_MAX_BYTES) * 4) / 3) + 16
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

/** The kind of a classified (allowlisted) content type. */
function kindOf(contentType: string): UploadKind {
  if (contentType === 'model/gltf-binary') return 'model'
  if (contentType.startsWith('video/')) return 'video'
  if (contentType.startsWith('audio/')) return 'audio'
  return 'image'
}

const uploadUrlFor = (code: string) => `${config.webAppUrl}/u/${code}`

/** A live (unexpired) token by code, or null. */
async function liveToken(code: string) {
  const token = await db.query.uploadTokens.findFirst({
    where: and(eq(uploadTokens.code, code), gt(uploadTokens.expiresAt, new Date())),
  })
  return token ?? null
}

/** The minter as they are now: role & suspension state read fresh, wallet and verification as they signed in when minting. */
async function loadMinter(token: typeof uploadTokens.$inferSelect): Promise<{ actor: Actor; suspended: boolean } | null> {
  const user = await db.query.users.findFirst({ where: eq(users.id, token.userId), columns: { role: true, suspendedAt: true } })
  if (!user) return null
  return {
    actor: { userId: token.userId, role: user.role ?? 'viewer', wallet: token.minterWallet, verified: token.minterVerified },
    suspended: Boolean(user.suspendedAt),
  }
}

/** Generate a short alphanumeric code (6 chars, easy to type on mobile, unbiased via randomInt). */
function generateCode(): string {
  // Use only lowercase + digits, no ambiguous chars (0/o, 1/l)
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789'
  let out = ''
  for (let i = 0; i < 6; i++) {
    out += chars[randomInt(chars.length)]
  }
  return out
}

/** Integer within [min, max]; fallback when absent or not a number. */
function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

export default async function companionUploadRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
  })

  // ── Create Upload Token (authenticated) ───────────────────────────────
  app.post(
    '/api/upload-tokens',
    {
      preHandler: [authenticate],
      config: {
        scenePass: { sceneFrom: fromBody('sceneId'), ar: 'personal' },
        rateLimit: { max: 20, timeWindow: '1 minute' },
      },
    },
    async (request, reply) => {
      if (request.user.viaApiKey || request.user.readOnlyKey || request.user.guest || request.user.trial) {
        return reply.status(403).send({
          error: 'api_key_not_allowed',
          message: 'Creating companion upload codes requires a signed-in session',
        })
      }
      const body = (request.body ?? {}) as {
        sceneId?: string
        maxUploads?: number
        expiresInMinutes?: number
        kinds?: unknown
      }
      const kinds = Array.isArray(body.kinds) ? KINDS.filter((k) => (body.kinds as unknown[]).includes(k)) : null
      if (kinds && kinds.length === 0) return reply.status(400).send({ error: 'kinds must include image, model, video or audio' })
      let sceneId: string | null = null
      if (body.sceneId !== undefined && body.sceneId !== null && body.sceneId !== '') {
        if (typeof body.sceneId !== 'string' || !isUuid(body.sceneId)) return reply.status(403).send({ error: 'forbidden' })
        const access = await getSceneAccess(actorFromClaims(request.user), body.sceneId).catch(() => null)
        if (!access || !hasScope(access, 'scene.edit')) return reply.status(403).send({ error: 'forbidden' })
        const scene = await db.query.scenes.findFirst({
          where: and(eq(scenes.id, body.sceneId), isNull(scenes.deletedAt)),
          columns: { id: true },
        })
        if (!scene) return reply.status(404).send({ error: 'Scene not found' })
        sceneId = scene.id
      }

      const code = generateCode()
      const expiresInMs = clamp(body.expiresInMinutes, 1, 60, 30) * 60 * 1000
      const expiresAt = new Date(Date.now() + expiresInMs)

      const [token] = await db
        .insert(uploadTokens)
        .values({
          code,
          userId: request.user.id,
          sceneId,
          maxUploads: clamp(body.maxUploads, 1, 50, 10),
          kinds,
          minterWallet: request.user.wallet ? request.user.wallet.toLowerCase() : null,
          minterVerified: request.user.verified === true,
          expiresAt,
        })
        .returning()

      return reply.status(201).send({
        token: {
          code,
          uploadUrl: uploadUrlFor(code),
          qrUrl: `${config.publicUrl}/api/upload/${code}/qr.png`,
          expiresAt: expiresAt.toISOString(),
          maxUploads: token.maxUploads,
        },
      })
    },
  )

  // ── Validate Token (no auth) ──────────────────────────────────────────
  app.get(
    '/api/upload/:code',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { code } = request.params as { code: string }
      const token = await liveToken(code)
      if (!token) return reply.status(404).send({ error: 'Invalid or expired upload code' })
      if (token.uploadCount >= token.maxUploads) return reply.status(410).send({ error: 'Upload limit reached' })
      return reply.header('Cache-Control', 'private, no-store').send({
        valid: true,
        remainingUploads: token.maxUploads - token.uploadCount,
        expiresAt: token.expiresAt.toISOString(),
        sceneId: token.sceneId,
        kinds: token.kinds,
      })
    },
  )

  // ── QR code of the upload page link (no auth) ─────────────────────────
  app.get(
    '/api/upload/:code/qr.png',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { code } = request.params as { code: string }
      const token = await liveToken(code)
      if (!token) return reply.status(404).send({ error: 'Invalid or expired upload code' })
      const png = await QRCode.toBuffer(uploadUrlFor(code), { margin: 2, width: 512, errorCorrectionLevel: 'M' })
      return reply.header('Cache-Control', 'private, no-store').type('image/png').send(png)
    },
  )

  // ── Start an upload (token auth) ──────────────────────────────────────
  app.post(
    '/api/upload/:code/start',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
    const { code } = request.params as { code: string }
    const token = await liveToken(code)
    if (!token) return reply.status(404).send({ error: 'Invalid or expired upload code' })
    if (token.uploadCount >= token.maxUploads) return reply.status(410).send({ error: 'Upload limit reached' })

    const body = (request.body ?? {}) as { filename?: unknown; contentType?: unknown; sizeBytes?: unknown }
    const sizeBytes = Number(body.sizeBytes)
    if (
      typeof body.filename !== 'string' ||
      !body.filename.trim() ||
      body.filename.length > 255 ||
      CONTROL_CHAR_RE.test(body.filename) ||
      typeof body.contentType !== 'string' ||
      !Number.isInteger(sizeBytes) ||
      sizeBytes <= 0
    ) {
      return reply.status(400).send({ error: 'Missing required fields: filename, contentType, sizeBytes' })
    }
    const verdict = classifyUpload(body.filename, body.contentType, sizeBytes)
    if (verdict.ok && token.kinds && !token.kinds.includes(kindOf(verdict.contentType))) {
      return reply.status(415).send({ error: 'unsupported_type' })
    }

    // Re-check the minter's account status and access to the scene now
    const minter = await loadMinter(token)
    if (!minter) return reply.status(404).send({ error: 'Invalid or expired upload code' })
    if (minter.suspended) return reply.status(403).send(ACCOUNT_SUSPENDED)
    let ownerId = token.userId
    let bookingId: string | null = null
    if (token.sceneId) {
      const dest = await uploadDestination(minter.actor, token.sceneId)
      if (!dest) return reply.status(403).send({ error: 'forbidden' })
      ownerId = dest.ownerId
      bookingId = dest.bookingId
    }

    const isModel = verdict.ok && kindOf(verdict.contentType) === 'model'
    const opts = { quotaStatus: 413, quotaMessage: ownerId === token.userId ? undefined : "The scene owner's storage is full" }
    let assetId: string
    try {
      assetId = isModel
        ? (await reserveModel(ownerId, { filename: body.filename, contentType: body.contentType, sizeBytes, uploadCode: code }, opts)).id
        : (await reserveMedia(ownerId, { filename: body.filename, contentType: body.contentType, sizeBytes, metadata: { uploadCode: code } }, opts)).id
    } catch (err) {
      if (err instanceof StoreMediaError) return reply.status(err.status).send(err.body)
      throw err
    }

    // Spend one upload atomically (a race past the limit undoes the reservation)
    const [spent] = await db
      .update(uploadTokens)
      .set({ uploadCount: sql`${uploadTokens.uploadCount} + 1` })
      .where(and(eq(uploadTokens.id, token.id), sql`${uploadTokens.uploadCount} < ${uploadTokens.maxUploads}`))
      .returning({ uploadCount: uploadTokens.uploadCount })
    if (!spent) {
      if (isModel) await db.delete(assetLibraryItems).where(eq(assetLibraryItems.id, assetId))
      else await db.delete(mediaAssets).where(eq(mediaAssets.id, assetId))
      return reply.status(410).send({ error: 'Upload limit reached' })
    }

    if (token.sceneId) await linkToScene(token.sceneId, isModel ? { assetItemId: assetId } : { mediaAssetId: assetId }, token.userId, bookingId)
    return reply.status(201).send({ assetId, remainingUploads: token.maxUploads - spent.uploadCount })
  })

  // ── Send a started upload's bytes (token auth) ────────────────────────
  app.post(
    '/api/upload/:code/:assetId',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
    const { code, assetId } = request.params as { code: string; assetId: string }
    const token = await liveToken(code)
    if (!token) return reply.status(404).send({ error: 'Invalid or expired upload code' })
    const minter = await loadMinter(token)
    if (!minter) return reply.status(404).send({ error: 'Invalid or expired upload code' })
    if (minter.suspended) return reply.status(403).send(ACCOUNT_SUSPENDED)
    const isId = isUuid(assetId)
    const media = isId ? await db.query.mediaAssets.findFirst({ where: eq(mediaAssets.id, assetId) }) : undefined
    const model = isId && !media ? await db.query.assetLibraryItems.findFirst({ where: eq(assetLibraryItems.id, assetId) }) : undefined
    const codeOf = media ? (media.metadata as { uploadCode?: string } | null)?.uploadCode : model?.uploadCode
    if (!(media || model) || codeOf !== code) return reply.status(404).send({ error: 'Upload not found' })
    const body = (request.body ?? {}) as { fileData?: string }
    if (typeof body.fileData !== 'string' || !body.fileData) return reply.status(400).send({ error: 'Missing required field: fileData' })
    if (body.fileData.length > MAX_UPLOAD_BASE64_LEN) return reply.status(413).send({ error: 'too_large' })

    // Claim it: only one data post per upload gets past 'uploading'
    const [claimed] = media
      ? await db.update(mediaAssets).set({ status: 'processing' })
          .where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.status, 'uploading'))).returning({ id: mediaAssets.id })
      : await db.update(assetLibraryItems).set({ status: 'processing' })
          .where(and(eq(assetLibraryItems.id, assetId), eq(assetLibraryItems.status, 'uploading'))).returning({ id: assetLibraryItems.id })
    if (!claimed) return reply.status(409).send({ error: 'Upload already sent' })

    // The library link to tell the scene about. A model reserved in media before LIV-132 moves to 3D Models once
    // stored, keeping its link id, so the link is looked up once, by the id it had at the start.
    const link = token.sceneId
      ? await db.query.sceneLibrary.findFirst({
          where: (l, { and: all, eq: is }) => all(is(l.sceneId, token.sceneId!), media ? is(l.mediaAssetId, assetId) : is(l.assetItemId, assetId)),
          columns: { id: true },
        })
      : undefined
    const announce = async () => { if (link) await publishLibraryChanged(token.sceneId!, link.id) }
    await announce() // processing
    const data = Buffer.from(body.fileData, 'base64')
    let stored
    try {
      if (media) {
        stored = await fillMedia(assetId, data)
        // A model reserved in media before the split (a phone upload started across the deploy) goes to 3D Models now
        const moved = isModelFile(stored.filename, stored.contentType) ? await moveMediaModel(assetId) : null // announces the link itself
        if (moved?.assetItemId) {
          const item = await db.query.assetLibraryItems.findFirst({ where: eq(assetLibraryItems.id, moved.assetItemId) })
          return reply.status(201).send({ asset: item ? withoutUploadCode(item) : null })
        }
      } else {
        stored = withoutUploadCode(await fillModel(assetId, data))
      }
    } catch (err) {
      await announce()
      if (err instanceof StoreMediaError) return reply.status(err.status).send(err.body)
      throw err
    }
    await announce()
    return reply.status(201).send({ asset: stored })
  })
}
