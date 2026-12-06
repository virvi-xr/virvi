import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { events, eventSceneLinks, scenePresets, scenes, users } from '../src/db/schema.js'
import * as platformHooks from '../src/integrations/platform-hooks.js'
import { dispatchCrossWorldAction } from '../src/realtime/cross-world.js'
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

  it('hides linked scenes the requester lacks view access to and prevents webhook action/eventId spoofing', async () => {
    const owner = await createUser()
    const stranger = await createUser()
    const { scene: mine } = await createScene(owner, 'Mine')
    const { scene: theirs } = await createScene(stranger, 'Theirs Secret')
    const { scene: deleted, preset: delPreset } = await createScene(owner, 'Deleted')
    const [nextPreset] = await db.insert(scenePresets).values({ sceneId: deleted.id, name: 'Next' }).returning()
    await db.update(scenes).set({ deletedAt: new Date() }).where(eq(scenes.id, deleted.id))

    const [event] = await db.insert(events).values({ ownerId: owner.id, name: 'Launch' }).returning()
    await db.insert(eventSceneLinks).values([
      { eventId: event.id, sceneId: mine.id },
      { eventId: event.id, sceneId: theirs.id },
      { eventId: event.id, sceneId: deleted.id },
    ])

    const res = await app.inject({
      method: 'GET',
      url: `/api/command-center/${event.id}/status`,
      headers: { authorization: `Bearer ${tokenFor(owner)}` },
    })
    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe('private, no-store')
    expect(res.json().worlds.map((w: any) => w.sceneId)).toEqual([mine.id])

    // dispatchCrossWorldAction ignores deleted scenes and prevents action/eventId spoofing in callbacks
    const spy = vi.spyOn(platformHooks, 'dispatchPlatformCallbacks').mockResolvedValue(undefined)
    try {
      const out = await dispatchCrossWorldAction(event.id, [mine.id, deleted.id, 'not-a-uuid'], {
        type: 'switch_preset',
        presetId: nextPreset.id,
        action: 'spoofed_action',
        eventId: 'spoofed-event',
      })
      expect(out.appliedScenes).toEqual([])
      const [delAfter] = await db.select().from(scenes).where(eq(scenes.id, deleted.id))
      expect(delAfter.activePresetId).toBe(delPreset.id)
      expect(spy).toHaveBeenCalledTimes(1)
      expect(spy).toHaveBeenCalledWith(mine.id, expect.objectContaining({
        action: 'cross_world_update',
        eventId: event.id,
        type: 'switch_preset',
      }))
    } finally {
      spy.mockRestore()
    }
  })
})
