import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { db } from '../src/db/connection.js'
import { subscriptions } from '../src/db/schema.js'
import { config } from '../src/config.js'
import {
  ALL_GATED_FEATURES,
  ALL_TIERS,
  BUNDLES,
  FEATURE_UNLOCK,
  type GatedFeature,
  type SubscriptionTier,
  type TierLimits,
} from '../src/billing/catalogue.js'
import { computeEntitlements, entitlements, featuresForTier, limitsForTier } from '../src/billing/entitlements.js'
import { getSubscription, getTierLimits, TIER_LIMITS } from '../src/integrations/stripe.js'
import { requireFeature } from '../src/middleware/feature-gate.js'
import { resetDb } from './helpers/db.js'
import { createUser } from './helpers/factories.js'

const MB = 1024 * 1024
const GB = 1024 * MB

/** Golden snapshot of the original 5 tiers before LIV-174: every limit must stay byte-for-byte identical. */
const EXPECTED_LEGACY_LIMITS: Record<SubscriptionTier, TierLimits> = {
  free: {
    scenes: Infinity,
    storageBytes: 500 * MB,
    deploymentsPerMonth: 0,
    customAssetUploads: 0,
    hyperfyInstances: 1,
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
    storageBytes: 10 * GB,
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
    storageBytes: 50 * GB,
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
    storageBytes: 500 * GB,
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

const EXPECTED_LEGACY_FEATURES: Record<SubscriptionTier, Record<GatedFeature, boolean>> = {
  free: {
    streaming: false,
    deployment: true,
    cross_world_broadcast: false,
    analytics_export: false,
    custom_domain: false,
    api_keys: false,
    recording: false,
    hud_editing: false,
  },
  creator: {
    streaming: true,
    deployment: true,
    cross_world_broadcast: false,
    analytics_export: false,
    custom_domain: false,
    api_keys: true,
    recording: false,
    hud_editing: true,
  },
  pro: {
    streaming: true,
    deployment: true,
    cross_world_broadcast: false,
    analytics_export: true,
    custom_domain: true,
    api_keys: true,
    recording: true,
    hud_editing: true,
  },
  studio: {
    streaming: true,
    deployment: true,
    cross_world_broadcast: true,
    analytics_export: true,
    custom_domain: true,
    api_keys: true,
    recording: true,
    hud_editing: true,
  },
  enterprise: {
    streaming: true,
    deployment: true,
    cross_world_broadcast: true,
    analytics_export: true,
    custom_domain: true,
    api_keys: true,
    recording: true,
    hud_editing: true,
  },
}

describe('billing catalogue, entitlements, and flag-based feature gates (LIV-174)', () => {
  const prevUnlocked = config.allFeaturesUnlocked

  beforeEach(async () => {
    await resetDb()
  })

  afterEach(() => {
    ;(config as any).allFeaturesUnlocked = prevUnlocked
  })

  it('preserves exact 1:1 limit and feature parity across all five legacy tiers', () => {
    for (const tier of ALL_TIERS) {
      expect(limitsForTier(tier)).toEqual(EXPECTED_LEGACY_LIMITS[tier])
      expect(TIER_LIMITS[tier]).toEqual(EXPECTED_LEGACY_LIMITS[tier])
      expect(getTierLimits(tier)).toEqual(EXPECTED_LEGACY_LIMITS[tier])
      expect(featuresForTier(tier)).toEqual(EXPECTED_LEGACY_FEATURES[tier])
    }
    // Unknown tiers safely fall back to Free
    expect(limitsForTier('nonexistent')).toEqual(EXPECTED_LEGACY_LIMITS.free)
    expect(featuresForTier('nonexistent')).toEqual(EXPECTED_LEGACY_FEATURES.free)
  })

  it('composes modular base + add-ons × quantity and bundle presets accurately', () => {
    const streamer = computeEntitlements({ tier: 'creator', items: BUNDLES.streamer.items })
    expect(streamer.features.streaming).toBe(true)
    expect(streamer.features.api_keys).toBe(true)
    expect(streamer.features.recording).toBe(false)
    expect(streamer.limits.streamMinutes).toBe(1200)
    expect(streamer.limits.storageBytes).toBe(10 * GB)

    // Stacking multiple quantities of add-ons regardless of order
    const stacked = computeEntitlements({
      tier: 'pro',
      items: [
        { key: 'addon_extra_worlds', quantity: 2 },
        { key: 'addon_streaming', quantity: 3 },
        { key: 'addon_pro_features', quantity: 1 },
        { key: 'base', quantity: 1 },
      ],
    })
    expect(stacked.limits.hyperfyInstances).toBe(1 + 2 * 2)
    expect(stacked.limits.streamMinutes).toBe(1200 * 3)
    expect(stacked.limits.storageBytes).toBe(10 * GB + 2 * 25 * GB + 40 * GB)
    expect(stacked.limits.analyticsRetentionDays).toBe(90)
    expect(stacked.features.streaming).toBe(true)
    expect(stacked.features.recording).toBe(true)
    expect(stacked.features.custom_domain).toBe(true)
    expect(stacked.features.cross_world_broadcast).toBe(false)
  })

  it('resolves DB entitlements for missing, active, and expired complimentary subscriptions identically to getSubscription', async () => {
    const freeUser = await createUser()
    expect((await entitlements(freeUser.id)).limits).toEqual(EXPECTED_LEGACY_LIMITS.free)
    expect((await getSubscription(freeUser.id)).limits).toEqual(EXPECTED_LEGACY_LIMITS.free)

    const proUser = await createUser()
    await db.insert(subscriptions).values({
      userId: proUser.id,
      tier: 'pro',
      status: 'active',
      stripeSubscriptionId: 'sub_pro_1',
    })
    const proEnt = await entitlements(proUser.id)
    const proSub = await getSubscription(proUser.id)
    expect(proEnt.tier).toBe('pro')
    expect(proEnt.limits).toEqual(EXPECTED_LEGACY_LIMITS.pro)
    expect(proSub.limits).toEqual(proEnt.limits)
    expect(proSub.features).toEqual(EXPECTED_LEGACY_FEATURES.pro)

    // Expired complimentary grant (no stripeSubscriptionId) reverts to free
    const expiredComp = await createUser()
    await db.insert(subscriptions).values({
      userId: expiredComp.id,
      tier: 'studio',
      status: 'active',
      stripeSubscriptionId: null,
      currentPeriodEnd: new Date(Date.now() - 60_000),
    })
    const expEnt = await entitlements(expiredComp.id)
    expect(expEnt.tier).toBe('free')
    expect(expEnt.status).toBe('canceled')
    expect(expEnt.limits).toEqual(EXPECTED_LEGACY_LIMITS.free)
    expect(expEnt.features).toEqual(EXPECTED_LEGACY_FEATURES.free)
  })

  it('gates routes by entitlement feature flag and names the unlocking add-on in 403 responses', async () => {
    ;(config as any).allFeaturesUnlocked = false

    const freeUser = await createUser()
    const creatorUser = await createUser()
    await db.insert(subscriptions).values({
      userId: creatorUser.id,
      tier: 'creator',
      status: 'active',
      stripeSubscriptionId: 'sub_creator_1',
    })

    const runGate = async (feature: GatedFeature, user: { id: string; role?: string }) => {
      let status = 200
      let payload: any = null
      const reply = {
        status(code: number) {
          status = code
          return this
        },
        send(body: any) {
          payload = body
          return this
        },
      }
      await requireFeature(feature)({ user } as any, reply as any)
      return { status, payload }
    }

    // Free user gets 403 naming both the add-on and legacy tier for every gated feature except deployment
    for (const feature of ALL_GATED_FEATURES) {
      const res = await runGate(feature, { id: freeUser.id, role: 'user' })
      if (feature === 'deployment') {
        expect(res.status).toBe(200)
      } else {
        expect(res.status).toBe(403)
        expect(res.payload).toEqual({
          error: 'upgrade_required',
          feature,
          currentTier: 'free',
          requiredTier: FEATURE_UNLOCK[feature].legacyTier,
          requiredAddon: FEATURE_UNLOCK[feature].addonKey,
          requiredAddonLabel: FEATURE_UNLOCK[feature].addonLabel,
        })
      }
    }

    // Creator passes streaming & api_keys, still blocked on recording (needs Pro Features)
    expect((await runGate('streaming', { id: creatorUser.id, role: 'user' })).status).toBe(200)
    expect((await runGate('api_keys', { id: creatorUser.id, role: 'user' })).status).toBe(200)
    const recRes = await runGate('recording', { id: creatorUser.id, role: 'user' })
    expect(recRes.status).toBe(403)
    expect(recRes.payload.requiredAddon).toBe('addon_pro_features')
    expect(recRes.payload.requiredAddonLabel).toBe('Pro Features')

    // Admins always bypass
    expect((await runGate('cross_world_broadcast', { id: freeUser.id, role: 'admin' })).status).toBe(200)

    // Self-hosted mode unlocks everything
    ;(config as any).allFeaturesUnlocked = true
    expect((await runGate('cross_world_broadcast', { id: freeUser.id, role: 'user' })).status).toBe(200)
  })
})
