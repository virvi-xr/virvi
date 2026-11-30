import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { fileURLToPath } from 'node:url'
import { buildDir, buildScene, parseBuildOutput, setBuildRunner } from '../src/scene-code/build.js'
import { changeSummary, checkFiles, importsOf, STARTER_FILES } from '../src/scene-code/files.js'
import { resetDb } from './helpers/db.js'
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

describe('scene code routes', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => {
    await resetDb()
    app = await testApp()
    setBuildRunner(async (_dir, cwd) => {
      const { mkdir, writeFile } = await import('node:fs/promises')
      await mkdir(`${cwd}/bin`, { recursive: true })
      await writeFile(`${cwd}/bin/index.js`, 'built')
      return { code: 0, output: '', timedOut: false }
    })
    process.env.SCENE_BUILD_DIR = RUNTIME_DIR
  })
  afterEach(async () => { setBuildRunner(null); delete process.env.SCENE_BUILD_DIR; await app.close() })
  const as = (u: { id: string }) => ({ authorization: `Bearer ${tokenFor(u as any)}` })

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

  it('saves numbered versions, builds them, refuses bad files and no-op saves', async () => {
    const admin = await createUser({ role: 'admin' })
    const { scene } = await createScene(admin)
    const url = `/api/scenes/${scene.id}/code`
    const bad = await app.inject({ method: 'POST', url, headers: as(admin), payload: { files: { 'scene.ts': "import fs from 'fs'" } } })
    expect(bad.statusCode).toBe(400)
    expect(bad.json().problems[0].message).toMatch(/"fs" can't be used/)
    const first = await app.inject({ method: 'POST', url, headers: as(admin), payload: { files: STARTER_FILES, message: 'Start' } })
    expect(first.statusCode, first.body).toBe(201)
    expect(first.json().version).toMatchObject({ version: 1, message: 'Start', authorKind: 'person' })
    expect((await app.inject({ method: 'POST', url, headers: as(admin), payload: { files: STARTER_FILES } })).statusCode).toBe(409)
    const second = await app.inject({ method: 'POST', url, headers: as(admin), payload: { files: { ...STARTER_FILES, 'util.ts': 'export const n = 1\n' } } })
    expect(second.json().changes).toEqual([{ file: 'util.ts', added: 2, removed: 0, status: 'added' }])
    // The build runs in the background
    let now: any
    for (let i = 0; i < 50; i++) {
      now = (await app.inject({ method: 'GET', url: `${url}/versions/2`, headers: as(admin) })).json().version
      if (now.build.status !== 'pending') break
      await new Promise((r) => setTimeout(r, 50))
    }
    expect(now.build).toMatchObject({ status: 'ok', bytes: 5 })
    const list = (await app.inject({ method: 'GET', url: `${url}/versions`, headers: as(admin) })).json().versions
    expect(list.map((v: any) => v.version)).toEqual([2, 1])
    expect(list[0]).not.toHaveProperty('files')
    expect((await app.inject({ method: 'GET', url, headers: as(admin) })).json()).toMatchObject({ started: true, version: 2 })
  })
})
