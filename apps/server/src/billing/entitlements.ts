/**
 * Billing Entitlements — Resolves a user's effective limits and feature flags from the catalogue
 * (LIV-174, step 2 of LIV-172).
 *
 * Today every subscription carries a single `tier`; `computeEntitlements` resolves it through
 * `LEGACY_TIER_CATALOGUE` with 1:1 parity to the legacy `TIER_LIMITS` + `FEATURE_TIERS` tables.
 * Once Step 3 (`LIV-175`) populates `subscription_items`, passing `items` stacks base + add-ons ×
 * quantity through the exact same function.
 */

import { eq } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { subscriptionItems, subscriptions } from '../db/schema.js'
import {
  ALL_GATED_FEATURES,
  FREE_FEATURES,
  FREE_LIMITS,
  LEGACY_TIER_CATALOGUE,
  catalogueEntry,
  normalizeTier,
  type FeatureFlags,
  type SubscriptionTier,
  type TierLimits,
} from './catalogue.js'

export interface EntitlementItem {
  key: string
  quantity: number
}

export interface UserEntitlements {
  tier: SubscriptionTier
  status: string
  limits: TierLimits
  features: FeatureFlags
  items: EntitlementItem[]
}

const ADDITIVE_NUMERIC_KEYS: ReadonlyArray<keyof TierLimits> = [
  'scenes',
  'storageBytes',
  'deploymentsPerMonth',
  'customAssetUploads',
  'hyperfyInstances',
  'streamMinutes',
  'apiKeys',
  'studioPromptsPerDay',
  'studioDailyCostCeilingUsd',
  'studioMonthlyCostCeilingUsd',
  'studioOpenDesigns',
]

const MAX_NUMERIC_KEYS: ReadonlyArray<keyof TierLimits> = [
  'analyticsRetentionDays',
]

const BOOLEAN_LIMIT_KEYS: ReadonlyArray<keyof TierLimits> = [
  'analyticsHeatmap3d',
  'recording',
  'crossWorldBroadcast',
  'customDomain',
]

function addNum(base: number, inc: number, qty: number): number {
  if (base === Infinity || inc === Infinity) return Infinity
  return base + inc * qty
}

/**
 * Pure entitlement resolver:
 * - When `items` is empty, resolves the legacy tier entry (`tier:<tier>`).
 * - When `items` is non-empty, applies any `'replace'` entry (base/tier) first, then stacks all
 *   `'increment'` add-on entries × `quantity`.
 */
export function computeEntitlements(input: {
  tier?: string | null
  status?: string
  items?: readonly EntitlementItem[]
}): UserEntitlements {
  const tier = normalizeTier(input.tier)
  const status = input.status ?? 'active'
  const rawItems = input.items?.filter((i) => Number.isFinite(i.quantity) && i.quantity > 0) ?? []

  if (rawItems.length === 0) {
    const entry = LEGACY_TIER_CATALOGUE[tier]
    return {
      tier,
      status,
      limits: { ...FREE_LIMITS, ...entry.limits },
      features: { ...FREE_FEATURES, ...entry.features },
      items: [{ key: entry.key, quantity: 1 }],
    }
  }

  const limits: TierLimits = { ...FREE_LIMITS }
  const features: FeatureFlags = { ...FREE_FEATURES }

  // Apply baseline ('replace') entries first, then additive ('increment') add-ons
  const ordered = [...rawItems].sort((a, b) => {
    const ea = catalogueEntry(a.key)
    const eb = catalogueEntry(b.key)
    const ra = ea?.mode === 'replace' ? 0 : 1
    const rb = eb?.mode === 'replace' ? 0 : 1
    return ra - rb
  })

  for (const item of ordered) {
    const entry = catalogueEntry(item.key)
    if (!entry) continue
    const qty = Math.max(1, Math.floor(item.quantity))

    if (entry.mode === 'replace') {
      Object.assign(limits, entry.limits)
      for (const f of ALL_GATED_FEATURES) {
        if (entry.features[f] !== undefined) features[f] = Boolean(entry.features[f])
      }
      continue
    }

    for (const k of ADDITIVE_NUMERIC_KEYS) {
      const inc = entry.limits[k]
      if (typeof inc === 'number') {
        ;(limits as unknown as Record<string, number>)[k] = addNum(limits[k] as number, inc, qty)
      }
    }
    for (const k of MAX_NUMERIC_KEYS) {
      const val = entry.limits[k]
      if (typeof val === 'number') {
        ;(limits as unknown as Record<string, number>)[k] = Math.max(limits[k] as number, val)
      }
    }
    for (const k of BOOLEAN_LIMIT_KEYS) {
      if (entry.limits[k] === true) {
        ;(limits as unknown as Record<string, boolean>)[k] = true
      }
    }
    for (const f of ALL_GATED_FEATURES) {
      if (entry.features[f] === true) features[f] = true
    }
  }

  return {
    tier,
    status,
    limits,
    features,
    items: rawItems.map((i) => ({ key: i.key, quantity: Math.max(1, Math.floor(i.quantity)) })),
  }
}

/** Pure helper returning limits for a named tier (falls back to Free for unknown tiers). */
export function limitsForTier(tier: string | null | undefined): TierLimits {
  return computeEntitlements({ tier }).limits
}

/** Pure helper returning feature flags for a named tier (falls back to Free for unknown tiers). */
export function featuresForTier(tier: string | null | undefined): FeatureFlags {
  return computeEntitlements({ tier }).features
}

/**
 * Resolve a user's active entitlements from the database.
 * Reads `subscription_items` when present (modular plans, LIV-175), falling back to the legacy
 * `tier` column otherwise. Handles missing subscriptions and expired complimentary grants.
 */
export async function entitlements(userId: string): Promise<UserEntitlements> {
  const sub = await db.query.subscriptions.findFirst({
    where: eq(subscriptions.userId, userId),
  })

  if (!sub) {
    return computeEntitlements({ tier: 'free', status: 'active' })
  }

  // Complimentary grants (no Stripe subscription) expire cleanly at currentPeriodEnd.
  if (!sub.stripeSubscriptionId && sub.currentPeriodEnd && sub.currentPeriodEnd.getTime() <= Date.now()) {
    return computeEntitlements({ tier: 'free', status: 'canceled' })
  }

  if (sub.status === 'canceled') {
    return computeEntitlements({ tier: 'free', status: 'canceled' })
  }

  const rows = await db
    .select({ key: subscriptionItems.catalogueKey, quantity: subscriptionItems.quantity })
    .from(subscriptionItems)
    .where(eq(subscriptionItems.subscriptionId, sub.id))

  return computeEntitlements({
    tier: sub.tier,
    status: sub.status,
    items: rows.length > 0 ? rows : undefined,
  })
}
