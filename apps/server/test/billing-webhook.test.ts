import { describe, it, expect } from 'vitest'
import Stripe from 'stripe'
import { verifyWebhookEvent } from '../src/billing/webhook-verify.js'
import { getTierLimits, handleWebhookEvent, TIER_LIMITS } from '../src/integrations/stripe.js'
import { openSecret, sealSecret } from '../src/backups/store.js'
import { testApp } from './helpers/factories.js'

const secret = 'whsec_test_secret'
const stripeKey = 'sk_test_dummy'
const payload = JSON.stringify({
  id: 'evt_1',
  object: 'event',
  type: 'customer.subscription.updated',
  data: { object: {} },
})
const stripe = new Stripe(stripeKey)
const sign = (p: string) => stripe.webhooks.generateTestHeaderString({ payload: p, secret })
const base = { secret, stripeKey, mode: 'single' as const, nodeEnv: 'test' }

describe('verifyWebhookEvent', () => {
  it('rejects a missing signature when a secret is set', async () => {
    expect(await verifyWebhookEvent(payload, undefined, base)).toEqual({
      ok: false, status: 400, error: 'Missing Stripe signature',
    })
  })

  it('accepts a correctly signed event', async () => {
    const res = await verifyWebhookEvent(payload, sign(payload), base)
    expect(res.ok).toBe(true)
    if (res.ok) expect((res.event as any).type).toBe('customer.subscription.updated')
  })

  it('rejects a signature over a different payload', async () => {
    const res = await verifyWebhookEvent(payload, sign(payload + ' '), base)
    expect(res).toEqual({ ok: false, status: 400, error: 'Webhook signature verification failed' })
  })

  it('rejects a bad signature header', async () => {
    const res = await verifyWebhookEvent(payload, 't=1,v1=abc', base)
    expect(res).toMatchObject({ ok: false, status: 400 })
  })

  it('never falls back when the raw body is missing', async () => {
    const res = await verifyWebhookEvent(undefined, sign(payload), base)
    expect(res).toEqual({ ok: false, status: 400, error: 'Webhook signature verification failed' })
  })

  it('refuses with 503 when no secret is set in cloud mode', async () => {
    const res = await verifyWebhookEvent(payload, undefined, { ...base, secret: undefined, mode: 'cloud' })
    expect(res).toEqual({ ok: false, status: 503, error: 'Webhook secret not configured' })
  })

  it('refuses with 503 when no secret is set in scalable mode even if NODE_ENV is unset', async () => {
    const res = await verifyWebhookEvent(payload, undefined, { ...base, secret: undefined, mode: 'scalable', nodeEnv: undefined })
    expect(res).toEqual({ ok: false, status: 503, error: 'Webhook secret not configured' })
  })

  it('refuses with 503 when no secret is set in production', async () => {
    const res = await verifyWebhookEvent(payload, undefined, { ...base, secret: undefined, nodeEnv: 'production' })
    expect(res).toMatchObject({ ok: false, status: 503 })
  })

  it('accepts the parsed raw body in local dev with no secret', async () => {
    const res = await verifyWebhookEvent(payload, undefined, { ...base, secret: undefined })
    expect(res.ok).toBe(true)
    if (res.ok) expect((res.event as any).id).toBe('evt_1')
  })
})

describe('POST /api/billing/webhook', () => {
  it('does not process an unsigned event', async () => {
    const app = await testApp()
    const res = await app.inject({
      method: 'POST',
      url: '/api/billing/webhook',
      headers: { 'content-type': 'application/json' },
      payload,
    })
    // 404 when billing is disabled in tests; otherwise 400/503. Never 200.
    expect([400, 404, 503]).toContain(res.statusCode)
    await app.close()
  })

  it('ignores subscription checkouts missing valid metadata without crashing and keeps getTierLimits prototype-safe', async () => {
    // Equal, not the same object: the limits are worked out afresh on each call
    expect(getTierLimits('toString')).toEqual(TIER_LIMITS.free)
    expect(getTierLimits('constructor')).toEqual(TIER_LIMITS.free)
    await expect(
      handleWebhookEvent({
        type: 'checkout.session.completed',
        data: { object: { mode: 'subscription', metadata: {}, subscription: 'sub_1', customer: 'cus_1' } },
      }),
    ).resolves.toBeUndefined()
  })

  it('backup secret unsealer rejects truncated GCM tags and wrong IV lengths', () => {
    const sealed = sealSecret('super-secret')
    expect(openSecret(sealed)).toBe('super-secret')
    const [v, iv, tag, ct] = sealed.split(':')
    const shortTag = Buffer.from(tag, 'base64').subarray(0, 4).toString('base64')
    const shortIv = Buffer.from(iv, 'base64').subarray(0, 8).toString('base64')
    expect(openSecret([v, iv, shortTag, ct].join(':'))).toBeNull()
    expect(openSecret([v, shortIv, tag, ct].join(':'))).toBeNull()
    expect(openSecret(`${sealed}:extra`)).toBeNull()
  })
})
