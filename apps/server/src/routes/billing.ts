/**
 * Billing Routes — Stripe subscription management.
 *
 * POST /api/billing/checkout     — Create Stripe Checkout session for upgrade
 * POST /api/billing/portal       — Create Stripe Customer Portal session
 * GET  /api/billing/plans        — Each plan's limits, price and whether it can be bought
 * GET  /api/billing/subscription — Get current subscription + tier limits
 * GET  /api/billing/usage        — Get current usage vs limits
 * POST /api/billing/webhook      — Stripe webhook (not JWT-authenticated)
 */

import { FastifyInstance } from 'fastify'
import { and, eq, gte, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { scenes, streamingServers, streamingSessions } from '../db/schema.js'
import { liveScene } from '../scenes/live.js'
import { authenticate } from '../middleware/auth.js'
import { config } from '../config.js'
import { storageUsedBytes } from '../media/quota.js'
import { verifyWebhookEvent } from '../billing/webhook-verify.js'
import {
  BUNDLES,
  MODULAR_CATALOGUE,
  cataloguePriceId,
  resolveBundleItems,
} from '../billing/catalogue.js'
import { computeEntitlements, limitsForTier } from '../billing/entitlements.js'
import { recordJobFailure } from '../errors/record.js'
import {
  cataloguePrices,
  createCheckoutSession,
  createPortalSession,
  handleWebhookEvent,
  getSubscription,
  limitsForJson,
  PAID_TIERS,
  planPrices,
  previewSubscriptionItemsChange,
  priceIdFor,
  updateSubscriptionItems,
  type PaidTier,
} from '../integrations/stripe.js'

const MAX_ITEM_QUANTITY = 20

/** Validates a modular items payload and resolves each entry's Stripe price id. */
function parseModularItems(raw: unknown): {
  ok: true
  items: Array<{ key: string; priceId: string; quantity: number }>
} | {
  ok: false
  status: number
  error: string
  code?: string
} {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 20) {
    return { ok: false, status: 400, error: 'items must be a non-empty list of catalogue entries' }
  }
  const merged = new Map<string, number>()
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') {
      return { ok: false, status: 400, error: 'Each item must specify key and quantity' }
    }
    const key = (entry as { key?: unknown }).key
    const qty = (entry as { quantity?: unknown }).quantity
    if (typeof key !== 'string' || !Object.hasOwn(MODULAR_CATALOGUE, key)) {
      return { ok: false, status: 400, error: `Unknown catalogue item: ${String(key)}` }
    }
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > MAX_ITEM_QUANTITY) {
      return { ok: false, status: 400, error: `quantity for ${key} must be an integer between 1 and ${MAX_ITEM_QUANTITY}` }
    }
    merged.set(key, Math.min(MAX_ITEM_QUANTITY, (merged.get(key) ?? 0) + qty))
  }
  if (!merged.has('base')) {
    return { ok: false, status: 400, error: 'Modular subscriptions must include the base plan.' }
  }
  if ((merged.get('base') ?? 1) !== 1) {
    return { ok: false, status: 400, error: 'base quantity must be 1' }
  }
  const resolved: Array<{ key: string; priceId: string; quantity: number }> = []
  for (const [key, quantity] of merged) {
    const priceId = cataloguePriceId(key)
    if (!priceId) {
      return {
        ok: false,
        status: 503,
        error: 'This plan can’t be bought yet. Please try again later.',
        code: 'plan_unavailable',
      }
    }
    resolved.push({ key, priceId, quantity })
  }
  return { ok: true, items: resolved }
}

/** Where Stripe sends people back to: Settings, where Billing & Usage is. */
const settingsUrl = () => `${config.webAppUrl.replace(/\/$/, '')}/settings`

export default async function billingRoutes(app: FastifyInstance) {
  const requireInteractiveAccount = async (request: { user?: { kind?: string; trial?: boolean; guest?: boolean; via?: string; viaApiKey?: boolean; readOnlyKey?: boolean } }, reply: any) => {
    const u = request.user
    if (!u || u.kind !== 'account' || u.trial || u.guest || u.via || u.viaApiKey || u.readOnlyKey) {
      return reply.status(403).send({ error: 'account_required', message: 'Sign in with a Virvi account session to manage billing.' })
    }
  }

  // ── Create Checkout Session ───────────────────────────────────────────
  // By plan name: the price is the server's (STRIPE_PRICE_<PLAN>), never the page's. Stripe sends people back to
  // Settings, the page they started from.
  app.post(
    '/api/billing/checkout',
    { preHandler: [authenticate, requireInteractiveAccount], config: { rateLimit: { max: 15, timeWindow: '1 minute' } } },
    async (request, reply) => {
      if (!config.billingEnabled) {
        return reply.status(403).send({ error: 'Billing is not enabled on this instance' })
      }
      const body = (request.body ?? {}) as { tier?: unknown; bundle?: unknown; items?: unknown }
      // A second checkout would start a second subscription, billed alongside the first: plan changes go through the
      // Stripe portal or the in-app Customize endpoint, which swaps items on the one subscription
      const current = await getSubscription(request.user.id)
      if (current.tier !== 'free' && 'stripeSubscriptionId' in current && current.stripeSubscriptionId && current.status !== 'canceled') {
        return reply.status(409).send({ error: 'You already have a plan. Use Manage subscription to switch plans.', code: 'already_subscribed' })
      }

      // Modular checkout: either a named bundle preset or an explicit list of catalogue items (LIV-175)
      if (body.bundle !== undefined || body.items !== undefined) {
        let rawItems: unknown = body.items
        if (body.bundle !== undefined) {
          if (typeof body.bundle !== 'string') {
            return reply.status(400).send({ error: 'bundle must be a bundle key' })
          }
          const resolved = resolveBundleItems(body.bundle)
          if (!resolved) {
            return reply.status(400).send({ error: `Unknown bundle: ${body.bundle}` })
          }
          rawItems = resolved
        }
        const parsed = parseModularItems(rawItems)
        if (!parsed.ok) {
          return reply.status(parsed.status).send({ error: parsed.error, ...(parsed.code ? { code: parsed.code } : {}) })
        }
        const result = await createCheckoutSession({
          userId: request.user.id,
          email: request.user.email || '',
          lineItems: parsed.items.map((i) => ({ price: i.priceId, quantity: i.quantity })),
          successUrl: `${settingsUrl()}?billing=success`,
          cancelUrl: `${settingsUrl()}?billing=canceled`,
        })
        return reply.header('Cache-Control', 'private, no-store').send(result)
      }

      // Legacy single-tier checkout
      const tier = body.tier
      if (typeof tier !== 'string' || !(PAID_TIERS as readonly string[]).includes(tier)) {
        return reply.status(400).send({ error: `tier must be ${PAID_TIERS.join(', ')}` })
      }
      const priceId = priceIdFor(tier as PaidTier)
      if (!priceId) {
        return reply.status(503).send({ error: 'This plan can’t be bought yet. Please try again later.', code: 'plan_unavailable' })
      }
      const result = await createCheckoutSession({
        userId: request.user.id,
        email: request.user.email || '',
        priceId,
        successUrl: `${settingsUrl()}?billing=success`,
        cancelUrl: `${settingsUrl()}?billing=canceled`,
      })
      return reply.header('Cache-Control', 'private, no-store').send(result)
    },
  )

  // ── Create Portal Session ─────────────────────────────────────────────
  app.post(
    '/api/billing/portal',
    { preHandler: [authenticate, requireInteractiveAccount], config: { rateLimit: { max: 15, timeWindow: '1 minute' } } },
    async (request, reply) => {
      if (!config.billingEnabled) {
        return reply.status(403).send({ error: 'Billing is not enabled on this instance' })
      }
      const result = await createPortalSession({ userId: request.user.id, returnUrl: settingsUrl() })
      return reply.header('Cache-Control', 'private, no-store').send(result)
    },
  )

  // ── Plans ─────────────────────────────────────────────────────────────
  // What each plan gives (the limits the server enforces) and costs (from Stripe), so the page can't drift from them.
  // `available`: it can be bought here (its price is set). Unlimited limits are null.
  app.get(
    '/api/billing/plans',
    { preHandler: [authenticate] },
    async (_request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      if (!config.billingEnabled) return { billingEnabled: false, plans: [] }
      const prices = await planPrices()
      return {
        billingEnabled: true,
        plans: (['free', ...PAID_TIERS, 'enterprise'] as const).map((tier) => ({
          tier,
          limits: limitsForJson(limitsForTier(tier)),
          price: tier === 'free' || tier === 'enterprise' ? null : prices[tier],
          available: tier === 'free' || tier === 'enterprise' || !!priceIdFor(tier),
        })),
      }
    },
  )

  // ── Modular Catalogue (LIV-175) ───────────────────────────────────────
  app.get(
    '/api/billing/catalogue',
    { preHandler: [authenticate] },
    async (_request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      if (!config.billingEnabled) {
        return { billingEnabled: false, modularEnabled: false, base: null, addons: [], bundles: [] }
      }
      const prices = await cataloguePrices()
      const baseEntry = MODULAR_CATALOGUE.base
      const baseAvailable = !!cataloguePriceId('base')
      const base = {
        key: baseEntry.key,
        label: baseEntry.label,
        limits: limitsForJson(computeEntitlements({ items: [{ key: 'base', quantity: 1 }] }).limits),
        features: computeEntitlements({ items: [{ key: 'base', quantity: 1 }] }).features,
        price: prices.base ?? null,
        available: baseAvailable,
      }
      const addons = Object.values(MODULAR_CATALOGUE)
        .filter((e) => e.kind === 'addon')
        .map((entry) => ({
          key: entry.key,
          label: entry.label,
          limits: Object.fromEntries(
            Object.entries(entry.limits)
              .filter(([k]) => !k.includes('CostCeiling'))
              .map(([k, v]) => [k, v === Infinity ? null : v]),
          ),
          features: entry.features,
          price: prices[entry.key] ?? null,
          available: !!cataloguePriceId(entry.key),
        }))
      const bundles = Object.values(BUNDLES).map((bundle) => {
        const ent = computeEntitlements({ items: bundle.items })
        const available = bundle.items.every((i) => !!cataloguePriceId(i.key))
        const unitPrices = bundle.items.map((i) => prices[i.key])
        const allPriced = unitPrices.every((p) => p !== null && p !== undefined)
        const price = allPriced && unitPrices.length > 0
          ? {
              amountCents: bundle.items.reduce((sum, i, idx) => sum + (unitPrices[idx]!.amountCents * i.quantity), 0),
              currency: unitPrices[0]!.currency,
              interval: unitPrices[0]!.interval,
            }
          : null
        return {
          key: bundle.key,
          label: bundle.label,
          items: bundle.items,
          limits: limitsForJson(ent.limits),
          features: ent.features,
          price,
          available,
        }
      })
      return {
        billingEnabled: true,
        modularEnabled: baseAvailable,
        base,
        addons,
        bundles,
      }
    },
  )

  // ── Preview & Apply Modular Subscription Item Changes (LIV-175) ───────
  app.post(
    '/api/billing/subscription/preview',
    { preHandler: [authenticate, requireInteractiveAccount], config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      if (!config.billingEnabled) {
        return reply.status(403).send({ error: 'Billing is not enabled on this instance' })
      }
      const body = (request.body ?? {}) as { items?: unknown }
      const parsed = parseModularItems(body.items)
      if (!parsed.ok) {
        return reply.status(parsed.status).send({ error: parsed.error, ...(parsed.code ? { code: parsed.code } : {}) })
      }
      try {
        const preview = await previewSubscriptionItemsChange(request.user.id, parsed.items)
        const nextEnt = computeEntitlements({ items: parsed.items.map((i) => ({ key: i.key, quantity: i.quantity })) })
        return reply.header('Cache-Control', 'private, no-store').send({
          preview,
          resultingLimits: limitsForJson(nextEnt.limits),
          resultingFeatures: nextEnt.features,
        })
      } catch (err: any) {
        const code = typeof err?.statusCode === 'number' ? err.statusCode : 500
        return reply.status(code).send({ error: err?.message || 'Could not preview subscription change', ...(err?.code ? { code: err.code } : {}) })
      }
    },
  )

  app.post(
    '/api/billing/subscription/items',
    { preHandler: [authenticate, requireInteractiveAccount], config: { rateLimit: { max: 15, timeWindow: '1 minute' } } },
    async (request, reply) => {
      if (!config.billingEnabled) {
        return reply.status(403).send({ error: 'Billing is not enabled on this instance' })
      }
      const body = (request.body ?? {}) as { items?: unknown; prorationDate?: unknown }
      const parsed = parseModularItems(body.items)
      if (!parsed.ok) {
        return reply.status(parsed.status).send({ error: parsed.error, ...(parsed.code ? { code: parsed.code } : {}) })
      }
      const prorationDate = typeof body.prorationDate === 'number' && Number.isInteger(body.prorationDate) ? body.prorationDate : undefined
      try {
        await updateSubscriptionItems(request.user.id, parsed.items, prorationDate)
        const sub = await getSubscription(request.user.id)
        return reply.header('Cache-Control', 'private, no-store').send({ ...sub, limits: limitsForJson(sub.limits) })
      } catch (err: any) {
        const code = typeof err?.statusCode === 'number' ? err.statusCode : 500
        return reply.status(code).send({ error: err?.message || 'Could not update subscription', ...(err?.code ? { code: err.code } : {}) })
      }
    },
  )

  // ── Get Subscription ──────────────────────────────────────────────────
  app.get(
    '/api/billing/subscription',
    { preHandler: [authenticate] },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      if (!config.billingEnabled) {
        return reply.send({
          tier: 'studio', // self-hosted gets everything
          status: 'active',
          billingEnabled: false,
          limits: null,
        })
      }

      const sub = await getSubscription(request.user.id)
      return reply.send({ ...sub, limits: limitsForJson(sub.limits) })
    },
  )

  // ── Get Usage ─────────────────────────────────────────────────────────
  app.get(
    '/api/billing/usage',
    { preHandler: [authenticate] },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      const sub = await getSubscription(request.user.id)

      // Count scenes
      const [sceneCount] = await db
        .select({ count: sql<number>`count(*)` })
        .from(scenes)
        .where(and(eq(scenes.ownerId, request.user.id), liveScene()))

      // Storage used: the same total the upload quota checks (Images & Video, 3D Models uploads, thumbnails)
      const storageBytes = await storageUsedBytes(request.user.id)

      // Streaming minutes this billing period, on the caller's own streaming servers. A Date goes in through gte(), not
      // a raw sql fragment: the driver refuses a Date there (that threw a 500 for every paid plan)
      let streamMinutes = 0
      if (sub.tier !== 'free') {
        const periodStart = (sub as { currentPeriodStart?: Date | null }).currentPeriodStart ?? new Date(0)
        const [streamSum] = await db
          .select({ total: sql<number>`coalesce(sum(${streamingSessions.durationSeconds}), 0)` })
          .from(streamingSessions)
          .innerJoin(streamingServers, eq(streamingServers.id, streamingSessions.serverId))
          .where(and(eq(streamingServers.ownerId, request.user.id), gte(streamingSessions.startedAt, periodStart)))

        streamMinutes = Math.ceil(Number(streamSum.total) / 60)
      }

      return reply.send({
        tier: sub.tier,
        usage: {
          scenes: Number(sceneCount.count),
          storageBytes,
          streamMinutes,
        },
        limits: limitsForJson(sub.limits),
      })
    },
  )

  // ── Stripe Webhook ────────────────────────────────────────────────────
  // NOT authenticated via JWT — uses Stripe signature verification
  app.post('/api/billing/webhook', {
    handler: async (request, reply) => {
      if (!config.billingEnabled || !config.stripeSecretKey) {
        return reply.status(404).send({ error: 'Billing not enabled' })
      }

      const verified = await verifyWebhookEvent(
        (request as any).rawBody,
        request.headers['stripe-signature'] as string | undefined,
        {
          secret: config.stripeWebhookSecret,
          stripeKey: config.stripeSecretKey,
          mode: config.mode,
          nodeEnv: process.env.NODE_ENV,
        },
      )
      if (!verified.ok) {
        request.log.warn({ status: verified.status }, verified.error)
        return reply.status(verified.status).send({ error: verified.error })
      }
      const event = verified.event as any

      try {
        await handleWebhookEvent(event)
      } catch (err) {
        recordJobFailure(`payment_webhook ${String(event?.type ?? 'unknown').slice(0, 60)}`, err)
        return reply.status(500).send({ error: 'Webhook processing failed' })
      }

      return reply.send({ received: true })
    },
  })
}
