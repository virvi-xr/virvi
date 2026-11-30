import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { notify, notifyDclStream } from '../src/notifications/notifications.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, testApp, tokenFor } from './helpers/factories.js'
import { joinScene, startGameServer } from './helpers/game-server.js'

/** LIV-30: a person's notices that are shown in-world reach them in the scene they're in. */
describe('in-world notices', () => {
  let gs: Awaited<ReturnType<typeof startGameServer>>
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); gs = await startGameServer(); app = await testApp() })
  afterEach(async () => { await app.close(); await gs.stop() })

  it('reach only their person, only for in-world kinds, and not when muted', async () => {
    const host = await createUser()
    const other = await createUser()
    const { scene } = await createScene(host)
    const h = await joinScene(gs.url, scene.id, tokenFor(host))
    const o = await joinScene(gs.url, scene.id, tokenFor(other))
    await h.waitFor('auth_status'); await o.waitFor('auth_status')

    await notifyDclStream(host.id, 'dcl_stream_ending', { sceneId: scene.id, sceneName: 'Club', minutesLeft: 30 })
    expect(await h.waitFor('virvi_notice')).toEqual({ kind: 'dcl_stream_ending', text: 'Decentraland stops streams after 4 hours: your stream in Club stops in about 30 minutes. Start it again in OBS straight after to carry on.' })
    await o.expectNone('virvi_notice')

    // Not an in-world kind: the bell only
    await notify(host.id, 'scene_update', { sceneId: scene.id, sceneName: 'Club', version: '2.24.0' })
    await h.expectNone('virvi_notice')

    // Muted in Settings: neither
    const muted = await app.inject({ method: 'PUT', url: '/api/notifications/settings', headers: { authorization: `Bearer ${tokenFor(host)}` }, payload: { group: 'dcl_streams', on: false } })
    expect(muted.statusCode, muted.body).toBe(200)
    await notifyDclStream(host.id, 'dcl_stream_stopped', { sceneId: scene.id, sceneName: 'Club' })
    await h.expectNone('virvi_notice')
    h.room.leave(); o.room.leave()
  })
})
