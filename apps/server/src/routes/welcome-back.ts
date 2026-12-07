/**
 * Welcome Back — Former VLM Client Apology, 2-Year Scale Redemption & Summit VIP Invites.
 *
 * Public / Redeemer:
 *   GET  /api/welcome-back/:code         — Preview personalized invite + offer details
 *   POST /api/welcome-back/:code/redeem  — Redeem code for 2 years of Scale (authenticated)
 *   POST /api/welcome-back/:code/rsvp    — VIP RSVP for Virvi Launch Summit + $500 travel request
 *
 * Admin:
 *   GET    /api/admin/welcome-back           — List all invites & campaign totals
 *   POST   /api/admin/welcome-back           — Create one personalized invite
 *   POST   /api/admin/welcome-back/bulk      — Bulk-create invites from pasted list / CSV
 *   PATCH  /api/admin/welcome-back/:id       — Edit invite details or revoke/restore
 *   DELETE /api/admin/welcome-back/:id       — Delete an unredeemed invite
 *   GET    /api/admin/welcome-back/:id/qr.svg — Scannable QR SVG for the invite's redeem URL
 */

import { randomBytes } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { and, desc, eq, gt, isNull, or, sql } from 'drizzle-orm'
import QRCode from 'qrcode'
import { db } from '../db/connection.js'
import { subscriptions, summitSignups, users, welcomeBackInvites } from '../db/schema.js'
import { authenticate, type AuthUser } from '../middleware/auth.js'
import { isAdminRequest, requireAdmin } from '../auth/admin.js'
import { config } from '../config.js'
import type { SubscriptionTier } from '../integrations/stripe.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const ALLOWED_TIERS: readonly SubscriptionTier[] = ['creator', 'pro', 'studio', 'enterprise']
const ALLOWED_STYLES = ['vip_pass', 'note_card'] as const
const ALLOWED_KINDS = ['welcome_back', 'vip_invite'] as const
const ALLOWED_RSVP = ['in_person', 'online', 'declined'] as const

type CardStyle = typeof ALLOWED_STYLES[number]
type InviteKind = typeof ALLOWED_KINDS[number]
type RsvpStatus = typeof ALLOWED_RSVP[number]

const TIER_RANK: Record<SubscriptionTier, number> = {
  free: 0,
  creator: 1,
  pro: 2,
  studio: 3,
  enterprise: 4,
}

export function tierDisplayName(tier: string): string {
  switch (tier) {
    case 'studio':
      return 'Scale'
    case 'enterprise':
      return 'Enterprise'
    case 'pro':
      return 'Pro'
    case 'creator':
      return 'Creator'
    default:
      return 'Free'
  }
}

export function normalizeInviteCode(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 48)
}

function randomChars(len: number): string {
  const bytes = randomBytes(len)
  let out = ''
  for (let i = 0; i < len; i++) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length]
  }
  return out
}

export function generateInviteCode(recipientName: string, inviteKind: InviteKind = 'welcome_back'): string {
  const slug = recipientName
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[\s._-]+/)[0]
    ?.replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, 6)
  const tag = slug && slug.length >= 2 ? slug : 'GUEST'
  const prefix = inviteKind === 'vip_invite' ? 'VIP' : 'WB'
  return `${prefix}-${tag}-${randomChars(4)}`
}

export function addCalendarMonths(base: Date, months: number): Date {
  const d = new Date(base.getTime())
  const day = d.getUTCDate()
  d.setUTCMonth(d.getUTCMonth() + months)
  // Clamp month overflow (e.g., Jan 31 + 1 month -> Feb 28/29 instead of Mar 3)
  if (d.getUTCDate() !== day) d.setUTCDate(0)
  return d
}

function cleanText(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  return trimmed.slice(0, maxLen)
}

function parseStrictInt(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isInteger(raw) ? raw : null
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const n = Number(raw.trim())
    return Number.isSafeInteger(n) ? n : null
  }
  return null
}

async function requireInteractiveAccount(request: FastifyRequest, reply: FastifyReply) {
  const u = request.user
  if (!u || u.kind !== 'account' || u.trial || u.guest || u.via || u.viaApiKey || u.readOnlyKey) {
    return reply.status(403).send({
      error: 'account_required',
      message: 'Sign in with a full interactive Virvi account to redeem or RSVP with an invite.',
    })
  }
}

function inviteStatus(row: typeof welcomeBackInvites.$inferSelect, now = new Date()): 'active' | 'redeemed' | 'revoked' | 'expired' {
  if (row.revokedAt) return 'revoked'
  if (row.redeemedAt) return 'redeemed'
  if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) return 'expired'
  return 'active'
}

export function redeemUrlFor(code: string, inviteKind: InviteKind = 'welcome_back'): string {
  const origin = config.webAppUrl.replace(/\/$/, '')
  const path = inviteKind === 'vip_invite' ? '/vip' : '/welcome-back'
  return `${origin}${path}?code=${encodeURIComponent(code)}`
}

async function tryViewerUserId(request: FastifyRequest): Promise<string | null> {
  const header = request.headers.authorization
  if (!header?.startsWith('Bearer ') || header.slice(7).startsWith('virvi_')) return null
  try {
    const decoded = await request.jwtVerify<AuthUser & { refresh?: boolean }>()
    if (decoded.refresh || decoded.guest || decoded.kind !== 'account') return null
    return decoded.id
  } catch {
    return null
  }
}

function toPublicInvite(
  row: typeof welcomeBackInvites.$inferSelect,
  viewerUserId: string | null,
  hasStripeSubscription?: boolean,
) {
  const redeemedByMe = Boolean(viewerUserId && row.redeemedByUserId && row.redeemedByUserId === viewerUserId)
  return {
    code: row.code,
    inviteKind: (row.inviteKind === 'vip_invite' ? 'vip_invite' : 'welcome_back') as InviteKind,
    recipientName: row.recipientName,
    recipientOrg: row.recipientOrg,
    personalNote: row.personalNote,
    tier: row.tier,
    tierLabel: tierDisplayName(row.tier),
    durationMonths: row.durationMonths,
    summitVip: row.summitVip,
    travelReimbursementUsd: row.travelReimbursementUsd,
    status: inviteStatus(row),
    redeemedByMe,
    redeemedAt: row.redeemedAt ? row.redeemedAt.toISOString() : null,
    summitRsvpStatus: redeemedByMe ? row.summitRsvpStatus : null,
    summitPartySize: redeemedByMe ? row.summitPartySize : null,
    travelReimbursementRequested: redeemedByMe ? row.travelReimbursementRequested : false,
    ...(hasStripeSubscription !== undefined ? { hasStripeSubscription } : {}),
  }
}

async function createUniqueCode(
  preferredCode: string | null,
  recipientName: string,
  inviteKind: InviteKind = 'welcome_back',
): Promise<string> {
  if (preferredCode) return preferredCode
  for (let attempt = 0; attempt < 10; attempt++) {
    const candidate = generateInviteCode(recipientName, inviteKind)
    const [existing] = await db
      .select({ id: welcomeBackInvites.id })
      .from(welcomeBackInvites)
      .where(eq(welcomeBackInvites.code, candidate))
      .limit(1)
    if (!existing) return candidate
  }
  return `${inviteKind === 'vip_invite' ? 'VIP' : 'WB'}-${randomChars(8)}`
}

export default async function welcomeBackRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-store')
    return payload
  })

  // ── Public Preview ───────────────────────────────────────────────────────
  app.get<{ Params: { code: string } }>(
    '/api/welcome-back/:code',
    { config: { rateLimit: { max: 60, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const code = normalizeInviteCode(request.params.code)
      if (!code) return reply.status(404).send({ error: 'not_found' })

      const [row] = await db
        .select()
        .from(welcomeBackInvites)
        .where(eq(welcomeBackInvites.code, code))
        .limit(1)
      if (!row) return reply.status(404).send({ error: 'not_found' })

      const viewerUserId = await tryViewerUserId(request)
      let hasStripeSubscription: boolean | undefined
      if (viewerUserId && row.redeemedByUserId === viewerUserId) {
        const sub = await db.query.subscriptions.findFirst({ where: eq(subscriptions.userId, viewerUserId) })
        hasStripeSubscription = Boolean(sub?.stripeSubscriptionId && sub.status !== 'canceled')
      }

      return reply
        .header('Cache-Control', 'private, no-store')
        .send({ invite: toPublicInvite(row, viewerUserId, hasStripeSubscription) })
    },
  )

  // ── Redeem Code (Authenticated Account) ──────────────────────────────────
  app.post<{ Params: { code: string } }>(
    '/api/welcome-back/:code/redeem',
    { preHandler: [authenticate, requireInteractiveAccount], config: { rateLimit: { max: 20, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const code = normalizeInviteCode(request.params.code)
      if (!code) return reply.status(404).send({ error: 'not_found' })

      const userId = request.user.id
      const now = new Date()

      const result = await db.transaction(async (tx) => {
        // Attempt atomic single-use claim
        const [claimed] = await tx
          .update(welcomeBackInvites)
          .set({
            redeemedByUserId: userId,
            redeemedAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(welcomeBackInvites.code, code),
              isNull(welcomeBackInvites.redeemedAt),
              isNull(welcomeBackInvites.revokedAt),
              or(isNull(welcomeBackInvites.expiresAt), gt(welcomeBackInvites.expiresAt, now)),
            ),
          )
          .returning()

        if (!claimed) {
          const [existing] = await tx
            .select()
            .from(welcomeBackInvites)
            .where(eq(welcomeBackInvites.code, code))
            .limit(1)
          if (!existing) return { kind: 'error' as const, status: 404, error: 'not_found' }
          if (existing.revokedAt) return { kind: 'error' as const, status: 410, error: 'revoked' }
          if (existing.redeemedByUserId === userId) {
            const sub = await tx.query.subscriptions.findFirst({ where: eq(subscriptions.userId, userId) })
            return {
              kind: 'already_mine' as const,
              invite: existing,
              sub: sub ?? null,
            }
          }
          if (existing.redeemedAt) return { kind: 'error' as const, status: 409, error: 'already_redeemed' }
          if (existing.expiresAt && existing.expiresAt.getTime() <= now.getTime()) {
            return { kind: 'error' as const, status: 410, error: 'expired' }
          }
          return { kind: 'error' as const, status: 409, error: 'unavailable' }
        }

        const grantEnd = addCalendarMonths(now, claimed.durationMonths)
        const existingSub = await tx.query.subscriptions.findFirst({
          where: eq(subscriptions.userId, userId),
        })

        let finalTier: SubscriptionTier = claimed.tier as SubscriptionTier
        let finalPeriodEnd = grantEnd
        let hasStripeSubscription = false

        if (!existingSub) {
          await tx.insert(subscriptions).values({
            userId,
            tier: finalTier,
            status: 'active',
            currentPeriodStart: now,
            currentPeriodEnd: grantEnd,
            cancelAtPeriodEnd: true,
          })
        } else {
          hasStripeSubscription = Boolean(existingSub.stripeSubscriptionId && existingSub.status !== 'canceled')
          const curTier = existingSub.tier as SubscriptionTier
          finalTier = TIER_RANK[curTier] > TIER_RANK[finalTier] ? curTier : finalTier
          if (existingSub.currentPeriodEnd && existingSub.currentPeriodEnd.getTime() > grantEnd.getTime()) {
            finalPeriodEnd = existingSub.currentPeriodEnd
          }
          await tx
            .update(subscriptions)
            .set({
              tier: finalTier,
              status: 'active',
              currentPeriodStart: existingSub.currentPeriodStart ?? now,
              currentPeriodEnd: finalPeriodEnd,
              updatedAt: now,
            })
            .where(eq(subscriptions.id, existingSub.id))
        }

        return {
          kind: 'redeemed' as const,
          invite: claimed,
          tier: finalTier,
          periodEnd: finalPeriodEnd,
          hasStripeSubscription,
        }
      })

      if (result.kind === 'error') {
        return reply.status(result.status).send({ error: result.error })
      }

      if (result.kind === 'already_mine') {
        const hasStripe = Boolean(result.sub?.stripeSubscriptionId && result.sub.status !== 'canceled')
        return reply.header('Cache-Control', 'private, no-store').send({
          ok: true,
          alreadyRedeemedByMe: true,
          invite: toPublicInvite(result.invite, userId, hasStripe),
          subscription: {
            tier: result.sub?.tier ?? result.invite.tier,
            tierLabel: tierDisplayName(result.sub?.tier ?? result.invite.tier),
            currentPeriodEnd: result.sub?.currentPeriodEnd ? result.sub.currentPeriodEnd.toISOString() : null,
            hasStripeSubscription: hasStripe,
          },
        })
      }

      return reply.header('Cache-Control', 'private, no-store').send({
        ok: true,
        alreadyRedeemedByMe: false,
        invite: toPublicInvite(result.invite, userId, result.hasStripeSubscription),
        subscription: {
          tier: result.tier,
          tierLabel: tierDisplayName(result.tier),
          currentPeriodEnd: result.periodEnd.toISOString(),
          hasStripeSubscription: result.hasStripeSubscription,
        },
      })
    },
  )

  // ── VIP Summit RSVP + $500 Travel Reimbursement Request ──────────────────
  app.post<{
    Params: { code: string }
    Body: {
      attendance?: unknown
      partySize?: unknown
      travelReimbursementRequested?: unknown
      contactEmail?: unknown
    }
  }>(
    '/api/welcome-back/:code/rsvp',
    { preHandler: [authenticate, requireInteractiveAccount], config: { rateLimit: { max: 20, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const code = normalizeInviteCode(request.params.code)
      if (!code) return reply.status(404).send({ error: 'not_found' })

      const [row] = await db
        .select()
        .from(welcomeBackInvites)
        .where(eq(welcomeBackInvites.code, code))
        .limit(1)
      if (!row) return reply.status(404).send({ error: 'not_found' })
      if (row.revokedAt) return reply.status(410).send({ error: 'revoked' })
      if (!row.summitVip) return reply.status(403).send({ error: 'not_summit_vip' })
      if (row.redeemedByUserId !== request.user.id && !(await isAdminRequest(request))) {
        return reply.status(403).send({ error: 'redeem_first' })
      }

      const attendance = request.body?.attendance
      if (typeof attendance !== 'string' || !(ALLOWED_RSVP as readonly string[]).includes(attendance)) {
        return reply.status(400).send({ error: 'invalid_attendance' })
      }
      const status = attendance as RsvpStatus

      let partySize: number | null = null
      if (status === 'in_person') {
        const rawParty = request.body?.partySize
        if (rawParty === undefined || rawParty === null || rawParty === '') {
          partySize = 1
        } else if (typeof rawParty === 'number' && Number.isInteger(rawParty) && rawParty >= 1 && rawParty <= 4) {
          partySize = rawParty
        } else {
          return reply.status(400).send({ error: 'invalid_party_size' })
        }
      }

      const travelRequested = status === 'in_person' && row.travelReimbursementUsd > 0 && request.body?.travelReimbursementRequested === true
      const bodyEmail = cleanText(request.body?.contactEmail, 254)?.toLowerCase() ?? null
      if (bodyEmail && !EMAIL_RE.test(bodyEmail)) {
        return reply.status(400).send({ error: 'invalid_email' })
      }

      const [account] = await db
        .select({ email: users.email, displayName: users.displayName })
        .from(users)
        .where(eq(users.id, request.user.id))
        .limit(1)

      const accountEmail = account?.email?.toLowerCase() ?? null
      const inviteEmail = row.recipientEmail?.toLowerCase() ?? null
      const email = bodyEmail ?? accountEmail ?? inviteEmail ?? null
      const now = new Date()

      // Sync directly into summit_signups with VIP in-person auto-confirmation,
      // but never allow a caller-supplied contactEmail to overwrite an unrelated user's Summit signup.
      let summitSignupId = row.summitSignupId
      if ((status === 'in_person' || status === 'online') && email && EMAIL_RE.test(email)) {
        const ownedEmail = email === accountEmail || email === inviteEmail
        if (!ownedEmail) {
          const [existingSignup] = await db
            .select({ id: summitSignups.id })
            .from(summitSignups)
            .where(eq(summitSignups.email, email))
            .limit(1)
          if (existingSignup && existingSignup.id !== row.summitSignupId) {
            return reply.status(409).send({ error: 'email_in_use' })
          }
        }
        const [signup] = await db
          .insert(summitSignups)
          .values({
            email,
            name: row.recipientName || account?.displayName || email,
            joinAs: status,
            partySize: status === 'in_person' ? (partySize ?? 1) : null,
            city: null,
            expectedGuests: null,
            interests: ['studio', 'sync', 'events', 'drops'],
            source: 'welcome-back-vip',
            inPersonStatus: status === 'in_person' ? 'confirmed' : null,
            consentAt: now,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: summitSignups.email,
            set: {
              name: row.recipientName || account?.displayName || email,
              joinAs: status,
              partySize: status === 'in_person' ? (partySize ?? 1) : null,
              source: 'welcome-back-vip',
              inPersonStatus: status === 'in_person' ? 'confirmed' : null,
              consentAt: now,
              updatedAt: now,
            },
          })
          .returning({ id: summitSignups.id })
        summitSignupId = signup?.id ?? summitSignupId
      }

      const [updated] = await db
        .update(welcomeBackInvites)
        .set({
          summitRsvpStatus: status,
          summitPartySize: partySize,
          summitRsvpAt: now,
          travelReimbursementRequested: travelRequested,
          rsvpContactEmail: email,
          summitSignupId,
          updatedAt: now,
        })
        .where(eq(welcomeBackInvites.id, row.id))
        .returning()

      return reply.send({ ok: true, invite: toPublicInvite(updated, request.user.id) })
    },
  )

  // ── Admin: List Invites & Summary Totals ─────────────────────────────────
  app.get('/api/admin/welcome-back', { preHandler: [authenticate, requireAdmin] }, async (_request, reply) => {
    const rows = await db
      .select({
        invite: welcomeBackInvites,
        redeemerEmail: users.email,
        redeemerName: users.displayName,
      })
      .from(welcomeBackInvites)
      .leftJoin(users, eq(welcomeBackInvites.redeemedByUserId, users.id))
      .orderBy(desc(welcomeBackInvites.createdAt))

    const now = new Date()
    let active = 0
    let redeemed = 0
    let revoked = 0
    let expired = 0
    let summitInPerson = 0
    let summitInPersonPeople = 0
    let summitOnline = 0
    let travelRequested = 0
    let travelCommittedUsd = 0

    const invites = rows.map(({ invite, redeemerEmail, redeemerName }) => {
      const st = inviteStatus(invite, now)
      if (st === 'active') active++
      else if (st === 'redeemed') redeemed++
      else if (st === 'revoked') revoked++
      else expired++

      if (invite.summitRsvpStatus === 'in_person') {
        summitInPerson++
        summitInPersonPeople += invite.summitPartySize ?? 1
      } else if (invite.summitRsvpStatus === 'online') {
        summitOnline++
      }
      if (invite.travelReimbursementRequested) {
        travelRequested++
        travelCommittedUsd += invite.travelReimbursementUsd
      }

      const kind: InviteKind = invite.inviteKind === 'vip_invite' ? 'vip_invite' : 'welcome_back'
      return {
        id: invite.id,
        code: invite.code,
        inviteKind: kind,
        redeemUrl: redeemUrlFor(invite.code, kind),
        recipientName: invite.recipientName,
        recipientOrg: invite.recipientOrg,
        recipientEmail: invite.recipientEmail,
        personalNote: invite.personalNote,
        tier: invite.tier,
        tierLabel: tierDisplayName(invite.tier),
        durationMonths: invite.durationMonths,
        summitVip: invite.summitVip,
        travelReimbursementUsd: invite.travelReimbursementUsd,
        cardStyle: invite.cardStyle as CardStyle,
        status: st,
        redeemedByUserId: invite.redeemedByUserId,
        redeemedByEmail: redeemerEmail,
        redeemedByName: redeemerName,
        redeemedAt: invite.redeemedAt ? invite.redeemedAt.toISOString() : null,
        summitRsvpStatus: invite.summitRsvpStatus,
        summitPartySize: invite.summitPartySize,
        summitRsvpAt: invite.summitRsvpAt ? invite.summitRsvpAt.toISOString() : null,
        travelReimbursementRequested: invite.travelReimbursementRequested,
        rsvpContactEmail: invite.rsvpContactEmail,
        expiresAt: invite.expiresAt ? invite.expiresAt.toISOString() : null,
        revokedAt: invite.revokedAt ? invite.revokedAt.toISOString() : null,
        createdAt: invite.createdAt.toISOString(),
      }
    })

    return reply.send({
      invites,
      totals: {
        total: invites.length,
        active,
        redeemed,
        revoked,
        expired,
        summitInPerson,
        summitInPersonPeople,
        summitOnline,
        travelRequested,
        travelCommittedUsd,
      },
    })
  })

  // ── Admin: Create Single Invite ──────────────────────────────────────────
  app.post<{
    Body: {
      recipientName?: unknown
      recipientOrg?: unknown
      recipientEmail?: unknown
      personalNote?: unknown
      code?: unknown
      tier?: unknown
      durationMonths?: unknown
      summitVip?: unknown
      travelReimbursementUsd?: unknown
      cardStyle?: unknown
      inviteKind?: unknown
      expiresAt?: unknown
    }
  }>('/api/admin/welcome-back', { preHandler: [authenticate, requireAdmin] }, async (request, reply) => {
    const b = request.body ?? {}
    const inviteKindRaw = typeof b.inviteKind === 'string' ? b.inviteKind : 'welcome_back'
    if (!(ALLOWED_KINDS as readonly string[]).includes(inviteKindRaw)) {
      return reply.status(400).send({ error: 'invalid_invite_kind' })
    }
    const inviteKind = inviteKindRaw as InviteKind
    const recipientName = cleanText(b.recipientName, 120)
    if (!recipientName) return reply.status(400).send({ error: 'recipient_name_required' })

    const recipientOrg = cleanText(b.recipientOrg, 120)
    const recipientEmail = cleanText(b.recipientEmail, 254)?.toLowerCase() ?? null
    if (recipientEmail && !EMAIL_RE.test(recipientEmail)) {
      return reply.status(400).send({ error: 'invalid_email' })
    }
    const personalNote = cleanText(b.personalNote, 600)

    const tierRaw = typeof b.tier === 'string' ? b.tier : 'studio'
    if (!(ALLOWED_TIERS as readonly string[]).includes(tierRaw)) {
      return reply.status(400).send({ error: 'invalid_tier' })
    }
    const tier = tierRaw as SubscriptionTier

    const durationMonths = b.durationMonths === undefined ? 24 : parseStrictInt(b.durationMonths)
    if (durationMonths === null || durationMonths < 1 || durationMonths > 120) {
      return reply.status(400).send({ error: 'invalid_duration' })
    }

    if (b.summitVip !== undefined && typeof b.summitVip !== 'boolean') {
      return reply.status(400).send({ error: 'invalid_summit_vip' })
    }
    const summitVip = b.summitVip === undefined ? true : b.summitVip
    const travelReimbursementUsd = b.travelReimbursementUsd === undefined ? 500 : parseStrictInt(b.travelReimbursementUsd)
    if (travelReimbursementUsd === null || travelReimbursementUsd < 0 || travelReimbursementUsd > 10000) {
      return reply.status(400).send({ error: 'invalid_travel_reimbursement' })
    }

    const cardStyleRaw = typeof b.cardStyle === 'string' ? b.cardStyle : 'vip_pass'
    if (!(ALLOWED_STYLES as readonly string[]).includes(cardStyleRaw)) {
      return reply.status(400).send({ error: 'invalid_card_style' })
    }

    let expiresAt: Date | null = null
    if (typeof b.expiresAt === 'string' && b.expiresAt.trim()) {
      const parsed = new Date(b.expiresAt)
      if (Number.isNaN(parsed.getTime())) return reply.status(400).send({ error: 'invalid_expires_at' })
      expiresAt = parsed
    }

    const preferredCode = b.code !== undefined && b.code !== null && String(b.code).trim() !== ''
      ? normalizeInviteCode(b.code)
      : null
    if (b.code !== undefined && b.code !== null && String(b.code).trim() !== '' && (!preferredCode || preferredCode.length < 4)) {
      return reply.status(400).send({ error: 'invalid_code' })
    }

    const code = await createUniqueCode(preferredCode, recipientName, inviteKind)

    try {
      const [created] = await db
        .insert(welcomeBackInvites)
        .values({
          code,
          inviteKind,
          recipientName,
          recipientOrg,
          recipientEmail,
          personalNote,
          tier,
          durationMonths,
          summitVip,
          travelReimbursementUsd,
          cardStyle: cardStyleRaw,
          expiresAt,
          createdByUserId: request.user.id,
        })
        .returning()

      return reply.status(201).send({
        invite: {
          ...created,
          inviteKind,
          redeemUrl: redeemUrlFor(created.code, inviteKind),
          tierLabel: tierDisplayName(created.tier),
          status: inviteStatus(created),
          createdAt: created.createdAt.toISOString(),
          expiresAt: created.expiresAt ? created.expiresAt.toISOString() : null,
          redeemedAt: null,
          revokedAt: null,
          summitRsvpAt: null,
          redeemedByEmail: null,
          redeemedByName: null,
        },
      })
    } catch (err: any) {
      if (err?.code === '23505' || err?.cause?.code === '23505') {
        return reply.status(409).send({ error: 'code_already_exists' })
      }
      throw err
    }
  })

  // ── Admin: Bulk Create Invites (Paste / CSV) ─────────────────────────────
  app.post<{
    Body: {
      items?: Array<{
        recipientName?: unknown
        recipientOrg?: unknown
        recipientEmail?: unknown
        personalNote?: unknown
        code?: unknown
        cardStyle?: unknown
      }>
      defaults?: {
        tier?: unknown
        durationMonths?: unknown
        summitVip?: unknown
        travelReimbursementUsd?: unknown
        cardStyle?: unknown
        inviteKind?: unknown
      }
    }
  }>('/api/admin/welcome-back/bulk', { preHandler: [authenticate, requireAdmin] }, async (request, reply) => {
    const items = request.body?.items
    if (!Array.isArray(items) || items.length === 0) {
      return reply.status(400).send({ error: 'items_required' })
    }
    if (items.length > 250) {
      return reply.status(400).send({ error: 'too_many_items' })
    }

    const d = request.body?.defaults ?? {}
    const defaultInviteKind: InviteKind =
      typeof d.inviteKind === 'string' && (ALLOWED_KINDS as readonly string[]).includes(d.inviteKind)
        ? (d.inviteKind as InviteKind)
        : 'welcome_back'
    const tier = typeof d.tier === 'string' && (ALLOWED_TIERS as readonly string[]).includes(d.tier)
      ? (d.tier as SubscriptionTier)
      : 'studio'
    const parsedBulkDuration = d.durationMonths === undefined ? 24 : parseStrictInt(d.durationMonths)
    const durationMonths = parsedBulkDuration !== null && parsedBulkDuration >= 1 && parsedBulkDuration <= 120
      ? parsedBulkDuration
      : 24
    const summitVip = typeof d.summitVip === 'boolean' ? d.summitVip : true
    const parsedBulkTravel = d.travelReimbursementUsd === undefined ? 500 : parseStrictInt(d.travelReimbursementUsd)
    const travelReimbursementUsd = parsedBulkTravel !== null && parsedBulkTravel >= 0 && parsedBulkTravel <= 10000
      ? parsedBulkTravel
      : 500
    const defaultStyle: CardStyle = typeof d.cardStyle === 'string' && (ALLOWED_STYLES as readonly string[]).includes(d.cardStyle)
      ? (d.cardStyle as CardStyle)
      : 'vip_pass'

    const created: Array<Record<string, unknown>> = []
    const errors: Array<{ index: number; recipientName: string; error: string }> = []

    for (let i = 0; i < items.length; i++) {
      const item = items[i] ?? {}
      const recipientName = cleanText(item.recipientName, 120)
      if (!recipientName) {
        errors.push({ index: i, recipientName: '', error: 'recipient_name_required' })
        continue
      }
      const recipientOrg = cleanText(item.recipientOrg, 120)
      const recipientEmail = cleanText(item.recipientEmail, 254)?.toLowerCase() ?? null
      if (recipientEmail && !EMAIL_RE.test(recipientEmail)) {
        errors.push({ index: i, recipientName, error: 'invalid_email' })
        continue
      }
      const personalNote = cleanText(item.personalNote, 600)
      const cardStyle: CardStyle = typeof item.cardStyle === 'string' && (ALLOWED_STYLES as readonly string[]).includes(item.cardStyle)
        ? (item.cardStyle as CardStyle)
        : defaultStyle
      const hasCustomCode = item.code !== undefined && item.code !== null && String(item.code).trim() !== ''
      const preferredCode = hasCustomCode ? normalizeInviteCode(item.code) : null
      if (hasCustomCode && (!preferredCode || preferredCode.length < 4)) {
        errors.push({ index: i, recipientName, error: 'invalid_code' })
        continue
      }
      const code = await createUniqueCode(preferredCode, recipientName, defaultInviteKind)

      try {
        const [row] = await db
          .insert(welcomeBackInvites)
          .values({
            code,
            inviteKind: defaultInviteKind,
            recipientName,
            recipientOrg,
            recipientEmail,
            personalNote,
            tier,
            durationMonths,
            summitVip,
            travelReimbursementUsd,
            cardStyle,
            createdByUserId: request.user.id,
          })
          .returning()
        created.push({
          ...row,
          inviteKind: defaultInviteKind,
          redeemUrl: redeemUrlFor(row.code, defaultInviteKind),
          tierLabel: tierDisplayName(row.tier),
          status: inviteStatus(row),
          createdAt: row.createdAt.toISOString(),
        })
      } catch (err: any) {
        if (err?.code === '23505' || err?.cause?.code === '23505') {
          errors.push({ index: i, recipientName, error: 'code_already_exists' })
        } else {
          throw err
        }
      }
    }

    return reply.status(201).send({ created, errors })
  })

  // ── Admin: Update or Revoke/Restore Invite ───────────────────────────────
  app.patch<{
    Params: { id: string }
    Body: {
      recipientName?: unknown
      recipientOrg?: unknown
      recipientEmail?: unknown
      personalNote?: unknown
      cardStyle?: unknown
      inviteKind?: unknown
      summitVip?: unknown
      travelReimbursementUsd?: unknown
      revoked?: unknown
    }
  }>('/api/admin/welcome-back/:id', { preHandler: [authenticate, requireAdmin] }, async (request, reply) => {
    const { id } = request.params
    if (!UUID_RE.test(id)) return reply.status(404).send({ error: 'not_found' })

    const [existing] = await db
      .select()
      .from(welcomeBackInvites)
      .where(eq(welcomeBackInvites.id, id))
      .limit(1)
    if (!existing) return reply.status(404).send({ error: 'not_found' })

    const b = request.body ?? {}
    const patch: Partial<typeof welcomeBackInvites.$inferInsert> = { updatedAt: new Date() }

    if (b.recipientName !== undefined) {
      const name = cleanText(b.recipientName, 120)
      if (!name) return reply.status(400).send({ error: 'recipient_name_required' })
      patch.recipientName = name
    }
    if (b.recipientOrg !== undefined) patch.recipientOrg = cleanText(b.recipientOrg, 120)
    if (b.recipientEmail !== undefined) {
      const email = cleanText(b.recipientEmail, 254)?.toLowerCase() ?? null
      if (email && !EMAIL_RE.test(email)) return reply.status(400).send({ error: 'invalid_email' })
      patch.recipientEmail = email
    }
    if (b.personalNote !== undefined) patch.personalNote = cleanText(b.personalNote, 600)
    if (b.cardStyle !== undefined) {
      if (typeof b.cardStyle !== 'string' || !(ALLOWED_STYLES as readonly string[]).includes(b.cardStyle)) {
        return reply.status(400).send({ error: 'invalid_card_style' })
      }
      patch.cardStyle = b.cardStyle
    }
    if (b.inviteKind !== undefined) {
      if (typeof b.inviteKind !== 'string' || !(ALLOWED_KINDS as readonly string[]).includes(b.inviteKind)) {
        return reply.status(400).send({ error: 'invalid_invite_kind' })
      }
      patch.inviteKind = b.inviteKind as InviteKind
    }
    if (b.summitVip !== undefined) {
      if (typeof b.summitVip !== 'boolean') return reply.status(400).send({ error: 'invalid_summit_vip' })
      patch.summitVip = b.summitVip
    }
    if (b.travelReimbursementUsd !== undefined) {
      const amt = parseStrictInt(b.travelReimbursementUsd)
      if (amt === null || amt < 0 || amt > 10000) {
        return reply.status(400).send({ error: 'invalid_travel_reimbursement' })
      }
      patch.travelReimbursementUsd = amt
    }
    if (b.revoked !== undefined) {
      if (typeof b.revoked !== 'boolean') return reply.status(400).send({ error: 'invalid_revoked' })
      patch.revokedAt = b.revoked ? new Date() : null
    }

    const [updated] = await db
      .update(welcomeBackInvites)
      .set(patch)
      .where(eq(welcomeBackInvites.id, id))
      .returning()

    const updatedKind: InviteKind = updated.inviteKind === 'vip_invite' ? 'vip_invite' : 'welcome_back'
    return reply.send({
      invite: {
        ...updated,
        inviteKind: updatedKind,
        redeemUrl: redeemUrlFor(updated.code, updatedKind),
        tierLabel: tierDisplayName(updated.tier),
        status: inviteStatus(updated),
        createdAt: updated.createdAt.toISOString(),
        redeemedAt: updated.redeemedAt ? updated.redeemedAt.toISOString() : null,
        revokedAt: updated.revokedAt ? updated.revokedAt.toISOString() : null,
        summitRsvpAt: updated.summitRsvpAt ? updated.summitRsvpAt.toISOString() : null,
        expiresAt: updated.expiresAt ? updated.expiresAt.toISOString() : null,
      },
    })
  })

  // ── Admin: Delete Unredeemed Invite ──────────────────────────────────────
  app.delete<{ Params: { id: string } }>(
    '/api/admin/welcome-back/:id',
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const { id } = request.params
      if (!UUID_RE.test(id)) return reply.status(404).send({ error: 'not_found' })

      const deleted = await db
        .delete(welcomeBackInvites)
        .where(and(eq(welcomeBackInvites.id, id), isNull(welcomeBackInvites.redeemedAt)))
        .returning({ id: welcomeBackInvites.id })
      if (deleted.length === 0) {
        const [existing] = await db
          .select({ redeemedAt: welcomeBackInvites.redeemedAt })
          .from(welcomeBackInvites)
          .where(eq(welcomeBackInvites.id, id))
          .limit(1)
        if (!existing) return reply.status(404).send({ error: 'not_found' })
        return reply.status(409).send({ error: 'cannot_delete_redeemed' })
      }
      return reply.send({ ok: true })
    },
  )

  // ── Admin: Crisp Scannable QR SVG for Card Rendering ─────────────────────
  app.get<{ Params: { id: string } }>(
    '/api/admin/welcome-back/:id/qr.svg',
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const { id } = request.params
      if (!UUID_RE.test(id)) return reply.status(404).send({ error: 'not_found' })

      const [existing] = await db
        .select({ code: welcomeBackInvites.code, inviteKind: welcomeBackInvites.inviteKind })
        .from(welcomeBackInvites)
        .where(eq(welcomeBackInvites.id, id))
        .limit(1)
      if (!existing) return reply.status(404).send({ error: 'not_found' })

      const kind: InviteKind = existing.inviteKind === 'vip_invite' ? 'vip_invite' : 'welcome_back'
      const svg = await QRCode.toString(redeemUrlFor(existing.code, kind), {
        type: 'svg',
        margin: 1,
        errorCorrectionLevel: 'M',
        color: { dark: '#111827', light: '#FFFFFF' },
      })
      return reply
        .header('Content-Type', 'image/svg+xml; charset=utf-8')
        .header('Cache-Control', 'private, no-store')
        .send(svg)
    },
  )
}
