/**
 * Feature Gate Middleware (flag-based via billing/entitlements.ts, LIV-174).
 *
 * Controls access to premium features based on deployment mode and the user's resolved
 * entitlement feature flags rather than legacy tier rank.
 *
 * - single/scalable mode (no Stripe): all features unlocked — middleware is a no-op
 * - cloud mode (with Stripe): checks `entitlements(userId).features[feature]` and names the
 *   add-on (plus legacy tier) that unlocks the feature in 403 responses.
 *
 * Self-hosters get everything for free. The hosted virvi.io service gates premium
 * features behind subscriptions.
 */

import type { FastifyRequest, FastifyReply } from 'fastify'
import { config } from '../config.js'
import { FEATURE_UNLOCK, type GatedFeature } from '../billing/catalogue.js'
import { entitlements } from '../billing/entitlements.js'

export type { GatedFeature }

/** Tier hierarchy — kept for legacy comparisons; feature gates check flags directly. */
const TIER_RANK: Record<string, number> = {
  free: 0,
  creator: 1,
  pro: 2,
  studio: 3,
  enterprise: 4,
}

/**
 * Create a Fastify preHandler that gates a route behind an entitlement feature flag.
 * When billing is disabled (self-hosted), this is a no-op.
 */
export function requireFeature(feature: GatedFeature) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    // All features unlocked in single/scalable mode (unless Stripe is configured)
    if (config.allFeaturesUnlocked) return

    // Admins always bypass feature gates
    if (request.user.role === 'admin') return

    const ent = await entitlements(request.user.id)
    if (!ent.features[feature]) {
      const unlock = FEATURE_UNLOCK[feature]
      return reply.status(403).send({
        error: 'upgrade_required',
        feature,
        currentTier: ent.tier,
        requiredTier: unlock.legacyTier,
        requiredAddon: unlock.addonKey,
        requiredAddonLabel: unlock.addonLabel,
      })
    }
  }
}

/**
 * Get the tier rank for comparison.
 */
export function getTierRank(tier: string): number {
  return TIER_RANK[tier] ?? 0
}
