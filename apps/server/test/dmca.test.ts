import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { assetLibraryItems, moderationActions, users } from '../src/db/schema.js'
import { resetSuspensions } from '../src/auth/suspensions.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

const VALID_NOTICE = {
  claimantName: 'Jane Rights',
  claimantOrganization: 'Rights Studio LLC',
  claimantEmail: 'jane@rights.example',
  claimantPhone: '+1-555-0100',
  claimantAddress: '100 Main St, Orlando, FL 32801, USA',
  workDescription: 'Original low-poly cyberpunk neon jacket 3D model registered in 2025.',
  workUrl: 'https://rights.example/jacket',
  infringingUrls: ['https://virvi.io/assets/12345'],
  goodFaithConfirmed: true,
  perjuryConfirmed: true,
  signature: 'Jane Rights',
}

describe('LIV-35: IP & DMCA takedown process, counter-notices, and repeat-infringer policy', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let admin: TestUser
  let uploader: TestUser
  let bystander: TestUser

  beforeEach(async () => {
    await resetDb()
    resetSuspensions()
    app = await testApp()
    admin = await createUser({ role: 'admin', name: 'Admin Alex' })
    uploader = await createUser({ name: 'Uploader Sam' })
    bystander = await createUser({ name: 'Bystander Pat' })
  })

  afterEach(async () => {
    resetSuspensions()
    await app.close()
  })

  const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })

  it('publishes DMCA policy metadata and validates statutory takedown notice fields', async () => {
    const policyRes = await app.inject({ method: 'GET', url: '/api/dmca/policy' })
    expect(policyRes.statusCode).toBe(200)
    expect(policyRes.json().policy).toMatchObject({
      organization: 'Livication LLC',
      strikeThreshold: 3,
      counterRestoreDays: 14,
    })

    // Rejects missing statutory checkboxes
    expect((await app.inject({
      method: 'POST',
      url: '/api/dmca/notices',
      payload: { ...VALID_NOTICE, goodFaithConfirmed: false },
    })).statusCode).toBe(400)
    expect((await app.inject({
      method: 'POST',
      url: '/api/dmca/notices',
      payload: { ...VALID_NOTICE, perjuryConfirmed: false },
    })).statusCode).toBe(400)
    expect((await app.inject({
      method: 'POST',
      url: '/api/dmca/notices',
      payload: { ...VALID_NOTICE, infringingUrls: ['javascript:alert(1)'] },
    })).statusCode).toBe(400)

    // Valid public notice succeeds without auth
    const res = await app.inject({ method: 'POST', url: '/api/dmca/notices', payload: VALID_NOTICE })
    expect(res.statusCode, res.body).toBe(201)
    expect(res.json().notice.caseNumber).toMatch(/^DMCA-\d{4}-[A-F0-9]{6}$/)
    expect(res.json().notice.status).toBe('open')

    // Non-admin cannot view admin DMCA queue
    expect((await app.inject({ method: 'GET', url: '/api/admin/dmca', headers: as(uploader) })).statusCode).toBe(403)
    const queue = await app.inject({ method: 'GET', url: '/api/admin/dmca', headers: as(admin) })
    expect(queue.statusCode).toBe(200)
    expect(queue.json().notices).toHaveLength(1)
  })

  it('upholds a notice against a 3D asset, allows counter-notice only by affected owner, forwards (14d), and restores clearing the strike', async () => {
    const [asset] = await db.insert(assetLibraryItems).values({
      name: 'Disputed Jacket',
      category: 'wearable',
      storageKey: 'models/disputed-jacket.glb',
      modelUrl: 'https://cdn.virvi.io/models/jacket.glb',
      uploadedBy: uploader.id,
      visibility: 'public',
    }).returning()

    const submit = await app.inject({ method: 'POST', url: '/api/dmca/notices', payload: VALID_NOTICE })
    const { id: noticeId, caseNumber } = submit.json().notice

    // Admin upholds notice linked to the asset -> takes down asset, records strike 1, logs moderation action
    const uphold = await app.inject({
      method: 'POST',
      url: `/api/admin/dmca/notices/${noticeId}/uphold`,
      headers: as(admin),
      payload: { targetType: 'asset', targetId: asset.id, adminNotes: 'Verified match' },
    })
    expect(uphold.statusCode, uphold.body).toBe(200)
    expect(uphold.json()).toMatchObject({ activeStrikes: 1, autoSuspended: false })

    const [takenDown] = await db.select().from(assetLibraryItems).where(eq(assetLibraryItems.id, asset.id))
    expect(takenDown.takenDownAt).not.toBeNull()
    expect(takenDown.takedownReason).toContain(caseNumber)

    // Uploader sees strike 1 on /api/me/dmca-notices
    const mine = await app.inject({ method: 'GET', url: '/api/me/dmca-notices', headers: as(uploader) })
    expect(mine.statusCode).toBe(200)
    expect(mine.json().activeStrikes).toBe(1)
    expect(mine.json().notices[0].caseNumber).toBe(caseNumber)

    const counterPayload = {
      caseNumber,
      respondentName: 'Sam Uploader',
      respondentEmail: 'sam@uploader.example',
      respondentAddress: '200 Oak Ave, Austin, TX 78701, USA',
      removedMaterialDescription: 'Disputed Jacket 3D model removed from my Virvi library.',
      goodFaithStatement: 'I modeled this jacket from scratch in Blender and own all rights.',
      perjuryConfirmed: true,
      jurisdictionConsent: true,
      signature: 'Sam Uploader',
    }

    // Bystander cannot file a counter-notice on uploader's takedown
    expect((await app.inject({
      method: 'POST',
      url: '/api/dmca/counter-notices',
      headers: as(bystander),
      payload: counterPayload,
    })).statusCode).toBe(403)

    // Uploader files counter-notice
    const cn = await app.inject({
      method: 'POST',
      url: '/api/dmca/counter-notices',
      headers: as(uploader),
      payload: counterPayload,
    })
    expect(cn.statusCode, cn.body).toBe(201)
    const counterId = cn.json().counterNotice.id

    // Admin forwards counter-notice -> sets 14-day restoreEligibleAt
    const fwd = await app.inject({
      method: 'POST',
      url: `/api/admin/dmca/counter-notices/${counterId}/forward`,
      headers: as(admin),
      payload: { adminNotes: 'Sent to claimant' },
    })
    expect(fwd.statusCode, fwd.body).toBe(200)
    expect(fwd.json().notice.restoreEligibleAt).toBeTruthy()

    // Admin restores content -> clears strike & restores asset
    const rest = await app.inject({
      method: 'POST',
      url: `/api/admin/dmca/counter-notices/${counterId}/restore`,
      headers: as(admin),
      payload: { adminNotes: '14-day window elapsed with no court filing' },
    })
    expect(rest.statusCode, rest.body).toBe(200)
    expect(rest.json().notice).toMatchObject({ status: 'restored', strikeActive: false })

    const [restoredAsset] = await db.select().from(assetLibraryItems).where(eq(assetLibraryItems.id, asset.id))
    expect(restoredAsset.takenDownAt).toBeNull()

    const mineAfter = await app.inject({ method: 'GET', url: '/api/me/dmca-notices', headers: as(uploader) })
    expect(mineAfter.json().activeStrikes).toBe(0)

    const actions = await db.select().from(moderationActions)
    expect(actions.map((a) => a.action)).toEqual(expect.arrayContaining(['dmca_upheld', 'dmca_counter_forwarded', 'dmca_counter_restored']))
  })

  it('enforces the repeat-infringer policy by automatically suspending on the 3rd active upheld DMCA strike', async () => {
    const fileNotice = async (i: number) => {
      const r = await app.inject({
        method: 'POST',
        url: '/api/dmca/notices',
        payload: { ...VALID_NOTICE, infringingUrls: [`https://virvi.io/assets/item-${i}`] },
      })
      return r.json().notice.id as string
    }

    // Dismissed notice never counts as a strike
    const nDismiss = await fileNotice(0)
    const dRes = await app.inject({
      method: 'POST',
      url: `/api/admin/dmca/notices/${nDismiss}/dismiss`,
      headers: as(admin),
      payload: { targetUserId: uploader.id, adminNotes: 'Not infringing' },
    })
    expect(dRes.statusCode).toBe(200)
    expect(dRes.json().activeStrikes).toBe(0)

    // Strikes 1 and 2 warn but do not suspend
    for (const strike of [1, 2]) {
      const nid = await fileNotice(strike)
      const uRes = await app.inject({
        method: 'POST',
        url: `/api/admin/dmca/notices/${nid}/uphold`,
        headers: as(admin),
        payload: { targetUserId: uploader.id },
      })
      expect(uRes.statusCode).toBe(200)
      expect(uRes.json()).toMatchObject({ activeStrikes: strike, autoSuspended: false })
    }

    // Strike 3 triggers automatic suspension
    const n3 = await fileNotice(3)
    const u3 = await app.inject({
      method: 'POST',
      url: `/api/admin/dmca/notices/${n3}/uphold`,
      headers: as(admin),
      payload: { targetUserId: uploader.id },
    })
    expect(u3.statusCode).toBe(200)
    expect(u3.json()).toMatchObject({ activeStrikes: 3, autoSuspended: true })

    const [suspendedUser] = await db.select().from(users).where(eq(users.id, uploader.id))
    expect(suspendedUser.suspendedAt).not.toBeNull()
    expect(suspendedUser.suspendedReason).toMatch(/Repeat copyright infringement/)

    // Suspended user is immediately blocked on authenticated routes
    const blocked = await app.inject({ method: 'GET', url: '/api/me/dmca-notices', headers: as(uploader) })
    expect(blocked.statusCode).toBe(403)
    expect(blocked.json().error).toBe('account_suspended')
  })
})
