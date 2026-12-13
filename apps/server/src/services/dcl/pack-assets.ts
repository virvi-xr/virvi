/**
 * Static assets and scene.json permissions for Virvi-managed Decentraland Interactive Packs
 * (`dcl-cat-kit` and `dcl-lounge-kit` / `dcl-sittables`).
 *
 * Self-deployed / adopted scenes manage their own code and pack assets; only scenes running
 * Virvi's generic Decentraland runtime (`!adopted && metadata.virvi`) receive these files.
 */
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { and, eq } from 'drizzle-orm'
import { isInteractivePackElementProperties } from '@virvixr/shared'
import { db } from '../../db/connection.js'
import { sceneElementInstances, sceneElements, scenes } from '../../db/schema.js'

const require = createRequire(import.meta.url)

const CAT_COAT_MAP: Record<string, string> = {
  calico: 'smudge',
  tuxedo: 'faith',
  orange_tabby: 'tigger',
  void_black: 'smoky',
  nermal: 'nermal',
  tigger: 'tigger',
  smoky: 'smoky',
  cloud: 'cloud',
  faith: 'faith',
  haze: 'haze',
  smudge: 'smudge',
}

const CAT_PARTS = ['body', 'head', 'leg', 'lids', 'tail'] as const
const CAT_VOICES = ['brrrow-1', 'brrrow-2', 'brrrow-long', 'chatter', 'growl', 'hiss', 'mrra'] as const
const CAT_SHARED_FILES = [
  'cats/textures/41cdab3188bf.png',
  'sounds/purr.mp3',
  'sounds/psspsspss.mp3',
] as const

export const CAT_KIT_PREFIX = 'assets/dcl-cat-kit/'
export const LOUNGE_KIT_PREFIX = 'assets/dcl-sittables/'

export const PACK_ASSET_PREFIXES: ReadonlyArray<{ packId: string; name: string; prefix: string }> = [
  { packId: 'dcl-cat-kit', name: 'Companion Cat Kit', prefix: CAT_KIT_PREFIX },
  { packId: 'dcl-lounge-kit', name: 'Lounge & Seating Kit', prefix: LOUNGE_KIT_PREFIX },
]

export const SITTABLES_PERMISSIONS = [
  'ALLOW_TO_MOVE_PLAYER_INSIDE_SCENE',
  'ALLOW_TO_TRIGGER_AVATAR_EMOTE',
] as const

export interface PackAssetSummary {
  packId: string
  name: string
  files: string[]
  bytes: number
}

export interface PackAssetPlan {
  files: Map<string, Uint8Array>
  requiredPermissions: string[]
  packs: PackAssetSummary[]
}

export const EMPTY_PACK_ASSET_PLAN: PackAssetPlan = {
  files: new Map(),
  requiredPermissions: [],
  packs: [],
}

export function resolveCatCoatKey(coat: unknown): string {
  if (typeof coat !== 'string') return 'smudge'
  return CAT_COAT_MAP[coat.trim().toLowerCase()] ?? 'smudge'
}

export function resolveLoungeModelRelPath(config: Record<string, unknown>): string {
  const rawSeats = typeof config.seatCount === 'number' && Number.isFinite(config.seatCount) ? config.seatCount : 2
  if (rawSeats <= 1) return 'models/stools/backrest_barstool.glb'
  if (rawSeats === 2) return 'models/benches/metapetal-garden-bench.glb'
  return 'models/couches/silt-couch.glb'
}

export function isPackAssetFile(file: string): boolean {
  const low = file.toLowerCase()
  return low.startsWith(CAT_KIT_PREFIX) || low.startsWith(LOUNGE_KIT_PREFIX)
}

function packageAssetsDir(pkg: 'dcl-cat-kit' | 'dcl-sittables'): string {
  const pkgJson = require.resolve(`${pkg}/package.json`)
  return join(dirname(pkgJson), 'assets')
}

function safeRelative(rel: string): string | null {
  const clean = rel.replace(/\\/g, '/')
  if (!clean || clean.startsWith('/') || clean.includes('\0')) return null
  const segs = clean.split('/')
  if (segs.some((s) => s === '' || s === '.' || s === '..')) return null
  return segs.join('/')
}

/**
 * Reads a single pack asset file by its scene-relative path (`assets/dcl-cat-kit/...` or
 * `assets/dcl-sittables/...`). Returns null if the path is unknown or invalid.
 */
export async function readPackAssetFile(scenePath: string): Promise<Uint8Array | null> {
  const low = scenePath.toLowerCase()
  let pkg: 'dcl-cat-kit' | 'dcl-sittables'
  let rel: string
  if (low.startsWith(CAT_KIT_PREFIX)) {
    pkg = 'dcl-cat-kit'
    rel = scenePath.slice(CAT_KIT_PREFIX.length)
  } else if (low.startsWith(LOUNGE_KIT_PREFIX)) {
    pkg = 'dcl-sittables'
    rel = scenePath.slice(LOUNGE_KIT_PREFIX.length)
  } else {
    return null
  }
  const safe = safeRelative(rel)
  if (!safe) return null
  const root = resolve(packageAssetsDir(pkg))
  const abs = resolve(root, safe)
  if (!abs.startsWith(root + '/')) return null
  try {
    return new Uint8Array(await readFile(abs))
  } catch {
    return null
  }
}

/**
 * Computes every pack asset file and required scene permission needed by the scene's active preset.
 * Only enabled interactive pack elements with at least one enabled instance are included.
 */
export async function packAssetsInScene(sceneId: string): Promise<PackAssetPlan> {
  const rows = await db
    .select({
      id: sceneElements.id,
      properties: sceneElements.properties,
      instanceEnabled: sceneElementInstances.enabled,
    })
    .from(sceneElements)
    .innerJoin(scenes, eq(scenes.activePresetId, sceneElements.presetId))
    .innerJoin(sceneElementInstances, eq(sceneElementInstances.elementId, sceneElements.id))
    .where(and(eq(scenes.id, sceneId), eq(sceneElements.type, 'custom'), eq(sceneElements.enabled, true), eq(sceneElementInstances.enabled, true)))

  const catCoats = new Set<string>()
  const loungeModels = new Set<string>()

  for (const row of rows) {
    if (!isInteractivePackElementProperties(row.properties)) continue
    const cfg = (row.properties.config ?? {}) as Record<string, unknown>
    if (row.properties.interactivePackId === 'dcl-cat-kit') {
      catCoats.add(resolveCatCoatKey(cfg.coat))
    } else if (row.properties.interactivePackId === 'dcl-lounge-kit') {
      loungeModels.add(resolveLoungeModelRelPath(cfg))
    }
  }

  if (catCoats.size === 0 && loungeModels.size === 0) return EMPTY_PACK_ASSET_PLAN

  const files = new Map<string, Uint8Array>()
  const packs: PackAssetSummary[] = []
  const requiredPermissions: string[] = []

  if (catCoats.size > 0) {
    const rels = new Set<string>(CAT_SHARED_FILES)
    for (const coat of catCoats) {
      for (const part of CAT_PARTS) rels.add(`cats/${coat}-${part}.glb`)
      for (const voice of CAT_VOICES) rels.add(`sounds/${coat}-${voice}.mp3`)
    }
    const addedFiles: string[] = []
    let bytes = 0
    for (const rel of [...rels].sort()) {
      const scenePath = `${CAT_KIT_PREFIX}${rel}`
      const buf = await readPackAssetFile(scenePath)
      if (!buf) continue
      files.set(scenePath, buf)
      addedFiles.push(scenePath)
      bytes += buf.byteLength
    }
    if (addedFiles.length > 0) {
      packs.push({ packId: 'dcl-cat-kit', name: 'Companion Cat Kit', files: addedFiles, bytes })
    }
  }

  if (loungeModels.size > 0) {
    const addedFiles: string[] = []
    let bytes = 0
    for (const rel of [...loungeModels].sort()) {
      const scenePath = `${LOUNGE_KIT_PREFIX}${rel}`
      const buf = await readPackAssetFile(scenePath)
      if (!buf) continue
      files.set(scenePath, buf)
      addedFiles.push(scenePath)
      bytes += buf.byteLength
    }
    if (addedFiles.length > 0) {
      packs.push({ packId: 'dcl-lounge-kit', name: 'Lounge & Seating Kit', files: addedFiles, bytes })
      requiredPermissions.push(...SITTABLES_PERMISSIONS)
    }
  }

  return { files, requiredPermissions, packs }
}
