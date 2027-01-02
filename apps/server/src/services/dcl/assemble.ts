/**
 * Assembles a Decentraland deployment: the entity plus the files that still need uploading.
 *
 * A fresh deployment is the generic Virvi runtime + scene.json + every model. A redeploy starts
 * from the World's live entity: every live file stays (by hash), only missing models are fetched
 * and added, and a wizard-made scene on an older runtime gets the current one. Adopted scenes, and any
 * live scene without Virvi's `virvi` block (not made by the wizard), never have their code or metadata touched.
 * An imported scene (assembleImported) is deployed as its built files plus the scene's Virvi models.
 *
 * The scene's thumbnail (LIV-88) travels with the models (`kind: 'thumbnail'`, `images/scene-thumbnail-<hash>.<ext>`)
 * and becomes `display.navmapThumbnail`. The owner's own scenes (adopted or imported) get only that key (replacing any
 * of their own) and the file, and only while a thumbnail is set in Virvi; removing it takes Virvi's file and key out on
 * the next deploy, leaving no navmapThumbnail until an import's next deploy brings its scene.json's back. A thumbnail
 * taken from an imported scene's own navmapThumbnail (LIV-89) is never deployed: the scene already has it.
 *
 * Ruling (LIV-133): the file an imported scene's own scene.json names as navmapThumbnail (the newest deployed import's,
 * ownThumbnailFile) is the owner's, never a stale Virvi thumbnail, even under Virvi's `images/scene-thumbnail-<hash>`
 * name (a re-imported "Download live" zip carries Virvi's deployed one). Only the other Virvi-named files are Virvi's to
 * remove. Why: a name can be copied but only Virvi's own deploys put a Virvi thumbnail in beside the scene's files, and
 * the import's scene.json is what says which file is the scene's; so the import deploys, and stays, as it is.
 *
 * A Virvi-built scene also deploys `virvi/placements.json` (LIV-134, placementsFile): the placed copies of every model
 * the deployment holds, which the runtime creates before it talks to Virvi, so Decentraland's LOD/map builder sees them.
 * Ruling (LIV-134): it is rewritten from the scene on every Virvi-built deploy that goes ahead, but a difference in it
 * alone is no change to deploy (`changed` ignores it, and pendingModels never lists it) — why: moves and removals don't
 * trigger a redeploy today, and redeploying on snapshot drift is LIV-135's to decide, with its own cadence; a
 * placements-only "change" would make Redeploy now and the sweep sign or upload for it.
 *
 * LIV-135 part 3: the owner's own scenes get the same file. An import (assembleImported) carries it for the Virvi models
 * it ships, and an adopted scene's redeploy that goes ahead rewrites it as above, beside the owner's files: their code
 * and scene.json are never changed for it. It does nothing until the owner's code calls `placeDeployedModels()`
 * (@virvixr/dcl 2.11.0+) before `createVirvi(...)`.
 * Ruling (LIV-135 part 3): `virvi/placements.json` is Virvi's file in every scene, so a copy of it in an upload (a
 * re-imported "Download live" zip) or in an adopted scene's live entity is replaced by the current one, or dropped when
 * nothing is placed — why: only Virvi writes that path (the owner's files the LIV-133 rule keeps are the ones their
 * scene.json names), and a stale snapshot would place copies that were since moved or deleted, or whose models the
 * deployment no longer holds.
 */
import { isDeepStrictEqual } from 'node:util'
import { and, count, desc, eq, inArray, sql } from 'drizzle-orm'
import { fetch as undiciFetch } from 'undici'
import { DCL_MAX_FILE_BYTES, DEPLOYED_THUMBNAIL_RE, frameEntitiesIn, frameEntityCount, PLACEMENTS_FILE, encodePlacements, localModelFile, type Placement, type Vec3 } from '@virvixr/shared'
import { config } from '../../config.js'
import { db } from '../../db/connection.js'
import { assetLibraryItems, mediaAssets, modelStats, sceneElementInstances, sceneElements, sceneImports, scenes } from '../../db/schema.js'
import { assertPublicHttpUrl } from '../../net/public-url.js'
import { guardedAgent } from '../../net/public-agent.js'
import { deployedThumbnailFile } from '../../scenes/thumbnail.js'
import { buildEntity, dclHash, type ContentRef, type SceneMetadata } from './entity.js'
import { sanitizeGlbForDcl } from './glb-animations.js'
import {
  EMPTY_PACK_ASSET_PLAN, isPackAssetFile, PACK_ASSET_PREFIXES, packAssetsInScene, SITTABLES_PERMISSIONS,
  type PackAssetPlan,
} from './pack-assets.js'
import { DCL_RUNTIME_VERSION, runtimeFiles } from './runtime.js'
import type { LiveEntity } from './worlds-client.js'

export interface ModelNeed {
  elementId: string
  name: string
  url: string
  /** Deployed path, `models/virvi/<basename>.glb`. */
  file: string
  /** Of one copy of the model. */
  triangles: number | null
  bytes: number | null
  /** Placed instances of every element using this file (the wizard counts triangles per instance). */
  instances: number
  /** Measured from the GLB (model_stats, LIV-41); absent until it has been */
  textures?: { count: number; bytes: number; maxPx: number } | null
  /** The scene's thumbnail or an interactive pack's bundled assets rather than a model (no element). */
  kind?: 'thumbnail' | 'pack'
  /** pendingModels only: the deployed thumbnail or pack assets at `file` were removed in Virvi; nothing to fetch. */
  removed?: true
}

const THUMBNAIL_NAME = 'Scene thumbnail'

/**
 * The scene's thumbnail as a file to deploy, or null when it has none or it is an imported scene's own (LIV-89): the
 * scene's files already carry that one and its scene.json names it, so Virvi adds nothing. Only 'import' is left out,
 * so a thumbnail from before the source was recorded (null; all were uploads) still deploys.
 */
async function thumbnailInScene(sceneId: string): Promise<ModelNeed | null> {
  const s = await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId), columns: { thumbnailKey: true, thumbnailUrl: true, thumbnailBytes: true, thumbnailSource: true } })
  const file = deployedThumbnailFile(s?.thumbnailKey)
  if (!s?.thumbnailUrl || !file || s.thumbnailSource === 'import') return null
  return { elementId: '', name: THUMBNAIL_NAME, url: s.thumbnailUrl, file, triangles: null, bytes: s.thumbnailBytes, instances: 0, kind: 'thumbnail' }
}

export class ModelRefused extends Error {
  constructor(public reason: string) {
    super(reason)
    this.name = 'ModelRefused'
  }
}

/** A file over the fetcher's size cap: a ModelRefused (same name), so callers that only know that one still report it. */
export class FileTooBig extends ModelRefused {}

export type ModelFetcher = (url: string) => Promise<Uint8Array>

export interface Assembled {
  entityId: string
  /** The entity file plus the new files, keyed by hash (what gets uploaded). */
  files: Map<string, Uint8Array>
  pointers: string[]
  /** Every content path in the entity. */
  deployedFiles: string[]
  /** Model files added by this deployment. */
  added: string[]
  /** Models left out, with the deployed path they would have had. */
  refused: Array<{ name: string; file: string; reason: string }>
  /** False when the World would get nothing new: no model added and no runtime upgrade. */
  changed: boolean
  triangles: number
  newBytes: number
  newFileSources: Array<{ file: string; hash: string; url: string }>
  /** Content entries referenced by hash, not uploaded. */
  existing: ContentRef[]
  metadata: SceneMetadata
}

/** The active preset's Virvi-hosted `.glb` model elements, one per deployed file, then the scene's thumbnail if it has one. */
export async function modelsInScene(sceneId: string): Promise<ModelNeed[]> {
  const thumbnail = await thumbnailInScene(sceneId)
  const models = await modelElements(sceneId)
  return thumbnail ? [...models, thumbnail] : models
}

/**
 * Entities the runtime adds for frames on the live preset's images and video screens (LIV-129): 4 per framed copy,
 * 8 for Gallery. Counted with placed models against the parcels' entity limit (sceneLimitProblem).
 */
export async function frameEntitiesInScene(sceneId: string): Promise<number> {
  const rows = await db
    .select({ id: sceneElements.id, type: sceneElements.type, enabled: sceneElements.enabled, properties: sceneElements.properties })
    .from(sceneElements)
    .innerJoin(scenes, eq(scenes.activePresetId, sceneElements.presetId))
    .where(and(eq(scenes.id, sceneId), inArray(sceneElements.type, ['image', 'video'])))
  const framed = rows.filter((r) => frameEntityCount((r.properties as { frame?: unknown } | null)?.frame) > 0)
  if (!framed.length) return 0
  const copies = await db
    .select({ elementId: sceneElementInstances.elementId, n: count() })
    .from(sceneElementInstances)
    .where(and(inArray(sceneElementInstances.elementId, framed.map((r) => r.id)), eq(sceneElementInstances.enabled, true)))
    .groupBy(sceneElementInstances.elementId)
  const by = new Map(copies.map((c) => [c.elementId, Number(c.n)]))
  return frameEntitiesIn(framed.map((r) => ({ type: r.type, enabled: r.enabled, properties: r.properties, copies: by.get(r.id) ?? 0 })))
}

async function modelElements(sceneId: string): Promise<ModelNeed[]> {
  const rows = await db
    .select({ id: sceneElements.id, name: sceneElements.name, properties: sceneElements.properties })
    .from(sceneElements)
    .innerJoin(scenes, eq(scenes.activePresetId, sceneElements.presetId))
    .where(and(eq(scenes.id, sceneId), eq(sceneElements.type, 'model')))
    .orderBy(sceneElements.createdAt, sceneElements.id)

  const placed = rows.length
    ? await db
        .select({ elementId: sceneElementInstances.elementId, n: count() })
        .from(sceneElementInstances)
        .where(inArray(sceneElementInstances.elementId, rows.map((r) => r.id)))
        .groupBy(sceneElementInstances.elementId)
    : []
  const placedBy = new Map(placed.map((p) => [p.elementId, Number(p.n)]))

  const picked: Array<{ id: string; name: string; url: string; file: string; instances: number }> = []
  const byFile = new Map<string, (typeof picked)[number]>()
  for (const r of rows) {
    const url = (r.properties as { modelSrc?: unknown } | null)?.modelSrc
    if (typeof url !== 'string') continue
    const file = localModelFile(url)
    if (!file) continue
    const instances = placedBy.get(r.id) ?? 0
    const seen = byFile.get(file)
    if (seen) { seen.instances += instances; continue }
    const p = { id: r.id, name: r.name, url, file, instances }
    byFile.set(file, p)
    picked.push(p)
  }
  if (picked.length === 0) return []

  const urls = picked.map((p) => p.url)
  const lib = await db
    .select({ url: assetLibraryItems.cdnUrl, triangles: assetLibraryItems.triangleCount, bytes: assetLibraryItems.fileSizeBytes })
    .from(assetLibraryItems)
    .where(inArray(assetLibraryItems.cdnUrl, urls))
  const media = await db
    .select({ url: mediaAssets.publicUrl, bytes: mediaAssets.sizeBytes })
    .from(mediaAssets)
    .where(inArray(mediaAssets.publicUrl, urls))
  const libByUrl = new Map(lib.map((l) => [l.url, l]))
  const mediaByUrl = new Map(media.map((m) => [m.url, m]))
  const measured = await db
    .select()
    .from(modelStats)
    .where(inArray(modelStats.url, urls))
  const measuredByUrl = new Map(measured.map((m) => [m.url, m]))

  return picked.map((p) => {
    const l = libByUrl.get(p.url)
    const m = mediaByUrl.get(p.url)
    const ms = measuredByUrl.get(p.url)
    return {
      elementId: p.id,
      name: p.name,
      url: p.url,
      file: p.file,
      triangles: l?.triangles ?? ms?.triangles ?? null,
      bytes: l?.bytes ?? m?.bytes ?? null,
      instances: p.instances,
      textures: ms && ms.textureCount !== null ? { count: ms.textureCount, bytes: ms.textureBytes ?? 0, maxPx: ms.maxTexturePx ?? 0 } : null,
    }
  })
}

/**
 * Largest placements file a deployment carries (~6,000 copies). A scene with more keeps the first copies that fit: the
 * map and distant view miss the rest, the live scene doesn't. Also the most a mode B bundle keeps inline for it.
 */
export const PLACEMENTS_MAX_BYTES = 512 * 1024

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
function vec3(raw: unknown, d: number): Vec3 {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return { x: num(v.x, d), y: num(v.y, d), z: num(v.z, d) }
}

/**
 * Every enabled copy of the active preset's enabled Virvi-hosted `.glb` model elements, in element then copy order,
 * with `src` the model's `models/virvi/<basename>` path (placementsFile keeps those the deployment holds).
 * Ruling (LIV-134): each copy's own stored transform, parents not resolved — why: the live runtime (MeshManager)
 * ignores parentInstanceId and places every copy by its own transform, so the snapshot shows what visitors see, and
 * adopting the live copy changes nothing.
 */
export async function placementsInScene(sceneId: string): Promise<Placement[]> {
  const rows = await db
    .select({
      elementId: sceneElements.id, properties: sceneElements.properties, instanceId: sceneElementInstances.id,
      position: sceneElementInstances.position, rotation: sceneElementInstances.rotation, scale: sceneElementInstances.scale,
      collisions: sceneElementInstances.withCollisions,
    })
    .from(sceneElements)
    .innerJoin(scenes, eq(scenes.activePresetId, sceneElements.presetId))
    .innerJoin(sceneElementInstances, eq(sceneElementInstances.elementId, sceneElements.id))
    .where(and(eq(scenes.id, sceneId), eq(sceneElements.type, 'model'), eq(sceneElements.enabled, true), eq(sceneElementInstances.enabled, true)))
    .orderBy(sceneElements.createdAt, sceneElements.id, sceneElementInstances.createdAt, sceneElementInstances.id)
  const out: Placement[] = []
  for (const r of rows) {
    const url = (r.properties as { modelSrc?: unknown } | null)?.modelSrc
    const src = typeof url === 'string' ? localModelFile(url) : null
    if (!src) continue
    out.push({
      instanceId: r.instanceId, elementId: r.elementId, src,
      position: vec3(r.position, 0), rotation: vec3(r.rotation, 0), scale: vec3(r.scale, 1), collisions: r.collisions,
    })
  }
  return out
}

/**
 * The placements file for a deployment holding `deployed` (its content paths): the copies of models it holds, `src`
 * set to the path as deployed (what the runtime resolves a model to), at most PLACEMENTS_MAX_BYTES. Null when nothing
 * is placed. Refused, unsynced and non-glb models are never in it: they are not deployed.
 */
export function placementsFile(placements: Placement[], deployed: Iterable<string>): Uint8Array | null {
  const byLower = new Map([...deployed].map((f) => [f.toLowerCase(), f]))
  const list = placements.flatMap((p) => {
    const src = byLower.get(p.src.toLowerCase())
    return src ? [{ ...p, src }] : []
  })
  if (list.length === 0) return null
  let bytes = new TextEncoder().encode(encodePlacements(list))
  if (bytes.byteLength > PLACEMENTS_MAX_BYTES) {
    // Too many copies: keep the first ones that fit (binary search on the count)
    let lo = 0
    let hi = list.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (new TextEncoder().encode(encodePlacements(list.slice(0, mid))).byteLength <= PLACEMENTS_MAX_BYTES) lo = mid
      else hi = mid - 1
    }
    if (lo === 0) return null
    console.warn(`[assemble] placements cut to ${lo} of ${list.length} copies to stay within ${PLACEMENTS_MAX_BYTES} bytes`)
    bytes = new TextEncoder().encode(encodePlacements(list.slice(0, lo)))
  }
  return bytes
}

/** Virvi's placements file, whatever the case of its path. */
export const isPlacementsFile = (file: string) => file.toLowerCase() === PLACEMENTS_FILE

/** The file `metadata.display.navmapThumbnail` names in the scene, lowercased; null for none or a link. */
export function navmapThumbnailFile(metadata: { display?: Record<string, unknown> } | undefined): string | null {
  const raw = metadata?.display?.navmapThumbnail
  if (typeof raw !== 'string') return null
  const p = raw.trim().replace(/\\/g, '/')
  if (!p || /^[a-z][a-z0-9+.-]+:/i.test(p) || p.startsWith('/') || p.includes('\0')) return null
  const segs = p.split('/').filter((x) => x !== '' && x !== '.')
  return segs.length && !segs.includes('..') ? segs.join('/').toLowerCase() : null
}

/**
 * The scene's own thumbnail file at the destination: what the scene.json of the newest import deployed there names as
 * navmapThumbnail (lowercased), null when none (or nothing was imported). See the LIV-133 ruling above.
 */
export async function ownThumbnailFile(destinationId: string): Promise<string | null> {
  const [row] = await db.select({ file: sceneImports.navmapThumbnail }).from(sceneImports)
    .where(and(eq(sceneImports.destinationId, destinationId), eq(sceneImports.status, 'deployed'), eq(sceneImports.sandbox, false)))
    .orderBy(desc(sql`coalesce(${sceneImports.finishedAt}, ${sceneImports.createdAt})`), desc(sceneImports.createdAt))
    .limit(1)
  return row?.file ?? null
}

/** A Virvi-named thumbnail file that isn't the scene's own (`own`, lowercased): Virvi's to remove when it isn't current. */
const virviThumbnailFile = (file: string, own: string | null | undefined) => DEPLOYED_THUMBNAIL_RE.test(file) && file.toLowerCase() !== own

/**
 * Models (and the thumbnail) in the scene that the destination does not hold yet; plus, when the scene's thumbnail was
 * removed after it was deployed, an entry with `removed` for the deployed file, so the scene still has a change to deploy.
 * A Virvi-named file that is the scene's own (ownThumbnailFile, looked up by the destination's `id`) is never removed.
 */
export async function pendingModels(dest: { id?: string; sceneId: string; deployedFiles: string[]; adopted?: boolean }): Promise<ModelNeed[]> {
  const have = new Set(dest.deployedFiles.map((f) => f.toLowerCase()))
  const all = await modelsInScene(dest.sceneId)
  const pending = all.filter((m) => !have.has(m.file.toLowerCase()))
  const named = all.some((m) => m.kind === 'thumbnail') ? [] : dest.deployedFiles.filter((f) => DEPLOYED_THUMBNAIL_RE.test(f))
  if (named.length) {
    const own = dest.id ? await ownThumbnailFile(dest.id) : null
    const stale = named.find((f) => virviThumbnailFile(f, own))
    if (stale) pending.push({ elementId: '', name: `${THUMBNAIL_NAME} (removed)`, url: '', file: stale, triangles: null, bytes: 0, instances: 0, kind: 'thumbnail', removed: true })
  }
  // Virvi-managed scenes (`!dest.adopted`): flag missing or removed interactive pack assets so the UI prompts to redeploy.
  if (!dest.adopted) {
    const plan = await packAssetsInScene(dest.sceneId)
    const pendingPackIds = new Set<string>()
    for (const pack of plan.packs) {
      const missing = pack.files.filter((f) => !have.has(f.toLowerCase()))
      if (missing.length > 0) {
        pendingPackIds.add(pack.packId)
        const bytes = missing.reduce((sum, f) => sum + (plan.files.get(f)?.byteLength ?? 0), 0)
        pending.push({ elementId: '', name: pack.name, url: '', file: missing[0], triangles: null, bytes, instances: 1, kind: 'pack' })
      }
    }
    const wantedLower = new Set([...plan.files.keys()].map((f) => f.toLowerCase()))
    for (const { packId, name, prefix } of PACK_ASSET_PREFIXES) {
      if (pendingPackIds.has(packId)) continue
      const stale = dest.deployedFiles.find((f) => f.toLowerCase().startsWith(prefix) && !wantedLower.has(f.toLowerCase()))
      if (stale) {
        pending.push({ elementId: '', name: `${name} (removed)`, url: '', file: stale, triangles: null, bytes: 0, instances: 0, kind: 'pack', removed: true })
      }
    }
  }
  return pending
}

/** Merges or removes pack-managed requiredPermissions (such as sittables emote/move permissions) on Virvi-built scene metadata. */
function withPackPermissions(metadata: SceneMetadata, needed: readonly string[]): SceneMetadata {
  const existing = Array.isArray(metadata.requiredPermissions)
    ? metadata.requiredPermissions.filter((p): p is string => typeof p === 'string')
    : []
  const managed = new Set<string>(SITTABLES_PERMISSIONS)
  const kept = existing.filter((p) => !managed.has(p))
  const next = [...new Set([...kept, ...needed])]
  if (next.length === existing.length && next.every((p, i) => existing[i] === p)) return metadata
  if (next.length === 0) {
    const { requiredPermissions: _gone, ...rest } = metadata
    return rest as SceneMetadata
  }
  return { ...metadata, requiredPermissions: next }
}

/**
 * The metadata with display.navmapThumbnail at the deployed thumbnail `file`, or, with none, without a navmapThumbnail
 * Virvi set (one naming Virvi's thumbnail path other than the scene's own file, `own`). Setting one replaces an owner's
 * own navmapThumbnail, which removing Virvi's doesn't bring back (an import's next deploy does, from its scene.json).
 * Returns the same object when nothing changes.
 */
function withThumbnail(metadata: SceneMetadata, file: string | null, own?: string | null): SceneMetadata {
  const current = metadata.display?.navmapThumbnail
  if (file) return current === file ? metadata : { ...metadata, display: { ...metadata.display, navmapThumbnail: file } }
  if (typeof current !== 'string' || !virviThumbnailFile(current, own)) return metadata
  const { navmapThumbnail: _gone, ...display } = metadata.display
  return { ...metadata, display: display as SceneMetadata['display'] }
}

/** The scene's thumbnail file among `models`, when the deployment holds it (`deployed`, lowercased paths). */
function deployedThumbnail(models: ModelNeed[], deployed: Set<string>): string | null {
  const t = models.find((m) => m.kind === 'thumbnail' && !m.removed)
  return t && deployed.has(t.file.toLowerCase()) ? t.file : null
}

/** https, and a host that is ours: the CDN or the public API. Throws ModelRefused otherwise. */
export function assertVirviHosted(url: string, what = 'Model'): URL {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    throw new ModelRefused('Not a valid URL')
  }
  if (u.protocol !== 'https:') throw new ModelRefused(`${what} is not served over https`)
  const ours = [config.cdnUrl, config.publicUrl].flatMap((b) => {
    try { return b ? [new URL(b).host.toLowerCase()] : [] } catch { return [] }
  })
  if (!ours.includes(u.host.toLowerCase())) throw new ModelRefused(`${what} is not hosted by Virvi`)
  return u
}

/** The live scene runs Virvi's own runtime (its `virvi` block carries the runtime version), so Virvi owns its
 *  scene.json and code. Anything else is the owner's own scene: adopted, its code and title never touched. */
export function builtByVirvi(metadata: { virvi?: { runtime?: unknown } } | undefined): boolean {
  return typeof metadata?.virvi?.runtime === 'number'
}

const assembleAgent = guardedAgent()
const nativeFetch = globalThis.fetch

/**
 * A fetcher for Virvi-hosted files of at most `maxBytes`: the host check, the public-address check, and the cap
 * enforced while streaming. Failures are ModelRefused with a reason naming `what` (FileTooBig over the cap). `signal`
 * aborts a download in flight, as well as the 60-second timeout.
 */
export function virviFileFetcher(maxBytes: number, what: string, signal?: AbortSignal): ModelFetcher {
  const tooBig = `${what} is over the ${Math.round(maxBytes / (1024 * 1024))} MB file limit`
  return async (url) => {
    assertVirviHosted(url, what)
    try {
      await assertPublicHttpUrl(url)
    } catch (e) {
      throw new ModelRefused((e as Error).message)
    }
    const timeout = AbortSignal.timeout(60_000)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    const res =
      globalThis.fetch === nativeFetch
        ? await undiciFetch(url, { dispatcher: assembleAgent, redirect: 'error', signal: combined })
        : await globalThis.fetch(url, { redirect: 'error', signal: combined })
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      throw new ModelRefused(`${what} download failed (${res.status})`)
    }
    const lenHeader = res.headers.get('content-length')
    if (lenHeader !== null) {
      const declared = Number(lenHeader)
      if (!/^\d+$/.test(lenHeader.trim()) || !Number.isFinite(declared)) {
        await res.body?.cancel().catch(() => {})
        throw new ModelRefused(`${what} has an invalid content-length`)
      }
      if (declared > maxBytes) {
        await res.body?.cancel().catch(() => {})
        throw new FileTooBig(tooBig)
      }
    }
    if (!res.body) throw new ModelRefused(`${what} download had no body`)
    // Enforce the cap while streaming: content-length may be absent or wrong.
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new FileTooBig(tooBig)
      }
      chunks.push(value)
    }
    const buf = new Uint8Array(total)
    let off = 0
    for (const c of chunks) { buf.set(c, off); off += c.byteLength }
    return buf
  }
}

export const defaultModelFetcher: ModelFetcher = virviFileFetcher(DCL_MAX_FILE_BYTES, 'Model')

function wizardSpawn({ x, y, z }: Vec3) {
  return { name: 'spawn1', default: true, position: { x, y, z }, cameraTarget: { x, y, z: z + 8 } }
}

/** Only the single, point-valued spawn created by the wizard. Preserve custom targets, ranges and extra entries. */
export function editableSpawn(metadata: SceneMetadata): Vec3 | null {
  if (!metadata.virvi || metadata.virvi.code != null || !Array.isArray(metadata.spawnPoints) || metadata.spawnPoints.length !== 1) return null
  const point = metadata.spawnPoints[0] as { position?: Vec3 } | null
  const p = point?.position
  if (!p || ![p.x, p.y, p.z].every(Number.isFinite) || !isDeepStrictEqual(point, wizardSpawn(p))) return null
  return p
}

export function wizardSceneJson(d: {
  title: string
  world?: string | null
  base: string
  parcels: string[]
  spawn: { x: number; y: number; z: number }
}): SceneMetadata {
  return {
    display: { title: d.title },
    owner: '',
    contact: {},
    main: 'bin/index.js',
    scene: { parcels: d.parcels, base: d.base },
    ecs7: true,
    runtimeVersion: '7',
    ...(d.world ? { worldConfiguration: { name: d.world } } : {}),
    spawnPoints: [wizardSpawn(d.spawn)],
    virvi: {
      runtime: DCL_RUNTIME_VERSION,
      apiUrl: config.publicUrl,
      wssUrl: config.publicUrl.replace(/^http/i, 'ws'),
    },
  }
}

const isGlbFile = (file: string) => /\.glb$/i.test(file)

function withPlacementAnimations(placements: Placement[], animationsByFile: ReadonlyMap<string, string[]>): Placement[] {
  if (animationsByFile.size === 0 || placements.length === 0) return placements
  return placements.map((p) => {
    const anims = animationsByFile.get(p.src.toLowerCase())
    return anims && anims.length > 0 ? { ...p, animations: anims } : p
  })
}

/** Fetches each model (after the host check); failures become `refused`, never abort the rest. */
async function fetchModels(models: ModelNeed[], fetcher: ModelFetcher) {
  const got = new Map<string, Uint8Array>()
  const animationsByFile = new Map<string, string[]>()
  const sources: Array<{ file: string; url: string }> = []
  const refused: Assembled['refused'] = []
  for (const m of models) {
    try {
      const what = m.kind === 'thumbnail' ? 'Thumbnail' : 'Model'
      assertVirviHosted(m.url, what)
      let bytes = await fetcher(m.url)
      if (m.kind !== 'thumbnail' && isGlbFile(m.file)) {
        const sanitized = sanitizeGlbForDcl(bytes)
        bytes = sanitized.bytes
        if (sanitized.animations.length > 0) animationsByFile.set(m.file.toLowerCase(), sanitized.animations)
      }
      if (bytes.byteLength > DCL_MAX_FILE_BYTES) throw new ModelRefused(`${what} is over the 50 MB file limit`)
      got.set(m.file, bytes)
      sources.push({ file: m.file, url: m.url })
    } catch (e) {
      if (!(e instanceof ModelRefused)) console.error('[assemble] model fetch failed:', m.url, (e as Error)?.message ?? e)
      refused.push({ name: m.name, file: m.file, reason: e instanceof ModelRefused ? e.reason : 'Virvi could not download it' })
    }
  }
  return { got, animationsByFile, sources, refused }
}

async function finish(input: {
  pointers: string[]
  metadata: SceneMetadata
  existing: ContentRef[]
  newFiles: Map<string, Uint8Array>
  timestamp: number
  modelFiles: Map<string, Uint8Array>
  sources: Array<{ file: string; url: string }>
  refused: Assembled['refused']
  models: ModelNeed[]
  changed: boolean
}): Promise<Assembled> {
  const { entityId, files } = await buildEntity(input)
  const newFileSources = await Promise.all(
    input.sources.map(async (s) => ({ ...s, hash: await dclHash(input.modelFiles.get(s.file)!) })),
  )
  const deployedFiles = [...input.existing.map((e) => e.file), ...input.newFiles.keys()].sort()
  const deployed = new Set(deployedFiles.map((f) => f.toLowerCase()))
  let newBytes = 0
  for (const b of input.newFiles.values()) newBytes += b.byteLength
  return {
    entityId,
    files,
    pointers: input.pointers,
    deployedFiles,
    added: input.sources.map((s) => s.file).sort(),
    refused: input.refused,
    changed: input.changed,
    triangles: input.models.filter((m) => deployed.has(m.file.toLowerCase())).reduce((n, m) => n + (m.triangles ?? 0) * m.instances, 0),
    newBytes,
    newFileSources,
    existing: input.existing,
    metadata: input.metadata,
  }
}

/** A scene's own code (LIV-256): the built bundle that replaces the runtime's bin/index.js, and its version. */
export interface SceneCodeBundle { version: number; bundle: Uint8Array }
export const CODE_FILE = 'bin/index.js'

export async function assembleFresh(input: {
  /** LIV-256: the scene code version to deploy instead of the plain runtime. */
  code?: SceneCodeBundle | null
  metadata: SceneMetadata
  models: ModelNeed[]
  timestamp: number
  fetch?: ModelFetcher
  /** The scene's placed copies (placementsInScene), written to `virvi/placements.json`. */
  placements?: Placement[]
  /** Bundled assets & permissions for enabled interactive packs (Virvi-managed runtime only). */
  packAssets?: PackAssetPlan
}): Promise<Assembled> {
  const { got, animationsByFile, sources, refused } = await fetchModels(input.models, input.fetch ?? defaultModelFetcher)
  const packAssets = input.packAssets ?? EMPTY_PACK_ASSET_PLAN
  let metadata = withThumbnail(input.metadata, deployedThumbnail(input.models, new Set([...got.keys()].map((f) => f.toLowerCase()))))
  metadata = withPackPermissions(metadata, packAssets.requiredPermissions)
  const newFiles = new Map<string, Uint8Array>(await runtimeFiles())
  for (const [file, bytes] of packAssets.files) newFiles.set(file, bytes)
  if (input.code && metadata.virvi) {
    newFiles.set(CODE_FILE, input.code.bundle)
    metadata = { ...metadata, virvi: { ...metadata.virvi, code: input.code.version } }
  }
  newFiles.set('scene.json', new TextEncoder().encode(JSON.stringify(metadata)))
  for (const [file, bytes] of got) newFiles.set(file, bytes)
  const placements = placementsFile(withPlacementAnimations(input.placements ?? [], animationsByFile), newFiles.keys())
  if (placements) newFiles.set(PLACEMENTS_FILE, placements)
  return finish({
    pointers: metadata.scene.parcels,
    metadata,
    existing: [],
    newFiles,
    timestamp: input.timestamp,
    modelFiles: got,
    sources,
    refused,
    models: input.models,
    changed: true,
  })
}

const LEGACY_MODEL_DIR = 'models/vlm/' // virvi-rename: keep

/** True when `url` is on the pre-rename hosted domain (any subdomain). */
function onLegacyHost(url: string | undefined): boolean {
  try {
    return !!url && /(^|\.)vlm\.gg$/i.test(new URL(url).hostname) // virvi-rename: keep
  } catch {
    return false
  }
}

export async function assembleRedeploy(input: {
  /** LIV-256: the scene code version that should be live (null or absent: the plain runtime). */
  code?: SceneCodeBundle | null
  live: LiveEntity
  adopted: boolean
  models: ModelNeed[]
  timestamp: number
  fetch?: ModelFetcher
  /** The scene's name: a World Virvi built is redeployed under it when it differs from the live title. An adopted
   *  World keeps its own title, from the owner's scene.json. */
  title?: string
  /** The scene's own thumbnail file (ownThumbnailFile, lowercased): kept, and kept as navmapThumbnail, whatever its name. */
  ownThumbnail?: string | null
  /** The scene's placed copies (placementsInScene): `virvi/placements.json`, rewritten when the deploy goes ahead. */
  placements?: Placement[]
  /** LIV-135 part 1: a placements file that differs from the live one is itself a change to deploy (the daily drift
   *  redeploy, redeploy-sweep.ts). Without it a placements-only difference is no change, as the LIV-134 ruling says. */
  placementsDrift?: boolean
  /** Re-upload Virvi's runtime (or chosen Scene Code bundle) even when the live entity is already on the current version.
   *  Ignored for adopted / Creator Hub scenes whose code Virvi never replaces. */
  force?: boolean
  /** Bundled assets & permissions for enabled interactive packs (applied only to Virvi-managed scenes). */
  packAssets?: PackAssetPlan
  /** Known animation clip names from the prior live `virvi/placements.json`, keyed by lowercased `src`. */
  priorAnimations?: ReadonlyMap<string, string[]>
  /** Desired plot footprint & spawn (Virvi-managed scenes only): updates scene.json & pointers when resized. */
  plot?: { base: string; parcels: string[]; spawn: Vec3 & { editedFor?: string } }
}): Promise<Assembled> {
  const { live } = input
  const fetcher = input.fetch ?? defaultModelFetcher
  const have = new Set(live.content.map((c) => c.file.toLowerCase()))
  const missing = input.models.filter((m) => !have.has(m.file.toLowerCase()))
  const { got, animationsByFile, sources, refused } = await fetchModels(missing, fetcher)
  if (input.priorAnimations) {
    for (const [file, anims] of input.priorAnimations) {
      if (!animationsByFile.has(file) && anims.length > 0) animationsByFile.set(file, anims)
    }
  }

  let existing = live.content
  let metadata = live.metadata
  const newFiles = new Map<string, Uint8Array>(got)
  // Only a scene Virvi built (it carries the `virvi` block) gets Virvi's runtime; anything else is the owner's code.
  const forced = !!input.force && !input.adopted && !!live.metadata.virvi
  const upgrade = !input.adopted && !!live.metadata.virvi && (live.metadata.virvi.runtime < DCL_RUNTIME_VERSION || forced)
  if (upgrade) {
    // On runtime upgrades / forced redeploys, inspect already-deployed Virvi GLBs so any multi-target
    // CUBICSPLINE morph animations get sanitized to LINEAR and embedded animation clip names are recorded.
    const liveByLower = new Map(existing.map((c) => [c.file.toLowerCase(), c]))
    for (const m of input.models) {
      if (m.kind === 'thumbnail' || !isGlbFile(m.file)) continue
      const liveEntry = liveByLower.get(m.file.toLowerCase())
      if (!liveEntry) continue
      try {
        assertVirviHosted(m.url, 'Model')
        const raw = await fetcher(m.url)
        const sanitized = sanitizeGlbForDcl(raw)
        if (sanitized.animations.length > 0) animationsByFile.set(m.file.toLowerCase(), sanitized.animations)
        if (sanitized.modified && sanitized.bytes.byteLength <= DCL_MAX_FILE_BYTES) {
          const cleanHash = await dclHash(sanitized.bytes)
          if (cleanHash !== liveEntry.hash) {
            existing = existing.filter((c) => c.file.toLowerCase() !== m.file.toLowerCase())
            newFiles.set(m.file, sanitized.bytes)
            got.set(m.file, sanitized.bytes)
            sources.push({ file: m.file, url: m.url })
          }
        }
      } catch {
        // Best-effort inspection on already-deployed models: keep the live file untouched if fetch fails.
      }
    }
    for (const [file, bytes] of await runtimeFiles()) {
      existing = existing.filter((c) => c.file !== file)
      newFiles.set(file, bytes)
    }
    // Models deployed before the rename live under the old folder, which the current runtime never reads.
    existing = existing.filter((c) => !c.file.toLowerCase().startsWith(LEGACY_MODEL_DIR))
    const current = { apiUrl: config.publicUrl, wssUrl: config.publicUrl.replace(/^http/i, 'ws') }
    const prior = live.metadata.virvi!
    metadata = {
      ...live.metadata,
      virvi: {
        ...current,
        ...prior,
        // A World built against the pre-rename hosted API follows the current one; a self-hosted address stays.
        ...(onLegacyHost(prior.apiUrl) ? { apiUrl: current.apiUrl } : {}),
        ...(onLegacyHost(prior.wssUrl) ? { wssUrl: current.wssUrl } : {}),
        runtime: DCL_RUNTIME_VERSION,
      },
    }
  }
  // LIV-256: the scene's chosen code version replaces the runtime's bin/index.js; none puts the runtime's back
  let codeChanged = false
  if (!input.adopted && metadata.virvi) {
    const want = input.code?.version ?? null
    const have = typeof live.metadata.virvi?.code === 'number' ? live.metadata.virvi.code : null
    if (want !== have || (upgrade && want !== null)) {
      const bytes = input.code ? input.code.bundle : (await runtimeFiles()).get(CODE_FILE)
      if (bytes) {
        existing = existing.filter((c) => c.file !== CODE_FILE)
        newFiles.set(CODE_FILE, bytes)
        const { code: _was, ...rest } = metadata.virvi
        metadata = { ...metadata, virvi: want === null ? rest : { ...rest, code: want } }
        codeChanged = true
      }
    }
  }
  const renamed = !input.adopted && !!input.title && input.title !== metadata.display?.title
  if (renamed) metadata = { ...metadata, display: { ...metadata.display, title: input.title! } }
  // A spawn-only edit must not change the plot or pointers, or replace a spawn from a later live version.
  let plotChanged = false
  let spawnChanged = false
  if (!input.adopted && metadata.virvi && input.plot) {
    const sameSet = (a: readonly string[], b: readonly string[]) =>
      a.length === b.length && [...a].sort().join(';') === [...b].sort().join(';')
    const liveParcels = metadata.scene?.parcels ?? live.pointers
    const liveBase = metadata.scene?.base ?? live.pointers[0]
    if (
      liveBase !== input.plot.base ||
      !sameSet(liveParcels, input.plot.parcels) ||
      !sameSet(live.pointers, input.plot.parcels)
    ) {
      plotChanged = true
      metadata = {
        ...metadata,
        scene: { base: input.plot.base, parcels: input.plot.parcels },
        spawnPoints: [wizardSpawn(input.plot.spawn)],
      }
    } else if (input.plot.spawn.editedFor === live.id && live.id && metadata.worldConfiguration && editableSpawn(metadata)) {
      const point = wizardSpawn(input.plot.spawn)
      spawnChanged = !isDeepStrictEqual(metadata.spawnPoints[0], point)
      if (spawnChanged) metadata = { ...metadata, spawnPoints: [point] }
    }
  }
  // The thumbnail: every Virvi thumbnail file but the current one (and the scene's own) goes, and navmapThumbnail
  // follows what's deployed
  const own = input.ownThumbnail?.toLowerCase() ?? null
  const thumbFile = input.models.find((m) => m.kind === 'thumbnail' && !m.removed)?.file.toLowerCase()
  const kept = existing.filter((c) => !virviThumbnailFile(c.file, own) || c.file.toLowerCase() === thumbFile)
  const droppedThumbnail = kept.length !== existing.length
  existing = kept
  const before = metadata
  metadata = withThumbnail(metadata, deployedThumbnail(input.models, new Set([...existing.map((c) => c.file), ...got.keys()].map((f) => f.toLowerCase()))), own)
  // Virvi-managed scenes (`!adopted && metadata.virvi`): add newly needed interactive pack assets and drop removed ones.
  let packChanged = false
  if (!input.adopted && metadata.virvi && input.packAssets) {
    const wantedLower = new Set([...input.packAssets.files.keys()].map((f) => f.toLowerCase()))
    const keptPacks = existing.filter((c) => !isPackAssetFile(c.file) || wantedLower.has(c.file.toLowerCase()))
    if (keptPacks.length !== existing.length) {
      existing = keptPacks
      packChanged = true
    }
    const existingLower = new Set(existing.map((c) => c.file.toLowerCase()))
    for (const [file, bytes] of input.packAssets.files) {
      if (!existingLower.has(file.toLowerCase())) {
        newFiles.set(file, bytes)
        packChanged = true
      }
    }
    metadata = withPackPermissions(metadata, input.packAssets.requiredPermissions)
  }
  if (plotChanged || spawnChanged) {
    existing = existing.filter((c) => c.file.toLowerCase() !== 'scene.json')
    newFiles.set('scene.json', new TextEncoder().encode(JSON.stringify(metadata)))
  }
  // A scene that deploys gets its placements rewritten (kept by hash when the same); see the LIV-134 ruling. An adopted
  // scene too (LIV-135 part 3): the file sits beside the owner's, and nothing else of theirs changes for it.
  const prior = existing.find((c) => isPlacementsFile(c.file))
  const others = existing.filter((c) => !isPlacementsFile(c.file))
  const bytes = placementsFile(withPlacementAnimations(input.placements ?? [], animationsByFile), [...others.map((c) => c.file), ...newFiles.keys()])
  const same = bytes ? !!prior && prior.file === PLACEMENTS_FILE && prior.hash === (await dclHash(bytes)) : !prior
  const changed = got.size > 0 || upgrade || codeChanged || renamed || plotChanged || spawnChanged || droppedThumbnail || packChanged || metadata !== before || (!!input.placementsDrift && !same)
  if (changed) {
    existing = others
    if (bytes && same) existing.push(prior!)
    else if (bytes) newFiles.set(PLACEMENTS_FILE, bytes)
  }
  return finish({
    pointers: plotChanged && input.plot ? input.plot.parcels : live.pointers,
    metadata,
    existing,
    newFiles,
    timestamp: input.timestamp,
    modelFiles: got,
    sources,
    refused,
    models: input.models,
    changed,
  })
}

/** The scene's models an import adds to its built files: every one whose path the build doesn't already have. */
export function modelsBesideBuilt(models: ModelNeed[], builtPaths: Iterable<string>): ModelNeed[] {
  const built = new Set([...builtPaths].map((f) => f.toLowerCase()))
  return models.filter((m) => !built.has(m.file.toLowerCase()))
}

/**
 * An imported scene, built elsewhere: the entity is its built files plus the Virvi scene's models placed in-world (a
 * built file at the same path wins), every one new. Models are fetched and refused as in a redeploy. It replaces
 * whatever is live at its parcels, so nothing is kept from the live entity, and its code and scene.json are the owner's.
 * Virvi adds `virvi/placements.json` for the placed copies of the Virvi models the deployment holds (none: no file).
 */
export async function assembleImported(input: {
  files: Map<string, Uint8Array>
  metadata: SceneMetadata
  timestamp: number
  models?: ModelNeed[]
  fetch?: ModelFetcher
  /** The entity's pointers; scene.parcels by default. */
  pointers?: string[]
  /** The scene's placed copies (placementsInScene): `virvi/placements.json` for the Virvi models it ships (LIV-135). */
  placements?: Placement[]
}): Promise<Assembled> {
  const models = modelsBesideBuilt(input.models ?? [], input.files.keys())
  const { got, animationsByFile, sources, refused } = await fetchModels(models, input.fetch ?? defaultModelFetcher)
  // Virvi's own placements file is never taken from the upload; see the LIV-135 part 3 ruling
  const newFiles = new Map([...input.files].filter(([file]) => !isPlacementsFile(file)))
  for (const [file, bytes] of got) newFiles.set(file, bytes)
  const placements = placementsFile(withPlacementAnimations(input.placements ?? [], animationsByFile), newFiles.keys())
  if (placements) newFiles.set(PLACEMENTS_FILE, placements)
  // The owner's scene.json changes only when a thumbnail set in Virvi deploys with it: then only navmapThumbnail
  const thumb = deployedThumbnail(models, new Set([...got.keys()].map((f) => f.toLowerCase())))
  const metadata = thumb ? withThumbnail(input.metadata, thumb) : input.metadata
  const a = await finish({
    pointers: input.pointers ?? metadata.scene.parcels,
    metadata,
    existing: [],
    newFiles,
    timestamp: input.timestamp,
    modelFiles: got,
    sources,
    refused,
    models: input.models ?? [],
    changed: true,
  })
  return { ...a, deployedFiles: a.deployedFiles.map((f) => f.toLowerCase()).sort() }
}
