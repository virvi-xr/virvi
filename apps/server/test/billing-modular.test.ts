import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { subscriptionItems, subscriptions } from '../src/db/schema.js'
import { entitlements } from '../src/billing/entitlements.js'
import { clearPlanPrices, getSubscription, handleWebhookEvent, setStripe } from '../src/integrations/stripe.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

const START = 1_795_000_000
const END = START + 30 * 86_400

const ENV_KEYS = [
  'STRIPE_PRICE_BASE',
  'STRIPE_PRICE_ADDON_STREAMING',
  'STRIPE_PRICE_ADDON_STUDIO_PROMPTS',
  'STRIPE_PRICE_ADDON_EXTRA_WORLDS',
  'STRIPE_PRICE_ADDON_PRO_FEATURES',
  'STRIPE_PRICE_ADDON_BROADCAST',
] as const

describe('modular plans, subscription_items sync, multi-item checkout, and proration (LIV-175)', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let checkoutSessions: any[]
  let previewCalls: any[]
  let updateCalls: any[]
  let remoteStripeSub: any
  const prevEnabled = config.billingEnabled
  const prevEnv: Record<string, string | undefined> = {}

  beforeEach(async () => {
    await resetDb()
    for (const k of ENV_KEYS) prevEnv[k] = process.env[k]
    ;(config as any).billingEnabled = true
    process.env.STRIPE_PRICE_BASE = 'price_mod_base'
    process.env.STRIPE_PRICE_ADDON_STREAMING = 'price_mod_streaming'
    process.env.STRIPE_PRICE_ADDON_STUDIO_PROMPTS = 'price_mod_studio'
    process.env.STRIPE_PRICE_ADDON_EXTRA_WORLDS = 'price_mod_worlds'
    process.env.STRIPE_PRICE_ADDON_PRO_FEATURES = 'price_mod_pro'
    delete process.env.STRIPE_PRICE_ADDON_BROADCAST
    clearPlanPrices()

    checkoutSessions = []
    previewCalls = []
    updateCalls = []
    remoteStripeSub = {
      id: 'sub_mod_1',
      object: 'subscription',
      status: 'active',
      cancel_at_period_end: false,
      items: {
        data: [
          { id: 'si_base', price: { id: 'price_mod_base' }, quantity: 1, current_period_start: START, current_period_end: END },
          { id: 'si_stream', price: { id: 'price_mod_streaming' }, quantity: 1, current_period_start: START, current_period_end: END },
        ],
      },
    }

    const priceAmounts: Record<string, number> = {
      price_mod_base: 900,
      price_mod_streaming: 1200,
      price_mod_studio: 1500,
      price_mod_worlds: 700,
      price_mod_pro: 1000,
    }

    setStripe({
      customers: { create: async () => ({ id: 'cus_mod_1' }) },
      prices: {
        retrieve: async (id: string) => ({
          unit_amount: priceAmounts[id] ?? 1000,
          currency: 'usd',
          recurring: { interval: 'month' },
        }),
      },
      checkout: {
        sessions: {
          create: async (params: any) => {
            checkoutSessions.push(params)
            return { url: 'https://checkout.stripe.test/modular' }
          },
        },
      },
      subscriptions: {
        retrieve: async () => remoteStripeSub,
        update: async (id: string, params: any) => {
          updateCalls.push({ id, params })
          // Apply patch to fake remote subscription
          const next = [...remoteStripeSub.items.data]
          for (const p of params.items) {
            if (p.deleted && p.id) {
              const idx = next.findIndex((x) => x.id === p.id)
              if (idx >= 0) next.splice(idx, 1)
            } else if (p.id) {
              const found = next.find((x) => x.id === p.id)
              if (found) found.quantity = p.quantity
            } else if (p.price) {
              next.push({
                id: `si_new_${next.length}`,
                price: { id: p.price },
                quantity: p.quantity ?? 1,
                current_period_start: START,
                current_period_end: END,
              })
            }
          }
          remoteStripeSub = { ...remoteStripeSub, items: { data: next } }
          return remoteStripeSub
        },
      },
      invoices: {
        createPreview: async (params: any) => {
          previewCalls.push(params)
          return {
            amount_due: 650,
            subtotal: 650,
            currency: 'usd',
            lines: {
              data: [
                { description: 'Prorated Extra Hosted Worlds', amount: 650, proration: true },
              ],
            },
          }
        },
      },
    })

    app = await testApp()
  })

  afterEach(() => {
    ;(config as any).billingEnabled = prevEnabled
    for (const k of ENV_KEYS) {
      if (prevEnv[k] === undefined) delete process.env[k]
      else process.env[k] = prevEnv[k]
    }
    setStripe(null)
    clearPlanPrices()
  })

  it('serves the modular catalogue with bundle prices and hides internal cost ceilings', async () => {
    const user = await createUser()
    const headers = { authorization: `Bearer ${tokenFor(user)}` }

    const res = await app.inject({ method: 'GET', url: '/api/billing/catalogue', headers })
    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe('private, no-store')
    const body = res.json()
    expect(body.billingEnabled).toBe(true)
    expect(body.modularEnabled).toBe(true)
    expect(body.base).toMatchObject({ key: 'base', available: true, price: { amountCents: 900, currency: 'usd', interval: 'month' } })

    const bundles = Object.fromEntries(body.bundles.map((b: any) => [b.key, b]))
    expect(Object.keys(bundles)).toEqual(['creator', 'streamer', 'designer'])
    // Streamer = base ($9) + streaming ($12) = $21
    expect(bundles.streamer.price).toEqual({ amountCents: 2100, currency: 'usd', interval: 'month' })
    expect(bundles.streamer.available).toBe(true)
    expect(bundles.streamer.features.streaming).toBe(true)
    expect(Object.keys(bundles.streamer.limits)).not.toEqual(expect.arrayContaining([expect.stringMatching(/CostCeiling/)]))
  })

  it('supports multi-item checkout by bundle or custom items and validates input', async () => {
    const user = await createUser()
    const headers = { authorization: `Bearer ${tokenFor(user)}` }

    // Bundle checkout sends all bundle line items
    const bRes = await app.inject({ method: 'POST', url: '/api/billing/checkout', headers, payload: { bundle: 'streamer' } })
    expect(bRes.statusCode, bRes.body).toBe(200)
    expect(checkoutSessions[0].line_items).toEqual([
      { price: 'price_mod_base', quantity: 1 },
      { price: 'price_mod_streaming', quantity: 1 },
    ])

    // Custom items checkout with quantities
    const cRes = await app.inject({
      method: 'POST',
      url: '/api/billing/checkout',
      headers,
      payload: {
        items: [
          { key: 'base', quantity: 1 },
          { key: 'addon_extra_worlds', quantity: 2 },
        ],
      },
    })
    expect(cRes.statusCode, cRes.body).toBe(200)
    expect(checkoutSessions[1].line_items).toEqual([
      { price: 'price_mod_base', quantity: 1 },
      { price: 'price_mod_worlds', quantity: 2 },
    ])

    // Missing base plan refused
    expect((await app.inject({
      method: 'POST',
      url: '/api/billing/checkout',
      headers,
      payload: { items: [{ key: 'addon_streaming', quantity: 1 }] },
    })).statusCode).toBe(400)

    // Unconfigured Stripe price refused with 503 plan_unavailable
    const unavail = await app.inject({
      method: 'POST',
      url: '/api/billing/checkout',
      headers,
      payload: {
        items: [
          { key: 'base', quantity: 1 },
          { key: 'addon_cross_world_broadcast', quantity: 1 },
        ],
      },
    })
    expect(unavail.statusCode).toBe(503)
    expect(unavail.json().code).toBe('plan_unavailable')
  })

  it('syncs subscription_items from webhooks and resolves stacked entitlements from DB', async () => {
    const user = await createUser()
    const [subRow] = await db.insert(subscriptions).values({
      userId: user.id,
      stripeCustomerId: 'cus_mod_1',
      tier: 'free',
      status: 'active',
    }).returning()

    await handleWebhookEvent({
      id: 'evt_mod_checkout',
      type: 'checkout.session.completed',
      data: {
        object: {
          mode: 'subscription',
          subscription: 'sub_mod_1',
          customer: 'cus_mod_1',
          metadata: { vlm_user_id: user.id },
        },
      },
    })

    const rows = await db.select().from(subscriptionItems).where(eq(subscriptionItems.subscriptionId, subRow.id))
    expect(rows.map((r) => ({ key: r.catalogueKey, qty: r.quantity }))).toEqual([
      { key: 'base', qty: 1 },
      { key: 'addon_streaming', qty: 1 },
    ])

    const ent = await entitlements(user.id)
    expect(ent.features.streaming).toBe(true)
    expect(ent.features.recording).toBe(false)
    expect(ent.limits.streamMinutes).toBe(1200)

    const sub = await getSubscription(user.id)
    expect(sub.items).toEqual([
      { key: 'base', quantity: 1 },
      { key: 'addon_streaming', quantity: 1 },
    ])
    expect(sub.limits.streamMinutes).toBe(1200)

    // Canceling clears subscription_items and reverts to Free
    await handleWebhookEvent({
      id: 'evt_mod_cancel',
      type: 'customer.subscription.deleted',
      data: { object: { id: 'sub_mod_1' } },
    })
    expect(await db.select().from(subscriptionItems).where(eq(subscriptionItems.subscriptionId, subRow.id))).toHaveLength(0)
    expect((await entitlements(user.id)).features.streaming).toBe(false)
  })

  it('previews proration and updates subscription items in-place', async () => {
    const user = await createUser()
    const headers = { authorization: `Bearer ${tokenFor(user)}` }
    const [subRow] = await db.insert(subscriptions).values({
      userId: user.id,
      stripeCustomerId: 'cus_mod_1',
      stripeSubscriptionId: 'sub_mod_1',
      tier: 'creator',
      status: 'active',
    }).returning()
    await db.insert(subscriptionItems).values([
      { subscriptionId: subRow.id, stripeItemId: 'si_base', stripePriceId: 'price_mod_base', catalogueKey: 'base', quantity: 1 },
      { subscriptionId: subRow.id, stripeItemId: 'si_stream', stripePriceId: 'price_mod_streaming', catalogueKey: 'addon_streaming', quantity: 1 },
    ])

    // Swap streaming out and add 2x Extra Worlds + Pro Features
    const desired = [
      { key: 'base', quantity: 1 },
      { key: 'addon_extra_worlds', quantity: 2 },
      { key: 'addon_pro_features', quantity: 1 },
    ]

    const previewRes = await app.inject({
      method: 'POST',
      url: '/api/billing/subscription/preview',
      headers,
      payload: { items: desired },
    })
    expect(previewRes.statusCode, previewRes.body).toBe(200)
    const previewBody = previewRes.json()
    expect(previewBody.preview.amountDueCents).toBe(650)
    expect(previewBody.resultingFeatures.recording).toBe(true)
    expect(previewBody.resultingFeatures.streaming).toBe(false)
    expect(previewBody.resultingLimits.hyperfyInstances).toBe(5)
    expect(previewCalls[0].subscription_details.items).toEqual([
      { price: 'price_mod_worlds', quantity: 2 },
      { price: 'price_mod_pro', quantity: 1 },
      { id: 'si_stream', deleted: true },
    ])

    const applyRes = await app.inject({
      method: 'POST',
      url: '/api/billing/subscription/items',
      headers,
      payload: { items: desired, prorationDate: previewBody.preview.prorationDate },
    })
    expect(applyRes.statusCode, applyRes.body).toBe(200)
    expect(updateCalls).toHaveLength(1)
    expect(applyRes.json().features.recording).toBe(true)
    expect(applyRes.json().features.streaming).toBe(false)
    expect(applyRes.json().limits.hyperfyInstances).toBe(5)
  })
})
