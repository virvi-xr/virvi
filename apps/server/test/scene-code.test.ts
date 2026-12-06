import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { fileURLToPath } from 'node:url'
import { buildDir, buildScene, parseBuildOutput } from '../src/scene-code/build.js'
import { changeSummary, checkFiles, importsOf, STARTER_FILES } from '../src/scene-code/files.js'
import { resetDb } from './helpers/db.js'
import { fakeBox, stopFakeBox } from './helpers/fake-box.js'
import { db } from '../src/db/connection.js'
import { sceneCodeVersions } from '../src/db/schema.js'
import { strToU8, zipSync } from 'fflate'
import { finishFailed, finishOk, MAX_BUNDLE_BYTES, sourceZip, sweepCodeBuilds } from '../src/scene-code/remote-build.js'
import { createScene, createUser, testApp, tokenFor } from './helpers/factories.js'

/** LIV-256: a scene's own code: checks, the build, versions. */
const RUNTIME_DIR = fileURLToPath(new URL('../../../dcl-runtime/', import.meta.url))

describe('scene code files', () => {
  it('finds every import, and allows only the SDK, Virvi and its own files', () => {
    expect(importsOf(`import { engine } from '@dcl/sdk/ecs'\nimport type { Virvi } from '@virvixr/dcl'\nimport x from "./util"\nexport { y } from './more'\nconst fs = require('fs')`))
      .toEqual(['@dcl/sdk/ecs', '@virvixr/dcl', './util', './more', 'fs'])
    expect(checkFiles(STARTER_FILES)).toEqual([])
    const bad = checkFiles({ 'scene.ts': `import fs from 'fs'\nimport a from './nope'\nimport('x')`, '../evil.ts': 'x' })
    expect(bad.map((p) => p.message)).toEqual(expect.arrayContaining([
      expect.stringMatching(/"fs" can't be used/), expect.stringMatching(/"\.\/nope" isn't one of the scene's files/),
      expect.stringMatching(/import\(\)/), expect.stringMatching(/File names are/),
    ]))
    expect(checkFiles({ 'util.ts': '' })[0].message).toMatch(/scene\.ts is missing/)
    expect(checkFiles({ 'scene.ts': 'x'.repeat(100_001) })[0].message).toMatch(/over 100 KB/)
  })
  it('summarises changes per file', () => {
    expect(changeSummary({ 'scene.ts': 'a\nb\nc' }, { 'scene.ts': 'a\nB\nc\nd', 'util.ts': 'x' })).toEqual([
      { file: 'scene.ts', added: 2, removed: 1, status: 'changed' }, { file: 'util.ts', added: 1, removed: 0, status: 'added' },
    ])
  })
  it("reads Decentraland's build output into problems in the scene's own files", () => {
    const out = `✘ [ERROR] Could not resolve "fs"\n\n    src/custom/scene.ts:2:15:\n      2 │ import fs from 'fs'\n\nsrc/custom/util.ts:4:25 - error TS2322: Type 'number' is not assignable to type 'Vector3'.\nError: src/custom/util.ts:4:25 - error TS2322: Type 'number' is not assignable to type 'Vector3'.`
    expect(parseBuildOutput(out)).toEqual([
      { file: 'util.ts', line: 4, column: 25, message: "Type 'number' is not assignable to type 'Vector3'." },
      { file: 'scene.ts', line: 2, column: 15, message: 'Could not resolve "fs"' },
    ])
  })
})

describe('building scene code (real build, where this machine can)', () => {
  const can = !!buildDir({ SCENE_BUILD_DIR: RUNTIME_DIR } as NodeJS.ProcessEnv)
  it.skipIf(!can)('builds the starter with the runtime, and says where a mistake is', async () => {
    process.env.SCENE_BUILD_DIR = RUNTIME_DIR
    try {
      const ok = await buildScene(STARTER_FILES)
      expect(ok.ok).toBe(true)
      if (ok.ok) expect(ok.bundle.toString('utf8')).toContain('Scene code failed')
      const bad = await buildScene({ 'scene.ts': `import { engine, Transform } from '@dcl/sdk/ecs'\nexport default function scene() {\n  Transform.create(engine.addEntity(), { position: 5 })\n}\n` })
      expect(bad.ok).toBe(false)
      expect(bad.problems[0]).toMatchObject({ file: 'scene.ts', line: 3 })
    } finally {
      delete process.env.SCENE_BUILD_DIR
    }
  }, 120_000)
})

describe('scene code routes, built in the scene-builder box', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let fail = false
  let runs: ReturnType<typeof fakeBox>
  beforeEach(async () => {
    await resetDb()
    app = await testApp()
    fail = false
    runs = fakeBox(app, () => fail ? { ok: false, log: "npm notice\nsrc/custom/scene.ts:2:3 - error TS2304: Cannot find name 'cube'.\n" } : { ok: true, bundle: 'built' })
  })
  afterEach(async () => { stopFakeBox(); await app.close() })
  const as = (u: { id: string }) => ({ authorization: `Bearer ${tokenFor(u as any)}` })
  const settled = async (url: string, user: any, n: number) => {
    for (let i = 0; i < 100; i++) {
      const v = (await app.inject({ method: 'GET', url: `${url}/versions/${n}`, headers: as(user) })).json().version
      if (v?.build.status !== 'pending') return v
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error('still pending')
  }

  it("site admins only for now; not for other people's scenes", async () => {
    const owner = await createUser()
    const { scene } = await createScene(owner)
    const res = await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}/code`, headers: as(owner) })
    expect(res.json().error).toBe('not_yet')
    const admin = await createUser({ role: 'admin' })
    const other = await createUser()
    const { scene: mine } = await createScene(admin)
    expect((await app.inject({ method: 'GET', url: `/api/scenes/${mine.id}/code`, headers: as(other) })).statusCode).toBe(404)
    const start = (await app.inject({ method: 'GET', url: `/api/scenes/${mine.id}/code`, headers: as(admin) })).json()
    expect(start).toMatchObject({ started: false, version: 0 })
    expect(Object.keys(start.files)).toEqual(['scene.ts'])
  })

  it('saves numbered versions, builds them in the box, refuses bad files and no-op saves', async () => {
    const admin = await createUser({ role: 'admin' })
    const { scene } = await createScene(admin)
    const url = `/api/scenes/${scene.id}/code`
    const bad = await app.inject({ method: 'POST', url, headers: as(admin), payload: { files: { 'scene.ts': "import fs from 'fs'" } } })
    expect(bad.statusCode).toBe(400)
    expect(bad.json().problems[0].message).toMatch(/"fs" can't be used/)
    const first = await app.inject({ method: 'POST', url, headers: as(admin), payload: { files: STARTER_FILES, message: 'Start' } })
    expect(first.statusCode, first.body).toBe(201)
    expect(first.json().version).toMatchObject({ version: 1, message: 'Start', authorKind: 'person' })
    expect(await settled(url, admin, 1)).toMatchObject({ build: { status: 'ok', bytes: 5 } })
    // What the box was given: Virvi's entry, the scene's files, and packages from npm only
    const box = runs[0]
    expect(Object.keys(box.env).sort()).toEqual(['BUILD_FAILED_URL', 'BUILD_RESULT_URL', 'BUILD_SOURCE_URL', 'BUILD_TOKEN', 'VIRVI_API_HOST'])
    expect(Object.keys(box.files!).sort()).toEqual(['package.json', 'scene.json', 'src/custom/scene.ts', 'src/index.ts', 'tsconfig.json'])
    expect(JSON.parse(box.files!['package.json'])).toMatchObject({ dependencies: { '@virvixr/dcl': expect.stringMatching(/^\^2\./) }, devDependencies: { '@dcl/sdk': '7.30.1' } })
    expect(box.files!['src/index.ts']).toContain("import customScene from './custom/scene'")
    // The token is spent: a second answer is refused
    const again = await app.inject({ method: 'POST', url: new URL(box.env.BUILD_FAILED_URL).pathname, headers: { authorization: `Bearer ${box.env.BUILD_TOKEN}`, 'content-type': 'text/plain' }, payload: 'x' })
    expect(again.statusCode).toBe(401)
    expect((await app.inject({ method: 'POST', url, headers: as(admin), payload: { files: STARTER_FILES } })).statusCode).toBe(409)
    fail = true
    const second = await app.inject({ method: 'POST', url, headers: as(admin), payload: { files: { ...STARTER_FILES, 'util.ts': 'export const n = 1\n' } } })
    expect(second.json().changes).toEqual([{ file: 'util.ts', added: 2, removed: 0, status: 'added' }])
    expect((await settled(url, admin, 2)).build).toMatchObject({ status: 'failed', problems: [{ file: 'scene.ts', line: 2, column: 3, message: "Cannot find name 'cube'." }] })
    const list = (await app.inject({ method: 'GET', url: `${url}/versions`, headers: as(admin) })).json().versions
    expect(list.map((v: any) => v.version)).toEqual([2, 1])
    expect(list[0]).not.toHaveProperty('files')
  })

  it("a wrong token gets nothing; a build that never answers is stopped after 15 minutes", async () => {
    stopFakeBox()
    runs = fakeBox(app, () => ({ silent: true }))
    const admin = await createUser({ role: 'admin' })
    const { scene } = await createScene(admin)
    await app.inject({ method: 'POST', url: `/api/scenes/${scene.id}/code`, headers: as(admin), payload: { files: STARTER_FILES } })
    for (let i = 0; i < 50 && !runs[0]?.files; i++) await new Promise((r) => setTimeout(r, 20))
    const src = new URL(runs[0].env.BUILD_SOURCE_URL).pathname
    expect((await app.inject({ method: 'GET', url: src, headers: { authorization: 'Bearer nope' } })).statusCode).toBe(401)
    expect(await sweepCodeBuilds(new Date(Date.now() + 16 * 60_000))).toBe(1)
    const [row] = await db.select().from(sceneCodeVersions)
    expect(row).toMatchObject({ buildStatus: 'failed', buildTokenHash: null })
  })

  it('chooses which built version deploys, or none', async () => {
    const admin = await createUser({ role: 'admin' })
    const { scene } = await createScene(admin)
    const url = `/api/scenes/${scene.id}/code`
    await db.insert(sceneCodeVersions).values([
      { sceneId: scene.id, version: 1, files: { 'scene.ts': 'x' }, buildStatus: 'ok', bundleKey: 'k1', bundleBytes: 1 },
      { sceneId: scene.id, version: 2, files: { 'scene.ts': 'y' }, buildStatus: 'failed' },
    ])
    const live = (version: unknown) => app.inject({ method: 'POST', url: `${url}/live`, headers: as(admin), payload: { version } })
    expect((await live(2)).json().error).toBe('not_built')
    expect((await live(9)).statusCode).toBe(404)
    expect((await live('1')).json().error).toBe('bad_version')
    expect((await live(1)).json()).toEqual({ live: 1 })
    expect((await app.inject({ method: 'GET', url, headers: as(admin) })).json()).toMatchObject({ live: 1 })
    expect((await live(null)).json()).toEqual({ live: null })
    expect((await app.inject({ method: 'GET', url, headers: as(admin) })).json().live).toBeNull()
  })

  it("never builds on Virvi's own servers in production", () => {
    expect(buildDir({ VIRVI_MODE: 'cloud', SCENE_BUILD_DIR: RUNTIME_DIR } as NodeJS.ProcessEnv)).toBeNull()
  })

  it('refuses path-traversal filenames in sourceZip and oversized bin/index.js in finishOk', async () => {
    expect(() => sourceZip({ '../../package.json': '{}' })).toThrow(/Invalid scene code filename/)
    expect(() => sourceZip({ 'scene.ts': 'export {}' })).not.toThrow()

    // Patch central-directory originalSize past MAX_BUNDLE_BYTES to verify pre-inflation rejection
    const z = zipSync({ 'bin/index.js': strToU8('console.log(1)') })
    const dv = new DataView(z.buffer, z.byteOffset, z.byteLength)
    for (let o = 0; o + 46 <= z.length; o++) {
      if (dv.getUint32(o, true) === 0x02014b50) dv.setUint32(o + 24, MAX_BUNDLE_BYTES + 1, true)
    }
    const res = await finishOk('00000000-0000-0000-0000-000000000000', 'hash', Buffer.from(z))
    expect(res).toEqual({ ok: false, reason: 'bin/index.js exceeds the maximum bundle size.' })

    // Stored-entry zip bomb declaring originalSize = 0 with huge compressed size is refused before slicing
    const stored = zipSync({ 'bin/index.js': [strToU8('console.log(1)'), { level: 0 }] })
    const sdv = new DataView(stored.buffer, stored.byteOffset, stored.byteLength)
    for (let o = 0; o + 46 <= stored.length; o++) {
      if (sdv.getUint32(o, true) === 0x02014b50) {
        sdv.setUint32(o + 20, MAX_BUNDLE_BYTES + 1, true)
        sdv.setUint32(o + 24, 0, true)
      }
    }
    expect(await finishOk('00000000-0000-0000-0000-000000000000', 'hash', Buffer.from(stored)))
      .toEqual({ ok: false, reason: 'bin/index.js exceeds the maximum bundle size.' })

    // Non-UUID ids are cleanly rejected without hitting Postgres uuid cast errors
    expect(await finishOk('not-a-uuid', 'hash', Buffer.from(zipSync({ 'bin/index.js': strToU8('ok') }))))
      .toEqual({ ok: false, reason: 'this build was already answered.' })
    expect(await finishFailed('not-a-uuid', 'hash', [])).toBe(false)

    // Comment-obfuscated dynamic import() is rejected and repeated import tokens stay linear time
    const obf = checkFiles({ 'scene.ts': `const x = import/*bypass*/('fs')` })
    expect(obf.some((p) => /import\(\)/.test(p.message))).toBe(true)
    const t0 = Date.now()
    importsOf('import '.repeat(12_000) + 'from ')
    expect(Date.now() - t0).toBeLessThan(200)
  })
})
