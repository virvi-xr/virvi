import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { eq, and, count, inArray, isNull, sql } from 'drizzle-orm'
import crypto from 'node:crypto'
import { db } from '../db/connection.js'
import { organizations, orgMembers, orgInvites, userAuthMethods, users } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { isUuid } from '../auth/scene-from.js'
import { sendOrgInviteEmail } from '../services/email.js'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function isSafeLogoUrl(raw: string): boolean {
  if (!raw || raw.length > 1000 || /[\x00-\x1f\x7f\s]/.test(raw)) return false
  try {
    const parsed = new URL(raw)
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password
  } catch {
    return false
  }
}

export default async function organizationRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  const requireInteractiveAccount = async (request: FastifyRequest, reply: FastifyReply) => {
    const u = request.user
    if (!u || u.kind !== 'account' || u.trial || u.guest || u.via || u.viaApiKey || u.readOnlyKey) {
      return reply.status(403).send({ error: 'account_required', message: 'Sign in with a full interactive Virvi account to manage organizations.' })
    }
  }
  const pre = { preHandler: [authenticate, requireInteractiveAccount] }

  // ── GET /api/orgs — list user's organizations ───────────────────────────

  // Flat, as Settings → Your Organizations reads it (LIV-93): the org, your role in it, how many members it has, and
  // whether it's your active one.
  app.get('/api/orgs', pre, async (request) => {
    const rows = await db
      .select({
        id: organizations.id,
        name: organizations.name,
        slug: organizations.slug,
        logoUrl: organizations.logoUrl,
        role: orgMembers.role,
      })
      .from(orgMembers)
      .innerJoin(organizations, eq(orgMembers.orgId, organizations.id))
      // A deleted organization (LIV-83) is gone to its members
      .where(and(eq(orgMembers.userId, request.user.id), isNull(organizations.deletedAt)))
    const counts = rows.length
      ? await db.select({ orgId: orgMembers.orgId, n: count() }).from(orgMembers)
        .where(inArray(orgMembers.orgId, rows.map((r) => r.id))).groupBy(orgMembers.orgId)
      : []
    const [me] = await db.select({ activeOrgId: users.activeOrgId }).from(users).where(eq(users.id, request.user.id))
    const countOf = new Map(counts.map((c) => [c.orgId, Number(c.n)]))
    return {
      organizations: rows.map((r) => ({ ...r, memberCount: countOf.get(r.id) ?? 0, isActive: me?.activeOrgId === r.id })),
    }
  })

  // ── POST /api/orgs — create organization ────────────────────────────────

  app.post<{ Body: { name?: unknown; slug?: unknown } }>(
    '/api/orgs',
    { preHandler: [authenticate, requireInteractiveAccount], config: { rateLimit: { max: 20, timeWindow: '1 hour' } } },
    async (request, reply) => {
      const body = (request.body ?? {}) as { name?: unknown; slug?: unknown }
      if (typeof body.name !== 'string') return reply.status(400).send({ error: 'name is required' })
      if (/[\x00-\x1f\x7f]/.test(body.name)) return reply.status(400).send({ error: 'name cannot contain control characters' })
      const name = body.name.trim()
      if (!name || name.length > 120) {
        return reply.status(400).send({ error: 'name must be between 1 and 120 characters' })
      }
      if (body.slug !== undefined && typeof body.slug !== 'string') {
        return reply.status(400).send({ error: 'slug must be a string' })
      }

      const rawSlug = typeof body.slug === 'string' && body.slug.trim() ? body.slug : name
      const slug = rawSlug.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
      if (!slug || slug.length > 80) {
        return reply.status(400).send({ error: 'Invalid organization slug' })
      }

      let created: { org: typeof organizations.$inferSelect; becameActive: boolean }
      try {
        created = await db.transaction(async (tx) => {
          const existing = await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.slug, slug))
          if (existing.length > 0) throw Object.assign(new Error('slug_taken'), { code: '23505' })

          const [org] = await tx.insert(organizations).values({
            name,
            slug,
            billingOwnerId: request.user.id,
          }).returning()

          await tx.insert(orgMembers).values({
            orgId: org.id,
            userId: request.user.id,
            role: 'owner',
          })

          const [user] = await tx.select({ activeOrgId: users.activeOrgId }).from(users).where(eq(users.id, request.user.id))
          const becameActive = !user?.activeOrgId
          if (becameActive) {
            await tx.update(users).set({ activeOrgId: org.id }).where(eq(users.id, request.user.id))
          }
          return { org, becameActive }
        })
      } catch (err: any) {
        if (err?.code === '23505' || err?.cause?.code === '23505') {
          return reply.status(409).send({ error: 'Organization slug already taken' })
        }
        throw err
      }

      // The org list's shape, so the page can show it at once with the owner's controls
      return reply.status(201).send({
        organization: {
          id: created.org.id,
          name: created.org.name,
          slug: created.org.slug,
          logoUrl: created.org.logoUrl,
          role: 'owner',
          memberCount: 1,
          isActive: created.becameActive,
        },
      })
    },
  )

  // ── PUT /api/orgs/:orgId — update organization ─────────────────────────

  app.put<{ Params: { orgId: string }; Body: { name?: unknown; logoUrl?: unknown } }>(
    '/api/orgs/:orgId',
    pre,
    async (request, reply) => {
      const { orgId } = request.params
      const membership = await getOrgMembership(request.user.id, orgId)
      if (!membership || (membership.role !== 'owner' && membership.role !== 'admin')) {
        return reply.status(403).send({ error: 'Must be org owner or admin' })
      }

      const body = (request.body ?? {}) as { name?: unknown; logoUrl?: unknown }
      const patch: Record<string, unknown> = { updatedAt: new Date() }
      if (body.name !== undefined) {
        if (typeof body.name !== 'string') return reply.status(400).send({ error: 'name must be a string' })
        if (/[\x00-\x1f\x7f]/.test(body.name)) return reply.status(400).send({ error: 'name cannot contain control characters' })
        const trimmed = body.name.trim()
        if (!trimmed || trimmed.length > 120) {
          return reply.status(400).send({ error: 'name must be between 1 and 120 characters' })
        }
        patch.name = trimmed
      }
      if (body.logoUrl !== undefined) {
        if (body.logoUrl === null || body.logoUrl === '') {
          patch.logoUrl = null
        } else if (typeof body.logoUrl === 'string' && isSafeLogoUrl(body.logoUrl.trim())) {
          patch.logoUrl = body.logoUrl.trim()
        } else {
          return reply.status(400).send({ error: 'logoUrl must be an http:// or https:// URL' })
        }
      }

      const [updated] = await db.update(organizations)
        .set(patch)
        .where(eq(organizations.id, orgId))
        .returning()

      return { organization: updated }
    },
  )

  // ── GET /api/orgs/:orgId/members — list members ────────────────────────

  app.get<{ Params: { orgId: string } }>(
    '/api/orgs/:orgId/members',
    pre,
    async (request, reply) => {
      const { orgId } = request.params
      const membership = await getOrgMembership(request.user.id, orgId)
      if (!membership) return reply.status(403).send({ error: 'Not a member of this organization' })

      const rows = await db
        .select({
          userId: orgMembers.userId,
          role: orgMembers.role,
          joinedAt: orgMembers.joinedAt,
          displayName: users.displayName,
          email: users.email,
        })
        .from(orgMembers)
        .innerJoin(users, eq(orgMembers.userId, users.id))
        .where(eq(orgMembers.orgId, orgId))
      // A verified wallet, for members with neither a name nor an email (LIV-93: the page never shows an id)
      const wallets = rows.length
        ? await db.select({ userId: userAuthMethods.userId, identifier: userAuthMethods.identifier }).from(userAuthMethods)
          .where(and(inArray(userAuthMethods.userId, rows.map((r) => r.userId)), eq(userAuthMethods.type, 'wallet'), sql`${userAuthMethods.metadata}->>'verified' = 'true'`))
        : []
      const walletOf = new Map<string, string>()
      for (const w of wallets) if (!walletOf.has(w.userId)) walletOf.set(w.userId, w.identifier)

      return { members: rows.map((r) => ({ ...r, walletAddress: walletOf.get(r.userId) ?? null })) }
    },
  )

  // ── POST /api/orgs/:orgId/invites — invite member ─────────────────────

  app.post<{ Params: { orgId: string }; Body: { email?: unknown; role?: unknown } }>(
    '/api/orgs/:orgId/invites',
    { preHandler: [authenticate, requireInteractiveAccount], config: { rateLimit: { max: 20, timeWindow: '1 hour' } } },
    async (request, reply) => {
      const { orgId } = request.params
      const body = (request.body ?? {}) as { email?: unknown; role?: unknown }
      const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''

      if (!rawEmail) return reply.status(400).send({ error: 'email is required' })
      if (rawEmail.length > 254 || /[\x00-\x1f\x7f]/.test(rawEmail) || !EMAIL_RE.test(rawEmail)) {
        return reply.status(400).send({ error: 'Invalid email address' })
      }

      const membership = await getOrgMembership(request.user.id, orgId)
      if (!membership || (membership.role !== 'owner' && membership.role !== 'admin')) {
        return reply.status(403).send({ error: 'Must be org owner or admin to invite' })
      }

      // Only member/admin can be invited, and only the owner can mint admins.
      const inviteRole = body.role ?? 'member'
      if (inviteRole !== 'member' && inviteRole !== 'admin') return reply.status(400).send({ error: 'invalid_role' })
      if (inviteRole === 'admin' && membership.role !== 'owner') {
        return reply.status(403).send({ error: 'Only the owner can invite admins' })
      }

      const token = crypto.randomBytes(32).toString('hex')
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) // 7 days

      const [invite] = await db.insert(orgInvites).values({
        orgId,
        email: rawEmail,
        role: inviteRole,
        invitedBy: request.user.id,
        token,
        expiresAt,
      }).returning()

      // Send invite email (prefer invitee's saved locale if they already have an account, else inviter's)
      const [org] = await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId))
      const [inviter] = await db.select({ displayName: users.displayName, locale: users.locale }).from(users).where(eq(users.id, request.user.id))
      const [invitee] = await db.select({ locale: users.locale }).from(users).where(eq(users.email, rawEmail)).limit(1)
      await sendOrgInviteEmail(rawEmail, org?.name || 'an organization', inviter?.displayName || 'Someone', token, invitee?.locale ?? inviter?.locale)

      return reply
        .header('Cache-Control', 'no-store')
        .header('Pragma', 'no-cache')
        .status(201)
        .send({ invite })
    },
  )

  // ── POST /api/orgs/accept-invite — accept invite by token ─────────────

  app.post<{ Body: { token?: unknown } }>(
    '/api/orgs/accept-invite',
    { preHandler: [authenticate, requireInteractiveAccount], config: { rateLimit: { max: 20, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const body = (request.body ?? {}) as { token?: unknown }
      const token = typeof body.token === 'string' ? body.token.trim() : ''
      if (!token) return reply.status(400).send({ error: 'token is required' })

      const [invite] = await db.select().from(orgInvites).where(eq(orgInvites.token, token))
      if (!invite) return reply.status(404).send({ error: 'Invite not found' })
      if (invite.status !== 'pending') return reply.status(400).send({ error: `Invite already ${invite.status}` })
      const [org] = await db.select({ deletedAt: organizations.deletedAt }).from(organizations).where(eq(organizations.id, invite.orgId))
      if (!org || org.deletedAt) return reply.status(404).send({ error: 'Invite not found' })
      if (invite.expiresAt < new Date()) {
        await db.update(orgInvites).set({ status: 'expired' }).where(eq(orgInvites.id, invite.id))
        return reply.status(400).send({ error: 'Invite has expired' })
      }

      // Only the person it was sent to, with a verified email: an unverified signup or forwarded link isn't enough
      const [me] = await db.select({ email: users.email, emailVerifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, request.user.id))
      if (!me?.email || me.email.toLowerCase() !== invite.email.toLowerCase()) {
        return reply.status(403).send({ error: 'This invite was sent to another email address. Sign in with that address to accept it.' })
      }
      if (!me.emailVerifiedAt) {
        return reply.status(403).send({ error: 'Confirm your email address before accepting an organization invite.' })
      }

      // Accepted once, atomically: only one request can move it from pending, and the membership comes with it
      const accepted = await db.transaction(async (tx) => {
        const [claimed] = await tx.update(orgInvites).set({ status: 'accepted' })
          .where(and(eq(orgInvites.id, invite.id), eq(orgInvites.status, 'pending'))).returning({ id: orgInvites.id })
        if (!claimed) return false
        await tx.insert(orgMembers).values({ orgId: invite.orgId, userId: request.user.id, role: invite.role }).onConflictDoNothing()
        return true
      })
      if (!accepted) return reply.status(400).send({ error: 'Invite already accepted' })

      // Set active org if user has none
      const [user] = await db.select({ activeOrgId: users.activeOrgId }).from(users).where(eq(users.id, request.user.id))
      if (!user.activeOrgId) {
        await db.update(users).set({ activeOrgId: invite.orgId }).where(eq(users.id, request.user.id))
      }

      return { accepted: true, orgId: invite.orgId }
    },
  )

  // ── PUT /api/orgs/:orgId/active — set active org ──────────────────────

  app.put<{ Params: { orgId: string } }>(
    '/api/orgs/:orgId/active',
    pre,
    async (request, reply) => {
      const { orgId } = request.params
      const membership = await getOrgMembership(request.user.id, orgId)
      if (!membership) return reply.status(403).send({ error: 'Not a member of this organization' })

      await db.update(users).set({ activeOrgId: orgId }).where(eq(users.id, request.user.id))
      return { activeOrgId: orgId }
    },
  )

  // ── DELETE /api/orgs/:orgId/members/:userId — remove member ────────────

  app.delete<{ Params: { orgId: string; userId: string } }>(
    '/api/orgs/:orgId/members/:userId',
    pre,
    async (request, reply) => {
      const { orgId, userId } = request.params

      const membership = await getOrgMembership(request.user.id, orgId)
      if (!membership || (membership.role !== 'owner' && membership.role !== 'admin' && request.user.id !== userId)) {
        return reply.status(403).send({ error: 'Insufficient permissions' })
      }
      if (!isUuid(userId)) {
        return reply.status(404).send({ error: 'Member not found' })
      }

      const target = await getOrgMembership(userId, orgId)
      if (target?.role === 'owner') return reply.status(400).send({ error: 'Transfer ownership first' })
      if (target?.role === 'admin' && membership.role !== 'owner' && request.user.id !== userId) {
        return reply.status(403).send({ error: 'Only the owner can remove an admin' })
      }

      await db.transaction(async (tx) => {
        await tx.delete(orgMembers).where(
          and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId))
        )
        await tx.update(users)
          .set({ activeOrgId: null })
          .where(and(eq(users.id, userId), eq(users.activeOrgId, orgId)))
      })

      return reply.status(204).send()
    },
  )
}

async function getOrgMembership(userId: string, orgId: string) {
  if (!isUuid(userId) || !isUuid(orgId)) return null
  const [membership] = await db
    .select({ role: orgMembers.role })
    .from(orgMembers)
    .innerJoin(organizations, eq(organizations.id, orgMembers.orgId))
    .where(and(eq(orgMembers.userId, userId), eq(orgMembers.orgId, orgId), isNull(organizations.deletedAt)))
  return membership || null
}
