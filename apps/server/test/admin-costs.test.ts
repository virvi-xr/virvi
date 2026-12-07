import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { db } from '../src/db/connection.js'
import {
  assistantUsage,
  mediaAssets,
  studioPayments,
  studioTrialSpendDays,
  studioUsageDays,
  subscriptions,
} from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

describe('Admin Monthly Costs & P&L Tracker', () => {
  let app: Awaited<ReturnType<typeof testApp>>

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
  })

  afterEach(async () => {
    await app.close()
  })

  it('blocks non-admin users and non-interactive admin sessions (API keys, trials, guests)', async () => {
    const creator = await createUser({ role: 'creator' })
    const admin = await createUser({ role: 'admin' })

    const creatorRes = await app.inject({
      method: 'GET',
      url: '/api/admin/costs?month=2026-08',
      headers: { authorization: `Bearer ${tokenFor(creator)}` },
    })
    expect(creatorRes.statusCode).toBe(403)

    const apiKeyAdminRes = await app.inject({
      method: 'GET',
      url: '/api/admin/costs?month=2026-08',
      headers: { authorization: `Bearer ${tokenFor(admin, { viaApiKey: true })}` },
    })
    expect(apiKeyAdminRes.statusCode).toBe(403)
    expect(apiKeyAdminRes.json().error).toBe('admin_session_required')

    const readOnlyAdminRes = await app.inject({
      method: 'POST',
      url: '/api/admin/costs/entries',
      headers: { authorization: `Bearer ${tokenFor(admin, { readOnlyKey: true })}` },
      payload: { name: 'Railway', amountUsd: '25', startMonth: '2026-08' },
    })
    expect(readOnlyAdminRes.statusCode).toBe(403)
    expect(readOnlyAdminRes.json().error).toBe('admin_session_required')

    const trialAdminRes = await app.inject({
      method: 'GET',
      url: '/api/admin/costs/export.csv?month=2026-08',
      headers: { authorization: `Bearer ${tokenFor(admin, { trial: true })}` },
    })
    expect(trialAdminRes.statusCode).toBe(403)
    expect(trialAdminRes.json().error).toBe('admin_session_required')
  })

  it('aggregates auto-tracked AI, R2, Stripe fees, revenue, and CRUD vendor ledger entries (monthly, annual ÷12, one-time)', async () => {
    const admin = await createUser({ role: 'admin', name: 'Virvi Admin' })
    const creator = await createUser({ role: 'creator', name: 'Studio Creator' })
    const adminJwt = tokenFor(admin)

    const now = new Date()
    const thisMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
    const prevDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    const prevMonth = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`
    const earlierDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 3, 1))
    const earlierMonth = `${earlierDate.getUTCFullYear()}-${String(earlierDate.getUTCMonth() + 1).padStart(2, '0')}`

    // Seed DB usage & revenue for current UTC month
    await db.insert(studioUsageDays).values([
      {
        userId: creator.id,
        day: `${thisMonth}-02`,
        prompts: 18,
        costUsd: 12.5,
      },
      {
        userId: admin.id,
        day: `${thisMonth}-02`,
        prompts: 2,
        costUsd: 1.0,
      },
    ])
    await db.insert(studioTrialSpendDays).values({
      day: `${thisMonth}-03`,
      costUsd: 3.25,
    })
    await db.insert(assistantUsage).values({
      userId: creator.id,
      day: `${thisMonth}-04`,
      messages: 42,
      tokensIn: 50_000,
      tokensOut: 12_000,
      costUsd: 4.25,
    })
    // $100.00 card Studio payment -> estimated Stripe fee = round(10000 * 0.029) + 30 = 320 cents
    await db.insert(studioPayments).values({
      userId: creator.id,
      kind: 'topup',
      status: 'paid',
      method: 'card',
      amountCents: 10_000,
      paidAt: new Date(`${thisMonth}-05T12:00:00Z`),
    })
    // Active Stripe-billed Pro subscription ($49/mo = 4900 cents) -> COUNTED
    // Admin Scale ('studio') subscription and comped non-Stripe Scale subscription -> EXCLUDED from MRR
    const compedCreator = await createUser({ role: 'creator', name: 'Comped VIP' })
    await db.insert(subscriptions).values([
      {
        userId: creator.id,
        tier: 'pro',
        status: 'active',
        stripeSubscriptionId: 'sub_test_pro_paying',
      },
      {
        userId: admin.id,
        tier: 'studio',
        status: 'active',
        stripeSubscriptionId: 'sub_test_admin_excluded',
      },
      {
        userId: compedCreator.id,
        tier: 'studio',
        status: 'active',
        stripeSubscriptionId: null,
      },
    ])
    // 12 GB of ready media assets -> 10 GB free + 2 GB billable at $0.015/GB = 3 cents
    const oneGb = 1024 * 1024 * 1024
    await db.insert(mediaAssets).values(
      Array.from({ length: 12 }, (_, idx) => ({
        ownerId: creator.id,
        filename: `scene-${idx}.glb`,
        contentType: 'model/gltf-binary',
        sizeBytes: oneGb,
        status: 'ready',
      })),
    )

    // Create 3 vendor ledger entries:
    // 1) Monthly ongoing: Railway $25.00/mo starting prevMonth
    const railwayRes = await app.inject({
      method: 'POST',
      url: '/api/admin/costs/entries',
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: {
        name: 'Railway Hosting',
        vendor: 'Railway',
        category: 'infrastructure',
        cadence: 'monthly',
        amountUsd: '25.00',
        startMonth: prevMonth,
        notes: 'API + Postgres',
      },
    })
    expect(railwayRes.statusCode).toBe(201)
    const railwayId = railwayRes.json().entry.id as string

    // 2) Annual amortized ÷12: Apple Developer $120.00/yr starting earlierMonth -> $10.00/mo (1000 cents)
    const appleRes = await app.inject({
      method: 'POST',
      url: '/api/admin/costs/entries',
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: {
        name: 'Apple Developer Program',
        vendor: 'Apple',
        category: 'domains_licenses',
        cadence: 'annual',
        amountUsd: '120',
        startMonth: earlierMonth,
      },
    })
    expect(appleRes.statusCode).toBe(201)
    const appleId = appleRes.json().entry.id as string

    // 3) One-time contractor invoice: $50.00 in thisMonth only
    const contractorRes = await app.inject({
      method: 'POST',
      url: '/api/admin/costs/entries',
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: {
        name: '3D Prop Modeler',
        vendor: 'Independent Artist',
        category: 'contractors',
        cadence: 'one_time',
        amountUsd: '50.00',
        startMonth: thisMonth,
      },
    })
    expect(contractorRes.statusCode).toBe(201)

    // Fetch current month report
    const reportRes = await app.inject({
      method: 'GET',
      url: `/api/admin/costs?month=${thisMonth}`,
      headers: { authorization: `Bearer ${adminJwt}` },
    })
    expect(reportRes.statusCode).toBe(200)
    expect(reportRes.headers['cache-control']).toBe('private, no-store')
    const report = reportRes.json()

    expect(report.month).toBe(thisMonth)
    expect(report.summary.studioPaidAiCents).toBe(1350)
    expect(report.summary.studioTrialAiCents).toBe(325)
    expect(report.summary.assistantAiCents).toBe(425)
    expect(report.summary.variableAiCents).toBe(2100)
    expect(report.summary.studioPrompts).toBe(20)
    expect(report.summary.assistantMessages).toBe(42)

    // Top AI spenders ranked descending by total AI cost
    expect(report.topAiUsers).toHaveLength(2)
    expect(report.topAiUsers[0]).toMatchObject({
      userId: creator.id,
      displayName: 'Studio Creator',
      role: 'creator',
      tier: 'pro',
      paidViaStripe: true,
      studioAiCents: 1250,
      studioPrompts: 18,
      assistantAiCents: 425,
      assistantMessages: 42,
      totalAiCents: 1675,
      studioRevenueCents: 10_000,
      netCents: 10_000 - 1675,
    })
    expect(report.topAiUsers[1]).toMatchObject({
      userId: admin.id,
      role: 'admin',
      studioAiCents: 100,
      totalAiCents: 100,
      studioRevenueCents: 0,
      netCents: -100,
    })

    // Ledger for thisMonth: 2500 (Railway) + 1000 (Apple ÷12) + 5000 (Contractor) = 8500
    expect(report.summary.vendorLedgerCents).toBe(8500)
    expect(report.summary.paymentFeesCents).toBe(320)
    expect(report.summary.r2EstimatedCents).toBe(3)
    expect(report.summary.totalCostCents).toBe(2100 + 8500 + 320 + 3)

    // Revenue: 10000 (Studio card) + 4900 (Pro MRR; admin & comped Scale subs excluded) = 14900
    expect(report.summary.studioRevenueCents).toBe(10_000)
    expect(report.summary.activePaidSubscriptions).toBe(1)
    expect(report.summary.subscriptionsByTier).toEqual({ pro: 1 })
    expect(report.summary.subscriptionMrrCents).toBe(4900)
    expect(report.summary.totalRevenueCents).toBe(14_900)
    expect(report.summary.netCents).toBe(14_900 - (2100 + 8500 + 320 + 3))

    // 6-month trend ends at thisMonth and scopes one_time only to thisMonth
    expect(report.trend).toHaveLength(6)
    expect(report.trend[5].month).toBe(thisMonth)
    expect(report.trend[4].month).toBe(prevMonth)
    // prevMonth has Railway (2500) + Apple (1000), NOT the thisMonth one-time contractor
    expect(report.trend[4].vendorLedgerCents).toBe(3500)

    // Pause Railway via PATCH, verify ledger drops by 2500
    const pauseRes = await app.inject({
      method: 'PATCH',
      url: `/api/admin/costs/entries/${railwayId}`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { active: false },
    })
    expect(pauseRes.statusCode).toBe(200)
    expect(pauseRes.json().entry.active).toBe(false)

    // Delete Apple entry via DELETE, verify ledger drops to only 5000 (contractor)
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/admin/costs/entries/${appleId}`,
      headers: { authorization: `Bearer ${adminJwt}` },
    })
    expect(delRes.statusCode).toBe(204)

    const afterRes = await app.inject({
      method: 'GET',
      url: `/api/admin/costs?month=${thisMonth}`,
      headers: { authorization: `Bearer ${adminJwt}` },
    })
    expect(afterRes.json().summary.vendorLedgerCents).toBe(5000)
  })

  it('rejects invalid inputs and neutralizes CSV formula injection on export', async () => {
    const admin = await createUser({ role: 'admin' })
    const adminJwt = tokenFor(admin)

    // Reject bad month format
    const badMonth = await app.inject({
      method: 'GET',
      url: '/api/admin/costs?month=2026-13',
      headers: { authorization: `Bearer ${adminJwt}` },
    })
    expect(badMonth.statusCode).toBe(400)

    // Reject negative amount
    const badAmount = await app.inject({
      method: 'POST',
      url: '/api/admin/costs/entries',
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { name: 'Negative Bill', amountUsd: '-10', startMonth: '2026-08' },
    })
    expect(badAmount.statusCode).toBe(400)

    // Reject endMonth < startMonth
    const badRange = await app.inject({
      method: 'POST',
      url: '/api/admin/costs/entries',
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { name: 'Bad Range', amountUsd: '10', startMonth: '2026-08', endMonth: '2026-07' },
    })
    expect(badRange.statusCode).toBe(400)

    // Reject non-boolean active
    const badActive = await app.inject({
      method: 'POST',
      url: '/api/admin/costs/entries',
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { name: 'Bad Active', amountUsd: '10', startMonth: '2026-08', active: 'false' },
    })
    expect(badActive.statusCode).toBe(400)

    // Create an entry with spreadsheet formula characters in vendor/notes
    const formulaRes = await app.inject({
      method: 'POST',
      url: '/api/admin/costs/entries',
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: {
        name: '=HYPERLINK("http://evil.example","Click")',
        vendor: '+CMD|calc',
        category: 'other',
        cadence: 'monthly',
        amountUsd: '12.34',
        startMonth: '2026-08',
        notes: '@SUM(A1:A9)',
      },
    })
    expect(formulaRes.statusCode).toBe(201)

    const csvRes = await app.inject({
      method: 'GET',
      url: '/api/admin/costs/export.csv?month=2026-08',
      headers: { authorization: `Bearer ${adminJwt}` },
    })
    expect(csvRes.statusCode).toBe(200)
    expect(csvRes.headers['content-type']).toContain('text/csv')
    expect(csvRes.headers['cache-control']).toBe('private, no-store')
    expect(csvRes.headers['content-disposition']).toContain('virvi-costs-2026-08.csv')
    const csv = csvRes.body
    expect(csv).toContain(`"'=HYPERLINK(""http://evil.example"",""Click"")"`)
    expect(csv).toContain(`'+CMD|calc`)
    expect(csv).toContain(`'@SUM(A1:A9)`)
  })
})
