/**
 * Stripe Integration — Subscription lifecycle, checkout, portal, webhooks.
 *
 * When STRIPE_SECRET_KEY is not set, all exports are safe no-ops.
 * Self-hosters get everything free — billing only activates in cloud mode.
 */

import { eq } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { subscriptions, users } from '../db/schema.js'
import { config } from '../config.js'
import { isUuid } from '../auth/scene-from.js'

// ---------------------------------------------------------------------------
// Stripe client (lazy-loaded to avoid crash when key is missing)
// ---------------------------------------------------------------------------

let _stripe: any = null
let _override: any = null

/** Tests replace the Stripe client with a fake; null puts the real one back. */
export function setStripe(client: any): void {
  _override = client
}

/**
 * The Stripe API version every request and the webhook destination use: the stripe package's own (it pins one per
 * release). The webhook destination's "API version" in the Stripe dashboard must be this one, or events arrive in
 * other shapes.
 */
export const STRIPE_API_VERSION = '2026-10-28.endive'

/**
 * Stripe Tax Code required on inline `price_data.product_data` when Stripe Managed Payments (MoR) is enabled.
 * `txcd_10103001` = Software as a Service (SaaS) - electronic use; overridable via `STRIPE_TAX_CODE`.
 */
export const STRIPE_SAAS_TAX_CODE = process.env.STRIPE_TAX_CODE || 'txcd_10103001'

export async function getStripe(): Promise<any> {
  if (_override) return _override
  if (!config.stripeSecretKey) {
    throw new Error('Stripe is not configured (STRIPE_SECRET_KEY missing)')
  }
  if (!_stripe) {
    const { default: Stripe } = await import('stripe')
    _stripe = new Stripe(config.stripeSecretKey, { apiVersion: STRIPE_API_VERSION })
  }
  return _stripe
}

// ---------------------------------------------------------------------------
// Tier Definitions
// ---------------------------------------------------------------------------

export type SubscriptionTier = 'free' | 'creator' | 'pro' | 'studio' | 'enterprise'

export interface TierLimits {
  scenes: number
  storageBytes: number
  deploymentsPerMonth: number
  customAssetUploads: number
  hyperfyInstances: number
  streamMinutes: number
  apiKeys: number
  analyticsRetentionDays: number
  /** The analytics heatmap's 3D view and floor heights (LIV-85); free plans get the 2D bird's-eye view. */
  analyticsHeatmap3d: boolean
  recording: boolean
  crossWorldBroadcast: boolean
  customDomain: boolean
  // Design Studio: prompts a day, the hidden daily spend that stops prompts, and designs open (not archived) at once
  studioPromptsPerDay: number
  studioDailyCostCeilingUsd: number
  /** Hidden: the most a plan's included Studio use may cost us in a UTC calendar month. Gifted and bought prompts still run past it. */
  studioMonthlyCostCeilingUsd: number
  studioOpenDesigns: number
}

export const TIER_LIMITS: Record<SubscriptionTier, TierLimits> = {
  free: {
    scenes: Infinity, // no plan limits scenes: the wizard and imports are open to everyone
    storageBytes: 500 * 1024 * 1024, // 500 MB
    deploymentsPerMonth: 0,
    customAssetUploads: 0,
    hyperfyInstances: 1, // one hosted world, so the wizard's Hyperfy option works for everyone
    streamMinutes: 0,
    apiKeys: 0,
    analyticsRetentionDays: 7,
    analyticsHeatmap3d: false,
    recording: false,
    crossWorldBroadcast: false,
    customDomain: false,
    studioPromptsPerDay: 3,
    studioDailyCostCeilingUsd: 6,
    studioMonthlyCostCeilingUsd: 10,
    studioOpenDesigns: 1,
  },
  creator: {
    scenes: Infinity,
    storageBytes: 10 * 1024 * 1024 * 1024, // 10 GB
    deploymentsPerMonth: 10,
    customAssetUploads: 50,
    hyperfyInstances: 1,
    streamMinutes: 1000,
    apiKeys: 1,
    analyticsRetentionDays: 30,
    analyticsHeatmap3d: true,
    recording: false,
    crossWorldBroadcast: false,
    customDomain: false,
    studioPromptsPerDay: 15,
    studioDailyCostCeilingUsd: 30,
    studioMonthlyCostCeilingUsd: 15,
    studioOpenDesigns: Infinity,
  },
  pro: {
    scenes: Infinity,
    storageBytes: 50 * 1024 * 1024 * 1024, // 50 GB
    deploymentsPerMonth: 50,
    customAssetUploads: 500,
    hyperfyInstances: 3,
    streamMinutes: 5000,
    apiKeys: 5,
    analyticsRetentionDays: 90,
    analyticsHeatmap3d: true,
    recording: true,
    crossWorldBroadcast: false,
    customDomain: true,
    studioPromptsPerDay: 40,
    studioDailyCostCeilingUsd: 75,
    studioMonthlyCostCeilingUsd: 40,
    studioOpenDesigns: Infinity,
  },
  studio: {
    scenes: Infinity,
    storageBytes: 500 * 1024 * 1024 * 1024, // 500 GB
    deploymentsPerMonth: Infinity,
    customAssetUploads: Infinity,
    hyperfyInstances: 10,
    streamMinutes: Infinity,
    apiKeys: Infinity,
    analyticsRetentionDays: 365,
    analyticsHeatmap3d: true,
    recording: true,
    crossWorldBroadcast: true,
    customDomain: true,
    studioPromptsPerDay: 100,
    studioDailyCostCeilingUsd: 200,
    studioMonthlyCostCeilingUsd: 120,
    studioOpenDesigns: Infinity,
  },
  enterprise: {
    scenes: Infinity,
    storageBytes: Infinity,
    deploymentsPerMonth: Infinity,
    customAssetUploads: Infinity,
    hyperfyInstances: Infinity,
    streamMinutes: Infinity,
    apiKeys: Infinity,
    analyticsRetentionDays: Infinity,
    analyticsHeatmap3d: true,
    recording: true,
    crossWorldBroadcast: true,
    customDomain: true,
    studioPromptsPerDay: 300,
    studioDailyCostCeilingUsd: 600,
    studioMonthlyCostCeilingUsd: 1000,
    studioOpenDesigns: Infinity,
  },
}

// ---------------------------------------------------------------------------
// Price ID → Tier mapping (configured via env or hardcoded for your Stripe products)
// ---------------------------------------------------------------------------

/** The plans someone can buy in the app, in order. Enterprise is by arrangement (Contact Sales). */
export const PAID_TIERS = ['creator', 'pro', 'studio'] as const
export type PaidTier = typeof PAID_TIERS[number]

/** A plan's Stripe price id, from STRIPE_PRICE_<PLAN>; null when it isn't set, so the plan can't be bought yet. */
export function priceIdFor(tier: PaidTier): string | null {
  return process.env[`STRIPE_PRICE_${tier.toUpperCase()}`]?.trim() || null
}

function tierFromPriceId(priceId: string): SubscriptionTier {
  return PAID_TIERS.find((t) => priceIdFor(t) === priceId) ?? 'free'
}

export type PlanPrice = { amountCents: number; currency: string; interval: string | null }
const PRICE_TTL_MS = 10 * 60_000
let priceCache: { at: number; prices: Map<string, PlanPrice | null> } | null = null

/** What each plan costs, read from Stripe (kept 10 minutes). A plan with no price set, or one Stripe can't read, has none. */
export async function planPrices(now = Date.now()): Promise<Record<PaidTier, PlanPrice | null>> {
  if (!priceCache || now - priceCache.at > PRICE_TTL_MS) {
    const prices = new Map<string, PlanPrice | null>()
    for (const tier of PAID_TIERS) {
      const id = priceIdFor(tier)
      if (!id) continue
      try {
        const p = await (await getStripe()).prices.retrieve(id)
        prices.set(id, typeof p.unit_amount === 'number'
          ? { amountCents: p.unit_amount, currency: p.currency, interval: p.recurring?.interval ?? null }
          : null)
      } catch (err) {
        console.error(`[billing] the ${tier} plan's price couldn't be read from Stripe:`, err instanceof Error ? err.message : err)
        prices.set(id, null)
      }
    }
    priceCache = { at: now, prices }
  }
  const out = {} as Record<PaidTier, PlanPrice | null>
  for (const tier of PAID_TIERS) {
    const id = priceIdFor(tier)
    out[tier] = id ? priceCache.prices.get(id) ?? null : null
  }
  return out
}

/** Tests: forget the prices read from Stripe. */
export function clearPlanPrices() { priceCache = null }

/** A plan's limits as JSON can carry them: unlimited is null (JSON has no Infinity). */
/** The Studio cost ceilings are ours to know: they never go to a page. */
const HIDDEN_LIMITS = new Set<keyof TierLimits>(['studioDailyCostCeilingUsd', 'studioMonthlyCostCeilingUsd'])
export type PublicTierLimits = Record<Exclude<keyof TierLimits, 'studioDailyCostCeilingUsd' | 'studioMonthlyCostCeilingUsd'>, number | boolean | null>

export function limitsForJson(limits: TierLimits): PublicTierLimits {
  return Object.fromEntries(Object.entries(limits)
    .filter(([k]) => !HIDDEN_LIMITS.has(k as keyof TierLimits))
    .map(([k, v]) => [k, v === Infinity ? null : v])) as PublicTierLimits
}

// ---------------------------------------------------------------------------
// Subscription Queries
// ---------------------------------------------------------------------------

/**
 * Get the active subscription for a user. Returns a free-tier stub if none exists.
 */
export async function getSubscription(userId: string) {
  const sub = await db.query.subscriptions.findFirst({
    where: eq(subscriptions.userId, userId),
  })

  if (!sub) {
    return {
      tier: 'free' as SubscriptionTier,
      status: 'active' as const,
      limits: TIER_LIMITS.free,
    }
  }

  // Complimentary grants (no Stripe subscription) expire cleanly at currentPeriodEnd.
  if (!sub.stripeSubscriptionId && sub.currentPeriodEnd && sub.currentPeriodEnd.getTime() <= Date.now()) {
    return {
      ...sub,
      tier: 'free' as SubscriptionTier,
      status: 'canceled' as const,
      limits: TIER_LIMITS.free,
    }
  }

  const safeTier = Object.hasOwn(TIER_LIMITS, sub.tier) ? (sub.tier as SubscriptionTier) : 'free'
  return {
    ...sub,
    tier: safeTier,
    limits: TIER_LIMITS[safeTier],
  }
}

/**
 * Get tier limits for a given tier name.
 */
export function getTierLimits(tier: string): TierLimits {
  return Object.hasOwn(TIER_LIMITS, tier) ? TIER_LIMITS[tier as SubscriptionTier] : TIER_LIMITS.free
}

// ---------------------------------------------------------------------------
// Stripe Checkout
// ---------------------------------------------------------------------------

/** The user's Stripe customer, created (with their subscription record) the first time they pay for anything. */
export async function ensureCustomer(userId: string, email: string | null | undefined): Promise<string> {
  const stripe = await getStripe()
  const sub = await db.query.subscriptions.findFirst({
    where: eq(subscriptions.userId, userId),
  })
  if (sub?.stripeCustomerId) {
    // Verify the stored customer still exists in the active Stripe account/mode (e.g. test->live migration or deleted customer).
    if (typeof stripe.customers?.retrieve !== 'function') {
      return sub.stripeCustomerId
    }
    try {
      const existing = await stripe.customers.retrieve(sub.stripeCustomerId)
      if (!existing?.deleted) return sub.stripeCustomerId
    } catch (err: any) {
      const code = err?.code || err?.raw?.code
      const msg = typeof err?.message === 'string' ? err.message : ''
      if (code !== 'resource_missing' && !msg.includes('No such customer')) {
        throw err
      }
      console.warn(`[billing] stored Stripe customer ${sub.stripeCustomerId} is missing in current Stripe mode; creating a fresh customer`)
    }
  }

  const customer = await stripe.customers.create({
    email: email || undefined,
    metadata: { vlm_user_id: userId },
  })
  if (!sub) {
    await db.insert(subscriptions).values({
      userId,
      stripeCustomerId: customer.id,
      tier: 'free',
      status: 'active',
    })
  } else {
    await db
      .update(subscriptions)
      .set({ stripeCustomerId: customer.id })
      .where(eq(subscriptions.id, sub.id))
  }
  return customer.id
}

/**
 * Create a Stripe Checkout session for upgrading to a paid tier.
 */
export async function createCheckoutSession(options: {
  userId: string
  email: string
  priceId: string
  successUrl: string
  cancelUrl: string
}): Promise<{ url: string }> {
  const stripe = await getStripe()
  const customerId = await ensureCustomer(options.userId, options.email)

  const session = await stripe.checkout.sessions.create({
    customer: customerId,
    mode: 'subscription',
    line_items: [{ price: options.priceId, quantity: 1 }],
    success_url: options.successUrl,
    cancel_url: options.cancelUrl,
    metadata: { vlm_user_id: options.userId },
  })

  return { url: session.url }
}

/**
 * Create a Stripe Customer Portal session for managing subscriptions.
 */
export async function createPortalSession(options: {
  userId: string
  returnUrl: string
}): Promise<{ url: string }> {
  const stripe = await getStripe()

  const sub = await db.query.subscriptions.findFirst({
    where: eq(subscriptions.userId, options.userId),
  })

  if (!sub?.stripeCustomerId) {
    throw new Error('No Stripe customer found — user has no billing history')
  }

  const session = await stripe.billingPortal.sessions.create({
    customer: sub.stripeCustomerId,
    return_url: options.returnUrl,
  })

  return { url: session.url }
}

// ---------------------------------------------------------------------------
// Webhook Event Handlers
// ---------------------------------------------------------------------------

/**
 * Process a Stripe webhook event. Called from the billing webhook route.
 */
export async function handleWebhookEvent(event: any): Promise<void> {
  // Design Studio one-time payments (src/studio/payments.ts); imported here to keep the two modules acyclic at load
  const { handleStudioSession } = await import('../studio/payments.js')
  if (await handleStudioSession(event)) return
  // BEAT payments (src/beats/payments.ts): sessions tagged metadata kind 'beat'; each handler ignores the other's
  const { handleBeatSession } = await import('../beats/payments.js')
  if (await handleBeatSession(event)) return
  // Split contract deployments (src/contracts/payments.ts): sessions tagged metadata kind 'contract_split'
  const { handleContractSplitSession } = await import('../contracts/payments.js')
  if (await handleContractSplitSession(event)) return

  switch (event.type) {
    case 'checkout.session.completed': {
      const session = event.data.object
      if (session?.mode === 'subscription') {
        const userId = session.metadata?.vlm_user_id
        const subId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id
        const custId = typeof session.customer === 'string' ? session.customer : session.customer?.id
        if (isUuid(userId) && typeof subId === 'string' && subId && typeof custId === 'string' && custId) {
          await activateSubscription(userId, subId, custId)
        }
      }
      break
    }

    case 'customer.subscription.updated': {
      const sub = event.data.object
      await updateSubscription(sub)
      break
    }

    case 'customer.subscription.deleted': {
      const sub = event.data.object
      await cancelSubscription(sub.id)
      break
    }

    case 'invoice.payment_failed': {
      const subId = invoiceSubscription(event.data.object)
      if (subId) await markPaymentFailed(subId)
      break
    }

    case 'invoice.paid': {
      const subId = invoiceSubscription(event.data.object)
      if (subId) await markPaymentSucceeded(subId)
      break
    }
  }
}

// ---------------------------------------------------------------------------
// Internal subscription lifecycle
// ---------------------------------------------------------------------------

/** The subscription an invoice bills, or null for one that isn't a subscription's (since 2025-03-31.basil it's under parent). */
function invoiceSubscription(invoice: any): string | null {
  const sub = invoice?.parent?.subscription_details?.subscription
  return typeof sub === 'string' ? sub : sub?.id ?? null
}

/** A subscription's plan and billing period, from its first item (since 2025-03-31.basil the period is per item). */
function planOf(stripeSub: any): { priceId: string; tier: SubscriptionTier; currentPeriodStart: Date | null; currentPeriodEnd: Date | null } {
  const item = stripeSub.items?.data?.[0]
  const priceId = item?.price?.id || ''
  const at = (s: unknown) => (typeof s === 'number' ? new Date(s * 1000) : null)
  return { priceId, tier: tierFromPriceId(priceId), currentPeriodStart: at(item?.current_period_start), currentPeriodEnd: at(item?.current_period_end) }
}

async function activateSubscription(
  userId: string,
  stripeSubscriptionId: string,
  stripeCustomerId: string,
): Promise<void> {
  const stripe = await getStripe()
  const stripeSub = await stripe.subscriptions.retrieve(stripeSubscriptionId)
  const plan = planOf(stripeSub)

  await db
    .update(subscriptions)
    .set({
      stripeSubscriptionId,
      stripeCustomerId,
      stripePriceId: plan.priceId,
      tier: plan.tier,
      status: 'active',
      currentPeriodStart: plan.currentPeriodStart,
      currentPeriodEnd: plan.currentPeriodEnd,
      cancelAtPeriodEnd: stripeSub.cancel_at_period_end,
      updatedAt: new Date(),
    })
    .where(eq(subscriptions.userId, userId))
}

async function updateSubscription(stripeSub: any): Promise<void> {
  const plan = planOf(stripeSub)

  await db
    .update(subscriptions)
    .set({
      stripePriceId: plan.priceId,
      tier: plan.tier,
      status: stripeSub.status,
      currentPeriodStart: plan.currentPeriodStart,
      currentPeriodEnd: plan.currentPeriodEnd,
      cancelAtPeriodEnd: stripeSub.cancel_at_period_end,
      updatedAt: new Date(),
    })
    .where(eq(subscriptions.stripeSubscriptionId, stripeSub.id))
}

async function cancelSubscription(stripeSubscriptionId: string): Promise<void> {
  await db
    .update(subscriptions)
    .set({
      tier: 'free',
      status: 'canceled',
      cancelAtPeriodEnd: false,
      updatedAt: new Date(),
    })
    .where(eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId))
}

async function markPaymentFailed(stripeSubscriptionId: string): Promise<void> {
  await db
    .update(subscriptions)
    .set({ status: 'past_due', updatedAt: new Date() })
    .where(eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId))
}

async function markPaymentSucceeded(stripeSubscriptionId: string): Promise<void> {
  await db
    .update(subscriptions)
    .set({ status: 'active', updatedAt: new Date() })
    .where(eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId))
}
