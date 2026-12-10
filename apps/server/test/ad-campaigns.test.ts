import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { adCampaigns, adEvents, adPlacements, ads } from '../src/db/schema.js'
import { handleWebhookEvent, setStripe } from '../src/integrations/stripe.js'
import { recordReview } from '../src/ads/review.js'
import { resetDb } from './helpers/db.js'
import { createElement, createScene, createUser, testApp, tokenFor } from './helpers/factories.js'

function mockStripe() {
  const createdSessions: any[] = []
  setStripe({
    checkout: {
      sessions: {
        create: async (args: any) => {
          const id = `cs_test_ad_${createdSessions.length + 1}`
          createdSessions.push({ id, args })
          return { id, url: `https://checkout.stripe.test/c/${id}` }
        },
      },
    },
  })
  return { createdSessions }
}

describe('Self-serve Ad Campaign Buying (LIV-25 Step 3)', () => {
  beforeEach(async () => {
    await resetDb()
  })

  afterEach(() => {
    setStripe(null)
  })

  it('serves live public inventory without private owner data', async () => {
    const app = await testApp()
    const host = await createUser({ email: 'secret-owner@example.com' })
    const { preset } = await createScene(host, 'Neon Nightclub')
    await createElement(preset.id, {
      name: 'Main Stage Screen',
      type: 'ad_space',
      properties: { shape: '16:9', formats: 'both' },
    })

    const res = await app.inject({ method: 'GET', url: '/api/ads/inventory' })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.inventory.totalSpaces).toBe(1)
    expect(body.inventory.spaces).toHaveLength(1)
    expect(body.inventory.spaces[0]).toMatchObject({
      sceneName: 'Neon Nightclub',
      elementName: 'Main Stage Screen',
      venueType: 'nightclub',
      shape: '16:9',
      formats: 'both',
    })
    expect(JSON.stringify(body)).not.toContain('secret-owner@example.com')
    expect(JSON.stringify(body)).not.toContain(host.id)
    await app.close()
  })

  it('creates a network campaign with server-locked pricing, completes Stripe checkout idempotently, activates on approval, and reports 4-level metrics', async () => {
    const { createdSessions } = mockStripe()
    const app = await testApp()

    const host = await createUser()
    const { scene, preset } = await createScene(host, 'Neon Nightclub')
    const space = await createElement(preset.id, {
      name: 'Stage Billboard',
      type: 'ad_space',
      properties: { shape: '16:9', formats: 'both' },
    })

    const buyer = await createUser({ email: 'buyer@brand.example' })
    const buyerToken = await tokenFor(buyer)

    // Create network buy targeting nightclubs ($100 budget)
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/ads/campaigns',
      headers: { authorization: `Bearer ${buyerToken}` },
      payload: {
        name: 'Summer Launch 2026',
        clickUrl: 'https://brand.example/summer',
        buyKind: 'network',
        venueTypes: ['nightclub'],
        audience: 'family',
        budgetCents: 10000,
        creatives: [{ shape: '16:9', kind: 'image', url: 'https://cdn.brand.example/banner.png' }],
      },
    })
    expect(createRes.statusCode).toBe(201)
    const checkout = createRes.json()
    expect(checkout.budgetCents).toBe(10000)
    expect(checkout.cpmCents).toBeGreaterThanOrEqual(800)
    expect(checkout.url).toContain('https://checkout.stripe.test/c/')
    expect(createdSessions).toHaveLength(1)
    expect(createdSessions[0].args.metadata.kind).toBe('ad_campaign')

    // Verify placement was auto-created for the matching nightclub space
    const placements = await db.select().from(adPlacements).where(eq(adPlacements.adId, checkout.adId))
    expect(placements.map((p) => p.elementId)).toEqual([space.id])

    // Before payment: campaign is pending_payment, ad is paused, hidden from admin review queue, and cannot be approved yet
    const [beforeAd] = await db.select().from(ads).where(eq(ads.id, checkout.adId))
    expect(beforeAd.status).toBe('paused')
    expect(beforeAd.reviewStatus).toBe('pending')

    const admin = await createUser({ role: 'admin' })
    const adminToken = await tokenFor(admin)
    const unpaidQueue = await app.inject({
      method: 'GET',
      url: '/api/admin/ads?review=pending',
      headers: { authorization: `Bearer ${adminToken}` },
    })
    expect(unpaidQueue.statusCode).toBe(200)
    expect(unpaidQueue.json().ads.map((a: any) => a.id)).not.toContain(checkout.adId)

    const unpaidApprove = await app.inject({
      method: 'POST',
      url: `/api/admin/ads/${checkout.adId}/review`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { decision: 'approved', audience: 'family' },
    })
    expect(unpaidApprove.statusCode).toBe(409)
    expect(unpaidApprove.json().error).toBe('campaign_unpaid')

    // Complete Stripe Checkout webhook (and replay twice to verify idempotency)
    const event = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: createdSessions[0].id,
          payment_status: 'paid',
          payment_intent: 'pi_ad_test_1',
          metadata: {
            kind: 'ad_campaign',
            campaignId: checkout.campaignId,
            adId: checkout.adId,
            buyerId: buyer.id,
          },
        },
      },
    }
    await handleWebhookEvent(event)
    await handleWebhookEvent(event)

    const [paidCampaign] = await db.select().from(adCampaigns).where(eq(adCampaigns.id, checkout.campaignId))
    expect(paidCampaign.status).toBe('pending_review')
    expect(paidCampaign.paidAt).not.toBeNull()
    expect(paidCampaign.stripePaymentIntentId).toBe('pi_ad_test_1')

    // Paid campaign now appears in admin review queue
    const paidQueue = await app.inject({
      method: 'GET',
      url: '/api/admin/ads?review=pending',
      headers: { authorization: `Bearer ${adminToken}` },
    })
    expect(paidQueue.statusCode).toBe(200)
    expect(paidQueue.json().ads.map((a: any) => a.id)).toContain(checkout.adId)

    // Admin approves the ad in the Step 2 review queue -> campaign becomes active
    const reviewRes = await recordReview(checkout.adId, { decision: 'approved', audience: 'family' }, { kind: 'human', userId: admin.id })
    expect(reviewRes).toBe('ok')

    const [activeCampaign] = await db.select().from(adCampaigns).where(eq(adCampaigns.id, checkout.campaignId))
    expect(activeCampaign.status).toBe('active')

    // Seed verified 4-level ad events and verify buyer report
    const today = new Date().toISOString().slice(0, 10)
    await db.insert(adEvents).values([
      { adId: checkout.adId, elementId: space.id, sceneId: scene.id, level: 'scene', day: today, viewerKey: 'h:v1', verified: true, house: false, occurredAt: new Date() },
      { adId: checkout.adId, elementId: space.id, sceneId: scene.id, level: 'screen', day: today, viewerKey: 'h:v1', verified: true, house: false, occurredAt: new Date() },
      { adId: checkout.adId, elementId: space.id, sceneId: scene.id, level: 'look', day: today, viewerKey: 'h:v1', verified: true, house: false, dwellMs: 3200, occurredAt: new Date() },
      { adId: checkout.adId, elementId: space.id, sceneId: scene.id, level: 'click', day: today, viewerKey: 'h:v1', verified: true, house: false, occurredAt: new Date() },
    ])

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/ads/campaigns',
      headers: { authorization: `Bearer ${buyerToken}` },
    })
    expect(listRes.statusCode).toBe(200)
    const { campaigns } = listRes.json()
    expect(campaigns).toHaveLength(1)
    expect(campaigns[0]).toMatchObject({
      id: checkout.campaignId,
      status: 'active',
      reviewStatus: 'approved',
      deliveredViews: 1,
    })
    expect(campaigns[0].report.totals).toMatchObject({ scene: 1, screen: 1, look: 1, click: 1 })
    expect(campaigns[0].report.avgLookMs).toBe(3200)

    // Buyer pauses and resumes their own campaign; another user cannot
    const otherUser = await createUser()
    const otherToken = await tokenFor(otherUser)
    const crossPause = await app.inject({
      method: 'POST',
      url: `/api/ads/campaigns/${checkout.campaignId}/pause`,
      headers: { authorization: `Bearer ${otherToken}` },
    })
    expect(crossPause.statusCode).toBe(404)

    const pauseRes = await app.inject({
      method: 'POST',
      url: `/api/ads/campaigns/${checkout.campaignId}/pause`,
      headers: { authorization: `Bearer ${buyerToken}` },
    })
    expect(pauseRes.statusCode).toBe(200)
    expect(pauseRes.json().campaign.status).toBe('paused')
    expect(pauseRes.json().campaign.adStatus).toBe('paused')

    const resumeRes = await app.inject({
      method: 'POST',
      url: `/api/ads/campaigns/${checkout.campaignId}/resume`,
      headers: { authorization: `Bearer ${buyerToken}` },
    })
    expect(resumeRes.statusCode).toBe(200)
    expect(resumeRes.json().campaign.status).toBe('active')
    expect(resumeRes.json().campaign.adStatus).toBe('active')

    await app.close()
  })

  it('rejects private/unsafe URLs, out-of-range budgets, and ineligible weekly rentals', async () => {
    mockStripe()
    const app = await testApp()
    const host = await createUser()
    const { preset } = await createScene(host, 'Quiet Gallery')
    const space = await createElement(preset.id, {
      name: 'Wall Frame',
      type: 'ad_space',
      properties: { shape: '1:1', formats: 'image' },
    })

    const buyer = await createUser()
    const buyerToken = await tokenFor(buyer)

    // SSRF / localhost clickUrl rejected
    const badUrl = await app.inject({
      method: 'POST',
      url: '/api/ads/campaigns',
      headers: { authorization: `Bearer ${buyerToken}` },
      payload: {
        name: 'Bad URL',
        clickUrl: 'https://127.0.0.1/internal',
        buyKind: 'network',
        budgetCents: 5000,
        creatives: [{ shape: '1:1', kind: 'image', url: 'https://cdn.brand.example/a.png' }],
      },
    })
    expect(badUrl.statusCode).toBe(400)
    expect(badUrl.json().error).toBe('invalid_click_url')

    // Below minimum budget ($25) rejected
    const lowBudget = await app.inject({
      method: 'POST',
      url: '/api/ads/campaigns',
      headers: { authorization: `Bearer ${buyerToken}` },
      payload: {
        name: 'Too Small',
        clickUrl: 'https://brand.example',
        buyKind: 'network',
        budgetCents: 500,
        creatives: [{ shape: '1:1', kind: 'image', url: 'https://cdn.brand.example/a.png' }],
      },
    })
    expect(lowBudget.statusCode).toBe(400)
    expect(lowBudget.json().error).toBe('invalid_budget')

    // Weekly rental on space without traffic history rejected
    const badRental = await app.inject({
      method: 'POST',
      url: '/api/ads/campaigns',
      headers: { authorization: `Bearer ${buyerToken}` },
      payload: {
        name: 'Rental Attempt',
        clickUrl: 'https://brand.example',
        buyKind: 'weekly_rental',
        targetElementIds: [space.id],
        rentalWeeks: 2,
        creatives: [{ shape: '1:1', kind: 'image', url: 'https://cdn.brand.example/a.png' }],
      },
    })
    expect(badRental.statusCode).toBe(400)
    expect(badRental.json().error).toBe('space_not_rental_eligible')

    await app.close()
  })
})
