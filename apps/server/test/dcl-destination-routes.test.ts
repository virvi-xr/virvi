import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { Authenticator } from '@dcl/crypto'
import { createUnsafeIdentity } from '@dcl/crypto/dist/crypto.js'
import { Wallet } from 'ethers'
import { eq } from 'drizzle-orm'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { assetLibraryItems, dclWorldDestinations, sceneCollaborators, sceneDeployments, sceneImports } from '../src/db/schema.js'
import { setDclDirectory } from '../src/analytics/dcl-directory.js'
import { dclHash, signedFetchPayload, virviSigner } from '../src/services/dcl/entity.js'
import { wizardSceneJson } from '../src/services/dcl/assemble.js'
import { memoryPrivateStore, setImportStore } from '../src/storage/private-store.js'
import { setCatalystClient } from '../src/services/dcl/catalyst-client.js'
import { setWorldsClient, WorldsError, type LiveEntity } from '../src/services/dcl/worlds-client.js'
import { startVirviDeploy, whenSettled } from '../src/services/dcl/world-deployer.js'
import { resetDb } from './helpers/db.js'
import { createElement, createInstance, createScene, createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'
import { createAnalyticsScene } from './helpers/analytics.js'
import { createSetup } from './helpers/setups.js'
import { FakeCatalystClient } from './helpers/fake-catalyst.js'
import { FakeDclDirectory } from './helpers/fake-dcl.js'
import { FakeWorldsClient } from './helpers/fake-worlds.js'

const WORLD = 'cafe.dcl.eth'
const CDN = 'https://cdn.virvi.test'
type Identity = ReturnType<typeof createUnsafeIdentity>

async function chainFor(wallet: Identity, payload: string) {
  const identity = await Authenticator.initializeAuthChain(
    wallet.address, createUnsafeIdentity(), 10, async (m) => Authenticator.createSignature(wallet, m),
  )
  return Authenticator.signPayload(identity, payload)
}

function liveEntity(id: string, parcels: string[], files: string[] = ['bin/index.js', 'scene.json', 'models/Tree.glb']): LiveEntity {
  return {
    id,
    pointers: parcels,
    content: files.map((file, i) => ({ file, hash: `bafy${id}${i}` })),
    metadata: {
      display: { title: 'Live' }, scene: { parcels, base: parcels[0] }, main: 'bin/index.js', ecs7: true,
      runtimeVersion: '7', worldConfiguration: { name: WORLD }, spawnPoints: [],
    },
  }
}

describe('World destination routes', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let worlds: FakeWorldsClient
  let catalyst: FakeCatalystClient
  let dir: FakeDclDirectory
  let owner: Identity
  let user: TestUser
  let virvi: string
  const cfg = config as { virviDclDeployKey: string | null; cdnUrl: string | null; webAppUrl: string }
  const saved = { key: cfg.virviDclDeployKey, cdn: cfg.cdnUrl }

  beforeEach(async () => {
    await resetDb()
    cfg.virviDclDeployKey = Wallet.createRandom().privateKey
    cfg.cdnUrl = CDN
    virvi = virviSigner()!.address
    worlds = new FakeWorldsClient()
    catalyst = new FakeCatalystClient()
    dir = new FakeDclDirectory()
    setWorldsClient(worlds)
    setCatalystClient(catalyst)
    setDclDirectory(dir)
    // Every deploy keeps its files: in memory here, never on disk
    setImportStore(memoryPrivateStore())
    owner = createUnsafeIdentity()
    user = await createUser({ wallet: owner.address })
    worlds.deployers.set(WORLD, { owner: user.wallet, deployers: [] })
    app = await testApp()
  })
  afterEach(async () => {
    cfg.virviDclDeployKey = saved.key
    cfg.cdnUrl = saved.cdn
    setWorldsClient(null)
    setCatalystClient(null)
    setDclDirectory(null)
    setImportStore(null)
    await app.close()
  })

  const auth = (u: TestUser, extra: Record<string, unknown> = {}) => ({ authorization: `Bearer ${tokenFor(u, extra)}` })
  const req = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, u: TestUser = user) =>
    app.inject({ method, url, headers: auth(u), ...(payload === undefined ? {} : { payload: payload as object }) })
  const destRows = () => db.select().from(dclWorldDestinations)
  const destRow = async (id: string) => (await db.query.dclWorldDestinations.findFirst({ where: eq(dclWorldDestinations.id, id) }))!

  async function insertDest(sceneId: string, o: Partial<typeof dclWorldDestinations.$inferInsert> = {}) {
    const [d] = await db.insert(dclWorldDestinations).values({
      sceneId, ownerUserId: user.id, ownerWallet: user.wallet!, worldName: WORLD, base: '0,0', parcels: ['0,0', '1,0'], mode: 'virvi', ...o,
    }).returning()
    return d
  }

  describe('GET /api/dcl/names', () => {
    it("lists the wallet's names with hasScene, footprint and storage", async () => {
      dir.ownedNames.set(user.wallet!, [WORLD, 'empty.dcl.eth'])
      worlds.entities.set(WORLD, [liveEntity('e1', ['5,5', '5,6'])])
      worlds.stats.set(user.wallet!, { maxAllowedBytes: 100_000_000, usedBytes: 2_000 })
      const res = await req('GET', '/api/dcl/names')
      expect(res.statusCode).toBe(200)
      const storage = { maxAllowedBytes: 100_000_000, usedBytes: 2_000 }
      expect(res.json()).toEqual({
        wallets: [{
          address: user.wallet,
          names: [
            { world: WORLD, hasScene: true, footprint: { base: '5,5', parcels: ['5,5', '5,6'] }, storage, connectedScene: null },
            { world: 'empty.dcl.eth', hasScene: false, footprint: null, storage, connectedScene: null },
          ],
        }],
      })
    })

    it('says the World is unreachable, never empty, when Decentraland fails', async () => {
      dir.ownedNames.set(user.wallet!, [WORLD])
      worlds.getWorldEntities = async () => { throw new WorldsError(404, '', 'unresolvable') }
      const res = await req('GET', '/api/dcl/names')
      expect([res.statusCode, res.json().error]).toEqual([502, 'world_unreachable'])
    })
  })

  it('GET /api/dcl/worlds/:world describes one typed name and whether the caller owns it', async () => {
    worlds.entities.set('me.eth', [liveEntity('e2', ['0,0'])])
    worlds.deployers.set('me.eth', { owner: user.wallet, deployers: [] })
    const mine = await req('GET', '/api/dcl/worlds/ME.eth')
    expect(mine.statusCode).toBe(200)
    expect(mine.json()).toMatchObject({ world: 'me.eth', hasScene: true, footprint: { base: '0,0', parcels: ['0,0'] }, owner: true })
    worlds.deployers.set('other.dcl.eth', { owner: '0x' + 'b'.repeat(40), deployers: [] })
    const theirs = await req('GET', '/api/dcl/worlds/other.dcl.eth')
    expect(theirs.json()).toMatchObject({ world: 'other.dcl.eth', hasScene: false, footprint: null, owner: false })
    expect((await req('GET', '/api/dcl/worlds/not a name')).statusCode).toBe(400)
  })

  describe('POST /api/dcl/destinations', () => {
    const plot = { width: 2, depth: 2, base: { x: 0, y: 0 } }

    it('creates a wizard destination on an empty World from the plot and spawn', async () => {
      const { scene } = await createScene(user)
      const res = await req('POST', '/api/dcl/destinations', { sceneId: scene.id, world: WORLD, mode: 'sign', plot, spawn: { x: 3, z: 4 } })
      expect(res.statusCode).toBe(201)
      const { destination, replaces } = res.json()
      expect(replaces).toBeUndefined()
      expect(destination).toMatchObject({
        sceneId: scene.id, worldName: WORLD, base: '0,0', parcels: ['0,0', '1,0', '0,1', '1,1'], mode: 'sign',
        ownerUserId: user.id, ownerWallet: user.wallet, grantedAt: null, adopted: false, spawn: { x: 3, y: 0, z: 4 },
      })
    })

    it("moves the plot onto the World's live scene and says what it replaces", async () => {
      const { scene } = await createScene(user)
      worlds.entities.set(WORLD, [liveEntity('e1', ['5,5', '5,6'])])
      const res = await req('POST', '/api/dcl/destinations', { sceneId: scene.id, world: WORLD, mode: 'virvi', plot })
      expect(res.statusCode).toBe(201)
      expect(res.json().destination).toMatchObject({ base: '5,5', parcels: ['5,5', '6,5', '5,6', '6,6'], lastEntityId: null })
      expect(res.json().replaces).toEqual({ parcels: ['5,5', '5,6'] })
    })

    it('refuses a caller whose wallet does not own the World (no rows)', async () => {
      const { scene } = await createScene(user)
      worlds.deployers.set(WORLD, { owner: '0x' + 'b'.repeat(40), deployers: [] })
      const res = await req('POST', '/api/dcl/destinations', { sceneId: scene.id, world: WORLD, mode: 'virvi', plot })
      expect([res.statusCode, res.json().error]).toEqual([403, 'not_world_owner'])
      expect(await destRows()).toHaveLength(0)
    })

    it('needs full access to the scene', async () => {
      const other = await createUser({ wallet: '0x' + 'c'.repeat(40) })
      const { scene } = await createScene(other)
      const res = await req('POST', '/api/dcl/destinations', { sceneId: scene.id, world: WORLD, mode: 'virvi', plot })
      expect(res.statusCode).toBe(403)
      expect(await destRows()).toHaveLength(0)
    })

    it('rejects a bad body', async () => {
      const { scene } = await createScene(user)
      for (const body of [
        { sceneId: scene.id, world: WORLD, mode: 'x', plot },
        { sceneId: scene.id, world: WORLD, mode: 'sign', plot: { width: 0, depth: 1, base: { x: 0, y: 0 } } },
        { sceneId: scene.id, world: 'bad/name', mode: 'sign', plot },
        { sceneId: 'nope', world: WORLD, mode: 'sign', plot },
        { sceneId: scene.id, world: WORLD, mode: 'sign', plot, spawn: { x: 'a', z: 1 } },
      ]) {
        expect((await req('POST', '/api/dcl/destinations', body)).statusCode).toBe(400)
      }
    })

    it('a second destination for the same World is 409 world_in_use', async () => {
      const { scene } = await createScene(user)
      const { scene: second } = await createScene(user, 'Second')
      expect((await req('POST', '/api/dcl/destinations', { sceneId: scene.id, world: WORLD, mode: 'sign', plot })).statusCode).toBe(201)
      const res = await req('POST', '/api/dcl/destinations', { sceneId: second.id, world: WORLD, mode: 'sign', plot })
      expect(res.statusCode).toBe(409)
      expect(res.json()).toMatchObject({ error: 'world_in_use', sceneId: scene.id })
      expect(await destRows()).toHaveLength(1)
    })

    it('adopting needs a live scene set up for this Virvi scene', async () => {
      const { scene } = await createScene(user)
      worlds.entities.set(WORLD, [liveEntity('e1', ['2,2', '3,2'])])
      const res = await req('POST', '/api/dcl/destinations', { sceneId: scene.id, world: WORLD, mode: 'sign' })
      expect([res.statusCode, res.json().error]).toEqual([400, 'not_connected'])

      // Set up for another scene: still not connected
      const { scene: other } = await createScene(user, 'Other')
      const loc = await createAnalyticsScene({ kind: 'world', locationKey: `world:${WORLD}`, realm: WORLD, worldName: WORLD, baseParcel: '2,2', parcels: ['2,2', '3,2'] })
      await createSetup(loc.id, other.id)
      expect((await req('POST', '/api/dcl/destinations', { sceneId: scene.id, world: WORLD, mode: 'sign' })).json().error).toBe('not_connected')
      expect(await destRows()).toHaveLength(0)
    })

    it('adopts the live scene: base, parcels, entity and files come from it', async () => {
      const { scene } = await createScene(user)
      worlds.entities.set(WORLD, [liveEntity('e1', ['2,2', '3,2'], ['bin/index.js', 'scene.json', 'Models/Tree.GLB'])])
      const loc = await createAnalyticsScene({ kind: 'world', locationKey: `world:${WORLD}`, realm: WORLD, worldName: WORLD, baseParcel: '2,2', parcels: ['2,2', '3,2'] })
      await createSetup(loc.id, scene.id)
      const res = await req('POST', '/api/dcl/destinations', { sceneId: scene.id, world: WORLD, mode: 'sign' })
      expect(res.statusCode).toBe(201)
      expect(res.json().destination).toMatchObject({
        base: '2,2', parcels: ['2,2', '3,2'], lastEntityId: 'e1', adopted: true,
        deployedFiles: ['bin/index.js', 'scene.json', 'models/tree.glb'],
      })
    })

    it("connecting a World whose live scene Virvi built doesn't adopt it: Virvi still owns its scene.json", async () => {
      const { scene } = await createScene(user)
      const built = liveEntity('e1', ['2,2'])
      built.metadata = { ...built.metadata, virvi: { apiUrl: 'https://virvi.io', wssUrl: 'wss://virvi.io', runtime: 3 } }
      worlds.entities.set(WORLD, [built])
      const loc = await createAnalyticsScene({ kind: 'world', locationKey: `world:${WORLD}`, realm: WORLD, worldName: WORLD, baseParcel: '2,2', parcels: ['2,2'] })
      await createSetup(loc.id, scene.id)
      const res = await req('POST', '/api/dcl/destinations', { sceneId: scene.id, world: WORLD, mode: 'sign' })
      expect(res.statusCode).toBe(201)
      expect(res.json().destination).toMatchObject({ lastEntityId: 'e1', adopted: false })
    })

    it('adopting an empty World is refused', async () => {
      const { scene } = await createScene(user)
      const res = await req('POST', '/api/dcl/destinations', { sceneId: scene.id, world: WORLD, mode: 'sign' })
      expect([res.statusCode, res.json().error]).toEqual([400, 'no_live_scene'])
    })

    it('a World read failure is 502 world_unreachable', async () => {
      const { scene } = await createScene(user)
      worlds.down = true
      const res = await req('POST', '/api/dcl/destinations', { sceneId: scene.id, world: WORLD, mode: 'sign', plot })
      expect([res.statusCode, res.json().error]).toEqual([502, 'world_unreachable'])
      expect(await destRows()).toHaveLength(0)
    })
  })

  describe('GET and PATCH /api/dcl/destinations/:id', () => {
    it('shows the destination with pending models and the last deployment', async () => {
      const { scene, preset } = await createScene(user)
      await createElement(preset.id, { type: 'model', name: 'Tree', properties: { modelSrc: `${CDN}/m/tree.glb` } })
      await createElement(preset.id, { type: 'model', name: 'Bench', properties: { modelSrc: `${CDN}/m/bench.glb` } })
      const dest = await insertDest(scene.id, { deployedFiles: ['models/virvi/tree.glb'] })
      const [dep] = await db.insert(sceneDeployments).values({
        sceneId: scene.id, platform: 'decentraland', deploymentType: 'world', destinationId: dest.id, target: {}, status: 'deployed',
        assetBundle: { refused: [{ name: 'Big', reason: 'too big' }] },
      }).returning()
      const res = await req('GET', `/api/dcl/destinations/${dest.id}`)
      expect(res.statusCode).toBe(200)
      const body = res.json()
      expect(body.destination.id).toBe(dest.id)
      expect(body.pending.map((p: any) => p.file)).toEqual(['models/virvi/bench.glb'])
      expect(body.refused).toEqual([{ name: 'Big', reason: 'too big' }])
      expect(body.lastDeployment.id).toBe(dep.id)

      const stranger = await createUser({ wallet: '0x' + 'd'.repeat(40) })
      expect((await req('GET', `/api/dcl/destinations/${dest.id}`, undefined, stranger)).statusCode).toBe(404)
      expect((await req('GET', '/api/dcl/destinations/not-a-uuid')).statusCode).toBe(404)
    })

    it('reports liveStatus (virvi_runtime behind vs creator_hub) and heals adopted when tracking the live entity', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id, { lastEntityId: 'e-virvi', adopted: false })
      worlds.entities.set(WORLD, [{
        ...liveEntity('e-virvi', ['0,0']),
        metadata: {
          display: { title: 'Test' },
          scene: { parcels: ['0,0'], base: '0,0' },
          main: 'bin/index.js',
          ecs7: true,
          runtimeVersion: '7',
          spawnPoints: [],
          virvi: { runtime: 25, apiUrl: 'https://virvi.io', wssUrl: 'wss://virvi.io' },
        },
      } as any])

      const res1 = await req('GET', `/api/dcl/destinations/${dest.id}`)
      expect(res1.statusCode).toBe(200)
      expect(res1.json().liveStatus).toMatchObject({
        reachable: true,
        entityId: 'e-virvi',
        codeSource: 'virvi_runtime',
        liveRuntime: 25,
        runtimeBehind: true,
        customCodeVersion: null,
        matchesRecordedEntity: true,
      })

      // Non-Virvi entity tracked by lastEntityId heals adopted=true and reports creator_hub
      const dest2 = await insertDest(scene.id, { worldName: 'other.dcl.eth', lastEntityId: 'e-ch', adopted: false })
      worlds.entities.set('other.dcl.eth', [liveEntity('e-ch', ['0,0'])])
      const res2 = await req('GET', `/api/dcl/destinations/${dest2.id}`)
      expect(res2.statusCode).toBe(200)
      expect(res2.json().liveStatus).toMatchObject({
        reachable: true,
        entityId: 'e-ch',
        codeSource: 'creator_hub',
        liveRuntime: null,
        runtimeBehind: false,
        matchesRecordedEntity: true,
      })
      expect(res2.json().destination.adopted).toBe(true)
    })

    it('switching to sign clears grantedAt and says how to revoke', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id, { grantedAt: new Date() })
      const res = await req('PATCH', `/api/dcl/destinations/${dest.id}`, { mode: 'sign' })
      expect(res.statusCode).toBe(200)
      expect(res.json().destination).toMatchObject({ mode: 'sign', grantedAt: null })
      expect(res.json().message).toMatch(/Creator Hub/)
      expect((await req('PATCH', `/api/dcl/destinations/${dest.id}`, { mode: 'nope' })).statusCode).toBe(400)
    })
  })

  describe('PATCH /api/dcl/destinations/:id/spawn', () => {
    async function managedWorld() {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id, {
        lastEntityId: 'live', grantedAt: new Date(), base: '-3,7', parcels: ['-3,7', '-2,7', '-3,8'],
      })
      const live = liveEntity('live', dest.parcels)
      for (const f of live.content) f.hash = await dclHash(new TextEncoder().encode(f.file))
      live.metadata = wizardSceneJson({ title: scene.name, world: WORLD, ...live.metadata.scene, spawn: { x: 8, y: 0, z: 1 } })
      worlds.entities.set(WORLD, [live])
      return { dest, live, url: `/api/dcl/destinations/${dest.id}/spawn` }
    }

    it('saves only the chosen destination, then a normal deployment publishes its new spawn', async () => {
      const { dest, url } = await managedWorld()
      const other = await insertDest(dest.sceneId, { worldName: 'hub.dcl.eth' })
      const details = await req('GET', `/api/dcl/destinations/${dest.id}`)
      expect(details.json().liveStatus.managedSpawn).toEqual({ x: 8, y: 0, z: 1 })
      const point = { x: 7.25, z: 16 }
      const saved = await req('PATCH', url, point)
      expect(saved.statusCode, saved.body).toBe(200)
      expect(saved.json().destination.spawn).toEqual({ ...point, y: 0, editedFor: 'live' })
      expect(await destRow(dest.id)).toEqual({ ...dest, spawn: saved.json().destination.spawn, updatedAt: expect.any(Date) })
      expect(await destRow(other.id)).toEqual(other)
      expect(await db.select().from(sceneDeployments)).toHaveLength(0)
      expect(worlds.deployed).toHaveLength(0)
      const publish = await req('POST', `/api/dcl/destinations/${dest.id}/deploy`, {})
      expect(publish.statusCode, publish.body).toBe(202)
      await whenSettled(publish.json().deployment.id)
      expect((await db.query.sceneDeployments.findFirst())?.errorMessage).toBeNull()
      expect(worlds.deployed).toHaveLength(1)
      const sent = worlds.deployed[0]
      const metadata = JSON.parse(new TextDecoder().decode(sent.files.get(sent.entityId)!)).metadata
      expect(metadata.spawnPoints).toEqual([{
        name: 'spawn1', default: true, position: { ...point, y: 0 }, cameraTarget: { x: point.x, y: 0, z: 24 },
      }])
      expect(metadata.scene).toEqual({ base: dest.base, parcels: dest.parcels })
    })

    it('preserves staged coordinates through an owner-signed deployment', async () => {
      const { url, dest } = await managedWorld()
      await db.update(dclWorldDestinations).set({ mode: 'sign', grantedAt: null }).where(eq(dclWorldDestinations.id, dest.id))
      expect((await req('PATCH', url, { x: 2, z: 4 })).statusCode).toBe(200)
      const prepared = await req('POST', `/api/dcl/destinations/${dest.id}/deploy`, {})
      expect(prepared.statusCode, prepared.body).toBe(200)
      const { deployment, payload } = prepared.json()
      const signed = await req('POST', `/api/deploy/${deployment.id}/signature`, { chain: await chainFor(owner, payload) })
      expect(signed.statusCode, signed.body).toBe(200)
      const files = worlds.deployed[0].files
      const entity = JSON.parse(new TextDecoder().decode(files.get(payload)!))
      const json = entity.content.find((f: { file: string }) => f.file === 'scene.json')
      expect(JSON.parse(new TextDecoder().decode(files.get(json.hash)!))).toEqual(entity.metadata)
      expect(entity.metadata.spawnPoints[0].position).toEqual({ x: 2, y: 0, z: 4 })
    })

    it('checks the actual parcels, including a gap, and lets the owner undo an edit before publishing', async () => {
      const { url, dest } = await managedWorld()
      for (const point of [{ x: 1 }, { x: '1', z: 1 }, { x: -1, z: 0 }, { x: 32, z: 0 }, { x: 16, z: 16 }]) {
        expect((await req('PATCH', url, point)).statusCode).toBe(400)
      }
      expect((await destRow(dest.id)).spawn).toBeNull()
      expect((await req('PATCH', url, { x: 31.999, z: 1 })).statusCode).toBe(200)
      const cancelled = await req('PATCH', url, { x: 8, z: 1 })
      expect(cancelled.json().destination.spawn).toEqual({ x: 8, y: 0, z: 1 })
      expect(worlds.deployed).toHaveLength(0)
    })

    it('requires full dashboard access and fresh ownership, and rejects changed or custom live versions', async () => {
      const { url, dest, live } = await managedWorld()
      const point = { x: 5, z: 5 }
      expect((await req('PATCH', url, point, await createUser())).statusCode).toBe(404)
      const denied = await app.inject({ method: 'PATCH', url, headers: auth(user, { viaApiKey: true }), payload: point })
      expect(denied.statusCode).toBe(403)
      worlds.deployers.set(WORLD, { owner: '0x' + 'c'.repeat(40), deployers: [] })
      expect((await req('PATCH', url, point)).statusCode).toBe(403)
      worlds.deployers.set(WORLD, { owner: user.wallet, deployers: [] })
      live.id = 'external'
      expect((await req('PATCH', url, point)).json().error).toBe('needs_review')
      live.id = 'live'
      live.metadata.spawnPoints.push({ name: 'custom' })
      expect((await req('PATCH', url, point)).json().error).toBe('unsupported_spawn')
      await db.update(dclWorldDestinations).set({ adopted: true }).where(eq(dclWorldDestinations.id, dest.id))
      expect((await req('PATCH', url, point)).json().error).toBe('adopted_scene')
      expect((await destRow(dest.id)).spawn).toBeNull()
    })

    it('refuses active deployments and detects a destination transfer between the ownership check and write', async () => {
      const { url, dest } = await managedWorld()
      const point = { x: 5, z: 5 }
      for (const status of ['building', 'deploying', 'awaiting_signature'] as const) {
        const [row] = await db.insert(sceneDeployments).values({
          sceneId: dest.sceneId, platform: 'decentraland', deploymentType: 'world', target: {}, destinationId: dest.id, status,
        }).returning()
        expect((await req('PATCH', url, point)).json().error).toBe('deploy_in_progress')
        await db.delete(sceneDeployments).where(eq(sceneDeployments.id, row.id))
      }
      worlds.getDeployers = async () => {
        await db.update(dclWorldDestinations).set({ ownerWallet: '0x' + 'd'.repeat(40) }).where(eq(dclWorldDestinations.id, dest.id))
        return { owner: user.wallet, deployers: [] }
      }
      expect((await req('PATCH', url, point)).json().error).toBe('destination_changed')
      expect((await destRow(dest.id)).spawn).toBeNull()
    })
  })

  describe('grant', () => {
    /** The fake's World state follows the permission calls, as the real server's does. */
    function trackPermissions() {
      const orig = worlds.sendSigned.bind(worlds)
      worlds.sendSigned = async (r, c) => {
        await orig(r, c)
        const d = worlds.deployers.get(WORLD)!
        if (r.method === 'PUT') worlds.deployers.set(WORLD, { ...d, deployers: unique([...d.deployers, virvi]) })
        if (r.method === 'DELETE') worlds.deployers.set(WORLD, { ...d, deployers: d.deployers.filter((x) => x !== virvi) })
      }
    }
    const unique = (xs: string[]) => [...new Set(xs)]
    const sign = (requests: any[]) => Promise.all(requests.map((r: any) => chainFor(owner, r.payload)))

    it('round trip: PUT, parcels POST and a pre-signed rollback; the first two are sent, then grantedAt', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id, { mode: 'virvi', base: '0,0', parcels: ['0,0', '1,0'] })
      // The World's live scene overlaps the plot and is bigger: its footprint joins the grant
      worlds.entities.set(WORLD, [liveEntity('e1', ['0,0', '0,1', '0,2']), liveEntity('far', ['9,9'])])
      trackPermissions()

      const got = await req('GET', `/api/dcl/destinations/${dest.id}/grant`)
      expect(got.statusCode).toBe(200)
      const { virviAddress, requests } = got.json()
      expect(virviAddress).toBe(virvi)
      expect(requests.map((r: any) => r.purpose)).toEqual(['grant', 'scope', 'rollback'])
      const [put, post, rollback] = requests
      expect(put).toMatchObject({ method: 'PUT', path: `/world/${WORLD}/permissions/deployment/${virvi}`, metadata: '{}' })
      expect(post).toMatchObject({ method: 'POST', path: `/world/${WORLD}/permissions/deployment/address/${virvi}/parcels`, metadata: '{}' })
      expect(rollback).toMatchObject({ method: 'DELETE', path: `/world/${WORLD}/permissions/deployment/${virvi}`, metadata: '{}' })
      expect([...post.body.parcels].sort()).toEqual(['0,0', '0,1', '0,2', '1,0'])
      for (const r of requests) expect(r.payload).toBe(signedFetchPayload(r.method, r.path, r.timestamp, r.metadata))

      const chains = await sign(requests)
      const res = await req('POST', `/api/dcl/destinations/${dest.id}/grant`, { chains, timestamp: put.timestamp })
      expect(res.statusCode).toBe(200)
      expect(worlds.signed.map((s) => [s.req.method, s.req.path])).toEqual([['PUT', put.path], ['POST', post.path]])
      expect(worlds.signed[1].req.body).toEqual(post.body)
      expect(worlds.signed[0].chain).toEqual(chains[0])
      expect((await destRow(dest.id)).grantedAt).not.toBeNull()
      expect(res.json().destination.grantedAt).not.toBeNull()
    })

    it('a second grant starts clean: the old parcel list is removed first (the PUT would not reset it)', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id, { mode: 'virvi' })
      worlds.deployers.set(WORLD, { owner: user.wallet, deployers: [virvi] })
      trackPermissions()
      const { requests } = (await req('GET', `/api/dcl/destinations/${dest.id}/grant`)).json()
      expect(requests.map((r: any) => [r.purpose, r.method])).toEqual([['reset', 'DELETE'], ['grant', 'PUT'], ['scope', 'POST'], ['rollback', 'DELETE']])
      const res = await req('POST', `/api/dcl/destinations/${dest.id}/grant`, { chains: await sign(requests), timestamp: requests[0].timestamp })
      expect(res.statusCode).toBe(200)
      expect(worlds.signed.map((s) => s.req.method)).toEqual(['DELETE', 'PUT', 'POST'])
    })

    it('when the parcels POST fails, the pre-signed rollback removes the world-wide permission', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id)
      trackPermissions()
      const tracked = worlds.sendSigned
      worlds.sendSigned = async (r, c) => {
        if (r.method === 'POST') throw new WorldsError(400, '{"error":"bad parcels"}')
        return tracked(r, c)
      }
      const { requests } = (await req('GET', `/api/dcl/destinations/${dest.id}/grant`)).json()
      const res = await req('POST', `/api/dcl/destinations/${dest.id}/grant`, { chains: await sign(requests), timestamp: requests[0].timestamp })
      expect([res.statusCode, res.json().error]).toEqual([502, 'grant_rejected'])
      expect(res.json().message).toMatch(/removed again/)
      expect(worlds.signed.map((s) => s.req.method)).toEqual(['PUT', 'DELETE'])
      expect(worlds.deployers.get(WORLD)!.deployers).toEqual([])
      expect((await destRow(dest.id)).grantedAt).toBeNull()
    })

    it('when the rollback fails too, 502 grant_partial says Virvi can deploy anywhere and how to remove it', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id, { grantedAt: new Date() })
      trackPermissions()
      const tracked = worlds.sendSigned
      worlds.sendSigned = async (r, c) => {
        if (r.method !== 'PUT') throw new WorldsError(503, '')
        return tracked(r, c)
      }
      const { requests } = (await req('GET', `/api/dcl/destinations/${dest.id}/grant`)).json()
      const res = await req('POST', `/api/dcl/destinations/${dest.id}/grant`, { chains: await sign(requests), timestamp: requests[0].timestamp })
      expect([res.statusCode, res.json().error]).toEqual([502, 'grant_partial'])
      expect(res.json().message).toMatch(/anywhere in your World/)
      expect(res.json().message).toMatch(/Creator Hub/)
      expect((await destRow(dest.id)).grantedAt).toBeNull()
    })

    it('when the PUT times out (it may have landed), the rollback goes out; each step gets less time than the signature has left', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id)
      trackPermissions()
      const tracked = worlds.sendSigned
      const timeouts: Array<[string, number | undefined]> = []
      worlds.sendSigned = async (r, c, timeoutMs?: number) => {
        timeouts.push([r.method, timeoutMs])
        if (r.method === 'PUT') throw new WorldsError(0, '', 'timed out')
        return tracked(r, c)
      }
      const { requests } = (await req('GET', `/api/dcl/destinations/${dest.id}/grant`)).json()
      const res = await req('POST', `/api/dcl/destinations/${dest.id}/grant`, { chains: await sign(requests), timestamp: requests[0].timestamp })
      expect([res.statusCode, res.json().error]).toEqual([502, 'grant_rejected'])
      expect(timeouts.map(([m]) => m)).toEqual(['PUT', 'DELETE'])
      expect(worlds.signed.map((s) => s.req.method)).toEqual(['DELETE'])
      for (const [, ms] of timeouts) expect(ms).toBeLessThanOrEqual(60_000)
      expect(timeouts[0][1]!).toBeLessThan(timeouts[1][1]!) // the PUT leaves time for the rollback
    })

    it('an ambiguous PUT failure whose rollback also fails is grant_partial; a plain 4xx is not', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id)
      const status = { put: 503 }
      worlds.sendSigned = async (r) => { throw new WorldsError(r.method === 'PUT' ? status.put : 500, '') }
      let { requests } = (await req('GET', `/api/dcl/destinations/${dest.id}/grant`)).json()
      let res = await req('POST', `/api/dcl/destinations/${dest.id}/grant`, { chains: await sign(requests), timestamp: requests[0].timestamp })
      expect([res.statusCode, res.json().error]).toEqual([502, 'grant_partial'])

      status.put = 400
      ;({ requests } = (await req('GET', `/api/dcl/destinations/${dest.id}/grant`)).json())
      res = await req('POST', `/api/dcl/destinations/${dest.id}/grant`, { chains: await sign(requests), timestamp: requests[0].timestamp })
      expect([res.statusCode, res.json().error]).toEqual([502, 'grant_rejected'])
    })

    it('a 404 from the rollback means there was nothing to remove', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id)
      worlds.sendSigned = async (r) => { throw new WorldsError(r.method === 'PUT' ? 0 : 404, '') }
      const { requests } = (await req('GET', `/api/dcl/destinations/${dest.id}/grant`)).json()
      const res = await req('POST', `/api/dcl/destinations/${dest.id}/grant`, { chains: await sign(requests), timestamp: requests[0].timestamp })
      expect([res.statusCode, res.json().error]).toEqual([502, 'grant_rejected'])
    })

    it('a PUT that fails after the reset says the old permission was removed', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id, { grantedAt: new Date() })
      worlds.deployers.set(WORLD, { owner: user.wallet, deployers: [virvi] })
      trackPermissions()
      const tracked = worlds.sendSigned
      worlds.sendSigned = async (r, c) => {
        if (r.method === 'PUT') throw new WorldsError(400, 'nope')
        return tracked(r, c)
      }
      const { requests } = (await req('GET', `/api/dcl/destinations/${dest.id}/grant`)).json()
      const res = await req('POST', `/api/dcl/destinations/${dest.id}/grant`, { chains: await sign(requests), timestamp: requests[0].timestamp })
      expect([res.statusCode, res.json().error]).toEqual([502, 'grant_rejected'])
      expect(res.json().message).toMatch(/earlier permission .*was removed/)
      expect((await destRow(dest.id)).grantedAt).toBeNull()
    })

    it('grant_not_visible clears a stale grantedAt', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id, { grantedAt: new Date() })
      const { requests } = (await req('GET', `/api/dcl/destinations/${dest.id}/grant`)).json()
      const res = await req('POST', `/api/dcl/destinations/${dest.id}/grant`, { chains: await sign(requests), timestamp: requests[0].timestamp })
      expect(res.json().error).toBe('grant_not_visible')
      expect((await destRow(dest.id)).grantedAt).toBeNull()
    })

    it("502 grant_not_visible when Virvi isn't listed afterwards", async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id)
      const { requests } = (await req('GET', `/api/dcl/destinations/${dest.id}/grant`)).json()
      const res = await req('POST', `/api/dcl/destinations/${dest.id}/grant`, { chains: await sign(requests), timestamp: requests[0].timestamp })
      expect([res.statusCode, res.json().error]).toEqual([502, 'grant_not_visible'])
      expect(worlds.signed).toHaveLength(2)
      expect((await destRow(dest.id)).grantedAt).toBeNull()
    })

    it("refuses a signature that isn't the owner's, a stale timestamp and a wrong chain count; sends nothing", async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id)
      const { requests } = (await req('GET', `/api/dcl/destinations/${dest.id}/grant`)).json()
      const ts = requests[0].timestamp
      const stranger = createUnsafeIdentity()
      const bad = await Promise.all(requests.map((r: any) => chainFor(stranger, r.payload)))
      const r1 = await req('POST', `/api/dcl/destinations/${dest.id}/grant`, { chains: bad, timestamp: ts })
      expect([r1.statusCode, r1.json().error]).toEqual([403, 'not_world_owner'])

      // Signed by the owner, but over a payload the server didn't derive (another timestamp)
      const forged = await Promise.all(requests.map((r: any) => chainFor(owner, signedFetchPayload(r.method, r.path, ts + 1, r.metadata))))
      const r2 = await req('POST', `/api/dcl/destinations/${dest.id}/grant`, { chains: forged, timestamp: ts })
      expect([r2.statusCode, r2.json().error]).toEqual([400, 'invalid_signature'])

      // Past 50 s: Decentraland would refuse it at 60 s, so Virvi refuses first, in plain words
      const old = Date.now() - 51_000
      const stale = await Promise.all(requests.map((r: any) => chainFor(owner, signedFetchPayload(r.method, r.path, old, r.metadata))))
      const r3 = await req('POST', `/api/dcl/destinations/${dest.id}/grant`, { chains: stale, timestamp: old })
      expect([r3.statusCode, r3.json().error]).toEqual([400, 'expired'])
      expect(r3.json().message).toMatch(/try again/i)

      const good = await chainFor(owner, requests[0].payload)
      const r4 = await req('POST', `/api/dcl/destinations/${dest.id}/grant`, { chains: [good], timestamp: ts })
      expect(r4.statusCode).toBe(400)
      expect(worlds.signed).toHaveLength(0)
    })

    it('non-owner: grant and deploy are 403 not_world_owner', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id, { mode: 'sign' })
      worlds.deployers.set(WORLD, { owner: '0x' + 'b'.repeat(40), deployers: [] })
      for (const [method, url, body] of [
        ['GET', `/api/dcl/destinations/${dest.id}/grant`, undefined],
        ['POST', `/api/dcl/destinations/${dest.id}/grant`, { chains: [[], [], []], timestamp: Date.now() }],
        ['DELETE', `/api/dcl/destinations/${dest.id}/grant`, undefined],
        ['POST', `/api/dcl/destinations/${dest.id}/deploy`, {}],
      ] as const) {
        const res = await req(method, url, body)
        expect([url, res.statusCode, res.json().error]).toEqual([url, 403, 'not_world_owner'])
      }
      expect(await db.select().from(sceneDeployments)).toHaveLength(0)
      expect(worlds.signed).toHaveLength(0)
    })

    it('revoke: a DELETE to sign, then grantedAt is cleared and mode is sign', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id, { mode: 'virvi', grantedAt: new Date() })
      const got = await req('DELETE', `/api/dcl/destinations/${dest.id}/grant`)
      expect(got.statusCode).toBe(200)
      const { requests } = got.json()
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({ method: 'DELETE', path: `/world/${WORLD}/permissions/deployment/${virvi}`, metadata: '{}' })
      expect(requests[0].payload).toBe(signedFetchPayload('DELETE', requests[0].path, requests[0].timestamp, '{}'))
      const chains = [await chainFor(owner, requests[0].payload)]
      const res = await req('POST', `/api/dcl/destinations/${dest.id}/revoke`, { chains, timestamp: requests[0].timestamp })
      expect(res.statusCode).toBe(200)
      expect(worlds.signed.map((s) => s.req.method)).toEqual(['DELETE'])
      expect(await destRow(dest.id)).toMatchObject({ mode: 'sign', grantedAt: null })
    })
  })

  describe('deploy', () => {
    it('mode virvi without a grant maps the DeployerError', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id, { mode: 'virvi', grantedAt: null })
      const res = await req('POST', `/api/dcl/destinations/${dest.id}/deploy`, {})
      expect([res.statusCode, res.json().error]).toEqual([409, 'not_granted'])
    })

    it('mode virvi with a grant starts a deploy (202)', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id, { mode: 'virvi', grantedAt: new Date() })
      const res = await req('POST', `/api/dcl/destinations/${dest.id}/deploy`, {})
      expect(res.statusCode).toBe(202)
      expect(res.json().deployment).toMatchObject({ destinationId: dest.id, status: 'building' })
      await whenSettled(res.json().deployment.id)
      expect(worlds.deployed).toHaveLength(1)
    })

    it('replaceLive: true replaces a World that changed outside Virvi; without it the deploy stops for review', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id, { mode: 'virvi', grantedAt: new Date(), lastEntityId: 'bafymine' })
      worlds.entities.set(WORLD, [{ id: 'bafyotherbuild', pointers: dest.parcels, content: [], metadata: {} as never }])
      const plain = await req('POST', `/api/dcl/destinations/${dest.id}/deploy`, {})
      await whenSettled(plain.json().deployment.id)
      expect(worlds.deployed).toHaveLength(0)
      expect((await destRow(dest.id)).status).toBe('needs_review')
      const res = await req('POST', `/api/dcl/destinations/${dest.id}/deploy`, { replaceLive: true })
      expect(res.statusCode).toBe(202)
      await whenSettled(res.json().deployment.id)
      expect(worlds.deployed).toHaveLength(1)
      expect(await destRow(dest.id)).toMatchObject({ status: 'ok', lastEntityId: worlds.deployed[0].entityId })
    })

    it('mode sign: prepare, then the owner signature deploys it', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id, { mode: 'sign' })
      const res = await req('POST', `/api/dcl/destinations/${dest.id}/deploy`, {})
      expect(res.statusCode).toBe(200)
      const { deployment, payload, expiresAt } = res.json()
      expect(deployment.status).toBe('awaiting_signature')
      expect(typeof payload).toBe('string')
      expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now())

      const stranger = await createUser({ wallet: '0x' + 'e'.repeat(40) })
      const chain = await chainFor(owner, payload)
      expect((await req('POST', `/api/deploy/${deployment.id}/signature`, { chain }, stranger)).statusCode).toBe(404)
      const wrong = await req('POST', `/api/deploy/${deployment.id}/signature`, { chain: await chainFor(createUnsafeIdentity(), payload) })
      expect([wrong.statusCode, wrong.json().error]).toEqual([403, 'not_world_owner'])
      const ok = await req('POST', `/api/deploy/${deployment.id}/signature`, { chain })
      expect(ok.statusCode).toBe(200)
      expect(ok.json().deployment.status).toBe('deployed')
      expect(worlds.deployed).toHaveLength(1)
    })

    it.each(['virvi', 'sign'] as const)('mode %s over the triangle budget deploys, and the destination carries a warning', async (mode) => {
      const { scene, preset } = await createScene(user)
      await db.insert(assetLibraryItems).values({ name: 'tree', storageKey: 'k', cdnUrl: `${CDN}/m/tree.glb`, triangleCount: 8_000 })
      const el = await createElement(preset.id, { type: 'model', name: 'tree', properties: { modelSrc: `${CDN}/m/tree.glb` } })
      for (let i = 0; i < 3; i++) await createInstance(el.id)
      const dest = await insertDest(scene.id, { mode, grantedAt: mode === 'virvi' ? new Date() : null })
      const res = await req('POST', `/api/dcl/destinations/${dest.id}/deploy`, {})
      expect(res.statusCode).toBeLessThan(300)
      expect(await db.select().from(sceneDeployments)).toHaveLength(1)
      const detail = await req('GET', `/api/dcl/destinations/${dest.id}`)
      expect(detail.json().warning).toMatch(/24,000 triangles, more than the .* Decentraland recommends/)
    })

    it('a World read failure during a deploy maps to world_unreachable', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id, { mode: 'sign' })
      worlds.getWorldEntities = async () => { throw new WorldsError(0, '', 'down') }
      const res = await req('POST', `/api/dcl/destinations/${dest.id}/deploy`, {})
      expect(res.json().error).toBe('world_unreachable')
    })
  })

  it('rebase takes the live entity as the new base', async () => {
    const { scene } = await createScene(user)
    const dest = await insertDest(scene.id, { lastEntityId: 'old', status: 'needs_review', statusDetail: 'changed' })
    worlds.entities.set(WORLD, [liveEntity('new', ['0,0', '1,0'], ['bin/index.js', 'scene.json', 'models/virvi/A.glb'])])
    const res = await req('POST', `/api/dcl/destinations/${dest.id}/rebase`, {})
    expect(res.statusCode).toBe(200)
    expect(await destRow(dest.id)).toMatchObject({
      lastEntityId: 'new', deployedFiles: ['bin/index.js', 'scene.json', 'models/virvi/a.glb'], status: 'ok', statusDetail: null,
    })
    worlds.entities.set(WORLD, [])
    expect((await req('POST', `/api/dcl/destinations/${dest.id}/rebase`, {})).json().error).toBe('no_live_scene')
  })

  it("rebasing onto a scene the owner built elsewhere marks it adopted; the next redeploy keeps the owner's code", async () => {
    const { scene, preset } = await createScene(user)
    const dest = await insertDest(scene.id, { lastEntityId: 'old', status: 'needs_review', statusDetail: 'changed', grantedAt: new Date() })
    // The owner rebuilt the World in the Creator Hub: their own bin/index.js, no virvi block
    const theirs = liveEntity('theirs', ['0,0', '1,0'])
    theirs.content = await Promise.all(['bin/index.js', 'scene.json'].map(async (file) => ({ file, hash: await dclHash(new TextEncoder().encode(`owner ${file}`)) })))
    worlds.entities.set(WORLD, [theirs])
    expect((await req('POST', `/api/dcl/destinations/${dest.id}/rebase`, {})).statusCode).toBe(200)
    expect((await destRow(dest.id)).adopted).toBe(true)

    await createElement(preset.id, { type: 'model', name: 'B', properties: { modelSrc: `${CDN}/m/b.glb` } })
    const fetch = async (url: string) => new TextEncoder().encode(`bytes of ${url}`)
    await whenSettled((await startVirviDeploy(dest.id, user.id, { fetch })).id)
    expect(worlds.deployed).toHaveLength(1)
    const sent = worlds.deployed[0]
    const entity = JSON.parse(new TextDecoder().decode(sent.files.get(sent.entityId)!))
    expect(entity.content).toContainEqual(theirs.content[0])
    expect(entity.metadata).toEqual(theirs.metadata)
  })

  describe('the scene a World is connected to', () => {
    const plot = { width: 2, depth: 2, base: { x: 0, y: 0 } }
    const create = (sceneId: string, u: TestUser = user) => req('POST', '/api/dcl/destinations', { sceneId, world: WORLD, mode: 'sign', plot }, u)

    it('409 world_in_use names the scene and offers the disconnect to someone with full access to it', async () => {
      const { scene } = await createScene(user, 'Old cafe')
      const { scene: second } = await createScene(user, 'New cafe')
      const dest = await insertDest(scene.id)
      const res = await create(second.id)
      expect(res.statusCode).toBe(409)
      expect(res.json()).toEqual({
        error: 'world_in_use', sceneId: scene.id,
        connectedScene: { sceneId: scene.id, name: 'Old cafe', canDisconnect: true, destinationId: dest.id },
      })
    })

    it('names the scene without the disconnect for someone who can only view it', async () => {
      const other = await createUser()
      const { scene } = await createScene(other, 'Their cafe')
      await insertDest(scene.id, { ownerUserId: other.id })
      await db.insert(sceneCollaborators).values({ sceneId: scene.id, userId: user.id, role: 'viewer' })
      const { scene: mine } = await createScene(user)
      const res = await create(mine.id)
      expect(res.json().connectedScene).toEqual({ sceneId: scene.id, name: 'Their cafe', canDisconnect: false })
    })

    it("never names a scene the caller can't see", async () => {
      const other = await createUser()
      const { scene } = await createScene(other, 'Secret cafe')
      await insertDest(scene.id, { ownerUserId: other.id })
      const { scene: mine } = await createScene(user)
      const res = await create(mine.id)
      expect(res.statusCode).toBe(409)
      expect(res.json().connectedScene).toEqual({ name: null, canDisconnect: false })
      expect(JSON.stringify(res.json())).not.toContain('Secret cafe')
    })

    it('GET /api/dcl/worlds/:world and /api/dcl/names say so before anything is created, with the same rules', async () => {
      const free = await req('GET', `/api/dcl/worlds/${WORLD}`)
      expect(free.json().connectedScene).toBeNull()

      const { scene } = await createScene(user, 'Old cafe')
      const dest = await insertDest(scene.id)
      const mine = await req('GET', `/api/dcl/worlds/${WORLD}`)
      expect(mine.json().connectedScene).toEqual({ sceneId: scene.id, name: 'Old cafe', canDisconnect: true, destinationId: dest.id })

      dir.ownedNames.set(user.wallet!, [WORLD])
      const names = await req('GET', '/api/dcl/names')
      expect(names.json().wallets[0].names[0].connectedScene).toEqual(mine.json().connectedScene)

      const stranger = await createUser()
      const theirs = await req('GET', `/api/dcl/worlds/${WORLD}`, undefined, stranger)
      expect(theirs.json().connectedScene).toEqual({ name: null, canDisconnect: false })
    })
  })

  describe('DELETE /api/dcl/destinations/:id (disconnect)', () => {
    const plot = { width: 2, depth: 2, base: { x: 0, y: 0 } }

    it('removes the destination so another of the owner\'s scenes can connect the World; nothing is sent to Decentraland', async () => {
      const { scene } = await createScene(user, 'Old cafe')
      const dest = await insertDest(scene.id, { mode: 'sign' })
      const [done] = await db.insert(sceneDeployments).values({
        sceneId: scene.id, platform: 'decentraland', deploymentType: 'world', target: {}, destinationId: dest.id, status: 'deployed',
      }).returning()
      const res = await req('DELETE', `/api/dcl/destinations/${dest.id}`)
      expect(res.statusCode).toBe(200)
      expect(res.json()).toMatchObject({ world: WORLD, grantKept: false })
      expect(await destRows()).toHaveLength(0)
      // The scene's deploy history stays
      expect((await db.query.sceneDeployments.findFirst({ where: eq(sceneDeployments.id, done.id) }))).toMatchObject({ status: 'deployed', destinationId: null })
      expect(worlds.signed).toHaveLength(0)
      expect(worlds.deployed).toHaveLength(0)

      const { scene: second } = await createScene(user, 'New cafe')
      const again = await req('POST', '/api/dcl/destinations', { sceneId: second.id, world: WORLD, mode: 'sign', plot })
      expect(again.statusCode).toBe(201)
    })

    it("keeps Virvi's deploy permission and says so", async () => {
      const { scene } = await createScene(user)
      worlds.deployers.set(WORLD, { owner: user.wallet, deployers: [virvi] })
      const dest = await insertDest(scene.id, { mode: 'virvi', grantedAt: new Date() })
      const res = await req('DELETE', `/api/dcl/destinations/${dest.id}`)
      expect(res.statusCode).toBe(200)
      expect(res.json().grantKept).toBe(true)
      expect(res.json().message).toMatch(/permission/)
      expect(worlds.signed).toHaveLength(0)
      expect(worlds.deployers.get(WORLD)!.deployers).toEqual([virvi])
    })

    it('needs full access: 403 for someone who can only view or edit, 404 for a stranger or an unknown id', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id)
      const viewer = await createUser()
      const editor = await createUser()
      await db.insert(sceneCollaborators).values([
        { sceneId: scene.id, userId: viewer.id, role: 'viewer' },
        { sceneId: scene.id, userId: editor.id, role: 'editor' },
      ])
      expect((await req('DELETE', `/api/dcl/destinations/${dest.id}`, undefined, viewer)).statusCode).toBe(403)
      expect((await req('DELETE', `/api/dcl/destinations/${dest.id}`, undefined, editor)).statusCode).toBe(403)
      expect((await req('DELETE', `/api/dcl/destinations/${dest.id}`, undefined, await createUser())).statusCode).toBe(404)
      expect((await req('DELETE', `/api/dcl/destinations/${crypto.randomUUID()}`)).statusCode).toBe(404)
      expect((await req('DELETE', '/api/dcl/destinations/nope')).statusCode).toBe(404)
      expect(await destRows()).toHaveLength(1)
    })

    it('is refused while a deploy is running for it', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id)
      for (const status of ['pending', 'building', 'deploying'] as const) {
        const [row] = await db.insert(sceneDeployments).values({
          sceneId: scene.id, platform: 'decentraland', deploymentType: 'world', target: {}, destinationId: dest.id, status,
        }).returning()
        const res = await req('DELETE', `/api/dcl/destinations/${dest.id}`)
        expect([res.statusCode, res.json().error]).toEqual([409, 'deploy_in_progress'])
        await db.delete(sceneDeployments).where(eq(sceneDeployments.id, row.id))
      }
      expect(await destRows()).toHaveLength(1)
    })

    it('is refused while an upload to that World is uploaded, building or deploying, linked to it or not', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id)
      for (const status of ['uploaded', 'building', 'deploying'] as const) {
        // Not linked: an automatic deploy claims its import before it links it (Ruling R24)
        const [imp] = await db.insert(sceneImports).values({
          userId: user.id, sceneId: scene.id, worldName: WORLD, kind: 'sdk7', status, sourceKey: 'imports/x/source.zip',
        }).returning()
        const res = await req('DELETE', `/api/dcl/destinations/${dest.id}`)
        expect([res.statusCode, res.json().error]).toEqual([409, 'import_in_progress'])
        await db.delete(sceneImports).where(eq(sceneImports.id, imp.id))
      }
      // A built upload waiting for its Deploy doesn't hold the World
      await db.insert(sceneImports).values({ userId: user.id, sceneId: scene.id, worldName: WORLD, kind: 'sdk7', status: 'built', sourceKey: 'imports/y/source.zip' })
      expect((await req('DELETE', `/api/dcl/destinations/${dest.id}`)).statusCode).toBe(200)
    })

    it('cancels a deploy waiting for its signature, so that signature can never land', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id, { mode: 'sign' })
      const [waiting] = await db.insert(sceneDeployments).values({
        sceneId: scene.id, platform: 'decentraland', deploymentType: 'world', target: {}, destinationId: dest.id, status: 'awaiting_signature',
        assetBundle: { entityId: 'x', timestamp: Date.now() },
      }).returning()
      const res = await req('DELETE', `/api/dcl/destinations/${dest.id}`)
      expect(res.statusCode).toBe(200)
      expect(await db.query.sceneDeployments.findFirst({ where: eq(sceneDeployments.id, waiting.id) })).toMatchObject({
        status: 'failed', errorMessage: expect.stringMatching(/disconnected/),
      })
      const late = await req('POST', `/api/deploy/${waiting.id}/signature`, { chain: [] })
      expect(late.statusCode).toBeGreaterThanOrEqual(400)
      expect(worlds.deployed).toHaveLength(0)
    })

    it('Genesis City parcels are refused: 409 not_a_world', async () => {
      const { scene } = await createScene(user)
      const dest = await insertDest(scene.id, { kind: 'parcels', worldName: null, base: '10,10', parcels: ['10,10'] })
      const res = await req('DELETE', `/api/dcl/destinations/${dest.id}`)
      expect([res.statusCode, res.json().error]).toEqual([409, 'not_a_world'])
      expect(await destRows()).toHaveLength(1)
    })
  })

  describe('GET /api/scenes/:sceneId/dcl/destinations', () => {
    it('names the other platforms the scene is linked to (the Finish setup card and the MCP note stay quiet for them)', async () => {
      const { arSpaces, hyperfyWorlds, secondLifePairings } = await import('../src/db/schema.js')
      const { scene } = await createScene(user)
      // An AR space alone is not another platform
      await db.insert(arSpaces).values({ sceneId: scene.id, name: 'Hall' })
      expect((await req('GET', `/api/scenes/${scene.id}/dcl/destinations`)).json().otherPlatforms).toEqual([])
      await db.insert(hyperfyWorlds).values({ sceneId: scene.id, ownerId: user.id, name: 'W', keyHash: crypto.randomUUID(), keyPrefix: 'virviw_x' })
      expect((await req('GET', `/api/scenes/${scene.id}/dcl/destinations`)).json().otherPlatforms).toEqual(['hyperfy'])
      await db.insert(secondLifePairings).values({ sceneId: scene.id, userId: user.id, avatarKey: 'k', avatarName: 'A', codeHash: crypto.randomUUID(), secretHash: 's', expiresAt: new Date(Date.now() + 3_600_000), approvedAt: new Date() })
      expect((await req('GET', `/api/scenes/${scene.id}/dcl/destinations`)).json().otherPlatforms).toEqual(['hyperfy', 'second_life'])
      // An ended hosted world is no longer a link
      await db.update(hyperfyWorlds).set({ endedAt: new Date(), status: 'ended' })
      expect((await req('GET', `/api/scenes/${scene.id}/dcl/destinations`)).json().otherPlatforms).toEqual(['second_life'])
    })

    it("lists the scene's destinations and the set-up Worlds it could adopt", async () => {
      const { scene } = await createScene(user)
      const empty = await req('GET', `/api/scenes/${scene.id}/dcl/destinations`)
      expect(empty.statusCode).toBe(200)
      expect(empty.json()).toEqual({ destinations: [], linkedLocations: [], adoptable: [], otherPlatforms: [] })

      // A Creator Hub scene set up for this Virvi scene, one set up for another scene, and an ended setup
      const { scene: other } = await createScene(user, 'Other')
      const hub = await createAnalyticsScene({ kind: 'world', locationKey: 'world:hub.dcl.eth', realm: 'hub.dcl.eth', worldName: 'hub.dcl.eth' })
      await createSetup(hub.id, scene.id)
      worlds.entities.set('hub.dcl.eth', [liveEntity('hub1', ['0,0'])])
      const elsewhere = await createAnalyticsScene({ kind: 'world', locationKey: 'world:else.dcl.eth', realm: 'else.dcl.eth', worldName: 'else.dcl.eth' })
      await createSetup(elsewhere.id, other.id)
      const ended = await createAnalyticsScene({ kind: 'world', locationKey: 'world:old.dcl.eth', realm: 'old.dcl.eth', worldName: 'old.dcl.eth' })
      await createSetup(ended.id, scene.id, { endedAt: new Date() })
      const parcel = await createAnalyticsScene({ kind: 'parcels' })
      await createSetup(parcel.id, scene.id)

      const dest = await insertDest(scene.id)
      const cafe = await createAnalyticsScene({ kind: 'world', locationKey: `world:${WORLD}`, realm: WORLD, worldName: WORLD })
      await createSetup(cafe.id, scene.id)

      const res = await req('GET', `/api/scenes/${scene.id}/dcl/destinations`)
      expect(res.statusCode).toBe(200)
      expect(res.json().destinations.map((d: { id: string }) => d.id)).toEqual([dest.id])
      expect(res.json().adoptable).toEqual([{ world: 'hub.dcl.eth' }])
    })

    it('leaves out a World whose set-up scene Virvi built (one disconnected from this scene), or that Decentraland cannot read', async () => {
      const { scene } = await createScene(user)
      const built = liveEntity('e1', ['0,0'])
      built.metadata = { ...built.metadata, virvi: { apiUrl: 'https://virvi.io', wssUrl: 'wss://virvi.io', runtime: 3 } }
      worlds.entities.set(WORLD, [built])
      const cafe = await createAnalyticsScene({ kind: 'world', locationKey: `world:${WORLD}`, realm: WORLD, worldName: WORLD, baseParcel: '0,0' })
      await createSetup(cafe.id, scene.id)
      // Disconnected: the setup Virvi's deploys made stays (the World still runs the scene), but it isn't offered back
      const dest = await insertDest(scene.id)
      expect((await req('DELETE', `/api/dcl/destinations/${dest.id}`)).statusCode).toBe(200)
      expect((await req('GET', `/api/scenes/${scene.id}/dcl/destinations`)).json().adoptable).toEqual([])

      worlds.entities.set(WORLD, [liveEntity('e2', ['0,0'])])
      expect((await req('GET', `/api/scenes/${scene.id}/dcl/destinations`)).json().adoptable).toEqual([{ world: WORLD }])
      worlds.down = true
      const down = await req('GET', `/api/scenes/${scene.id}/dcl/destinations`)
      expect([down.statusCode, down.json().adoptable]).toEqual([200, []])
    })

    it("is 404 for a scene the caller can't edit", async () => {
      const { scene } = await createScene(user)
      const stranger = await createUser()
      expect((await req('GET', `/api/scenes/${scene.id}/dcl/destinations`, undefined, stranger)).statusCode).toBe(404)
      expect((await req('GET', '/api/scenes/not-a-uuid/dcl/destinations')).statusCode).toBe(404)
    })
  })

  describe('Multi-Scene Worlds', () => {
    it('saves an SDK layout before deployment, rejects secrets and resolves current scene IDs by base', async () => {
      const { scene } = await createScene(user)
      const other = await createUser()
      worlds.deployers.set(WORLD, { owner: user.wallet!, deployers: [] })
      const base = `/api/scenes/${scene.id}/dcl`
      const linked = await req('POST', base + '/linked-locations', { kind: 'world', world: WORLD })
      const link = base + '/linked-locations/' + linked.json().linkedLocation.id
      const route = link + '/multi-scene'
      const layout = { version: 1, world: WORLD, source: 'stage', scenes: [
        { id: 'stage', name: 'Stage', base: '0,0' }, { id: 'lodge', name: 'Lodge', base: '0,19' },
        { id: 'park', name: 'Park', base: '52,19' },
      ] }
      expect((await req('PUT', route, { layout }, other)).statusCode).toBe(404)
      for (const bad of [{ world: 'other.eth' }, { source: 'unknown' }, { token: 'forbidden' },
        { scenes: [layout.scenes[0], { ...layout.scenes[1], base: '0,0' }] },
        { scenes: [layout.scenes[0], { ...layout.scenes[1], speaker: 'private' }] }]) {
        expect((await req('PUT', route, { layout: { ...layout, ...bad } })).statusCode).toBe(400)
      }
      expect((await req('PUT', route, { layout })).json()).toEqual({ layout })
      expect((await req('GET', route)).json().verified).toBeNull()
      const entities = [liveEntity('bafyPark',['52,19']),liveEntity('bafyLodge',['0,19']),liveEntity('bafyStage',['0,0'])]
      worlds.entities.set(WORLD,entities)
      const blocked = await req('POST', '/api/dcl/destinations', { sceneId:scene.id, world: WORLD, mode:'sign', plot:{base:{x:0,y:0}, width:2, depth:2} })
      expect(blocked.statusCode).toBe(409)
      expect(blocked.json().error).toBe('multi_scene_world')
      const current = await req('GET', route)
      expect(current.json().verified.scenes.map((s: {sceneId:string})=>s.sceneId)).toEqual(['bafyStage','bafyLodge','bafyPark'])
      const listed = await req('GET', base + '/destinations')
      expect(listed.json().linkedLocations[0]).toMatchObject({worldLayout:layout,adoptable:false})
      worlds.entities.set(WORLD, [liveEntity('bafyNew',['52,19']),...entities.slice(1)])
      expect((await req('GET',route)).json().verified.scenes[2].sceneId).toBe('bafyNew')
      expect((await req('PUT',route,{layout:null})).json().layout).toBeNull()
      await req('DELETE',link)
      expect((await req('PUT',route,{layout})).statusCode).toBe(404)
    })
  })

  describe('POST / DELETE /api/scenes/:sceneId/dcl/linked-locations', () => {
    it('links a self-deployed World (empty or live) for owner or allowed deployer without creating a Virvi destination, and unlinks cleanly', async () => {
      const { scene } = await createScene(user)
      worlds.deployers.set('sdkworld.dcl.eth', { owner: user.wallet!, deployers: [] })

      // Works even before the first SDK deploy (empty World)
      const linked = await req('POST', `/api/scenes/${scene.id}/dcl/linked-locations`, { kind: 'world', world: 'sdkworld.dcl.eth' })
      expect(linked.statusCode).toBe(201)
      expect(linked.json().linkedLocation).toMatchObject({
        kind: 'world',
        worldName: 'sdkworld.dcl.eth',
        locationKey: 'world:sdkworld.dcl.eth',
        deploymentEntityId: null,
        adoptable: false,
      })

      const listed = await req('GET', `/api/scenes/${scene.id}/dcl/destinations`)
      expect(listed.statusCode).toBe(200)
      expect(listed.json().destinations).toEqual([])
      expect(listed.json().linkedLocations).toHaveLength(1)
      expect(listed.json().linkedLocations[0].worldName).toBe('sdkworld.dcl.eth')

      // Authorized deployer (not owner) can also link a World with a live SDK entity
      const DEPLOYER = '0x9999999999999999999999999999999999999999'
      const deployerUser = await createUser({ wallet: DEPLOYER })
      const { scene: deployerScene } = await createScene(deployerUser, 'Deployer Scene')
      worlds.deployers.set('team.dcl.eth', { owner: '0x7777777777777777777777777777777777777777', deployers: [DEPLOYER] })
      worlds.entities.set('team.dcl.eth', [liveEntity('sdk-live-1', ['0,0', '0,1'])])

      const linkedByDeployer = await req('POST', `/api/scenes/${deployerScene.id}/dcl/linked-locations`, { kind: 'world', world: 'team.dcl.eth' }, deployerUser)
      expect(linkedByDeployer.statusCode).toBe(201)
      expect(linkedByDeployer.json().linkedLocation).toMatchObject({
        worldName: 'team.dcl.eth',
        deploymentEntityId: 'sdk-live-1',
        adoptable: true,
      })

      // Unlinking removes it cleanly
      const setupId = linked.json().linkedLocation.id
      const del = await req('DELETE', `/api/scenes/${scene.id}/dcl/linked-locations/${setupId}`)
      expect(del.statusCode).toBe(200)
      expect(del.json().ok).toBe(true)
      const after = await req('GET', `/api/scenes/${scene.id}/dcl/destinations`)
      expect(after.json().linkedLocations).toEqual([])
    })

    it('rejects non-owners with 403 and refuses to silently steal another scene link unless replace=true by an authorized editor', async () => {
      const { scene: s1 } = await createScene(user, 'Scene One')
      const { scene: s2 } = await createScene(user, 'Scene Two')
      worlds.deployers.set('owned.dcl.eth', { owner: user.wallet!, deployers: [] })
      worlds.deployers.set('other.dcl.eth', { owner: '0x8888888888888888888888888888888888888888', deployers: [] })

      // Not owner or deployer -> 403
      const denied = await req('POST', `/api/scenes/${s1.id}/dcl/linked-locations`, { kind: 'world', world: 'other.dcl.eth' })
      expect(denied.statusCode).toBe(403)
      expect(denied.json().error).toBe('not_world_owner')

      // Link to s1
      expect((await req('POST', `/api/scenes/${s1.id}/dcl/linked-locations`, { kind: 'world', world: 'owned.dcl.eth' })).statusCode).toBe(201)

      // Linking to s2 without replace=true -> 409 with canReplace=true
      const conflict = await req('POST', `/api/scenes/${s2.id}/dcl/linked-locations`, { kind: 'world', world: 'owned.dcl.eth' })
      expect(conflict.statusCode).toBe(409)
      expect(conflict.json().error).toBe('world_in_use')
      expect(conflict.json().canReplace).toBe(true)

      // With replace=true -> moves link cleanly to s2
      const moved = await req('POST', `/api/scenes/${s2.id}/dcl/linked-locations`, { kind: 'world', world: 'owned.dcl.eth', replace: true })
      expect(moved.statusCode).toBe(201)
      expect((await req('GET', `/api/scenes/${s1.id}/dcl/destinations`)).json().linkedLocations).toEqual([])
      expect((await req('GET', `/api/scenes/${s2.id}/dcl/destinations`)).json().linkedLocations).toHaveLength(1)
    })

    it('links self-deployed Genesis City parcels when the caller controls them', async () => {
      const { scene } = await createScene(user)
      for (const p of ['10,-20', '10,-21']) {
        dir.rights.set(p, { owner: user.wallet!.toLowerCase(), operator: null, updateOperator: null, updateManagers: [], approvedForAll: [] })
      }

      const res = await req('POST', `/api/scenes/${scene.id}/dcl/linked-locations`, { kind: 'parcels', parcels: ['10,-20', '10,-21'], base: '10,-20' })
      expect(res.statusCode).toBe(201)
      expect(res.json().linkedLocation).toMatchObject({
        kind: 'parcels',
        locationKey: 'gc:10,-20',
        base: '10,-20',
        parcels: ['10,-20', '10,-21'],
      })

      const listed = await req('GET', `/api/scenes/${scene.id}/dcl/destinations`)
      expect(listed.json().linkedLocations).toHaveLength(1)
      expect(listed.json().linkedLocations[0].locationKey).toBe('gc:10,-20')
    })
  })

  describe('GET /api/scenes/:sceneId/dcl/publish-status', () => {
    it("works with the scene's own pass and is refused for another scene's", async () => {
      const { scene, preset } = await createScene(user)
      await createElement(preset.id, { type: 'model', name: 'Tree', properties: { modelSrc: `${CDN}/m/tree.glb` } })
      const { scene: other } = await createScene(user, 'Other')
      const pass = (sceneId: string) => ({ authorization: `Bearer ${tokenFor(user, { kind: 'scene', sceneId, locationId: null, orgId: null })}` })

      const none = await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}/dcl/publish-status`, headers: pass(scene.id) })
      expect(none.json()).toEqual({ destination: null })

      const dest = await insertDest(scene.id, { mode: 'sign' })
      const res = await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}/dcl/publish-status`, headers: pass(scene.id) })
      expect(res.statusCode).toBe(200)
      expect(res.json()).toEqual({
        destination: { id: dest.id, world: WORLD, mode: 'sign', status: 'ok', granted: false, pending: 1, publishUrl: `${cfg.webAppUrl}/publish/?d=${dest.id}` },
      })

      const foreign = await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}/dcl/publish-status`, headers: pass(other.id) })
      expect(foreign.statusCode).toBe(403)
      expect(foreign.json().error).toBe('scene_pass_not_allowed')

      // A pass for a scene the holder can't edit gets 404
      const stranger = await createUser()
      const strangerPass = { authorization: `Bearer ${tokenFor(stranger, { kind: 'scene', sceneId: scene.id, locationId: null, orgId: null })}` }
      expect((await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}/dcl/publish-status`, headers: strangerPass })).statusCode).toBe(404)
    })
  })

  describe('Genesis City parcels (GET /api/dcl/parcels & POST /api/dcl/destinations kind=parcels)', () => {
    const grantRights = (parcel: string, addr: string) =>
      dir.rights.set(parcel, { owner: addr.toLowerCase(), operator: null, updateOperator: null, updateManagers: [], approvedForAll: [] })

    it('checks parcel control, live scene presence, and existing Virvi connection', async () => {
      grantRights('10,-20', user.wallet!)
      grantRights('10,-21', user.wallet!)
      catalyst.entities.set('10,-20', [liveEntity('gc1', ['10,-20', '10,-21'])])

      const ok = await req('GET', '/api/dcl/parcels?parcels=10,-20;10,-21')
      expect(ok.statusCode).toBe(200)
      expect(ok.json()).toEqual({
        base: '10,-20',
        parcels: ['10,-20', '10,-21'],
        controlled: true,
        wallet: user.wallet,
        missing: null,
        hasScene: true,
        footprint: { base: '10,-20', parcels: ['10,-20', '10,-21'] },
        connectedScene: null,
      })

      const unowned = await req('GET', '/api/dcl/parcels?parcels=10,-20;11,-20')
      expect(unowned.statusCode).toBe(200)
      expect(unowned.json().controlled).toBe(false)
      expect(unowned.json().missing).toBe('11,-20')

      const bad = await req('GET', '/api/dcl/parcels?parcels=999,0')
      expect([bad.statusCode, bad.json().error]).toEqual([400, 'invalid_parcels'])
    })

    it('creates a Genesis City parcels destination and enforces ownership, mode, and overlap rules', async () => {
      const { scene } = await createScene(user, 'Gallery')
      const { scene: second } = await createScene(user, 'Second')
      grantRights('10,-20', user.wallet!)
      grantRights('10,-21', user.wallet!)

      // Rejects virvi mode upfront on Genesis City parcels
      const wrongMode = await req('POST', '/api/dcl/destinations', {
        sceneId: scene.id, kind: 'parcels', parcels: ['10,-20'], mode: 'virvi',
      })
      expect([wrongMode.statusCode, wrongMode.json().error]).toEqual([400, 'invalid_mode'])

      // Rejects parcels the caller's wallets don't control
      const notOwner = await req('POST', '/api/dcl/destinations', {
        sceneId: scene.id, kind: 'parcels', parcels: ['10,-20', '99,99'], mode: 'sign',
      })
      expect([notOwner.statusCode, notOwner.json().error]).toEqual([403, 'not_parcel_controller'])

      // Creates the parcels destination cleanly
      const created = await req('POST', '/api/dcl/destinations', {
        sceneId: scene.id, kind: 'parcels', parcels: ['10,-20', '10,-21'], base: '10,-20', mode: 'sign',
      })
      expect(created.statusCode).toBe(201)
      expect(created.json().destination).toMatchObject({
        sceneId: scene.id,
        kind: 'parcels',
        worldName: null,
        base: '10,-20',
        parcels: ['10,-20', '10,-21'],
        mode: 'sign',
        ownerWallet: user.wallet,
      })

      // Rejects overlapping parcels for another scene with 409 parcels_in_use
      const overlap = await req('POST', '/api/dcl/destinations', {
        sceneId: second.id, kind: 'parcels', parcels: ['10,-21'], mode: 'sign',
      })
      expect([overlap.statusCode, overlap.json().error]).toEqual([409, 'parcels_in_use'])
      expect(overlap.json().connectedScene).toMatchObject({ sceneId: scene.id, name: 'Gallery' })

      // Rejects caller without full scene access
      const stranger = await createUser({ wallet: Wallet.createRandom().address })
      grantRights('20,20', stranger.wallet!)
      const forbidden = await req('POST', '/api/dcl/destinations', {
        sceneId: scene.id, kind: 'parcels', parcels: ['20,20'], mode: 'sign',
      }, stranger)
      expect([forbidden.statusCode, forbidden.json().error]).toEqual([403, 'forbidden'])

      // Rejects API keys on DCL destination management / grant routes while leaving Assistant read routes available
      const destId = created.json().destination.id
      const apiHeaders = { authorization: `Bearer ${tokenFor(user, { viaApiKey: true })}` }
      for (const [method, url, payload] of [
        ['GET', '/api/dcl/names', undefined],
        ['GET', '/api/dcl/parcels?parcels=10,-20', undefined],
        ['POST', '/api/dcl/destinations', { sceneId: scene.id, kind: 'parcels', parcels: ['10,-20'], mode: 'sign' }],
        ['PATCH', `/api/dcl/destinations/${destId}`, { mode: 'sign' }],
        ['GET', `/api/dcl/destinations/${destId}/parcel-grant`, undefined],
        ['POST', `/api/dcl/destinations/${destId}/rebase`, undefined],
        ['DELETE', `/api/dcl/destinations/${destId}`, undefined],
      ] as const) {
        const res = await app.inject({ method, url, headers: apiHeaders, ...(payload ? { payload } : {}) })
        expect(res.statusCode, `${method} ${url}`).toBe(403)
        expect(res.json().error).toBe('api_key_not_allowed')
      }
      // Assistant read routes stay accessible to API keys
      const readDest = await app.inject({ method: 'GET', url: `/api/dcl/destinations/${destId}`, headers: apiHeaders })
      expect(readDest.statusCode).toBe(200)
    })
  })
})
