import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { unzipSync, zipSync } from 'fflate'
import { eq, inArray } from 'drizzle-orm'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { eventSceneLinks, events, sceneCodeVersions, sceneElementInstances, sceneElements, scenePresetSchedules, scenePresets, sceneRules, scenes } from '../src/db/schema.js'
import { EXPORT_FORMAT, EXPORT_VERSION } from '../src/services/export/account.js'
import { remapIds } from '../src/services/export/import.js'
import { resetDb } from './helpers/db.js'
import { createElement, createInstance, createScene, createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

/** LIV-249: a Virvi export imported into a self-hosted server, as the signed-in account's own. */
describe('account import', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  const cfg = config as { mode: string }
  const savedMode = cfg.mode
  beforeEach(async () => { await resetDb(); cfg.mode = 'single'; app = await testApp() })
  afterEach(async () => { cfg.mode = savedMode; await app.close() })

  const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })
  const exportOf = async (u: TestUser) => new Uint8Array((await app.inject({ method: 'GET', url: '/api/me/export.zip', headers: as(u) })).rawPayload)
  const importAs = (u: TestUser, zip: Uint8Array) =>
    app.inject({ method: 'POST', url: '/api/me/import', headers: { ...as(u), 'content-type': 'application/zip' }, payload: Buffer.from(zip) })
  const T0 = new Date('2026-12-05T19:00:00Z')

  /** A scene with a rule naming its items, a copy with a child copy, a schedule tied to an event, and code. */
  async function source() {
    const from = await createUser({ name: 'From' })
    const { scene, preset } = await createScene(from, 'Gallery')
    const [second] = await db.insert(scenePresets).values({ sceneId: scene.id, name: 'Night' }).returning()
    const lamp = await createElement(preset.id, { type: 'image', name: 'Lamp' })
    const sw = await createElement(preset.id, { type: 'image', name: 'Switch' })
    const parent = await createInstance(lamp.id)
    await db.insert(sceneElementInstances).values({ elementId: lamp.id, parentInstanceId: parent.id })
    await createInstance(sw.id)
    await db.insert(sceneRules).values({ presetId: preset.id, name: 'Light', trigger: { type: 'click', elementId: sw.id }, actions: [{ type: 'toggle', elementId: lamp.id }, { type: 'preset', presetId: second.id }] })
    const [ev] = await db.insert(events).values({ ownerId: from.id, name: 'Opening', startTime: T0, endTime: new Date(T0.getTime() + 7200_000), timezone: 'Europe/London' }).returning()
    await db.insert(eventSceneLinks).values({ eventId: ev.id, sceneId: scene.id })
    await db.insert(scenePresetSchedules).values({ sceneId: scene.id, presetId: second.id, recurrence: 'once', startDate: '2026-12-05', startTime: '19:00', durationMinutes: 60, timezone: 'Europe/London', eventId: ev.id })
    await db.insert(sceneCodeVersions).values({ sceneId: scene.id, version: 1, files: { 'scene.ts': 'export {}' }, buildStatus: 'ok', bundleKey: 'k' })
    return { from, scene, preset, second, lamp, sw, ev }
  }

  it('brings scenes and events back as the importer\'s own, with new ids that still point at each other', async () => {
    const s = await source()
    const to = await createUser({ name: 'To' })
    const res = await importAs(to, await exportOf(s.from))
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ scenes: 1, events: 1, elements: 2 })

    const [mine] = await db.select().from(scenes).where(eq(scenes.ownerId, to.id))
    expect(mine).toMatchObject({ name: 'Gallery' })
    expect(mine.id).not.toBe(s.scene.id)
    const presets = await db.select().from(scenePresets).where(eq(scenePresets.sceneId, mine.id))
    expect(presets.map((p) => p.name).sort()).toEqual(['Default', 'Night'])
    const night = presets.find((p) => p.name === 'Night')!
    expect(mine.activePresetId).toBe(presets.find((p) => p.name === 'Default')!.id)
    const els = await db.select().from(sceneElements).where(inArray(sceneElements.presetId, presets.map((p) => p.id)))
    const lamp = els.find((e) => e.name === 'Lamp')!
    const sw = els.find((e) => e.name === 'Switch')!
    const [rule] = await db.select().from(sceneRules).where(inArray(sceneRules.presetId, presets.map((p) => p.id)))
    expect(rule.trigger).toEqual({ type: 'click', elementId: sw.id })
    expect(rule.actions).toEqual([{ type: 'toggle', elementId: lamp.id }, { type: 'preset', presetId: night.id }])
    const copies = await db.select().from(sceneElementInstances).where(eq(sceneElementInstances.elementId, lamp.id))
    expect(copies).toHaveLength(2)
    expect(copies.find((c) => c.parentInstanceId)!.parentInstanceId).toBe(copies.find((c) => !c.parentInstanceId)!.id)

    const [ev] = await db.select().from(events).where(eq(events.ownerId, to.id))
    expect(ev).toMatchObject({ name: 'Opening', timezone: 'Europe/London', startTime: T0 })
    expect(await db.select().from(eventSceneLinks).where(eq(eventSceneLinks.eventId, ev.id))).toEqual([{ eventId: ev.id, sceneId: mine.id }])
    const [sched] = await db.select().from(scenePresetSchedules).where(eq(scenePresetSchedules.sceneId, mine.id))
    expect(sched).toMatchObject({ presetId: night.id, eventId: ev.id, createdBy: to.id })
    const [code] = await db.select().from(sceneCodeVersions).where(eq(sceneCodeVersions.sceneId, mine.id))
    expect(code).toMatchObject({ version: 1, files: { 'scene.ts': 'export {}' }, buildStatus: 'unavailable', bundleKey: null })

    // The original is untouched, and the same file imports again as fresh copies
    expect((await db.select().from(scenes).where(eq(scenes.ownerId, s.from.id)))).toHaveLength(1)
    expect((await importAs(to, await exportOf(s.from))).statusCode).toBe(200)
    expect(await db.select().from(scenes).where(eq(scenes.ownerId, to.id))).toHaveLength(2)
  })

  it('refuses a changed file, and imports nothing', async () => {
    const s = await source()
    const to = await createUser()
    const files = unzipSync(await exportOf(s.from))
    const path = `scenes/${s.scene.id}/scene.json`
    files[path] = new TextEncoder().encode(new TextDecoder().decode(files[path]).replace('Gallery', 'Hacked'))
    const res = await importAs(to, zipSync(files))
    expect(res.statusCode).toBe(400)
    expect(res.json()).toMatchObject({ error: 'damaged', message: expect.stringContaining(path) })
    expect(await db.select().from(scenes).where(eq(scenes.ownerId, to.id))).toHaveLength(0)
  })

  it("never takes an owner or anything else Virvi decides from the file, and a bad row imports nothing", async () => {
    const s = await source()
    const to = await createUser()
    const files = unzipSync(await exportOf(s.from))
    const path = `scenes/${s.scene.id}/scene.json`
    const doc = JSON.parse(new TextDecoder().decode(files[path]))
    doc.scene.ownerId = s.from.id
    doc.scene.deletedAt = '2026-01-01T00:00:00Z'
    const rewrite = (d: unknown) => {
      files[path] = new TextEncoder().encode(JSON.stringify(d))
      const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']))
      for (const f of manifest.files) if (f.path === path) { f.bytes = files[path].byteLength; f.sha256 = createHash('sha256').update(files[path]).digest('hex') }
      files['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest))
    }
    rewrite(doc)
    expect((await importAs(to, zipSync(files))).statusCode).toBe(200)
    const [mine] = await db.select().from(scenes).where(eq(scenes.ownerId, to.id))
    expect(mine.deletedAt).toBeNull()
    expect(await db.select().from(scenes).where(eq(scenes.ownerId, s.from.id))).toHaveLength(1)

    // An item of a type Virvi doesn't have: the database refuses it, and the whole import with it
    doc.presets[0].elements[0].type = 'not-a-type'
    rewrite(doc)
    const before = (await db.select().from(scenes)).length
    const res = await importAs(to, zipSync(files))
    expect(res.statusCode).toBe(400)
    expect((await db.select().from(scenes)).length).toBe(before)
  })

  it('is for self-hosted servers and a signed-in person', async () => {
    const s = await source()
    const zip = await exportOf(s.from)
    expect((await app.inject({ method: 'POST', url: '/api/me/import', headers: { 'content-type': 'application/zip' }, payload: Buffer.from(zip) })).statusCode).toBe(401)
    cfg.mode = 'cloud'
    expect((await importAs(s.from, zip)).statusCode).toBe(404)
  })

  it("isn't fooled by something that isn't an export", async () => {
    const to = await createUser()
    expect((await importAs(to, new TextEncoder().encode('hello'))).json().error).toBe('not_zip')
    expect((await importAs(to, zipSync({ 'a.txt': new Uint8Array([1]) }))).json().error).toBe('not_export')
  })

  it('swaps ids wherever they appear, keys included', () => {
    const ids = new Map([['a', 'A'], ['b', 'B']])
    expect(remapIds({ x: 'a', y: ['b', 'c'], b: { z: 1 } }, ids)).toEqual({ x: 'A', y: ['B', 'c'], B: { z: 1 } })
  })

  it('refuses prototype keys in manifest.files and unsafe scene code paths, and drops unsafe thumbnailUrl schemes', async () => {
    const s = await source()
    const to = await createUser()

    // Prototype key in manifest.files returns 400 damaged rather than crashing on Object.prototype.toString
    const protoZip = zipSync({
      'manifest.json': new TextEncoder().encode(JSON.stringify({ format: EXPORT_FORMAT, version: EXPORT_VERSION, files: [{ path: 'toString', bytes: 1, sha256: '0'.repeat(64) }] })),
    })
    const protoRes = await importAs(to, protoZip)
    expect(protoRes.statusCode).toBe(400)
    expect(protoRes.json().error).toBe('damaged')

    // Traversal filename in doc.code.files is refused atomically
    const files = unzipSync(await exportOf(s.from))
    const path = `scenes/${s.scene.id}/scene.json`
    const doc = JSON.parse(new TextDecoder().decode(files[path]))
    const rewrite = (d: unknown) => {
      files[path] = new TextEncoder().encode(JSON.stringify(d))
      const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']))
      for (const f of manifest.files) if (f.path === path) { f.bytes = files[path].byteLength; f.sha256 = createHash('sha256').update(files[path]).digest('hex') }
      files['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest))
    }
    doc.code = [{ version: 1, files: { 'scene.ts': 'export {}', '../../package.json': '{}' }, message: 'bad' }]
    rewrite(doc)
    const badCodeRes = await importAs(to, zipSync(files))
    expect(badCodeRes.statusCode).toBe(400)
    expect(badCodeRes.json().error).toBe('damaged')
    expect(await db.select().from(scenes).where(eq(scenes.ownerId, to.id))).toHaveLength(0)

    // Unsafe thumbnailUrl scheme is dropped rather than stored
    doc.code = [{ version: 1, files: { 'scene.ts': 'export {}' }, message: 'ok' }]
    doc.scene.thumbnailUrl = 'javascript:alert(1)'
    rewrite(doc)
    const okRes = await importAs(to, zipSync(files))
    expect(okRes.statusCode).toBe(200)
    const [imported] = await db.select().from(scenes).where(eq(scenes.ownerId, to.id))
    expect(imported.thumbnailUrl).toBeNull()
  })
})
