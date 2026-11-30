import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { Authenticator } from '@dcl/crypto'
import { createUnsafeIdentity } from '@dcl/crypto/dist/crypto.js'
import { Wallet } from 'ethers'
import { eq } from 'drizzle-orm'
import { unzipSync } from 'fflate'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { analyticsScenes, dclWorldDestinations, sceneCollaborators, sceneDeployments } from '../src/db/schema.js'
import { memoryPrivateStore, setImportStore, type PrivateStore } from '../src/storage/private-store.js'
import { dclHash, type ContentRef } from '../src/services/dcl/entity.js'
import { setWorldsClient, type LiveEntity } from '../src/services/dcl/worlds-client.js'
import { keepDeployedFiles } from '../src/services/dcl/deployed-files.js'
import { prepareSignedDeploy, startVirviDeploy, submitSignedDeploy, whenFilesKept, whenSettled } from '../src/services/dcl/world-deployer.js'
import { resetDb } from './helpers/db.js'
import { createElement, createScene, createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'
import { FakeWorldsClient } from './helpers/fake-worlds.js'
import { FakeCatalystClient } from './helpers/fake-catalyst.js'
import { setCatalystClient } from '../src/services/dcl/catalyst-client.js'

const CDN = 'https://cdn.virvi.test'
const WORLD = 'cafe.dcl.eth'
const enc = (s: string) => new TextEncoder().encode(s)
const dec = (b: Uint8Array) => new TextDecoder().decode(b)
type Identity = ReturnType<typeof createUnsafeIdentity>

async function ownerChain(wallet: Identity, payload: string) {
  const identity = await Authenticator.initializeAuthChain(
    wallet.address, createUnsafeIdentity(), 10, async (m) => Authenticator.createSignature(wallet, m),
  )
  return Authenticator.signPayload(identity, payload)
}

const cfg = config as { cdnUrl: string | null; virviDclDeployKey: string | null }
const saved = { cdnUrl: cfg.cdnUrl, key: cfg.virviDclDeployKey }
const fetcher = vi.fn(async (url: string) => enc(`bytes of ${url}`))
let fake: FakeWorldsClient
let store: ReturnType<typeof memoryPrivateStore>
let app: Awaited<ReturnType<typeof testApp>>

beforeEach(async () => {
  await resetDb()
  cfg.cdnUrl = CDN
  cfg.virviDclDeployKey = Wallet.createRandom().privateKey
  fake = new FakeWorldsClient()
  setWorldsClient(fake)
  store = memoryPrivateStore()
  setImportStore(store)
  fetcher.mockClear()
  app = await testApp()
})
afterEach(async () => {
  cfg.cdnUrl = saved.cdnUrl
  cfg.virviDclDeployKey = saved.key
  setWorldsClient(null)
  setCatalystClient(null)
  setImportStore(null)
  vi.restoreAllMocks()
  await app.close()
})

async function setup(opts: { mode?: 'virvi' | 'sign'; models?: string[] } = {}) {
  const owner = createUnsafeIdentity()
  const user = await createUser({ wallet: owner.address })
  const { scene, preset } = await createScene(user, 'Cafe')
  for (const m of opts.models ?? ['a']) {
    await createElement(preset.id, { type: 'model', name: m, properties: { modelSrc: `${CDN}/m/${m}.glb` } })
  }
  const mode = opts.mode ?? 'virvi'
  const [dest] = await db.insert(dclWorldDestinations).values({
    sceneId: scene.id, ownerUserId: user.id, ownerWallet: owner.address.toLowerCase(), worldName: WORLD,
    base: '0,0', parcels: ['0,0', '1,0'], mode, grantedAt: mode === 'virvi' ? new Date() : null,
  }).returning()
  return { owner, user, scene, preset, dest }
}

const depRow = async (id: string) => (await db.query.sceneDeployments.findFirst({ where: eq(sceneDeployments.id, id) }))!
const entityOf = (i = fake.deployed.length - 1) => {
  const d = fake.deployed[i]
  return JSON.parse(dec(d.files.get(d.entityId)!)) as { pointers: string[]; content: ContentRef[]; metadata: any }
}
function goLive(i = fake.deployed.length - 1) {
  const d = fake.deployed[i]
  const e = entityOf(i)
  const live: LiveEntity = { id: d.entityId, pointers: e.pointers, content: e.content, metadata: e.metadata }
  fake.entities.set(WORLD, [live])
  return live
}
/** The entity the World's location is linked to (linkWorldLocation ran). */
const linkedEntity = async () => (await db.query.analyticsScenes.findFirst({ where: eq(analyticsScenes.locationKey, `world:${WORLD}`) }))?.activeEntityId ?? null
const byFile = (c: ContentRef[]) => [...c].sort((a, b) => a.file.localeCompare(b.file))

/** Every file of the entity, path to bytes, from what was uploaded across deploys. */
function bytesOf(content: ContentRef[]): Record<string, string> {
  const all = new Map<string, Uint8Array>()
  for (const d of fake.deployed) for (const [h, b] of d.files) all.set(h, b)
  return Object.fromEntries(content.map((c) => [c.file, dec(all.get(c.hash)!)]))
}

async function deployA(dest: { id: string }, user: TestUser) {
  const dep = await startVirviDeploy(dest.id, user.id, { fetch: fetcher })
  await whenSettled(dep.id)
  await whenFilesKept(dep.id)
  return depRow(dep.id)
}

const download = (id: string, u: TestUser) => app.inject({ method: 'GET', url: `/api/deploy/${id}/files.zip`, headers: { authorization: `Bearer ${tokenFor(u)}` } })
const unzipped = (body: Buffer) => Object.fromEntries(Object.entries(unzipSync(new Uint8Array(body))).map(([k, v]) => [k, dec(v)]))

describe('keeping what went live', () => {
  it('a Virvi-signed deploy keeps its files and lists its content', async () => {
    const { user, preset, dest } = await setup()
    const first = await deployA(dest, user)
    expect(first.status).toBe('deployed')
    const entity = entityOf()
    expect(byFile((first.assetBundle as { content: ContentRef[] }).content)).toEqual(byFile(entity.content))
    const hashes = [...new Set(entity.content.map((c) => c.hash))].sort()
    expect(store.keys()).toEqual(hashes.map((h) => `deployed/${h}`).sort())
    for (const h of hashes) expect(dec((await store.get(`deployed/${h}`))!.body)).toBe(dec(fake.deployed[0].files.get(h)!))
    // The entity file itself is not one of the scene's files
    expect(store.keys()).not.toContain(`deployed/${fake.deployed[0].entityId}`)

    // A redeploy uploads only what's new; its content still lists every file, and nothing already kept is written again
    goLive()
    await createElement(preset.id, { type: 'model', name: 'b', properties: { modelSrc: `${CDN}/m/b.glb` } })
    const put = vi.spyOn(store, 'put')
    const second = await deployA(dest, user)
    expect(second.status).toBe('deployed')
    const sent = fake.deployed[1]
    const content = (second.assetBundle as { content: ContentRef[] }).content
    expect(byFile(content)).toEqual(byFile(entityOf().content))
    expect(content.some((c) => !sent.files.has(c.hash))).toBe(true) // some files were already live
    const written = put.mock.calls.map(([k]) => k).sort()
    expect(written).toEqual([...new Set(content.map((c) => c.hash))].filter((h) => sent.files.has(h) && !hashes.includes(h)).map((h) => `deployed/${h}`).sort())
    expect(written.length).toBeGreaterThan(0)
  })

  it('an owner-signed deploy keeps its files and lists its content too', async () => {
    const { owner, user, dest } = await setup({ mode: 'sign' })
    const { deployment, payload } = await prepareSignedDeploy(dest.id, user.id, { fetch: fetcher })
    const done = await submitSignedDeploy(deployment.id, await ownerChain(owner, payload), { fetch: fetcher })
    expect(done.status).toBe('deployed')
    await whenFilesKept(deployment.id)
    const entity = entityOf()
    expect(byFile((done.assetBundle as { content: ContentRef[] }).content)).toEqual(byFile(entity.content))
    expect(store.keys()).toEqual([...new Set(entity.content.map((c) => c.hash))].map((h) => `deployed/${h}`).sort())
  })

  it("a storage error after the World accepted the deploy is logged and the deploy stays deployed", async () => {
    const broken: PrivateStore = { ...memoryPrivateStore(), put: async () => { throw new Error('bucket down') } }
    setImportStore(broken)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})

    const a = await setup()
    const row = await deployA(a.dest, a.user)
    expect(row.status).toBe('deployed')
    expect(row.catalystEntityId).toBe(fake.deployed[0].entityId)
    expect((row.assetBundle as { content: ContentRef[] }).content.length).toBeGreaterThan(0)
    expect((await db.query.dclWorldDestinations.findFirst({ where: eq(dclWorldDestinations.id, a.dest.id) }))!.status).toBe('ok')
    expect(await linkedEntity()).toBe(row.catalystEntityId)

    await db.delete(dclWorldDestinations)
    fake.entities.clear()
    const b = await setup({ mode: 'sign' })
    const { deployment, payload } = await prepareSignedDeploy(b.dest.id, b.user.id, { fetch: fetcher })
    const done = await submitSignedDeploy(deployment.id, await ownerChain(b.owner, payload), { fetch: fetcher })
    expect(done.status).toBe('deployed')
    await whenFilesKept(deployment.id)
    expect(await linkedEntity()).toBe(done.catalystEntityId)

    const logged = errors.mock.calls.filter((c) => String(c[0]).includes('keep'))
    expect(logged.length).toBe(2)
    for (const c of logged) expect(c.join(' ')).toContain('bucket down')
  })

  it('a keep that hangs never holds up the deploy: the location is linked and the signature response returns', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const slow = memoryPrivateStore()
    setImportStore({ ...slow, put: async (...args) => { await gate; return slow.put(...args) } })
    const within = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error('waited on the bucket')), 3000))])

    const a = await setup()
    const dep = await startVirviDeploy(a.dest.id, a.user.id, { fetch: fetcher })
    await within(whenSettled(dep.id))
    const row = await depRow(dep.id)
    expect(row.status).toBe('deployed')
    expect(await linkedEntity()).toBe(row.catalystEntityId)

    await db.delete(dclWorldDestinations)
    fake.entities.clear()
    const b = await setup({ mode: 'sign' })
    const { deployment, payload } = await prepareSignedDeploy(b.dest.id, b.user.id, { fetch: fetcher })
    const done = await within(submitSignedDeploy(deployment.id, await ownerChain(b.owner, payload), { fetch: fetcher }))
    expect(done.status).toBe('deployed')
    expect(await linkedEntity()).toBe(done.catalystEntityId)

    // Once the bucket answers, the files are kept after all
    release()
    await whenFilesKept(dep.id)
    await whenFilesKept(deployment.id)
    expect(slow.keys().length).toBeGreaterThan(0)
  })

  it('keepDeployedFiles stores only the hashes it has bytes for, once each', async () => {
    const one = enc('one'), two = enc('two')
    const [h1, h2] = [await dclHash(one), await dclHash(two)]
    await keepDeployedFiles(
      [{ file: 'a.txt', hash: h1 }, { file: 'copy/a.txt', hash: h1 }, { file: 'b.txt', hash: h2 }, { file: 'gone.txt', hash: 'bafkreigone' }],
      new Map([[h1, one], [h2, two]]),
    )
    expect(store.keys()).toEqual([`deployed/${h1}`, `deployed/${h2}`].sort())
    const put = vi.spyOn(store, 'put')
    await keepDeployedFiles([{ file: 'a.txt', hash: h1 }], new Map([[h1, one]]))
    expect(put).not.toHaveBeenCalled()
  })
})

describe('GET /api/deploy/:id/files.zip', () => {
  async function deployedOnce() {
    const s = await setup()
    const row = await deployA(s.dest, s.user)
    await db.update(sceneDeployments).set({ deployedAt: new Date('2026-03-04T05:06:59Z') }).where(eq(sceneDeployments.id, row.id))
    return { ...s, row }
  }

  it('the download zips exactly the deployed files under their paths', async () => {
    const { user, row } = await deployedOnce()
    const res = await download(row.id, user)
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('application/zip')
    expect(res.headers['content-disposition']).toBe(`attachment; filename="${WORLD}-20260304-0506.zip"`)
    const content = (row.assetBundle as { content: ContentRef[] }).content
    expect(unzipped(res.rawPayload)).toEqual(bytesOf(content))
  })

  it('files no longer stored come from the Worlds server', async () => {
    const { user, row } = await deployedOnce()
    const content = (row.assetBundle as { content: ContentRef[] }).content
    const sent = fake.deployed[0]
    // Half the files were never kept here; the Worlds server has them
    for (const [i, c] of content.entries()) {
      if (i % 2 === 0) { await store.deletePrefix(`deployed/${c.hash}`); fake.contents.set(c.hash, sent.files.get(c.hash)!) }
    }
    const res = await download(row.id, user)
    expect(res.statusCode).toBe(200)
    expect(unzipped(res.rawPayload)).toEqual(bytesOf(content))
  })

  it('a parcels deployment reads its missing files and live content from the catalyst, not the Worlds server', async () => {
    const { user, row } = await deployedOnce()
    const catalyst = new FakeCatalystClient()
    setCatalystClient(catalyst)
    const content = (row.assetBundle as { content: ContentRef[] }).content
    const sent = fake.deployed[0]
    const parcels = ['10,20']
    const { content: _c, ...older } = row.assetBundle as Record<string, unknown>
    await db.update(sceneDeployments).set({ target: { parcels }, assetBundle: older }).where(eq(sceneDeployments.id, row.id))
    await store.deletePrefix('deployed/')
    for (const [h, b] of sent.files) catalyst.contents.set(h, b)
    const live = { id: row.catalystEntityId!, pointers: parcels, content, metadata: { scene: { base: '10,20', parcels } } } as unknown as LiveEntity
    catalyst.entities.set('10,20', [live])
    // The Worlds fake holds nothing: any read there would be files_gone or world_unreachable
    fake.down = true

    const res = await download(row.id, user)
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-disposition']).toContain('genesis-city-10-20')
    expect(unzipped(res.rawPayload)).toEqual(bytesOf(content))
  })

  it('bytes from the Worlds server that do not match their hash never make a whole zip', async () => {
    const { user, row } = await deployedOnce()
    const all = (row.assetBundle as { content: ContentRef[] }).content
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // The first file fails before anything is sent: a plain 500
    await store.deletePrefix(`deployed/${all[0].hash}`)
    fake.contents.set(all[0].hash, enc('tampered'))
    expect((await download(row.id, user)).statusCode).toBe(500)
    // A later one fails after the zip has started: the response is cut off, never completed
    await store.put(`deployed/${all[0].hash}`, Buffer.from(fake.deployed[0].files.get(all[0].hash)!), 'application/octet-stream')
    const last = all[all.length - 1]
    await store.deletePrefix(`deployed/${last.hash}`)
    fake.contents.set(last.hash, enc('tampered'))
    await expect(download(row.id, user)).rejects.toThrow('response destroyed before completion')
  })

  it('CIDv0 files from the Worlds server are streamed as they are; v1 files are still checked', async () => {
    const { user, row } = await deployedOnce()
    const legacy = enc('legacy bytes')
    const v0 = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG'
    fake.contents.set(v0, legacy)
    const content = [...(row.assetBundle as { content: ContentRef[] }).content, { file: 'old/legacy.txt', hash: v0 }]
    await db.update(sceneDeployments).set({ assetBundle: { ...(row.assetBundle as object), content } }).where(eq(sceneDeployments.id, row.id))
    const res = await download(row.id, user)
    expect(res.statusCode).toBe(200)
    expect(unzipped(res.rawPayload)['old/legacy.txt']).toBe('legacy bytes')
  })

  it('a file gone everywhere is files_gone', async () => {
    const { user, row } = await deployedOnce()
    const c = (row.assetBundle as { content: ContentRef[] }).content[0]
    await store.deletePrefix(`deployed/${c.hash}`)
    const res = await download(row.id, user)
    expect(res.statusCode).toBe(409)
    expect(res.json()).toMatchObject({ error: 'files_gone', message: "Some of this deploy's files are no longer stored anywhere, so it can't be downloaded." })
  })

  it("an older deployment without content uses the live entity's content when it is still live, else files_gone", async () => {
    const { user, row } = await deployedOnce()
    const live = goLive()
    for (const [h, b] of fake.deployed[0].files) fake.contents.set(h, b)
    await store.deletePrefix('deployed/')
    const { content: _c, ...older } = row.assetBundle as Record<string, unknown>
    await db.update(sceneDeployments).set({ assetBundle: older }).where(eq(sceneDeployments.id, row.id))

    const res = await download(row.id, user)
    expect(res.statusCode).toBe(200)
    expect(unzipped(res.rawPayload)).toEqual(bytesOf(live.content))

    fake.entities.set(WORLD, [{ ...live, id: 'bafkreisomethingelse' }])
    const gone = await download(row.id, user)
    expect(gone.statusCode).toBe(409)
    expect(gone.json().error).toBe('files_gone')
  })

  it('a content list that cannot be zipped safely is files_unsafe, before anything is sent', async () => {
    const { user, row } = await deployedOnce()
    const ok = enc('fine')
    const hOk = await dclHash(ok)
    await keepDeployedFiles([{ file: 'ok.txt', hash: hOk }], new Map([[hOk, ok]]))
    const unsafe: ContentRef[][] = [
      [{ file: '../../etc/evil.txt', hash: hOk }],
      [{ file: '/abs/evil.txt', hash: hOk }],
      [{ file: 'C:\\evil.txt', hash: hOk }],
      [{ file: 'a\\..\\..\\evil.txt', hash: hOk }],
      [{ file: '', hash: hOk }],
      [{ file: 'odd-hash.txt', hash: '../imports/x/source.zip' }],
      [{ file: 'Models/Tree.glb', hash: hOk }, { file: 'models/tree.glb', hash: hOk }],
      [{ file: 'dir/a.txt', hash: hOk }, { file: './dir/./a.txt', hash: hOk }],
    ]
    for (const bad of unsafe) {
      const content = [{ file: 'ok.txt', hash: hOk }, ...bad]
      await db.update(sceneDeployments).set({ assetBundle: { ...(row.assetBundle as object), content } }).where(eq(sceneDeployments.id, row.id))
      const res = await download(row.id, user)
      expect(res.statusCode, JSON.stringify(bad)).toBe(409)
      expect(res.json()).toEqual({ error: 'files_unsafe', message: "Some of this deploy's file names can't be put in a zip safely, so it can't be downloaded." })
    }
    // Normalised safe paths are fine
    const content = [{ file: 'ok.txt', hash: hOk }, { file: './dir/./nested.txt', hash: hOk }]
    await db.update(sceneDeployments).set({ assetBundle: { ...(row.assetBundle as object), content } }).where(eq(sceneDeployments.id, row.id))
    const res = await download(row.id, user)
    expect(res.statusCode).toBe(200)
    expect(unzipped(res.rawPayload)).toEqual({ 'ok.txt': 'fine', 'dir/nested.txt': 'fine' })
  })

  it('only people who can read the deployment can download it', async () => {
    const { user, scene, row } = await deployedOnce()
    const stranger = await createUser()
    const editor = await createUser()
    const viewer = await createUser()
    await db.insert(sceneCollaborators).values([
      { sceneId: scene.id, userId: editor.id, role: 'editor' },
      { sceneId: scene.id, userId: viewer.id, role: 'viewer' },
    ])
    expect((await download(row.id, user)).statusCode).toBe(200)
    expect((await download(row.id, editor)).statusCode).toBe(200)
    expect((await download(row.id, stranger)).statusCode).toBe(404)
    expect((await download(row.id, viewer)).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: `/api/deploy/${row.id}/files.zip` })).statusCode).toBe(401)
    expect((await download('not-a-uuid', user)).statusCode).toBe(404)
  })

  it('a deployment that never went live has nothing to download', async () => {
    const { user, row } = await deployedOnce()
    await db.update(sceneDeployments).set({ status: 'failed' }).where(eq(sceneDeployments.id, row.id))
    const res = await download(row.id, user)
    expect(res.statusCode).toBe(409)
    expect(res.json().error).toBe('not_deployed')
  })
})

describe('scene code (LIV-256)', () => {
  it('deploys the chosen version as bin/index.js, by Virvi and by the owner signing; none puts the runtime back', async () => {
    const { owner, user, scene, dest } = await setup()
    const { sceneCodeVersions, scenes } = await import('../src/db/schema.js')
    await store.put(`scene-code/${scene.id}/1.js`, Buffer.from('scene code v1'), 'application/javascript')
    await db.insert(sceneCodeVersions).values({ sceneId: scene.id, version: 1, files: { 'scene.ts': 'x' }, buildStatus: 'ok', bundleKey: `scene-code/${scene.id}/1.js`, bundleBytes: 13 })
    await db.update(scenes).set({ codeVersion: 1 }).where(eq(scenes.id, scene.id))

    const first = await deployA(dest, user)
    expect(first.status).toBe('deployed')
    expect(entityOf().metadata.virvi.code).toBe(1)
    expect(bytesOf(entityOf().content)['bin/index.js']).toBe('scene code v1')
    goLive()

    // Roll back to Virvi's plain runtime
    await db.update(scenes).set({ codeVersion: null }).where(eq(scenes.id, scene.id))
    await deployA(dest, user)
    expect(entityOf().metadata.virvi.code).toBeUndefined()
    expect(bytesOf(entityOf().content)['bin/index.js']).not.toBe('scene code v1')
    goLive()

    // The owner signs: the bundle comes from the store when the deploy is rebuilt for their signature
    await db.update(dclWorldDestinations).set({ mode: 'sign', grantedAt: null }).where(eq(dclWorldDestinations.id, dest.id))
    await db.update(scenes).set({ codeVersion: 1 }).where(eq(scenes.id, scene.id))
    const { deployment, payload } = await prepareSignedDeploy(dest.id, user.id, { fetch: fetcher })
    const done = await submitSignedDeploy(deployment.id, await ownerChain(owner, payload), { fetch: fetcher })
    expect(done.status).toBe('deployed')
    expect(entityOf().metadata.virvi.code).toBe(1)
    expect(bytesOf(entityOf().content)['bin/index.js']).toBe('scene code v1')
  })

  it("refuses to deploy when the chosen version's bundle is gone, rather than quietly dropping the code", async () => {
    const { user, scene, dest } = await setup({ mode: 'sign' })
    const { sceneCodeVersions, scenes } = await import('../src/db/schema.js')
    await db.insert(sceneCodeVersions).values({ sceneId: scene.id, version: 1, files: { 'scene.ts': 'x' }, buildStatus: 'ok', bundleKey: 'scene-code/missing.js', bundleBytes: 13 })
    await db.update(scenes).set({ codeVersion: 1 }).where(eq(scenes.id, scene.id))
    await expect(prepareSignedDeploy(dest.id, user.id, { fetch: fetcher })).rejects.toMatchObject({ code: 'code_missing' })
  })
})
