import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { HUDPanelType } from '@virvixr/shared'
import { db } from '../src/db/connection.js'
import { analyticsRollupHourly, sceneRoles, streamingServers } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { createElement, createScene, createUser, randomWallet, testApp, tokenFor } from './helpers/factories.js'
import { createAnalyticsScene, insertSession } from './helpers/analytics.js'
import { createSetup } from './helpers/setups.js'
import { joinScene, startGameServer } from './helpers/game-server.js'

const settle = () => new Promise((r) => setTimeout(r, 150))

describe('Remote overview & last-panel prefs (LIV-192)', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let gs: Awaited<ReturnType<typeof startGameServer>>

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
    gs = await startGameServer()
  })

  afterEach(async () => {
    await gs.stop()
    await app.close()
  })

  it('rejects unauthenticated & guest requests and returns empty list for unverified tokens', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/remote/overview' })).statusCode).toBe(401)
    const user = await createUser({ wallet: randomWallet() })
    await createScene(user, 'Hidden')
    const guestRes = await app.inject({
      method: 'GET',
      url: '/api/remote/overview',
      headers: { authorization: `Bearer ${tokenFor(user, { guest: true, verified: false })}` },
    })
    expect(guestRes.statusCode).toBe(401)
    const unverifiedRes = await app.inject({
      method: 'GET',
      url: '/api/remote/overview',
      headers: { authorization: `Bearer ${tokenFor(user, { verified: false })}` },
    })
    expect(unverifiedRes.statusCode).toBe(200)
    expect(unverifiedRes.json()).toEqual({ scenes: [] })
  })

  it('returns role-scoped scenes with active setup, live visitors, hudActive, today stats, streamLive, and lastPanel', async () => {
    const me = await createUser({ wallet: randomWallet() })
    const other = await createUser({ wallet: randomWallet() })

    const { scene: hostScene, preset: hostPreset } = await createScene(me, 'My Club')
    const { scene: cohostScene } = await createScene(other, 'Partner Stage')
    const { scene: viewerScene } = await createScene(other, 'Viewer Gallery')
    const { scene: revokedScene } = await createScene(other, 'Revoked Loft')
    const { scene: strangerScene } = await createScene(other, 'Private Studio')

    // Active cohost (by wallet only), active viewer (by userId), revoked editor
    await db.insert(sceneRoles).values([
      { sceneId: cohostScene.id, walletAddress: me.wallet!.toLowerCase(), role: 'cohost', grantedByUserId: other.id },
      { sceneId: viewerScene.id, userId: me.id, walletAddress: me.wallet!.toLowerCase(), role: 'viewer', grantedByUserId: other.id },
      { sceneId: revokedScene.id, userId: me.id, walletAddress: me.wallet!.toLowerCase(), role: 'editor', grantedByUserId: other.id, revokedAt: new Date() },
    ])

    // Active setup on hostScene (started 2 hours ago today or at UTC midnight+1min)
    const midnight = new Date()
    midnight.setUTCHours(0, 0, 0, 0)
    const setupStart = new Date(Math.max(midnight.getTime() + 60_000, Date.now() - 10 * 60_000))
    const loc = await createAnalyticsScene({ baseParcel: '10,20', parcels: ['10,20', '10,21'], worldName: null })
    await createSetup(loc.id, hostScene.id, { startedAt: setupStart })

    // Ended setup on cohostScene -> must return empty parcels/null world
    const endedLoc = await createAnalyticsScene({ baseParcel: '5,5', parcels: ['5,5'] })
    await createSetup(endedLoc.id, cohostScene.id, { endedAt: new Date(Date.now() - 1000) })

    // Sessions: 2 distinct today after setupStart, 1 duplicate visitorHash today, 1 before setupStart, 1 yesterday
    await insertSession(loc.id, { visitorHash: 'v1', startedAt: new Date(setupStart.getTime() + 1000) })
    await insertSession(loc.id, { visitorHash: 'v1', startedAt: new Date(setupStart.getTime() + 2000) })
    await insertSession(loc.id, { visitorHash: 'v2', startedAt: new Date(setupStart.getTime() + 3000) })
    await insertSession(loc.id, { visitorHash: 'v_before_tenure', startedAt: new Date(setupStart.getTime() - 30_000) })
    await insertSession(loc.id, { visitorHash: 'v_yesterday', startedAt: new Date(midnight.getTime() - 3600_000) })

    // Hourly rollups: 2 hours today (peak 3 & 5) + yesterday (peak 9, ignored)
    const h0 = new Date(midnight.getTime())
    const h1 = new Date(midnight.getTime() + 3600_000)
    const yesterdayHour = new Date(midnight.getTime() - 3600_000)
    await db.insert(analyticsRollupHourly).values([
      { sceneId: loc.id, hour: h0, peakConcurrency: 3 },
      { sceneId: loc.id, hour: h1, peakConcurrency: 5 },
      { sceneId: loc.id, hour: yesterdayHour, peakConcurrency: 9 },
    ])

    // Live stream on hostScene's active preset
    const hlsUrl = 'https://live.virvi.io/streams/club-live/playlist.m3u8'
    await db.insert(streamingServers).values({
      ownerId: me.id,
      name: 'Club Stream',
      status: 'live',
      streamKey: 'k-live',
      playbackId: 'club-live',
      sceneId: hostScene.id,
      rtmpUrl: 'rtmp://ingest.virvi.io/live/k-live',
      hlsPlaylistUrl: hlsUrl,
    })
    await createElement(hostPreset.id, { type: 'video', properties: { liveSrc: hlsUrl } })

    // Live room presence: 1 visitor + 1 scene HUD (me) + 1 wearable (me, excluded from visitors)
    const visitor = await joinScene(gs.url, hostScene.id)
    const myHud = await joinScene(gs.url, hostScene.id, tokenFor(me), { source: 'scene', hud: true })
    const myWearable = await joinScene(gs.url, hostScene.id, tokenFor(me), { source: 'wearable', hud: true })
    await settle()

    // Save lastPanel for hostScene
    const badPanel = await app.inject({
      method: 'PUT',
      url: '/api/remote/last-panel',
      headers: { authorization: `Bearer ${tokenFor(me)}` },
      payload: { sceneId: hostScene.id, panel: 'not_a_panel' },
    })
    expect(badPanel.statusCode).toBe(400)

    const forbiddenPanel = await app.inject({
      method: 'PUT',
      url: '/api/remote/last-panel',
      headers: { authorization: `Bearer ${tokenFor(me)}` },
      payload: { sceneId: strangerScene.id, panel: HUDPanelType.SCENE_LAYOUT },
    })
    expect(forbiddenPanel.statusCode).toBe(403)

    const set1 = await app.inject({
      method: 'PUT',
      url: '/api/remote/last-panel',
      headers: { authorization: `Bearer ${tokenFor(me)}` },
      payload: { sceneId: hostScene.id, panel: HUDPanelType.ASSET_BROWSER },
    })
    expect(set1.statusCode).toBe(204)

    const set2 = await app.inject({
      method: 'PUT',
      url: '/api/remote/last-panel',
      headers: { authorization: `Bearer ${tokenFor(me)}` },
      payload: { sceneId: hostScene.id, panel: HUDPanelType.SCENE_LAYOUT },
    })
    expect(set2.statusCode).toBe(204)

    const overviewRes = await app.inject({
      method: 'GET',
      url: '/api/remote/overview',
      headers: { authorization: `Bearer ${tokenFor(me)}` },
    })
    expect(overviewRes.statusCode).toBe(200)
    const rows = overviewRes.json().scenes as any[]
    expect(rows.map((r) => r.sceneId).sort()).toEqual([hostScene.id, cohostScene.id, viewerScene.id].sort())

    const hostRow = rows.find((r) => r.sceneId === hostScene.id)
    expect(hostRow).toEqual({
      sceneId: hostScene.id,
      name: 'My Club',
      role: 'host',
      parcels: ['10,20', '10,21'],
      baseParcel: '10,20',
      world: null,
      visitorsNow: 2,
      todayVisitors: 2,
      todayPeak: 5,
      streamLive: true,
      activePreset: { id: hostPreset.id, name: hostPreset.name },
      hudActive: true,
      lastPanel: HUDPanelType.SCENE_LAYOUT,
    })

    const cohostRow = rows.find((r) => r.sceneId === cohostScene.id)
    expect(cohostRow).toMatchObject({ role: 'cohost', parcels: [], baseParcel: null, world: null, visitorsNow: 0, hudActive: false, streamLive: false })

    const viewerRow = rows.find((r) => r.sceneId === viewerScene.id)
    expect(viewerRow).toMatchObject({ role: 'viewer', hudActive: false })

    // Scene HUD leaves & stream goes offline -> hudActive & streamLive flip to false
    await myHud.room.leave()
    await db.update(streamingServers).set({ status: 'offline' }).where(eq(streamingServers.sceneId, hostScene.id))
    await settle()

    const afterRes = await app.inject({
      method: 'GET',
      url: '/api/remote/overview',
      headers: { authorization: `Bearer ${tokenFor(me)}` },
    })
    const afterHost = afterRes.json().scenes.find((r: any) => r.sceneId === hostScene.id)
    expect(afterHost.hudActive).toBe(false)
    expect(afterHost.visitorsNow).toBe(1)
    expect(afterHost.streamLive).toBe(false)

    await visitor.room.leave()
    await myWearable.room.leave()
  })
})
