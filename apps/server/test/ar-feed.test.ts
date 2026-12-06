import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { AR_FEED, VideoSourceType } from '@virvixr/shared'
import { db } from '../src/db/connection.js'
import { arMarkers, screenShowings } from '../src/db/schema.js'
import { initBus, publishSceneTouched } from '../src/realtime/bus.js'
import { issueScenePass } from '../src/auth/scene-pass.js'
import { AR_FEED_LIMIT, setArFeedHoldMs, setArFeedLimiter } from '../src/routes/ar-feed.js'
import { TokenBucketLimiter } from '../src/analytics/limiter.js'
import { resetDb } from './helpers/db.js'
import { createElement, createScene, createUser, randomWallet, testApp, tokenFor, type TestUser } from './helpers/factories.js'

const { LocalPresence } = createRequire(import.meta.url)('colyseus') as any

const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('AR marker lookup and space feed', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let owner: TestUser
  let sceneId: string
  let presetId: string
  let spaceId: string
  let markerId: string
  let code: string

  beforeEach(async () => {
    await resetDb()
    initBus(new LocalPresence())
    setArFeedLimiter(new TokenBucketLimiter())
    app = await testApp()
    owner = await createUser()
    const { scene, preset } = await createScene(owner)
    sceneId = scene.id
    presetId = preset.id
    const space = (await app.inject({ method: 'POST', url: `/api/scenes/${sceneId}/ar/spaces`, headers: as(owner), payload: { name: 'Arcade' } })).json()
    spaceId = space.id
    const marker = (await app.inject({ method: 'POST', url: `/api/ar/floors/${space.floors[0].id}/markers`, headers: as(owner), payload: { whereText: 'By the door' } })).json()
    markerId = marker.id
    code = marker.code
  })
  afterEach(async () => {
    setArFeedHoldMs(AR_FEED.holdMs)
    await app.close()
  })

  const publish = () => app.inject({ method: 'PUT', url: `/api/ar/spaces/${spaceId}`, headers: as(owner), payload: { published: true } })
  const lookup = (c = code, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url: `/api/ar/markers/by-code/${c}`, headers })
  const feed = (since?: string, headers: Record<string, string> = {}) =>
    app.inject({ method: 'GET', url: `/api/ar/spaces/${spaceId}/feed${since ? `?since=${since}` : ''}`, headers })

  it('looks up a published marker by code, any case', async () => {
    await publish()
    for (const c of [code, code.toLowerCase()]) {
      const res = await lookup(c)
      expect(res.statusCode).toBe(200)
      expect(res.json()).toMatchObject({ spaceId, markerId, spaceName: 'Arcade', whereText: 'By the door' })
      expect(res.json().floorId).toEqual(expect.any(String))
    }
    expect((await lookup('ZZZZZZZ')).statusCode).toBe(404)
    expect((await lookup('nope')).statusCode).toBe(404)
  })

  it('hides an unpublished space from visitors', async () => {
    expect((await lookup()).statusCode).toBe(404)
    expect((await feed()).statusCode).toBe(404)
    expect((await lookup(code, as(owner))).statusCode).toBe(200)
    expect((await feed(undefined, as(owner))).statusCode).toBe(200)
    // A signed-in stranger is a visitor.
    const stranger = await createUser()
    expect((await lookup(code, as(stranger))).statusCode).toBe(404)
    expect((await feed(undefined, as(stranger))).statusCode).toBe(404)
    // A bad token is an error, not a visitor.
    expect((await feed(undefined, { authorization: 'Bearer nope' })).statusCode).toBe(401)
  })

  it("holds a scene pass to the space's own scene", async () => {
    await publish()
    const other = await createScene(owner, 'Other')
    const pass = (sid: string) => ({ authorization: `Bearer ${issueScenePass(app, owner as any, owner.wallet ?? '0x0', { sceneId: sid, locationId: null }).accessToken}` })
    expect((await feed(undefined, pass(sceneId))).statusCode).toBe(200)
    expect((await lookup(code, pass(sceneId))).statusCode).toBe(200)
    expect((await feed(undefined, pass(other.scene.id))).statusCode).toBe(403)
    expect((await lookup(code, pass(other.scene.id))).statusCode).toBe(403)
  })

  it('the feed returns the space and the scene', async () => {
    await publish()
    await createElement(presetId, { type: 'image', name: 'Pic', properties: { textureSrc: 'https://x/a.png' } })
    const res = await feed()
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.v).toBe(1)
    expect(body.version).toMatch(/^[0-9a-f]{64}$/)
    expect(body.space.sceneId).toBeUndefined()
    expect(body.space.floors[0].markers[0].code).toBe(code)
    expect(body.scene.images).toHaveLength(1)
  })

  describe('scheduled showings (LIV-87)', () => {
    const items = [{ url: 'https://cdn.example/film.mp4', duration: 5400, kind: 'video' as const }]
    let screenId: string
    beforeEach(async () => {
      await publish()
      screenId = (await createElement(presetId, { type: 'video', name: 'Screen', properties: { offType: VideoSourceType.SCHEDULED, playlist: [] } })).id
      await createElement(presetId, { type: 'video', name: 'Plain', properties: { offType: VideoSourceType.PLAYLIST, playlist: [] } })
      // Daily at 00:00 UTC, so one is always running or due within the window
      await db.insert(screenShowings).values({ sceneId, elementId: screenId, title: 'Film', items, recurrence: 'daily', startDate: '2020-01-01', startTime: '00:00', timezone: 'UTC' })
    })

    it('carries the showings of scheduled screens only, and the server clock', async () => {
      const before = Date.now()
      const body = (await feed()).json()
      expect(body.showings).toHaveLength(1)
      expect(body.showings[0].elementId).toBe(screenId)
      expect(body.showings[0].showings[0]).toMatchObject({ title: 'Film', items })
      expect(body.serverTime).toBeGreaterThanOrEqual(before)
      expect(body.serverTime).toBeLessThanOrEqual(Date.now())
    })

    it('the clock does not change the version, so a poll holds; a new showing wakes it', async () => {
      setArFeedHoldMs(200)
      const first = (await feed()).json()
      expect((await feed(first.version)).json().version).toBe(first.version)
      setArFeedHoldMs(5000)
      const held = feed(first.version)
      await sleep(200)
      const res = await app.inject({
        method: 'POST', url: `/api/elements/${screenId}/showings`, headers: as(owner),
        payload: { title: 'Late show', items: [{ url: 'https://cdn.example/late.mp4', duration: 600 }], recurrence: 'daily', startDate: '2020-01-01', startTime: '12:00', timezone: 'UTC' },
      })
      expect(res.statusCode).toBe(201)
      const body = (await held).json()
      expect(body.version).not.toBe(first.version)
      expect(body.showings[0].showings.some((s: { title?: string }) => s.title === 'Late show')).toBe(true)
    })
  })

  it('the feed holds until the scene changes', async () => {
    await publish()
    const el = await createElement(presetId, { type: 'image', name: 'Pic', properties: { textureSrc: 'https://x/a.png' } })
    const { version } = (await feed()).json()
    setArFeedHoldMs(2000)
    const started = Date.now()
    const held = feed(version)
    await sleep(200)
    const edit = await app.inject({ method: 'PUT', url: `/api/elements/${el.id}`, headers: as(owner), payload: { properties: { textureSrc: 'https://x/b.png' } } })
    expect(edit.statusCode).toBe(200)
    const res = await held
    expect(Date.now() - started).toBeLessThan(1500)
    expect(res.statusCode).toBe(200)
    expect(res.json().version).not.toBe(version)
  })

  it('the feed wakes on a space edit', async () => {
    await publish()
    const { version } = (await feed()).json()
    setArFeedHoldMs(2000)
    const started = Date.now()
    const held = feed(version)
    await sleep(200)
    await db.update(arMarkers).set({ poseX: 1, poseY: 2, poseZ: 3, headingDeg: 90 }).where(eq(arMarkers.id, markerId))
    await publishSceneTouched(sceneId)
    const res = await held
    expect(Date.now() - started).toBeLessThan(1500)
    expect(res.json().version).not.toBe(version)
    expect(res.json().space.floors[0].markers[0].pose).toEqual({ x: 1, y: 2, z: 3, headingDeg: 90 })
  })

  it('unpublishing ends a visitor\'s hold with 404', async () => {
    await publish()
    const { version } = (await feed()).json()
    setArFeedHoldMs(2000)
    const held = feed(version)
    await sleep(200)
    await app.inject({ method: 'PUT', url: `/api/ar/spaces/${spaceId}`, headers: as(owner), payload: { published: false } })
    expect((await held).statusCode).toBe(404)
  })

  it('rate-limits per IP', async () => {
    await publish()
    expect(AR_FEED_LIMIT).toEqual({ capacity: 120, refillPerSec: 2 })
    // Leave this IP two tokens.
    const limiter = new TokenBucketLimiter()
    limiter.take('ip:127.0.0.1', AR_FEED_LIMIT.capacity - 2, AR_FEED_LIMIT.capacity, AR_FEED_LIMIT.refillPerSec)
    setArFeedLimiter(limiter)
    expect((await feed()).statusCode).toBe(200)
    expect((await feed()).statusCode).toBe(200)
    const res = await feed()
    expect(res.statusCode).toBe(429)
    expect(res.json().error).toBe('rate_limited')
  })

  // Venue Wi-Fi: every visitor polls from one address. Signed in, each account has its own allowance
  it('limits signed-in pollers per account, so 60 on one network all stay present', async () => {
    await publish()
    const visitors = await Promise.all(Array.from({ length: 60 }, () => createUser({ wallet: null })))
    const statuses: number[] = []
    for (let round = 0; round < 3; round++) for (const v of visitors) statuses.push((await feed(undefined, as(v))).statusCode)
    expect(statuses.filter((s) => s === 429)).toHaveLength(0)
  })

  it('still limits anonymous pollers, and a forged token, per IP', async () => {
    await publish()
    const statuses: number[] = []
    for (let i = 0; i < 180; i++) statuses.push((await feed()).statusCode)
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThan(0)
    // A token that doesn't verify is counted against the address, not the account it names
    setArFeedLimiter(new TokenBucketLimiter())
    const forged: number[] = []
    for (let i = 0; i < 180; i++) forged.push((await feed(undefined, { authorization: `Bearer x.${Buffer.from(JSON.stringify({ id: crypto.randomUUID(), kind: 'account' })).toString('base64url')}.y` })).statusCode)
    expect(forged.filter((s) => s === 429).length).toBeGreaterThan(0)
  })
})

describe('scene draft feed for headset builders', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let owner: TestUser
  let sceneId: string
  let presetId: string
  const SECRET = 'feed-headset-secret'

  beforeEach(async () => {
    await resetDb()
    initBus(new LocalPresence())
    setArFeedLimiter(new TokenBucketLimiter())
    app = await testApp()
    owner = await createUser({ wallet: randomWallet() })
    const { scene, preset } = await createScene(owner)
    sceneId = scene.id
    presetId = preset.id
  })
  afterEach(async () => {
    setArFeedHoldMs(AR_FEED.holdMs)
    await app.close()
  })

  const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
  const sceneFeed = (id: string, since?: string, headers: Record<string, string> = {}) =>
    app.inject({ method: 'GET', url: `/api/ar/scenes/${id}/feed${since ? `?since=${since}` : ''}`, headers })

  /** Pair a personal headset to `u` and mint a pass for `forScene`. */
  async function scenePass(u: TestUser, forScene: string) {
    const { code } = (await app.inject({ method: 'POST', url: '/api/ar/pair', payload: { secretHash: sha256(SECRET), deviceName: 'Vision Pro' } })).json()
    expect((await app.inject({ method: 'POST', url: `/api/ar/pair/${code}/approve`, headers: as(u), payload: { kind: 'personal' } })).statusCode).toBe(200)
    const { deviceId } = (await app.inject({ method: 'POST', url: `/api/ar/pair/${code}/claim`, payload: { secret: SECRET } })).json()
    const minted = await app.inject({ method: 'POST', url: `/api/ar/devices/${deviceId}/pass`, payload: { secret: SECRET, sceneId: forScene } })
    expect(minted.statusCode).toBe(200)
    return { authorization: `Bearer ${minted.json().pass}` }
  }

  it('serves a scene feed to its builder with an AR pass', async () => {
    await createElement(presetId, { type: 'image', name: 'Pic', properties: { textureSrc: 'https://x/a.png' } })
    const pass = await scenePass(owner, sceneId)
    for (const headers of [pass, as(owner)]) {
      const res = await sceneFeed(sceneId, undefined, headers)
      expect(res.statusCode).toBe(200)
      const body = res.json()
      expect(body.v).toBe(1)
      expect(body.version).toMatch(/^[0-9a-f]{64}$/)
      expect(body.scene.images).toHaveLength(1)
      expect(body.version).toBe(createHash('sha256').update(JSON.stringify({ scene: body.scene })).digest('hex'))
    }
  })

  it("hides a scene feed from a visitor and from another scene's pass", async () => {
    const other = await createScene(owner, 'Other')
    const stranger = await createUser()
    expect((await sceneFeed(sceneId)).statusCode).toBe(404)
    expect((await sceneFeed(sceneId, undefined, as(stranger))).statusCode).toBe(404)
    expect((await sceneFeed('not-a-uuid', undefined, as(owner))).statusCode).toBe(404)
    expect((await sceneFeed(sceneId, undefined, await scenePass(owner, other.scene.id))).statusCode).toBe(403)
    const authed = await sceneFeed(sceneId, undefined, as(owner))
    expect(authed.statusCode).toBe(200)
    expect(authed.headers['cache-control']).toBe('private, no-store')
  })

  it('holds until the scene changes when since matches', async () => {
    const el = await createElement(presetId, { type: 'image', name: 'Pic', properties: { textureSrc: 'https://x/a.png' } })
    const pass = await scenePass(owner, sceneId)
    const { version } = (await sceneFeed(sceneId, undefined, pass)).json()
    setArFeedHoldMs(2000)
    const started = Date.now()
    const held = sceneFeed(sceneId, version, pass)
    await sleep(200)
    const edit = await app.inject({ method: 'PUT', url: `/api/elements/${el.id}`, headers: as(owner), payload: { properties: { textureSrc: 'https://x/b.png' } } })
    expect(edit.statusCode).toBe(200)
    const res = await held
    expect(Date.now() - started).toBeLessThan(1500)
    expect(res.statusCode).toBe(200)
    expect(res.json().version).not.toBe(version)
  })
})
