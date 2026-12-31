import type { FastifyInstance } from 'fastify'
import { dashboardUrl } from '../http/dashboard-url.js'
import { notify } from '../notifications/notifications.js'
import { clearPublicEventsCache } from './public-events.js'
import { emailOwner, escapeHtml, logModeration, oneLine } from '../library/moderation-log.js'
import { noteSuspension } from '../auth/suspensions.js'
import { and, eq, sql, ilike, or, count, desc, isNull } from 'drizzle-orm'
import { db } from '../db/connection.js'
import {
  users,
  organizations,
  orgMembers,
  scenes,
  mediaAssets,
  subscriptions,
  catalogPacks,
  arReports,
  arSpaces,
} from '../db/schema.js'
import { listPacks } from '../catalog/packs.js'
import { hostedWorldsBlockingDelete } from '../hyperfy/hosting.js'
import { softDeleteOrg } from '../scenes/deleted.js'
import { deleteImportFiles, importsGoingWith } from '../services/import/imports.js'
import { authenticate } from '../middleware/auth.js'
import { requireAdmin } from '../auth/admin.js'
import { isUuid } from '../auth/scene-from.js'
import { deleteUserWithModels, releaseModelFiles } from '../library/user-models.js'
import { deleteMyBeatData } from '../beats/retention.js'
import { deleteMyGiveawayData, giveawaysBlockingDelete } from '../giveaways/account.js'
import { handOverDesigns } from '../studio/handover.js'
import { privacyStatusesFor } from '../auth/privacy.js'
import { termsStatusesFor } from '../auth/terms.js'
import { blockAdminWelcomeDropEntry, listAdminWelcomeDrop } from '../proof/welcome-drop/service.js'


const DISALLOWED_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

export default async function adminRoutes(app: FastifyInstance) {
  // All admin routes require authentication + admin role
  app.addHook('preHandler', authenticate)
  app.addHook('preHandler', requireAdmin)
  app.addHook('onSend', async (_request, reply) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
  })

  // ── Catalog packs: switch a pack's models off (hidden from browsing and new links) or on ──

  app.get('/api/admin/catalog/packs', async (_request, reply) => {
    return reply.send({ packs: await listPacks() })
  })

  app.patch<{ Params: { id: string }; Body: { enabled?: unknown } }>('/api/admin/catalog/packs/:id', async (request, reply) => {
    const enabled = request.body?.enabled
    if (typeof enabled !== 'boolean') return reply.status(400).send({ error: 'enabled must be true or false' })
    if (!request.params.id || request.params.id.length > 128) return reply.status(404).send({ error: 'Pack not found' })
    const [row] = await db.update(catalogPacks).set({ enabled }).where(eq(catalogPacks.id, request.params.id)).returning({ id: catalogPacks.id })
    if (!row) return reply.status(404).send({ error: 'Pack not found' })
    const [pack] = await listPacks(row.id)
    return reply.send({ pack })
  })

  // ── Virvi Spaces reports: what visitors sent from the Quest menu ──

  app.get<{ Querystring: { status?: string } }>('/api/admin/ar-reports', async (request, reply) => {
    const status = request.query.status ?? 'open'
    if (!['open', 'resolved', 'all'].includes(status)) return reply.status(400).send({ error: 'bad_status' })
    const reports = await db
      .select({
        id: arReports.id,
        spaceId: arReports.spaceId,
        spaceName: arSpaces.name,
        sceneId: arSpaces.sceneId,
        sceneName: scenes.name,
        reason: arReports.reason,
        platform: arReports.platform,
        status: arReports.status,
        createdAt: arReports.createdAt,
      })
      .from(arReports)
      .innerJoin(arSpaces, eq(arSpaces.id, arReports.spaceId))
      .innerJoin(scenes, eq(scenes.id, arSpaces.sceneId))
      .where(status === 'all' ? undefined : eq(arReports.status, status))
      .orderBy(desc(arReports.createdAt))
      .limit(200)
    return reply.send({ reports })
  })

  app.patch<{ Params: { id: string }; Body: { status?: unknown } }>('/api/admin/ar-reports/:id', async (request, reply) => {
    const status = request.body?.status
    if (status !== 'open' && status !== 'resolved') return reply.status(400).send({ error: 'bad_status' })
    if (!isUuid(request.params.id)) return reply.status(404).send({ error: 'not_found' })
    const [row] = await db.update(arReports).set({ status }).where(eq(arReports.id, request.params.id)).returning({ id: arReports.id, status: arReports.status })
    if (!row) return reply.status(404).send({ error: 'not_found' })
    await logModeration({ targetType: 'ar_report', targetId: row.id, action: status === 'resolved' ? 'resolved' : 'reopened', actorId: request.user.id })
    return reply.send({ report: row })
  })

  // ── GET /api/admin/stats — system-wide statistics ─────────────────────────

  app.get('/api/admin/stats', async (_request, reply) => {
    const [
      [{ totalUsers, trialGuests }],
      [{ totalOrgs }],
      [{ totalScenes }],
      [{ totalMedia }],
      [{ totalStorageBytes }],
      subscriptionsByTier,
    ] = await Promise.all([
      // Trial guests are not users: counted apart
      db.select({
        totalUsers: sql<number>`(count(*) FILTER (WHERE NOT ${users.isTrial}))::int`,
        trialGuests: sql<number>`(count(*) FILTER (WHERE ${users.isTrial}))::int`,
      }).from(users),
      db.select({ totalOrgs: sql<number>`count(*)::int` }).from(organizations),
      db.select({ totalScenes: sql<number>`count(*)::int` }).from(scenes).where(isNull(scenes.deletedAt)),
      db.select({ totalMedia: sql<number>`count(*)::int` }).from(mediaAssets),
      // Images & Video plus people's 3D Models uploads, counted as the quota counts them (catalog and paid Studio pieces aside)
      db.execute(sql`SELECT (coalesce((SELECT sum(size_bytes) FROM media_assets), 0) + coalesce((SELECT sum(file_size_bytes) FROM asset_library_items WHERE uploaded_by IS NOT NULL AND coalesce(source_ref, '') NOT LIKE 'studio:%'), 0))::bigint AS "totalStorageBytes"`)
        .then((r) => (Array.isArray(r) ? r : (r as { rows: unknown[] }).rows) as Array<{ totalStorageBytes: string }>),
      db
        .select({
          tier: subscriptions.tier,
          count: sql<number>`count(*)::int`,
        })
        .from(subscriptions)
        .where(eq(subscriptions.status, 'active'))
        .groupBy(subscriptions.tier),
    ])

    const activeSubscriptionsByTier: Record<string, number> = {}
    for (const row of subscriptionsByTier) {
      activeSubscriptionsByTier[row.tier] = row.count
    }

    return reply.send({
      totalUsers,
      trialGuests,
      totalOrgs,
      totalScenes,
      totalMedia,
      totalStorageBytes: Number(totalStorageBytes),
      activeSubscriptionsByTier,
    })
  })

  // ── GET /api/admin/users — list all users with pagination ─────────────────

  app.get<{
    Querystring: { limit?: string; offset?: string; search?: string }
  }>('/api/admin/users', async (request, reply) => {
    const rawLimit = Number(request.query.limit)
    const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 200) : 50
    const rawOffset = Number(request.query.offset)
    const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0
    const rawSearch = request.query.search?.trim().slice(0, 200)
    const search = rawSearch ? escapeLike(rawSearch) : ''

    // Trial guests are not listed
    const conditions = and(
      eq(users.isTrial, false),
      search ? or(ilike(users.displayName, `%${search}%`), ilike(users.email, `%${search}%`)) : undefined,
    )

    const [rows, [{ total }]] = await Promise.all([
      db
        .select({
          id: users.id,
          displayName: users.displayName,
          email: users.email,
          role: users.role,
          createdAt: users.createdAt,
          activeOrgId: users.activeOrgId,
          // LIV-34
          suspendedAt: users.suspendedAt,
          suspendedReason: users.suspendedReason,
        })
        .from(users)
        .where(conditions)
        .orderBy(users.createdAt)
        .limit(limit)
        .offset(offset),
      db
        .select({ total: sql<number>`count(*)::int` })
        .from(users)
        .where(conditions),
    ])

    // Each account's Terms agreement and privacy choice, and when (GDPR notice)
    const ids = rows.map((r) => r.id)
    const [terms, privacy] = await Promise.all([termsStatusesFor(ids), privacyStatusesFor(ids)])
    return reply.send({ users: rows.map((r) => ({ ...r, terms: terms.get(r.id), privacy: privacy.get(r.id) })), total, limit, offset })
  })

  // ── GET /api/admin/users/:userId — single user details ────────────────────

  app.get<{ Params: { userId: string } }>('/api/admin/users/:userId', async (request, reply) => {
    const { userId } = request.params
    if (!isUuid(userId)) {
      return reply.status(404).send({ error: 'User not found' })
    }

    const user = await db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: { trialIpHash: false, trialDeviceHash: false },
      with: {
        orgMemberships: {
          with: {
            org: true,
          },
        },
      },
    })

    if (!user) {
      return reply.status(404).send({ error: 'User not found' })
    }

    // Fetch subscription for this user
    const [subscription] = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.userId, userId))
      .limit(1)

    const [terms, privacy] = await Promise.all([termsStatusesFor([userId]), privacyStatusesFor([userId])])
    return reply
      .header('Cache-Control', 'private, no-store')
      .send({ user, subscription: subscription || null, terms: terms.get(userId), privacy: privacy.get(userId) })
  })

  // ── PUT /api/admin/users/:userId/role — update user role ──────────────────

  app.put<{ Params: { userId: string }; Body: { role?: unknown } }>(
    '/api/admin/users/:userId/role',
    async (request, reply) => {
      const { userId } = request.params
      const role = (request.body as { role?: unknown } | null)?.role

      if (typeof role !== 'string' || !['admin', 'creator', 'viewer'].includes(role)) {
        return reply.status(400).send({ error: 'Invalid role. Must be admin, creator, or viewer.' })
      }
      if (!isUuid(userId)) {
        return reply.status(404).send({ error: 'User not found' })
      }
      if (userId === request.user.id && role !== 'admin') {
        return reply.status(400).send({ error: 'not_yourself', message: "You can't demote your own admin account." })
      }

      const existing = await db.query.users.findFirst({ where: eq(users.id, userId) })
      if (!existing) {
        return reply.status(404).send({ error: 'User not found' })
      }

      const [updated] = await db
        .update(users)
        .set({ role: role as 'admin' | 'creator' | 'viewer', updatedAt: new Date() })
        .where(eq(users.id, userId))
        .returning({
          id: users.id,
          displayName: users.displayName,
          email: users.email,
          role: users.role,
          activeOrgId: users.activeOrgId,
          createdAt: users.createdAt,
          updatedAt: users.updatedAt,
        })

      if (existing.role !== updated.role) {
        await logModeration({
          targetType: 'user',
          targetId: userId,
          action: `role:${existing.role}->${updated.role}`,
          actorId: request.user.id,
          ownerId: userId,
        })
      }

      return reply.send({ user: updated })
    },
  )

  // ── LIV-34: warn, suspend and lift a suspension ─────────────────────────────
  // A reason is required for each: the person sees it (by email; a warning also in their bell). Every one is logged.

  const reasonOf = (body: unknown) => {
    const r = (body as { reason?: unknown } | null)?.reason
    if (typeof r !== 'string' || DISALLOWED_CONTROL_RE.test(r)) return null
    const trimmed = r.trim()
    return trimmed && trimmed.length <= 1000 ? trimmed : null
  }
  const target = async (request: { params: { userId: string }; user: { id: string } }, reply: any) => {
    if (!isUuid(request.params.userId)) { reply.status(404).send({ error: 'User not found' }); return null }
    if (request.params.userId === request.user.id) { reply.status(400).send({ error: 'not_yourself', message: "You can't do that to your own account." }); return null }
    const u = await db.query.users.findFirst({ where: eq(users.id, request.params.userId) })
    if (!u) { reply.status(404).send({ error: 'User not found' }); return null }
    return u
  }

  app.post<{ Params: { userId: string }; Body: { reason?: unknown } }>('/api/admin/users/:userId/warn', async (request, reply) => {
    const u = await target(request, reply)
    if (!u) return
    const reason = reasonOf(request.body)
    if (!reason) return reply.status(400).send({ error: 'reason_required', message: 'Say what the warning is for (up to 1,000 characters).' })
    await logModeration({ targetType: 'user', targetId: u.id, action: 'warned', reason, actorId: request.user.id, ownerId: u.id })
    await notify(u.id, 'account_warning', { reason }).catch(() => {})
    await emailOwner(u.id, 'A warning about your Virvi account', `<p>A Virvi admin reviewed your account and is warning you about this:</p><p>${escapeHtml(oneLine(reason))}</p><p>Please follow the <a href="${dashboardUrl('/terms/')}">Terms</a>. If it happens again, your account may be suspended. Reply to this email if you think this is a mistake.</p>`)
    return { warned: true }
  })

  app.post<{ Params: { userId: string }; Body: { reason?: unknown } }>('/api/admin/users/:userId/suspend', async (request, reply) => {
    const u = await target(request, reply)
    if (!u) return
    if (u.role === 'admin') return reply.status(400).send({ error: 'is_admin', message: 'Remove their admin role first.' })
    const reason = reasonOf(request.body)
    if (!reason) return reply.status(400).send({ error: 'reason_required', message: 'Say why the account is suspended (up to 1,000 characters).' })
    const now = new Date()
    await db.update(users).set({ suspendedAt: now, suspendedReason: reason, updatedAt: now }).where(eq(users.id, u.id))
    noteSuspension(u.id, true)
    clearPublicEventsCache()
    await logModeration({ targetType: 'user', targetId: u.id, action: 'suspended', reason, actorId: request.user.id, ownerId: u.id })
    await emailOwner(u.id, 'Your Virvi account is suspended', `<p>A Virvi admin suspended your account, so you can't sign in or use the API, and your events are off What's on. The reason:</p><p>${escapeHtml(oneLine(reason))}</p><p>Reply to this email to appeal.</p>`)
    return { suspended: true, suspendedAt: now.toISOString() }
  })

  app.post<{ Params: { userId: string } }>('/api/admin/users/:userId/unsuspend', async (request, reply) => {
    const u = await target(request, reply)
    if (!u) return
    if (!u.suspendedAt) return reply.status(409).send({ error: 'not_suspended', message: "That account isn't suspended." })
    await db.update(users).set({ suspendedAt: null, suspendedReason: null, updatedAt: new Date() }).where(eq(users.id, u.id))
    noteSuspension(u.id, false)
    clearPublicEventsCache()
    await logModeration({ targetType: 'user', targetId: u.id, action: 'restored', actorId: request.user.id, ownerId: u.id })
    await emailOwner(u.id, 'Your Virvi account is back', `<p>A Virvi admin lifted the suspension on your account. You can sign in again.</p>`)
    return { suspended: false }
  })

  // ── DELETE /api/admin/users/:userId — delete user ─────────────────────────

  app.delete<{ Params: { userId: string } }>('/api/admin/users/:userId', async (request, reply) => {
    const { userId } = request.params
    if (!isUuid(userId)) {
      return reply.status(404).send({ error: 'User not found' })
    }

    // Prevent self-deletion
    if (userId === request.user.id) {
      return reply.status(400).send({ error: 'Cannot delete your own admin account' })
    }

    const existing = await db.query.users.findFirst({ where: eq(users.id, userId) })
    if (!existing) {
      return reply.status(404).send({ error: 'User not found' })
    }

    // Hosted worlds' rows would cascade away with it, leaving their Fly app, database and files running untracked.
    // Giveaways hold their wallet's sealed key: they never cascade away with the account (LIV-194)
    const giveawaysLeft = await giveawaysBlockingDelete(userId)
    if (giveawaysLeft) return reply.status(409).send(giveawaysLeft)
    const blocked = await hostedWorldsBlockingDelete({ userId })
    if (blocked) return reply.status(409).send(blocked)
    const imports = await importsGoingWith({ userId })
    const models = await deleteUserWithModels(userId, async (tx) => {
      // Designs they share pass to a member first (LIV-159); the rest go with them
      await handOverDesigns(tx, userId, new Date())
      // BEAT claims: unminted go, minted lose name and link, minting are flagged for the job
      await deleteMyBeatData(userId, new Date(), tx)
      // Giveaway check-ins not yet claimed go; queued and settled claims stay, unlinked
      await deleteMyGiveawayData(userId, tx)
      return (await tx.delete(users).where(eq(users.id, userId)).returning({ id: users.id })).length > 0
    })
    await deleteImportFiles(imports)
    await releaseModelFiles(models ?? [])
    return reply.status(204).send()
  })

  // ── GET /api/admin/orgs — list all organizations with counts ──────────────

  app.get<{
    Querystring: { limit?: string; offset?: string; search?: string }
  }>('/api/admin/orgs', async (request, reply) => {
    const rawLimit = Number(request.query.limit)
    const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 200) : 50
    const rawOffset = Number(request.query.offset)
    const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0
    const rawSearch = request.query.search?.trim().slice(0, 200)
    const search = rawSearch ? escapeLike(rawSearch) : ''

    // A deleted organization (LIV-83) is hidden until it's purged
    const conditions = and(isNull(organizations.deletedAt), search
      ? or(
          ilike(organizations.name, `%${search}%`),
          ilike(organizations.slug, `%${search}%`),
        )
      : undefined)

    const [rows, [{ total }]] = await Promise.all([
      db
        .select({
          id: organizations.id,
          name: organizations.name,
          slug: organizations.slug,
          createdAt: organizations.createdAt,
          memberCount: sql<number>`(SELECT count(*)::int FROM org_members WHERE org_id = ${organizations.id})`,
          sceneCount: sql<number>`(SELECT count(*)::int FROM scenes WHERE org_id = ${organizations.id} AND deleted_at IS NULL)`,
        })
        .from(organizations)
        .where(conditions)
        .orderBy(organizations.createdAt)
        .limit(limit)
        .offset(offset),
      db
        .select({ total: sql<number>`count(*)::int` })
        .from(organizations)
        .where(conditions),
    ])

    return reply.send({ organizations: rows, total, limit, offset })
  })

  // ── DELETE /api/admin/orgs/:orgId — delete organization ───────────────────

  app.delete<{ Params: { orgId: string } }>('/api/admin/orgs/:orgId', async (request, reply) => {
    const { orgId } = request.params
    if (!isUuid(orgId)) return reply.status(404).send({ error: 'Organization not found' })

    // LIV-83: the org's scenes are soft-deleted, not cascaded away: each stays restorable for 30 days by its owner or by
    // the org's owners and admins now (recorded, since the org and its members go), and hosted worlds and deployments
    // stay up until the purge.
    // The org row is kept, marked deleted, so its events, media and streaming servers don't cascade away; the purge
    // removes it once none of its scenes is left deleted.
    if ((await softDeleteOrg(orgId, request.user.id)) === null) return reply.status(404).send({ error: 'Organization not found' })
    return reply.status(204).send()
  })

  // ── Virvi Proof Welcome Drop (LIV-294) ────────────────────────────────────

  app.get('/api/admin/proof/welcome-drop', async (_request, reply) => {
    const overview = await listAdminWelcomeDrop()
    return reply.send(overview)
  })

  app.post<{ Params: { id: string }; Body: { reason?: unknown } }>(
    '/api/admin/proof/welcome-drop/:id/block',
    async (request, reply) => {
      if (!isUuid(request.params.id)) {
        return reply.status(404).send({ error: 'not_found', message: 'Welcome drop entry not found' })
      }
      const rawReason = request.body?.reason
      const reason = typeof rawReason === 'string' ? rawReason : null
      const result = await blockAdminWelcomeDropEntry({
        entryId: request.params.id,
        adminUserId: request.user.id,
        reason,
      })
      if (!result.ok) {
        return reply.status(result.code === 'not_found' ? 404 : 409).send({ error: result.code, message: result.message })
      }
      return reply.send({ entry: result.entry })
    },
  )
}
