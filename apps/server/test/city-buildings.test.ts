import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { cityBuildingLeases, creatorLedgerEntries, sceneElementInstances } from '../src/db/schema.js'
import { handleWebhookEvent, setStripe } from '../src/integrations/stripe.js'
import { expireEndedCityLeases } from '../src/city/buildings.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, testApp, tokenFor } from './helpers/factories.js'

function mockStripe() {
  const sessions: any[] = []
  setStripe({
    checkout: {
      sessions: {
        create: async (args: any) => {
          const id = `cs_city_${sessions.length + 1}`
          sessions.push({ id, args })
          return { id, url: `https://checkout.stripe.test/c/${id}` }
        },
      },
    },
  })
  return { sessions }
}

describe('Virvi City Zoned Buildings, Boundaries, Zone Rules & Non-Destructive Archives (LIV-19)', () => {
  beforeEach(async () => {
    await resetDb()
  })

  afterEach(() => {
    setStripe(null)
  })

  it('enforces building boundaries and per-zone rules (no audio in storefront, audio allowed in music venue), archives items on lease end, and restores them into a new building', async () => {
    const app = await testApp()
    const owner = await createUser({ email: 'mayor@virvi.io' })
    const ownerToken = await tokenFor(owner)
    const { scene, preset } = await createScene(owner, 'Virvi City Central')

    // Create two zoned buildings: a quiet Storefront (audio disallowed) and a Music Venue (audio allowed)
    const sfRes = await app.inject({
      method: 'POST',
      url: `/api/scenes/${scene.id}/city-buildings`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        name: 'Corner Boutique #1',
        zone: 'storefront',
        description: 'Prime corner shop on Main Plaza',
        area: { minX: 0, maxX: 12, minZ: 0, maxZ: 12 },
      },
    })
    expect(sfRes.statusCode).toBe(201)
    const storefront = sfRes.json().building
    expect(storefront.zoneRules.allowAudio).toBe(false)

    const mvRes = await app.inject({
      method: 'POST',
      url: `/api/scenes/${scene.id}/city-buildings`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        name: 'Echo Sound Stage',
        zone: 'music_venue',
        area: { minX: 20, maxX: 40, minZ: 0, maxZ: 20 },
      },
    })
    expect(mvRes.statusCode).toBe(201)
    const musicVenue = mvRes.json().building
    expect(musicVenue.zoneRules.allowAudio).toBe(true)

    // Public catalog lists both buildings with no private owner PII
    const pubRes = await app.inject({ method: 'GET', url: '/api/city/buildings' })
    expect(pubRes.statusCode).toBe(200)
    expect(pubRes.json().buildings).toHaveLength(2)
    expect(JSON.stringify(pubRes.json())).not.toContain('mayor@virvi.io')

    // Tenant claims the free storefront
    const tenant = await createUser({ email: 'shopkeeper@example.com' })
    const tenantToken = await tokenFor(tenant)

    const claimRes = await app.inject({
      method: 'POST',
      url: `/api/city/buildings/${storefront.id}/lease`,
      headers: { authorization: `Bearer ${tenantToken}` },
    })
    expect(claimRes.statusCode).toBe(201)
    expect(claimRes.json().mode).toBe('claimed')
    const sfLeaseId = claimRes.json().lease.id

    // Per-zone rule: audio (sound) is refused in storefront
    const badAudio = await app.inject({
      method: 'POST',
      url: `/api/presets/${preset.id}/elements`,
      headers: { authorization: `Bearer ${tenantToken}` },
      payload: { type: 'sound', name: 'Loud Speaker', properties: { audioSrc: 'https://cdn.example/beat.mp3' } },
    })
    expect(badAudio.statusCode).toBe(403)
    expect(badAudio.json().error).toBe('zone_rule_violation')

    // 3D model is allowed in storefront
    const modelRes = await app.inject({
      method: 'POST',
      url: `/api/presets/${preset.id}/elements`,
      headers: { authorization: `Bearer ${tenantToken}` },
      payload: { type: 'model', name: 'Display Table', properties: { modelSrc: 'https://cdn.example/table.glb' } },
    })
    expect(modelRes.statusCode).toBe(201)
    const tableId = modelRes.json().element.id

    // Placing outside the building boundary is refused (403 outside_area)
    const outsidePlace = await app.inject({
      method: 'POST',
      url: `/api/elements/${tableId}/instances`,
      headers: { authorization: `Bearer ${tenantToken}` },
      payload: { position: { x: 25, y: 0, z: 5 } },
    })
    expect(outsidePlace.statusCode).toBe(403)
    expect(outsidePlace.json().error).toBe('outside_area')

    // Placing inside the building boundary succeeds
    const insidePlace = await app.inject({
      method: 'POST',
      url: `/api/elements/${tableId}/instances`,
      headers: { authorization: `Bearer ${tenantToken}` },
      payload: { position: { x: 6, y: 0, z: 6 } },
    })
    expect(insidePlace.statusCode).toBe(201)

    // Renew the free lease
    const renewRes = await app.inject({
      method: 'POST',
      url: `/api/city/leases/${sfLeaseId}/renew`,
      headers: { authorization: `Bearer ${tenantToken}` },
    })
    expect(renewRes.statusCode).toBe(200)
    expect(renewRes.json().mode).toBe('renewed')
    expect(renewRes.json().lease.renewedCount).toBe(1)

    // Expire the lease -> building returns to pool, live instance removed, items archived for tenant (NOT lost!)
    await db
      .update(cityBuildingLeases)
      .set({ endsAt: new Date(Date.now() - 60_000) })
      .where(eq(cityBuildingLeases.id, sfLeaseId))

    const sweep = await expireEndedCityLeases(new Date())
    expect(sweep).toEqual({ expired: 1, archivedItems: 1 })

    const remainingInsts = await db.select().from(sceneElementInstances)
    expect(remainingInsts).toHaveLength(0)

    // Tenant sees their saved archive in /api/city/my-leases
    const myRes = await app.inject({
      method: 'GET',
      url: '/api/city/my-leases',
      headers: { authorization: `Bearer ${tenantToken}` },
    })
    expect(myRes.statusCode).toBe(200)
    expect(myRes.json().archives).toHaveLength(1)
    expect(myRes.json().archives[0]).toMatchObject({ buildingName: 'Corner Boutique #1', itemCount: 1 })
    const archiveId = myRes.json().archives[0].id

    // Tenant claims the Music Venue -> now audio IS allowed AND they can restore their saved table into it!
    const claimMv = await app.inject({
      method: 'POST',
      url: `/api/city/buildings/${musicVenue.id}/lease`,
      headers: { authorization: `Bearer ${tenantToken}` },
    })
    expect(claimMv.statusCode).toBe(201)
    const mvLeaseId = claimMv.json().lease.id

    const okAudio = await app.inject({
      method: 'POST',
      url: `/api/presets/${preset.id}/elements`,
      headers: { authorization: `Bearer ${tenantToken}` },
      payload: { type: 'sound', name: 'Stage PA', properties: { audioSrc: 'https://cdn.example/pa.mp3' } },
    })
    expect(okAudio.statusCode).toBe(201)

    const restoreRes = await app.inject({
      method: 'POST',
      url: `/api/city/leases/${mvLeaseId}/restore-archive/${archiveId}`,
      headers: { authorization: `Bearer ${tenantToken}` },
    })
    expect(restoreRes.statusCode).toBe(200)
    expect(restoreRes.json()).toEqual({ restoredCount: 1, skippedCount: 0 })

    // Restored item was translated smoothly inside the Music Venue's coordinates (x 20..40, z 0..20)
    const restoredInsts = await db.select().from(sceneElementInstances)
    expect(restoredInsts).toHaveLength(1)
    const pos = restoredInsts[0].position as { x: number; y: number; z: number }
    expect(pos.x).toBeGreaterThanOrEqual(20)
    expect(pos.x).toBeLessThanOrEqual(40)
    expect(pos.z).toBeGreaterThanOrEqual(0)
    expect(pos.z).toBeLessThanOrEqual(20)

    await app.close()
  })

  it('supports paid monthly building rentals via Stripe Checkout and credits the city owner 90/10 ledger', async () => {
    const { sessions } = mockStripe()
    const app = await testApp()

    const owner = await createUser({ email: 'city-owner@virvi.io' })
    const ownerToken = await tokenFor(owner)
    const { scene } = await createScene(owner, 'Virvi City Neon Strip')

    const bRes = await app.inject({
      method: 'POST',
      url: `/api/scenes/${scene.id}/city-buildings`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        name: 'Club Neon Penthouse',
        zone: 'club',
        area: { minX: 0, maxX: 16, minZ: 0, maxZ: 16 },
        monthlyPriceCents: 5000, // $50.00/mo
      },
    })
    expect(bRes.statusCode).toBe(201)
    const building = bRes.json().building

    const tenant = await createUser({ email: 'dj@example.com' })
    const tenantToken = await tokenFor(tenant)

    const rentRes = await app.inject({
      method: 'POST',
      url: `/api/city/buildings/${building.id}/lease`,
      headers: { authorization: `Bearer ${tenantToken}` },
    })
    expect(rentRes.statusCode).toBe(201)
    expect(rentRes.json().mode).toBe('checkout')
    expect(rentRes.json().priceCents).toBe(5000)
    expect(sessions).toHaveLength(1)

    // Complete Stripe Checkout webhook (and replay twice to verify idempotency)
    const evt = {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: sessions[0].id,
          payment_status: 'paid',
          payment_intent: 'pi_city_1',
          metadata: {
            kind: 'city_lease',
            leaseId: rentRes.json().leaseId,
            buildingId: building.id,
            tenantUserId: tenant.id,
          },
        },
      },
    }
    await handleWebhookEvent(evt)
    await handleWebhookEvent(evt)

    // Lease is active and owner received 90% ($45.00) in unified creator ledger
    const ledger = await db.select().from(creatorLedgerEntries).where(eq(creatorLedgerEntries.userId, owner.id))
    expect(ledger).toHaveLength(1)
    expect(ledger[0]).toMatchObject({
      source: 'city_lease',
      grossCents: 5000,
      platformFeeCents: 500,
      netCents: 4500,
    })

    await app.close()
  })

  it('reconfigures a building area and zoning and immediately syncs the active tenant edit boundary', async () => {
    const app = await testApp()
    const owner = await createUser({ email: 'zoning-admin@virvi.io' })
    const ownerToken = await tokenFor(owner)
    const { scene, preset } = await createScene(owner, 'Virvi City Zoning')

    const createdRes = await app.inject({
      method: 'POST',
      url: `/api/scenes/${scene.id}/city-buildings`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        name: 'West Arcade #1',
        zone: 'storefront',
        area: { minX: 0, maxX: 10, minZ: 0, maxZ: 10 },
      },
    })
    expect(createdRes.statusCode).toBe(201)
    const building = createdRes.json().building

    const tenant = await createUser({ email: 'arcade-tenant@example.com' })
    const tenantToken = await tokenFor(tenant)
    const claimRes = await app.inject({
      method: 'POST',
      url: `/api/city/buildings/${building.id}/lease`,
      headers: { authorization: `Bearer ${tenantToken}` },
    })
    expect(claimRes.statusCode).toBe(201)

    const modelRes = await app.inject({
      method: 'POST',
      url: `/api/presets/${preset.id}/elements`,
      headers: { authorization: `Bearer ${tenantToken}` },
      payload: { type: 'model', name: 'Booth Counter', properties: { modelSrc: 'https://cdn.example/counter.glb' } },
    })
    expect(modelRes.statusCode).toBe(201)
    const counterId = modelRes.json().element.id

    // Outside initial 0..10 bounds is refused
    const beforePlace = await app.inject({
      method: 'POST',
      url: `/api/elements/${counterId}/instances`,
      headers: { authorization: `Bearer ${tenantToken}` },
      payload: { position: { x: 15, y: 0, z: 15 } },
    })
    expect(beforePlace.statusCode).toBe(403)
    expect(beforePlace.json().error).toBe('outside_area')

    // Admin expands area to 0..20 and re-zones to studio with vertical bounds y 2..8 and audio enabled
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/city/buildings/${building.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        zone: 'studio',
        area: { minX: 0, maxX: 20, minZ: 0, maxZ: 20, minY: 2, maxY: 8 },
        zoneRules: { allowAudio: true, allowVideo: true, allowModels: true, allowImages: true, maxItems: 60 },
      },
    })
    expect(patchRes.statusCode).toBe(200)
    expect(patchRes.json().building).toMatchObject({
      zone: 'studio',
      area: { minX: 0, maxX: 20, minZ: 0, maxZ: 20, minY: 2, maxY: 8 },
    })
    expect(patchRes.json().building.zoneRules.allowAudio).toBe(true)

    // Above ceiling (y=12) or below floor (y=0.5) is refused (403 outside_area)
    const tooHigh = await app.inject({
      method: 'POST',
      url: `/api/elements/${counterId}/instances`,
      headers: { authorization: `Bearer ${tenantToken}` },
      payload: { position: { x: 15, y: 12, z: 15 } },
    })
    expect(tooHigh.statusCode).toBe(403)
    expect(tooHigh.json().error).toBe('outside_area')

    // Tenant can now place at (15, 4, 15) inside vertical bounds AND add audio immediately!
    const afterPlace = await app.inject({
      method: 'POST',
      url: `/api/elements/${counterId}/instances`,
      headers: { authorization: `Bearer ${tenantToken}` },
      payload: { position: { x: 15, y: 4, z: 15 } },
    })
    expect(afterPlace.statusCode).toBe(201)

    const afterAudio = await app.inject({
      method: 'POST',
      url: `/api/presets/${preset.id}/elements`,
      headers: { authorization: `Bearer ${tenantToken}` },
      payload: { type: 'sound', name: 'Studio Monitor', properties: { audioSrc: 'https://cdn.example/loop.mp3' } },
    })
    expect(afterAudio.statusCode).toBe(201)

    await app.close()
  })
})
