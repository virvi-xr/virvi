import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { recordTrialBlocked } from '../auth/trial-events.js'
import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import sharp from 'sharp'
import { db } from '../db/connection.js'
import { studioDesignMembers, studioDesigns, studioJobs, studioPayments, studioPieces, studioPreviewMeshFetches, studioRenders, studioRevisions, studioSetRenders, studioUploads, users } from '../db/schema.js'
import { config } from '../config.js'
import { isTrialUser } from '../studio/quota.js'
import { HELP_MAX, requestHelp } from '../studio/help.js'
import { authenticate } from '../middleware/auth.js'
import { freshSuspensions, isSuspended } from '../auth/suspensions.js'
import { STUDIO_ROUTE_SCENE_PASS } from '../auth/scene-from.js'
import { getSubscription } from '../integrations/stripe.js'
import { getStudioStore, jobFileKey, previewMeshPath, soundFile, uploadKey, wearableGlbFile } from '../studio/store.js'
import { verifyPieceSound, verifyPreviewMesh, verifyRenderFrame, framePath, framePngPath } from '../studio/render-urls.js'
import { PreviewMeshError, stripGlbToClayPreview } from '../studio/preview-mesh.js'
import { isVirviAdmin, quoteFinalize, QuoteError } from '../studio/pricing.js'
import { isAdminRequest } from '../auth/admin.js'
import { addUpload, deleteUpload, findUpload, UploadError, UPLOAD_LIMITS } from '../studio/uploads.js'
import { GiftCodeError, redeemGiftCode } from '../studio/gift-codes.js'
import { isPaused } from '../studio/scope.js'
import { designMembers, designRole, type DesignRole } from '../studio/members.js'
import {
  addToDesignPool, designPoolRemaining, getDesignPool, PoolError, returnDesignPool, takeBackFromDesignPool, type PoolKind,
} from '../studio/pool.js'
import {
  INVITE_ROLES, InviteError, acceptInvite, cancelDesignInvites, cancelInvite, createInvite, declineInvite, designInvites, endMembership,
  findDesignInvite, findInviteByToken, findMyInvite, linkView, myInvites, normalEmail, normalWallet, publicInvite, resendInvite, setMemberRole, type InviteRole, type InviteTarget,
} from '../studio/invites.js'
import { publishStudio } from '../studio/events.js'
import { helpWithPrompt, PromptHelpError } from '../studio/prompt-help.js'
import { EXCLUDE_MAX, IDEAS_COUNT_MAX, IDEA_ID, IDEA_MOVES, IDEA_PLAYBACKS, findIdea, pickIdeas, retiredIdeas, type IdeaMove, type IdeaPlayback, type IdeaQuery } from '../studio/prompt-ideas.js'
import { warmDesign } from '../studio/warm.js'
import { emotesFor, freeFixesLeft, hasBuilding, queueFinalizeRenders, readySetFrames, recordCheck, requestSetRender, setDetail, TOUR_VIEW, wornRevisions } from '../studio/sets.js'
import { isFurniture, SCENE_CATEGORY } from '../studio/scene.js'
import { createFinalizeCheckout, createTopupCheckout, creditFor, entitlementFor, giftsFor, queueFinalize, pastPackages, readyPackages, reportMistake, PaymentError, type CheckoutMethod } from '../studio/payments.js'
import { listWall, setWallChoice } from '../studio/wall.js'
import { storedZip } from '../studio/zip.js'
import { kindDefaults } from '../studio/defaults.js'
import { clearRating, downRating, feedbackText, findRevision, parseRating, rateRevision, type RatingTag } from '../studio/ratings.js'
import { reportManaTx } from '../studio/mana/settle.js'
import { requestManaRefund } from '../studio/mana/refunds.js'
import {
  BASE_EMOTES, BODY_SHAPES, EMOTE_ANGLES, OUTFITS, OWN_EMOTE, WEARABLE_CATEGORIES, setViewKey,
  addSupportNote, addTeamMessage, designDetail, NOTE_MAX, openDesignCount, ownerWords, TEAM_MESSAGE_MAX, totalDesignCount, publicDesign, publicDesigns, queuePrompt, queueVertexEdit, requestOrbit, requestRender, usage, type Design, type FixClipping, type View,
} from '../studio/designs.js'
import { validateStudioSelection, validateStudioVertexEdit, type StudioVertexSelection } from '@virvixr/shared'

/**
 * The dashboard's Design Studio API. Each design route needs a role on the design (studio/members.ts): `view` (any
 * role), `work` (owner or collaborator: a viewer gets 403 viewer) or `own` (the owner). Anyone without a role gets 404,
 * except a Virvi admin helping on the routes that say so (Virvi support: `allowAdmin`). Files never leave through here,
 * only signed render-frame URLs (render-urls.ts) and a paid revision's package.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_PROMPT = 4000
const MAX_NAME = 120
const AGENTS = ['claude', 'codex', 'grok']
const REPORT_MIN = 10
const REPORT_MAX = 2000
const MAX_PACKS = 10
// A prompt help's answers to its own quick-pick questions
const HELP_ANSWERS_MAX = 10
const HELP_ANSWER_MAX = 80
const HELP_ANSWER_ID = /^[a-z0-9_-]{1,40}$/

async function studioOn(_request: FastifyRequest, reply: FastifyReply) {
  if (!config.studioEnabled) return reply.status(404).send({ error: 'not_found' })
}

const paymentsOff = (reply: FastifyReply) => reply.status(503).send({ error: 'Payments are not available', code: 'payments_unavailable' })

/** A checkout's way to pay: card (Stripe, the default) or MANA; undefined for anything else. */
function checkoutMethod(raw: unknown): CheckoutMethod | undefined {
  if (raw == null) return 'card'
  return raw === 'card' || raw === 'mana' ? raw : undefined
}

/** Checkout failures as the page sees them. */
function checkoutRefusal(reply: FastifyReply, err: unknown) {
  if (err instanceof QuoteError) return quoteRefusal(reply, err)
  if (err instanceof PaymentError) return reply.status(err.status).send({ error: err.code, code: err.code })
  throw err
}

const notFound = (reply: FastifyReply) => reply.status(404).send({ error: 'design_not_found' })

/** A file-name slug of a piece's or design's name. */
const slugOf = (name: string, fallback: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || fallback

/** "Download all" holds the packages in memory while it zips them: past this, download them one by one. */
const DOWNLOAD_ALL_MAX_BYTES = 500 * 1024 * 1024

/**
 * A design the request may use: its role on it (null for support), and whether it is a Virvi admin helping on someone
 * else's (support).
 */
type Access = { d: Design; role: DesignRole | null; support: boolean }
/** What a route needs: to see the design (any role), to work on it (owner, collaborator) or to own it. */
export type Need = 'view' | 'work' | 'own'
/** A viewer on a work route: refused 403 viewer, not hidden. */
const VIEWER = 'viewer' as const
/** The routes a Virvi admin may use on anyone's design: reading it, prompting, renders and checks, finalizing, packages. */
const SUPPORT = { allowAdmin: true }

const NEEDED: Record<Need, readonly DesignRole[]> = { view: ['owner', 'collaborator', 'viewer'], work: ['owner', 'collaborator'], own: ['owner'] }

/** Whether the request may help on other people's designs: the same admin check as every admin route. */
const canSupport = isAdminRequest

/**
 * The design in the route's :id, if the request's role meets the need; else support (allowAdmin, a Virvi admin), else
 * VIEWER (a viewer on a work route) or null (404: no such design, no role, or an own route).
 */
async function designAccess(request: FastifyRequest, opts: { need: Need; allowAdmin?: boolean }): Promise<Access | typeof VIEWER | null> {
  return designAccessTo(request, (request.params as { id: string }).id, opts)
}

/** designAccess for a design named elsewhere than the route's :id (an assistant show's item). */
export async function designAccessTo(request: FastifyRequest, id: string, opts: { need: Need; allowAdmin?: boolean }): Promise<Access | typeof VIEWER | null> {
  if (!UUID.test(id)) return null
  const [d] = await db.select().from(studioDesigns).where(eq(studioDesigns.id, id))
  if (!d) return null
  const role = d.ownerId === request.user.id ? 'owner' : await designRole(d.id, request.user.id)
  if (role && NEEDED[opts.need].includes(role)) return { d, role, support: false }
  if (opts.allowAdmin && await canSupport(request)) return { d, role: null, support: true }
  return role === 'viewer' && opts.need === 'work' ? VIEWER : null
}

/** designAccess's refusal: 403 viewer, or the stranger's 404. */
const refused = (reply: FastifyReply, a: typeof VIEWER | null) =>
  a === VIEWER ? reply.status(403).send({ error: 'viewer', code: 'viewer' }) : notFound(reply)

/** The owner's design, for the routes that stay the owner's alone (rename, archive, agent, members). */
async function ownDesign(request: FastifyRequest): Promise<Design | null> {
  const a = await designAccess(request, { need: 'own' })
  return a && a !== VIEWER ? a.d : null
}

/** What the page shows a Virvi admin helping on someone else's design: whose it is. */
async function supportView(d: Design) {
  const [u] = await db.select({ displayName: users.displayName, email: users.email, isTrial: users.isTrial }).from(users).where(eq(users.id, d.ownerId))
  return { ownerId: d.ownerId, ownerName: u?.displayName ?? null, ownerEmail: u?.email ?? null, trial: !!u?.isTrial }
}

const OPEN_LIMIT = 'Your plan has no room for another open design. Designs with pieces left to finalize count as open: finalize or archive one to make room.'
const CATEGORY = /^[a-z_]{1,32}$/
const BAD_CATEGORIES = 'categories must be piece categories'

/**
 * A chosen set of pieces: a list in a body, or `a,b` in a query. Absent (or an empty query) is null, every piece;
 * undefined is a malformed one.
 */
function chosenCategories(raw: unknown, from: 'body' | 'query'): string[] | null | undefined {
  if (raw == null || (from === 'query' && raw === '')) return null
  const list = from === 'query' ? (typeof raw === 'string' ? raw.split(',') : null) : raw
  if (!Array.isArray(list) || !list.length || !list.every((c) => typeof c === 'string' && CATEGORY.test(c))) return undefined
  return [...new Set(list as string[])]
}

/** Agent check shared by create and update. */
function agentError(agent: unknown): string | null {
  return AGENTS.includes(agent as string) ? null : 'agent must be claude, codex or grok'
}

/** A quote refusal as the page sees it: an unknown piece is the caller's mistake, the rest are the design's state. */
export function quoteRefusal(reply: FastifyReply, err: QuoteError) {
  return reply.status(err.code === 'unknown_piece' ? 400 : 409).send({ error: err.code, code: err.code, categories: err.categories })
}

/** New work: refused for an account whose studio access the owner paused (it can still finalize and download). */
async function notPaused(request: FastifyRequest, reply: FastifyReply) {
  if (await isPaused(request.user.id)) return pausedRefusal(reply)
}

const pausedRefusal = (reply: FastifyReply) => reply.status(403).send({ error: 'Your studio access is paused', code: 'studio_paused' })

async function openLimit(userId: string) {
  if (await isTrialUser(userId)) return config.trialDesigns
  // LIV-157: a self-hosted Studio has no plans; STUDIO_DOCKER_MAX limits how many work at once
  if (config.studioFree) return Infinity
  return (await getSubscription(userId)).limits.studioOpenDesigns
}

export default async function studioRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (request, reply, payload) => {
    if (request.headers.authorization && !reply.getHeader('Cache-Control')) {
      reply.header('Cache-Control', 'private, no-store')
    }
    return payload
  })

  /** Financial, gift-code, refund, and paid-package routes never accept API keys (keeps dashboard sessions & studio scene passes working). */
  async function noApiKey(request: FastifyRequest, reply: FastifyReply) {
    const u = request.user
    if (!u?.id || u.guest || u.viaApiKey || u.readOnlyKey) {
      return reply.status(403).send({ error: 'account_required', message: 'Sign in to Virvi Studio to manage payments, gift codes, or paid packages.' })
    }
  }

  // Every customer route takes the studio scene's pass too (and no other scene pass).
  const routeConfig = { scenePass: STUDIO_ROUTE_SCENE_PASS }
  const auth = { preHandler: [authenticate, studioOn], config: routeConfig }
  const authSession = { preHandler: [authenticate, noApiKey, studioOn], config: routeConfig }
  const work = { preHandler: [authenticate, studioOn, notPaused], config: routeConfig }
  // The routes a signed-out trial visitor may use (`trial: true`); everything else answers them 403 account_required.
  const trialRoute = { scenePass: STUDIO_ROUTE_SCENE_PASS, trial: true as const }
  const trialAuth = { ...auth, config: trialRoute }
  const trialAuthSession = { preHandler: [authenticate, noApiKey, studioOn], config: trialRoute }
  const trialWork = { ...work, config: trialRoute }

  // Not behind notPaused: a paused account may still redeem. Guessing is slow: 10 tries an hour per account.
  app.post('/api/studio/gift-codes/redeem', {
    ...authSession,
    config: { ...authSession.config, rateLimit: { max: 10, timeWindow: '1 hour', hook: 'preHandler', keyGenerator: (r: FastifyRequest) => r.user.id } },
  }, async (request, reply) => {
    const b = (request.body ?? {}) as { code?: unknown }
    if (typeof b.code !== 'string' || b.code.length > 100) return reply.status(400).send({ error: 'code must be text' })
    try {
      return await redeemGiftCode(request.user.id, b.code, new Date())
    } catch (err) {
      if (err instanceof GiftCodeError) return reply.status(err.status).send({ error: err.code })
      throw err
    }
  })

  app.get('/api/studio/usage', trialAuth, async (request) => {
    return { ...await usage(request.user.id, await openLimit(request.user.id), new Date()), paused: await isPaused(request.user.id) }
  })

  app.post('/api/studio/designs', trialWork, async (request, reply) => {
    const b = (request.body ?? {}) as { kind?: unknown; agent?: unknown; name?: unknown; sceneShape?: unknown }
    const err = agentError(b.agent)
    if (err) return reply.status(400).send({ error: err })
    if (b.kind !== 'wearable' && b.kind !== 'emote' && b.kind !== 'scene') return reply.status(400).send({ error: 'kind must be wearable, emote or scene' })
    if (b.name !== undefined && (typeof b.name !== 'string' || !b.name.trim() || b.name.length > MAX_NAME)) {
      return reply.status(400).send({ error: `name must be 1-${MAX_NAME} characters` })
    }
    if (b.sceneShape !== undefined) {
      if (b.kind !== 'scene') return reply.status(400).send({ error: 'Only a scene design takes a shape.' })
      if (b.sceneShape !== 'building' && b.sceneShape !== 'decor') return reply.status(400).send({ error: 'sceneShape must be building or decor' })
    }
    if (await isTrialUser(request.user.id)) {
      if ((await totalDesignCount(request.user.id)) >= config.trialDesigns) {
        recordTrialBlocked(request.user.id, 'more_designs')
        return reply.status(403).send({ error: 'account_required', action: 'more_designs' })
      }
    } else if ((await openDesignCount(request.user.id)) >= (await openLimit(request.user.id))) {
      return reply.status(403).send({ error: OPEN_LIMIT, code: 'open_design_limit' })
    }
    const [d] = await db.insert(studioDesigns).values({
      ownerId: request.user.id,
      name: typeof b.name === 'string' ? b.name.trim()
        : b.kind === 'emote' ? 'Untitled emote'
        : b.kind === 'scene' ? (b.sceneShape ? `Untitled ${b.sceneShape}` : 'Untitled scene piece')
        : 'Untitled design',
      kind: b.kind,
      agent: b.agent as string,
      sceneShape: b.kind === 'scene' ? (b.sceneShape as string | undefined) ?? null : null,
    }).returning()
    return reply.status(201).send(publicDesign(d))
  })

  // The person's own designs and the ones shared with them (an open membership), each with their role; a shared one
  // names its owner. Shared designs are never the person's open or total designs (studio/designs.ts counts by owner).
  app.get('/api/studio/designs', trialAuth, async (request) => {
    const archived = (request.query as { archived?: string }).archived === 'true'
    const uid = request.user.id
    const shared = await db.select({ designId: studioDesignMembers.designId, role: studioDesignMembers.role }).from(studioDesignMembers)
      .where(and(eq(studioDesignMembers.userId, uid), isNull(studioDesignMembers.leftAt)))
    const roles = new Map(shared.map((m) => [m.designId, m.role as DesignRole]))
    const mine = eq(studioDesigns.ownerId, uid)
    const rows = await db.select().from(studioDesigns)
      .where(and(roles.size ? or(mine, inArray(studioDesigns.id, [...roles.keys()])) : mine,
        archived ? isNotNull(studioDesigns.archivedAt) : isNull(studioDesigns.archivedAt)))
      .orderBy(desc(studioDesigns.createdAt))
    const ownerIds = [...new Set(rows.filter((d) => d.ownerId !== uid).map((d) => d.ownerId))]
    const names = new Map(ownerIds.length
      ? (await db.select({ id: users.id, displayName: users.displayName }).from(users).where(inArray(users.id, ownerIds))).map((u) => [u.id, u.displayName])
      : [])
    return (await publicDesigns(rows)).map((p, i) => rows[i].ownerId === uid
      ? { ...p, role: 'owner' as const }
      : { ...p, role: roles.get(p.id)!, ownerName: names.get(rows[i].ownerId) ?? null })
  })

  app.get('/api/studio/designs/:id', trialAuth, async (request, reply) => {
    const a = await designAccess(request, { need: 'view', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    // `role`: the reader's (null for support); `members`: everyone on it, the owner first. The ratings shown are the
    // reader's own; support sees the owner's.
    const detail = {
      ...await designDetail(a.d, new Date(), a.support ? a.d.ownerId : request.user.id, a.support, request.user.id),
      role: a.role,
      members: await designMembers(a.d.id),
      poolRemaining: await designPoolRemaining(a.d.id),
    }
    return a.support ? { ...detail, support: await supportView(a.d) } : detail
  })

  app.patch('/api/studio/designs/:id', trialAuth, async (request, reply) => {
    const d = await ownDesign(request)
    if (!d) return notFound(reply)
    const b = (request.body ?? {}) as { name?: unknown; agent?: unknown; archived?: unknown }
    const set: Partial<typeof studioDesigns.$inferInsert> = {}
    if (b.name !== undefined) {
      if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > MAX_NAME) return reply.status(400).send({ error: `name must be 1-${MAX_NAME} characters` })
      set.name = b.name.trim()
    }
    if (b.agent !== undefined) {
      const err = agentError(b.agent)
      if (err) return reply.status(400).send({ error: err })
      set.agent = b.agent as string
    }
    if (b.archived !== undefined) {
      if (typeof b.archived !== 'boolean') return reply.status(400).send({ error: 'archived must be true or false' })
      if (!b.archived && d.archivedAt && !(await isTrialUser(request.user.id)) && (await openDesignCount(request.user.id)) >= (await openLimit(request.user.id))) {
        return reply.status(403).send({ error: OPEN_LIMIT, code: 'open_design_limit' })
      }
      set.archivedAt = b.archived ? (d.archivedAt ?? new Date()) : null
    }
    const archiving = !!set.archivedAt && !d.archivedAt
    let archivedPoolReturned = 0
    const [updated] = Object.keys(set).length
      ? await db.transaction(async (tx) => {
        const rows = await tx.update(studioDesigns).set(set).where(eq(studioDesigns.id, d.id)).returning()
        // Archiving cancels the design's invites and returns unspent shared pool prompts to their contributors
        if (archiving) {
          await cancelDesignInvites(d.id, set.archivedAt!, tx)
          archivedPoolReturned = await returnDesignPool(tx, d.id, 'archive', set.archivedAt!)
        }
        return rows
      })
      : [d]
    if (archivedPoolReturned > 0) await publishStudio(d.id, { type: 'pool_updated' })
    return (await publicDesigns([updated]))[0]
  })

  // ── People: invites, roles, removing and leaving (studio/invites.ts). None of it is open to trials. ──

  /** An invite route's refusal, as the page sees it. */
  const inviteRefusal = (reply: FastifyReply, err: unknown) => {
    if (err instanceof InviteError) return reply.status(err.status).send({ error: err.code, code: err.code })
    throw err
  }
  const inviteRole = (raw: unknown): InviteRole | undefined =>
    (INVITE_ROLES as readonly unknown[]).includes(raw) ? raw as InviteRole : undefined

  // Everyone on the design, by anyone on it; the owner also sees the unanswered invites (expired ones too, to resend)
  app.get('/api/studio/designs/:id/people', auth, async (request, reply) => {
    const a = await designAccess(request, { need: 'view' })
    if (!a || a === VIEWER) return refused(reply, a)
    const members = await designMembers(a.d.id)
    return a.role === 'owner' ? { members, invites: await designInvites(a.d.id) } : { members }
  })

  app.post('/api/studio/designs/:id/invites', work, async (request, reply) => {
    const d = await ownDesign(request)
    if (!d) return notFound(reply)
    // An email or a linked wallet address, not both
    const b = (request.body ?? {}) as { email?: unknown; wallet?: unknown; role?: unknown }
    if ((b.email == null) === (b.wallet == null)) return reply.status(400).send({ error: 'email or wallet is required, not both' })
    let target: InviteTarget
    if (b.wallet != null) {
      const wallet = normalWallet(b.wallet)
      if (!wallet) return reply.status(400).send({ error: 'wallet must be a 0x wallet address' })
      target = { wallet }
    } else {
      const email = normalEmail(b.email)
      if (!email) return reply.status(400).send({ error: 'email must be an email address' })
      target = { email }
    }
    const role = b.role == null ? 'collaborator' : inviteRole(b.role)
    if (!role) return reply.status(400).send({ error: 'role must be collaborator or viewer' })
    try {
      return reply.status(201).send({ invite: publicInvite(await createInvite(d, target, role, new Date())) })
    } catch (err) {
      return inviteRefusal(reply, err)
    }
  })

  app.post('/api/studio/designs/:id/invites/:inviteId/cancel', work, async (request, reply) => {
    const d = await ownDesign(request)
    if (!d) return notFound(reply)
    const { inviteId } = request.params as { inviteId: string }
    const i = UUID.test(inviteId) ? await findDesignInvite(d.id, inviteId) : null
    if (!i) return reply.status(404).send({ error: 'invite_not_found' })
    await cancelInvite(i, new Date())
    return reply.status(204).send()
  })

  // The same link, 14 more days, mailed again
  app.post('/api/studio/designs/:id/invites/:inviteId/resend', work, async (request, reply) => {
    const d = await ownDesign(request)
    if (!d) return notFound(reply)
    const { inviteId } = request.params as { inviteId: string }
    const i = UUID.test(inviteId) ? await findDesignInvite(d.id, inviteId) : null
    if (!i) return reply.status(404).send({ error: 'invite_not_found' })
    try {
      return { invite: publicInvite(await resendInvite(i, d.name, new Date())) }
    } catch (err) {
      return inviteRefusal(reply, err)
    }
  })

  // The invites matched to my account that I can still accept
  app.get('/api/studio/invites', auth, async (request) => myInvites(request.user.id, new Date()))

  // Accepting or declining an invite matched to my account (anyone else's is 404). Not behind notPaused.
  app.post('/api/studio/invites/:inviteId/accept', auth, async (request, reply) => {
    const { inviteId } = request.params as { inviteId: string }
    const i = UUID.test(inviteId) ? await findMyInvite(request.user.id, inviteId) : null
    if (!i) return reply.status(404).send({ error: 'invite_not_found' })
    try {
      return await acceptInvite(i, request.user.id, new Date())
    } catch (err) {
      return inviteRefusal(reply, err)
    }
  })

  app.post('/api/studio/invites/:inviteId/decline', auth, async (request, reply) => {
    const { inviteId } = request.params as { inviteId: string }
    const i = UUID.test(inviteId) ? await findMyInvite(request.user.id, inviteId) : null
    if (!i) return reply.status(404).send({ error: 'invite_not_found' })
    await declineInvite(i, new Date())
    return reply.status(204).send()
  })

  // An invite's link: the token is the credential, so any signed-in account holding it may see and accept it (how an
  // invite sent to an email with no account yet is claimed).
  const INVITE_TOKEN = /^[A-Za-z0-9_-]{20,100}$/
  const linkInvite = async (request: FastifyRequest) => {
    const { token } = request.params as { token: string }
    return INVITE_TOKEN.test(token) ? findInviteByToken(token) : null
  }

  const inviteLinkAuth = { ...auth, config: { ...auth.config, rateLimit: { max: 30, timeWindow: '1 minute' } } }

  app.get('/api/studio/invite-links/:token', inviteLinkAuth, async (request, reply) => {
    const i = await linkInvite(request)
    if (!i) return reply.status(404).send({ error: 'invite_not_found' })
    return reply.header('Cache-Control', 'private, no-store').send(await linkView(i, new Date()))
  })

  app.post('/api/studio/invite-links/:token/accept', inviteLinkAuth, async (request, reply) => {
    const i = await linkInvite(request)
    if (!i) return reply.status(404).send({ error: 'invite_not_found' })
    try {
      return reply.header('Cache-Control', 'private, no-store').send(await acceptInvite(i, request.user.id, new Date()))
    } catch (err) {
      return inviteRefusal(reply, err)
    }
  })

  app.patch('/api/studio/designs/:id/members/:userId', work, async (request, reply) => {
    const d = await ownDesign(request)
    if (!d) return notFound(reply)
    const { userId } = request.params as { userId: string }
    const role = inviteRole((request.body as { role?: unknown } | undefined)?.role)
    if (!role) return reply.status(400).send({ error: 'role must be collaborator or viewer' })
    if (userId === d.ownerId) return reply.status(400).send({ error: 'owner', code: 'owner' })
    const changed = UUID.test(userId) ? await setMemberRole(d.id, userId, role) : null
    if (!changed) return reply.status(404).send({ error: 'member_not_found' })
    if (changed.poolReturned > 0) await publishStudio(d.id, { type: 'pool_updated' })
    return { userId, role }
  })

  // The owner removes anyone; a member removes only themselves (leaving). The owner can't be removed or leave. The
  // live room disconnects them (member_removed). Unspent pool prompts return automatically.
  app.delete('/api/studio/designs/:id/members/:userId', auth, async (request, reply) => {
    const a = await designAccess(request, { need: 'view' })
    if (!a || a === VIEWER) return refused(reply, a)
    const { userId } = request.params as { userId: string }
    if (a.role !== 'owner' && userId !== request.user.id) return reply.status(404).send({ error: 'member_not_found' })
    if (userId === a.d.ownerId) return reply.status(400).send({ error: 'owner', code: 'owner' })
    const reason = userId === request.user.id ? 'leave' : 'remove'
    const ended = UUID.test(userId) ? await endMembership(a.d.id, userId, new Date(), reason) : null
    if (!ended) return reply.status(404).send({ error: 'member_not_found' })
    await publishStudio(a.d.id, { type: 'member_removed', userId })
    if (ended.poolReturned > 0) await publishStudio(a.d.id, { type: 'pool_updated' })
    return reply.status(204).send()
  })

  // ── Shared prompt pool (LIV-159 phase 2). Account-only (no trials). ──

  const poolRefusal = (reply: FastifyReply, err: unknown) => {
    if (err instanceof PoolError) return reply.status(err.status).send({ error: err.code, code: err.code, message: err.message })
    throw err
  }

  app.get('/api/studio/designs/:id/pool', auth, async (request, reply) => {
    const a = await designAccess(request, { need: 'view', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    return getDesignPool(a.d.id, request.user.id)
  })

  app.post('/api/studio/designs/:id/pool/add', work, async (request, reply) => {
    const a = await designAccess(request, { need: 'work' })
    if (!a || a === VIEWER) return refused(reply, a)
    const b = (request.body ?? {}) as { kind?: unknown; amount?: unknown }
    const kind: PoolKind | null = b.kind === 'gift' || b.kind === 'credit' ? b.kind : null
    if (!kind) return reply.status(400).send({ error: 'kind_invalid', message: 'kind must be gift or credit' })
    const amount = typeof b.amount === 'number' ? b.amount : Number(b.amount)
    try {
      await addToDesignPool(a.d.id, request.user.id, kind, amount, new Date())
      await publishStudio(a.d.id, { type: 'pool_updated' })
      return reply.status(201).send(await getDesignPool(a.d.id, request.user.id))
    } catch (err) {
      return poolRefusal(reply, err)
    }
  })

  // Taking back your own unspent prompts stays allowed even if paused (only adding/prompting is blocked by a pause)
  app.post('/api/studio/designs/:id/pool/take-back', auth, async (request, reply) => {
    const a = await designAccess(request, { need: 'work' })
    if (!a || a === VIEWER) return refused(reply, a)
    const b = (request.body ?? {}) as { contributionId?: unknown; amount?: unknown }
    const contributionId = typeof b.contributionId === 'string' && b.contributionId ? b.contributionId : undefined
    const amount = b.amount !== undefined && b.amount !== null ? Number(b.amount) : undefined
    try {
      const { returned } = await takeBackFromDesignPool(a.d.id, request.user.id, { contributionId, amount }, new Date())
      await publishStudio(a.d.id, { type: 'pool_updated' })
      return { returned, ...(await getDesignPool(a.d.id, request.user.id)) }
    } catch (err) {
      return poolRefusal(reply, err)
    }
  })

  app.post('/api/studio/designs/:id/prompts', trialWork, async (request, reply) => {
    const a = await designAccess(request, { need: 'work', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    const d = a.d
    const byAdminId = a.support ? request.user.id : undefined
    const b = (request.body ?? {}) as { text?: unknown; selectedSlots?: unknown; continue?: unknown; fixChecks?: unknown; ideaId?: unknown; selection?: unknown }
    // The example prompt the words came from: one of this kind's ideas. It only says what to retire, never reaches the agent
    if (b.ideaId != null && (typeof b.ideaId !== 'string' || findIdea(b.ideaId)?.kind !== d.kind)) {
      return reply.status(400).send({ error: 'ideaId must be one of the example prompts for this kind' })
    }
    const cont = b.continue === true
    const fixChecks = b.fixChecks === true
    if (fixChecks) {
      const r = await queuePrompt(d, { text: null, selectedSlots: null, continue: false, fixChecks: true, byAdminId, senderId: request.user.id }, new Date())
      if (!r.ok) return reply.status(r.status).send(r.body)
      return reply.status(202).send({ jobId: r.jobId })
    }
    if (!cont && (typeof b.text !== 'string' || !ownerWords(b.text) || b.text.length > MAX_PROMPT)) {
      return reply.status(400).send({ error: `text must be 1-${MAX_PROMPT} characters` })
    }
    let slots: string[] | null = null
    if (b.selectedSlots != null) {
      if (d.kind !== 'wearable') return reply.status(400).send({ error: 'only a wearable design has slots' })
      if (!Array.isArray(b.selectedSlots) || !b.selectedSlots.length
        || !b.selectedSlots.every((s) => (WEARABLE_CATEGORIES as readonly string[]).includes(s))) {
        return reply.status(400).send({ error: 'selectedSlots must be wearable categories' })
      }
      slots = [...new Set(b.selectedSlots as string[])]
    }
    let selection: StudioVertexSelection | undefined
    if (b.selection != null) {
      if (cont) return reply.status(400).send({ error: 'selection cannot be sent with continue', code: 'invalid_selection' })
      if (d.kind !== 'wearable') return reply.status(400).send({ error: 'vertex selection is only supported on wearable designs', code: 'invalid_selection' })
      const validated = validateStudioSelection(b.selection)
      if (!validated.ok) return reply.status(400).send({ error: validated.error, code: 'invalid_selection' })
      selection = validated.value
    }
    const ideaId = !cont && typeof b.ideaId === 'string' ? b.ideaId : undefined
    const r = await queuePrompt(d, { text: cont ? null : (b.text as string).trim(), selectedSlots: slots, continue: cont, byAdminId, ideaId, selection, senderId: request.user.id }, new Date())
    if (!r.ok) return reply.status(r.status).send(r.body)
    return reply.status(202).send({ jobId: r.jobId })
  })

  // Manual vertex edit (LIV-179 Phase 2, wearables only): always free, queues mutually exclusive with agent prompts
  // and concurrent collaborators, and produces a normal checked & rendered revision on the worker.
  app.post('/api/studio/designs/:id/vertex-edits', trialWork, async (request, reply) => {
    const a = await designAccess(request, { need: 'work', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    const d = a.d
    if (d.kind !== 'wearable') {
      return reply.status(400).send({ error: 'manual vertex edits are only supported on wearable designs', code: 'invalid_vertex_edit' })
    }
    const validated = validateStudioVertexEdit(request.body)
    if (!validated.ok) return reply.status(400).send({ error: validated.error, code: 'invalid_vertex_edit' })
    const r = await queueVertexEdit(
      d,
      { vertexEdit: validated.value, senderId: request.user.id, byAdminId: a.support ? request.user.id : undefined },
      new Date(),
    )
    if (!r.ok) return reply.status(r.status).send(r.body)
    return reply.status(202).send({ jobId: r.jobId })
  })

  // A Virvi support note (support only): shown to the people on the design and rings their bells, but starts no agent
  // and uses nothing. The agent gets it as context with the design's next prompt (designs.ts, notesForAgent)
  app.post('/api/studio/designs/:id/support-notes', auth, async (request, reply) => {
    const a = await designAccess(request, { need: 'view', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    if (!a.support) return reply.status(403).send({ error: 'support_only', code: 'support_only' })
    const text = (request.body as { text?: unknown } | null)?.text
    if (typeof text !== 'string' || !text.trim() || text.length > NOTE_MAX) {
      return reply.status(400).send({ error: `text must be 1-${NOTE_MAX} characters` })
    }
    return reply.status(201).send({ message: await addSupportNote(a.d, request.user.id, text.trim()) })
  })

  // Team chat (LIV-159 Phase 3): owner and collaborators talk in the conversation without starting the agent or using
  // a prompt, even while a prompt is running. The agent reads recent messages as `teamContext` on the next prompt.
  const teamChatWork = { ...work, config: { ...work.config, rateLimit: { max: 30, timeWindow: '1 minute' } } }
  app.post('/api/studio/designs/:id/team-messages', teamChatWork, async (request, reply) => {
    const a = await designAccess(request, { need: 'work' })
    if (!a || a === VIEWER) return refused(reply, a)
    if (a.d.archivedAt) return reply.status(409).send({ error: 'archived', code: 'archived' })
    const text = (request.body as { text?: unknown } | null)?.text
    if (typeof text !== 'string' || !text.trim() || text.length > TEAM_MESSAGE_MAX) {
      return reply.status(400).send({ error: `text must be 1-${TEAM_MESSAGE_MAX} characters` })
    }
    return reply.status(201).send({ message: await addTeamMessage(a.d, request.user.id, text.trim()) })
  })

  // Help: ask Virvi support to step in (studio/help.ts). Anyone who may work on the design, a trial guest too; free,
  // and open while out of prompts or paused. One open request per design, a few a day per account.
  app.post('/api/studio/designs/:id/help', trialAuth, async (request, reply) => {
    const a = await designAccess(request, { need: 'work' })
    if (!a || a === VIEWER) return refused(reply, a)
    const text = (request.body as { text?: unknown } | null)?.text
    if (typeof text !== 'string' || !text.trim() || text.length > HELP_MAX) {
      return reply.status(400).send({ error: `text must be 1-${HELP_MAX} characters` })
    }
    const r = await requestHelp(a.d, request.user.id, text.trim(), new Date())
    if (!r.ok) return reply.status(r.status).send({ error: r.error, code: r.code })
    return reply.status(201).send({ help: { id: r.id } })
  })

  // Example prompts for the first message, following the chips, from the ideas nobody has used yet (prompt-ideas.ts).
  // Who may read them is who may send a prompt. `exclude`: the ids the viewer already saw this visit.
  app.get('/api/studio/designs/:id/prompt-ideas', trialAuth, async (request, reply) => {
    const a = await designAccess(request, { need: 'work', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    const q = request.query as { count?: string; exclude?: string; slots?: string; mode?: string; move?: string; playback?: string }
    const count = q.count == null ? 3 : Number(q.count)
    if (!Number.isInteger(count) || count < 1 || count > IDEAS_COUNT_MAX) return reply.status(400).send({ error: `count must be 1-${IDEAS_COUNT_MAX}` })
    const list = (raw: string | undefined) => (raw ? raw.split(',') : [])
    const slots = list(q.slots)
    if (!slots.every((s) => (WEARABLE_CATEGORIES as readonly string[]).includes(s))) return reply.status(400).send({ error: 'slots must be wearable categories' })
    if (q.mode != null && !['slots', 'outfit', 'unsure'].includes(q.mode)) return reply.status(400).send({ error: 'mode must be slots, outfit or unsure' })
    if (q.move && !(IDEA_MOVES as readonly string[]).includes(q.move)) return reply.status(400).send({ error: `move must be ${IDEA_MOVES.join(', ')}` })
    if (q.playback && !(IDEA_PLAYBACKS as readonly string[]).includes(q.playback)) return reply.status(400).send({ error: 'playback must be loop or once' })
    const kind = a.d.kind
    if (kind !== 'wearable' && kind !== 'emote') return { ideas: [], more: false }
    const query: IdeaQuery = kind === 'wearable'
      ? { kind, mode: (q.mode as 'slots' | 'outfit' | 'unsure' | undefined) ?? 'slots', slots: [...new Set(slots)] }
      : { kind, move: (q.move || null) as IdeaMove | null, playback: (q.playback || null) as IdeaPlayback | null }
    // The latest ids when past the cap; anything that isn't an id can't match one, so it is dropped
    const exclude = new Set(list(q.exclude).filter((id) => IDEA_ID.test(id)).slice(-EXCLUDE_MAX))
    const r = pickIdeas(query, { retired: await retiredIdeas(), exclude, count })
    return { ideas: r.ideas.map((i) => ({ id: i.id, text: i.text })), more: r.more }
  })

  // "Improve my prompt": a rewrite of the draft and a few quick-pick questions, never sent to the agent. Who may use it
  // is who may send a prompt (support too); it has its own daily limit per account, apart from the prompt allowance.
  app.post('/api/studio/designs/:id/prompt-help', trialWork, async (request, reply) => {
    const a = await designAccess(request, { need: 'work', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    const b = (request.body ?? {}) as { text?: unknown; selectedSlots?: unknown; answers?: unknown }
    if (typeof b.text !== 'string' || !ownerWords(b.text) || b.text.length > MAX_PROMPT) {
      return reply.status(400).send({ error: `text must be 1-${MAX_PROMPT} characters` })
    }
    let slots: string[] | null = null
    if (b.selectedSlots != null) {
      if (a.d.kind !== 'wearable') return reply.status(400).send({ error: 'only a wearable design has slots' })
      if (!Array.isArray(b.selectedSlots) || !b.selectedSlots.length
        || !b.selectedSlots.every((s) => (WEARABLE_CATEGORIES as readonly string[]).includes(s))) {
        return reply.status(400).send({ error: 'selectedSlots must be wearable categories' })
      }
      slots = [...new Set(b.selectedSlots as string[])]
    }
    let answers: Record<string, string> | null = null
    if (b.answers != null) {
      const entries = typeof b.answers === 'object' && !Array.isArray(b.answers) ? Object.entries(b.answers as object) : null
      if (!entries || entries.length > HELP_ANSWERS_MAX
        || !entries.every(([k, v]) => HELP_ANSWER_ID.test(k) && typeof v === 'string' && v.trim() && v.length <= HELP_ANSWER_MAX)) {
        return reply.status(400).send({ error: `answers must be at most ${HELP_ANSWERS_MAX} short answers` })
      }
      answers = Object.fromEntries(entries.map(([k, v]) => [k, (v as string).trim()]))
    }
    try {
      return await helpWithPrompt(request.user.id, { kind: a.d.kind as 'wearable' | 'emote' | 'scene', text: ownerWords(b.text), selectedSlots: slots, answers }, new Date())
    } catch (err) {
      if (err instanceof PromptHelpError) return reply.status(err.status).send({ error: err.code })
      throw err
    }
  })

  // Starting the design's machine while the person writes a prompt (studio/warm.ts): who may is who may send one. It
  // answers 204 whether it warmed or there was no point, so the page never shows anything for it.
  app.post('/api/studio/designs/:id/warm', trialWork, async (request, reply) => {
    const a = await designAccess(request, { need: 'work', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    await warmDesign(a.d, { support: a.support, userId: request.user.id }, new Date())
    return reply.status(204).send()
  })

  // 👍 / 👎 on a revision (an agent reply that changed pieces, named by its job): by the owner or a collaborator, each
  // their own. Support sees the
  // ratings in the design detail but doesn't rate (LIV-142).
  app.put('/api/studio/designs/:id/revisions/:jobId/rating', trialAuth, async (request, reply) => {
    const a = await designAccess(request, { need: 'work' })
    if (!a || a === VIEWER) return refused(reply, a)
    const d = a.d
    const { jobId } = request.params as { jobId: string }
    if (!UUID.test(jobId)) return notFound(reply)
    const input = parseRating(request.body)
    if (typeof input === 'string') return reply.status(400).send({ error: input })
    const r = await rateRevision(d, jobId, request.user.id, input, new Date())
    return r ?? reply.status(404).send({ error: 'revision_not_found' })
  })

  app.delete('/api/studio/designs/:id/revisions/:jobId/rating', trialAuth, async (request, reply) => {
    const a = await designAccess(request, { need: 'work' })
    if (!a || a === VIEWER) return refused(reply, a)
    const d = a.d
    const { jobId } = request.params as { jobId: string }
    if (!UUID.test(jobId)) return notFound(reply)
    if (!(await clearRating(d.id, jobId, request.user.id))) return reply.status(404).send({ error: 'revision_not_found' })
    return reply.status(204).send()
  })

  // "Try again with this feedback": a 👎'd revision's one free prompt, built from its tags and note
  app.post('/api/studio/designs/:id/revisions/:jobId/try-again', trialWork, async (request, reply) => {
    const a = await designAccess(request, { need: 'work' })
    if (!a || a === VIEWER) return refused(reply, a)
    const d = a.d
    const { jobId } = request.params as { jobId: string }
    if (!UUID.test(jobId)) return notFound(reply)
    const rev = await findRevision(d.id, jobId)
    if (!rev) return reply.status(404).send({ error: 'revision_not_found' })
    const down = await downRating(jobId, request.user.id)
    if (!down) return reply.status(409).send({ error: 'not_rated_down', code: 'not_rated_down' })
    const text = feedbackText(rev.names, down.tags as RatingTag[], down.note)
    const r = await queuePrompt(d, { text, selectedSlots: null, continue: false, feedbackFor: jobId, senderId: request.user.id }, new Date())
    if (!r.ok) return reply.status(r.status).send(r.body)
    return reply.status(202).send({ jobId: r.jobId })
  })

  // The agent a new design of each kind starts on, when an admin set one (null: the page's own default)
  app.get('/api/studio/defaults', trialAuth, async () => ({ agents: await kindDefaults() }))

  app.get('/api/studio/designs/:id/finalize', trialAuth, async (request, reply) => {
    // Support's quote is an admin's: every line free
    const a = await designAccess(request, { need: 'work', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    const d = a.d
    // The dialog re-quotes as pieces are ticked: the total, free finalizes and first-piece prices are the server's
    const categories = chosenCategories((request.query as { categories?: unknown }).categories, 'query')
    if (categories === undefined) return reply.status(400).send({ error: BAD_CATEGORIES })
    try {
      // LIV-157: free on a self-hosted server
      const admin = config.studioFree || await isVirviAdmin(request.user.id)
      const now = new Date()
      return await quoteFinalize(d, categories, [], admin ? 0 : await giftsFor(request.user.id, d.id, now), undefined,
        { admin, credit: admin ? 0 : await creditFor(request.user.id, d.id, now) })
    } catch (err) {
      if (err instanceof QuoteError) return quoteRefusal(reply, err)
      throw err
    }
  })

  app.post('/api/studio/designs/:id/finalize', authSession, async (request, reply) => {
    const a = await designAccess(request, { need: 'work', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    // Not refused for a paused account: pausing stops new work, never paying for what was made (owner or collaborator)
    const d = a.d
    const b = (request.body ?? {}) as { categories?: unknown; reports?: unknown; method?: unknown }
    if (a.support) {
      // A Virvi admin finalizing for the owner: free, granted at once, the owner's as if they had paid
      const chosen = chosenCategories(b.categories, 'body')
      if (chosen === undefined) return reply.status(400).send({ error: BAD_CATEGORIES })
      try {
        return await createFinalizeCheckout(d, { id: d.ownerId, email: null }, chosen, {}, new Date(), 'card', { byAdminId: request.user.id })
      } catch (err) {
        return checkoutRefusal(reply, err)
      }
    }
    const method = checkoutMethod(b.method)
    if (!method) return reply.status(400).send({ error: "method must be 'card' or 'mana'" })
    // an admin's finalize is granted without Stripe, and MANA doesn't use Stripe, so neither waits on it being set up
    if (method === 'card' && !config.stripeSecretKey && !config.studioFree && !(await isVirviAdmin(request.user.id))) return paymentsOff(reply)
    const categories = chosenCategories(b.categories, 'body')
    if (categories === undefined) return reply.status(400).send({ error: BAD_CATEGORIES })
    const reports: Record<string, string> = {}
    if (b.reports != null) {
      if (typeof b.reports !== 'object' || Array.isArray(b.reports)) return reply.status(400).send({ error: 'reports must map a category to what was wrong' })
      for (const [category, text] of Object.entries(b.reports as Record<string, unknown>)) {
        if (!/^[a-z_]{1,32}$/.test(category) || typeof text !== 'string' || text.trim().length < REPORT_MIN || text.length > REPORT_MAX) {
          return reply.status(400).send({ error: `a report must be ${REPORT_MIN}-${REPORT_MAX} characters` })
        }
        reports[category] = text.trim()
      }
    }
    try {
      return await createFinalizeCheckout(d, { id: request.user.id, email: request.user.email ?? null }, categories, reports, new Date(), method)
    } catch (err) {
      return checkoutRefusal(reply, err)
    }
  })

  // Anyone on the design may ask, a viewer too: reportMistake refuses everyone but the revision's payer (a payer since
  // made a viewer still reports on what they paid for)
  app.post('/api/studio/designs/:id/pieces/:category/revisions/:number/report', trialAuthSession, async (request, reply) => {
    const a = await designAccess(request, { need: 'view' })
    if (!a || a === VIEWER) return refused(reply, a)
    const d = a.d
    if (!config.stripeSecretKey) return paymentsOff(reply)
    const { category, number } = request.params as { category: string; number: string }
    if (!/^[a-z_]{1,32}$/.test(category) || !/^[1-9][0-9]{0,5}$/.test(number)) return reply.status(400).send({ error: 'unknown revision' })
    const text = (request.body as { text?: unknown } | null)?.text
    if (typeof text !== 'string' || text.trim().length < REPORT_MIN || text.length > REPORT_MAX) {
      return reply.status(400).send({ error: `a report must be ${REPORT_MIN}-${REPORT_MAX} characters` })
    }
    try {
      return await reportMistake(d, category, Number(number), text.trim(), new Date(), request.user.id)
    } catch (err) {
      return checkoutRefusal(reply, err)
    }
  })

  /** The piece's paid revision from the route params, or the refusal already sent. */
  async function paidRevision(request: FastifyRequest, reply: FastifyReply, need: Need) {
    const a = await designAccess(request, { need, ...SUPPORT })
    if (!a || a === VIEWER) return void refused(reply, a)
    const d = a.d
    const { category, number } = request.params as { category: string; number: string }
    if (!/^[a-z_]{1,32}$/.test(category) || !/^[1-9][0-9]{0,5}$/.test(number)) return void reply.status(400).send({ error: 'unknown revision' })
    const found = await entitlementFor(d.id, category, Number(number))
    if (!found) return void reply.status(402).send({ error: 'This revision has not been paid for', code: 'not_paid' })
    return { d, ...found }
  }

  // "Download all": every piece's newest ready package in one zip, to anyone on the design. With the route below, the only ways
  // a model file leaves.
  app.get('/api/studio/designs/:id/packages', authSession, async (request, reply) => {
    const a = await designAccess(request, { need: 'view', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    const d = a.d
    const ready = await readyPackages(d.id)
    if (!ready.length) return reply.status(409).send({ error: 'nothing_ready', code: 'nothing_ready' })
    const files: { name: string; data: Buffer }[] = []
    let total = 0
    for (const p of ready) {
      const obj = await getStudioStore().get(p.packageKey)
      if (!obj) return reply.status(404).send({ error: 'package_missing', code: 'package_missing' })
      total += obj.body.length
      if (total > DOWNLOAD_ALL_MAX_BYTES) return reply.status(413).send({ error: 'too_large', code: 'too_large' })
      // Two pieces can share a name; the category keeps their files apart
      const base = slugOf(p.name, p.category)
      const name = files.some((f) => f.name.startsWith(`${base}-r`)) ? `${base}-${p.category.replace(/_/g, '-')}` : base
      files.push({ name: `${name}-r${p.number}.zip`, data: obj.body })
    }
    const zip = storedZip(files)
    return reply
      .type('application/zip')
      .header('Content-Length', zip.length)
      .header('Content-Disposition', `attachment; filename="${slugOf(d.name, 'design')}.zip"`)
      .header('Cache-Control', 'private, no-store')
      .send(zip)
  })

  /** A ready package, streamed as `<piece>-r<n>.zip`. */
  async function sendPackage(reply: FastifyReply, p: { packageKey: string; pieceName: string; category: string; revisionNumber: number }) {
    const obj = await getStudioStore().getStream(p.packageKey)
    if (!obj) return reply.status(404).send({ error: 'package_missing', code: 'package_missing' })
    if (obj.length !== undefined) reply.header('Content-Length', obj.length)
    return reply
      .type('application/zip')
      .header('Content-Disposition', `attachment; filename="${slugOf(p.pieceName, p.category)}-r${p.revisionNumber}.zip"`)
      .header('Cache-Control', 'private, no-store')
      .send(obj.body)
  }

  // The paid revision's package, to anyone on the design
  app.get('/api/studio/designs/:id/pieces/:category/revisions/:number/package', authSession, async (request, reply) => {
    const paid = await paidRevision(request, reply, 'view')
    if (!paid) return reply
    const { e, name } = paid
    if (e.status !== 'ready' || !e.packageKey) return reply.status(409).send({ error: e.status, code: e.status })
    const { number } = request.params as { number: string }
    return sendPackage(reply, { packageKey: e.packageKey, pieceName: name, category: e.category, revisionNumber: Number(number) })
  })

  // "Finalized while you were on it": the packages kept from designs the person has left (pastPackages). Not for
  // trials: they can't be invited, so they never leave a design.
  app.get('/api/studio/past-packages', authSession, async (request) =>
    (await pastPackages(request.user.id)).map(({ entitlementId, designName, category, revisionNumber, finalizedAt }) =>
      ({ entitlementId, designName, category, revisionNumber, finalizedAt })))

  app.get('/api/studio/past-packages/:entitlementId/package', authSession, async (request, reply) => {
    const { entitlementId } = request.params as { entitlementId: string }
    const [p] = UUID.test(entitlementId) ? await pastPackages(request.user.id, entitlementId) : []
    if (!p) return reply.status(404).send({ error: 'not_found' })
    return sendPackage(reply, p)
  })

  app.post('/api/studio/designs/:id/pieces/:category/revisions/:number/package/retry', authSession, async (request, reply) => {
    const paid = await paidRevision(request, reply, 'work')
    if (!paid) return reply
    if (paid.e.status !== 'failed') return reply.status(409).send({ error: 'not_failed', code: 'not_failed' })
    const [jobId] = await queueFinalize(paid.d.id, [paid.e.id], new Date())
    return reply.status(202).send({ jobId })
  })

  // Not behind notPaused: pausing never blocks paying (owner, 2026-11-10)
  app.post('/api/studio/topups', authSession, async (request, reply) => {
    const b = (request.body ?? {}) as { packs?: unknown; method?: unknown }
    const method = checkoutMethod(b.method)
    if (!method) return reply.status(400).send({ error: "method must be 'card' or 'mana'" })
    if (method === 'card' && !config.stripeSecretKey) return paymentsOff(reply)
    const packs = b.packs ?? 1
    if (!Number.isInteger(packs) || (packs as number) < 1 || (packs as number) > MAX_PACKS) {
      return reply.status(400).send({ error: `packs must be 1-${MAX_PACKS}` })
    }
    try {
      return await createTopupCheckout({ id: request.user.id, email: request.user.email ?? null }, packs as number, new Date(), method)
    } catch (err) {
      return checkoutRefusal(reply, err)
    }
  })

  // A payment's state, for the page to poll while a MANA transaction confirms
  app.get('/api/studio/payments/:paymentId', authSession, async (request, reply) => {
    const id = (request.params as { paymentId: string }).paymentId
    const [pay] = UUID.test(id)
      ? await db.select({
        status: studioPayments.status, method: studioPayments.method, expiresAt: studioPayments.expiresAt, manaTxHash: studioPayments.manaTxHash,
      }).from(studioPayments).where(and(eq(studioPayments.id, id), eq(studioPayments.userId, request.user.id)))
      : []
    if (!pay) return reply.status(404).send({ error: 'not_found', code: 'not_found' })
    return pay
  })

  // The customer's page reports the transaction that pays a MANA payment
  app.post('/api/studio/payments/:paymentId/mana-tx', authSession, async (request, reply) => {
    const id = (request.params as { paymentId: string }).paymentId
    if (!UUID.test(id)) return reply.status(404).send({ error: 'not_found', code: 'not_found' })
    const txHash = ((request.body ?? {}) as { txHash?: unknown }).txHash
    if (typeof txHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
      return reply.status(400).send({ error: 'txHash must be a 0x-prefixed 32-byte hex transaction hash' })
    }
    try {
      return await reportManaTx(request.user.id, id, txHash, new Date())
    } catch (err) {
      return checkoutRefusal(reply, err)
    }
  })

  // A refunded mistake report's MANA share, asked back as MANA (the owner sends it by hand). Not behind notPaused:
  // a paused account may still have its money back.
  app.post('/api/studio/mana-refunds', authSession, async (request, reply) => {
    const reportId = ((request.body ?? {}) as { reportId?: unknown }).reportId
    if (typeof reportId !== 'string' || !UUID.test(reportId)) return reply.status(400).send({ error: 'reportId must be a report id' })
    try {
      return reply.status(201).send(await requestManaRefund(request.user.id, reportId, new Date()))
    } catch (err) {
      return checkoutRefusal(reply, err)
    }
  })

  // Files for the agent: the body is the file's bytes, whatever type the browser says (its bytes decide)
  await app.register(async (files) => {
    files.removeAllContentTypeParsers()
    files.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: UPLOAD_LIMITS.modelBytes + 1024 }, (_req, body, done) => done(null, body))
    files.post('/api/studio/designs/:id/uploads', { ...trialWork, bodyLimit: UPLOAD_LIMITS.modelBytes + 1024 }, async (request, reply) => {
      const a = await designAccess(request, { need: 'work' })
      if (!a || a === VIEWER) return refused(reply, a)
      const d = a.d
      const name = (request.query as { name?: unknown }).name
      // A trial's files total TRIAL_UPLOAD_BYTES across all its designs; more takes an account
      if (request.user.trial) {
        const [used] = await db.select({ bytes: sql<number>`coalesce(sum(${studioUploads.size}), 0)::int` }).from(studioUploads)
          .innerJoin(studioDesigns, eq(studioDesigns.id, studioUploads.designId)).where(eq(studioDesigns.ownerId, request.user.id))
        const incoming = Buffer.isBuffer(request.body) ? request.body.length : 0
        if ((used?.bytes ?? 0) + incoming > config.trialUploadBytes) {
          recordTrialBlocked(request.user.id, 'upload_more')
          return reply.status(403).send({ error: 'account_required', action: 'upload_more' })
        }
      }
      try {
        return reply.status(201).send(await addUpload(d, typeof name === 'string' ? name : '', Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0)))
      } catch (err) {
        if (err instanceof UploadError) return reply.status(err.status).send({ error: err.code, code: err.code })
        throw err
      }
    })
  })

  app.get('/api/studio/designs/:id/uploads/:uploadId', trialAuth, async (request, reply) => {
    const a = await designAccess(request, { need: 'view', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    const uploadId = (request.params as { uploadId: string }).uploadId
    const u = UUID.test(uploadId) ? await findUpload(a.d.id, uploadId) : null
    const obj = u ? await getStudioStore().get(uploadKey(u.designId, u.id)) : null
    if (!u || !obj) return reply.status(404).send({ error: 'upload_not_found' })
    return reply.type(u.contentType).header('Cache-Control', 'private, max-age=3600').header('X-Content-Type-Options', 'nosniff').send(obj.body)
  })

  app.delete('/api/studio/designs/:id/uploads/:uploadId', trialAuth, async (request, reply) => {
    const a = await designAccess(request, { need: 'work' })
    if (!a || a === VIEWER) return refused(reply, a)
    const uploadId = (request.params as { uploadId: string }).uploadId
    if (!UUID.test(uploadId) || !(await deleteUpload(a.d.id, uploadId))) return reply.status(404).send({ error: 'upload_not_found' })
    return reply.status(204).send()
  })

  app.post('/api/studio/designs/:id/renders', trialWork, async (request, reply) => {
    const a = await designAccess(request, { need: 'work', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    const d = a.d
    const b = (request.body ?? {}) as { category?: unknown; bodyShape?: unknown; outfit?: unknown; emote?: unknown; mode?: unknown }
    if (d.kind === 'scene') {
      // Inspect for any scene piece; the scale turn for furniture (a building has the walk-through instead)
      if (typeof b.category !== 'string' || !SCENE_CATEGORY.test(b.category)) return reply.status(400).send({ error: 'unknown category' })
      if (b.mode !== 'orbit' && !(b.mode === 'scale' && isFurniture(b.category))) return reply.status(400).send({ error: 'unknown mode' })
      const r = b.mode === 'orbit'
        ? await requestOrbit(d, b.category, 'male', new Date())
        : await requestRender(d, b.category, TOUR_VIEW, new Date())
      return r ?? reply.status(404).send({ error: 'piece_not_found' })
    }
    if (b.mode !== undefined && (b.mode !== 'orbit' || d.kind === 'emote')) return reply.status(400).send({ error: 'unknown mode' })
    const categoryOk = d.kind === 'emote' ? b.category === 'emote' : (WEARABLE_CATEGORIES as readonly string[]).includes(b.category as string)
    if (!categoryOk) return reply.status(400).send({ error: 'unknown category' })
    if (!(BODY_SHAPES as readonly unknown[]).includes(b.bodyShape)) return reply.status(400).send({ error: 'bodyShape must be male or female' })
    if (b.mode === 'orbit') {
      const r = await requestOrbit(d, b.category as string, b.bodyShape as View['bodyShape'], new Date())
      return r ?? reply.status(404).send({ error: 'piece_not_found' })
    }
    if (!(OUTFITS as readonly unknown[]).includes(b.outfit)) return reply.status(400).send({ error: 'unknown outfit' })
    const emote = b.emote ?? null
    if (emote !== null && (d.kind === 'emote' || !(BASE_EMOTES as readonly unknown[]).includes(emote))) {
      return reply.status(400).send({ error: 'unknown emote' })
    }
    const view = { bodyShape: b.bodyShape, outfit: b.outfit, emote } as View
    const r = await requestRender(d, b.category as string, view, new Date())
    if (!r) return reply.status(404).send({ error: 'piece_not_found' })
    return r
  })

  /**
   * The set view a request names (a body or a query): the walk-through for a scene design (it has a building), else an
   * emote view (a base emote for a wearable design, the design's own, null, for an emote) and Finalize's selection.
   */
  const setViewOf = async (d: Design, b: { bodyShape?: unknown; outfit?: unknown; emote?: unknown; angle?: unknown; categories?: unknown }, from: 'body' | 'query') => {
    if (d.kind === 'scene') {
      if (!(await hasBuilding(d.id))) return { ok: false, status: 404, error: 'no_building' } as const
      return { ok: true, view: TOUR_VIEW, categories: null } as const
    }
    if (!(BODY_SHAPES as readonly unknown[]).includes(b.bodyShape)) return { ok: false, status: 400, error: 'bodyShape must be male or female' } as const
    if (!(OUTFITS as readonly unknown[]).includes(b.outfit)) return { ok: false, status: 400, error: 'unknown outfit' } as const
    const emote = (from === 'query' && b.emote === '' ? null : b.emote) ?? null
    if (d.kind === 'emote' ? emote !== null : !(BASE_EMOTES as readonly unknown[]).includes(emote)) return { ok: false, status: 400, error: 'unknown emote' } as const
    // An emote design's play views: the emote from one side (none of a wearable's base emotes have them)
    const angle = (from === 'query' && b.angle === '' ? null : b.angle) ?? null
    if (angle !== null && (d.kind !== 'emote' || !(EMOTE_ANGLES as readonly unknown[]).includes(angle))) return { ok: false, status: 400, error: 'unknown angle' } as const
    // Finalize's selection: only the chosen and finalized pieces are worn
    const categories = chosenCategories(b.categories, from)
    if (categories === undefined) return { ok: false, status: 400, error: BAD_CATEGORIES } as const
    return { ok: true, view: { bodyShape: b.bodyShape, outfit: b.outfit, emote, ...(angle ? { angle } : {}) } as View, categories } as const
  }

  // An emote view with every piece worn, or a scene's walk-through: its frames when ready, else queued now
  app.post('/api/studio/designs/:id/set-renders', trialWork, async (request, reply) => {
    const a = await designAccess(request, { need: 'work', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    const v = await setViewOf(a.d, (request.body ?? {}) as Record<string, unknown>, 'body')
    if (!v.ok) return reply.status(v.status).send({ error: v.error })
    const r = await requestSetRender(a.d, v.view, new Date(), { categories: v.categories })
    if (!r) return reply.status(404).send({ error: 'piece_not_found' })
    return r.status === 'queued' ? { status: 'queued' } : r
  })

  // The same view's frames when it is rendered already, for anyone on the design (a viewer too, LIV-159): it never
  // asks for a render, so nothing is queued or counted
  app.get('/api/studio/designs/:id/set-frames', trialAuth, async (request, reply) => {
    const a = await designAccess(request, { need: 'view', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    const v = await setViewOf(a.d, request.query as Record<string, unknown>, 'query')
    if (!v.ok) return reply.status(v.status).send({ error: v.error })
    const r = await readySetFrames(a.d, v.view, new Date(), v.categories)
    return r ?? reply.status(404).send({ error: 'piece_not_found' })
  })

  /** An emote named in a check or report: a base emote for a wearable design, `own` (or null) for an emote design. */
  const checkedEmote = (d: Design, emote: unknown): string | null =>
    d.kind === 'emote' ? (emote == null || emote === OWN_EMOTE ? OWN_EMOTE : null)
      : emotesFor(d.kind).includes(emote as string) ? emote as string : null

  app.post('/api/studio/designs/:id/emote-checks', trialWork, async (request, reply) => {
    const a = await designAccess(request, { need: 'work', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    const d = a.d
    const b = (request.body ?? {}) as { emote?: unknown; bodyShape?: unknown; state?: unknown; categories?: unknown }
    const emote = checkedEmote(d, b.emote)
    if (!emote) return reply.status(400).send({ error: 'unknown emote' })
    if (!(BODY_SHAPES as readonly unknown[]).includes(b.bodyShape)) return reply.status(400).send({ error: 'bodyShape must be male or female' })
    // Clipping is reported through /clipping, which also queues the fix
    if (b.state !== 'fine') return reply.status(400).send({ error: 'state must be fine' })
    const categories = chosenCategories(b.categories, 'body')
    if (categories === undefined) return reply.status(400).send({ error: BAD_CATEGORIES })
    const { revisions } = await wornRevisions(d.id, categories)
    if (!revisions) return reply.status(404).send({ error: 'piece_not_found' })
    await recordCheck(d.id, revisions, emote, b.bodyShape as string, 'fine')
    return reply.status(204).send()
  })

  // "I see clipping": a free fix in the server's words, for an emote view the person has seen
  app.post('/api/studio/designs/:id/clipping', trialWork, async (request, reply) => {
    const a = await designAccess(request, { need: 'work', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    const d = a.d
    const b = (request.body ?? {}) as { emote?: unknown; bodyShape?: unknown; outfit?: unknown; categories?: unknown }
    const emote = checkedEmote(d, b.emote)
    if (!emote) return reply.status(400).send({ error: 'unknown emote' })
    if (!(BODY_SHAPES as readonly unknown[]).includes(b.bodyShape)) return reply.status(400).send({ error: 'bodyShape must be male or female' })
    if (!(OUTFITS as readonly unknown[]).includes(b.outfit)) return reply.status(400).send({ error: 'unknown outfit' })
    const chosen = chosenCategories(b.categories, 'body')
    if (chosen === undefined) return reply.status(400).send({ error: BAD_CATEGORIES })
    // The view seen was Finalize's selection: the fix looks at the same pieces worn
    const { revisions, categories } = await wornRevisions(d.id, chosen)
    const fix: FixClipping = { emote, bodyShape: b.bodyShape as View['bodyShape'], outfit: b.outfit as View['outfit'], ...(categories ? { categories } : {}) }
    const key = setViewKey(d.kind, { bodyShape: fix.bodyShape, outfit: fix.outfit, emote: d.kind === 'emote' ? null : emote } as View)
    const [seen] = revisions ? await db.select({ id: studioSetRenders.id }).from(studioSetRenders).where(and(
      eq(studioSetRenders.designId, d.id), eq(studioSetRenders.revisions, revisions), eq(studioSetRenders.viewKey, key),
      eq(studioSetRenders.status, 'ready'))) : []
    if (!seen) return reply.status(409).send({ error: 'not_seen', code: 'not_seen' })
    if (await freeFixesLeft(d.id, emote) <= 0) return reply.status(409).send({ error: 'clipping_fix_limit', code: 'clipping_fix_limit' })
    const r = await queuePrompt(d, { text: null, selectedSlots: null, continue: false, fixClipping: fix, byAdminId: a.support ? request.user.id : undefined, senderId: request.user.id }, new Date())
    if (!r.ok) return reply.status(r.status).send(r.body)
    await recordCheck(d.id, revisions, emote, fix.bodyShape, 'clipping')
    return reply.status(202).send({ jobId: r.jobId })
  })

  // Opening Finalize: every emote on both bodies, so the checklist fills while the person looks
  app.post('/api/studio/designs/:id/finalize-renders', work, async (request, reply) => {
    const a = await designAccess(request, { need: 'work', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    const d = a.d
    const categories = chosenCategories((request.body as { categories?: unknown } | null)?.categories, 'body')
    if (categories === undefined) return reply.status(400).send({ error: BAD_CATEGORIES })
    return { queued: await queueFinalizeRenders(d, new Date(), categories) }
  })

  // The emote step for Finalize's selection (`?categories=a,b`): views and checks of the chosen and finalized pieces
  // worn together. Without it, the whole set's, as the design detail has it.
  app.get('/api/studio/designs/:id/set', trialAuth, async (request, reply) => {
    const a = await designAccess(request, { need: 'view', ...SUPPORT })
    if (!a || a === VIEWER) return refused(reply, a)
    const d = a.d
    const categories = chosenCategories((request.query as { categories?: unknown }).categories, 'query')
    if (categories === undefined) return reply.status(400).send({ error: BAD_CATEGORIES })
    return setDetail(d, new Date(), undefined, categories)
  })

  // The owner's choice to show a finalized design on the wall of fame. Not behind notPaused: a paused account may still choose.
  app.put('/api/studio/designs/:id/wall', auth, async (request, reply) => {
    const d = await ownDesign(request)
    if (!d) return notFound(reply)
    const b = (request.body ?? {}) as { shown?: unknown; marketplaceUrl?: unknown }
    if (typeof b.shown !== 'boolean') return reply.status(400).send({ error: 'shown must be true or false' })
    if (b.marketplaceUrl !== undefined && b.marketplaceUrl !== null && typeof b.marketplaceUrl !== 'string') {
      return reply.status(400).send({ error: 'bad_marketplace_url', code: 'bad_marketplace_url' })
    }
    const r = await setWallChoice(d, { shown: b.shown, marketplaceUrl: b.marketplaceUrl }, new Date())
    return r.ok ? r.wall : reply.status(r.status).send({ error: r.code, code: r.code })
  })

  // Public: the studio scene reads it with no sign-in. Names, creators and signed preview frames only.
  app.get('/api/studio/wall', { preHandler: studioOn, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request) => {
    const q = request.query as { limit?: string; offset?: string }
    const int = (v: string | undefined, fallback: number) => (v !== undefined && /^-?\d+$/.test(v) ? Number(v) : fallback)
    const limit = Math.min(24, Math.max(1, int(q.limit, 12)))
    const offset = Math.max(0, int(q.offset, 0))
    return { entries: await listWall({ limit, offset }, new Date()) }
  })

  // The signed token is the authority: no bearer. Every check failing is the same 403. A wildcard, not :token, because
  // tokens pass Fastify's 100-character parameter limit.
  // One view is 36 frames: a page loads hundreds a minute, so frames get their own, higher limit. PNG requests (which
  // may convert) count in their own, lower bucket.
  const wantsPng = (request: FastifyRequest) => (request.query as { fmt?: string } | undefined)?.fmt === 'png'
  const frameLimit = {
    timeWindow: '1 minute',
    max: async (request: FastifyRequest) => (wantsPng(request) ? 600 : 3000),
    keyGenerator: (request: FastifyRequest) => `${request.ip}${wantsPng(request) ? ':png' : ''}`,
  }
  // An emote revision's sound (designs.ts soundUrl), for the website's and the scene's previews. Like a frame, the signed
  // token is the authority, and it reaches only a sound its revision still lists.
  app.get('/api/studio/piece-sounds/*', { preHandler: studioOn, schema: { hide: true }, config: { rateLimit: { timeWindow: '1 minute', max: 300 } } }, async (request, reply) => {
    const s = verifyPieceSound((request.params as { '*': string })['*'], new Date())
    const forbidden = () => reply.status(403).send({ error: 'forbidden' })
    if (!s || !UUID.test(s.jobId) || !UUID.test(s.designId) || !UUID.test(s.revisionId)) return forbidden()
    const [rev] = await db.select({ files: studioRevisions.files, jobId: studioRevisions.jobId, designId: studioPieces.designId, category: studioPieces.category })
      .from(studioRevisions).innerJoin(studioPieces, eq(studioPieces.id, studioRevisions.pieceId)).where(eq(studioRevisions.id, s.revisionId))
    if (!rev || rev.designId !== s.designId || rev.jobId !== s.jobId || soundFile(rev.category, rev.files) !== s.path) return forbidden()
    const obj = await getStudioStore().get(jobFileKey(s.designId, s.jobId, s.path))
    if (!obj) return reply.status(404).send({ error: 'sound_not_found' })
    return reply.type(s.path.endsWith('.mp3') ? 'audio/mpeg' : 'audio/ogg').header('Cache-Control', 'private, max-age=3600').send(obj.body)
  })

  // Untextured clay preview mesh for the browser hybrid editor (LIV-179). Short-lived (15 min), bound to a specific
  // member, re-verifies live design membership + suspension on every request, strips textures/UVs/materials/skins,
  // and writes a leak-trace audit row to studio_preview_mesh_fetches.
  app.get('/api/studio/preview-meshes/*', { preHandler: studioOn, schema: { hide: true }, config: { rateLimit: { timeWindow: '1 minute', max: 60 } } }, async (request, reply) => {
    const m = verifyPreviewMesh((request.params as { '*': string })['*'], new Date())
    const forbidden = () => reply.status(403).send({ error: 'forbidden' })
    if (!m || !UUID.test(m.jobId) || !UUID.test(m.designId) || !UUID.test(m.revisionId) || !UUID.test(m.userId)) return forbidden()
    if (!/^[a-z_]{1,32}$/.test(m.category)) return forbidden()
    await freshSuspensions()
    if (isSuspended(m.userId)) return forbidden()

    const [row] = await db.select({
      files: studioRevisions.files,
      jobId: studioRevisions.jobId,
      designId: studioPieces.designId,
      category: studioPieces.category,
      ownerId: studioDesigns.ownerId,
      kind: studioDesigns.kind,
    }).from(studioRevisions)
      .innerJoin(studioPieces, eq(studioPieces.id, studioRevisions.pieceId))
      .innerJoin(studioDesigns, eq(studioDesigns.id, studioPieces.designId))
      .where(eq(studioRevisions.id, m.revisionId))

    if (!row || row.designId !== m.designId || row.jobId !== m.jobId || row.category !== m.category || row.kind !== 'wearable') {
      return forbidden()
    }
    const allowed = row.ownerId === m.userId || (await designRole(row.designId, m.userId)) !== null || await isVirviAdmin(m.userId)
    if (!allowed) return forbidden()

    const store = getStudioStore()
    const cacheKey = jobFileKey(m.designId, m.jobId, previewMeshPath(m.category, m.bodyShape))
    let clay = (await store.get(cacheKey))?.body
    if (!clay) {
      const srcPath = wearableGlbFile(m.category, row.files, m.bodyShape)
      if (!srcPath) return reply.status(404).send({ error: 'mesh_not_found' })
      const srcObj = await store.get(jobFileKey(m.designId, m.jobId, srcPath))
      if (!srcObj) return reply.status(404).send({ error: 'mesh_not_found' })
      try {
        clay = stripGlbToClayPreview(srcObj.body)
      } catch (err) {
        if (err instanceof PreviewMeshError) return reply.status(422).send({ error: 'invalid_mesh', message: err.message })
        throw err
      }
      await store.put(cacheKey, clay, 'model/gltf-binary').catch(() => {})
    }

    await db.insert(studioPreviewMeshFetches).values({
      designId: m.designId,
      revisionId: m.revisionId,
      category: m.category,
      bodyShape: m.bodyShape,
      userId: m.userId,
      ipAddress: request.ip ?? null,
    })

    return reply
      .type('model/gltf-binary')
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .send(clay)
  })

  app.get('/api/studio/render-frames/*', { preHandler: studioOn, schema: { hide: true }, config: { rateLimit: frameLimit } }, async (request, reply) => {
    const f = verifyRenderFrame((request.params as { '*': string })['*'], new Date())
    const forbidden = () => reply.status(403).send({ error: 'forbidden' })
    if (!f || !UUID.test(f.jobId) || !UUID.test(f.designId) || !UUID.test(f.revisionId)) return forbidden()
    if (!/^[a-z_]+$/.test(f.category) || !/^[a-z0-9-]+$/.test(f.viewKey)) return forbidden()
    const [job] = await db.select({ designId: studioJobs.designId }).from(studioJobs).where(eq(studioJobs.id, f.jobId))
    if (!job || job.designId !== f.designId) return forbidden()
    // An emote view's token names its set render row (the design's, not a piece revision's)
    const [render] = f.category === 'set'
      ? await db.select({ frames: studioSetRenders.frames }).from(studioSetRenders)
        .where(and(eq(studioSetRenders.id, f.revisionId), eq(studioSetRenders.designId, f.designId), eq(studioSetRenders.viewKey, f.viewKey),
          eq(studioSetRenders.jobId, f.jobId), eq(studioSetRenders.status, 'ready')))
      : await db.select({ frames: studioRenders.frames }).from(studioRenders)
        .where(and(eq(studioRenders.revisionId, f.revisionId), eq(studioRenders.viewKey, f.viewKey), eq(studioRenders.jobId, f.jobId), eq(studioRenders.status, 'ready')))
    if (!render || f.frame >= render.frames) return forbidden()
    const store = getStudioStore()
    // ?fmt=png for clients that can't show WebP (Decentraland scenes). Only the encoding changes; the token is still the
    // authority. The first request converts and stores the PNG beside the WebP; later ones read it.
    if (wantsPng(request)) {
      const pngKey = jobFileKey(f.designId, f.jobId, framePngPath(f))
      const stored = await store.get(pngKey)
      let png = stored?.body
      if (!png) {
        const obj = await store.get(jobFileKey(f.designId, f.jobId, framePath(f)))
        if (!obj) return reply.status(404).send({ error: 'frame_not_found' })
        png = await sharp(obj.body, { failOn: 'error', limitInputPixels: 40_000_000 }).png().toBuffer()
        await store.put(pngKey, png, 'image/png').catch((err: unknown) => request.log.warn({ err }, 'studio: could not store a PNG frame'))
      }
      return reply.type('image/png').header('Cache-Control', 'private, max-age=3600').send(png)
    }
    const obj = await store.get(jobFileKey(f.designId, f.jobId, framePath(f)))
    if (!obj) return reply.status(404).send({ error: 'frame_not_found' })
    return reply.type('image/webp').header('Cache-Control', 'private, max-age=3600').send(obj.body)
  })
}
