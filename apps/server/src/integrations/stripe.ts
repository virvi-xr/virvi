/**
 * Stripe Integration — Subscription lifecycle, checkout, portal, webhooks.
 *
 * When STRIPE_SECRET_KEY is not set, all exports are safe no-ops.
 * Self-hosters get everything free — billing only activates in cloud mode.
 */

import { eq } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { subscriptionItems, subscriptions, users } from '../db/schema.js'
import { config } from '../config.js'
import { isUuid } from '../auth/scene-from.js'
import {
  ALL_TIERS,
  MODULAR_CATALOGUE,
  catalogueKeyForPriceId,
  cataloguePriceId,
  inferTierFromCatalogueItems,
  normalizeTier,
  type SubscriptionTier,
  type TierLimits,
} from '../billing/catalogue.js'
import { computeEntitlements, limitsForTier, type EntitlementItem } from '../billing/entitlements.js'

export type { SubscriptionTier, TierLimits }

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
// Tier Definitions (sourced from billing/catalogue.ts via entitlements)
// ---------------------------------------------------------------------------

export const TIER_LIMITS: Record<SubscriptionTier, TierLimits> = Object.fromEntries(
  ALL_TIERS.map((tier) => [tier, limitsForTier(tier)]),
) as Record<SubscriptionTier, TierLimits>

// ---------------------------------------------------------------------------
// Price ID → Tier mapping (configured via env or hardcoded for your Stripe products)
// ---------------------------------------------------------------------------

/** The plans someone can buy in the app, in order. Enterprise is by arrangement (Contact Sales). */
export const PAID_TIERS = ['creator', 'pro', 'studio'] as const
export type PaidTier = typeof PAID_TIERS[number]

/** A plan's Stripe price id, from STRIPE_PRICE_<PLAN>; null when it isn't set, so the plan can't be bought yet. */
export function priceIdFor(tier: PaidTier): string | null {
  return cataloguePriceId(`tier:${tier}`)
}

function tierFromPriceId(priceId: string): SubscriptionTier {
  return PAID_TIERS.find((t) => priceIdFor(t) === priceId) ?? 'free'
}

export type PlanPrice = { amountCents: number; currency: string; interval: string | null }
const PRICE_TTL_MS = 10 * 60_000
let priceCache: { at: number; prices: Map<string, PlanPrice | null> } | null = null
let modularPriceCache: { at: number; prices: Map<string, PlanPrice | null> } | null = null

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

/** What each modular catalogue entry (base + add-ons) costs, read from Stripe (kept 10 minutes). */
export async function cataloguePrices(now = Date.now()): Promise<Record<string, PlanPrice | null>> {
  const keys = Object.keys(MODULAR_CATALOGUE)
  if (!modularPriceCache || now - modularPriceCache.at > PRICE_TTL_MS) {
    const prices = new Map<string, PlanPrice | null>()
    for (const key of keys) {
      const id = cataloguePriceId(key)
      if (!id) continue
      try {
        const p = await (await getStripe()).prices.retrieve(id)
        prices.set(id, typeof p.unit_amount === 'number'
          ? { amountCents: p.unit_amount, currency: p.currency, interval: p.recurring?.interval ?? null }
          : null)
      } catch (err) {
        console.error(`[billing] catalogue price ${key} couldn't be read from Stripe:`, err instanceof Error ? err.message : err)
        prices.set(id, null)
      }
    }
    modularPriceCache = { at: now, prices }
  }
  const out: Record<string, PlanPrice | null> = {}
  for (const key of keys) {
    const id = cataloguePriceId(key)
    out[key] = id ? modularPriceCache.prices.get(id) ?? null : null
  }
  return out
}

/** Tests: forget the prices read from Stripe. */
export function clearPlanPrices() {
  priceCache = null
  modularPriceCache = null
}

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
 * Includes modular `items` (from `subscription_items`) alongside resolved `limits` and `features`.
 */
export async function getSubscription(userId: string) {
  const sub = await db.query.subscriptions.findFirst({
    where: eq(subscriptions.userId, userId),
  })

  if (!sub) {
    const ent = computeEntitlements({ tier: 'free', status: 'active' })
    return {
      tier: ent.tier,
      status: 'active' as const,
      limits: ent.limits,
      features: ent.features,
      items: [] as EntitlementItem[],
    }
  }

  // Complimentary grants (no Stripe subscription) expire cleanly at currentPeriodEnd.
  if (!sub.stripeSubscriptionId && sub.currentPeriodEnd && sub.currentPeriodEnd.getTime() <= Date.now()) {
    const ent = computeEntitlements({ tier: 'free', status: 'canceled' })
    return {
      ...sub,
      tier: ent.tier,
      status: 'canceled' as const,
      limits: ent.limits,
      features: ent.features,
      items: [] as EntitlementItem[],
    }
  }

  const rows = sub.status === 'canceled'
    ? []
    : await db
        .select({ key: subscriptionItems.catalogueKey, quantity: subscriptionItems.quantity })
        .from(subscriptionItems)
        .where(eq(subscriptionItems.subscriptionId, sub.id))

  const safeTier = sub.status === 'canceled' ? 'free' : normalizeTier(sub.tier)
  const ent = computeEntitlements({
    tier: safeTier,
    status: sub.status,
    items: rows.length > 0 ? rows : undefined,
  })
  return {
    ...sub,
    tier: safeTier,
    limits: ent.limits,
    features: ent.features,
    items: rows,
  }
}

/**
 * Get tier limits for a given tier name.
 */
export function getTierLimits(tier: string): TierLimits {
  return limitsForTier(tier)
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
 * Create a Stripe Checkout session for upgrading to a paid tier or modular bundle/add-on mix.
 */
export async function createCheckoutSession(options: {
  userId: string
  email: string
  priceId?: string
  lineItems?: Array<{ price: string; quantity: number }>
  successUrl: string
  cancelUrl: string
}): Promise<{ url: string }> {
  const stripe = await getStripe()
  const customerId = await ensureCustomer(options.userId, options.email)
  const line_items = options.lineItems?.length
    ? options.lineItems
    : options.priceId
      ? [{ price: options.priceId, quantity: 1 }]
      : []
  if (line_items.length === 0) throw new Error('At least one checkout line item is required')

  const session = await stripe.checkout.sessions.create({
    customer: customerId,
    mode: 'subscription',
    line_items,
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
  // Asset Marketplace purchases (src/library/marketplace.ts): sessions tagged metadata kind 'marketplace_asset'
  const { handleMarketplaceCheckoutSession } = await import('../library/marketplace.js')
  if (await handleMarketplaceCheckoutSession(event)) return
  // Self-serve Ad Campaign purchases (src/ads/campaigns.ts): sessions tagged metadata kind 'ad_campaign'
  const { handleAdCampaignCheckoutSession } = await import('../ads/campaigns.js')
  if (await handleAdCampaignCheckoutSession(event)) return
  // Virvi City building leases & renewals (src/city/buildings.ts): sessions tagged 'city_lease' or 'city_lease_renewal'
  const { handleCityLeaseCheckoutSession } = await import('../city/buildings.js')
  if (await handleCityLeaseCheckoutSession(event)) return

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

    case 'account.updated': {
      const { syncConnectAccountFromStripeEvent } = await import('../payouts/service.js')
      await syncConnectAccountFromStripeEvent(event.data.object)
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

type SyncedItem = {
  stripeItemId: string | null
  stripePriceId: string
  catalogueKey: string
  quantity: number
}

/**
 * Inspects every item on a Stripe subscription (no longer only item 0) to extract `subscription_items`,
 * infer the display `tier`, and compute the billing period bounds (since 2025-03-31.basil period is per item).
 */
function planOf(stripeSub: any): {
  priceId: string
  tier: SubscriptionTier
  currentPeriodStart: Date | null
  currentPeriodEnd: Date | null
  items: SyncedItem[]
} {
  const rawItems: any[] = Array.isArray(stripeSub?.items?.data) ? stripeSub.items.data : []
  const at = (s: unknown) => (typeof s === 'number' ? new Date(s * 1000) : null)

  let startMs: number | null = null
  let endMs: number | null = null
  const synced: SyncedItem[] = []

  for (const item of rawItems) {
    const pid = item?.price?.id || ''
    const qty = typeof item?.quantity === 'number' && item.quantity > 0 ? Math.floor(item.quantity) : 1
    if (typeof item?.current_period_start === 'number') {
      startMs = startMs === null ? item.current_period_start : Math.min(startMs, item.current_period_start)
    }
    if (typeof item?.current_period_end === 'number') {
      endMs = endMs === null ? item.current_period_end : Math.max(endMs, item.current_period_end)
    }
    const key = catalogueKeyForPriceId(pid)
    if (key) {
      synced.push({
        stripeItemId: typeof item?.id === 'string' ? item.id : null,
        stripePriceId: pid,
        catalogueKey: key,
        quantity: qty,
      })
    }
  }

  const firstPriceId = rawItems[0]?.price?.id || ''
  const inferredTier = synced.length > 0
    ? inferTierFromCatalogueItems(synced.map((s) => ({ key: s.catalogueKey, quantity: s.quantity })))
    : tierFromPriceId(firstPriceId)

  return {
    priceId: firstPriceId,
    tier: inferredTier,
    currentPeriodStart: at(startMs),
    currentPeriodEnd: at(endMs),
    items: synced,
  }
}

async function syncSubscriptionItems(subscriptionRowId: string, synced: SyncedItem[]): Promise<void> {
  await db.delete(subscriptionItems).where(eq(subscriptionItems.subscriptionId, subscriptionRowId))
  if (synced.length === 0) return
  const now = new Date()
  await db.insert(subscriptionItems).values(
    synced.map((item) => ({
      subscriptionId: subscriptionRowId,
      stripeItemId: item.stripeItemId,
      stripePriceId: item.stripePriceId,
      catalogueKey: item.catalogueKey,
      quantity: item.quantity,
      createdAt: now,
      updatedAt: now,
    })),
  )
}

async function activateSubscription(
  userId: string,
  stripeSubscriptionId: string,
  stripeCustomerId: string,
): Promise<void> {
  const stripe = await getStripe()
  const stripeSub = await stripe.subscriptions.retrieve(stripeSubscriptionId)
  const plan = planOf(stripeSub)

  const [updated] = await db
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
    .returning({ id: subscriptions.id })

  if (updated) {
    await syncSubscriptionItems(updated.id, plan.items)
  }
}

async function updateSubscription(stripeSub: any): Promise<void> {
  const plan = planOf(stripeSub)

  const [updated] = await db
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
    .returning({ id: subscriptions.id })

  if (updated) {
    await syncSubscriptionItems(updated.id, stripeSub.status === 'canceled' ? [] : plan.items)
  }
}

async function cancelSubscription(stripeSubscriptionId: string): Promise<void> {
  const [updated] = await db
    .update(subscriptions)
    .set({
      tier: 'free',
      status: 'canceled',
      cancelAtPeriodEnd: false,
      updatedAt: new Date(),
    })
    .where(eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId))
    .returning({ id: subscriptions.id })

  if (updated) {
    await syncSubscriptionItems(updated.id, [])
  }
}

/**
 * Builds the Stripe `items` patch array to transition an existing Stripe subscription's items to
 * `desired` catalogue items (`{ key, quantity }`). Removed items get `{ id, deleted: true }`.
 */
function buildStripeItemsPatch(
  currentStripeItems: any[],
  desired: Array<{ key: string; priceId: string; quantity: number }>,
): Array<{ id?: string; price?: string; quantity?: number; deleted?: boolean }> {
  const byPrice = new Map<string, any>()
  for (const item of currentStripeItems) {
    if (item?.price?.id && item?.id) byPrice.set(item.price.id, item)
  }

  const patch: Array<{ id?: string; price?: string; quantity?: number; deleted?: boolean }> = []
  const keptIds = new Set<string>()

  for (const d of desired) {
    const existing = byPrice.get(d.priceId)
    if (existing) {
      keptIds.add(existing.id)
      if ((existing.quantity ?? 1) !== d.quantity) {
        patch.push({ id: existing.id, price: d.priceId, quantity: d.quantity })
      }
    } else {
      patch.push({ price: d.priceId, quantity: d.quantity })
    }
  }

  for (const item of currentStripeItems) {
    if (item?.id && !keptIds.has(item.id)) {
      patch.push({ id: item.id, deleted: true })
    }
  }

  return patch
}

export interface ProrationPreview {
  amountDueCents: number
  subtotalCents: number
  currency: string
  prorationDate: number
  lines: Array<{ description: string; amountCents: number; proration: boolean }>
}

/**
 * Preview the exact Stripe proration invoice for changing an active subscription's modular items
 * before the customer confirms (LIV-175).
 */
export async function previewSubscriptionItemsChange(
  userId: string,
  desired: Array<{ key: string; priceId: string; quantity: number }>,
): Promise<ProrationPreview> {
  const sub = await db.query.subscriptions.findFirst({ where: eq(subscriptions.userId, userId) })
  if (!sub?.stripeSubscriptionId || !sub.stripeCustomerId || sub.status === 'canceled') {
    throw Object.assign(new Error('No active Stripe subscription to modify.'), { statusCode: 409, code: 'no_active_subscription' })
  }
  const stripe = await getStripe()
  const stripeSub = await stripe.subscriptions.retrieve(sub.stripeSubscriptionId)
  const patch = buildStripeItemsPatch(stripeSub.items?.data ?? [], desired)
  const prorationDate = Math.floor(Date.now() / 1000)

  const preview = await stripe.invoices.createPreview({
    customer: sub.stripeCustomerId,
    subscription: sub.stripeSubscriptionId,
    subscription_details: {
      items: patch,
      proration_behavior: 'create_prorations',
      proration_date: prorationDate,
    },
  })

  const lines = (preview?.lines?.data ?? []).map((l: any) => ({
    description: String(l?.description ?? ''),
    amountCents: Number(l?.amount ?? 0),
    proration: Boolean(l?.proration ?? l?.parent?.subscription_item_details?.proration ?? false),
  }))

  return {
    amountDueCents: Number(preview?.amount_due ?? 0),
    subtotalCents: Number(preview?.subtotal ?? 0),
    currency: String(preview?.currency ?? 'usd'),
    prorationDate,
    lines,
  }
}

/**
 * Update an active Stripe subscription's modular items in-place with proration and sync
 * `subscription_items` immediately so new entitlements take effect right away (LIV-175).
 */
export async function updateSubscriptionItems(
  userId: string,
  desired: Array<{ key: string; priceId: string; quantity: number }>,
  prorationDate?: number,
): Promise<void> {
  const sub = await db.query.subscriptions.findFirst({ where: eq(subscriptions.userId, userId) })
  if (!sub?.stripeSubscriptionId || sub.status === 'canceled') {
    throw Object.assign(new Error('No active Stripe subscription to modify.'), { statusCode: 409, code: 'no_active_subscription' })
  }
  const stripe = await getStripe()
  const stripeSub = await stripe.subscriptions.retrieve(sub.stripeSubscriptionId)
  const patch = buildStripeItemsPatch(stripeSub.items?.data ?? [], desired)
  if (patch.length === 0) return

  const updatedStripeSub = await stripe.subscriptions.update(sub.stripeSubscriptionId, {
    items: patch,
    proration_behavior: 'create_prorations',
    ...(typeof prorationDate === 'number' ? { proration_date: prorationDate } : {}),
  })

  await updateSubscription(updatedStripeSub)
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
