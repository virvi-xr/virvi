/**
 * Ad platform pricing engine (LIV-63).
 *
 * Sets transparent, repeatable prices from real traffic (no bidding or auctions):
 * - Network buys (by venue type): always cheaper than specific-space buys.
 * - Specific-space CPM: venue network rate × specific-space premium × traffic quality multiplier
 *   (from verified level-2 on-screen views, look rate, click rate, and look dwell time).
 * - Weekly exclusive space rentals: derived from trailing weekly verified on-screen views ×
 *   specific-space CPM × rental exclusivity multiplier, gated by minimum weeks & views.
 * - Network average paid owner rate: weighted owner earnings per 1,000 verified on-screen views
 *   across paid partner campaigns in the trailing window (after the 90/10 split), with a
 *   minimum-data threshold below which downstream features (like house-ad pay, LIV-62) fall
 *   back to the admin floor.
 */

import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import {
  AD_OWNER_SHARE,
  AD_VENUE_LABELS,
  AD_VENUE_TYPES,
  DEFAULT_AD_PRICING_CONFIG,
  VideoSourceType,
  type AdPricingConfig,
  type AdPricingOverview,
  type AdPricingSnapshotSummary,
  type AdVenueType,
  type NetworkAveragePaidRate,
  type PublicAdPricingSummary,
  type SpacePriceOverride,
  type SpacePriceQuote,
  type SpaceTrafficSignals,
  type VenueNetworkRate,
} from '@virvixr/shared'
import { db } from '../db/connection.js'
import {
  adDailySpace,
  adEvents,
  adPricingSettings,
  adPricingSnapshots,
  ads,
  sceneElements,
  scenePresets,
  scenes,
  venues,
} from '../db/schema.js'

const DAY_MS = 24 * 60 * 60 * 1000
const PRICING_TRAFFIC_WINDOW_DAYS = 28

const clampInt = (v: unknown, fallback: number, min: number, max: number): number => {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

const isAdCapable = (el: { type: string; properties: unknown }): boolean => {
  if (el.type === 'ad_space') return true
  const offType = ((el.properties ?? {}) as Record<string, unknown>).offType
  return el.type === 'video' && (offType === VideoSourceType.ADS || offType === VideoSourceType.PLAYLIST_ADS)
}

/** Merge untrusted/partial config with safe bounds and defaults. */
export function normalizePricingConfig(raw?: unknown): AdPricingConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const d = DEFAULT_AD_PRICING_CONFIG

  const floorCpmCents = clampInt(obj.floorCpmCents, d.floorCpmCents, 100, 100_000)
  const startingNetworkCpmCents = Math.max(
    floorCpmCents,
    clampInt(obj.startingNetworkCpmCents, d.startingNetworkCpmCents, floorCpmCents, 200_000),
  )

  const rawVenueMults =
    obj.venueMultipliersBps && typeof obj.venueMultipliersBps === 'object'
      ? (obj.venueMultipliersBps as Record<string, unknown>)
      : {}
  const venueMultipliersBps = {} as Record<AdVenueType, number>
  for (const vt of AD_VENUE_TYPES) {
    venueMultipliersBps[vt] = clampInt(rawVenueMults[vt], d.venueMultipliersBps[vt], 5_000, 50_000)
  }

  const rawVenueOverrides =
    obj.venueOverridesCents && typeof obj.venueOverridesCents === 'object'
      ? (obj.venueOverridesCents as Record<string, unknown>)
      : {}
  const venueOverridesCents: Partial<Record<AdVenueType, number>> = {}
  for (const vt of AD_VENUE_TYPES) {
    const val = rawVenueOverrides[vt]
    if (val !== null && val !== undefined && val !== '') {
      venueOverridesCents[vt] = clampInt(val, startingNetworkCpmCents, 100, 500_000)
    }
  }

  const rawSpaceOverrides =
    obj.spaceOverridesCents && typeof obj.spaceOverridesCents === 'object'
      ? (obj.spaceOverridesCents as Record<string, unknown>)
      : {}
  const spaceOverridesCents: Record<string, SpacePriceOverride> = {}
  for (const [elId, entry] of Object.entries(rawSpaceOverrides)) {
    if (!/^[0-9a-f-]{36}$/i.test(elId) || !entry || typeof entry !== 'object') continue
    const e = entry as Record<string, unknown>
    const cpm = e.cpmCents !== null && e.cpmCents !== undefined && e.cpmCents !== '' ? clampInt(e.cpmCents, 0, 100, 500_000) : null
    const rental = e.weeklyRentalCents !== null && e.weeklyRentalCents !== undefined && e.weeklyRentalCents !== '' ? clampInt(e.weeklyRentalCents, 0, 100, 5_000_000) : null
    if (cpm !== null || rental !== null) {
      spaceOverridesCents[elId] = { ...(cpm !== null ? { cpmCents: cpm } : {}), ...(rental !== null ? { weeklyRentalCents: rental } : {}) }
    }
  }

  return {
    floorCpmCents,
    startingNetworkCpmCents,
    specificSpacePremiumPct: clampInt(obj.specificSpacePremiumPct, d.specificSpacePremiumPct, 5, 200),
    rentalMultiplierBps: clampInt(obj.rentalMultiplierBps, d.rentalMultiplierBps, 5_000, 30_000),
    minRentalWeeks: clampInt(obj.minRentalWeeks, d.minRentalWeeks, 1, 12),
    minRentalWeeklyViews: clampInt(obj.minRentalWeeklyViews, d.minRentalWeeklyViews, 10, 100_000),
    networkAvgWindowDays: clampInt(obj.networkAvgWindowDays, d.networkAvgWindowDays, 7, 365),
    networkAvgMinViews: clampInt(obj.networkAvgMinViews, d.networkAvgMinViews, 100, 1_000_000),
    networkAvgMinCampaigns: clampInt(obj.networkAvgMinCampaigns, d.networkAvgMinCampaigns, 1, 100),
    payoutMinCents: clampInt(obj.payoutMinCents, d.payoutMinCents, 100, 100_000),
    payoutHoldDays: clampInt(obj.payoutHoldDays, d.payoutHoldDays, 0, 90),
    houseSharePct: clampInt(obj.houseSharePct, d.houseSharePct, 5, 75),
    houseInterimFloorCpmCents: Math.min(
      Math.max(50, Math.round(floorCpmCents * AD_OWNER_SHARE) - 1),
      clampInt(obj.houseInterimFloorCpmCents, d.houseInterimFloorCpmCents, 50, 50_000),
    ),
    houseMonthlyNetworkBudgetCents: clampInt(obj.houseMonthlyNetworkBudgetCents, d.houseMonthlyNetworkBudgetCents, 0, 10_000_000),
    houseMonthlySceneCapCents: clampInt(obj.houseMonthlySceneCapCents, d.houseMonthlySceneCapCents, 0, 1_000_000),
    houseMinDistinctWalletsPerDay: clampInt(obj.houseMinDistinctWalletsPerDay, d.houseMinDistinctWalletsPerDay, 1, 500),
    houseMaxScenesPerWalletPerDay: clampInt(obj.houseMaxScenesPerWalletPerDay, d.houseMaxScenesPerWalletPerDay, 3, 200),
    venueMultipliersBps,
    venueOverridesCents,
    spaceOverridesCents,
  }
}

/** Infer a canonical venue type from scene name/description and whether it's registered as a venue. */
export function inferVenueType(scene: { name: string; description?: string | null; isVenue?: boolean }): AdVenueType {
  const text = `${scene.name} ${scene.description ?? ''}`.toLowerCase()
  if (/\b(club|nightclub|dj|rave|lounge|bar)\b/.test(text)) return 'nightclub'
  if (/\b(festival|concert|music|stage|arena)\b/.test(text)) return 'festival'
  if (/\b(mall|shop|store|market|plaza|boutique)\b/.test(text)) return 'mall'
  if (/\b(gallery|museum|exhibit|art|studio)\b/.test(text)) return 'gallery'
  if (scene.isVenue) return 'venue'
  return 'general'
}

/**
 * Bounded traffic quality multiplier (0.85x to 1.60x) derived from verifiable viewer engagement:
 * - Look rate (baseline 25%, up to +0.25x for attentive spaces, -0.10x for barely-noticed placements)
 * - Click rate (baseline 1.5%, up to +0.20x for high-intent spaces)
 * - Average look dwell time (baseline 2.5s, up to +0.15x for sustained attention)
 * Returns 1.00x when a space has fewer than 50 verified on-screen views (neutral launch default).
 */
export function computeTrafficQualityMultiplier(signals: Pick<SpaceTrafficSignals, 'verifiedOnScreenViews' | 'lookRate' | 'clickRate' | 'avgLookMs'>): number {
  if (signals.verifiedOnScreenViews < 50) return 1.0

  const lookDelta = Math.max(-0.1, Math.min(0.25, (signals.lookRate - 0.25) * 0.6))
  const clickDelta = Math.max(-0.05, Math.min(0.2, (signals.clickRate - 0.015) * 4.0))
  const dwellSec = (signals.avgLookMs ?? 2500) / 1000
  const dwellDelta = Math.max(-0.05, Math.min(0.15, (dwellSec - 2.5) * 0.04))

  const raw = 1.0 + lookDelta + clickDelta + dwellDelta
  return Math.round(Math.max(0.85, Math.min(1.6, raw)) * 100) / 100
}

/** Compute network CPMs across every venue type (guaranteed >= floorCpmCents unless overridden). */
export function computeVenueNetworkRates(config: AdPricingConfig): VenueNetworkRate[] {
  return AD_VENUE_TYPES.map((venueType) => {
    const mult = config.venueMultipliersBps[venueType] / 10_000
    const overrideVal = config.venueOverridesCents[venueType]
    const computed = Math.max(config.floorCpmCents, Math.round(config.startingNetworkCpmCents * mult))
    const networkCpmCents = overrideVal !== undefined ? overrideVal : computed
    return {
      venueType,
      label: AD_VENUE_LABELS[venueType],
      networkCpmCents,
      ownerCpmCents: Math.round(networkCpmCents * AD_OWNER_SHARE),
      multiplier: Math.round(mult * 100) / 100,
      override: overrideVal !== undefined,
    }
  })
}

/** Compute the explainable specific-space CPM & weekly exclusive rental quote for a single space. */
export function computeSpaceQuote(
  traffic: SpaceTrafficSignals,
  config: AdPricingConfig,
  venueRates: readonly VenueNetworkRate[],
): SpacePriceQuote {
  const venueRate = venueRates.find((v) => v.venueType === traffic.venueType) ?? venueRates[venueRates.length - 1]
  const networkCpmCents = venueRate.networkCpmCents
  const qualityMultiplier = computeTrafficQualityMultiplier(traffic)
  const premiumFactor = 1 + config.specificSpacePremiumPct / 100

  // Specific spaces are always strictly more expensive than network buys (unless explicitly overridden by admin)
  const computedSpecific = Math.max(
    networkCpmCents + 100,
    Math.round(networkCpmCents * premiumFactor * qualityMultiplier),
  )

  const override = config.spaceOverridesCents[traffic.elementId]
  const specificOverride = typeof override?.cpmCents === 'number'
  const specificCpmCents = specificOverride ? override.cpmCents! : computedSpecific

  const rentalMultiplier = Math.round((config.rentalMultiplierBps / 10_000) * 100) / 100
  const rentalOverride = typeof override?.weeklyRentalCents === 'number'

  let rentalEligible = true
  let rentalIneligibleReason: string | null = null
  if (!rentalOverride) {
    if (traffic.weeksWithData < config.minRentalWeeks) {
      rentalEligible = false
      rentalIneligibleReason = `Needs ${config.minRentalWeeks} weeks of traffic data (currently ${traffic.weeksWithData.toFixed(1)}w).`
    } else if (traffic.weeklyOnScreenViews < config.minRentalWeeklyViews) {
      rentalEligible = false
      rentalIneligibleReason = `Needs at least ${config.minRentalWeeklyViews} verified on-screen views/week (currently ${Math.round(traffic.weeklyOnScreenViews)}/wk).`
    }
  }

  let weeklyRentalCents: number | null = null
  if (rentalOverride) {
    weeklyRentalCents = override.weeklyRentalCents!
  } else if (rentalEligible) {
    const rawWeekly = (traffic.weeklyOnScreenViews / 1000) * specificCpmCents * rentalMultiplier
    weeklyRentalCents = Math.max(config.floorCpmCents, Math.round(rawWeekly))
  }

  const summary = specificOverride
    ? `Admin override $${(specificCpmCents / 100).toFixed(2)} CPM (network $${(networkCpmCents / 100).toFixed(2)}).`
    : `Network $${(networkCpmCents / 100).toFixed(2)} × ${premiumFactor.toFixed(2)} specific × ${qualityMultiplier.toFixed(2)} engagement = $${(specificCpmCents / 100).toFixed(2)} CPM.`

  return {
    elementId: traffic.elementId,
    sceneId: traffic.sceneId,
    sceneName: traffic.sceneName,
    elementName: traffic.elementName,
    venueType: traffic.venueType,
    networkCpmCents,
    specificCpmCents,
    specificOverride,
    rentalEligible,
    rentalIneligibleReason,
    weeklyRentalCents,
    rentalOverride,
    traffic,
    inputs: {
      baseCpmCents: config.startingNetworkCpmCents,
      venueMultiplier: venueRate.multiplier,
      qualityMultiplier,
      specificPremiumPct: config.specificSpacePremiumPct,
      rentalMultiplier,
      summary,
    },
  }
}

/**
 * Pure calculation of the network average paid owner rate (after the 90/10 split).
 * Each entry represents one paid partner campaign's delivered verified on-screen views
 * in the trailing window and its locked-in buyer CPM (USD cents).
 */
export function computeNetworkAveragePaidRate(
  campaigns: ReadonlyArray<{ adId: string; cpmCents: number; verifiedOnScreenViews: number }>,
  config: AdPricingConfig,
): NetworkAveragePaidRate {
  const qualifying = campaigns.filter((c) => c.cpmCents > 0 && c.verifiedOnScreenViews > 0)
  const paidCampaigns = qualifying.length
  const paidViews = qualifying.reduce((sum, c) => sum + c.verifiedOnScreenViews, 0)
  const fallbackFloorOwnerRateCpmCents = Math.round(config.floorCpmCents * AD_OWNER_SHARE)

  if (paidCampaigns < config.networkAvgMinCampaigns || paidViews < config.networkAvgMinViews) {
    return {
      calculable: false,
      reason: `Needs at least ${config.networkAvgMinViews.toLocaleString('en-US')} paid views across ${config.networkAvgMinCampaigns} paid campaigns in the last ${config.networkAvgWindowDays} days (currently ${paidViews.toLocaleString('en-US')} views across ${paidCampaigns}). Falling back to floor.`,
      windowDays: config.networkAvgWindowDays,
      paidViews,
      paidCampaigns,
      grossCpmCents: null,
      ownerRateCpmCents: null,
      fallbackFloorOwnerRateCpmCents,
      effectiveOwnerRateCpmCents: fallbackFloorOwnerRateCpmCents,
    }
  }

  const weightedGrossCpm =
    qualifying.reduce((sum, c) => sum + c.cpmCents * c.verifiedOnScreenViews, 0) / paidViews
  const grossCpmCents = Math.round(weightedGrossCpm)
  const ownerRateCpmCents = Math.round(grossCpmCents * AD_OWNER_SHARE)

  return {
    calculable: true,
    reason: null,
    windowDays: config.networkAvgWindowDays,
    paidViews,
    paidCampaigns,
    grossCpmCents,
    ownerRateCpmCents,
    fallbackFloorOwnerRateCpmCents,
    effectiveOwnerRateCpmCents: ownerRateCpmCents,
  }
}

export async function getAdPricingConfig(): Promise<AdPricingConfig> {
  const [row] = await db.select().from(adPricingSettings).where(eq(adPricingSettings.id, 'default')).limit(1)
  return normalizePricingConfig(row?.config)
}

export async function saveAdPricingConfig(next: unknown, updatedBy: string | null): Promise<AdPricingConfig> {
  const normalized = normalizePricingConfig(next)
  await db
    .insert(adPricingSettings)
    .values({ id: 'default', config: normalized, updatedBy, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: adPricingSettings.id,
      set: { config: normalized, updatedBy, updatedAt: new Date() },
    })
  return normalized
}

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10)
}

async function loadSpaceTrafficSignals(now: Date): Promise<SpaceTrafficSignals[]> {
  const sinceDate = new Date(now.getTime() - PRICING_TRAFFIC_WINDOW_DAYS * DAY_MS)
  const sinceDay = isoDay(sinceDate)

  const [rawSpaces, venueRows] = await Promise.all([
    db
      .select({
        elementId: sceneElements.id,
        elementName: sceneElements.name,
        type: sceneElements.type,
        properties: sceneElements.properties,
        sceneId: scenes.id,
        sceneName: scenes.name,
        sceneDescription: scenes.description,
      })
      .from(sceneElements)
      .innerJoin(scenePresets, eq(scenePresets.id, sceneElements.presetId))
      .innerJoin(scenes, eq(scenes.id, scenePresets.sceneId))
      .where(and(inArray(sceneElements.type, ['ad_space', 'video']), isNull(sceneElements.clonedFromId), isNull(scenes.deletedAt)))
      .orderBy(asc(scenes.name), asc(sceneElements.name)),
    db.select({ sceneId: venues.sceneId }).from(venues),
  ])

  const capable = rawSpaces.filter(isAdCapable)
  if (!capable.length) return []

  const venueSceneIds = new Set(venueRows.map((v) => v.sceneId))
  const elementIds = capable.map((s) => s.elementId)

  // Read verified views from ad_daily_space + live ad_events (deduping summarized days automatically via distinct days)
  const [dailyRows, rawEventRows] = await Promise.all([
    db
      .select({
        elementId: adDailySpace.elementId,
        day: adDailySpace.day,
        level: adDailySpace.level,
        views: sql<number>`sum(${adDailySpace.views})::int`,
        lookMsSum: sql<number>`sum(${adDailySpace.lookMsSum})::bigint`,
        lookCount: sql<number>`sum(${adDailySpace.lookCount})::int`,
      })
      .from(adDailySpace)
      .where(and(inArray(adDailySpace.elementId, elementIds), eq(adDailySpace.verified, true), gte(adDailySpace.day, sinceDay)))
      .groupBy(adDailySpace.elementId, adDailySpace.day, adDailySpace.level),
    db
      .select({
        elementId: adEvents.elementId,
        day: adEvents.day,
        level: adEvents.level,
        views: sql<number>`count(*)::int`,
        lookMsSum: sql<number>`coalesce(sum(${adEvents.dwellMs}), 0)::bigint`,
        lookCount: sql<number>`count(${adEvents.dwellMs})::int`,
      })
      .from(adEvents)
      .where(and(inArray(adEvents.elementId, elementIds), eq(adEvents.verified, true), gte(adEvents.day, sinceDay)))
      .groupBy(adEvents.elementId, adEvents.day, adEvents.level),
  ])

  const summarizedDays = new Set(dailyRows.map((r) => `${r.elementId}:${r.day}`))
  type Agg = {
    days: Set<string>
    earliestDay: string | null
    onScreen: number
    look: number
    click: number
    lookMsSum: number
    lookCount: number
  }
  const byElement = new Map<string, Agg>()
  const ensure = (id: string): Agg => {
    let a = byElement.get(id)
    if (!a) {
      a = { days: new Set(), earliestDay: null, onScreen: 0, look: 0, click: 0, lookMsSum: 0, lookCount: 0 }
      byElement.set(id, a)
    }
    return a
  }

  const ingest = (r: { elementId: string; day: string; level: string; views: number; lookMsSum: number; lookCount: number }) => {
    const a = ensure(r.elementId)
    if (r.level === 'on_screen') {
      a.onScreen += Number(r.views)
      a.days.add(r.day)
      if (!a.earliestDay || r.day < a.earliestDay) a.earliestDay = r.day
    } else if (r.level === 'look') {
      a.look += Number(r.views)
      a.lookMsSum += Number(r.lookMsSum)
      a.lookCount += Number(r.lookCount)
    } else if (r.level === 'click') {
      a.click += Number(r.views)
    }
  }

  for (const r of dailyRows) ingest(r)
  for (const r of rawEventRows) {
    if (summarizedDays.has(`${r.elementId}:${r.day}`)) continue
    ingest(r)
  }

  return capable.map((sp) => {
    const a = byElement.get(sp.elementId)
    const onScreen = a?.onScreen ?? 0
    const look = a?.look ?? 0
    const click = a?.click ?? 0
    const daysWithData = a?.days.size ?? 0
    let weeksWithData = 0
    if (a?.earliestDay) {
      const spanDays = Math.max(1, (now.getTime() - Date.parse(`${a.earliestDay}T00:00:00Z`)) / DAY_MS)
      weeksWithData = Math.min(PRICING_TRAFFIC_WINDOW_DAYS / 7, Math.round((spanDays / 7) * 10) / 10)
    }
    const weeklyOnScreenViews = weeksWithData > 0 ? Math.round((onScreen / Math.max(1, weeksWithData)) * 10) / 10 : 0
    const avgLookMs = a && a.lookCount > 0 ? Math.round(a.lookMsSum / a.lookCount) : null

    return {
      elementId: sp.elementId,
      sceneId: sp.sceneId,
      sceneName: sp.sceneName,
      elementName: sp.elementName,
      venueType: inferVenueType({ name: sp.sceneName, description: sp.sceneDescription, isVenue: venueSceneIds.has(sp.sceneId) }),
      daysWithData,
      weeksWithData,
      verifiedOnScreenViews: onScreen,
      verifiedLookViews: look,
      verifiedClicks: click,
      avgLookMs,
      lookRate: onScreen > 0 ? Math.round((look / onScreen) * 1000) / 1000 : 0,
      clickRate: onScreen > 0 ? Math.round((click / onScreen) * 1000) / 1000 : 0,
      weeklyOnScreenViews,
    }
  })
}

async function loadPaidCampaignViews(windowDays: number, now: Date) {
  const sinceDay = isoDay(new Date(now.getTime() - windowDays * DAY_MS))
  const paidAds = await db
    .select({ id: ads.id, cpmCents: ads.cpmCents })
    .from(ads)
    .where(and(eq(ads.kind, 'partner'), isNotNull(ads.cpmCents)))

  if (!paidAds.length) return []
  const adIds = paidAds.map((a) => a.id)

  const [dailyRows, rawRows] = await Promise.all([
    db
      .select({
        adId: adDailySpace.adId,
        day: adDailySpace.day,
        views: sql<number>`sum(${adDailySpace.views})::int`,
      })
      .from(adDailySpace)
      .where(and(inArray(adDailySpace.adId, adIds), eq(adDailySpace.level, 'on_screen'), eq(adDailySpace.verified, true), gte(adDailySpace.day, sinceDay)))
      .groupBy(adDailySpace.adId, adDailySpace.day),
    db
      .select({
        adId: adEvents.adId,
        day: adEvents.day,
        views: sql<number>`count(*)::int`,
      })
      .from(adEvents)
      .where(and(inArray(adEvents.adId, adIds), eq(adEvents.level, 'on_screen'), eq(adEvents.verified, true), eq(adEvents.house, false), gte(adEvents.day, sinceDay)))
      .groupBy(adEvents.adId, adEvents.day),
  ])

  const summarized = new Set(dailyRows.map((r) => `${r.adId}:${r.day}`))
  const viewsByAd = new Map<string, number>()
  for (const r of dailyRows) viewsByAd.set(r.adId, (viewsByAd.get(r.adId) ?? 0) + Number(r.views))
  for (const r of rawRows) {
    if (summarized.has(`${r.adId}:${r.day}`)) continue
    viewsByAd.set(r.adId, (viewsByAd.get(r.adId) ?? 0) + Number(r.views))
  }

  return paidAds.map((a) => ({
    adId: a.id,
    cpmCents: a.cpmCents ?? 0,
    verifiedOnScreenViews: viewsByAd.get(a.id) ?? 0,
  }))
}

export async function computeAdPricingOverview(now = new Date()): Promise<AdPricingOverview> {
  const config = await getAdPricingConfig()
  const [trafficSignals, paidCampaigns, recentSnapshots] = await Promise.all([
    loadSpaceTrafficSignals(now),
    loadPaidCampaignViews(config.networkAvgWindowDays, now),
    db.select().from(adPricingSnapshots).orderBy(desc(adPricingSnapshots.computedAt)).limit(10),
  ])

  const venueRates = computeVenueNetworkRates(config)
  const spaces = trafficSignals.map((s) => computeSpaceQuote(s, config, venueRates))
  const networkAverage = computeNetworkAveragePaidRate(paidCampaigns, config)

  const snapshots: AdPricingSnapshotSummary[] = recentSnapshots.map((s) => {
    const na = (s.networkAverage ?? {}) as Partial<NetworkAveragePaidRate>
    return {
      id: s.id,
      computedAt: s.computedAt.toISOString(),
      reason: s.reason,
      spaceCount: s.spaceCount,
      effectiveOwnerRateCpmCents: na.effectiveOwnerRateCpmCents ?? Math.round(config.floorCpmCents * AD_OWNER_SHARE),
      calculable: Boolean(na.calculable),
    }
  })

  return {
    config,
    computedAt: now.toISOString(),
    networkAverage,
    venueRates,
    spaces,
    snapshots,
  }
}

export async function recordAdPricingSnapshot(
  overview: AdPricingOverview,
  createdBy: string | null,
  reason: string,
): Promise<AdPricingSnapshotSummary> {
  const [row] = await db
    .insert(adPricingSnapshots)
    .values({
      computedAt: new Date(overview.computedAt),
      reason,
      config: overview.config,
      networkAverage: overview.networkAverage,
      spaceQuotes: overview.spaces.map((s) => ({
        elementId: s.elementId,
        venueType: s.venueType,
        networkCpmCents: s.networkCpmCents,
        specificCpmCents: s.specificCpmCents,
        weeklyRentalCents: s.weeklyRentalCents,
        inputs: s.inputs,
      })),
      spaceCount: overview.spaces.length,
      createdBy,
    })
    .returning()

  return {
    id: row.id,
    computedAt: row.computedAt.toISOString(),
    reason: row.reason,
    spaceCount: row.spaceCount,
    effectiveOwnerRateCpmCents: overview.networkAverage.effectiveOwnerRateCpmCents,
    calculable: overview.networkAverage.calculable,
  }
}

export async function getPublicAdPricingSummary(): Promise<PublicAdPricingSummary> {
  const config = await getAdPricingConfig()
  return {
    startingNetworkCpmCents: config.startingNetworkCpmCents,
    floorCpmCents: config.floorCpmCents,
    ownerShare: AD_OWNER_SHARE,
    payoutMinCents: config.payoutMinCents,
    payoutHoldDays: config.payoutHoldDays,
    venueRates: computeVenueNetworkRates(config),
  }
}
