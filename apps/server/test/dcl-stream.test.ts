import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { dclStreamStates, notifications } from '../src/db/schema.js'
import { dclStreamState, recordKeyTimes, recordStreamReport, sweepDclStreams } from '../src/streaming/dcl-stream.js'
import { withLiveStatus } from '../src/streaming/live-status.js'
import { resetDb } from './helpers/db.js'
import { createElement, createScene, createUser, testApp, tokenFor } from './helpers/factories.js'
import { joinScene, startGameServer } from './helpers/game-server.js'

/** LIV-245 part 2: Decentraland's own stream, as visitors' scenes see it, and the warnings. */
const H = 3_600_000
const SRC = 'livekit-video://current-stream'
const until = async (fn: () => Promise<boolean> | boolean, ms = 3000) => {
  const start = Date.now()
  while (!(await fn()) && Date.now() - start < ms) await new Promise((r) => setTimeout(r, 25))
  expect(await fn()).toBe(true)
}

describe("Decentraland's own stream", () => {
  beforeEach(async () => { await resetDb() })
  async function venue(useIt = true) {
    const owner = await createUser()
    const { scene, preset } = await createScene(owner)
    await createElement(preset.id, { type: 'video', name: 'Stage', properties: { liveSrc: useIt ? SRC : 'https://x/a.m3u8', enableLiveStream: true, playlist: [] } })
    return { owner, scene }
  }
  // Sorted: two notices written in the same moment can come back in either order
  const notices = async (userId: string) => (await db.select().from(notifications).where(eq(notifications.userId, userId))).map((n) => n.kind).sort()

  it("is live until visitors' scenes see it off; then the screen falls back", async () => {
    const { scene } = await venue()
    const preset = { videos: [{ liveSrc: SRC }] }
    expect((await withLiveStatus(preset, scene.id)).videos[0].isLive).toBe(true) // nothing known yet
    expect(await recordStreamReport(scene.id, false)).toBe(true)
    expect((await withLiveStatus(preset, scene.id)).videos[0].isLive).toBe(false)
    expect(await recordStreamReport(scene.id, false)).toBe(false)
    expect(await recordStreamReport(scene.id, true)).toBe(true)
    expect((await withLiveStatus(preset, scene.id)).videos[0].isLive).toBe(true)
    // Without a scene (a baked backup), live as before
    expect((await withLiveStatus(preset)).videos[0].isLive).toBe(true)
    expect((await dclStreamState(scene.id)).live).toBe(true)
  })

  it('warns once near the 4-hour cut-off, and once when it was cut off', async () => {
    const { owner, scene } = await venue()
    const start = new Date(Date.now() - 3.6 * H)
    await recordStreamReport(scene.id, true, start)
    await db.update(dclStreamStates).set({ lastReportAt: new Date() }).where(eq(dclStreamStates.sceneId, scene.id))
    expect(await sweepDclStreams()).toBe(1)
    expect(await sweepDclStreams()).toBe(0)
    expect(await notices(owner.id)).toEqual(['dcl_stream_ending'])
    await recordStreamReport(scene.id, false, new Date(start.getTime() + 4 * H))
    expect(await notices(owner.id)).toEqual(['dcl_stream_ending', 'dcl_stream_stopped'].sort())
    // A short stream that stops is no news
    await recordStreamReport(scene.id, true)
    await recordStreamReport(scene.id, false, new Date(Date.now() + 30 * 60_000))
    expect(await notices(owner.id)).toHaveLength(2)
  })

  it("warns before the key expires and when it has, once each; not for scenes that don't use it; refuses odd times", async () => {
    const { owner, scene } = await venue()
    const { owner: other, scene: otherScene } = await venue(false)
    const now = Date.now()
    expect(await recordKeyTimes(scene.id, now - 3.5 * 24 * H, now + 12 * H)).toBe(true)
    expect(await recordKeyTimes(otherScene.id, now - 3.5 * 24 * H, now + 12 * H)).toBe(true)
    expect(await recordKeyTimes(scene.id, now, now - 1)).toBe(false)
    expect(await recordKeyTimes(scene.id, now, now + 90 * 24 * H)).toBe(false)
    expect(await sweepDclStreams()).toBe(1)
    expect(await sweepDclStreams()).toBe(0)
    expect(await sweepDclStreams(new Date(now + 13 * H))).toBe(1)
    expect(await sweepDclStreams(new Date(now + 14 * H))).toBe(0)
    expect(await notices(owner.id)).toEqual(['dcl_stream_key_expiring', 'dcl_stream_key_expired'].sort())
    expect(await notices(other.id)).toEqual([])
  })
})

describe("Decentraland's own stream in the scene room", () => {
  let gs: Awaited<ReturnType<typeof startGameServer>>
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); gs = await startGameServer(); app = await testApp() })
  afterEach(async () => { await app.close(); await gs.stop() })

  it('relays a World handoff only to the same rider in a different part and keeps the Gardens authoritative', async () => {
    const owner = await createUser()
    const { scene, preset } = await createScene(owner)
    await createElement(preset.id, { type: 'video', name: 'Stage', properties: { liveSrc: SRC, enableLiveStream: true, playlist: [] } })
    const pass = (id: string, setupId = 'world') => tokenFor(owner, {
      kind: 'scene', wallet: '0x' + 'a'.repeat(40), sceneId: scene.id, worldPart: { setupId, id, source: 'gardens' }
    })
    const mountain = await joinScene(gs.url, scene.id, pass('mountain'))
    const park = await joinScene(gs.url, scene.id, pass('park'))
    const other = await joinScene(gs.url, scene.id, pass('park','different'))
    const visitor = await joinScene(gs.url, scene.id)
    const id = 'virvi.world.handoff.v1'
    try {
      mountain.room.send('user_message', { messageId:id, data:'public spoof' })
      visitor.room.send('world_handoff', {data:'guest spoof'})
      mountain.room.send('world_handoff', {data:'gear'})
      expect(await park.waitFor('user_message')).toMatchObject({ messageId:id, data:'gear', from:{wallet:'0x'+'a'.repeat(40)} })
      await Promise.all([other.expectNone('user_message'),visitor.expectNone('user_message')])
      mountain.room.send('dcl_stream', {live:false})
      park.room.send('dcl_stream_key', {createdAt:Date.now()-H, endsAt:Date.now()+2*H})
      await mountain.expectNone('scene_video_status')
      expect(await dclStreamState(scene.id)).toMatchObject({ known:false, keyEndsAt:null })
      park.room.send('auth_renew', { sessionToken: tokenFor(owner, {
        kind: 'scene', wallet: '0x' + 'b'.repeat(40), sceneId: scene.id,
        worldPart: { setupId: 'world', id: 'gardens', source: 'gardens' }
      }) })
      expect(await park.waitFor('virvi_error')).toMatchObject({code:'auth_renew_refused'})
      park.room.send('auth_renew',{sessionToken:pass('gardens')})
      await park.waitFor('auth_renew_ack')
      park.room.send('dcl_stream', {live:true})
      await until(async ()=>(await dclStreamState(scene.id)).live===true)
      park.room.send('auth_renew',{sessionToken:pass('park','other')})
      await park.waitFor('auth_renew_ack')
      mountain.room.send('world_handoff', {data:'late gear'})
      await park.expectNone('user_message')
    } finally {
      for (const c of [visitor,other,park,mountain]) c.room.leave()
    }
  })

  it('any visitor reports on or off and the screens hear it; only staff send key times', async () => {
    const owner = await createUser()
    const visitor = await createUser()
    const { scene, preset } = await createScene(owner)
    const screen = await createElement(preset.id, { type: 'video', name: 'Stage', properties: { liveSrc: SRC, enableLiveStream: true, playlist: [] } })
    const v = await joinScene(gs.url, scene.id, tokenFor(visitor))
    const o = await joinScene(gs.url, scene.id, tokenFor(owner))
    await o.waitFor('scene_preset_update').catch(() => {})
    v.room.send('dcl_stream', { live: false })
    const status = await o.waitFor('scene_video_status')
    expect(status).toMatchObject({ elementId: screen.id, status: 'offline' })
    await until(async () => (await dclStreamState(scene.id)).live === false)
    v.room.send('dcl_stream_key', { createdAt: Date.now() - H, endsAt: Date.now() + 2 * H })
    await new Promise((r) => setTimeout(r, 300))
    expect((await dclStreamState(scene.id)).keyEndsAt).toBeNull()
    o.room.send('dcl_stream_key', { createdAt: Date.now() - H, endsAt: Date.now() + 2 * H })
    await until(async () => (await dclStreamState(scene.id)).keyEndsAt !== null)
    // The dashboard sees it; others don't
    expect((await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}/dcl-stream`, headers: { authorization: `Bearer ${tokenFor(owner)}` } })).json()).toMatchObject({ known: true, live: false })
    expect((await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}/dcl-stream`, headers: { authorization: `Bearer ${tokenFor(visitor)}` } })).statusCode).toBe(403)
    v.room.leave(); o.room.leave()
  })
})
