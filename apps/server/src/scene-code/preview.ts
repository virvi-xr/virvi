import { randomBytes } from 'node:crypto'
import { and, eq, inArray, lt, or } from 'drizzle-orm'
import { config } from '../config.js'
import { db } from '../db/connection.js'
import { sceneCodePreviews, sceneCodeVersions } from '../db/schema.js'
import { isUuid } from '../auth/scene-from.js'
import { FlyApi } from '../hyperfy/fly.js'
import { getImportStore } from '../storage/private-store.js'
import { hashBuildToken } from '../services/import/build-runner.js'
import { SceneCodeError } from './versions.js'

/**
 * Previews of scene code versions (LIV-256): each its own Fly app (like a hosted Hyperfy world) running the
 * scene-preview image (apps/scene-preview), which fetches the version's already-built files with a one-preview token
 * and serves them with Decentraland's preview server. Nothing from the scene runs on the machine; the code runs only in
 * visitors' explorers. One preview per scene at a time, ended after PREVIEW_HOURS or when its host ends it.
 */
export const PREVIEW_HOURS = 2
const START_TIMEOUT_MS = 5 * 60_000
const DEFAULT_IMAGE = 'registry.fly.io/virvi-scene-preview:v1'

export interface PreviewFly {
  createApp(name: string): Promise<void>
  deleteApp(name: string): Promise<void>
  allocatePublicIps(app: string): Promise<void>
  createPreviewMachine(app: string, m: { image: string; env: Record<string, string> }): Promise<{ id: string }>
}
let flyOverride: PreviewFly | null = null
let flyReal: FlyApi | null = null
/** The Fly client previews use (the worlds org's), or null when this server has none. */
function previewFly(): PreviewFly | null {
  if (flyOverride) return flyOverride
  if (!config.flyApiToken || !config.flyWorldsOrg) return null
  return (flyReal ??= new FlyApi({ token: config.flyApiToken, org: config.flyWorldsOrg }))
}
type Probe = (url: string) => Promise<boolean>
const realProbe: Probe = async (url) => {
  try {
    const res = await fetch(`${url}/about`, { signal: AbortSignal.timeout(5000) })
    return res.ok && /acceptingUsers/.test(await res.text())
  } catch { return false }
}
let probe: Probe = realProbe
/** Test hooks. */
export function setPreviewHooks(h: { fly?: PreviewFly | null; probe?: Probe | null }): void {
  if (h.fly !== undefined) flyOverride = h.fly
  if (h.probe !== undefined) probe = h.probe ?? realProbe
}
export const previewsAvailable = () => previewFly() !== null

type Row = typeof sceneCodePreviews.$inferSelect
/** Decentraland's browser explorer, opened on the preview. */
export const explorerLink = (url: string) => `https://decentraland.org/bevy-web/?preview=true&realm=${encodeURIComponent(url)}&position=0,0`
export const previewView = (r: Row) => ({
  id: r.id, version: r.version, status: r.status, url: r.url, link: r.status === 'ready' ? explorerLink(r.url) : null,
  error: r.error, expiresAt: r.expiresAt, createdAt: r.createdAt,
})

export async function activePreviews(sceneId: string): Promise<Row[]> {
  return db.select().from(sceneCodePreviews).where(and(eq(sceneCodePreviews.sceneId, sceneId), inArray(sceneCodePreviews.status, ['starting', 'ready'])))
}

/** Ends a preview: its app is deleted. */
export async function endPreview(row: Row, now = new Date(), status: 'ended' | 'failed' = 'ended', error: string | null = null): Promise<void> {
  await db.update(sceneCodePreviews).set({ status, endedAt: now, tokenHash: null, ...(error ? { error } : {}) }).where(eq(sceneCodePreviews.id, row.id))
  const fly = previewFly()
  if (fly) await fly.deleteApp(row.appName).catch((err) => console.error(`[scene-preview] deleting ${row.appName} failed:`, err instanceof Error ? err.message : err))
}

/** Starts a preview of a version whose build passed; the scene's earlier preview ends. */
export async function startPreview(sceneId: string, versionNo: number, userId: string, now = new Date()): Promise<Row> {
  const fly = previewFly()
  if (!fly) throw new SceneCodeError(503, 'previews_unavailable', "Previews aren't set up on this server.")
  const [v] = await db.select().from(sceneCodeVersions).where(and(eq(sceneCodeVersions.sceneId, sceneId), eq(sceneCodeVersions.version, versionNo)))
  if (!v) throw new SceneCodeError(404, 'not_found', "That version doesn't exist.")
  if (v.buildStatus !== 'ok' || !v.bundleKey) throw new SceneCodeError(409, 'not_built', 'Only a version that built can be previewed.')
  for (const old of await activePreviews(sceneId)) await endPreview(old, now)
  const token = randomBytes(32).toString('base64url')
  const [row] = await db.insert(sceneCodePreviews).values({
    sceneId, version: versionNo, createdBy: userId, appName: 'pending', url: 'pending',
    tokenHash: hashBuildToken(token), expiresAt: new Date(now.getTime() + PREVIEW_HOURS * 3_600_000),
  }).returning()
  const app = `vlm-p-${row.id.replace(/-/g, '').slice(0, 16)}`
  const url = `https://${app}.fly.dev`
  await db.update(sceneCodePreviews).set({ appName: app, url }).where(eq(sceneCodePreviews.id, row.id))
  try {
    await fly.createApp(app)
    await fly.allocatePublicIps(app)
    await fly.createPreviewMachine(app, {
      image: process.env.SCENE_PREVIEW_IMAGE?.trim() || DEFAULT_IMAGE,
      env: { PREVIEW_SOURCE_URL: `${config.publicUrl.replace(/\/+$/, '')}/api/scene-code/preview/${row.id}/source`, PREVIEW_TOKEN: token },
    })
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)).split(token).join('[redacted]')
    console.error(`[scene-preview] starting ${app} failed: ${msg}`)
    const failed = { ...row, appName: app, url }
    await endPreview(failed, new Date(), 'failed', "The preview couldn't start. Try again in a few minutes.")
    throw new SceneCodeError(502, 'preview_failed', "The preview couldn't start. Try again in a few minutes.")
  }
  const [fresh] = await db.select().from(sceneCodePreviews).where(eq(sceneCodePreviews.id, row.id))
  return fresh
}

/** The machine's one fetch: the version's built files; the token is spent. Null when the token doesn't hold. */
export async function takePreviewSource(id: string, token: string): Promise<{ files: Record<string, string> } | null> {
  if (!isUuid(id) || !token) return null
  const [row] = await db.update(sceneCodePreviews).set({ tokenHash: null })
    .where(and(eq(sceneCodePreviews.id, id), eq(sceneCodePreviews.tokenHash, hashBuildToken(token)), eq(sceneCodePreviews.status, 'starting')))
    .returning()
  if (!row) return null
  const [v] = await db.select().from(sceneCodeVersions).where(and(eq(sceneCodeVersions.sceneId, row.sceneId), eq(sceneCodeVersions.version, row.version)))
  const bundle = v?.bundleKey ? await getImportStore().get(v.bundleKey) : null
  if (!bundle) return null
  const sceneJson = { display: { title: 'Virvi preview', description: 'A preview of scene code, not the live scene' }, scene: { parcels: ['0,0'], base: '0,0' }, main: 'bin/index.js', ecs7: true, runtimeVersion: '7' }
  return { files: { 'bin/index.js': bundle.body.toString('base64'), 'scene.json': Buffer.from(JSON.stringify(sceneJson)).toString('base64') } }
}

/** Ready once the preview server answers; failed when it never does; ended when it expires. */
export async function sweepPreviews(now = new Date()): Promise<void> {
  const rows = await db.select().from(sceneCodePreviews).where(or(
    eq(sceneCodePreviews.status, 'starting'),
    and(eq(sceneCodePreviews.status, 'ready'), lt(sceneCodePreviews.expiresAt, now)),
  ))
  for (const r of rows) {
    if (r.expiresAt.getTime() <= now.getTime()) { await endPreview(r, now); continue }
    if (r.status !== 'starting') continue
    if (await probe(r.url)) await db.update(sceneCodePreviews).set({ status: 'ready' }).where(and(eq(sceneCodePreviews.id, r.id), eq(sceneCodePreviews.status, 'starting')))
    else if (now.getTime() - r.createdAt.getTime() > START_TIMEOUT_MS) await endPreview(r, now, 'failed', "The preview didn't start. Try again in a few minutes.")
  }
}

export function startPreviewSweep(ms = 10_000): () => void {
  let running = false
  const t = setInterval(() => {
    if (running) return
    running = true
    sweepPreviews().catch((err) => console.error('[scene-preview] sweep failed:', err)).finally(() => { running = false })
  }, ms)
  t.unref?.()
  return () => clearInterval(t)
}
