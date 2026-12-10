import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { adEvents, ads, assetLibraryItems, assetPurchases, creatorLedgerEntries, creatorPayoutAccounts, creatorPayouts, sceneElements, users } from '../src/db/schema.js'
import { handleWebhookEvent, setStripe } from '../src/integrations/stripe.js'
import { settlePartnerAdEarningsForDay } from '../src/ads/house-earnings.js'
import {
  computeRevenueSplit,
  recordCreatorEarning,
} from '../src/payouts/service.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, testApp, tokenFor } from './helpers/factories.js'

describe('Unified Creator Payouts, Ledger & Stripe Connect (LIV-31)', () => {
  let app: FastifyInstance

  beforeEach(async () => {
    await resetDb()
    setStripe(null)
    app = await testApp()
  })

  afterEach(async () => {
    setStripe(null)
    await app.close()
  })

  it('computes exact integer revenue splits with configurable fee bps', () => {
    expect(computeRevenueSplit(10000, 1000)).toEqual({
      grossCents: 10000,
      platformFeeBps: 1000,
      platformFeeCents: 1000,
      netCents: 9000,
    })
    // Rounding integrity: fee + net always equals gross
    const odd = computeRevenueSplit(333, 1000)
    expect(odd.platformFeeCents + odd.netCents).toBe(333)
    expect(odd.platformFeeCents).toBe(33)
    expect(odd.netCents).toBe(300)
  })

  it('completes full Stripe Connect onboarding, webhook sync, idempotent earnings, payout request, transfer & refund/dispute flow', async () => {
    const creatorRow = await createUser({ email: 'creator@virvi.test', displayName: 'Creator One' })
    const adminRow = await createUser({ email: 'admin@virvi.test', displayName: 'Admin One' })
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, adminRow.id))
    const creator = { ...creatorRow, token: tokenFor(creatorRow) }
    const admin = { ...adminRow, token: tokenFor({ ...adminRow, role: 'admin' }) }

    const transferCalls: Array<{ params: any; opts: any }> = []
    let failNextTransfer = false
    let retrievedAccountState: any = {
      id: 'acct_test_123',
      charges_enabled: false,
      payouts_enabled: false,
      details_submitted: false,
      country: 'US',
      default_currency: 'usd',
      requirements: { currently_due: ['individual.ssn_last_4'], past_due: [], disabled_reason: null },
    }

    setStripe({
      accounts: {
        create: async () => retrievedAccountState,
        retrieve: async () => retrievedAccountState,
        createLoginLink: async (acctId: string) => ({ url: `https://connect.stripe.com/express/${acctId}` }),
      },
      accountLinks: {
        create: async (p: any) => ({ url: `https://connect.stripe.com/setup/${p.account}` }),
      },
      transfers: {
        create: async (params: any, opts: any) => {
          transferCalls.push({ params, opts })
          if (failNextTransfer) {
            failNextTransfer = false
            throw new Error('Insufficient platform balance')
          }
          return { id: `tr_test_${transferCalls.length}` }
        },
      },
    })

    // 1. Start Stripe Connect onboarding
    const onboard = await app.inject({
      method: 'POST',
      url: '/api/payouts/connect/onboard',
      headers: { authorization: `Bearer ${creator.token}` },
      payload: { country: 'US' },
    })
    expect(onboard.statusCode).toBe(200)
    expect(onboard.json().url).toBe('https://connect.stripe.com/setup/acct_test_123')
    expect(onboard.json().onboardingStatus).toBe('pending')

    // Express dashboard refused before onboarding details submitted
    const earlyDash = await app.inject({
      method: 'POST',
      url: '/api/payouts/connect/dashboard',
      headers: { authorization: `Bearer ${creator.token}` },
    })
    expect(earlyDash.statusCode).toBe(409)

    // 2. Record idempotent earnings across both Ad Platform & Asset Marketplace
    const e1 = await recordCreatorEarning({
      userId: creator.id,
      source: 'marketplace_sale',
      referenceType: 'asset_order',
      referenceId: 'order-1',
      grossCents: 5000, // $50 gross -> $45 net / $5 fee
      description: 'Cyberpunk Lounge Pack purchase',
    })
    expect(e1.created).toBe(true)
    expect(e1.entry.netCents).toBe(4500)
    expect(e1.entry.platformFeeCents).toBe(500)
    expect(e1.entry.receiptNumber).toMatch(/^VRV-\d{4}-[0-9A-F]{8}$/)

    // Duplicate reference is idempotent (no double-credit!)
    const e1Dup = await recordCreatorEarning({
      userId: creator.id,
      source: 'marketplace_sale',
      referenceType: 'asset_order',
      referenceId: 'order-1',
      grossCents: 5000,
      description: 'Duplicate order',
    })
    expect(e1Dup.created).toBe(false)
    expect(e1Dup.entry.id).toBe(e1.entry.id)

    // Pending ad earning with future clearing window
    const future = new Date(Date.now() + 7 * 86_400_000)
    const e2 = await recordCreatorEarning({
      userId: creator.id,
      source: 'ad_revenue',
      referenceType: 'ad_settlement',
      referenceId: '2026-12-09:space-1',
      grossCents: 2000, // $20 gross -> $18 net pending
      description: 'Partner ad impressions',
      availableAt: future,
    })
    expect(e2.entry.status).toBe('pending')

    // Payout blocked while Connect verification is incomplete
    const blockedReq = await app.inject({
      method: 'POST',
      url: '/api/payouts/request',
      headers: { authorization: `Bearer ${creator.token}` },
      payload: {},
    })
    expect(blockedReq.statusCode).toBe(409)
    expect(blockedReq.json().error).toBe('connect_incomplete')

    // 3. Stripe webhook `account.updated` marks KYC + tax verified
    retrievedAccountState = {
      id: 'acct_test_123',
      charges_enabled: true,
      payouts_enabled: true,
      details_submitted: true,
      country: 'US',
      default_currency: 'usd',
      requirements: { currently_due: [], past_due: [], disabled_reason: null },
    }
    await handleWebhookEvent({ type: 'account.updated', data: { object: retrievedAccountState } })

    const dashRes = await app.inject({
      method: 'POST',
      url: '/api/payouts/connect/dashboard',
      headers: { authorization: `Bearer ${creator.token}` },
    })
    expect(dashRes.statusCode).toBe(200)
    expect(dashRes.json().url).toBe('https://connect.stripe.com/express/acct_test_123')

    // Summary reflects available ($45) vs pending ($18)
    const sum1 = await app.inject({
      method: 'GET',
      url: '/api/payouts/summary',
      headers: { authorization: `Bearer ${creator.token}` },
    })
    expect(sum1.statusCode).toBe(200)
    expect(sum1.json().balance.availableCents).toBe(4500)
    expect(sum1.json().balance.pendingCents).toBe(1800)
    expect(sum1.json().balance.canRequestPayout).toBe(true)
    expect(sum1.json().account.taxFormStatus).toBe('verified')

    // 4. Below-minimum payout rejected ($10 < $25 default minimum)
    const tooSmall = await app.inject({
      method: 'POST',
      url: '/api/payouts/request',
      headers: { authorization: `Bearer ${creator.token}` },
      payload: { amountCents: 1000 },
    })
    expect(tooSmall.statusCode).toBe(400)
    expect(tooSmall.json().error).toBe('below_minimum')

    // 5. Admin places payout hold -> payout request rejected (403)
    const nonAdminHold = await app.inject({
      method: 'POST',
      url: `/api/admin/payouts/accounts/${creator.id}/hold`,
      headers: { authorization: `Bearer ${creator.token}` },
      payload: { hold: true, reason: 'hack' },
    })
    expect(nonAdminHold.statusCode).toBe(403)

    const holdOn = await app.inject({
      method: 'POST',
      url: `/api/admin/payouts/accounts/${creator.id}/hold`,
      headers: { authorization: `Bearer ${admin.token}` },
      payload: { hold: true, reason: 'Traffic quality audit' },
    })
    expect(holdOn.statusCode).toBe(200)

    const heldReq = await app.inject({
      method: 'POST',
      url: '/api/payouts/request',
      headers: { authorization: `Bearer ${creator.token}` },
      payload: {},
    })
    expect(heldReq.statusCode).toBe(403)
    expect(heldReq.json().error).toBe('payout_hold')

    // Lift hold
    await app.inject({
      method: 'POST',
      url: `/api/admin/payouts/accounts/${creator.id}/hold`,
      headers: { authorization: `Bearer ${admin.token}` },
      payload: { hold: false },
    })

    // 6. Request $30 payout -> available drops from $45 to $15; second request fails
    const req1 = await app.inject({
      method: 'POST',
      url: '/api/payouts/request',
      headers: { authorization: `Bearer ${creator.token}` },
      payload: { amountCents: 3000 },
    })
    expect(req1.statusCode).toBe(201)
    const payoutId1 = req1.json().payout.id
    expect(req1.json().remainingAvailableCents).toBe(1500)

    const reqOver = await app.inject({
      method: 'POST',
      url: '/api/payouts/request',
      headers: { authorization: `Bearer ${creator.token}` },
      payload: { amountCents: 2500 },
    })
    expect(reqOver.statusCode).toBe(409)
    expect(reqOver.json().error).toBe('insufficient_balance')

    // 7. Admin processes payout -> Stripe transfer fails -> balance restored automatically!
    failNextTransfer = true
    const procFail = await app.inject({
      method: 'POST',
      url: `/api/admin/payouts/${payoutId1}/process`,
      headers: { authorization: `Bearer ${admin.token}` },
    })
    expect(procFail.statusCode).toBe(200)
    expect(procFail.json().payout.status).toBe('failed')

    const sumAfterFail = await app.inject({
      method: 'GET',
      url: '/api/payouts/summary',
      headers: { authorization: `Bearer ${creator.token}` },
    })
    expect(sumAfterFail.json().balance.availableCents).toBe(4500)
    expect(sumAfterFail.json().balance.paidOutCents).toBe(0)

    // 8. Request full $45 payout -> Admin processes successfully with idempotency key
    const req2 = await app.inject({
      method: 'POST',
      url: '/api/payouts/request',
      headers: { authorization: `Bearer ${creator.token}` },
      payload: {},
    })
    expect(req2.statusCode).toBe(201)
    const payoutId2 = req2.json().payout.id

    const procOk = await app.inject({
      method: 'POST',
      url: `/api/admin/payouts/${payoutId2}/process`,
      headers: { authorization: `Bearer ${admin.token}` },
    })
    expect(procOk.statusCode).toBe(200)
    expect(procOk.json().payout.status).toBe('paid')
    expect(procOk.json().payout.stripeTransferId).toBe('tr_test_2')
    expect(transferCalls[1].opts.idempotencyKey).toBe(`virvi-payout-${payoutId2}`)
    expect(transferCalls[1].params.destination).toBe('acct_test_123')
    expect(transferCalls[1].params.amount).toBe(4500)

    // Re-processing an already paid payout is rejected (409)
    const reProc = await app.inject({
      method: 'POST',
      url: `/api/admin/payouts/${payoutId2}/process`,
      headers: { authorization: `Bearer ${admin.token}` },
    })
    expect(reProc.statusCode).toBe(409)

    // 9. Admin reverses pending ad earning (dispute) -> pending drops to 0, available stays 0, double-reverse blocked
    const rev = await app.inject({
      method: 'POST',
      url: `/api/admin/payouts/ledger/${e2.entry.id}/reverse`,
      headers: { authorization: `Bearer ${admin.token}` },
      payload: { kind: 'dispute', reason: 'Invalid traffic clawback' },
    })
    expect(rev.statusCode).toBe(201)
    expect(rev.json().reversal.netCents).toBe(-1800)

    const revDup = await app.inject({
      method: 'POST',
      url: `/api/admin/payouts/ledger/${e2.entry.id}/reverse`,
      headers: { authorization: `Bearer ${admin.token}` },
      payload: { kind: 'refund', reason: 'Double reverse' },
    })
    expect(revDup.statusCode).toBe(409)

    const sumFinal = await app.inject({
      method: 'GET',
      url: '/api/payouts/summary',
      headers: { authorization: `Bearer ${creator.token}` },
    })
    expect(sumFinal.json().balance.availableCents).toBe(0)
    expect(sumFinal.json().balance.pendingCents).toBe(0)
    expect(sumFinal.json().balance.paidOutCents).toBe(4500)

    // 10. Admin overview returns accounts, payouts, and ledger
    const adminOverview = await app.inject({
      method: 'GET',
      url: '/api/admin/payouts',
      headers: { authorization: `Bearer ${admin.token}` },
    })
    expect(adminOverview.statusCode).toBe(200)
    expect(adminOverview.json().payouts).toHaveLength(2)
    expect(adminOverview.json().accounts).toHaveLength(1)
    expect(adminOverview.json().ledger.length).toBeGreaterThanOrEqual(5)

    // Verify DB rows cleanly exist
    const dbPayouts = await db.select().from(creatorPayouts)
    const dbAccts = await db.select().from(creatorPayoutAccounts)
    const dbLedger = await db.select().from(creatorLedgerEntries)
    expect(dbPayouts).toHaveLength(2)
    expect(dbAccts).toHaveLength(1)
    expect(dbLedger.length).toBeGreaterThanOrEqual(5)
  })

  it('completes paid Asset Marketplace checkout, scene-library gating, and 90/10 creator payout ledger credit (LIV-21 + LIV-31)', async () => {
    const sellerRow = await createUser({ email: 'seller@virvi.test', displayName: '3D Maker' })
    const buyerRow = await createUser({ email: 'buyer@virvi.test', displayName: 'Scene Builder' })
    const sellerToken = tokenFor(sellerRow)
    const buyerToken = tokenFor(buyerRow)
    const { scene: buyerScene } = await createScene(buyerRow, 'Buyer Plaza')

    const [asset] = await db
      .insert(assetLibraryItems)
      .values({
        name: 'Neon Cyber Bar',
        category: 'furniture',
        storageKey: 'assets/neon-bar.glb',
        cdnUrl: 'https://cdn.virvi.test/neon-bar.glb',
        uploadedBy: sellerRow.id,
        status: 'ready',
        isPublic: false,
      })
      .returning()

    // 1. Seller shares asset priced at $15.00 (1500 cents)
    const shareRes = await app.inject({
      method: 'POST',
      url: `/api/assets/${asset.id}/share`,
      headers: { authorization: `Bearer ${sellerToken}` },
      payload: { license: 'cc-by-4.0', rightsConfirmed: true, credit: '3D Maker', priceCents: 1500 },
    })
    expect(shareRes.statusCode).toBe(200)
    expect(shareRes.json().asset.priceCents).toBe(1500)

    // 2. Unpurchased buyer cannot add paid asset to a scene (402 payment_required)
    const gatedRes = await app.inject({
      method: 'POST',
      url: `/api/scenes/${buyerScene.id}/library`,
      headers: { authorization: `Bearer ${buyerToken}` },
      payload: { assetItemId: asset.id },
    })
    expect(gatedRes.statusCode).toBe(402)
    expect(gatedRes.json().error).toBe('payment_required')

    // Seller cannot buy own asset (409 own_asset)
    const ownBuy = await app.inject({
      method: 'POST',
      url: `/api/assets/${asset.id}/checkout`,
      headers: { authorization: `Bearer ${sellerToken}` },
      payload: {},
    })
    expect(ownBuy.statusCode).toBe(409)
    expect(ownBuy.json().error).toBe('own_asset')

    // 3. Buyer starts Stripe Checkout
    let capturedCheckoutArgs: any = null
    setStripe({
      checkout: {
        sessions: {
          create: async (args: any) => {
            capturedCheckoutArgs = args
            return { id: 'cs_market_1', url: 'https://checkout.stripe.com/pay/cs_market_1' }
          },
        },
      },
    })

    const checkoutRes = await app.inject({
      method: 'POST',
      url: `/api/assets/${asset.id}/checkout`,
      headers: { authorization: `Bearer ${buyerToken}` },
      payload: {},
    })
    expect(checkoutRes.statusCode).toBe(201)
    expect(checkoutRes.json().url).toBe('https://checkout.stripe.com/pay/cs_market_1')
    expect(capturedCheckoutArgs.metadata.kind).toBe('marketplace_asset')
    const purchaseId = checkoutRes.json().purchaseId

    // 4. Stripe webhook fulfills purchase & credits seller ledger (idempotent on duplicate delivery)
    const evt = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_market_1',
          payment_status: 'paid',
          payment_intent: 'pi_market_1',
          metadata: capturedCheckoutArgs.metadata,
        },
      },
    }
    await handleWebhookEvent(evt)
    await handleWebhookEvent(evt) // replay must not double-credit!

    // Buyer now sees purchased=true, canUse=true, purchase receipt, and can add to scene
    const detailAfter = await app.inject({
      method: 'GET',
      url: `/api/assets/${asset.id}`,
      headers: { authorization: `Bearer ${buyerToken}` },
    })
    expect(detailAfter.statusCode).toBe(200)
    expect(detailAfter.json().asset.purchased).toBe(true)
    expect(detailAfter.json().asset.canUse).toBe(true)

    const purchasesRes = await app.inject({
      method: 'GET',
      url: '/api/assets/purchases',
      headers: { authorization: `Bearer ${buyerToken}` },
    })
    expect(purchasesRes.statusCode).toBe(200)
    expect(purchasesRes.json().purchases).toHaveLength(1)
    expect(purchasesRes.json().purchases[0].receiptNumber).toMatch(/^VRV-\d{4}-[0-9A-F]{8}$/)

    const allowedAdd = await app.inject({
      method: 'POST',
      url: `/api/scenes/${buyerScene.id}/library`,
      headers: { authorization: `Bearer ${buyerToken}` },
      payload: { assetItemId: asset.id },
    })
    expect(allowedAdd.statusCode).toBe(201)

    // Seller payout summary reflects exact 90/10 split ($13.50 net / $1.50 fee)
    const sellerSummary = await app.inject({
      method: 'GET',
      url: '/api/payouts/summary',
      headers: { authorization: `Bearer ${sellerToken}` },
    })
    expect(sellerSummary.statusCode).toBe(200)
    expect(sellerSummary.json().balance.availableCents).toBe(1350)
    expect(sellerSummary.json().balance.lifetimeGrossCents).toBe(1500)
    expect(sellerSummary.json().balance.lifetimePlatformFeeCents).toBe(150)

    const [pRow] = await db.select().from(assetPurchases).where(eq(assetPurchases.id, purchaseId))
    expect(pRow.status).toBe('completed')
    expect(pRow.receiptNumber).toBe(sellerSummary.json().ledger[0].receiptNumber)

    // Buyer sees purchased asset in My Library (?mine=purchased and ?mine=all), even if seller later unshares it
    await app.inject({
      method: 'POST',
      url: `/api/assets/${asset.id}/unshare`,
      headers: { authorization: `Bearer ${sellerToken}` },
      payload: {},
    })
    const minePurchased = await app.inject({
      method: 'GET',
      url: '/api/assets?mine=purchased',
      headers: { authorization: `Bearer ${buyerToken}` },
    })
    expect(minePurchased.statusCode).toBe(200)
    expect(minePurchased.json().assets.map((a: any) => a.id)).toContain(asset.id)
    expect(minePurchased.json().assets[0].purchased).toBe(true)

    const detailAfterUnshare = await app.inject({
      method: 'GET',
      url: `/api/assets/${asset.id}`,
      headers: { authorization: `Bearer ${buyerToken}` },
    })
    expect(detailAfterUnshare.statusCode).toBe(200)
    expect(detailAfterUnshare.json().asset.canUse).toBe(true)

    // Re-share for marketplace reviews test
    await app.inject({
      method: 'POST',
      url: `/api/assets/${asset.id}/share`,
      headers: { authorization: `Bearer ${sellerToken}` },
      payload: { license: 'cc-by-4.0', rightsConfirmed: true, credit: '3D Maker', priceCents: 1500 },
    })

    // Seller cannot review own asset (403)
    const selfRev = await app.inject({
      method: 'POST',
      url: `/api/assets/${asset.id}/reviews`,
      headers: { authorization: `Bearer ${sellerToken}` },
      payload: { rating: 5, comment: 'My own masterpiece' },
    })
    expect(selfRev.statusCode).toBe(403)
    expect(selfRev.json().error).toBe('cannot_review_own_asset')

    // Unpaid stranger cannot review paid asset (403)
    const strangerRow = await createUser({ email: 'stranger@virvi.test', displayName: 'Stranger' })
    const unpaidRev = await app.inject({
      method: 'POST',
      url: `/api/assets/${asset.id}/reviews`,
      headers: { authorization: `Bearer ${tokenFor(strangerRow)}` },
      payload: { rating: 1, comment: 'Never bought it' },
    })
    expect(unpaidRev.statusCode).toBe(403)
    expect(unpaidRev.json().error).toBe('purchase_required_to_review')

    // Verified buyer posts a 5-star review, then updates to 4 stars, then deletes it
    const postRev = await app.inject({
      method: 'POST',
      url: `/api/assets/${asset.id}/reviews`,
      headers: { authorization: `Bearer ${buyerToken}` },
      payload: { rating: 5, comment: 'Looks awesome in Decentraland!' },
    })
    expect(postRev.statusCode).toBe(201)
    expect(postRev.json().average).toBe(5)
    expect(postRev.json().count).toBe(1)
    expect(postRev.json().reviews[0].verifiedPurchase).toBe(true)

    const updRev = await app.inject({
      method: 'POST',
      url: `/api/assets/${asset.id}/reviews`,
      headers: { authorization: `Bearer ${buyerToken}` },
      payload: { rating: 4, comment: 'Great model, slightly heavy textures.' },
    })
    expect(updRev.statusCode).toBe(201)
    expect(updRev.json().average).toBe(4)
    expect(updRev.json().count).toBe(1)

    const detailWithRating = await app.inject({
      method: 'GET',
      url: `/api/assets/${asset.id}`,
      headers: { authorization: `Bearer ${buyerToken}` },
    })
    expect(detailWithRating.json().asset.ratingAvg).toBe(4)
    expect(detailWithRating.json().asset.ratingCount).toBe(1)

    const delRev = await app.inject({
      method: 'DELETE',
      url: `/api/assets/${asset.id}/reviews/mine`,
      headers: { authorization: `Bearer ${buyerToken}` },
    })
    expect(delRev.statusCode).toBe(200)
  })

  it('settles verified partner ad impressions into the creator payouts ledger with 90/10 split and idempotency (LIV-25 + LIV-31)', async () => {
    const ownerRow = await createUser({ email: 'landowner@virvi.test', displayName: 'Venue Owner' })
    const ownerToken = tokenFor(ownerRow)
    const { scene, preset } = await createScene(ownerRow, 'Neon Venue')

    const [screen] = await db
      .insert(sceneElements)
      .values({
        presetId: preset.id,
        type: 'ad_space',
        name: 'Main Stage Screen',
        enabled: true,
        properties: {},
      })
      .returning()

    // Paid partner campaign at $20.00 CPM (2000 cents per 1,000 verified on-screen views)
    const [partnerAd] = await db
      .insert(ads)
      .values({
        name: 'Synthwave Festival',
        kind: 'partner',
        clickUrl: 'https://festival.example',
        status: 'active',
        reviewStatus: 'approved',
        cpmCents: 2000,
      })
      .returning()

    // 500 verified on-screen views -> $10.00 gross -> $9.00 creator net / $1.00 Virvi fee
    const day = '2026-12-08'
    const now = new Date('2026-12-09T12:00:00.000Z')
    const eventsToInsert = Array.from({ length: 500 }, (_, i) => ({
      adId: partnerAd.id,
      elementId: screen.id,
      sceneId: scene.id,
      level: 'on_screen',
      day,
      viewerKey: `h:viewer-${i}`,
      verified: true,
      house: false,
      occurredAt: new Date('2026-12-08T18:00:00.000Z'),
    }))
    await db.insert(adEvents).values(eventsToInsert)

    const res1 = await settlePartnerAdEarningsForDay(day, now)
    expect(res1.settledRows).toBe(1)
    expect(res1.grossCents).toBe(1000)
    expect(res1.ownerNetCents).toBe(900)

    // Re-running settlement for the same day must be 100% idempotent
    const res2 = await settlePartnerAdEarningsForDay(day, now)
    expect(res2.settledRows).toBe(0)

    const summary = await app.inject({
      method: 'GET',
      url: '/api/payouts/summary',
      headers: { authorization: `Bearer ${ownerToken}` },
    })
    expect(summary.statusCode).toBe(200)
    // Subject to payoutHoldDays clearing window -> sits in pending until cleared, lifetime net = $9.00
    expect(summary.json().balance.lifetimeGrossCents).toBe(1000)
    expect(summary.json().balance.lifetimePlatformFeeCents).toBe(100)
    expect(summary.json().balance.lifetimeNetCents).toBe(900)
    expect(summary.json().ledger).toHaveLength(1)
    expect(summary.json().ledger[0].source).toBe('ad_revenue')
  })
})
