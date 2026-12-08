import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AD_OWNER_SHARE, DEFAULT_AD_PRICING_CONFIG } from '@virvixr/shared'
import {
  computeNetworkAveragePaidRate,
  computeSpaceQuote,
  computeTrafficQualityMultiplier,
  computeVenueNetworkRates,
  inferVenueType,
  normalizePricingConfig,
} from '../src/ads/pricing.js'
import { db } from '../src/db/connection.js'
import { adDailySpace, ads } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { createElement, createScene, createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

describe('LIV-63: Ad pricing engine, network average paid rate, and admin API', () => {
  it('enforces network buys cheaper than specific spaces, engagement multipliers, and rental minimum-data rules', () => {
    const cfg = normalizePricingConfig(DEFAULT_AD_PRICING_CONFIG)
    const venueRates = computeVenueNetworkRates(cfg)

    const clubRate = venueRates.find((v) => v.venueType === 'nightclub')!
    const generalRate = venueRates.find((v) => v.venueType === 'general')!
    expect(clubRate.networkCpmCents).toBeGreaterThan(generalRate.networkCpmCents)
    expect(clubRate.ownerCpmCents).toBe(Math.round(clubRate.networkCpmCents * AD_OWNER_SHARE))

    // Neutral multiplier for low-data space
    expect(computeTrafficQualityMultiplier({ verifiedOnScreenViews: 20, lookRate: 0.9, clickRate: 0.2, avgLookMs: 8000 })).toBe(1.0)
    // High engagement raises multiplier (capped at 1.6x)
    const highMult = computeTrafficQualityMultiplier({ verifiedOnScreenViews: 500, lookRate: 0.65, clickRate: 0.08, avgLookMs: 6000 })
    expect(highMult).toBeGreaterThan(1.3)
    expect(highMult).toBeLessThanOrEqual(1.6)

    // Space with < 2 weeks data is ineligible for standalone rental
    const newSpace = computeSpaceQuote({
      elementId: '11111111-1111-4111-8111-111111111111',
      sceneId: '22222222-2222-4222-8222-222222222222',
      sceneName: 'Neon Nightclub',
      elementName: 'Stage Billboard',
      venueType: inferVenueType({ name: 'Neon Nightclub' }),
      daysWithData: 5,
      weeksWithData: 0.7,
      verifiedOnScreenViews: 300,
      verifiedLookViews: 120,
      verifiedClicks: 10,
      avgLookMs: 3200,
      lookRate: 0.4,
      clickRate: 0.033,
      weeklyOnScreenViews: 300,
    }, cfg, venueRates)
    expect(newSpace.venueType).toBe('nightclub')
    expect(newSpace.specificCpmCents).toBeGreaterThan(newSpace.networkCpmCents)
    expect(newSpace.rentalEligible).toBe(false)
    expect(newSpace.weeklyRentalCents).toBeNull()
    expect(newSpace.rentalIneligibleReason).toContain('2 weeks')

    // Space with >= 2 weeks & >= 100 views/week gets an explainable weekly rental price
    const matureSpace = computeSpaceQuote({
      ...newSpace.traffic,
      daysWithData: 21,
      weeksWithData: 3.0,
      verifiedOnScreenViews: 3000,
      weeklyOnScreenViews: 1000,
    }, cfg, venueRates)
    expect(matureSpace.rentalEligible).toBe(true)
    expect(matureSpace.weeklyRentalCents).toBeGreaterThan(matureSpace.specificCpmCents)
    expect(matureSpace.inputs.summary).toContain('Network')
  })

  it('computes the 90/10 network average paid owner rate and falls back to floor below minimum data', () => {
    const cfg = normalizePricingConfig(DEFAULT_AD_PRICING_CONFIG)

    const tooFewCampaigns = computeNetworkAveragePaidRate([
      { adId: 'a1', cpmCents: 2000, verifiedOnScreenViews: 5000 },
      { adId: 'a2', cpmCents: 1800, verifiedOnScreenViews: 5000 },
    ], cfg)
    expect(tooFewCampaigns.calculable).toBe(false)
    expect(tooFewCampaigns.ownerRateCpmCents).toBeNull()
    expect(tooFewCampaigns.effectiveOwnerRateCpmCents).toBe(Math.round(cfg.floorCpmCents * AD_OWNER_SHARE))

    const qualifying = computeNetworkAveragePaidRate([
      { adId: 'a1', cpmCents: 1000, verifiedOnScreenViews: 1000 },
      { adId: 'a2', cpmCents: 2000, verifiedOnScreenViews: 1000 },
      { adId: 'a3', cpmCents: 3000, verifiedOnScreenViews: 2000 },
    ], cfg)
    // Weighted gross = (1000*1000 + 2000*1000 + 3000*2000) / 4000 = 2250 cents; 90% owner share = 2025 cents
    expect(qualifying.calculable).toBe(true)
    expect(qualifying.grossCpmCents).toBe(2250)
    expect(qualifying.ownerRateCpmCents).toBe(2025)
    expect(qualifying.effectiveOwnerRateCpmCents).toBe(2025)
  })

  describe('HTTP endpoints', () => {
    let app: Awaited<ReturnType<typeof testApp>>
    let admin: TestUser
    let creator: TestUser

    beforeEach(async () => {
      await resetDb()
      app = await testApp()
      admin = await createUser({ role: 'admin', name: 'Admin' })
      creator = await createUser({ role: 'creator', name: 'Creator' })
    })

    afterEach(async () => {
      await app.close()
    })

    const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })

    it('serves public rate card, restricts admin pricing routes to admins, persists overrides, and records snapshots', async () => {
      const { scene, preset } = await createScene(creator, 'Pulse Nightclub')
      const el = await createElement(preset.id, { type: 'ad_space', name: 'Main Billboard', properties: { shape: '16:9', formats: 'both' } })

      // Seed 3 paid partner campaigns across 15+ days to verify DB aggregation
      const today = new Date().toISOString().slice(0, 10)
      const oldDay = new Date(Date.now() - 16 * 86_400_000).toISOString().slice(0, 10)
      for (const [idx, cpm] of [1500, 2000, 2500].entries()) {
        const [ad] = await db.insert(ads).values({
          name: `Paid Campaign ${idx + 1}`,
          kind: 'partner',
          clickUrl: 'https://brand.example',
          reviewStatus: 'approved',
          audience: 'family',
          cpmCents: cpm,
        }).returning()
        await db.insert(adDailySpace).values([
          { adId: ad.id, elementId: el.id, sceneId: scene.id, day: oldDay, level: 'on_screen', verified: true, views: 250, lookMsSum: 0, lookCount: 0 },
          { adId: ad.id, elementId: el.id, sceneId: scene.id, day: today, level: 'on_screen', verified: true, views: 250, lookMsSum: 0, lookCount: 0 },
          { adId: ad.id, elementId: el.id, sceneId: scene.id, day: today, level: 'look', verified: true, views: 100, lookMsSum: 350_000, lookCount: 100 },
        ])
      }

      // Public rate card requires no auth
      const pub = await app.inject({ method: 'GET', url: '/api/ads/pricing' })
      expect(pub.statusCode).toBe(200)
      expect(pub.json().pricing.ownerShare).toBe(0.9)
      expect(pub.json().pricing.venueRates).toHaveLength(6)

      // Non-admin blocked from admin pricing
      expect((await app.inject({ method: 'GET', url: '/api/admin/ads/pricing', headers: as(creator) })).statusCode).toBe(403)

      // Admin sees live calculated network average paid rate (weighted average of 1500, 2000, 2500 = 2000; 90% = 1800)
      const initial = await app.inject({ method: 'GET', url: '/api/admin/ads/pricing', headers: as(admin) })
      expect(initial.statusCode).toBe(200)
      const p1 = initial.json().pricing
      expect(p1.networkAverage.calculable).toBe(true)
      expect(p1.networkAverage.grossCpmCents).toBe(2000)
      expect(p1.networkAverage.ownerRateCpmCents).toBe(1800)
      expect(p1.spaces).toHaveLength(1)
      expect(p1.spaces[0].venueType).toBe('nightclub')
      expect(p1.spaces[0].rentalEligible).toBe(true)

      // Admin saves floor + manual space override and automatically writes an audit snapshot
      const updated = await app.inject({
        method: 'PUT',
        url: '/api/admin/ads/pricing',
        headers: as(admin),
        payload: {
          ...p1.config,
          floorCpmCents: 1000,
          startingNetworkCpmCents: 1500,
          spaceOverridesCents: { [el.id]: { cpmCents: 3200, weeklyRentalCents: 9900 } },
        },
      })
      expect(updated.statusCode).toBe(200)
      const p2 = updated.json().pricing
      expect(p2.config.floorCpmCents).toBe(1000)
      expect(p2.spaces[0].specificCpmCents).toBe(3200)
      expect(p2.spaces[0].specificOverride).toBe(true)
      expect(p2.spaces[0].weeklyRentalCents).toBe(9900)
      expect(p2.snapshots.length).toBeGreaterThanOrEqual(1)

      // Manual snapshot endpoint also works
      const snap = await app.inject({
        method: 'POST',
        url: '/api/admin/ads/pricing/snapshot',
        headers: as(admin),
        payload: { reason: 'Weekly pricing audit' },
      })
      expect(snap.statusCode).toBe(201)
      expect(snap.json().snapshot.reason).toBe('Weekly pricing audit')
    })
  })
})
