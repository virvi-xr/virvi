/**
 * Snapshot of a scene's live preset for the downloadable backup: every placed item with its stored transform,
 * and every file it uses classified as bundled, referenced (licence forbids bundling) or linked.
 * Only reads; the code generator and project assembler consume the result.
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { eq, inArray } from 'drizzle-orm'
import { checkClickEvent, type ClickEvent, type Vec3 } from '@virvixr/shared'
import { isUuid } from '../../auth/scene-from.js'
import { db } from '../../db/connection.js'
import { assetLibraryItems, catalogPacks, mediaAssets, roomSets, scenePresets, scenes } from '../../db/schema.js'
import { withLiveStatus, normalizeUrl } from '../../streaming/live-status.js'
import { config } from '../../config.js'
import { serializePreset, type SerializedElement } from '../scene-serializer.js'

export type AssetUse = 'model' | 'texture' | 'video' | 'audio'
export type AssetPlan =
  | { kind: 'bundle'; url: string; path: string; use: AssetUse; attribution?: { pack: string; text: string } }
  | { kind: 'reference'; url: string; path: string; use: AssetUse; pack: string; license: string; sourceUrl: string }
  | { kind: 'link'; url: string; use: AssetUse }

export interface BakedItem {
  type: 'model' | 'image' | 'video' | 'sound' | 'ad_space'
  name: string
  position: Vec3
  rotation: Vec3
  scale: Vec3
  withCollisions: boolean
  /** Non-URL settings only; every URL lives in `assets`. */
  props: Record<string, unknown>
  /** Keyed by role: model, texture, offImage, liveSrc, `playlist.<n>`, audio, fallbackImage, clickSound. */
  assets: Record<string, AssetPlan>
  /** What clicking it does (LIV-126), as the live runtime runs it: the copy's own action, else the item's. */
  click?: ClickEvent
}

export interface BackupSnapshot {
  sceneName: string
  presetName: string
  otherPresets: string[]
  items: BakedItem[]
  skipped: { name: string; type: string; why: string }[]
  /** Names of baked items whose click action couldn't be carried over (incomplete, or on a screen showing ads). */
  withClickEvents: string[]
}

const NOT_SHOWN = 'not shown in Decentraland by Virvi today'
const FOLDER: Record<AssetUse, string> = { model: 'models', texture: 'images', video: 'videos', audio: 'sounds' }
const CATALOG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../catalog')

type Pack = Pick<typeof catalogPacks.$inferSelect, 'name' | 'license' | 'source' | 'sourceUrl'>
type Known =
  | { kind: 'bundle'; attribution?: { pack: string; text: string } }
  | { kind: 'reference'; pack: Pack; sourceRef: string | null }

const CATALOG_TAGS_DIR = resolve(CATALOG_DIR, 'tags')
const SAFE_TAG_SOURCE = /^[a-zA-Z0-9_-]{1,64}$/
const MAX_TAG_FILES_CACHE = 100
const MAX_FILENAME_LEN = 120

const tagFiles = new Map<string, { sourceRef: string; file: string }[]>()
function tagRows(source: string) {
  if (!SAFE_TAG_SOURCE.test(source)) return []
  let rows = tagFiles.get(source)
  if (!rows) {
    const filePath = resolve(CATALOG_TAGS_DIR, `${source}.json`)
    if (!filePath.startsWith(CATALOG_TAGS_DIR + sep)) return []
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
      rows = Array.isArray(parsed) ? parsed : []
    } catch (err) {
      console.error(`[backup] catalog tag file ${source}.json could not be read; reference links fall back to the pack page:`, (err as Error).message)
      rows = []
    }
    if (tagFiles.size >= MAX_TAG_FILES_CACHE) {
      const oldest = tagFiles.keys().next().value
      if (oldest !== undefined) tagFiles.delete(oldest)
    }
    tagFiles.set(source, rows)
  }
  return rows
}

function safePackSourceUrl(raw: string): string {
  const s = raw.trim()
  if (!s || /[\x00-\x1f\x7f]/.test(s)) return ''
  try {
    const u = new URL(s)
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return ''
    return s
  } catch {
    return ''
  }
}

/** Where a person finds the file: the pack's repo, at the tag file's path minus its leading repo folder. */
function sourceUrlFor(pack: Pack, sourceRef: string | null): string {
  const baseUrl = safePackSourceUrl(pack.sourceUrl)
  if (!baseUrl) return ''
  const file = sourceRef ? tagRows(pack.source).find((r) => r.sourceRef === sourceRef)?.file : undefined
  const segs = typeof file === 'string'
    ? file.split('/').slice(1).filter((seg) => seg && seg !== '.' && seg !== '..')
    : []
  const rest = segs.map(encodeURIComponent).join('/')
  return rest ? `${baseUrl.replace(/\/$/, '')}/blob/HEAD/${rest}` : baseUrl
}

/** Every URL the preset uses, trimmed. */
function urlsIn(s: ReturnType<typeof serializePreset>): string[] {
  const out = new Set<string>()
  const add = (v: unknown) => { const u = normalizeUrl(v); if (u) out.add(u) }
  for (const el of [...s.models, ...s.images, ...s.videos, ...s.sounds, ...s.adSpaces]) {
    for (const k of ['modelSrc', 'textureSrc', 'audioSrc', 'liveSrc', 'offImageSrc', 'fallbackImageSrc']) add(el[k])
    if (Array.isArray(el.playlist)) el.playlist.forEach(add)
  }
  return [...out]
}

/** Classification of the given URLs only (exact match); URLs we do not hold are absent. */
async function knownUrls(urls: string[]): Promise<Map<string, Known>> {
  const known = new Map<string, Known>()
  if (urls.length === 0) return known
  const rooms = await db.select({ url: roomSets.glbUrl }).from(roomSets).where(inArray(roomSets.glbUrl, urls))
  for (const r of rooms) known.set(r.url, { kind: 'bundle' })
  const media = await db.select({ url: mediaAssets.publicUrl }).from(mediaAssets).where(inArray(mediaAssets.publicUrl, urls))
  for (const m of media) if (m.url) known.set(m.url, { kind: 'bundle' })
  const lib = await db
    .select({
      url: assetLibraryItems.cdnUrl,
      sourceRef: assetLibraryItems.sourceRef,
      packName: catalogPacks.name,
      license: catalogPacks.license,
      attribution: catalogPacks.attribution,
      source: catalogPacks.source,
      sourceUrl: catalogPacks.sourceUrl,
    })
    .from(assetLibraryItems)
    .leftJoin(catalogPacks, eq(catalogPacks.id, assetLibraryItems.packId))
    .where(inArray(assetLibraryItems.cdnUrl, urls))
  for (const l of lib) {
    if (!l.url) continue
    if (l.license === null) known.set(l.url, { kind: 'bundle' })
    else if (l.license === 'mit') known.set(l.url, { kind: 'bundle', attribution: { pack: l.packName!, text: l.attribution! } })
    else known.set(l.url, { kind: 'reference', pack: { name: l.packName!, license: l.license, source: l.source!, sourceUrl: l.sourceUrl! }, sourceRef: l.sourceRef })
  }
  return known
}

function fileName(url: string, use: AssetUse): string {
  let base = ''
  try {
    base = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '')
  } catch {
    base = url.split(/[?#]/)[0].split('/').pop() ?? ''
  }
  base = base.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '')
  if (!base) base = use === 'model' ? 'model.glb' : 'file'
  if (base.length > MAX_FILENAME_LEN) {
    const dot = base.lastIndexOf('.')
    const ext = dot > 0 && base.length - dot <= 16 ? base.slice(dot) : ''
    base = base.slice(0, MAX_FILENAME_LEN - ext.length) + ext
  }
  if (use === 'model' && !/\.glb$/i.test(base)) base += '.glb'
  return base
}

/** Local path per distinct URL; a second distinct file with the same name gets -2, -3, … before the extension. */
function pathAllocator() {
  const byUrl = new Map<string, string>()
  const taken = new Set<string>()
  return (url: string, use: AssetUse): string => {
    const key = `${use}\u0000${url}`
    const have = byUrl.get(key)
    if (have) return have
    const name = fileName(url, use)
    const dot = name.lastIndexOf('.')
    const stem = dot > 0 ? name.slice(0, dot) : name
    const ext = dot > 0 ? name.slice(dot) : ''
    let n = 1
    let path = `${FOLDER[use]}/${name}`
    while (taken.has(path.toLowerCase())) path = `${FOLDER[use]}/${stem}-${++n}${ext}`
    taken.add(path.toLowerCase())
    byUrl.set(key, path)
    return path
  }
}

const isVirviHosted = (url: string): boolean => {
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:') return false
    return [config.cdnUrl, config.publicUrl].some((b) => {
      try { return !!b && new URL(b).host.toLowerCase() === u.host.toLowerCase() } catch { return false }
    })
  } catch {
    return false
  }
}

const hasClick = (v: unknown): boolean =>
  !!v && (typeof v !== 'object' || Object.keys(v as object).length > 0)

const vec = (v: unknown, d: Vec3): Vec3 => {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<Vec3>
  return { x: Number(o.x ?? d.x), y: Number(o.y ?? d.y), z: Number(o.z ?? d.z) }
}

const pick = (el: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(keys.filter((k) => el[k] !== undefined).map((k) => [k, el[k]]))

export async function backupSnapshot(sceneId: string): Promise<BackupSnapshot> {
  if (!isUuid(sceneId)) throw new Error('Scene not found')
  const scene = await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId) })
  if (!scene) throw new Error('Scene not found')
  const presets = await db.query.scenePresets.findMany({
    where: eq(scenePresets.sceneId, sceneId),
    with: { elements: { with: { instances: true } } },
    orderBy: scenePresets.createdAt,
  })
  const active = presets.find((p) => p.id === scene.activePresetId)
  const snap: BackupSnapshot = {
    sceneName: scene.name,
    presetName: active?.name ?? '',
    otherPresets: presets.filter((p) => p.id !== active?.id).map((p) => p.name),
    items: [],
    skipped: [],
    withClickEvents: [],
  }
  if (!active) return snap

  const s = await withLiveStatus(serializePreset(active))
  const known = await knownUrls(urlsIn(s))
  const alloc = pathAllocator()

  /** Plan for one URL; null when it cannot be carried (a model not hosted by Virvi). */
  const plan = (rawUrl: unknown, use: AssetUse): AssetPlan | null => {
    const url = normalizeUrl(rawUrl)
    if (!url) return null
    const k = known.get(url)
    if (k?.kind === 'bundle') return { kind: 'bundle', url, path: alloc(url, use), use, ...(k.attribution ? { attribution: k.attribution } : {}) }
    if (k?.kind === 'reference') {
      return { kind: 'reference', url, path: alloc(url, use), use, pack: k.pack.name, license: k.pack.license, sourceUrl: sourceUrlFor(k.pack, k.sourceRef) }
    }
    return use === 'model' ? null : { kind: 'link', url, use }
  }

  const baked = (type: BakedItem['type'], el: SerializedElement, inst: SerializedElement['instances'][number], props: Record<string, unknown>, assets: Record<string, AssetPlan>): BakedItem => {
    // The copy's own action wins unless it is NONE (packages/core src/managers/click.ts)
    const ownType = (inst.clickEvent as { type?: unknown } | undefined)?.type
    const raw = hasClick(inst.clickEvent) && ownType !== 0 ? inst.clickEvent : hasClick(el.clickEvent) ? el.clickEvent : undefined
    let click: ClickEvent | undefined
    let itemAssets = assets
    if (raw !== undefined) {
      const c = checkClickEvent(raw)
      // A screen showing ads keeps the ad's click there; sounds and ad spaces have nothing to click
      const adsMode = type === 'video' && !(props.isLive && props.enableLiveStream && assets.liveSrc) && (props.offType === 4 || props.offType === 5)
      const clickable = type === 'model' || type === 'image' || (type === 'video' && !adsMode)
      if (c.ok && c.value && clickable) {
        click = c.value
        if (click.sound) {
          const p = plan(click.sound, 'audio')
          if (p) itemAssets = { ...assets, clickSound: p }
        }
      } else if (!c.ok || (c.value && !clickable)) {
        if (!snap.withClickEvents.includes(el.name)) snap.withClickEvents.push(el.name)
      }
    }
    return {
      type, name: el.name,
      position: vec(inst.position, { x: 0, y: 0, z: 0 }),
      rotation: vec(inst.rotation, { x: 0, y: 0, z: 0 }),
      scale: vec(inst.scale, { x: 1, y: 1, z: 1 }),
      withCollisions: inst.withCollisions,
      props, assets: itemAssets,
      ...(click ? { click } : {}),
    }
  }

  const add = (el: SerializedElement, type: BakedItem['type'], build: () => { props: Record<string, unknown>; assets: Record<string, AssetPlan> } | { skip: string }) => {
    const live = el.instances.filter((i) => i.enabled)
    if (!el.enabled || live.length === 0) return
    const r = build()
    if ('skip' in r) {
      snap.skipped.push({ name: el.name, type, why: r.skip })
      return
    }
    for (const inst of live) snap.items.push(baked(type, el, inst, r.props, r.assets))
  }

  const put = (assets: Record<string, AssetPlan>, key: string, url: unknown, use: AssetUse) => {
    const p = plan(url, use)
    if (p) assets[key] = p
  }

  for (const el of s.models) {
    add(el, 'model', () => {
      const p = plan(el.modelSrc, 'model')
      if (!p) {
        const url = normalizeUrl(el.modelSrc)
        if (!url) return { skip: 'no model chosen' }
        return { skip: isVirviHosted(url) ? 'model file is not in the Virvi library or uploads, so it cannot be bundled' : 'model is not hosted by Virvi, so it cannot be bundled' }
      }
      return { props: {}, assets: { model: p } }
    })
  }
  for (const el of s.images) {
    add(el, 'image', () => {
      const assets: Record<string, AssetPlan> = {}
      put(assets, 'texture', el.textureSrc, 'texture')
      return { props: pick(el, ['emission', 'isTransparent', 'frame']), assets }
    })
  }
  for (const el of s.videos) {
    add(el, 'video', () => {
      const assets: Record<string, AssetPlan> = {}
      put(assets, 'liveSrc', el.liveSrc, 'video')
      put(assets, 'offImage', el.offImageSrc, 'texture')
      const list = Array.isArray(el.playlist) ? el.playlist : []
      list.forEach((u, i) => put(assets, `playlist.${i}`, u, 'video'))
      return { props: pick(el, ['isLive', 'enableLiveStream', 'offType', 'volume', 'emission', 'adShape', 'frame', 'stereoMode']), assets }
    })
  }
  for (const el of s.sounds) {
    add(el, 'sound', () => {
      const assets: Record<string, AssetPlan> = {}
      put(assets, 'audio', el.audioSrc, 'audio')
      return { props: pick(el, ['volume', 'sourceType']), assets }
    })
  }
  for (const el of s.adSpaces) {
    add(el, 'ad_space', () => {
      const assets: Record<string, AssetPlan> = {}
      put(assets, 'fallbackImage', el.fallbackImageSrc, 'texture')
      return { props: pick(el, ['shape', 'formats']), assets }
    })
  }
  for (const [list, type] of [[s.nfts, 'nft'], [s.widgets, 'widget'], [s.claimPoints, 'claim_point']] as const) {
    for (const el of list) {
      if (el.enabled && el.instances.some((i) => i.enabled)) snap.skipped.push({ name: el.name, type, why: NOT_SHOWN })
    }
  }
  return snap
}
