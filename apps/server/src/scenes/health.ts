import { eq } from 'drizzle-orm'
import { dclBudget, DCL_MAX_FILE_BYTES } from '@virvixr/shared'
import { db } from '../db/connection.js'
import { arSpaces, dclWorldDestinations, hyperfyWorlds } from '../db/schema.js'
import { frameEntitiesInScene, modelsInScene, type ModelNeed } from '../services/dcl/assemble.js'
import { PARCEL_MAX_BYTES_PER_PARCEL } from '../services/dcl/world-deployer.js'
import { measureMissing, statsFor } from './model-stats.js'

/**
 * A scene's performance budget (LIV-41): its triangles, entities, textures, texture memory and file size against
 * Decentraland's limits for each place it deploys to, plus separate budgets for Hyperfy, Meta Quest and Apple
 * Vision Pro (since standalone headsets have tighter GPU/VRAM budgets than desktop). The Decentraland numbers
 * match the deploy check (sceneLimitProblem, sceneTriangleWarning, the parcel size limit).
 */

export type BudgetState = 'within' | 'close' | 'over'
export type BudgetPlatform = 'decentraland' | 'hyperfy' | 'quest' | 'vision_pro'
/** From this share of a limit on, a metric is close to it. */
export const CLOSE_AT = 0.8
/** Decentraland's texture limit: log2(parcels + 1) × 10. Its explorer warns over it; the content server still takes it. */
export const dclTextureLimit = (parcels: number) => Math.floor(Math.log2(parcels + 1) * 10)
/** Decentraland's recommended largest texture side; bigger ones cost memory and are scaled down on many devices. */
export const DCL_TEXTURE_MAX_PX = 1024

const MB = 1024 * 1024

/** Per-platform recommended budgets for platforms without parcel-scaled limits (LIV-41). */
export const PLATFORM_LIMITS: Record<Exclude<BudgetPlatform, 'decentraland'>, {
  label: string
  note: string
  triangles: number
  entities: number
  bytes: number
  textureMemory: number
  textures: number
  maxTexturePx: number
}> = {
  hyperfy: {
    label: 'Hyperfy (Web)',
    note: 'Browser WebGL budget so visitors load quickly and keep smooth frame rates.',
    triangles: 250_000,
    entities: 400,
    bytes: 50 * MB,
    textureMemory: 128 * MB,
    textures: 40,
    maxTexturePx: 2048,
  },
  quest: {
    label: 'Meta Quest',
    note: 'Standalone mobile VR headset: tighter triangle, draw-call and texture memory limits for steady 72–90 fps.',
    triangles: 100_000,
    entities: 150,
    bytes: 30 * MB,
    textureMemory: 64 * MB,
    textures: 24,
    maxTexturePx: 1024,
  },
  vision_pro: {
    label: 'Apple Vision Pro',
    note: 'Standalone spatial computing: more headroom than Quest, still tighter than desktop GPU memory.',
    triangles: 200_000,
    entities: 250,
    bytes: 50 * MB,
    textureMemory: 128 * MB,
    textures: 36,
    maxTexturePx: 2048,
  },
}

export interface BudgetMetric {
  key: 'triangles' | 'entities' | 'bytes' | 'textures' | 'textureMemory'
  used: number
  /** null: no fixed limit here (a World's storage is per wallet, checked when deploying) */
  limit: number | null
  state: BudgetState
  /** Over this limit, a deploy is refused (entities, parcel size); triangles and headset budgets only warn */
  blocks: boolean
}

export interface BudgetContributor { elementId: string; name: string; copies: number; triangles: number | null; bytes: number | null; textureBytes: number | null; maxTexturePx: number | null }
export interface BudgetTarget { id: string | null; name: string; kind: 'world' | 'parcels' | 'none'; parcels: number; state: BudgetState; metrics: BudgetMetric[] }
export interface PlatformBudget {
  platform: BudgetPlatform
  label: string
  note: string
  /** True when the scene has a connected destination, world or AR space on this platform. */
  connected: boolean
  state: BudgetState
  metrics: BudgetMetric[]
  suggestions: string[]
}
export interface SceneHealth {
  state: BudgetState
  targets: BudgetTarget[]
  platforms: PlatformBudget[]
  byTriangles: BudgetContributor[]
  bySize: BudgetContributor[]
  /** Models with no triangle count or size yet, counted as 0 */
  unmeasured: number
  /** Models being measured right now (refresh to see them) */
  measuring: number
  /** Estimated GPU memory of every model's textures, each texture once */
  textureMemory: { bytes: number; textures: number }
  byTextureMemory: BudgetContributor[]
  frames: number
  suggestions: string[]
}

const stateOf = (used: number, limit: number | null): BudgetState =>
  limit === null ? 'within' : used > limit ? 'over' : used >= limit * CLOSE_AT ? 'close' : 'within'
const worst = (states: BudgetState[]): BudgetState => (states.includes('over') ? 'over' : states.includes('close') ? 'close' : 'within')

/** The budget of one place: `parcels` parcels, a World or Genesis City parcels. */
export function budgetFor(models: ModelNeed[], frames: number, target: { kind: BudgetTarget['kind']; parcels: number }): { state: BudgetState; metrics: BudgetMetric[] } {
  const budget = dclBudget(Math.max(1, target.parcels))
  const triangles = models.reduce((n, m) => n + (m.triangles ?? 0) * m.instances, 0)
  const entities = models.reduce((n, m) => n + m.instances, 0) + frames
  const bytes = models.reduce((n, m) => n + (m.bytes ?? 0), 0)
  const sizeLimit = target.kind === 'world' ? null : PARCEL_MAX_BYTES_PER_PARCEL * Math.max(1, target.parcels)
  // A texture is loaded once however many copies use it
  const textures = models.reduce((n, m) => n + (m.textures?.count ?? 0), 0)
  const textureLimit = dclTextureLimit(Math.max(1, target.parcels))
  const metrics: BudgetMetric[] = [
    { key: 'triangles', used: triangles, limit: budget.triangles, state: stateOf(triangles, budget.triangles), blocks: false },
    { key: 'entities', used: entities, limit: budget.entities, state: stateOf(entities, budget.entities), blocks: true },
    { key: 'bytes', used: bytes, limit: sizeLimit, state: stateOf(bytes, sizeLimit), blocks: sizeLimit !== null },
    { key: 'textures', used: textures, limit: textureLimit, state: stateOf(textures, textureLimit), blocks: false },
  ]
  return { state: worst(metrics.map((m) => m.state)), metrics }
}

const TOP = 5

/** What to do about it, in plain words: only for the metrics that are close or over. */
export function suggestionsFor(targets: BudgetTarget[], models: ModelNeed[], frames: number): string[] {
  const out: string[] = []
  const hot = (key: BudgetMetric['key']) => targets.some((t) => t.metrics.some((m) => m.key === key && m.state !== 'within'))
  if (hot('triangles')) {
    const heavy = [...models].filter((m) => m.triangles).sort((a, b) => b.triangles! * b.instances - a.triangles! * a.instances)[0]
    out.push(heavy
      ? `Use a lower-detail version of "${heavy.name}" (${heavy.triangles!.toLocaleString('en-US')} triangles${heavy.instances > 1 ? ` × ${heavy.instances} copies` : ''}), or place fewer copies of it.`
      : 'Use lower-detail models, or place fewer copies of the heaviest ones.')
  }
  if (hot('entities')) {
    out.push(frames > 0
      ? 'Remove copies you don\'t need, or turn off frames on images and screens (each framed copy adds 4 to 8 entities).'
      : 'Remove copies you don\'t need: every placed copy is an entity.')
  }
  if (hot('bytes')) {
    const big = [...models].filter((m) => m.bytes).sort((a, b) => b.bytes! - a.bytes!)[0]
    out.push(big
      ? `Make "${big.name}" smaller (${(big.bytes! / MB).toFixed(1)} MB): most of a model's size is usually its textures, so resize them to 1024 px or less and compress them.`
      : 'Make your largest models smaller: resize and compress their textures.')
  }
  if (hot('textures')) out.push('Use fewer textures: models that share one texture atlas load it once, and small details can be a colour instead of an image.')
  const huge = models.filter((m) => (m.textures?.maxPx ?? 0) > DCL_TEXTURE_MAX_PX).sort((a, b) => b.textures!.bytes - a.textures!.bytes)[0]
  if (huge) out.push(`"${huge.name}" has a ${huge.textures!.maxPx} px texture: Decentraland recommends ${DCL_TEXTURE_MAX_PX} px or less, and resizing it cuts its memory by about ${huge.textures!.maxPx >= 2 * DCL_TEXTURE_MAX_PX ? 'three quarters' : 'half'}.`)
  const tooBig = models.find((m) => (m.bytes ?? 0) > DCL_MAX_FILE_BYTES)
  if (tooBig) out.push(`"${tooBig.name}" is over Decentraland's ${DCL_MAX_FILE_BYTES / MB} MB limit for one file, so it can't deploy until it's smaller.`)
  return out
}

/** Platform-specific budget evaluation for Hyperfy, Meta Quest and Apple Vision Pro (LIV-41). */
export function platformBudgetFor(
  platform: Exclude<BudgetPlatform, 'decentraland'>,
  models: ModelNeed[],
  frames: number,
  connected: boolean,
): PlatformBudget {
  const cfg = PLATFORM_LIMITS[platform]
  const triangles = models.reduce((n, m) => n + (m.triangles ?? 0) * m.instances, 0)
  const entities = models.reduce((n, m) => n + m.instances, 0) + frames
  const bytes = models.reduce((n, m) => n + (m.bytes ?? 0), 0)
  const textures = models.reduce((n, m) => n + (m.textures?.count ?? 0), 0)
  const textureMemory = models.reduce((n, m) => n + (m.textures?.bytes ?? 0), 0)

  const metrics: BudgetMetric[] = [
    { key: 'triangles', used: triangles, limit: cfg.triangles, state: stateOf(triangles, cfg.triangles), blocks: false },
    { key: 'entities', used: entities, limit: cfg.entities, state: stateOf(entities, cfg.entities), blocks: false },
    { key: 'bytes', used: bytes, limit: cfg.bytes, state: stateOf(bytes, cfg.bytes), blocks: false },
    { key: 'textureMemory', used: textureMemory, limit: cfg.textureMemory, state: stateOf(textureMemory, cfg.textureMemory), blocks: false },
    { key: 'textures', used: textures, limit: cfg.textures, state: stateOf(textures, cfg.textures), blocks: false },
  ]

  const hot = (key: BudgetMetric['key']) => metrics.some((m) => m.key === key && m.state !== 'within')
  const suggestions: string[] = []
  if (hot('triangles')) {
    const heavy = [...models].filter((m) => m.triangles).sort((a, b) => b.triangles! * b.instances - a.triangles! * a.instances)[0]
    suggestions.push(heavy
      ? `For ${cfg.label}, decimate or swap "${heavy.name}" (${heavy.triangles!.toLocaleString('en-US')} triangles${heavy.instances > 1 ? ` × ${heavy.instances} copies` : ''}) to stay smooth.`
      : `Reduce total triangles for ${cfg.label} using lower-detail models or fewer copies.`)
  }
  if (hot('entities')) {
    suggestions.push(frames > 0
      ? `Reduce placed copies or turn off image/screen frames to cut draw calls on ${cfg.label}.`
      : `Merge static props or remove extra copies to lower draw calls on ${cfg.label}.`)
  }
  if (hot('textureMemory')) {
    const heavyTex = [...models].filter((m) => m.textures?.bytes).sort((a, b) => b.textures!.bytes - a.textures!.bytes)[0]
    suggestions.push(heavyTex
      ? `"${heavyTex.name}" uses ${(heavyTex.textures!.bytes / MB).toFixed(1)} MB of texture memory: resize its textures to ${cfg.maxTexturePx} px or compress with KTX2/WebP for ${cfg.label}.`
      : `Compress or downscale textures to fit ${cfg.label}'s ${(cfg.textureMemory / MB).toFixed(0)} MB graphics memory budget.`)
  }
  if (hot('bytes')) {
    const big = [...models].filter((m) => m.bytes).sort((a, b) => b.bytes! - a.bytes!)[0]
    suggestions.push(big
      ? `Shrink "${big.name}" (${(big.bytes! / MB).toFixed(1)} MB) with Draco mesh compression and smaller textures for faster ${cfg.label} loading.`
      : `Compress your largest GLBs so the scene loads quickly on ${cfg.label}.`)
  }
  if (hot('textures')) {
    suggestions.push(`Combine materials into shared texture atlases to stay within ${cfg.label}'s ${cfg.textures}-texture budget.`)
  }
  const oversized = models.filter((m) => (m.textures?.maxPx ?? 0) > cfg.maxTexturePx).sort((a, b) => b.textures!.bytes - a.textures!.bytes)[0]
  if (oversized) {
    suggestions.push(`"${oversized.name}" has a ${oversized.textures!.maxPx} px texture; ${cfg.label} runs best at ${cfg.maxTexturePx} px or smaller.`)
  }

  return {
    platform,
    label: cfg.label,
    note: cfg.note,
    connected,
    state: worst(metrics.map((m) => m.state)),
    metrics,
    suggestions,
  }
}

const contributor = (m: ModelNeed): BudgetContributor => ({
  elementId: m.elementId, name: m.name, copies: m.instances, triangles: m.triangles, bytes: m.bytes,
  textureBytes: m.textures?.bytes ?? null, maxTexturePx: m.textures?.maxPx ?? null,
})

export async function sceneHealth(sceneId: string): Promise<SceneHealth> {
  const [all, frames, dests, hWorlds, spaces] = await Promise.all([
    modelsInScene(sceneId),
    frameEntitiesInScene(sceneId),
    db.query.dclWorldDestinations.findMany({ where: eq(dclWorldDestinations.sceneId, sceneId), columns: { id: true, kind: true, worldName: true, base: true, parcels: true } }),
    db.query.hyperfyWorlds.findMany({ where: eq(hyperfyWorlds.sceneId, sceneId), columns: { id: true } }),
    db.query.arSpaces.findMany({ where: eq(arSpaces.sceneId, sceneId), columns: { id: true } }),
  ])
  const targets: BudgetTarget[] = dests.length
    ? dests.map((d) => ({ id: d.id, name: d.worldName ?? `Parcels at ${d.base}`, kind: d.kind, parcels: d.parcels.length, ...budgetFor(all, frames, { kind: d.kind, parcels: d.parcels.length }) }))
    : [{ id: null, name: 'One parcel', kind: 'none', parcels: 1, ...budgetFor(all, frames, { kind: 'none', parcels: 1 }) }]
  const models = all.filter((m) => m.kind !== 'thumbnail')
  const dclState = worst(targets.map((t) => t.state))
  const dclSuggestions = suggestionsFor(targets, all, frames)
  const platforms: PlatformBudget[] = [
    {
      platform: 'decentraland',
      label: 'Decentraland',
      note: 'Parcel-scaled limits for Genesis City and Decentraland Worlds.',
      connected: dests.length > 0,
      state: dclState,
      metrics: targets[0]?.metrics ?? [],
      suggestions: dclSuggestions,
    },
    platformBudgetFor('hyperfy', models, frames, hWorlds.length > 0),
    platformBudgetFor('quest', models, frames, spaces.length > 0),
    platformBudgetFor('vision_pro', models, frames, spaces.length > 0),
  ]
  // Models never measured are measured now, in the background: the next look has them
  const measuring = measureMissing(models.filter((m) => m.textures == null).map((m) => m.url), await statsFor(models.map((m) => m.url)))
  return {
    state: dclState,
    targets,
    platforms,
    byTriangles: models.filter((m) => m.triangles).sort((a, b) => b.triangles! * b.instances - a.triangles! * a.instances).slice(0, TOP).map(contributor),
    bySize: all.filter((m) => m.bytes).sort((a, b) => b.bytes! - a.bytes!).slice(0, TOP).map(contributor),
    unmeasured: models.filter((m) => m.triangles == null || m.bytes == null).length,
    measuring,
    textureMemory: { bytes: models.reduce((n, m) => n + (m.textures?.bytes ?? 0), 0), textures: models.reduce((n, m) => n + (m.textures?.count ?? 0), 0) },
    byTextureMemory: models.filter((m) => m.textures?.bytes).sort((a, b) => b.textures!.bytes - a.textures!.bytes).slice(0, TOP).map(contributor),
    frames,
    suggestions: dclSuggestions,
  }
}
