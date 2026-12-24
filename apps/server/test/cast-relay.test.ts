import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { DCL_STREAM_SRC, type MultiSceneWorld } from '@virvixr/shared'
import { db } from '../src/db/connection.js'
import { accessGrants, dclStreamStates, locationSetups, sceneElements, worldCastRelays } from '../src/db/schema.js'
import { setDclDirectory } from '../src/analytics/dcl-directory.js'
import { setWorldsClient } from '../src/services/dcl/worlds-client.js'
import { CastSupervisor, purgeExpiredCastGrants } from '../src/streaming/cast-supervisor.js'
import type { Worker, WorkerInput, RelayEvent } from '../src/streaming/cast-worker.js'
import { readGrant, relayRuntime } from '../src/streaming/cast-access.js'
import { runLifecycleSweep } from '../src/venues/lifecycle.js'
import { signedSceneHeaders } from './helpers/dcl-sign.js'
import { createElement, createScene, createUser, randomWallet, testApp, tokenFor, type TestUser } from './helpers/factories.js'
import { createAnalyticsScene } from './helpers/analytics.js'
import { resetDb } from './helpers/db.js'
import { createSetup } from './helpers/setups.js'
import { FakeWorldsClient } from './helpers/fake-worlds.js'
import { FakeDclDirectory } from './helpers/fake-dcl.js'

const world = 'snow.dcl.eth'
const layout: MultiSceneWorld = { version: 1, world, source: 'stage', scenes: [
  { name: 'Stage', id: 'stage', base: '0,0' }, { name: 'Mountain', id: 'mountain', base: '0,19' },
  { name: 'Park', id: 'park', base: '52,19' },
] }
const auth = (user: TestUser) => ({ authorization: 'Bearer ' + tokenFor(user) })
const entity = (id: string) => 'bafy' + id
const credentials = (id: string) => ({ key: 'mock-secret-' + id, expiresAt: Date.now() + 86_400_000 })
const realm = { serverName: world, hostname: 'worlds-content-server.decentraland.org' }

describe('Hosted Cast', () => {
  let app: Awaited<ReturnType<typeof testApp>>, user: TestUser
  let worlds: FakeWorldsClient, dir: FakeDclDirectory
  let route: string, setupId: string, sceneId: string, screen: string
  let supervisor: CastSupervisor
  const launches: { input: WorkerInput; report: (e: RelayEvent) => void; stop: () => void }[] = []
  const launch: Worker = (input, report) => {
    const stop = vi.fn()
    launches.push({ input, report, stop })
    return stop
  }
  const status = () => app.inject({ url: route, headers: auth(user) })
  const toggle = (enabled = true, who = user) => app.inject({ method: 'PUT', url: route, headers: auth(who), payload: { enabled } })
  const send = async (id: string, payload?: object, wallet: 'a'|'b' = 'a', metadata: Record<string, unknown> = {}) => {
    const path = '/api/dcl/cast-relay/' + setupId + '/' + id
    const method = payload ? 'POST' : 'GET'
    const body = JSON.stringify(payload)
    const { headers } = await signedSceneHeaders({ method, path, body, wallet,
      metadata: { realm, sceneId: entity(id), parcel: layout.scenes.find(s => s.id === id)?.base, ...metadata } })
    return app.inject({ method, url: path, headers: { ...headers, 'content-type': 'application/json' }, payload: body })
  }
  const pair = async () => {
    expect((await toggle()).statusCode).toBe(200)
    const replies = await Promise.all(layout.scenes.map(p => send(p.id, credentials(p.id))))
    expect(replies.map(r => r.statusCode)).toEqual([200, 200, 200])
  }
  beforeEach(async () => {
    await resetDb()
    launches.length = 0
    vi.stubEnv('VIRVI_CAST_RELAY_KEY', 'aa'.repeat(32))
    vi.stubEnv('VIRVI_CAST_RELAY_BIN', process.execPath)
    supervisor = new CastSupervisor(launch)
    worlds = new FakeWorldsClient()
    dir = new FakeDclDirectory()
    setDclDirectory(dir)
    setWorldsClient(worlds)
    const { wallet } = await signedSceneHeaders({ method: 'GET', path: '/test' })
    user = await createUser({ wallet, role: 'admin' })
    const { scene, preset } = await createScene(user)
    sceneId = scene.id
    screen = (await createElement(preset.id, { properties: { enableLiveStream: true, liveSrc: DCL_STREAM_SRC } })).id
    const location = await createAnalyticsScene({ kind: 'world', locationKey: 'world:' + world, realm: world, worldName: world })
    setupId = (await createSetup(location.id, scene.id)).id
    await db.update(locationSetups).set({ worldLayout: layout }).where(eq(locationSetups.id, setupId))
    route = '/api/scenes/' + scene.id + '/dcl/linked-locations/' + setupId + '/multi-scene/relay'
    worlds.deployers.set(world, { owner: wallet, deployers: [] })
    dir.worldOwners.set(world, wallet)
    dir.worlds.set(world, { sceneUrns: layout.scenes.map(s => 'urn:decentraland:entity:' + entity(s.id)) })
    worlds.entities.set(world, layout.scenes.map(s => ({ id: entity(s.id), pointers: [s.base], content: [],
      metadata: { main: 'bin/index.js', scene: { parcels: [s.base], base: s.base }, runtimeVersion: '7', ecs7: true, display: { title: s.name }, spawnPoints: [] } })))
    app = await testApp()
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      if (url !== 'https://comms-gatekeeper.decentraland.org/cast/streamer-token' || init.redirect !== 'error') throw Error('unexpected fetch')
      const part = JSON.parse(init.body).token.slice('mock-secret-'.length)
      return Response.json({ identity: 'stream:' + part + ':' + crypto.randomUUID(), token: 'secret-response',
        roomId: 'world-scene-room-' + world + '-' + entity(part) })
    }))
  })
  afterEach(async () => {
    supervisor.close()
    await app.close()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    setWorldsClient(null)
    setDclDirectory(null)
  })

  it('requires a configured server, the actual scene owner, World ownership and every deployed base', async () => {
    expect((await send('park')).statusCode).toBe(204)
    expect((await toggle(true, await createUser({ role: 'admin' }))).statusCode).toBe(403)
    const owner = worlds.deployers.get(world)!
    worlds.deployers.set(world, { owner: randomWallet(), deployers: [user.wallet!] })
    expect((await toggle()).statusCode).toBe(403)
    worlds.deployers.set(world, owner)
    worlds.entities.get(world)!.pop()
    expect((await toggle()).statusCode).toBe(409)
    vi.stubEnv('VIRVI_CAST_RELAY_KEY', '')
    expect((await toggle()).statusCode).toBe(503)
    expect((await status()).json()).toMatchObject({ available: false, enabled: false })
  })

  it('refuses unbound wallets, unsigned bodies, guests, stale deployments, swapped scenes and bad lifetimes', async () => {
    expect((await toggle()).json()).toMatchObject({ state: 'pairing', enabled: true })
    expect((await send('park')).json()).toEqual({ pair: true })
    const body = credentials('park')
    for (const res of [
      await send('park', body, 'b'), await send('park', body, 'a', { hashPayload: undefined }),
      await send('park', body, 'a', { isGuest: true }), await send('park', body, 'a', { sceneId: 'retired' }),
      await send('park', body, 'a', { sceneId: entity('mountain') }),
      await send('park', body, 'a', { realm: { ...realm, hostname: 'localhost:8000' } }),
      await send('park', credentials('stage')), await send('park', { ...body, expiresAt: Date.now() - 1 }),
      await send('park', { ...body, expiresAt: Date.now() + 5 * 86_400_000 }),
    ]) expect(res.statusCode).toBe(204)
    expect((await db.select().from(worldCastRelays))[0].grants).toEqual({})
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('encrypts simultaneous pairings, rejects altered grants, starts only once across replicas and rearms for a second show', async () => {
    await pair()
    expect((await send('stage')).statusCode).toBe(204)
    const [row] = await db.select().from(worldCastRelays)
    expect(Object.keys(row.grants)).toHaveLength(3)
    expect(JSON.stringify(row)).not.toContain('mock-secret')
    const key = relayRuntime()!.key
    expect(readGrant(key, row, 'park', entity('park'))).toBe(credentials('park').key)
    expect(readGrant(key, row, 'park', entity('park'), Date.now() + 2 * 86_400_000)).toBeUndefined()
    row.grants.park.expiresAt++
    expect(readGrant(key, row, 'park', entity('park'))).toBeUndefined()
    const other = new CastSupervisor(launch)
    try {
      await Promise.all([supervisor.tick(), other.tick()])
      expect(launches).toHaveLength(1)
      const first = launches[0]
      expect(first.input.config.scenes.map(s => s.sceneId)).toEqual(['bafystage','bafymountain','bafypark'])
      expect(first.input.keys.park).toBe(credentials('park').key)
      first.report({ state: 'live', parts: { mountain: 'live', park: 'busy' } })
      await supervisor.tick()
      await other.tick()
      const current = await status()
      expect(current.body).not.toContain('mock-secret')
      expect(current.body).not.toContain('box')
      expect(current.json().state).toBe('live')
      expect(current.json().parts.map((p: { state: string }) => p.state)).toEqual(['live','live','busy'])
      first.report({ state: 'ended', parts: {} })
      await supervisor.tick()
      await other.tick()
      await supervisor.tick()
      expect(launches).toHaveLength(2)
      expect((await toggle(false)).json().enabled).toBe(false)
      await supervisor.tick()
      await other.tick()
      expect(launches[1].stop).toHaveBeenCalled()
      expect(await db.select().from(worldCastRelays)).toHaveLength(0)
    } finally { other.close() }
  })

  it('removes expired ciphertext during a deployment outage, including with hosting disabled', async () => {
    await pair()
    const [row] = await db.select().from(worldCastRelays)
    row.grants.stage.expiresAt = Date.now() - 1000
    await db.update(worldCastRelays).set({ grants: row.grants })
    vi.stubEnv('VIRVI_CAST_RELAY_KEY', '')
    worlds.down = true
    await purgeExpiredCastGrants()
    const [cleaned] = await db.select().from(worldCastRelays)
    expect(Object.keys(cleaned.grants).sort()).toEqual(['mountain', 'park'])
  })

  it('persists through restart but drops a replaced deployment and keeps unrelated grants', async () => {
    await pair()
    worlds.entities.get(world)![2].id = 'bafynewpark'
    await supervisor.tick()
    expect(launches).toHaveLength(0)
    const [row] = await db.select().from(worldCastRelays)
    expect(Object.keys(row.grants).sort()).toEqual(['mountain','stage'])
    expect((await status()).json().state).toBe('pairing')
    const updated = await app.inject({ method: 'PUT', url: route.slice(0, -6), headers: auth(user), payload: { layout } })
    expect(updated.statusCode).toBe(200)
    expect(await db.select().from(worldCastRelays)).toHaveLength(0)
  })

  it('keeps a fresh replacement signed before the cached deployment expires', async () => {
    await pair()
    await supervisor.tick()
    const next = 'newpark'
    worlds.entities.get(world)![2].id = entity(next)
    dir.worlds.get(world)!.sceneUrns[2] = 'urn:decentraland:entity:' + entity(next)
    expect((await send('park', credentials(next), 'a', { sceneId: entity(next) })).statusCode).toBe(200)
    await supervisor.tick()
    expect(launches[0].stop).toHaveBeenCalled()
    expect(launches[1].input.keys.park).toBe(credentials(next).key)
    expect(launches[1].input.config.scenes[2].sceneId).toBe(entity(next))
  })

  it('refreshes long shows, retries an occupied scene only while idle, and drops grants on World transfer', async () => {
    await pair()
    await supervisor.tick()
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    launches[0].report({ state: 'live', parts: { park: 'busy', mountain: 'live' } })
    await supervisor.tick()
    await db.update(dclStreamStates).set({ lastReportAt: new Date(0) })
    clock.mockReturnValue(now + 121_000)
    await supervisor.tick()
    expect((await db.select().from(dclStreamStates))[0].lastReportAt.getTime()).toBeGreaterThan(0)
    expect(launches[0].stop).not.toHaveBeenCalled()
    launches[0].report({ state: 'waiting', parts: { park: 'busy', mountain: 'connected' } })
    await supervisor.tick()
    clock.mockReturnValue(now + 182_000)
    await supervisor.tick()
    expect(launches[0].stop).toHaveBeenCalled()
    await supervisor.tick()
    expect(launches).toHaveLength(2)
    worlds.deployers.set(world, { owner: randomWallet(), deployers: [] })
    clock.mockReturnValue(now + 243_000)
    await supervisor.tick()
    expect(launches[1].stop).toHaveBeenCalled()
    expect(await db.select().from(worldCastRelays)).toHaveLength(0)
  })

  it('can pick up encrypted grants after a lost lease without an operator', async () => {
    await pair()
    await supervisor.tick()
    supervisor.close()
    supervisor = new CastSupervisor(launch)
    await supervisor.tick()
    expect(launches).toHaveLength(1)
    await db.update(worldCastRelays).set({ leaseUntil: new Date(0) })
    await supervisor.tick()
    expect(launches[1].input.keys).toEqual(launches[0].input.keys)
  })

  it('stops on preset changes, resumes on Cast and stops after unlink', async () => {
    await pair()
    await supervisor.tick()
    await db.update(sceneElements).set({ enabled: false }).where(eq(sceneElements.id, screen))
    await supervisor.tick()
    expect(launches[0].stop).toHaveBeenCalled()
    expect((await status()).json().state).toBe('paused')
    await db.update(sceneElements).set({ enabled: true }).where(eq(sceneElements.id, screen))
    await supervisor.tick()
    expect(launches).toHaveLength(2)
    await db.update(locationSetups).set({ endedAt: new Date() }).where(eq(locationSetups.id, setupId))
    await supervisor.tick()
    expect(launches[1].stop).toHaveBeenCalled()
    expect(await db.select().from(worldCastRelays)).toHaveLength(0)
  })

  it('checks a renter’s private screen and scope and waits for the previous broadcast to stop at handback', async () => {
    await pair()
    const { venue } = (await app.inject({ method: 'POST', url: '/api/venues', headers: auth(user),
      payload: { sceneId, name: 'Snow', slug: 'snow', rentableElementIds: [screen] } })).json()
    const now = Date.now()
    const booking = await app.inject({ method: 'POST', url: '/api/venues/' + venue.id + '/bookings', headers: auth(user),
      payload: { renterWallet: randomWallet(), title: 'Snow show', startsAt: new Date(now + 900_000).toISOString(), endsAt: new Date(now + 4_500_000).toISOString() } })
    expect(booking.statusCode).toBe(201)
    await runLifecycleSweep()
    await supervisor.tick()
    expect(launches).toHaveLength(1)
    expect(launches[0].input.duration).toBeLessThanOrEqual(5_400_000)
    await db.update(accessGrants).set({ scopes: ['audio'] })
    await supervisor.tick()
    expect(launches[0].stop).toHaveBeenCalled()
    await runLifecycleSweep(new Date(now + 6_000_000))
    await supervisor.tick()
    expect(launches[1].input.waitClear).toBe(true)
  })
})
