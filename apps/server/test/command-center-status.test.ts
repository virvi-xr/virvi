import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { events, eventSceneLinks, scenes, users } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { testApp, createUser, createScene, tokenFor } from './helpers/factories.js'

describe('GET /api/command-center/:eventId/status', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); app = await testApp() })
  afterEach(() => app.close())

  it("carries each linked scene's thumbnail (LIV-88)", async () => {
    const u = await createUser()
    const { scene } = await createScene(u, 'Ship')
    const { scene: plain } = await createScene(u, 'Plain')
    await db.update(scenes).set({ thumbnailUrl: 'https://cdn.example/t.png' }).where(eq(scenes.id, scene.id))
    const [event] = await db.insert(events).values({ ownerId: u.id, name: 'Launch' }).returning()
    await db.insert(eventSceneLinks).values([{ eventId: event.id, sceneId: scene.id }, { eventId: event.id, sceneId: plain.id }])
    const res = await app.inject({ method: 'GET', url: `/api/command-center/${event.id}/status`, headers: { authorization: `Bearer ${tokenFor(u)}` } })
    expect(res.statusCode).toBe(200)
    const by = Object.fromEntries(res.json().worlds.map((w: any) => [w.sceneName, w.sceneThumbnailUrl]))
    expect(by).toEqual({ Ship: 'https://cdn.example/t.png', Plain: null })
  })

  it('rejects malformed eventId, malformed broadcast payload, and demoted admin tokens', async () => {
    const owner = await createUser()
    const admin = await createUser({ role: 'admin' })
    const adminJwt = tokenFor(admin)
    const [event] = await db.insert(events).values({ ownerId: owner.id, name: 'Private Show' }).returning()

    // Malformed UUID returns 404 (not Postgres 500)
    expect(
      (await app.inject({ method: 'GET', url: '/api/command-center/not-a-uuid/status', headers: { authorization: `Bearer ${tokenFor(owner)}` } })).statusCode,
    ).toBe(404)
    expect(
      (await app.inject({
        method: 'POST',
        url: '/api/command-center/not-a-uuid/broadcast',
        headers: { authorization: `Bearer ${tokenFor(owner)}` },
        payload: { action: { type: 'cue' } },
      })).statusCode,
    ).toBe(404)

    // Invalid action / targetScenes rejected with 400
    expect(
      (await app.inject({
        method: 'POST',
        url: `/api/command-center/${event.id}/broadcast`,
        headers: { authorization: `Bearer ${tokenFor(owner)}` },
        payload: { action: ['bad'] },
      })).statusCode,
    ).toBe(400)
    expect(
      (await app.inject({
        method: 'POST',
        url: `/api/command-center/${event.id}/broadcast`,
        headers: { authorization: `Bearer ${tokenFor(owner)}` },
        payload: { action: { type: 'cue' }, targetScenes: 'not-all' },
      })).statusCode,
    ).toBe(400)

    // Demoted admin loses access immediately even with unexpired JWT
    await db.update(users).set({ role: 'creator' }).where(eq(users.id, admin.id))
    expect(
      (await app.inject({ method: 'GET', url: `/api/command-center/${event.id}/status`, headers: { authorization: `Bearer ${adminJwt}` } })).statusCode,
    ).toBe(404)
    expect(
      (await app.inject({
        method: 'POST',
        url: `/api/command-center/${event.id}/broadcast`,
        headers: { authorization: `Bearer ${adminJwt}` },
        payload: { action: { type: 'cue' } },
      })).statusCode,
    ).toBe(403)
  })
})
