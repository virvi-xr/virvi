import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from 'vitest'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { fileURLToPath } from 'node:url'
import { db } from '../src/db/connection.js'
import { sceneCodeVersions } from '../src/db/schema.js'
import { recordDirect, undoAction } from '../src/assistant/actions.js'
import { runTool } from '../src/assistant/tools/run.js'
import { setBuildRunner } from '../src/scene-code/build.js'
import type { ToolCtx } from '../src/assistant/tools/types.js'
import { resetDb } from './helpers/db.js'
import { testApp, createUser, createScene, tokenFor, type TestUser } from './helpers/factories.js'

/** LIV-256: the Assistant reads and writes a scene's own code, sees its build, and can undo a version. */
const RUNTIME_DIR = fileURLToPath(new URL('../../../dcl-runtime/', import.meta.url))
function ctxFor(app: FastifyInstance, user: TestUser): ToolCtx {
  const request = { headers: { authorization: `Bearer ${tokenFor(user)}` }, ip: '198.51.100.43' } as unknown as FastifyRequest
  return { app, request, user: { id: user.id, email: user.email, role: user.role, orgId: null }, self: { email: user.email, wallets: [] }, walletRefs: [] }
}

describe('assistant scene code tools', () => {
  let app: FastifyInstance
  let ctx: ToolCtx
  let sceneId: string
  let fail = false
  beforeAll(async () => { app = await testApp() })
  afterAll(async () => { await app.close() })
  beforeEach(async () => {
    await resetDb()
    const owner = await createUser({ role: 'admin' })
    sceneId = (await createScene(owner)).scene.id
    ctx = ctxFor(app, owner)
    process.env.SCENE_BUILD_DIR = RUNTIME_DIR
    fail = false
    setBuildRunner(async (_dir, cwd) => {
      if (fail) return { code: 1, output: "src/custom/scene.ts:3:9 - error TS2304: Cannot find name 'cube'.", timedOut: false }
      const { mkdir, writeFile } = await import('node:fs/promises')
      await mkdir(`${cwd}/bin`, { recursive: true })
      await writeFile(`${cwd}/bin/index.js`, 'built bundle')
      return { code: 0, output: '', timedOut: false }
    })
  })
  afterEach(() => { setBuildRunner(null); delete process.env.SCENE_BUILD_DIR })

  const code = (body: string) => ({ 'scene.ts': `export default function scene() {\n${body}\n}\n` })

  it('reads the starter, writes a version that builds, and undoes it as a new version', async () => {
    const start = (await runTool(ctx, 'read_scene_code', { sceneId }) as any).summary
    expect(start).toMatchObject({ started: false, version: 0, build: null })
    expect(Object.keys(start.files)).toEqual(['scene.ts'])
    const a = await recordDirect(ctx, null, 'write_scene_code', { sceneId, files: code('  console.log(1)'), message: 'Log on start' })
    expect(a.status).toBe('done')
    expect(a.label).toBe("Save the scene's code: Log on start")
    const [v1] = await db.select().from(sceneCodeVersions)
    expect(v1).toMatchObject({ version: 1, authorKind: 'assistant', buildStatus: 'ok', bundleBytes: 12 })
    expect(await undoAction(ctx, a.id)).toMatchObject({ status: 'undone' })
    const rows = await db.select().from(sceneCodeVersions)
    expect(rows).toHaveLength(2)
    expect(rows.find((r) => r.version === 2)!.files).toEqual(start.files)
  })

  it("hands the build's problems back so they can be fixed", async () => {
    fail = true
    const res = (await runTool(ctx, 'write_scene_code', { sceneId, files: code('  cube.spin()'), message: 'Spin' }) as any).summary
    expect(res.build).toMatchObject({ status: 'failed', problems: [{ file: 'scene.ts', line: 3, column: 9, message: "Cannot find name 'cube'." }] })
  })
})
