/**
 * Billing Catalogue — Single source of truth for plan tiers, modular base/add-on entries,
 * bundles, and feature-unlock mappings (LIV-174, step 2 of LIV-172).
 *
 * Today's five fixed tiers (`free`, `creator`, `pro`, `studio`, `enterprise`) are expressed as
 * catalogue entries so existing users and routes see zero visible change while every limit and
 * feature gate moves onto the modular entitlements engine.
 */

export type SubscriptionTier = 'free' | 'creator' | 'pro' | 'studio' | 'enterprise'

export const ALL_TIERS: readonly SubscriptionTier[] = ['free', 'creator', 'pro', 'studio', 'enterprise']

export type GatedFeature =
  | 'streaming'
  | 'deployment'
  | 'cross_world_broadcast'
  | 'analytics_export'
  | 'custom_domain'
  | 'api_keys'
  | 'recording'
  | 'hud_editing'

export const ALL_GATED_FEATURES: readonly GatedFeature[] = [
  'streaming',
  'deployment',
  'cross_world_broadcast',
  'analytics_export',
  'custom_domain',
  'api_keys',
  'recording',
  'hud_editing',
]

export type FeatureFlags = Record<GatedFeature, boolean>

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

export type CatalogueEntryKind = 'tier' | 'base' | 'addon'

export interface CatalogueEntry {
  key: string
  kind: CatalogueEntryKind
  label: string
  /** Env var holding the Stripe price id for this item, or null if not sold directly via Stripe. */
  priceEnvVar: string | null
  /** `'replace'` sets a full baseline (tiers/base plan); `'increment'` adds × quantity on top. */
  mode: 'replace' | 'increment'
  limits: Partial<TierLimits>
  features: Partial<FeatureFlags>
}

export interface BundlePreset {
  key: string
  label: string
  items: ReadonlyArray<{ key: string; quantity: number }>
}

const MB = 1024 * 1024
const GB = 1024 * MB

export const FREE_LIMITS: TierLimits = {
  scenes: Infinity, // no plan limits scenes: the wizard and imports are open to everyone
  storageBytes: 500 * MB,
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
}

export const FREE_FEATURES: FeatureFlags = {
  streaming: false,
  deployment: true, // the wizard (including Hyperfy worlds) is open to everyone
  cross_world_broadcast: false,
  analytics_export: false,
  custom_domain: false,
  api_keys: false,
  recording: false,
  hud_editing: false,
}

/**
 * Legacy fixed tiers expressed as catalogue entries. Exact 1:1 parity with the original
 * `TIER_LIMITS` and `FEATURE_TIERS` tables.
 */
export const LEGACY_TIER_CATALOGUE: Record<SubscriptionTier, CatalogueEntry> = {
  free: {
    key: 'tier:free',
    kind: 'tier',
    label: 'Free',
    priceEnvVar: null,
    mode: 'replace',
    limits: { ...FREE_LIMITS },
    features: { ...FREE_FEATURES },
  },
  creator: {
    key: 'tier:creator',
    kind: 'tier',
    label: 'Creator',
    priceEnvVar: 'STRIPE_PRICE_CREATOR',
    mode: 'replace',
    limits: {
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
    features: {
      streaming: true,
      deployment: true,
      cross_world_broadcast: false,
      analytics_export: false,
      custom_domain: false,
      api_keys: true,
      recording: false,
      hud_editing: true,
    },
  },
  pro: {
    key: 'tier:pro',
    kind: 'tier',
    label: 'Pro',
    priceEnvVar: 'STRIPE_PRICE_PRO',
    mode: 'replace',
    limits: {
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
    features: {
      streaming: true,
      deployment: true,
      cross_world_broadcast: false,
      analytics_export: true,
      custom_domain: true,
      api_keys: true,
      recording: true,
      hud_editing: true,
    },
  },
  studio: {
    key: 'tier:studio',
    kind: 'tier',
    label: 'Studio',
    priceEnvVar: 'STRIPE_PRICE_STUDIO',
    mode: 'replace',
    limits: {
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
    features: {
      streaming: true,
      deployment: true,
      cross_world_broadcast: true,
      analytics_export: true,
      custom_domain: true,
      api_keys: true,
      recording: true,
      hud_editing: true,
    },
  },
  enterprise: {
    key: 'tier:enterprise',
    kind: 'tier',
    label: 'Enterprise',
    priceEnvVar: null,
    mode: 'replace',
    limits: {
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
    features: {
      streaming: true,
      deployment: true,
      cross_world_broadcast: true,
      analytics_export: true,
      custom_domain: true,
      api_keys: true,
      recording: true,
      hud_editing: true,
    },
  },
}

/**
 * Modular base plan and add-ons (LIV-172 / LIV-174). Stripe prices are read from env vars once
 * enabled in Step 3 (`LIV-175`); until then they are registered in the catalogue so feature gates
 * and entitlement composition already speak the modular vocabulary.
 */
export const MODULAR_CATALOGUE: Record<string, CatalogueEntry> = {
  base: {
    key: 'base',
    kind: 'base',
    label: 'Virvi Base',
    priceEnvVar: 'STRIPE_PRICE_BASE',
    mode: 'replace',
    limits: {
      ...FREE_LIMITS,
      storageBytes: 10 * GB,
      deploymentsPerMonth: 10,
      customAssetUploads: 50,
      apiKeys: 1,
      analyticsRetentionDays: 30,
      analyticsHeatmap3d: true,
      studioPromptsPerDay: 10,
      studioDailyCostCeilingUsd: 20,
      studioMonthlyCostCeilingUsd: 15,
      studioOpenDesigns: Infinity,
    },
    features: {
      ...FREE_FEATURES,
      api_keys: true,
      hud_editing: true,
    },
  },
  addon_streaming: {
    key: 'addon_streaming',
    kind: 'addon',
    label: 'Streaming',
    priceEnvVar: 'STRIPE_PRICE_ADDON_STREAMING',
    mode: 'increment',
    limits: {
      streamMinutes: 1200, // 20 hours/mo per unit
    },
    features: {
      streaming: true,
    },
  },
  addon_studio_prompts: {
    key: 'addon_studio_prompts',
    kind: 'addon',
    label: 'Design Studio Prompts',
    priceEnvVar: 'STRIPE_PRICE_ADDON_STUDIO_PROMPTS',
    mode: 'increment',
    limits: {
      studioPromptsPerDay: 15,
      studioDailyCostCeilingUsd: 30,
      studioMonthlyCostCeilingUsd: 25,
      studioOpenDesigns: Infinity,
    },
    features: {},
  },
  addon_extra_worlds: {
    key: 'addon_extra_worlds',
    kind: 'addon',
    label: 'Extra Hosted Worlds',
    priceEnvVar: 'STRIPE_PRICE_ADDON_EXTRA_WORLDS',
    mode: 'increment',
    limits: {
      hyperfyInstances: 2,
      storageBytes: 25 * GB,
    },
    features: {},
  },
  addon_pro_features: {
    key: 'addon_pro_features',
    kind: 'addon',
    label: 'Pro Features',
    priceEnvVar: 'STRIPE_PRICE_ADDON_PRO_FEATURES',
    mode: 'increment',
    limits: {
      storageBytes: 40 * GB,
      deploymentsPerMonth: 40,
      customAssetUploads: 450,
      apiKeys: 4,
      analyticsRetentionDays: 90,
      analyticsHeatmap3d: true,
      recording: true,
      customDomain: true,
    },
    features: {
      analytics_export: true,
      custom_domain: true,
      recording: true,
      api_keys: true,
      hud_editing: true,
    },
  },
  addon_cross_world_broadcast: {
    key: 'addon_cross_world_broadcast',
    kind: 'addon',
    label: 'Cross-World Broadcast',
    priceEnvVar: 'STRIPE_PRICE_ADDON_BROADCAST',
    mode: 'increment',
    limits: {
      crossWorldBroadcast: true,
    },
    features: {
      cross_world_broadcast: true,
      streaming: true,
    },
  },
}

/** Ready-made presets of modular catalogue entries. */
export const BUNDLES: Record<string, BundlePreset> = {
  creator: {
    key: 'creator',
    label: 'Creator',
    items: [{ key: 'base', quantity: 1 }],
  },
  streamer: {
    key: 'streamer',
    label: 'Streamer',
    items: [
      { key: 'base', quantity: 1 },
      { key: 'addon_streaming', quantity: 1 },
    ],
  },
  designer: {
    key: 'designer',
    label: 'Designer',
    items: [
      { key: 'base', quantity: 1 },
      { key: 'addon_studio_prompts', quantity: 1 },
    ],
  },
}

/** Combined lookup across both legacy tiers and modular entries. */
export const CATALOGUE: Record<string, CatalogueEntry> = {
  ...Object.fromEntries(Object.values(LEGACY_TIER_CATALOGUE).map((e) => [e.key, e])),
  ...MODULAR_CATALOGUE,
}

/**
 * Which modular add-on (and legacy tier) unlocks each gated feature.
 * Used by `requireFeature` so 403 responses tell the UI exactly what unlocks the feature.
 */
export const FEATURE_UNLOCK: Record<GatedFeature, { addonKey: string; addonLabel: string; legacyTier: SubscriptionTier }> = {
  streaming: { addonKey: 'addon_streaming', addonLabel: 'Streaming', legacyTier: 'creator' },
  deployment: { addonKey: 'base', addonLabel: 'Free', legacyTier: 'free' },
  cross_world_broadcast: { addonKey: 'addon_cross_world_broadcast', addonLabel: 'Cross-World Broadcast', legacyTier: 'studio' },
  analytics_export: { addonKey: 'addon_pro_features', addonLabel: 'Pro Features', legacyTier: 'pro' },
  custom_domain: { addonKey: 'addon_pro_features', addonLabel: 'Pro Features', legacyTier: 'pro' },
  api_keys: { addonKey: 'base', addonLabel: 'Virvi Base', legacyTier: 'creator' },
  recording: { addonKey: 'addon_pro_features', addonLabel: 'Pro Features', legacyTier: 'pro' },
  hud_editing: { addonKey: 'base', addonLabel: 'Virvi Base', legacyTier: 'creator' },
}

export function catalogueEntry(key: string): CatalogueEntry | null {
  return Object.hasOwn(CATALOGUE, key) ? CATALOGUE[key] : null
}

export function cataloguePriceId(key: string): string | null {
  const entry = catalogueEntry(key)
  if (!entry?.priceEnvVar) return null
  return process.env[entry.priceEnvVar]?.trim() || null
}

/** Reverse-lookup a Stripe price id to its catalogue key (covers both legacy `tier:*` and modular entries). */
export function catalogueKeyForPriceId(priceId: string | null | undefined): string | null {
  if (!priceId) return null
  for (const entry of Object.values(CATALOGUE)) {
    if (!entry.priceEnvVar) continue
    const configured = process.env[entry.priceEnvVar]?.trim()
    if (configured && configured === priceId) return entry.key
  }
  return null
}

/** Resolve a named bundle preset (`creator`, `streamer`, `designer`) into its catalogue items, or null if unknown. */
export function resolveBundleItems(bundleKey: string): Array<{ key: string; quantity: number }> | null {
  if (!Object.hasOwn(BUNDLES, bundleKey)) return null
  return BUNDLES[bundleKey].items.map((i) => ({ key: i.key, quantity: i.quantity }))
}

/**
 * Derive a display/analytics `SubscriptionTier` label from a set of catalogue items.
 * Never used to gate features (gates check entitlement flags directly).
 */
export function inferTierFromCatalogueItems(items: ReadonlyArray<{ key: string; quantity: number }>): SubscriptionTier {
  const keys = new Set(items.filter((i) => i.quantity > 0).map((i) => i.key))
  if (keys.has('tier:enterprise')) return 'enterprise'
  if (keys.has('tier:studio')) return 'studio'
  if (keys.has('tier:pro')) return 'pro'
  if (keys.has('tier:creator')) return 'creator'
  if (keys.has('addon_cross_world_broadcast')) return 'studio'
  if (keys.has('addon_pro_features')) return 'pro'
  if (keys.size > 0 && !keys.has('tier:free')) return 'creator'
  return 'free'
}

export function normalizeTier(tier: string | null | undefined): SubscriptionTier {
  if (!tier) return 'free'
  return Object.hasOwn(LEGACY_TIER_CATALOGUE, tier) ? (tier as SubscriptionTier) : 'free'
}
