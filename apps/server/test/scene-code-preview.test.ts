import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { db } from '../src/db/connection.js'
import { sceneCodePreviews, sceneCodeVersions } from '../src/db/schema.js'
import { getImportStore } from '../src/storage/private-store.js'
import { setPreviewHooks, sweepPreviews } from '../src/scene-code/preview.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, testApp, tokenFor } from './helpers/factories.js'

/** LIV-256: previews of scene code versions, each its own short-lived app serving only the built files. */
describe('scene code previews', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  const calls: string[] = []
  const machines: Array<{ app: string; env: Record<string, string> }> = []
  let up = false
  beforeEach(async () => {
    await resetDb()
    app = await testApp()
    calls.length = 0; machines.length = 0; up = false
    setPreviewHooks({
      fly: {
        createApp: async (n) => { calls.push(`create ${n}`) },
        deleteApp: async (n) => { calls.push(`delete ${n}`) },
        allocatePublicIps: async (n) => { calls.push(`ips ${n}`) },
        createPreviewMachine: async (a, m) => { machines.push({ app: a, env: m.env }); return { id: 'm1' } },
      },
      probe: async () => up,
    })
  })
  afterEach(async () => { setPreviewHooks({ fly: null, probe: null }); await app.close() })
  const as = (u: { id: string }) => ({ authorization: `Bearer ${tokenFor(u as any)}` })

  async function sceneWithVersions() {
    const admin = await createUser({ role: 'admin' })
    const { scene } = await createScene(admin)
    await getImportStore().put(`scene-code/${scene.id}/1.js`, Buffer.from('built bundle'), 'application/javascript')
    await db.insert(sceneCodeVersions).values([
      { sceneId: scene.id, version: 1, files: { 'scene.ts': 'x' }, buildStatus: 'ok', bundleKey: `scene-code/${scene.id}/1.js`, bundleBytes: 12 },
      { sceneId: scene.id, version: 2, files: { 'scene.ts': 'y' }, buildStatus: 'failed' },
    ])
    return { admin, scene }
  }

  it('previews a version that built: its own app, a one-time token, only the built files', async () => {
    const { admin, scene } = await sceneWithVersions()
    const base = `/api/scenes/${scene.id}/code`
    expect((await app.inject({ method: 'POST', url: `${base}/versions/2/preview`, headers: as(admin) })).json().error).toBe('not_built')
    const res = await app.inject({ method: 'POST', url: `${base}/versions/1/preview`, headers: as(admin) })
    expect(res.statusCode, res.body).toBe(201)
    const p = res.json().preview
    expect(p).toMatchObject({ version: 1, status: 'starting', link: null })
    expect(p.url).toMatch(/^https:\/\/vlm-p-[0-9a-f]{16}\.fly\.dev$/)
    const appName = p.url.slice('https://'.length, -'.fly.dev'.length)
    expect(calls).toEqual([`create ${appName}`, `ips ${appName}`])
    // The machine gets the source address and a token, nothing else of Virvi's
    expect(Object.keys(machines[0].env).sort()).toEqual(['PREVIEW_SOURCE_URL', 'PREVIEW_TOKEN'])
    const src = new URL(machines[0].env.PREVIEW_SOURCE_URL).pathname
    const auth = { authorization: `Bearer ${machines[0].env.PREVIEW_TOKEN}` }
    expect((await app.inject({ method: 'GET', url: src, headers: { authorization: 'Bearer nope' } })).statusCode).toBe(401)
    const got = (await app.inject({ method: 'GET', url: src, headers: auth })).json()
    expect(Object.keys(got.files).sort()).toEqual(['bin/index.js', 'scene.json'])
    expect(Buffer.from(got.files['bin/index.js'], 'base64').toString()).toBe('built bundle')
    expect((await app.inject({ method: 'GET', url: src, headers: auth })).statusCode).toBe(401) // spent
    // Ready once it answers, with the explorer link
    await sweepPreviews()
    expect((await app.inject({ method: 'GET', url: `${base}/previews`, headers: as(admin) })).json().previews[0].status).toBe('starting')
    up = true
    await sweepPreviews()
    const listed = (await app.inject({ method: 'GET', url: `${base}/previews`, headers: as(admin) })).json()
    expect(listed).toMatchObject({ available: true, previews: [{ status: 'ready', link: `https://decentraland.org/bevy-web/?preview=true&realm=${encodeURIComponent(p.url)}&position=0,0` }] })
  })

  it('one preview per scene; ended by hand, when it expires, or when it never starts', async () => {
    const { admin, scene } = await sceneWithVersions()
    const base = `/api/scenes/${scene.id}/code`
    const first = (await app.inject({ method: 'POST', url: `${base}/versions/1/preview`, headers: as(admin) })).json().preview
    const second = (await app.inject({ method: 'POST', url: `${base}/versions/1/preview`, headers: as(admin) })).json().preview
    const firstApp = first.url.slice(8, -8)
    expect(calls).toContain(`delete ${firstApp}`)
    expect((await app.inject({ method: 'GET', url: `${base}/previews`, headers: as(admin) })).json().previews.map((x: any) => x.id)).toEqual([second.id])
    expect((await app.inject({ method: 'DELETE', url: `${base}/previews/${second.id}`, headers: as(admin) })).statusCode).toBe(204)
    expect((await app.inject({ method: 'GET', url: `${base}/previews`, headers: as(admin) })).json().previews).toEqual([])
    // Expiry, and a start that never answers
    const third = (await app.inject({ method: 'POST', url: `${base}/versions/1/preview`, headers: as(admin) })).json().preview
    await sweepPreviews(new Date(Date.now() + 10 * 60_000))
    expect((await db.select().from(sceneCodePreviews)).find((r) => r.id === third.id)).toMatchObject({ status: 'failed' })
    up = true
    const fourth = (await app.inject({ method: 'POST', url: `${base}/versions/1/preview`, headers: as(admin) })).json().preview
    await sweepPreviews()
    await sweepPreviews(new Date(Date.now() + 3 * 3_600_000))
    expect((await db.select().from(sceneCodePreviews)).find((r) => r.id === fourth.id)).toMatchObject({ status: 'ended' })
  })

  it("says so where previews aren't set up", async () => {
    setPreviewHooks({ fly: null })
    const { admin, scene } = await sceneWithVersions()
    const r = await app.inject({ method: 'POST', url: `/api/scenes/${scene.id}/code/versions/1/preview`, headers: as(admin) })
    expect(r.json().error).toBe('previews_unavailable')
  })
})
