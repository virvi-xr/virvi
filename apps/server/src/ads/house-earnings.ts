/**
 * House-ad earnings accrual, budget caps, and abuse protection (LIV-62).
 *
 * - Paid campaigns always win fill order (`ads/select.ts`).
 * - House ads only earn when a space opts in (`ad_space_settings.allow_house_ads = true`),
 *   is active/visible (`enabled = true`, scene not deleted), and delivers verified level-2
 *   ("on_screen") views counted through the EXACT same counting query as paid partner ads.
 * - Rate: `houseSharePct`% of the network average paid owner rate (from LIV-63), or
 *   `houseInterimFloorCpmCents` while the network average is below its minimum-data rule.
 *   Guaranteed strictly less than the paid owner rate, and stored on every daily row so
 *   future rate changes never retroactively recalculate past earnings.
 * - Monthly network-wide budget cap + per-scene monthly cap; when the network budget is
 *   exhausted, house ads keep showing in opted-in spaces but stop accruing earnings until
 *   the next calendar month.
 */

import { and, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm'
import type {
  AdminHouseEarningsOverview,
  AdPricingConfig,
  HouseAdRateInfo,
  HouseEarningRow,
  HouseEarningStatus,
  HouseRateSource,
  NetworkAveragePaidRate,
  OwnerHouseEarningsSummary,
} from '@virvixr/shared'
import { db } from '../db/connection.js'
import {
  adEvents,
  adHouseEarnings,
  adSpaceSettings,
  ads,
  sceneElements,
  scenes,
} from '../db/schema.js'
import { computeAdPricingOverview, getAdPricingConfig } from './pricing.js'
import { recordCreatorEarning } from '../payouts/service.js'

/** Pure calculation of the active house-ad owner CPM (strictly below the paid owner rate). */
export function computeEffectiveHouseRate(
  networkAverage: NetworkAveragePaidRate,
  config: AdPricingConfig,
): { rateCpmCents: number; source: HouseRateSource } {
  if (networkAverage.calculable && networkAverage.ownerRateCpmCents !== null) {
    const raw = Math.round(networkAverage.ownerRateCpmCents * (config.houseSharePct / 100))
    const capped = Math.max(1, Math.min(networkAverage.ownerRateCpmCents - 1, raw))
    return { rateCpmCents: capped, source: 'network_average' }
  }
  const floorCap = Math.max(1, networkAverage.fallbackFloorOwnerRateCpmCents - 1)
  return {
    rateCpmCents: Math.max(1, Math.min(floorCap, config.houseInterimFloorCpmCents)),
    source: 'interim_floor',
  }
}

export interface QualifyingSpaceDayCount {
  sceneId: string
  elementId: string
  verifiedOnScreenViews: number
  distinctWallets: number
}

/**
 * Shared level-2 ("on_screen") verified-wallet view counting query used identically for both
 * house and partner ads (LIV-62 acceptance criterion: same counting code for both).
 */
export async function countQualifyingViewsForDay(
  day: string,
  opts: { house: boolean },
): Promise<QualifyingSpaceDayCount[]> {
  const rows = await db
    .select({
      sceneId: adEvents.sceneId,
      elementId: adEvents.elementId,
      verifiedOnScreenViews: sql<number>`count(*)::int`,
      distinctWallets: sql<number>`count(distinct ${adEvents.viewerKey})::int`,
    })
    .from(adEvents)
    .where(
      and(
        eq(adEvents.day, day),
        eq(adEvents.level, 'on_screen'),
        eq(adEvents.verified, true),
        eq(adEvents.house, opts.house),
      ),
    )
    .groupBy(adEvents.sceneId, adEvents.elementId)

  return rows.map((r) => ({
    sceneId: r.sceneId,
    elementId: r.elementId,
    verifiedOnScreenViews: Number(r.verifiedOnScreenViews),
    distinctWallets: Number(r.distinctWallets),
  }))
}

function monthRange(day: string): { month: string; firstDay: string; lastDay: string } {
  const month = day.slice(0, 7) // YYYY-MM
  const [y, m] = month.split('-').map(Number)
  const lastDate = new Date(Date.UTC(y, m, 0))
  return { month, firstDay: `${month}-01`, lastDay: lastDate.toISOString().slice(0, 10) }
}

/** Detect wallets appearing in >= maxScenes distinct scenes on a single UTC day (wallet-hopping abuse). */
async function findHoppingWalletsForDay(day: string, maxScenesPerDay: number): Promise<Set<string>> {
  const rows = await db
    .select({
      viewerKey: adEvents.viewerKey,
      sceneCount: sql<number>`count(distinct ${adEvents.sceneId})::int`,
    })
    .from(adEvents)
    .where(and(eq(adEvents.day, day), eq(adEvents.level, 'on_screen'), eq(adEvents.verified, true), eq(adEvents.house, true)))
    .groupBy(adEvents.viewerKey)
    .having(sql`count(distinct ${adEvents.sceneId}) >= ${maxScenesPerDay}`)

  return new Set(rows.map((r) => r.viewerKey))
}

export interface SettlementResult {
  day: string
  rateCpmCents: number
  rateSource: HouseRateSource
  settledRows: number
  accruedCents: number
  heldCents: number
  budgetExhaustedRows: number
}

/**
 * Turns one closed UTC day's qualifying house views into immutable per-space ledger rows.
 * Safe to re-run: skips `(day, elementId)` pairs that were already settled so past earnings
 * are never retroactively recalculated when rates or averages change.
 */
export async function settleHouseEarningsForDay(day: string, now = new Date()): Promise<SettlementResult> {
  const overview = await computeAdPricingOverview(now)
  const config = overview.config
  const { rateCpmCents, source: rateSource } = computeEffectiveHouseRate(overview.networkAverage, config)

  const counts = await countQualifyingViewsForDay(day, { house: true })
  if (!counts.length) {
    return { day, rateCpmCents, rateSource, settledRows: 0, accruedCents: 0, heldCents: 0, budgetExhaustedRows: 0 }
  }

  // Skip already-settled (day, elementId) rows
  const existing = await db
    .select({ elementId: adHouseEarnings.elementId })
    .from(adHouseEarnings)
    .where(eq(adHouseEarnings.day, day))
  const existingSet = new Set(existing.map((r) => r.elementId))
  const pending = counts.filter((c) => !existingSet.has(c.elementId))
  if (!pending.length) {
    return { day, rateCpmCents, rateSource, settledRows: 0, accruedCents: 0, heldCents: 0, budgetExhaustedRows: 0 }
  }

  // Load element visibility, scene ownership, and house opt-in settings
  const elementIds = pending.map((p) => p.elementId)
  const sceneIds = [...new Set(pending.map((p) => p.sceneId))]

  const [elementRows, sceneRows, settingRows, hoppingWallets] = await Promise.all([
    db
      .select({ id: sceneElements.id, enabled: sceneElements.enabled, clonedFromId: sceneElements.clonedFromId })
      .from(sceneElements)
      .where(inArray(sceneElements.id, elementIds)),
    db
      .select({ id: scenes.id, ownerId: scenes.ownerId, orgId: scenes.orgId, deletedAt: scenes.deletedAt })
      .from(scenes)
      .where(inArray(scenes.id, sceneIds)),
    db.select().from(adSpaceSettings),
    findHoppingWalletsForDay(day, config.houseMaxScenesPerWalletPerDay),
  ])

  const elMap = new Map(elementRows.map((e) => [e.id, e]))
  const sceneMap = new Map(sceneRows.map((s) => [s.id, s]))
  const settingMap = new Map(settingRows.map((s) => [s.elementId, s.allowHouseAds]))

  // Scene-level distinct verified wallets for `day` (minimum distinct wallets per scene per day)
  const sceneWalletsRows = await db
    .select({
      sceneId: adEvents.sceneId,
      distinctWallets: sql<number>`count(distinct ${adEvents.viewerKey})::int`,
      hoppingViews: hoppingWallets.size
        ? sql<number>`count(*) filter (where ${inArray(adEvents.viewerKey, [...hoppingWallets])})::int`
        : sql<number>`0::int`,
      totalViews: sql<number>`count(*)::int`,
    })
    .from(adEvents)
    .where(and(eq(adEvents.day, day), eq(adEvents.level, 'on_screen'), eq(adEvents.verified, true), eq(adEvents.house, true), inArray(adEvents.sceneId, sceneIds)))
    .groupBy(adEvents.sceneId)
  const sceneWalletMap = new Map(sceneWalletsRows.map((r) => [r.sceneId, r]))

  // Existing monthly spend so we enforce network monthly budget + per-scene monthly cap
  const { firstDay, lastDay } = monthRange(day)
  const monthRows = await db
    .select({
      sceneId: adHouseEarnings.sceneId,
      spentCents: sql<number>`coalesce(sum(${adHouseEarnings.earnedCents}), 0)::int`,
    })
    .from(adHouseEarnings)
    .where(
      and(
        gte(adHouseEarnings.day, firstDay),
        lte(adHouseEarnings.day, lastDay),
        inArray(adHouseEarnings.status, ['accrued', 'paid']),
      ),
    )
    .groupBy(adHouseEarnings.sceneId)

  let networkSpent = monthRows.reduce((s, r) => s + Number(r.spentCents), 0)
  const sceneSpent = new Map<string, number>(monthRows.map((r) => [r.sceneId, Number(r.spentCents)]))

  let settledRows = 0
  let accruedCents = 0
  let heldCents = 0
  let budgetExhaustedRows = 0

  for (const item of pending) {
    const el = elMap.get(item.elementId)
    const scene = sceneMap.get(item.sceneId)
    // Exclude hidden/deleted spaces or deleted scenes
    if (!el || !el.enabled || !scene || scene.deletedAt) continue
    // Exclude spaces that opted out of house ads
    const allowHouse = settingMap.get(el.id) ?? (el.clonedFromId ? settingMap.get(el.clonedFromId) : undefined) ?? true
    if (!allowHouse) continue

    const sceneStats = sceneWalletMap.get(item.sceneId)
    const sceneDistinctWallets = Number(sceneStats?.distinctWallets ?? item.distinctWallets)
    const rawCents = Math.floor((item.verifiedOnScreenViews * rateCpmCents) / 1000)

    let status: HouseEarningStatus = 'accrued'
    let earnedCents = rawCents
    let flagReason: string | null = null

    if (sceneDistinctWallets < config.houseMinDistinctWalletsPerDay) {
      earnedCents = 0
      flagReason = `below_min_wallets (${sceneDistinctWallets}/${config.houseMinDistinctWalletsPerDay})`
    } else if (sceneStats && Number(sceneStats.totalViews) > 0 && Number(sceneStats.hoppingViews) / Number(sceneStats.totalViews) >= 0.3) {
      status = 'held_review'
      flagReason = 'wallet_hopping'
    } else {
      const remainingNetwork = Math.max(0, config.houseMonthlyNetworkBudgetCents - networkSpent)
      const currentSceneSpent = sceneSpent.get(item.sceneId) ?? 0
      const remainingScene = Math.max(0, config.houseMonthlySceneCapCents - currentSceneSpent)

      if (remainingNetwork <= 0) {
        status = 'budget_exhausted'
        earnedCents = 0
        flagReason = 'network_budget_exhausted'
      } else if (remainingScene <= 0) {
        status = 'budget_exhausted'
        earnedCents = 0
        flagReason = 'scene_cap_reached'
      } else {
        earnedCents = Math.min(rawCents, remainingNetwork, remainingScene)
        if (earnedCents < rawCents) {
          flagReason = remainingNetwork <= remainingScene ? 'network_budget_partial_cap' : 'scene_cap_partial'
        }
      }
    }

    const [inserted] = await db
      .insert(adHouseEarnings)
      .values({
        day,
        sceneId: item.sceneId,
        elementId: item.elementId,
        ownerUserId: scene.ownerId,
        organizationId: scene.orgId,
        verifiedOnScreenViews: item.verifiedOnScreenViews,
        distinctWallets: item.distinctWallets,
        rateCpmCents,
        rateSource,
        earnedCents,
        status,
        flagReason,
      })
      .onConflictDoNothing()
      .returning()

    settledRows++
    if (status === 'accrued') {
      networkSpent += earnedCents
      sceneSpent.set(item.sceneId, (sceneSpent.get(item.sceneId) ?? 0) + earnedCents)
      accruedCents += earnedCents
      if (inserted && earnedCents > 0 && inserted.ownerUserId) {
        const availableAt = new Date(now.getTime() + config.payoutHoldDays * 86_400_000)
        await recordCreatorEarning(
          {
            userId: inserted.ownerUserId,
            source: 'house_ad',
            referenceType: 'ad_house_earning',
            referenceId: String(inserted.id),
            grossCents: earnedCents,
            feeBps: 0, // House-ad CPM is already the owner's net rate
            description: `House-ad earnings (${day}, ${item.verifiedOnScreenViews} verified views)`,
            availableAt,
            metadata: {
              day,
              sceneId: item.sceneId,
              elementId: item.elementId,
              views: item.verifiedOnScreenViews,
              rateCpmCents,
            },
          },
          now,
        )
      }
    } else if (status === 'held_review') {
      heldCents += earnedCents
    } else if (status === 'budget_exhausted') {
      budgetExhaustedRows++
    }
  }

  return { day, rateCpmCents, rateSource, settledRows, accruedCents, heldCents, budgetExhaustedRows }
}

export interface PartnerSettlementResult {
  day: string
  settledRows: number
  grossCents: number
  ownerNetCents: number
}

/**
 * Turns one closed UTC day's verified paid partner-ad impressions into idempotent creator ledger rows
 * (90/10 split by default, respecting `payoutHoldDays` clearing window, LIV-25 + LIV-31).
 */
export async function settlePartnerAdEarningsForDay(
  day: string,
  now = new Date(),
): Promise<PartnerSettlementResult> {
  const config = await getAdPricingConfig()
  const rows = await db
    .select({
      adId: adEvents.adId,
      sceneId: adEvents.sceneId,
      elementId: adEvents.elementId,
      verifiedOnScreenViews: sql<number>`count(*)::int`,
    })
    .from(adEvents)
    .where(
      and(
        eq(adEvents.day, day),
        eq(adEvents.level, 'on_screen'),
        eq(adEvents.verified, true),
        eq(adEvents.house, false),
      ),
    )
    .groupBy(adEvents.adId, adEvents.sceneId, adEvents.elementId)

  if (!rows.length) {
    return { day, settledRows: 0, grossCents: 0, ownerNetCents: 0 }
  }

  const adIds = [...new Set(rows.map((r) => r.adId))]
  const sceneIds = [...new Set(rows.map((r) => r.sceneId))]
  const elementIds = [...new Set(rows.map((r) => r.elementId))]

  const [adRows, sceneRows, elementRows] = await Promise.all([
    db.select({ id: ads.id, name: ads.name, kind: ads.kind, cpmCents: ads.cpmCents }).from(ads).where(inArray(ads.id, adIds)),
    db.select({ id: scenes.id, ownerId: scenes.ownerId, deletedAt: scenes.deletedAt }).from(scenes).where(inArray(scenes.id, sceneIds)),
    db.select({ id: sceneElements.id, enabled: sceneElements.enabled }).from(sceneElements).where(inArray(sceneElements.id, elementIds)),
  ])

  const adMap = new Map(adRows.map((a) => [a.id, a]))
  const sceneMap = new Map(sceneRows.map((s) => [s.id, s]))
  const elMap = new Map(elementRows.map((e) => [e.id, e]))

  const availableAt = new Date(now.getTime() + config.payoutHoldDays * 86_400_000)
  let settledRows = 0
  let grossCents = 0
  let ownerNetCents = 0

  for (const r of rows) {
    const ad = adMap.get(r.adId)
    const scene = sceneMap.get(r.sceneId)
    const el = elMap.get(r.elementId)
    if (!ad || ad.kind !== 'partner' || !ad.cpmCents || ad.cpmCents <= 0) continue
    if (!scene || scene.deletedAt || !scene.ownerId || !el || !el.enabled) continue

    const views = Number(r.verifiedOnScreenViews)
    const rowGross = Math.floor((views * ad.cpmCents) / 1000)
    if (rowGross <= 0) continue

    const { entry, created } = await recordCreatorEarning(
      {
        userId: scene.ownerId,
        source: 'ad_revenue',
        referenceType: 'ad_partner_day',
        referenceId: `${day}:${ad.id}:${r.elementId}`,
        grossCents: rowGross,
        description: `Partner ad revenue: ${ad.name} (${day}, ${views} verified views)`,
        availableAt,
        metadata: {
          day,
          adId: ad.id,
          sceneId: r.sceneId,
          elementId: r.elementId,
          views,
          cpmCents: ad.cpmCents,
        },
      },
      now,
    )
    if (created) {
      settledRows++
      grossCents += entry.grossCents
      ownerNetCents += entry.netCents
    }
  }

  return { day, settledRows, grossCents, ownerNetCents }
}

async function currentHouseRateInfo(now = new Date()): Promise<HouseAdRateInfo> {
  const overview = await computeAdPricingOverview(now)
  const config = overview.config
  const { rateCpmCents, source } = computeEffectiveHouseRate(overview.networkAverage, config)
  const today = now.toISOString().slice(0, 10)
  const { month, firstDay, lastDay } = monthRange(today)

  const [spentRow] = await db
    .select({ spent: sql<number>`coalesce(sum(${adHouseEarnings.earnedCents}), 0)::int` })
    .from(adHouseEarnings)
    .where(and(gte(adHouseEarnings.day, firstDay), lte(adHouseEarnings.day, lastDay), inArray(adHouseEarnings.status, ['accrued', 'paid'])))

  const networkSpentThisMonthCents = Number(spentRow?.spent ?? 0)
  return {
    rateCpmCents,
    source,
    houseSharePct: config.houseSharePct,
    networkOwnerRateCpmCents: overview.networkAverage.effectiveOwnerRateCpmCents,
    networkBudgetCents: config.houseMonthlyNetworkBudgetCents,
    networkSpentThisMonthCents,
    networkBudgetExhausted: networkSpentThisMonthCents >= config.houseMonthlyNetworkBudgetCents,
    sceneMonthlyCapCents: config.houseMonthlySceneCapCents,
    month,
  }
}

async function hydrateRows(rawRows: (typeof adHouseEarnings.$inferSelect)[]): Promise<HouseEarningRow[]> {
  if (!rawRows.length) return []
  const sceneIds = [...new Set(rawRows.map((r) => r.sceneId))]
  const elementIds = [...new Set(rawRows.map((r) => r.elementId))]
  const [sceneRows, elRows] = await Promise.all([
    db.select({ id: scenes.id, name: scenes.name }).from(scenes).where(inArray(scenes.id, sceneIds)),
    db.select({ id: sceneElements.id, name: sceneElements.name }).from(sceneElements).where(inArray(sceneElements.id, elementIds)),
  ])
  const sceneNames = new Map(sceneRows.map((s) => [s.id, s.name]))
  const elNames = new Map(elRows.map((e) => [e.id, e.name]))
  return rawRows.map((r) => ({
    id: r.id,
    day: r.day,
    sceneId: r.sceneId,
    sceneName: sceneNames.get(r.sceneId) ?? 'Scene',
    elementId: r.elementId,
    elementName: elNames.get(r.elementId) ?? 'Ad space',
    verifiedOnScreenViews: r.verifiedOnScreenViews,
    distinctWallets: r.distinctWallets,
    rateCpmCents: r.rateCpmCents,
    rateSource: r.rateSource,
    earnedCents: r.earnedCents,
    status: r.status,
    flagReason: r.flagReason,
  }))
}

export async function getOwnerHouseEarnings(userId: string, now = new Date()): Promise<OwnerHouseEarningsSummary> {
  const [rate, rows] = await Promise.all([
    currentHouseRateInfo(now),
    db
      .select()
      .from(adHouseEarnings)
      .where(eq(adHouseEarnings.ownerUserId, userId))
      .orderBy(desc(adHouseEarnings.day), desc(adHouseEarnings.id))
      .limit(90),
  ])

  let accruedUnpaidCents = 0
  let heldForReviewCents = 0
  let paidCents = 0
  let monthEarnedCents = 0
  let totalHouseViews = 0

  for (const r of rows) {
    totalHouseViews += r.verifiedOnScreenViews
    if (r.status === 'accrued') accruedUnpaidCents += r.earnedCents
    else if (r.status === 'held_review') heldForReviewCents += r.earnedCents
    else if (r.status === 'paid') paidCents += r.earnedCents
    if (r.day.startsWith(rate.month) && (r.status === 'accrued' || r.status === 'paid')) {
      monthEarnedCents += r.earnedCents
    }
  }

  return {
    rate,
    accruedUnpaidCents,
    heldForReviewCents,
    paidCents,
    monthEarnedCents,
    totalHouseViews,
    rows: await hydrateRows(rows),
  }
}

export async function getAdminHouseEarnings(now = new Date()): Promise<AdminHouseEarningsOverview> {
  const [rate, config] = await Promise.all([currentHouseRateInfo(now), getAdPricingConfig()])
  const { firstDay, lastDay } = monthRange(now.toISOString().slice(0, 10))

  const [monthRows, flaggedRows, recentRows] = await Promise.all([
    db
      .select()
      .from(adHouseEarnings)
      .where(and(gte(adHouseEarnings.day, firstDay), lte(adHouseEarnings.day, lastDay))),
    db
      .select()
      .from(adHouseEarnings)
      .where(eq(adHouseEarnings.status, 'held_review'))
      .orderBy(desc(adHouseEarnings.day), desc(adHouseEarnings.id))
      .limit(50),
    db
      .select()
      .from(adHouseEarnings)
      .orderBy(desc(adHouseEarnings.day), desc(adHouseEarnings.id))
      .limit(50),
  ])

  const sceneIds = [...new Set(monthRows.map((r) => r.sceneId))]
  const sceneRows = sceneIds.length
    ? await db.select({ id: scenes.id, name: scenes.name }).from(scenes).where(inArray(scenes.id, sceneIds))
    : []
  const sceneNames = new Map(sceneRows.map((s) => [s.id, s.name]))

  const bySceneMap = new Map<string, { sceneId: string; sceneName: string; monthViews: number; monthEarnedCents: number; heldCents: number; capCents: number }>()
  for (const r of monthRows) {
    let entry = bySceneMap.get(r.sceneId)
    if (!entry) {
      entry = {
        sceneId: r.sceneId,
        sceneName: sceneNames.get(r.sceneId) ?? 'Scene',
        monthViews: 0,
        monthEarnedCents: 0,
        heldCents: 0,
        capCents: config.houseMonthlySceneCapCents,
      }
      bySceneMap.set(r.sceneId, entry)
    }
    entry.monthViews += r.verifiedOnScreenViews
    if (r.status === 'accrued' || r.status === 'paid') entry.monthEarnedCents += r.earnedCents
    if (r.status === 'held_review') entry.heldCents += r.earnedCents
  }

  return {
    rate,
    byScene: [...bySceneMap.values()].sort((a, b) => b.monthEarnedCents - a.monthEarnedCents),
    flagged: await hydrateRows(flaggedRows),
    recent: await hydrateRows(recentRows),
  }
}

export async function reviewFlaggedHouseEarning(
  id: number,
  decision: 'approve' | 'reject',
  reviewerId: string,
): Promise<HouseEarningRow | null> {
  const [existing] = await db.select().from(adHouseEarnings).where(eq(adHouseEarnings.id, id)).limit(1)
  if (!existing) return null
  const now = new Date()
  const [updated] = await db
    .update(adHouseEarnings)
    .set({
      status: 'accrued',
      earnedCents: decision === 'approve' ? existing.earnedCents : 0,
      flagReason: decision === 'approve' ? null : `rejected_review:${existing.flagReason ?? 'abuse'}`,
      reviewedBy: reviewerId,
      reviewedAt: now,
    })
    .where(eq(adHouseEarnings.id, id))
    .returning()

  if (updated && decision === 'approve' && updated.earnedCents > 0 && updated.ownerUserId) {
    const config = await getAdPricingConfig()
    const availableAt = new Date(now.getTime() + config.payoutHoldDays * 86_400_000)
    await recordCreatorEarning(
      {
        userId: updated.ownerUserId,
        source: 'house_ad',
        referenceType: 'ad_house_earning',
        referenceId: String(updated.id),
        grossCents: updated.earnedCents,
        feeBps: 0,
        description: `House-ad earnings approved (${updated.day}, ${updated.verifiedOnScreenViews} verified views)`,
        availableAt,
        metadata: {
          day: updated.day,
          sceneId: updated.sceneId,
          elementId: updated.elementId,
          views: updated.verifiedOnScreenViews,
          reviewedBy: reviewerId,
        },
      },
      now,
    )
  }

  return updated ? (await hydrateRows([updated]))[0] : null
}
