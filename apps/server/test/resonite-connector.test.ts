import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { BEAT_CODE_CONSENT_VERSION } from '@virvixr/shared'
import { db } from '../src/db/connection.js'
import { beatClaims, beats, beatScenes, users } from '../src/db/schema.js'
import { noteSuspension } from '../src/auth/suspensions.js'
import { config } from '../src/config.js'
import { claimWithTicket, codeFor, openClaimCode } from '../src/beats/claim-code.js'
import { resetDb } from './helpers/db.js'
import { createElement, createScene, createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

describe('LIV-210: Resonite connector — world management, ProtoFlux state feed, and BEATs', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let host: TestUser
  let visitor: TestUser
  let stranger: TestUser
  let prevBeatsEnabled: boolean

  beforeEach(async () => {
    await resetDb()
    prevBeatsEnabled = config.beats.enabled
    config.beats.enabled = true
    app = await testApp()
    host = await createUser({ name: 'Resonite Host' })
    visitor = await createUser({ name: 'VR Visitor', wallet: null, emailVerified: true })
    stranger = await createUser({ name: 'Stranger' })
  })

  afterEach(async () => {
    config.beats.enabled = prevBeatsEnabled
    await app.close()
  })

  const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })

  it('connects a Resonite world, serves ProtoFlux scene + active BEAT rotating code & QR PNG, and lets a wallet-less visitor claim a waiting BEAT', async () => {
    const { scene, preset } = await createScene(host, 'Resonite Stage')
    await createElement(preset.id, {
      type: 'video',
      name: 'Stage Stream',
      properties: { isLive: true, liveSrc: 'https://stream.virvi.io/live/resonite.m3u8' },
    })
    await createElement(preset.id, {
      type: 'image',
      name: 'Event Poster',
      properties: { imageSrc: 'https://cdn.virvi.io/resonite-poster.png' },
    })

    const now = Date.now()
    const [beat] = await db
      .insert(beats)
      .values({
        creatorId: host.id,
        name: 'Resonite Launch Party',
        description: 'Live in Resonite VR',
        chain: 'polygon',
        startsAt: new Date(now - 60_000),
        endsAt: new Date(now + 3_600_000),
        minPresentSeconds: 300,
        supplyCap: 100,
        status: 'live',
        allowedClaims: ['resonite'],
        walletRequired: false,
      })
      .returning()
    await db.insert(beatScenes).values({ beatId: beat.id, sceneId: scene.id })

    // 1. Host connects a Resonite world
    const created = await app.inject({
      method: 'POST',
      url: '/api/resonite/worlds',
      headers: as(host),
      payload: { sceneId: scene.id, name: 'Main VR Club' },
    })
    expect(created.statusCode).toBe(201)
    const { world, key } = created.json()
    expect(key).toMatch(/^virvi_res_/)
    expect(world.name).toBe('Main VR Club')
    expect(world.lastSeenAt).toBeNull()

    // Stranger cannot list, rename, rotate, or delete
    expect((await app.inject({ method: 'GET', url: `/api/resonite/worlds?sceneId=${scene.id}`, headers: as(stranger) })).statusCode).toBe(404)
    expect((await app.inject({ method: 'PATCH', url: `/api/resonite/worlds/${world.id}`, headers: as(stranger), payload: { name: 'Nope' } })).statusCode).toBe(404)
    expect((await app.inject({ method: 'DELETE', url: `/api/resonite/worlds/${world.id}`, headers: as(stranger) })).statusCode).toBe(404)

    // 2. ProtoFlux polls world state with world key + version header
    const stateRes = await app.inject({
      method: 'GET',
      url: '/api/resonite/world/state',
      headers: {
        authorization: `Bearer ${key}`,
        'x-virvi-app-version': '1.0.0',
      },
    })
    expect(stateRes.statusCode).toBe(200)
    const state = stateRes.json()
    expect(state.scene).toMatchObject({ id: scene.id, name: 'Resonite Stage' })
    expect(state.videos).toHaveLength(1)
    expect(state.videos[0]).toMatchObject({ name: 'Stage Stream', isLive: true, src: 'https://stream.virvi.io/live/resonite.m3u8' })
    expect(state.images).toHaveLength(1)
    expect(state.beat).toBeTruthy()
    expect(state.beat.id).toBe(beat.id)
    expect(state.beat.code.endsWith('.r')).toBe(true)
    expect(state.beat.qrUrl).toContain('/api/resonite/beat-qr.png?c=')

    // Dashboard sees lastSeenAt and appVersion updated
    const listRes = await app.inject({ method: 'GET', url: `/api/resonite/worlds?sceneId=${scene.id}`, headers: as(host) })
    expect(listRes.statusCode).toBe(200)
    expect(listRes.json().worlds[0]).toMatchObject({ name: 'Main VR Club', appVersion: '1.0.0' })
    expect(listRes.json().worlds[0].lastSeenAt).toBeTruthy()

    // 3. Resonite StaticTexture2D loads the QR PNG endpoint
    const qrRes = await app.inject({
      method: 'GET',
      url: `/api/resonite/beat-qr.png?c=${encodeURIComponent(state.beat.code)}`,
    })
    expect(qrRes.statusCode).toBe(200)
    expect(qrRes.headers['content-type']).toBe('image/png')
    expect(qrRes.rawPayload.subarray(0, 4).toString('hex')).toBe('89504e47')

    // Door / Hyperfy code rejected on Resonite QR endpoint
    const hyperfyCode = codeFor(beat.id, now, 'hyperfy')
    expect((await app.inject({ method: 'GET', url: `/api/resonite/beat-qr.png?c=${encodeURIComponent(hyperfyCode)}` })).statusCode).toBe(410)

    // 4. Visitor with no wallet opens the Resonite claim code and claims a waiting BEAT
    const opened = await openClaimCode(state.beat.code)
    expect(opened.beat.name).toBe('Resonite Launch Party')
    const claimed = await claimWithTicket(
      { id: visitor.id, verified: true },
      { ticket: opened.ticket, consentVersion: BEAT_CODE_CONSENT_VERSION },
    )
    expect(claimed).toEqual({ status: 'waiting', wallet: null })

    const [claimRow] = await db.select().from(beatClaims).where(eq(beatClaims.userId, visitor.id))
    expect(claimRow).toMatchObject({ beatId: beat.id, status: 'waiting', source: 'resonite' })

    // 5. Key rotation invalidates old key immediately
    const rotated = await app.inject({ method: 'POST', url: `/api/resonite/worlds/${world.id}/rotate-key`, headers: as(host) })
    expect(rotated.statusCode).toBe(200)
    const newKey = rotated.json().key as string
    expect(newKey).not.toBe(key)
    expect((await app.inject({ method: 'GET', url: '/api/resonite/world/state', headers: { authorization: `Bearer ${key}` } })).statusCode).toBe(401)
    expect((await app.inject({ method: 'GET', url: '/api/resonite/world/state', headers: { 'x-virvi-world-key': newKey } })).statusCode).toBe(200)

    // 6. Rename & disconnect
    const renamed = await app.inject({ method: 'PATCH', url: `/api/resonite/worlds/${world.id}`, headers: as(host), payload: { name: 'Resonite Loft' } })
    expect(renamed.statusCode).toBe(200)
    expect(renamed.json().world.name).toBe('Resonite Loft')
    expect((await app.inject({ method: 'DELETE', url: `/api/resonite/worlds/${world.id}`, headers: as(host) })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/resonite/world/state', headers: { 'x-virvi-world-key': newKey } })).statusCode).toBe(401)
  })

  it('rejects control chars in world names, sets no-store on key responses, and blocks suspended owners from polling world state', async () => {
    const { scene } = await createScene(host, 'Guarded Stage')

    const badName = await app.inject({
      method: 'POST',
      url: '/api/resonite/worlds',
      headers: as(host),
      payload: { sceneId: scene.id, name: 'Bad\nName' },
    })
    expect(badName.statusCode).toBe(400)

    const created = await app.inject({
      method: 'POST',
      url: '/api/resonite/worlds',
      headers: as(host),
      payload: { sceneId: scene.id, name: 'Clean Stage' },
    })
    expect(created.statusCode).toBe(201)
    expect(created.headers['cache-control']).toBe('no-store')
    expect(created.headers['pragma']).toBe('no-cache')
    const { key } = created.json()

    await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, host.id))
    noteSuspension(host.id, true)
    try {
      const blocked = await app.inject({
        method: 'GET',
        url: '/api/resonite/world/state',
        headers: { authorization: `Bearer ${key}` },
      })
      expect(blocked.statusCode).toBe(403)
      expect(blocked.json().error).toBe('account_suspended')
    } finally {
      noteSuspension(host.id, false)
    }
  })
})
