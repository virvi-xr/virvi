import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, tokenFor } from './helpers/factories.js'
import { joinScene, startGameServer } from './helpers/game-server.js'

const { matchMaker } = createRequire(import.meta.url)('colyseus') as any

async function roomMeta(sceneId: string) {
  const rooms = (await matchMaker.query({ name: 'virvi_scene' })) as Array<{ metadata?: any }>
  return rooms.find((x) => x.metadata?.sceneId === sceneId)?.metadata
}

const settle = () => new Promise((r) => setTimeout(r, 150))

describe('scene room presence metadata (LIV-192)', () => {
  let gs: Awaited<ReturnType<typeof startGameServer>>

  beforeEach(async () => {
    await resetDb()
    gs = await startGameServer()
  })

  afterEach(async () => {
    await gs.stop()
  })

  it('counts visitors, excludes wearables, and lists verified wallets with a scene HUD', async () => {
    const wallet = '0x00000000000000000000000000000000000000aa'
    const host = await createUser({ wallet })
    const { scene } = await createScene(host)

    const visitor = await joinScene(gs.url, scene.id)
    const hud = await joinScene(gs.url, scene.id, tokenFor(host), { source: 'scene', hud: true })
    const wearable = await joinScene(gs.url, scene.id, tokenFor(host), { source: 'wearable', hud: true })
    await settle()

    expect(await roomMeta(scene.id)).toEqual({
      sceneId: scene.id,
      visitors: 2,
      hudWallets: [wallet],
    })

    await hud.room.leave()
    await settle()
    expect(await roomMeta(scene.id)).toEqual({
      sceneId: scene.id,
      visitors: 1,
      hudWallets: [],
    })

    await visitor.room.leave()
    await wearable.room.leave()
  })

  it('keeps a wallet listed while another of its scene-HUD sessions remains', async () => {
    const wallet = '0x00000000000000000000000000000000000000ab'
    const host = await createUser({ wallet })
    const { scene } = await createScene(host)

    const a = await joinScene(gs.url, scene.id, tokenFor(host), { source: 'scene', hud: true })
    const b = await joinScene(gs.url, scene.id, tokenFor(host), { source: 'scene', hud: true })
    await settle()

    await a.room.leave()
    await settle()
    expect((await roomMeta(scene.id))?.hudWallets).toEqual([wallet])

    await b.room.leave()
  })

  it('ignores hud from unverified clients and older clients that send no hud flag', async () => {
    const wallet = '0x00000000000000000000000000000000000000ac'
    const host = await createUser({ wallet })
    const { scene } = await createScene(host)

    const oldClient = await joinScene(gs.url, scene.id, tokenFor(host))
    const unverified = await joinScene(gs.url, scene.id, tokenFor(host, { verified: false }), { source: 'scene', hud: true })
    await settle()

    expect(await roomMeta(scene.id)).toEqual({
      sceneId: scene.id,
      visitors: 2,
      hudWallets: [],
    })

    await oldClient.room.leave()
    await unverified.room.leave()
  })
})
