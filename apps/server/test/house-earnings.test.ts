import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_AD_PRICING_CONFIG } from '@virvixr/shared'
import {
  computeEffectiveHouseRate,
  countQualifyingViewsForDay,
  settleHouseEarningsForDay,
} from '../src/ads/house-earnings.js'
import { normalizePricingConfig } from '../src/ads/pricing.js'
import { selectAdsForElements } from '../src/ads/select.js'
import { db } from '../src/db/connection.js'
import { adCreatives, adEvents, adHouseEarnings, adPlacements, ads, sceneElements } from '../src/db/schema.js'
import { eq } from 'drizzle-orm'
import { resetDb } from './helpers/db.js'
import { createElement, createScene, createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

describe('LIV-62: House-ad earnings, opt-in, budget caps, and abuse review', () => {
  it('computes house rate strictly below paid owner rate for both network-average and interim-floor modes', () => {
    const cfg = normalizePricingConfig(DEFAULT_AD_PRICING_CONFIG)

    const avgRate = computeEffectiveHouseRate(
      {
        calculable: true,
        windowDays: 30,
        activePaidCampaigns: 4,
        verifiedOnScreenViews: 10_000,
        grossCpmCents: 2000,
        ownerRateCpmCents: 1800,
        fallbackFloorOwnerRateCpmCents: 720,
        effectiveOwnerRateCpmCents: 1800,
        minCampaignsRequired: 3,
        minViewsRequired: 1000,
      },
      cfg,
    )
    expect(avgRate.source).toBe('network_average')
    // 35% of 1800 = 630 cents ($6.30 CPM), strictly less than 1800
    expect(avgRate.rateCpmCents).toBe(Math.round(1800 * (cfg.houseSharePct / 100)))
    expect(avgRate.rateCpmCents).toBeLessThan(1800)

    const interim = computeEffectiveHouseRate(
      {
        calculable: false,
        windowDays: 30,
        activePaidCampaigns: 0,
        verifiedOnScreenViews: 0,
        grossCpmCents: null,
        ownerRateCpmCents: null,
        fallbackFloorOwnerRateCpmCents: 720,
        effectiveOwnerRateCpmCents: 720,
        minCampaignsRequired: 3,
        minViewsRequired: 1000,
      },
      cfg,
    )
    expect(interim.source).toBe('interim_floor')
    expect(interim.rateCpmCents).toBe(cfg.houseInterimFloorCpmCents)
    expect(interim.rateCpmCents).toBeLessThan(720)
  })

  describe('Database, selection, settlement, and HTTP routes', () => {
    let app: Awaited<ReturnType<typeof testApp>>
    let admin: TestUser
    let creator: TestUser
    let otherCreator: TestUser

    beforeEach(async () => {
      await resetDb()
      app = await testApp()
      admin = await createUser({ role: 'admin', name: 'Admin' })
      creator = await createUser({ role: 'creator', name: 'Creator' })
      otherCreator = await createUser({ role: 'creator', name: 'Other Creator' })
    })

    afterEach(async () => {
      await app.close()
    })

    const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })

    async function seedAd(opts: { name: string; kind: 'house' | 'partner'; cpmCents?: number }) {
      const [ad] = await db
        .insert(ads)
        .values({
          name: opts.name,
          kind: opts.kind,
          clickUrl: 'https://virvi.io',
          reviewStatus: 'approved',
          audience: 'family',
          cpmCents: opts.cpmCents ?? null,
        })
        .returning()
      await db.insert(adCreatives).values({
        adId: ad.id,
        shape: '16:9',
        kind: 'image',
        url: 'https://cdn.virvi.io/ad.png',
        width: 1920,
        height: 1080,
        bytes: 10_000,
        mime: 'image/png',
        storageKey: `ads/${ad.id}.png`,
      })
      return ad
    }

    it('uses identical counting code for house and partner views, preserves paid-first fill order, and respects opt-out', async () => {
      const { scene, preset } = await createScene(creator, 'Metro Plaza')
      const el = await createElement(preset.id, {
        type: 'ad_space',
        name: 'Entry Screen',
        properties: { shape: '16:9', formats: 'both' },
      })

      const houseAd = await seedAd({ name: 'Virvi House Ad', kind: 'house' })
      const paidAd = await seedAd({ name: 'Paid Brand Ad', kind: 'partner', cpmCents: 2000 })
      await db.insert(adPlacements).values({ adId: paidAd.id, elementId: el.id })

      const now = new Date('2026-12-01T12:00:00Z')
      // Paid campaign wins over house ad
      const pickedWithPaid = await selectAdsForElements(scene.id, [el.id], now)
      expect(pickedWithPaid[el.id].ads).toHaveLength(1)
      expect(pickedWithPaid[el.id].ads[0].adId).toBe(paidAd.id)

      // Remove paid ad -> house ad fills when opted in (default true)
      await db.delete(ads).where(eq(ads.id, paidAd.id))
      const pickedHouse = await selectAdsForElements(scene.id, [el.id], now)
      expect(pickedHouse[el.id].ads).toHaveLength(1)
      expect(pickedHouse[el.id].ads[0].adId).toBe(houseAd.id)

      // Opt out via owner API -> house ad is suppressed
      const optOut = await app.inject({
        method: 'PUT',
        url: `/api/ad-spaces/${el.id}/content`,
        headers: as(creator),
        payload: { content: 'family', allowHouseAds: false },
      })
      expect(optOut.statusCode).toBe(200)
      expect(optOut.json().space.allowHouseAds).toBe(false)

      const pickedWhenOptedOut = await selectAdsForElements(scene.id, [el.id], now)
      expect(pickedWhenOptedOut[el.id].ads).toHaveLength(0)

      // Re-seed partner ad to compare identical counting query for house vs partner
      const paidAd2 = await seedAd({ name: 'Paid Brand Ad 2', kind: 'partner', cpmCents: 2000 })
      const day = '2026-12-01'
      for (let i = 0; i < 6; i++) {
        await db.insert(adEvents).values([
          { adId: houseAd.id, elementId: el.id, sceneId: scene.id, day, occurredAt: now, level: 'on_screen', viewerKey: `w-house-${i}`, verified: true, house: true },
          { adId: paidAd2.id, elementId: el.id, sceneId: scene.id, day, occurredAt: now, level: 'on_screen', viewerKey: `w-paid-${i}`, verified: true, house: false },
        ])
      }
      // Unverified guests and in_scene events should be ignored identically by both
      await db.insert(adEvents).values([
        { adId: houseAd.id, elementId: el.id, sceneId: scene.id, day, occurredAt: now, level: 'on_screen', viewerKey: 'guest-1', verified: false, house: true },
        { adId: paidAd2.id, elementId: el.id, sceneId: scene.id, day, occurredAt: now, level: 'on_screen', viewerKey: 'guest-2', verified: false, house: false },
        { adId: houseAd.id, elementId: el.id, sceneId: scene.id, day, occurredAt: now, level: 'in_scene', viewerKey: 'w-in-1', verified: true, house: true },
        { adId: paidAd2.id, elementId: el.id, sceneId: scene.id, day, occurredAt: now, level: 'in_scene', viewerKey: 'w-in-2', verified: true, house: false },
      ])

      const [houseCounts, paidCounts] = await Promise.all([
        countQualifyingViewsForDay(day, { house: true }),
        countQualifyingViewsForDay(day, { house: false }),
      ])
      expect(houseCounts).toHaveLength(1)
      expect(paidCounts).toHaveLength(1)
      expect(houseCounts[0].verifiedOnScreenViews).toBe(6)
      expect(paidCounts[0].verifiedOnScreenViews).toBe(6)
      expect(houseCounts[0].distinctWallets).toBe(6)
      expect(paidCounts[0].distinctWallets).toBe(6)
    })

    it('settles house earnings with immutable rates, enforces scene/network caps, flags wallet hopping, and supports admin review', async () => {
      const { scene: scene1, preset: preset1 } = await createScene(creator, 'Venue Alpha')
      const el1 = await createElement(preset1.id, { type: 'ad_space', name: 'Wall A', properties: { shape: '16:9', formats: 'both' } })
      const hiddenEl = await createElement(preset1.id, { type: 'ad_space', name: 'Hidden Wall', properties: { shape: '16:9', formats: 'both' } })
      await db.update(sceneElements).set({ enabled: false }).where(eq(sceneElements.id, hiddenEl.id))

      const { scene: scene2, preset: preset2 } = await createScene(otherCreator, 'Venue Beta')
      const el2 = await createElement(preset2.id, { type: 'ad_space', name: 'Wall B', properties: { shape: '16:9', formats: 'both' } })

      const houseAd = await seedAd({ name: 'Virvi Network', kind: 'house' })

      // Configure small caps so we can exercise partial cap + budget exhaustion cleanly:
      // interim floor = $2.00 CPM (200 cents), scene cap = $1.50 (150 cents), network budget = $2.00 (200 cents), min wallets = 5
      const saveCfg = await app.inject({
        method: 'PUT',
        url: '/api/admin/ads/pricing',
        headers: as(admin),
        payload: {
          ...DEFAULT_AD_PRICING_CONFIG,
          houseInterimFloorCpmCents: 200,
          houseMonthlySceneCapCents: 150,
          houseMonthlyNetworkBudgetCents: 200,
          houseMinDistinctWalletsPerDay: 5,
          houseMaxScenesPerWalletPerDay: 3,
        },
      })
      expect(saveCfg.statusCode).toBe(200)

      // Day 1: 4 wallets on el1 (< min 5) -> 0 cents; hiddenEl has 10 wallets -> excluded completely
      const day1 = '2026-12-01'
      const d1At = new Date('2026-12-01T12:00:00Z')
      for (let i = 0; i < 4; i++) {
        await db.insert(adEvents).values({ adId: houseAd.id, elementId: el1.id, sceneId: scene1.id, day: day1, occurredAt: d1At, level: 'on_screen', viewerKey: `d1-w${i}`, verified: true, house: true })
      }
      for (let i = 0; i < 10; i++) {
        await db.insert(adEvents).values({ adId: houseAd.id, elementId: hiddenEl.id, sceneId: scene1.id, day: day1, occurredAt: d1At, level: 'on_screen', viewerKey: `d1-h${i}`, verified: true, house: true })
      }
      const res1 = await settleHouseEarningsForDay(day1, new Date('2026-12-02T01:00:00Z'))
      expect(res1.settledRows).toBe(1) // hiddenEl excluded
      expect(res1.accruedCents).toBe(0) // below min wallets

      // Day 2: 1000 distinct verified views on el1 -> raw = 200 cents, capped to scene cap 150 cents!
      const day2 = '2026-12-02'
      const d2At = new Date('2026-12-02T12:00:00Z')
      const day2Rows = Array.from({ length: 1000 }, (_, i) => ({
        adId: houseAd.id,
        elementId: el1.id,
        sceneId: scene1.id,
        day: day2,
        occurredAt: d2At,
        level: 'on_screen' as const,
        viewerKey: `d2-w${i}`,
        verified: true,
        house: true,
      }))
      await db.insert(adEvents).values(day2Rows)
      const res2 = await settleHouseEarningsForDay(day2, new Date('2026-12-03T01:00:00Z'))
      expect(res2.rateCpmCents).toBe(200)
      expect(res2.accruedCents).toBe(150)

      // Change interim floor to 400 cents and re-run day2 -> past earnings MUST remain 150 cents at 200 CPM
      await app.inject({
        method: 'PUT',
        url: '/api/admin/ads/pricing',
        headers: as(admin),
        payload: {
          ...DEFAULT_AD_PRICING_CONFIG,
          houseInterimFloorCpmCents: 400,
          houseMonthlySceneCapCents: 150,
          houseMonthlyNetworkBudgetCents: 200,
          houseMinDistinctWalletsPerDay: 5,
          houseMaxScenesPerWalletPerDay: 3,
        },
      })
      const rerun2 = await settleHouseEarningsForDay(day2, new Date('2026-12-03T02:00:00Z'))
      expect(rerun2.settledRows).toBe(0)
      const [row2] = await db.select().from(adHouseEarnings).where(eq(adHouseEarnings.day, day2))
      expect(row2.rateCpmCents).toBe(200)
      expect(row2.earnedCents).toBe(150)

      // Day 3: 500 views on el2 at 400 CPM -> raw = 200 cents, remaining network budget = 50 cents -> accrued 50 cents (network budget now 200/200!)
      const day3 = '2026-12-03'
      const d3At = new Date('2026-12-03T12:00:00Z')
      await db.insert(adEvents).values(
        Array.from({ length: 500 }, (_, i) => ({
          adId: houseAd.id,
          elementId: el2.id,
          sceneId: scene2.id,
          day: day3,
          occurredAt: d3At,
          level: 'on_screen' as const,
          viewerKey: `d3-w${i}`,
          verified: true,
          house: true,
        })),
      )
      const res3 = await settleHouseEarningsForDay(day3, new Date('2026-12-04T01:00:00Z'))
      expect(res3.accruedCents).toBe(50)

      // Day 4: Network budget is exhausted -> earnings row marked budget_exhausted (0 cents), yet house ads STILL display!
      const day4 = '2026-12-04'
      const d4At = new Date('2026-12-04T12:00:00Z')
      await db.insert(adEvents).values(
        Array.from({ length: 500 }, (_, i) => ({
          adId: houseAd.id,
          elementId: el2.id,
          sceneId: scene2.id,
          day: day4,
          occurredAt: d4At,
          level: 'on_screen' as const,
          viewerKey: `d4-w${i}`,
          verified: true,
          house: true,
        })),
      )
      const res4 = await settleHouseEarningsForDay(day4, new Date('2026-12-05T01:00:00Z'))
      expect(res4.budgetExhaustedRows).toBe(1)
      expect(res4.accruedCents).toBe(0)
      const stillShowsHouse = await selectAdsForElements(scene2.id, [el2.id], d4At)
      expect(stillShowsHouse[el2.id].ads).toHaveLength(1)
      expect(stillShowsHouse[el2.id].ads[0].adId).toBe(houseAd.id)

      // Day 5: Wallet hopping abuse across 3 scenes (>= houseMaxScenesPerWalletPerDay=3) -> held_review
      const { scene: scene3, preset: preset3 } = await createScene(otherCreator, 'Venue Gamma')
      const el3 = await createElement(preset3.id, { type: 'ad_space', name: 'Wall C', properties: { shape: '16:9', formats: 'both' } })
      const day5 = '2026-12-05'
      const d5At = new Date('2026-12-05T12:00:00Z')
      // 10 hopping wallets hit all 3 scenes (10 * 400 / 1000 = 4 cents each, 100% hopping)
      for (let i = 0; i < 10; i++) {
        await db.insert(adEvents).values([
          { adId: houseAd.id, elementId: el1.id, sceneId: scene1.id, day: day5, occurredAt: d5At, level: 'on_screen', viewerKey: `hop-${i}`, verified: true, house: true },
          { adId: houseAd.id, elementId: el2.id, sceneId: scene2.id, day: day5, occurredAt: d5At, level: 'on_screen', viewerKey: `hop-${i}`, verified: true, house: true },
          { adId: houseAd.id, elementId: el3.id, sceneId: scene3.id, day: day5, occurredAt: d5At, level: 'on_screen', viewerKey: `hop-${i}`, verified: true, house: true },
        ])
      }
      // Make sure el3 has 1000 views from those hopping wallets by adding 990 non-hopping or more hopping wallets — use 250 hopping wallets across 3 scenes?
      // Actually 10 views * 400 / 1000 = 4 cents (already > 0 cents!)
      const res5 = await settleHouseEarningsForDay(day5, new Date('2026-12-06T01:00:00Z'))
      expect(res5.heldCents).toBeGreaterThan(0)

      // HTTP API checks: non-admin forbidden on admin endpoints
      expect((await app.inject({ method: 'GET', url: '/api/admin/ads/house-earnings', headers: as(creator) })).statusCode).toBe(403)
      expect((await app.inject({ method: 'POST', url: '/api/admin/ads/house-earnings/settle', headers: as(creator), payload: { day: day5 } })).statusCode).toBe(403)

      // Owner sees their own house earnings summary
      const ownerRes = await app.inject({ method: 'GET', url: '/api/ad-spaces/house-earnings', headers: as(creator) })
      expect(ownerRes.statusCode).toBe(200)
      const ownerData = ownerRes.json().earnings
      expect(ownerData.accruedUnpaidCents).toBe(150)
      expect(ownerData.heldForReviewCents).toBeGreaterThan(0)
      expect(ownerData.rate.networkBudgetExhausted).toBe(true)

      // Admin sees flagged rows and rejects one
      const adminRes = await app.inject({ method: 'GET', url: '/api/admin/ads/house-earnings', headers: as(admin) })
      expect(adminRes.statusCode).toBe(200)
      const flagged = adminRes.json().house.flagged
      expect(flagged.length).toBeGreaterThanOrEqual(3)

      const firstFlagged = flagged[0]
      const rejectRes = await app.inject({
        method: 'POST',
        url: `/api/admin/ads/house-earnings/${firstFlagged.id}/review`,
        headers: as(admin),
        payload: { decision: 'reject' },
      })
      expect(rejectRes.statusCode).toBe(200)
      expect(rejectRes.json().row.earnedCents).toBe(0)
      expect(rejectRes.json().row.flagReason).toContain('rejected_review')
    })
  })
})
