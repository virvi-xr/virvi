import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { ads, contentReports, mediaAssets, moderationActions, notifications, venues } from '../src/db/schema.js'
import { screenUploadDeterministic } from '../src/moderation/content-reports.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

describe('LIV-34: Unified scene & ad reporting, automated upload screening, and admin moderation resolution', () => {
  it('flags suspicious filenames and metadata prompts deterministically without false positives on normal media', () => {
    expect(screenUploadDeterministic({ filename: 'concert-poster.png', contentType: 'image/png' }).flagged).toBe(false)
    const spoof = screenUploadDeterministic({ filename: 'drop.exe.png', contentType: 'image/png' })
    expect(spoof.flagged).toBe(true)
    expect(spoof.reasons).toContain('executable_spoof')
    const lure = screenUploadDeterministic({
      filename: 'promo.png',
      contentType: 'image/png',
      metadata: { prompt: 'claim free eth wallet drainer' },
    })
    expect(lure.flagged).toBe(true)
    expect(lure.reasons).toContain('phishing_lure')
  })

  describe('HTTP reporting, automated screening, and admin moderation actions', () => {
    let app: Awaited<ReturnType<typeof testApp>>
    let admin: TestUser
    let owner: TestUser
    let reporter: TestUser

    beforeEach(async () => {
      await resetDb()
      app = await testApp()
      admin = await createUser({ role: 'admin', name: 'Admin' })
      owner = await createUser({ role: 'creator', name: 'Owner' })
      reporter = await createUser({ role: 'creator', name: 'Reporter' })
    })

    afterEach(async () => {
      await app.close()
    })

    const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })

    it('reports scenes and ads with deduplication, auto-flags suspicious uploads, and lets admins resolve + log + notify owners', async () => {
      const { scene, preset } = await createScene(owner, 'Neon Plaza')
      await db.insert(venues).values({ sceneId: scene.id, defaultPresetId: preset.id, name: 'Neon Plaza Venue', slug: 'neon-plaza', isListed: true, rules: {} })

      const [ad] = await db
        .insert(ads)
        .values({
          name: 'Shady Banner',
          kind: 'partner',
          clickUrl: 'https://shady.example',
          reviewStatus: 'approved',
          status: 'active',
          audience: 'family',
          createdBy: owner.id,
        })
        .returning()

      // Report scene + deduplicate second report from same user
      const scRep1 = await app.inject({
        method: 'POST',
        url: `/api/scenes/${scene.id}/report`,
        headers: as(reporter),
        payload: { reason: 'spam', details: 'Misleading links' },
      })
      expect(scRep1.statusCode).toBe(201)
      expect(scRep1.json().duplicate).toBe(false)

      const scRep2 = await app.inject({
        method: 'POST',
        url: `/api/scenes/${scene.id}/report`,
        headers: as(reporter),
        payload: { reason: 'spam' },
      })
      expect(scRep2.statusCode).toBe(200)
      expect(scRep2.json().duplicate).toBe(true)

      // Report ad
      const adRep = await app.inject({
        method: 'POST',
        url: `/api/ads/${ad.id}/report`,
        headers: as(reporter),
        payload: { reason: 'misleading', details: 'Fake giveaway claim' },
      })
      expect(adRep.statusCode).toBe(201)

      // Upload a suspicious filename -> automatically flagged into content_reports
      const up = await app.inject({
        method: 'POST',
        url: '/api/media/upload',
        headers: as(owner),
        payload: {
          filename: 'wallet-drainer.png',
          contentType: 'image/png',
          data: TINY_PNG_B64,
        },
      })
      expect(up.statusCode).toBe(201)

      // Non-admin blocked from admin queue
      expect((await app.inject({ method: 'GET', url: '/api/admin/content-reports', headers: as(reporter) })).statusCode).toBe(403)

      // Admin sees all 3 open reports (scene, ad, automated media)
      const queue = await app.inject({ method: 'GET', url: '/api/admin/content-reports', headers: as(admin) })
      expect(queue.statusCode).toBe(200)
      const reports = queue.json().reports as Array<{ id: string; targetType: string; source: string }>
      expect(reports).toHaveLength(3)
      const sceneRepRow = reports.find((r) => r.targetType === 'scene')!
      const adRepRow = reports.find((r) => r.targetType === 'ad')!
      const mediaRepRow = reports.find((r) => r.targetType === 'media')!
      expect(mediaRepRow.source).toBe('automated')

      // Admin hides scene -> venue is unlisted, owner notified, logged
      const hideScene = await app.inject({
        method: 'POST',
        url: `/api/admin/content-reports/${sceneRepRow.id}/resolve`,
        headers: as(admin),
        payload: { decision: 'hide', note: 'Unlisted pending review' },
      })
      expect(hideScene.statusCode).toBe(200)
      const [venueAfter] = await db.select().from(venues).where(eq(venues.sceneId, scene.id))
      expect(venueAfter.isListed).toBe(false)

      // Admin removes ad -> paused + rejected
      const removeAd = await app.inject({
        method: 'POST',
        url: `/api/admin/content-reports/${adRepRow.id}/resolve`,
        headers: as(admin),
        payload: { decision: 'remove', note: 'Violates ad guidelines' },
      })
      expect(removeAd.statusCode).toBe(200)
      const [adAfter] = await db.select().from(ads).where(eq(ads.id, ad.id))
      expect(adAfter.status).toBe('paused')
      expect(adAfter.reviewStatus).toBe('rejected')

      // Admin removes auto-flagged media -> asset marked failed + logged + owner warned
      const removeMedia = await app.inject({
        method: 'POST',
        url: `/api/admin/content-reports/${mediaRepRow.id}/resolve`,
        headers: as(admin),
        payload: { decision: 'remove', note: 'Phishing bait' },
      })
      expect(removeMedia.statusCode).toBe(200)
      const [mediaAfter] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, up.json().asset.id))
      expect(mediaAfter.status).toBe('failed')

      // Moderation audit log recorded all 3 actions and owner received notifications
      const logRows = await db.select().from(moderationActions)
      expect(logRows).toHaveLength(3)
      const ownerNotifs = await db.select().from(notifications).where(eq(notifications.userId, owner.id))
      expect(ownerNotifs.length).toBeGreaterThanOrEqual(3)
      expect(await db.select().from(contentReports).where(eq(contentReports.status, 'open'))).toHaveLength(0)
    })
  })
})
