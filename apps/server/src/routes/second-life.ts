/**
 * Second Life HUD pairing and compact LSL-safe control routes (LIV-199).
 *
 * LSL scripts face strict platform limits: HTTP only, 2 KB request bodies, 16 KB responses,
 * 64 KB script memory, and no crypto wallets. Residents pair their Second Life HUD via a short
 * code approved on `virvi.io/pair/sl/<code>`, claim a short-lived scene-scoped pass, and manage
 * presets, video screens, streams, and image displays directly from inside Second Life.
 *
 * Pairing:
 *   POST   /api/sl/pair                   — Start pairing (public, rate-limited); returns code + approveUrl
 *   GET    /api/sl/pair/:code             — Approval page info (signed-in Virvi account)
 *   POST   /api/sl/pair/:code/approve     — Approve pairing if user has edit access to the scene
 *   POST   /api/sl/pair/:code/claim       — Claim approved pairing (secret verified) -> scene pass JWT
 *   POST   /api/sl/pairings/:id/renew     — Renew scene pass for a live pairing (secret verified)
 *   GET    /api/sl/pairings               — List signed-in user's paired Second Life HUDs
 *   DELETE /api/sl/pairings/:id           — Revoke a Second Life HUD pairing
 *
 * Compact HUD control (Bearer Second Life scene pass; responses guaranteed well under 16 KB):
 *   GET    /api/sl/hud/state              — Compact presets, video screens, and images for the paired scene
 *   POST   /api/sl/hud/preset             — Switch active preset
 *   POST   /api/sl/hud/video              — Toggle enabled/live or update liveSrc on a video screen
 *   POST   /api/sl/hud/image              — Toggle enabled or update imageSrc on an image display
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { randomInt } from 'node:crypto'
import { and, asc, desc, eq, gt, isNull } from 'drizzle-orm'
import { HYPERFY_PAIRING, normalizePairingCode } from '@virvixr/shared'
import { config } from '../config.js'
import { db } from '../db/connection.js'
import { sceneElements, scenePresets, scenes, secondLifePairings, users } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { actorFromClaims } from '../auth/actor.js'
import { sameHash, sha256 } from '../auth/hash.js'
import { getSceneAccess, type SceneAccess } from '../auth/permissions.js'
import { isUuid } from '../auth/scene-from.js'
import { ACCOUNT_SUSPENDED, freshSuspensions, isSuspended } from '../auth/suspensions.js'
import { dispatchPlatformCallbacks } from '../integrations/platform-hooks.js'
import { recordSceneActivity } from '../scenes/activity.js'

const SHA256_HEX = /^[0-9a-f]{64}$/i
const SL_PASS_TTL = '2h'
const SL_PAIR_CODE_TTL_MS = 10 * 60_000
const MAX_SL_ITEMS = 25

function newCode(): string {
  let code = ''
  for (let i = 0; i < HYPERFY_PAIRING.codeLength; i++) {
    code += HYPERFY_PAIRING.codeAlphabet[randomInt(HYPERFY_PAIRING.codeAlphabet.length)]
  }
  return code
}

export function roleForAccess(a: SceneAccess): 'host' | 'cohost' | 'editor' | null {
  if (a.level === 'admin' || a.level === 'owner') return 'host'
  if (a.level === 'cohost') return 'cohost'
  if (a.level === 'editor') return 'editor'
  if (a.level === 'grant' && (a.booking?.role === 'host' || a.booking?.role === 'cohost')) return a.booking.role
  return null
}

function cleanStr(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null
  const s = v.trim()
  return s.length > 0 && s.length <= max ? s : null
}

function isSafeMediaUrl(v: unknown): v is string {
  if (typeof v !== 'string') return false
  const s = v.trim()
  return s.length > 0 && s.length <= 2048 && /^https?:\/\/[^\s\x00-\x1f\x7f]+$/i.test(s)
}

interface SlPassClaims {
  id: string
  email: null
  kind: 'scene'
  via: 'second_life'
  sceneId: string
  pairingId: string
  role: 'host' | 'cohost' | 'editor'
  avatarKey: string
  avatarName: string
}

async function liveSceneRoleForUser(userId: string, sceneId: string): Promise<'host' | 'cohost' | 'editor' | null> {
  const [u] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId)).limit(1)
  if (!u) return null
  const access = await getSceneAccess({ userId, role: u.role, wallet: null, verified: true }, sceneId)
  return roleForAccess(access)
}

async function requireSlPass(request: FastifyRequest, reply: FastifyReply): Promise<SlPassClaims | null> {
  try {
    await request.jwtVerify()
  } catch {
    void reply.status(401).send({ error: 'unauthorized' })
    return null
  }
  const u = request.user as unknown as Partial<SlPassClaims>
  if (u?.kind !== 'scene' || u.via !== 'second_life' || !isUuid(u.sceneId ?? '') || !isUuid(u.pairingId ?? '')) {
    void reply.status(403).send({ error: 'sl_pass_required' })
    return null
  }
  try {
    await freshSuspensions()
  } catch {
    void reply.status(503).send({ error: 'auth_unavailable' })
    return null
  }
  if (isSuspended(u.id)) {
    void reply.status(403).send(ACCOUNT_SUSPENDED)
    return null
  }
  const [pairing] = await db
    .select()
    .from(secondLifePairings)
    .where(and(eq(secondLifePairings.id, u.pairingId!), isNull(secondLifePairings.revokedAt)))
    .limit(1)
  if (!pairing || !pairing.approvedAt || !pairing.userId || pairing.sceneId !== u.sceneId) {
    void reply.status(401).send({ error: 'pairing_revoked' })
    return null
  }
  if (isSuspended(pairing.userId)) {
    void reply.status(403).send(ACCOUNT_SUSPENDED)
    return null
  }
  const liveRole = await liveSceneRoleForUser(pairing.userId, pairing.sceneId)
  if (!liveRole) {
    void reply.status(403).send({ error: 'scene_access_revoked' })
    return null
  }
  return { ...(u as SlPassClaims), role: liveRole }
}

export async function requireAccountSession(request: FastifyRequest, reply: FastifyReply) {
  const u = request.user as { id?: string; guest?: boolean; trial?: boolean; kind?: string; viaApiKey?: boolean; readOnlyKey?: boolean; via?: string }
  if (!u?.id || u.guest || u.trial || u.kind === 'scene' || u.viaApiKey || u.readOnlyKey || u.via) {
    return reply.status(403).send({ error: 'Forbidden' })
  }
}

export default async function secondLifeRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  const mintSlToken = (p: typeof secondLifePairings.$inferSelect): string => {
    const claims: SlPassClaims = {
      id: p.userId!,
      email: null,
      kind: 'scene',
      via: 'second_life',
      sceneId: p.sceneId,
      pairingId: p.id,
      role: p.role ?? 'editor',
      avatarKey: p.avatarKey,
      avatarName: p.avatarName,
    }
    return app.jwt.sign(claims, { expiresIn: SL_PASS_TTL })
  }

  // ── 1. Start pairing from inside Second Life LSL HUD ───────────────────
  app.post('/api/sl/pair', { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } }, async (request, reply) => {
    const body = (request.body ?? {}) as { sceneId?: unknown; avatarKey?: unknown; avatarName?: unknown; secretHash?: unknown }
    const sceneId = cleanStr(body.sceneId, 64)
    const avatarKey = cleanStr(body.avatarKey ?? request.headers['x-secondlife-owner-key'], 64)
    const avatarName = cleanStr(body.avatarName ?? request.headers['x-secondlife-owner-name'], 80) ?? 'Second Life Resident'
    const secretHash = typeof body.secretHash === 'string' && SHA256_HEX.test(body.secretHash) ? body.secretHash.toLowerCase() : null

    if (!sceneId || !isUuid(sceneId) || !avatarKey || !secretHash) {
      return reply.status(400).send({ error: 'invalid_request', message: 'Send sceneId, avatarKey, and secretHash (sha256 hex).' })
    }

    const [scene] = await db
      .select({ id: scenes.id, name: scenes.name, deletedAt: scenes.deletedAt })
      .from(scenes)
      .where(eq(scenes.id, sceneId))
      .limit(1)
    if (!scene || scene.deletedAt) {
      return reply.status(404).send({ error: 'scene_not_found' })
    }

    const now = new Date()
    const expiresAt = new Date(now.getTime() + SL_PAIR_CODE_TTL_MS)
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = newCode()
      try {
        await db.insert(secondLifePairings).values({
          sceneId: scene.id,
          avatarKey,
          avatarName,
          codeHash: sha256(code),
          secretHash,
          expiresAt,
          createdAt: now,
        })
        return reply.status(201).send({
          code,
          approveUrl: `${config.webAppUrl}/pair/sl/${code}`,
          expiresAt: expiresAt.toISOString(),
        })
      } catch (err) {
        if (attempt === 4) throw err
      }
    }
    return reply.status(500).send({ error: 'code_generation_failed' })
  })

  // ── 2. Approval page lookup (signed-in Virvi user) ─────────────────────
  app.get('/api/sl/pair/:code', { preHandler: [authenticate, requireAccountSession] }, async (request, reply) => {
    const code = normalizePairingCode(String((request.params as { code?: string }).code ?? ''))
    if (!code) return reply.status(404).send({ error: 'not_found' })

    const [row] = await db
      .select()
      .from(secondLifePairings)
      .where(and(eq(secondLifePairings.codeHash, sha256(code)), isNull(secondLifePairings.revokedAt)))
      .limit(1)
    if (!row || row.expiresAt.getTime() <= Date.now()) {
      return reply.status(404).send({ error: 'not_found' })
    }
    const [scene] = await db
      .select({ id: scenes.id, name: scenes.name, deletedAt: scenes.deletedAt })
      .from(scenes)
      .where(eq(scenes.id, row.sceneId))
      .limit(1)
    if (!scene || scene.deletedAt) return reply.status(404).send({ error: 'scene_not_found' })

    const access = await getSceneAccess(actorFromClaims(request.user), scene.id)
    const role = roleForAccess(access)
    return reply.send({
      pairing: {
        sceneId: scene.id,
        sceneName: scene.name,
        avatarKey: row.avatarKey,
        avatarName: row.avatarName,
        approved: !!row.approvedAt,
        canApprove: !!role,
        role,
        expiresAt: row.expiresAt.toISOString(),
      },
    })
  })

  // ── 3. Approve pairing (signed-in Virvi user with edit access) ─────────
  app.post(
    '/api/sl/pair/:code/approve',
    { preHandler: [authenticate, requireAccountSession], config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const code = normalizePairingCode(String((request.params as { code?: string }).code ?? ''))
      if (!code) return reply.status(404).send({ error: 'not_found' })

      const now = new Date()
      const [row] = await db
        .select()
        .from(secondLifePairings)
        .where(and(eq(secondLifePairings.codeHash, sha256(code)), isNull(secondLifePairings.revokedAt)))
        .limit(1)
      if (!row || row.expiresAt.getTime() <= now.getTime()) {
        return reply.status(404).send({ error: 'not_found' })
      }
      if (row.approvedAt) {
        return reply.status(409).send({ error: 'already_approved', message: 'This pairing code has already been approved.' })
      }

      const access = await getSceneAccess(actorFromClaims(request.user), row.sceneId)
      const role = roleForAccess(access)
      if (!role) {
        return reply.status(403).send({ error: 'no_edit_access', message: 'You need editor, co-host, or host access to pair a Second Life HUD to this scene.' })
      }

      // Single-approval atomic transition: a second approver cannot overwrite userId/role on a live pairing.
      const [approved] = await db
        .update(secondLifePairings)
        .set({ userId: request.user.id, role, approvedAt: now })
        .where(
          and(
            eq(secondLifePairings.id, row.id),
            isNull(secondLifePairings.approvedAt),
            isNull(secondLifePairings.revokedAt),
            gt(secondLifePairings.expiresAt, now),
          ),
        )
        .returning({ id: secondLifePairings.id })
      if (!approved) {
        return reply.status(409).send({ error: 'already_approved', message: 'This pairing code has already been approved.' })
      }

      return reply.send({ approved: true, role, avatarName: row.avatarName })
    },
  )

  // ── 4. Claim approved pairing from LSL HUD ─────────────────────────────
  app.post('/api/sl/pair/:code/claim', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
    const code = normalizePairingCode(String((request.params as { code?: string }).code ?? ''))
    const secret = cleanStr((request.body as { secret?: unknown } | undefined)?.secret, 256)
    if (!code || !secret) return reply.status(400).send({ error: 'code_and_secret_required' })

    const now = new Date()
    const [row] = await db
      .select()
      .from(secondLifePairings)
      .where(and(eq(secondLifePairings.codeHash, sha256(code)), isNull(secondLifePairings.revokedAt)))
      .limit(1)
    if (!row || !sameHash(row.secretHash, sha256(secret))) {
      return reply.status(401).send({ error: 'invalid_credentials' })
    }
    if (row.claimedAt || row.expiresAt.getTime() <= now.getTime()) {
      return reply.send({ status: 'expired' })
    }
    if (!row.approvedAt || !row.userId) {
      return reply.send({ status: 'pending' })
    }
    try {
      await freshSuspensions()
    } catch {
      return reply.status(503).send({ error: 'auth_unavailable' })
    }
    if (isSuspended(row.userId)) {
      return reply.status(403).send(ACCOUNT_SUSPENDED)
    }
    const liveRole = await liveSceneRoleForUser(row.userId, row.sceneId)
    if (!liveRole) {
      return reply.status(403).send({ error: 'scene_access_revoked' })
    }

    // Single-use claim: once claimed, subsequent renewals must use POST /api/sl/pairings/:id/renew.
    const [claimed] = await db
      .update(secondLifePairings)
      .set({ claimedAt: now, lastSeenAt: now, role: liveRole })
      .where(
        and(
          eq(secondLifePairings.id, row.id),
          isNull(secondLifePairings.claimedAt),
          isNull(secondLifePairings.revokedAt),
          gt(secondLifePairings.expiresAt, now),
        ),
      )
      .returning({ id: secondLifePairings.id })
    if (!claimed) {
      return reply.send({ status: 'expired' })
    }

    const [scene] = await db.select({ name: scenes.name }).from(scenes).where(eq(scenes.id, row.sceneId)).limit(1)
    return reply
      .header('Cache-Control', 'no-store')
      .header('Pragma', 'no-cache')
      .send({
        status: 'approved',
        pairingId: row.id,
        sceneId: row.sceneId,
        sceneName: scene?.name ?? 'Scene',
        role: liveRole,
        token: mintSlToken({ ...row, role: liveRole }),
      })
  })

  // ── 5. Renew pass from LSL HUD ─────────────────────────────────────────
  app.post<{ Params: { id: string }; Body: { secret?: unknown } }>(
    '/api/sl/pairings/:id/renew',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const secret = cleanStr(request.body?.secret, 256)
      if (!isUuid(request.params.id) || !secret) return reply.status(400).send({ error: 'invalid_request' })

      const [row] = await db
        .select()
        .from(secondLifePairings)
        .where(and(eq(secondLifePairings.id, request.params.id), isNull(secondLifePairings.revokedAt)))
        .limit(1)
      if (!row || !row.approvedAt || !row.userId || !sameHash(row.secretHash, sha256(secret))) {
        return reply.status(401).send({ error: 'invalid_or_revoked' })
      }
      try {
        await freshSuspensions()
      } catch {
        return reply.status(503).send({ error: 'auth_unavailable' })
      }
      if (isSuspended(row.userId)) {
        return reply.status(403).send(ACCOUNT_SUSPENDED)
      }
      const liveRole = await liveSceneRoleForUser(row.userId, row.sceneId)
      if (!liveRole) {
        return reply.status(403).send({ error: 'scene_access_revoked' })
      }
      await db.update(secondLifePairings).set({ lastSeenAt: new Date(), role: liveRole }).where(eq(secondLifePairings.id, row.id))
      return reply
        .header('Cache-Control', 'no-store')
        .header('Pragma', 'no-cache')
        .send({ token: mintSlToken({ ...row, role: liveRole }), role: liveRole })
    },
  )

  // ── 6. Manage own Second Life HUD pairings (signed-in Virvi user) ──────
  app.get('/api/sl/pairings', { preHandler: [authenticate, requireAccountSession] }, async (request, reply) => {
    const rows = await db
      .select({
        id: secondLifePairings.id,
        sceneId: secondLifePairings.sceneId,
        sceneName: scenes.name,
        avatarKey: secondLifePairings.avatarKey,
        avatarName: secondLifePairings.avatarName,
        role: secondLifePairings.role,
        approvedAt: secondLifePairings.approvedAt,
        lastSeenAt: secondLifePairings.lastSeenAt,
      })
      .from(secondLifePairings)
      .innerJoin(scenes, eq(scenes.id, secondLifePairings.sceneId))
      .where(and(eq(secondLifePairings.userId, request.user.id), isNull(secondLifePairings.revokedAt)))
      .orderBy(desc(secondLifePairings.approvedAt))
      .limit(50)
    return reply.send({ pairings: rows })
  })

  app.delete<{ Params: { id: string } }>('/api/sl/pairings/:id', { preHandler: [authenticate, requireAccountSession] }, async (request, reply) => {
    if (!isUuid(request.params.id)) return reply.status(404).send({ error: 'not_found' })
    const updated = await db
      .update(secondLifePairings)
      .set({ revokedAt: new Date() })
      .where(and(eq(secondLifePairings.id, request.params.id), eq(secondLifePairings.userId, request.user.id), isNull(secondLifePairings.revokedAt)))
      .returning({ id: secondLifePairings.id })
    if (!updated.length) return reply.status(404).send({ error: 'not_found' })
    return reply.send({ revoked: true })
  })

  // ── 7. Compact LSL HUD Read & Edit Routes (< 16 KB responses) ──────────
  app.get('/api/sl/hud/state', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (request, reply) => {
    const pass = await requireSlPass(request, reply)
    if (!pass) return

    const [scene] = await db
      .select({ id: scenes.id, name: scenes.name, activePresetId: scenes.activePresetId, deletedAt: scenes.deletedAt })
      .from(scenes)
      .where(eq(scenes.id, pass.sceneId))
      .limit(1)
    if (!scene || scene.deletedAt) return reply.status(404).send({ error: 'scene_not_found' })

    const presets = await db
      .select({ id: scenePresets.id, name: scenePresets.name })
      .from(scenePresets)
      .where(eq(scenePresets.sceneId, scene.id))
      .orderBy(asc(scenePresets.createdAt))
      .limit(MAX_SL_ITEMS)

    const elements = scene.activePresetId
      ? await db
          .select({
            id: sceneElements.id,
            type: sceneElements.type,
            name: sceneElements.name,
            enabled: sceneElements.enabled,
            properties: sceneElements.properties,
          })
          .from(sceneElements)
          .where(eq(sceneElements.presetId, scene.activePresetId))
          .orderBy(asc(sceneElements.name))
      : []

    const videos = elements
      .filter((e) => e.type === 'video')
      .slice(0, MAX_SL_ITEMS)
      .map((e) => {
        const p = (e.properties ?? {}) as Record<string, unknown>
        return {
          id: e.id,
          name: e.name.slice(0, 48),
          enabled: e.enabled,
          isLive: Boolean(p.isLive),
          liveSrc: typeof p.liveSrc === 'string' ? p.liveSrc.slice(0, 240) : '',
        }
      })

    const images = elements
      .filter((e) => e.type === 'image')
      .slice(0, MAX_SL_ITEMS)
      .map((e) => {
        const p = (e.properties ?? {}) as Record<string, unknown>
        return {
          id: e.id,
          name: e.name.slice(0, 48),
          enabled: e.enabled,
          imageSrc: typeof p.imageSrc === 'string' ? p.imageSrc.slice(0, 240) : '',
        }
      })

    return reply.send({
      sceneId: scene.id,
      sceneName: scene.name.slice(0, 64),
      activePresetId: scene.activePresetId,
      role: pass.role,
      presets: presets.map((p) => ({ id: p.id, name: p.name.slice(0, 48), active: p.id === scene.activePresetId })),
      videos,
      images,
    })
  })

  app.post<{ Body: { presetId?: unknown } }>('/api/sl/hud/preset', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request, reply) => {
    const pass = await requireSlPass(request, reply)
    if (!pass) return
    const presetId = cleanStr(request.body?.presetId, 64)
    if (!presetId || !isUuid(presetId)) return reply.status(400).send({ error: 'preset_id_required' })

    const [preset] = await db
      .select({ id: scenePresets.id, name: scenePresets.name })
      .from(scenePresets)
      .innerJoin(scenes, eq(scenes.id, scenePresets.sceneId))
      .where(and(eq(scenePresets.id, presetId), eq(scenePresets.sceneId, pass.sceneId), isNull(scenes.deletedAt)))
      .limit(1)
    if (!preset) return reply.status(404).send({ error: 'preset_not_found' })

    await db.update(scenes).set({ activePresetId: preset.id, updatedAt: new Date() }).where(eq(scenes.id, pass.sceneId))
    await recordSceneActivity(
      pass.sceneId,
      { userId: pass.id, wallet: null, via: 'in_world' },
      'preset.activated',
      { type: 'preset', id: preset.id, name: preset.name },
    ).catch(() => {})
    void dispatchPlatformCallbacks(pass.sceneId, { event: 'preset_changed', sceneId: pass.sceneId, presetId: preset.id })
    return reply.send({ ok: true, activePresetId: preset.id, presetName: preset.name })
  })

  app.post<{ Body: { elementId?: unknown; enabled?: unknown; isLive?: unknown; liveSrc?: unknown } }>(
    '/api/sl/hud/video',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const pass = await requireSlPass(request, reply)
      if (!pass) return
      const elementId = cleanStr(request.body?.elementId, 64)
      if (!elementId || !isUuid(elementId)) return reply.status(400).send({ error: 'element_id_required' })

      const [el] = await db
        .select({
          id: sceneElements.id,
          name: sceneElements.name,
          type: sceneElements.type,
          enabled: sceneElements.enabled,
          properties: sceneElements.properties,
          sceneId: scenePresets.sceneId,
        })
        .from(sceneElements)
        .innerJoin(scenePresets, eq(scenePresets.id, sceneElements.presetId))
        .innerJoin(scenes, eq(scenes.id, scenePresets.sceneId))
        .where(and(eq(sceneElements.id, elementId), eq(scenePresets.sceneId, pass.sceneId), eq(sceneElements.type, 'video'), isNull(scenes.deletedAt)))
        .limit(1)
      if (!el) return reply.status(404).send({ error: 'video_not_found' })

      const prevProps = (el.properties ?? {}) as Record<string, unknown>
      const nextProps = { ...prevProps }
      if (typeof request.body?.isLive === 'boolean') nextProps.isLive = request.body.isLive
      if (request.body?.liveSrc !== undefined) {
        if (request.body.liveSrc === '' || request.body.liveSrc === null) {
          nextProps.liveSrc = ''
        } else if (isSafeMediaUrl(request.body.liveSrc)) {
          nextProps.liveSrc = request.body.liveSrc.trim()
        } else {
          return reply.status(400).send({ error: 'invalid_live_src' })
        }
      }
      const nextEnabled = typeof request.body?.enabled === 'boolean' ? request.body.enabled : el.enabled

      await db
        .update(sceneElements)
        .set({ enabled: nextEnabled, properties: nextProps, updatedAt: new Date() })
        .where(eq(sceneElements.id, el.id))

      await recordSceneActivity(
        pass.sceneId,
        { userId: pass.id, wallet: null, via: 'in_world' },
        'element.updated',
        { type: 'video', id: el.id, name: el.name },
      ).catch(() => {})
      void dispatchPlatformCallbacks(pass.sceneId, {
        event: 'element_updated',
        sceneId: pass.sceneId,
        elementId: el.id,
        elementType: 'video',
        enabled: nextEnabled,
        ...nextProps,
      })

      return reply.send({ ok: true, id: el.id, enabled: nextEnabled, isLive: Boolean(nextProps.isLive), liveSrc: String(nextProps.liveSrc ?? '') })
    },
  )

  app.post<{ Body: { elementId?: unknown; enabled?: unknown; imageSrc?: unknown } }>(
    '/api/sl/hud/image',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const pass = await requireSlPass(request, reply)
      if (!pass) return
      const elementId = cleanStr(request.body?.elementId, 64)
      if (!elementId || !isUuid(elementId)) return reply.status(400).send({ error: 'element_id_required' })

      const [el] = await db
        .select({
          id: sceneElements.id,
          name: sceneElements.name,
          type: sceneElements.type,
          enabled: sceneElements.enabled,
          properties: sceneElements.properties,
          sceneId: scenePresets.sceneId,
        })
        .from(sceneElements)
        .innerJoin(scenePresets, eq(scenePresets.id, sceneElements.presetId))
        .innerJoin(scenes, eq(scenes.id, scenePresets.sceneId))
        .where(and(eq(sceneElements.id, elementId), eq(scenePresets.sceneId, pass.sceneId), eq(sceneElements.type, 'image'), isNull(scenes.deletedAt)))
        .limit(1)
      if (!el) return reply.status(404).send({ error: 'image_not_found' })

      const prevProps = (el.properties ?? {}) as Record<string, unknown>
      const nextProps = { ...prevProps }
      if (request.body?.imageSrc !== undefined) {
        if (request.body.imageSrc === '' || request.body.imageSrc === null) {
          nextProps.imageSrc = ''
        } else if (isSafeMediaUrl(request.body.imageSrc)) {
          nextProps.imageSrc = request.body.imageSrc.trim()
        } else {
          return reply.status(400).send({ error: 'invalid_image_src' })
        }
      }
      const nextEnabled = typeof request.body?.enabled === 'boolean' ? request.body.enabled : el.enabled

      await db
        .update(sceneElements)
        .set({ enabled: nextEnabled, properties: nextProps, updatedAt: new Date() })
        .where(eq(sceneElements.id, el.id))

      await recordSceneActivity(
        pass.sceneId,
        { userId: pass.id, wallet: null, via: 'in_world' },
        'element.updated',
        { type: 'image', id: el.id, name: el.name },
      ).catch(() => {})
      void dispatchPlatformCallbacks(pass.sceneId, {
        event: 'element_updated',
        sceneId: pass.sceneId,
        elementId: el.id,
        elementType: 'image',
        enabled: nextEnabled,
        ...nextProps,
      })

      return reply.send({ ok: true, id: el.id, enabled: nextEnabled, imageSrc: String(nextProps.imageSrc ?? '') })
    },
  )
}
