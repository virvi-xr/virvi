import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { sceneElements, scenePresets, sceneRoles, scenes, users } from '../src/db/schema.js'
import { resetSuspensions } from '../src/auth/suspensions.js'
import { resetDb } from './helpers/db.js'
import { createElement, createScene, createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex')

describe('LIV-199: Second Life HUD pairing, compact state, and in-world scene edits', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let owner: TestUser
  let stranger: TestUser

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
    owner = await createUser({ name: 'SL Host' })
    stranger = await createUser({ name: 'Stranger' })
  })

  afterEach(async () => {
    await app.close()
  })

  const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })

  it('pairs a Second Life HUD via code, enforces edit access, edits presets/videos/images under 16 KB, and honors revocation', async () => {
    const { scene, preset: preset1 } = await createScene(owner, 'Silt Lounge SL')
    const [preset2] = await db.insert(scenePresets).values({ sceneId: scene.id, name: 'Afterparty Mode' }).returning()
    const video = await createElement(preset1.id, {
      type: 'video',
      name: 'Main Stage Screen',
      properties: { isLive: false, liveSrc: '' },
    })
    const image = await createElement(preset1.id, {
      type: 'image',
      name: 'Poster Wall',
      properties: { imageSrc: 'https://cdn.virvi.io/poster.png' },
    })

    const secret = 'sl-hud-local-secret-0123456789abcdef'
    const avatarKey = '11111111-2222-3333-4444-555555555555'

    // 1. LSL HUD starts pairing
    const start = await app.inject({
      method: 'POST',
      url: '/api/sl/pair',
      payload: {
        sceneId: scene.id,
        avatarKey,
        avatarName: 'Nova Resident',
        secretHash: sha256Hex(secret),
      },
    })
    expect(start.statusCode).toBe(201)
    const { code, approveUrl } = start.json()
    expect(code).toBeTruthy()
    expect(approveUrl).toContain(`/pair/sl/${code}`)

    // Claim before approval -> pending
    const pendingClaim = await app.inject({
      method: 'POST',
      url: `/api/sl/pair/${code}/claim`,
      payload: { secret },
    })
    expect(pendingClaim.statusCode).toBe(200)
    expect(pendingClaim.json().status).toBe('pending')

    // Stranger cannot approve
    const badApprove = await app.inject({
      method: 'POST',
      url: `/api/sl/pair/${code}/approve`,
      headers: as(stranger),
      payload: {},
    })
    expect(badApprove.statusCode).toBe(403)

    // Owner views approval info & approves
    const lookup = await app.inject({ method: 'GET', url: `/api/sl/pair/${code}`, headers: as(owner) })
    expect(lookup.statusCode).toBe(200)
    expect(lookup.json().pairing).toMatchObject({ sceneName: 'Silt Lounge SL', avatarName: 'Nova Resident', canApprove: true, role: 'host' })

    const approved = await app.inject({
      method: 'POST',
      url: `/api/sl/pair/${code}/approve`,
      headers: as(owner),
      payload: {},
    })
    expect(approved.statusCode).toBe(200)

    // Wrong secret rejected on claim
    expect((await app.inject({ method: 'POST', url: `/api/sl/pair/${code}/claim`, payload: { secret: 'wrong-secret' } })).statusCode).toBe(401)

    // Valid secret claims scene pass
    const claimed = await app.inject({
      method: 'POST',
      url: `/api/sl/pair/${code}/claim`,
      payload: { secret },
    })
    expect(claimed.statusCode).toBe(200)
    const { token, pairingId, role } = claimed.json()
    expect(role).toBe('host')
    expect(token).toBeTruthy()

    const slAuth = { authorization: `Bearer ${token}` }

    // Second Life pass is default-deny on standard account/scene routes
    expect((await app.inject({ method: 'GET', url: '/api/scenes', headers: slAuth })).statusCode).toBe(403)
    expect((await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}`, headers: slAuth })).statusCode).toBe(403)

    // 2. Fetch compact HUD state (< 16 KB LSL cap)
    const stateRes = await app.inject({ method: 'GET', url: '/api/sl/hud/state', headers: slAuth })
    expect(stateRes.statusCode).toBe(200)
    expect(Buffer.byteLength(stateRes.body, 'utf8')).toBeLessThan(16 * 1024)
    expect(stateRes.json().presets).toHaveLength(2)
    expect(stateRes.json().videos).toHaveLength(1)
    expect(stateRes.json().images).toHaveLength(1)

    // 3. Edit video screen (go live with stream URL) & toggle image off
    const vidEdit = await app.inject({
      method: 'POST',
      url: '/api/sl/hud/video',
      headers: slAuth,
      payload: { elementId: video.id, isLive: true, liveSrc: 'https://stream.virvi.io/live/test.m3u8' },
    })
    expect(vidEdit.statusCode).toBe(200)
    expect(vidEdit.json()).toMatchObject({ ok: true, isLive: true, liveSrc: 'https://stream.virvi.io/live/test.m3u8' })

    const imgEdit = await app.inject({
      method: 'POST',
      url: '/api/sl/hud/image',
      headers: slAuth,
      payload: { elementId: image.id, enabled: false },
    })
    expect(imgEdit.statusCode).toBe(200)
    const [imgAfter] = await db.select().from(sceneElements).where(eq(sceneElements.id, image.id))
    expect(imgAfter.enabled).toBe(false)

    // 4. Switch active preset
    const presetSwitch = await app.inject({
      method: 'POST',
      url: '/api/sl/hud/preset',
      headers: slAuth,
      payload: { presetId: preset2.id },
    })
    expect(presetSwitch.statusCode).toBe(200)
    const [sceneAfter] = await db.select().from(scenes).where(eq(scenes.id, scene.id))
    expect(sceneAfter.activePresetId).toBe(preset2.id)

    // 5. Renew works while active, fails once owner revokes pairing
    const renewed = await app.inject({ method: 'POST', url: `/api/sl/pairings/${pairingId}/renew`, payload: { secret } })
    expect(renewed.statusCode).toBe(200)
    expect(renewed.json().token).toBeTruthy()

    const listMine = await app.inject({ method: 'GET', url: '/api/sl/pairings', headers: as(owner) })
    expect(listMine.statusCode).toBe(200)
    expect(listMine.json().pairings).toHaveLength(1)

    // Stranger cannot revoke owner's pairing
    expect((await app.inject({ method: 'DELETE', url: `/api/sl/pairings/${pairingId}`, headers: as(stranger) })).statusCode).toBe(404)

    // Owner revokes -> HUD pass and renew are immediately rejected
    const revoked = await app.inject({ method: 'DELETE', url: `/api/sl/pairings/${pairingId}`, headers: as(owner) })
    expect(revoked.statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/sl/hud/state', headers: slAuth })).statusCode).toBe(401)
    expect((await app.inject({ method: 'POST', url: `/api/sl/pairings/${pairingId}/renew`, payload: { secret } })).statusCode).toBe(401)
  })

  it('blocks demoted collaborators and suspended owners on SL HUD passes and enforces interactive account guards across new routes', async () => {
    const { scene, preset } = await createScene(owner, 'Security Audit Venue')
    const collab = await createUser({ name: 'Co-Host' })
    await db.insert(sceneRoles).values({
      sceneId: scene.id,
      userId: collab.id,
      walletAddress: '0x00000000000000000000000000000000000000c1',
      role: 'editor',
      grantedBy: owner.id,
    })

    // Pair SL HUD as collaborator
    const secret = 'sl-secret-demote-test'
    const start = await app.inject({
      method: 'POST',
      url: '/api/sl/pair',
      payload: {
        sceneId: scene.id,
        avatarKey: '11111111-2222-3333-4444-555555555555',
        avatarName: 'Collab.Resident',
        secretHash: sha256Hex(secret),
      },
    })
    expect(start.statusCode).toBe(201)
    const { code } = start.json() as { code: string }
    expect((await app.inject({ method: 'POST', url: `/api/sl/pair/${code}/approve`, headers: as(collab) })).statusCode).toBe(200)
    const claimed = await app.inject({ method: 'POST', url: `/api/sl/pair/${code}/claim`, payload: { secret } })
    expect(claimed.statusCode).toBe(200)
    const { token: slToken, pairingId } = claimed.json() as { token: string; pairingId: string }
    const slAuth = { authorization: `Bearer ${slToken}` }
    expect((await app.inject({ method: 'GET', url: '/api/sl/hud/state', headers: slAuth })).statusCode).toBe(200)

    // Remove collaborator from scene -> existing SL HUD pass, mutations, and renew are immediately blocked
    await db.delete(sceneRoles).where(eq(sceneRoles.userId, collab.id))
    const stateAfterDemote = await app.inject({ method: 'GET', url: '/api/sl/hud/state', headers: slAuth })
    expect(stateAfterDemote.statusCode).toBe(403)
    expect(stateAfterDemote.json().error).toBe('scene_access_revoked')

    const presetAfterDemote = await app.inject({
      method: 'POST',
      url: '/api/sl/hud/preset',
      headers: slAuth,
      payload: { presetId: preset.id },
    })
    expect(presetAfterDemote.statusCode).toBe(403)

    const renewAfterDemote = await app.inject({
      method: 'POST',
      url: `/api/sl/pairings/${pairingId}/renew`,
      payload: { secret },
    })
    expect(renewAfterDemote.statusCode).toBe(403)
    expect(renewAfterDemote.json().error).toBe('scene_access_revoked')

    // Re-grant role then suspend collaborator -> SL renew is rejected with 403
    await db.insert(sceneRoles).values({
      sceneId: scene.id,
      userId: collab.id,
      walletAddress: '0x00000000000000000000000000000000000000c1',
      role: 'editor',
      grantedBy: owner.id,
    })
    await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, collab.id))
    resetSuspensions()
    const renewAfterSuspend = await app.inject({
      method: 'POST',
      url: `/api/sl/pairings/${pairingId}/renew`,
      payload: { secret },
    })
    expect(renewAfterSuspend.statusCode).toBe(403)

    // Trial token & read-only/guest tokens are refused on SL, Resonite, Platforms, and Ad Spaces
    const trialToken = app.jwt.sign({ id: owner.id, email: owner.email, kind: 'account', trial: true })
    const trialAuth = { authorization: `Bearer ${trialToken}` }
    expect((await app.inject({ method: 'GET', url: '/api/sl/pairings', headers: trialAuth })).statusCode).toBe(403)
    expect((await app.inject({ method: 'GET', url: '/api/resonite/worlds', headers: trialAuth })).statusCode).toBe(403)
    expect((await app.inject({ method: 'GET', url: '/api/ad-spaces/house-earnings', headers: trialAuth })).statusCode).toBe(403)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/platforms',
          headers: trialAuth,
          payload: { name: 'Trial World', category: 'social' },
        })
      ).statusCode,
    ).toBe(403)

    // Report endpoint sets Cache-Control: private, no-store
    const reportRes = await app.inject({
      method: 'POST',
      url: `/api/scenes/${scene.id}/report`,
      payload: { reason: 'spam', details: 'Test report' },
    })
    expect([200, 201]).toContain(reportRes.statusCode)
    expect(reportRes.headers['cache-control']).toBe('private, no-store')
  })

  it('enforces single-use approve/claim codes and blocks SL HUD mutations on soft-deleted scenes', async () => {
    const { scene, preset } = await createScene(owner, 'Trash Guard Venue')
    const [preset2] = await db.insert(scenePresets).values({ sceneId: scene.id, name: 'Second Preset' }).returning()
    const video = await createElement(preset.id, { type: 'video', name: 'Screen', properties: { isLive: false, liveSrc: '' } })
    const secret = 'sl-single-use-secret'

    const start = await app.inject({
      method: 'POST',
      url: '/api/sl/pair',
      payload: {
        sceneId: scene.id,
        avatarKey: '22222222-2222-3333-4444-555555555555',
        avatarName: 'SingleUse.Resident',
        secretHash: sha256Hex(secret),
      },
    })
    expect(start.statusCode).toBe(201)
    const { code } = start.json() as { code: string }

    // First approve succeeds; second approve cannot overwrite the pairing (409)
    expect((await app.inject({ method: 'POST', url: `/api/sl/pair/${code}/approve`, headers: as(owner) })).statusCode).toBe(200)
    const dupApprove = await app.inject({ method: 'POST', url: `/api/sl/pair/${code}/approve`, headers: as(owner) })
    expect(dupApprove.statusCode).toBe(409)
    expect(dupApprove.json().error).toBe('already_approved')

    // First claim succeeds with no-store; second claim with same code returns expired
    const firstClaim = await app.inject({ method: 'POST', url: `/api/sl/pair/${code}/claim`, payload: { secret } })
    expect(firstClaim.statusCode).toBe(200)
    expect(firstClaim.headers['cache-control']).toBe('no-store')
    expect(firstClaim.json().status).toBe('approved')
    const slAuth = { authorization: `Bearer ${firstClaim.json().token}` }

    const secondClaim = await app.inject({ method: 'POST', url: `/api/sl/pair/${code}/claim`, payload: { secret } })
    expect(secondClaim.statusCode).toBe(200)
    expect(secondClaim.json().status).toBe('expired')

    // Soft-deleting the scene blocks SL HUD preset & video mutations
    await db.update(scenes).set({ deletedAt: new Date() }).where(eq(scenes.id, scene.id))
    expect((await app.inject({ method: 'POST', url: '/api/sl/hud/preset', headers: slAuth, payload: { presetId: preset2.id } })).statusCode).toBe(403)
    expect((await app.inject({ method: 'POST', url: '/api/sl/hud/video', headers: slAuth, payload: { elementId: video.id, enabled: false } })).statusCode).toBe(403)
  })
})
