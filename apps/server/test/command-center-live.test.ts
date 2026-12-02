import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import { eq } from 'drizzle-orm'
import { Client } from 'colyseus.js'
import { db } from '../src/db/connection.js'
import {
  events,
  eventGiveawayLinks,
  eventSceneLinks,
  giveawayClaims,
  giveaways,
  raffleDraws,
  raffles,
  sceneElements,
  scenePresets,
  scenes,
} from '../src/db/schema.js'
import { initBus } from '../src/realtime/bus.js'
import { VirviCommandCenterRoom } from '../src/ws/VirviCommandCenterRoom.js'
import { VirviSceneRoom } from '../src/ws/VirviSceneRoom.js'
import { resetDb } from './helpers/db.js'
import { testApp, createUser, createScene, tokenFor } from './helpers/factories.js'
import { createAnalyticsScene, insertSession } from './helpers/analytics.js'
import { createSetup } from './helpers/setups.js'

const _require = createRequire(import.meta.url)
const { Server, LocalPresence } = _require('colyseus') as any
const { WebSocketTransport } = _require('@colyseus/ws-transport') as any

async function joinRoom(url: string, name: string, opts: Record<string, unknown>) {
  const room = await new Client(url).joinOrCreate(name, opts)
  const inbox: { type: string; message: any }[] = []
  room.onMessage('*', (type: string | number, message: any) => inbox.push({ type: String(type), message }))
  async function waitFor(type: string, ms = 3000) {
    const start = Date.now()
    while (Date.now() - start < ms) {
      const i = inbox.findIndex((m) => m.type === type)
      if (i >= 0) return inbox.splice(i, 1)[0].message
      await new Promise((r) => setTimeout(r, 20))
    }
    throw new Error(`timed out waiting for ${type}; got ${inbox.map((m) => m.type).join(', ')}`)
  }
  return { room, waitFor }
}

describe('Live Console broadcasts & real visitor counts (IA-4 / LIV-263)', () => {
  let server: any
  let url: string

  beforeEach(async () => {
    await resetDb()
    const presence = new LocalPresence()
    initBus(presence)
    server = new Server({ transport: new WebSocketTransport(), presence })
    server.define('virvi_scene', VirviSceneRoom).filterBy(['sceneId'])
    server.define('virvi_command_center', VirviCommandCenterRoom).filterBy(['eventId'])
    const port = 20000 + Math.floor(Math.random() * 20000)
    await server.listen(port)
    url = `ws://localhost:${port}`
  })

  afterEach(() => server.gracefullyShutdown(false))

  it('fans out preset switch, element toggle, and in-world notice to live VirviSceneRoom and counts real visitors', async () => {
    const owner = await createUser()
    const { scene, preset } = await createScene(owner, 'Main Stage')
    const [stagePreset] = await db.insert(scenePresets).values({ sceneId: scene.id, name: 'Showtime' }).returning()
    const [screen] = await db
      .insert(sceneElements)
      .values({ presetId: preset.id, type: 'video', name: 'Main Screen', enabled: true, properties: {} })
      .returning()

    const [event] = await db.insert(events).values({ ownerId: owner.id, name: 'Live Night' }).returning()
    await db.insert(eventSceneLinks).values({ eventId: event.id, sceneId: scene.id })

    // Connect a visitor (analytics client) into VirviSceneRoom so live visitor count is non-zero
    const visitor = await joinRoom(url, 'virvi_scene', {
      sceneId: scene.id,
      user: { displayName: 'GuestOne' },
    })
    await visitor.waitFor('scene_preset_update')

    // Join Command Center room as owner -> initial status should report 1 real visitor + preset/element pickers
    const cc = await joinRoom(url, 'virvi_command_center', { eventId: event.id, sessionToken: tokenFor(owner) })
    const status = await cc.waitFor('command_center_status')
    expect(status.aggregate.totalVisitors).toBe(1)
    expect(status.worlds[0].visitorCount).toBe(1)
    expect(status.worlds[0].presets.map((p: any) => p.name)).toContain('Showtime')
    expect(status.worlds[0].elements.map((e: any) => e.name)).toContain('Main Screen')

    // 1. In-world announcement reaches live VirviSceneRoom
    cc.room.send('cross_world_update', {
      action: { type: 'show_message', text: 'Doors open in 5 minutes!', color: '#00ffaa', fontSize: 28 },
    })
    const modMsg = await visitor.waitFor('scene_moderator_message')
    expect(modMsg.text).toBe('Doors open in 5 minutes!')
    expect(modMsg.color).toBe('#00ffaa')

    // 2. Toggle element updates DB and broadcasts scene_preset_update
    cc.room.send('cross_world_update', {
      action: { type: 'toggle_element', elementId: screen.id, enabled: false },
    })
    const toggleUpdate = await visitor.waitFor('scene_preset_update')
    expect(toggleUpdate.action).toBe('upsert')
    expect(toggleUpdate.elementData.enabled).toBe(false)
    const [updatedEl] = await db.select().from(sceneElements).where(eq(sceneElements.id, screen.id))
    expect(updatedEl.enabled).toBe(false)

    // 3. Switch preset updates DB activePresetId and broadcasts scene_change_preset
    cc.room.send('cross_world_update', {
      action: { type: 'switch_preset', presetId: stagePreset.id },
    })
    const presetChange = await visitor.waitFor('scene_change_preset')
    expect(presetChange.scenePreset.sk).toBe(stagePreset.id)
    const [updatedScene] = await db.select().from(scenes).where(eq(scenes.id, scene.id))
    expect(updatedScene.activePresetId).toBe(stagePreset.id)
  })
})

describe('GET /api/events/:eventId/report & analytics live count (IA-4 / LIV-263)', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); app = await testApp() })
  afterEach(() => app.close())

  it('aggregates attendance, drops, raffles, and ad space status for an event', async () => {
    const owner = await createUser()
    const { scene, preset } = await createScene(owner, 'Venue A')
    const now = Date.now()
    const start = new Date(now - 3_600_000)
    const end = new Date(now - 60_000)

    const [event] = await db.insert(events).values({
      ownerId: owner.id,
      name: 'Release Party',
      startTime: start,
      endTime: end,
    }).returning()
    await db.insert(eventSceneLinks).values({ eventId: event.id, sceneId: scene.id })

    // Link an analytics scene + 1 visitor session during the event window
    const aScene = await createAnalyticsScene({ title: 'Venue A Parcel' })
    await createSetup(aScene.id, scene.id, new Date(now - 7_200_000))
    await insertSession(aScene.id, {
      visitorHash: 'hash_visitor_1',
      verified: true,
      isGuest: false,
      startedAt: new Date(now - 2_400_000),
      lastSeenAt: new Date(now - 1_200_000),
      endedAt: new Date(now - 1_200_000),
    })

    // Link a giveaway with 1 claimed drop
    const [giveaway] = await db.insert(giveaways).values({
      ownerId: owner.id,
      name: 'Launch Hoodie',
    }).returning()
    await db.insert(eventGiveawayLinks).values({ eventId: event.id, giveawayId: giveaway.id })
    await db.insert(giveawayClaims).values({
      giveawayId: giveaway.id,
      wallet: '0x0000000000000000000000000000000000000001',
      consentVersion: 1,
      status: 'sent',
      claimedAt: new Date(now - 1_800_000),
    })

    // Add a drawn raffle with 2 winners on the scene
    const [raffle] = await db.insert(raffles).values({
      sceneId: scene.id,
      createdBy: owner.id,
      name: 'VIP Raffle',
      prize: 'Backstage Pass',
      winnersCount: 2,
      status: 'drawn',
    }).returning()
    await db.insert(raffleDraws).values({
      raffleId: raffle.id,
      mode: 'live',
      pool: [],
      seed: 'seed-1',
      winnerEntryIds: [crypto.randomUUID(), crypto.randomUUID()],
      drawnAt: new Date(now - 1_500_000),
    })

    // Add an ad_space element to verify hasAdSpaces
    await db.insert(sceneElements).values({
      presetId: preset.id,
      type: 'ad_space',
      name: 'Main Banner',
      enabled: true,
      properties: {},
    })

    const res = await app.inject({
      method: 'GET',
      url: `/api/events/${event.id}/report`,
      headers: { authorization: `Bearer ${tokenFor(owner)}` },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.windowReady).toBe(true)
    expect(body.hasAdSpaces).toBe(true)
    expect(body.attendance.visitors).toBe(1)
    expect(body.attendance.verifiedVisitors).toBe(1)
    expect(body.rewards.dropClaims).toBe(1)
    expect(body.rewards.rafflesDrawn).toBe(1)
    expect(body.rewards.raffleWinners).toBe(2)
  })
})
