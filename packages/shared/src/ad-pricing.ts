/**
 * Ad platform pricing types & defaults (LIV-63).
 *
 * Virvi sets prices from traffic (no bidding or auctions).
 * Owners keep 90% of buyer spend; Virvi keeps 10%.
 * Paid unit: level-2 ("on_screen") views from verified wallets, once per ad per day.
 */

export const AD_OWNER_SHARE = 0.9
export const AD_PLATFORM_SHARE = 0.1

export const AD_VENUE_TYPES = [
  'nightclub',
  'festival',
  'mall',
  'gallery',
  'venue',
  'general',
] as const

export type AdVenueType = (typeof AD_VENUE_TYPES)[number]

export const AD_VENUE_LABELS: Record<AdVenueType, string> = {
  nightclub: 'Nightclubs',
  festival: 'Festivals',
  mall: 'Malls & Shopping',
  gallery: 'Galleries & Art',
  venue: 'Event Venues',
  general: 'General Spaces',
}

export interface SpacePriceOverride {
  /** Optional manual override for specific-space CPM (USD cents per 1,000 verified on-screen views). */
  cpmCents?: number | null
  /** Optional manual override for weekly exclusive space rental (USD cents per week). */
  weeklyRentalCents?: number | null
}

export interface AdPricingConfig {
  /** Minimum price per 1,000 verified on-screen views (USD cents). */
  floorCpmCents: number
  /** Starting network CPM displayed on the advertise landing page before traffic data accumulates (USD cents). */
  startingNetworkCpmCents: number
  /** Percentage premium for targeting a specific space over its venue network rate (e.g. 35 = +35%). */
  specificSpacePremiumPct: number
  /** Exclusive weekly rental multiplier in basis points relative to estimated weekly specific-space CPM value (11000 = 1.10x). */
  rentalMultiplierBps: number
  /** Minimum weeks of traffic history before a space can be rented or bought standalone. */
  minRentalWeeks: number
  /** Minimum average weekly verified on-screen views before a space qualifies for standalone rental. */
  minRentalWeeklyViews: number
  /** Trailing lookback window (days) used to compute the network average paid owner rate. */
  networkAvgWindowDays: number
  /** Minimum verified paid on-screen views in the trailing window required to publish a live network average. */
  networkAvgMinViews: number
  /** Minimum distinct paid campaigns in the trailing window required to publish a live network average. */
  networkAvgMinCampaigns: number
  /** Owner payout minimum balance (USD cents). */
  payoutMinCents: number
  /** Holding period after campaign delivery before owner earnings settle (days). */
  payoutHoldDays: number
  /** Share of the network average paid owner rate paid for house ads (%, strictly < 100; LIV-62). */
  houseSharePct: number
  /** Admin-set interim house-ad owner rate (USD cents / 1,000 verified on-screen views) before network avg exists (LIV-62). */
  houseInterimFloorCpmCents: number
  /** Network-wide monthly house-ad budget cap (USD cents; LIV-62). */
  houseMonthlyNetworkBudgetCents: number
  /** Per-scene monthly house-ad earnings cap (USD cents; LIV-62). */
  houseMonthlySceneCapCents: number
  /** Minimum distinct verified wallets per scene per UTC day before house views accrue earnings (LIV-62). */
  houseMinDistinctWalletsPerDay: number
  /** Wallets appearing in at least this many scenes in one UTC day flag house views for manual review (LIV-62). */
  houseMaxScenesPerWalletPerDay: number
  /** Per-venue-type network CPM multipliers in basis points (10000 = 1.00x). */
  venueMultipliersBps: Record<AdVenueType, number>
  /** Optional admin manual network CPM override per venue type (USD cents). */
  venueOverridesCents: Partial<Record<AdVenueType, number>>
  /** Optional admin manual overrides keyed by scene element ID. */
  spaceOverridesCents: Record<string, SpacePriceOverride>
}

export const DEFAULT_AD_PRICING_CONFIG: AdPricingConfig = {
  floorCpmCents: 800, // $8.00 floor CPM
  startingNetworkCpmCents: 1200, // $12.00 launch network CPM
  specificSpacePremiumPct: 35, // +35% over network CPM for specific spaces
  rentalMultiplierBps: 11000, // 1.10x estimated weekly CPM value for exclusive weekly rental
  minRentalWeeks: 2, // 2 weeks of data before standalone rental
  minRentalWeeklyViews: 100, // 100 verified on-screen views/week minimum
  networkAvgWindowDays: 90,
  networkAvgMinViews: 1000,
  networkAvgMinCampaigns: 3,
  payoutMinCents: 2500, // $25.00 payout minimum
  payoutHoldDays: 14, // 14-day settlement hold
  houseSharePct: 35, // 35% of network average paid owner rate
  houseInterimFloorCpmCents: 250, // $2.50 / 1,000 verified on-screen views until network avg is calculable
  houseMonthlyNetworkBudgetCents: 50_000, // $500/mo launch network budget cap
  houseMonthlySceneCapCents: 5_000, // $50/mo per-scene cap
  houseMinDistinctWalletsPerDay: 5, // >= 5 distinct verified wallets/scene/day
  houseMaxScenesPerWalletPerDay: 15, // flag hopping wallets across >= 15 scenes/day
  venueMultipliersBps: {
    nightclub: 12000,
    festival: 13000,
    mall: 11000,
    gallery: 10500,
    venue: 11500,
    general: 10000,
  },
  venueOverridesCents: {},
  spaceOverridesCents: {},
}

export interface SpaceTrafficSignals {
  elementId: string
  sceneId: string
  sceneName: string
  elementName: string
  venueType: AdVenueType
  /** Distinct UTC days with verified on-screen views in the trailing 28-day pricing window. */
  daysWithData: number
  /** Trailing weeks covered (first observed day to now, capped at 4). */
  weeksWithData: number
  verifiedOnScreenViews: number
  verifiedLookViews: number
  verifiedClicks: number
  avgLookMs: number | null
  /** verifiedLookViews / verifiedOnScreenViews (0..1). */
  lookRate: number
  /** verifiedClicks / verifiedOnScreenViews (0..1). */
  clickRate: number
  /** Average verified on-screen views per week across observed weeks. */
  weeklyOnScreenViews: number
}

export interface SpacePriceQuote {
  elementId: string
  sceneId: string
  sceneName: string
  elementName: string
  venueType: AdVenueType
  networkCpmCents: number
  specificCpmCents: number
  specificOverride: boolean
  rentalEligible: boolean
  rentalIneligibleReason: string | null
  weeklyRentalCents: number | null
  rentalOverride: boolean
  traffic: SpaceTrafficSignals
  inputs: {
    baseCpmCents: number
    venueMultiplier: number
    qualityMultiplier: number
    specificPremiumPct: number
    rentalMultiplier: number
    summary: string
  }
}

export interface NetworkAveragePaidRate {
  calculable: boolean
  reason: string | null
  windowDays: number
  paidViews: number
  paidCampaigns: number
  /** Weighted gross buyer CPM across paid campaigns in window (null when not calculable). */
  grossCpmCents: number | null
  /** Owner earnings per 1,000 verified on-screen views after 90/10 split (null when not calculable). */
  ownerRateCpmCents: number | null
  /** Fallback owner rate derived from admin floor CPM after 90/10 split. */
  fallbackFloorOwnerRateCpmCents: number
  /** Effective owner rate downstream features (e.g. house-ad pay, LIV-62) should use right now. */
  effectiveOwnerRateCpmCents: number
}

export interface VenueNetworkRate {
  venueType: AdVenueType
  label: string
  networkCpmCents: number
  ownerCpmCents: number
  multiplier: number
  override: boolean
}

export interface AdPricingSnapshotSummary {
  id: number
  computedAt: string
  reason: string | null
  spaceCount: number
  effectiveOwnerRateCpmCents: number
  calculable: boolean
}

export interface AdPricingOverview {
  config: AdPricingConfig
  computedAt: string
  networkAverage: NetworkAveragePaidRate
  venueRates: VenueNetworkRate[]
  spaces: SpacePriceQuote[]
  snapshots: AdPricingSnapshotSummary[]
}

export interface PublicAdPricingSummary {
  startingNetworkCpmCents: number
  floorCpmCents: number
  ownerShare: number
  payoutMinCents: number
  payoutHoldDays: number
  venueRates: VenueNetworkRate[]
}

export type HouseEarningStatus = 'accrued' | 'held_review' | 'budget_exhausted' | 'paid'
export type HouseRateSource = 'network_average' | 'interim_floor'

export interface HouseAdRateInfo {
  rateCpmCents: number
  source: HouseRateSource
  houseSharePct: number
  networkOwnerRateCpmCents: number
  networkBudgetCents: number
  networkSpentThisMonthCents: number
  networkBudgetExhausted: boolean
  sceneMonthlyCapCents: number
  month: string
}

export interface HouseEarningRow {
  id: number
  day: string
  sceneId: string
  sceneName: string
  elementId: string
  elementName: string
  verifiedOnScreenViews: number
  distinctWallets: number
  rateCpmCents: number
  rateSource: HouseRateSource
  earnedCents: number
  status: HouseEarningStatus
  flagReason: string | null
}

export interface OwnerHouseEarningsSummary {
  rate: HouseAdRateInfo
  accruedUnpaidCents: number
  heldForReviewCents: number
  paidCents: number
  monthEarnedCents: number
  totalHouseViews: number
  rows: HouseEarningRow[]
}

export interface AdminHouseEarningsOverview {
  rate: HouseAdRateInfo
  byScene: Array<{
    sceneId: string
    sceneName: string
    monthViews: number
    monthEarnedCents: number
    heldCents: number
    capCents: number
  }>
  flagged: HouseEarningRow[]
  recent: HouseEarningRow[]
}
