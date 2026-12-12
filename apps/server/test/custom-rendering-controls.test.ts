import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { sceneElements, sceneElementInstances } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { testApp, createUser, createScene, createElement, createInstance, tokenFor } from './helpers/factories.js'
import { startGameServer, joinScene } from './helpers/game-server.js'

/** LIV-350: custom rendering and the custom ID can be set from the dashboard's routes and from the in-world HUD. */
const el = async (id: string) => (await db.query.sceneElements.findFirst({ where: eq(sceneElements.id, id) }))!
const inst = async (id: string) => (await db.query.sceneElementInstances.findFirst({ where: eq(sceneElementInstances.id, id) }))!

describe('custom rendering and custom ID over REST (LIV-350)', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); app = await testApp() })
  afterEach(() => app.close())

  async function setup() {
    const owner = await createUser()
    const { preset } = await createScene(owner)
    const element = await createElement(preset.id, { type: 'video', name: 'Screen', properties: {} })
    const instance = await createInstance(element.id)
    const put = (url: string, payload: unknown) => app.inject({ method: 'PUT', url, headers: { authorization: `Bearer ${tokenFor(owner)}` }, payload: payload as object })
    return { element, instance, put }
  }

  it('turns custom rendering on and off for an element and for one placed copy', async () => {
    const { element, instance, put } = await setup()
    expect((await put(`/api/elements/${element.id}`, { customRendering: true })).statusCode).toBe(200)
    expect((await el(element.id)).customRendering).toBe(true)
    expect((await put(`/api/elements/${element.id}`, { customRendering: false })).statusCode).toBe(200)
    expect((await el(element.id)).customRendering).toBe(false)
    expect((await put(`/api/instances/${instance.id}`, { customRendering: true })).statusCode).toBe(200)
    expect((await inst(instance.id)).customRendering).toBe(true)
  })

  it('stores a custom ID trimmed, and clears it with empty text or null', async () => {
    const { element, instance, put } = await setup()
    expect((await put(`/api/elements/${element.id}`, { customId: '  main-screen ' })).statusCode).toBe(200)
    expect((await el(element.id)).customId).toBe('main-screen')
    expect((await put(`/api/elements/${element.id}`, { customId: '' })).statusCode).toBe(200)
    expect((await el(element.id)).customId).toBeNull()
    expect((await put(`/api/instances/${instance.id}`, { customId: 'left' })).statusCode).toBe(200)
    expect((await inst(instance.id)).customId).toBe('left')
    expect((await put(`/api/instances/${instance.id}`, { customId: null })).statusCode).toBe(200)
    expect((await inst(instance.id)).customId).toBeNull()
  })

  it('refuses a value that is not true or false, and an ID that is too long or not text', async () => {
    const { element, instance, put } = await setup()
    for (const [url, payload, error] of [
      [`/api/elements/${element.id}`, { customRendering: 'yes' }, 'bad_custom_rendering'],
      [`/api/instances/${instance.id}`, { customRendering: 1 }, 'bad_custom_rendering'],
      [`/api/elements/${element.id}`, { customId: 'x'.repeat(129) }, 'bad_custom_id'],
      [`/api/instances/${instance.id}`, { customId: 42 }, 'bad_custom_id'],
    ] as const) {
      const res = await put(url, payload)
      expect(res.statusCode, JSON.stringify(payload)).toBe(400)
      expect(res.json().error).toBe(error)
    }
    expect((await el(element.id)).customRendering).toBe(false)
  })
})

describe('custom rendering set from the in-world HUD is saved (LIV-350)', () => {
  let gs: Awaited<ReturnType<typeof startGameServer>>
  beforeEach(async () => { await resetDb(); gs = await startGameServer() })
  afterEach(() => gs.stop())
  const settle = () => new Promise((r) => setTimeout(r, 300))

  it('saves the flag on an element and on a placed copy, and the copy\'s custom ID', async () => {
    const owner = await createUser()
    const { scene, preset } = await createScene(owner)
    const element = await createElement(preset.id, { type: 'image', name: 'Pic', properties: { textureSrc: 'https://x/a.png' } })
    const instance = await createInstance(element.id)
    const c = await joinScene(gs.url, scene.id, tokenFor(owner))
    await c.waitFor('scene_preset_update')

    c.room.send('scene_preset_update', { action: 'update', element: 'image', elementData: { sk: element.id, customRendering: true } })
    c.room.send('scene_preset_update', { action: 'update', element: 'image', instance: true, instanceData: { sk: instance.id, customRendering: true, customId: 'left' } })
    await settle()
    expect((await el(element.id)).customRendering).toBe(true)
    expect((await el(element.id)).properties).toEqual({ textureSrc: 'https://x/a.png' })
    expect((await inst(instance.id)).customRendering).toBe(true)
    expect((await inst(instance.id)).customId).toBe('left')

    // Anything but true or false is ignored
    c.room.send('scene_preset_update', { action: 'update', element: 'image', elementData: { sk: element.id, customRendering: 'no' } })
    await settle()
    expect((await el(element.id)).customRendering).toBe(true)
  })
})
