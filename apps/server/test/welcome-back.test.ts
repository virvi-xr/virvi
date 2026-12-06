import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { subscriptions, summitSignups, welcomeBackInvites } from '../src/db/schema.js'
import { getSubscription } from '../src/integrations/stripe.js'
import { resetDb } from './helpers/db.js'
import { testApp, createUser, tokenFor } from './helpers/factories.js'

describe('Welcome Back apology invites & 2-year Scale redemption', () => {
  let app: Awaited<ReturnType<typeof testApp>>

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
  })

  afterEach(async () => {
    await app.close()
  })

  const asAdmin = async () => {
    const admin = await createUser({ role: 'admin', email: 'steven@livication.com' })
    return { admin, auth: `Bearer ${tokenFor(admin)}` }
  }

  it('creates a personalized invite, serves a public preview & QR SVG, and grants 24 months of Scale on redeem', async () => {
    const { auth: adminAuth } = await asAdmin()

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/admin/welcome-back',
      headers: { authorization: adminAuth },
      payload: {
        recipientName: 'Alex Rivera',
        recipientOrg: 'Neon Studios',
        recipientEmail: 'alex@neon.example',
        personalNote: 'Thank you for trusting us in 2024 — I am truly sorry for how 2025 went.',
      },
    })
    expect(createRes.statusCode).toBe(201)
    const created = createRes.json().invite
    expect(created.code).toMatch(/^WB-ALEX-[A-Z0-9]{4}$/)
    expect(created.tier).toBe('studio')
    expect(created.tierLabel).toBe('Scale')
    expect(created.durationMonths).toBe(24)
    expect(created.travelReimbursementUsd).toBe(500)

    // Public preview hides private recipientEmail
    const previewRes = await app.inject({
      method: 'GET',
      url: `/api/welcome-back/${created.code.toLowerCase()}`,
    })
    expect(previewRes.statusCode).toBe(200)
    expect(previewRes.headers['cache-control']).toBe('private, no-store')
    const preview = previewRes.json().invite
    expect(preview.recipientName).toBe('Alex Rivera')
    expect(preview.recipientOrg).toBe('Neon Studios')
    expect(preview.status).toBe('active')
    expect(preview.recipientEmail).toBeUndefined()

    // QR SVG endpoint returns valid SVG for admin with private no-store caching
    const qrRes = await app.inject({
      method: 'GET',
      url: `/api/admin/welcome-back/${created.id}/qr.svg`,
      headers: { authorization: adminAuth },
    })
    expect(qrRes.statusCode).toBe(200)
    expect(qrRes.headers['content-type']).toContain('image/svg+xml')
    expect(qrRes.headers['cache-control']).toBe('private, no-store')
    expect(qrRes.body).toContain('<svg')

    // Client creates account and redeems code
    const client = await createUser({ email: 'alex@neon.example', displayName: 'Alex Rivera' })
    const clientAuth = `Bearer ${tokenFor(client)}`

    const redeemRes = await app.inject({
      method: 'POST',
      url: `/api/welcome-back/${created.code}/redeem`,
      headers: { authorization: clientAuth },
    })
    expect(redeemRes.statusCode).toBe(200)
    expect(redeemRes.headers['cache-control']).toBe('private, no-store')
    const redeemed = redeemRes.json()
    expect(redeemed.ok).toBe(true)
    expect(redeemed.alreadyRedeemedByMe).toBe(false)
    expect(redeemed.subscription.tier).toBe('studio')
    expect(redeemed.subscription.tierLabel).toBe('Scale')

    // Active subscription grants Scale limits for ~24 months
    const sub = await getSubscription(client.id)
    expect(sub.tier).toBe('studio')
    expect(sub.status).toBe('active')
    const monthsRemaining = ((sub as any).currentPeriodEnd.getTime() - Date.now()) / (1000 * 60 * 60 * 24 * 30)
    expect(monthsRemaining).toBeGreaterThan(23.5)
    expect(monthsRemaining).toBeLessThan(24.6)

    // Same user redeeming again is idempotent
    const repeatRes = await app.inject({
      method: 'POST',
      url: `/api/welcome-back/${created.code}/redeem`,
      headers: { authorization: clientAuth },
    })
    expect(repeatRes.statusCode).toBe(200)
    expect(repeatRes.json().alreadyRedeemedByMe).toBe(true)

    // A different user cannot steal an already-redeemed code
    const other = await createUser({ email: 'other@example.com' })
    const stealRes = await app.inject({
      method: 'POST',
      url: `/api/welcome-back/${created.code}/redeem`,
      headers: { authorization: `Bearer ${tokenFor(other)}` },
    })
    expect(stealRes.statusCode).toBe(409)
    expect(stealRes.json().error).toBe('already_redeemed')
  })

  it('auto-confirms Summit VIP in-person RSVP and tracks $500 travel reimbursement', async () => {
    const { auth: adminAuth } = await asAdmin()
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/admin/welcome-back',
      headers: { authorization: adminAuth },
      payload: { recipientName: 'Jordan Lee', code: 'WB-JORDAN-2027' },
    })
    expect(createRes.statusCode).toBe(201)

    const client = await createUser({ email: 'jordan@example.com', displayName: 'Jordan Lee' })
    const clientAuth = `Bearer ${tokenFor(client)}`

    // RSVP before redeem is rejected
    const earlyRsvp = await app.inject({
      method: 'POST',
      url: '/api/welcome-back/WB-JORDAN-2027/rsvp',
      headers: { authorization: clientAuth },
      payload: { attendance: 'in_person', partySize: 2, travelReimbursementRequested: true },
    })
    expect(earlyRsvp.statusCode).toBe(403)

    // Redeem then RSVP
    await app.inject({
      method: 'POST',
      url: '/api/welcome-back/WB-JORDAN-2027/redeem',
      headers: { authorization: clientAuth },
    })

    const rsvpRes = await app.inject({
      method: 'POST',
      url: '/api/welcome-back/WB-JORDAN-2027/rsvp',
      headers: { authorization: clientAuth },
      payload: { attendance: 'in_person', partySize: 2, travelReimbursementRequested: true },
    })
    expect(rsvpRes.statusCode).toBe(200)
    expect(rsvpRes.json().invite.summitRsvpStatus).toBe('in_person')
    expect(rsvpRes.json().invite.travelReimbursementRequested).toBe(true)

    // Auto-confirmed row exists in summit_signups
    const [signup] = await db.select().from(summitSignups).where(eq(summitSignups.email, 'jordan@example.com'))
    expect(signup).toMatchObject({
      joinAs: 'in_person',
      partySize: 2,
      inPersonStatus: 'confirmed',
      source: 'welcome-back-vip',
    })

    // Admin list totals reflect the VIP RSVP and $500 committed
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/admin/welcome-back',
      headers: { authorization: adminAuth },
    })
    expect(listRes.statusCode).toBe(200)
    expect(listRes.json().totals).toMatchObject({
      total: 1,
      redeemed: 1,
      summitInPerson: 1,
      summitInPersonPeople: 2,
      travelRequested: 1,
      travelCommittedUsd: 500,
    })
  })

  it('supports bulk import, revoke/restore, and comp expiry fallback in getSubscription', async () => {
    const { auth: adminAuth } = await asAdmin()

    const bulkRes = await app.inject({
      method: 'POST',
      url: '/api/admin/welcome-back/bulk',
      headers: { authorization: adminAuth },
      payload: {
        items: [
          { recipientName: 'Sam Carter', recipientOrg: 'Orbit XR' },
          { recipientName: 'Maya Lin', personalNote: 'Hope to see you in Melbourne!' },
          { recipientName: '' },
        ],
        defaults: { cardStyle: 'note_card' },
      },
    })
    expect(bulkRes.statusCode).toBe(201)
    expect(bulkRes.json().created).toHaveLength(2)
    expect(bulkRes.json().errors).toHaveLength(1)

    const first = bulkRes.json().created[0]
    // Revoke blocks redeem
    const revokeRes = await app.inject({
      method: 'PATCH',
      url: `/api/admin/welcome-back/${first.id}`,
      headers: { authorization: adminAuth },
      payload: { revoked: true },
    })
    expect(revokeRes.statusCode).toBe(200)
    expect(revokeRes.json().invite.status).toBe('revoked')

    const client = await createUser({ email: 'sam@orbit.example' })
    const blockedRes = await app.inject({
      method: 'POST',
      url: `/api/welcome-back/${first.code}/redeem`,
      headers: { authorization: `Bearer ${tokenFor(client)}` },
    })
    expect(blockedRes.statusCode).toBe(410)
    expect(blockedRes.json().error).toBe('revoked')

    // Expired comp subscription falls back to free in getSubscription()
    await db.insert(subscriptions).values({
      userId: client.id,
      tier: 'studio',
      status: 'active',
      currentPeriodStart: new Date(Date.now() - 86400_000 * 800),
      currentPeriodEnd: new Date(Date.now() - 86400_000),
    })
    const expiredSub = await getSubscription(client.id)
    expect(expiredSub.tier).toBe('free')
    expect(expiredSub.status).toBe('canceled')

    // Deleting an unredeemed invite works
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/admin/welcome-back/${first.id}`,
      headers: { authorization: adminAuth },
    })
    expect(delRes.statusCode).toBe(200)
    const remaining = await db.select().from(welcomeBackInvites)
    expect(remaining).toHaveLength(1)
  })
})
