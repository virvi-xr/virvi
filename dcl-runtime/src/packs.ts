/**
 * Virvi-managed Decentraland Interactive Packs runtime (`dcl-cat-kit` & `dcl-lounge-kit` / `dcl-sittables`).
 *
 * Runs ONLY inside Virvi's generic deployed runtime (`dcl-runtime`), never inside self-deployed `@virvixr/dcl`
 * scenes, so self-deployed projects take zero extra bundle size. Assets (`assets/dcl-cat-kit/*`,
 * `assets/dcl-sittables/*`) are bundled automatically by Virvi's deployer when a pack is installed in the scene.
 */
import { engine } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { addCats, CAFE_CATS, defineFloors, rect, setSoundRoot, spot, type KitCat } from 'dcl-cat-kit'
import { currentSeat, FURNITURE, placeFurniture, setSittablesAssetRoot, type FurnitureModel, type PlacedFurniture } from 'dcl-sittables'
// @ts-ignore provided by the Decentraland runtime
import { getSceneInformation } from '~system/Runtime'

interface VirviWithPacks {
  readonly sceneId: string | null
  onInteractivePacksChanged?: (handler: (packs: unknown[]) => void) => () => void
}

const COAT_TO_CAT: Record<string, keyof typeof CAFE_CATS> = {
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

interface SceneBounds {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  files: Set<string>
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function vec3(raw: unknown, fallback: { x: number; y: number; z: number }) {
  if (!raw || typeof raw !== 'object') return fallback
  const r = raw as Record<string, unknown>
  return { x: num(r.x, fallback.x), y: num(r.y, fallback.y), z: num(r.z, fallback.z) }
}

function parseParcel(raw: string): [number, number] | null {
  const m = /^\s*(-?\d+)\s*,\s*(-?\d+)\s*$/.exec(raw)
  return m ? [Number(m[1]), Number(m[2])] : null
}

async function readSceneBounds(): Promise<SceneBounds> {
  const fallback: SceneBounds = { minX: 0.5, maxX: 15.5, minZ: 0.5, maxZ: 15.5, files: new Set() }
  try {
    const info = await getSceneInformation({})
    const files = new Set<string>(
      Array.isArray(info?.content)
        ? info.content.map((c: { file?: unknown }) => (typeof c?.file === 'string' ? c.file.toLowerCase() : '')).filter(Boolean)
        : [],
    )
    const meta = JSON.parse(info?.metadataJson || '{}') as { scene?: { base?: string; parcels?: string[] } }
    const base = typeof meta.scene?.base === 'string' ? parseParcel(meta.scene.base) : null
    const parcels = Array.isArray(meta.scene?.parcels)
      ? meta.scene.parcels.map(parseParcel).filter((p): p is [number, number] => !!p)
      : []
    if (!base || parcels.length === 0) return { ...fallback, files }
    let minPx = Infinity
    let maxPx = -Infinity
    let minPz = Infinity
    let maxPz = -Infinity
    for (const [px, pz] of parcels) {
      const dx = px - base[0]
      const dz = pz - base[1]
      if (dx < minPx) minPx = dx
      if (dx > maxPx) maxPx = dx
      if (dz < minPz) minPz = dz
      if (dz > maxPz) maxPz = dz
    }
    return {
      minX: minPx * 16 + 0.5,
      maxX: (maxPx + 1) * 16 - 0.5,
      minZ: minPz * 16 + 0.5,
      maxZ: (maxPz + 1) * 16 - 0.5,
      files,
    }
  } catch {
    return fallback
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function loungeModelFor(seatCount: number): FurnitureModel {
  if (seatCount <= 1) return FURNITURE.backrestStool
  if (seatCount === 2) return FURNITURE.gardenBench
  return FURNITURE.siltCouch
}

export function startManagedPacks(virvi: VirviWithPacks): void {
  setSittablesAssetRoot('assets/dcl-sittables/')
  setSoundRoot('assets/dcl-cat-kit/sounds')

  let catsInitialized = false
  let warnedMissingCats = false
  let warnedMissingLounge = false
  const placedLounge = new Map<string, { sig: string; placed: PlacedFurniture }>()
  let boundsPromise: Promise<SceneBounds> | null = null
  const getBounds = () => (boundsPromise ??= readSceneBounds())

  const removePlacedLounge = (key: string) => {
    const prev = placedLounge.get(key)
    if (!prev) return
    placedLounge.delete(key)
    try {
      engine.removeEntityWithChildren(prev.placed.entity)
    } catch {
      // ignore cleanup errors
    }
  }

  if (typeof virvi.onInteractivePacksChanged !== 'function') return
  virvi.onInteractivePacksChanged((rawPacks) => {
    void (async () => {
      const bounds = await getBounds()
      const hasContentManifest = bounds.files.size > 0

      // ── 1. Lounge & Seating Kit (`dcl-sittables`) ────────────────────────
      const nextLoungeKeys = new Set<string>()
      for (const item of rawPacks) {
        if (!item || typeof item !== 'object') continue
        const el = item as Record<string, unknown>
        if (el.enabled === false || el.interactivePackId !== 'dcl-lounge-kit') continue
        const elId = typeof el.sk === 'string' ? el.sk : ''
        if (!elId) continue
        const cfg = el.config && typeof el.config === 'object' ? (el.config as Record<string, unknown>) : {}
        const seatCount = Math.max(1, Math.min(6, Math.round(num(cfg.seatCount, 2))))
        const model = loungeModelFor(seatCount)
        const expectedFile = `assets/dcl-sittables/${model.file}`.toLowerCase()
        if (hasContentManifest && !bounds.files.has(expectedFile)) {
          if (!warnedMissingLounge) {
            warnedMissingLounge = true
            console.log('[Virvi] Lounge & Seating Kit assets are not deployed yet. Redeploy this scene from Sync & Worlds to activate them.')
          }
          continue
        }
        const instances = Array.isArray(el.instances) ? (el.instances as Array<Record<string, unknown>>) : []
        const active = instances.filter((i) => i && i.enabled !== false)
        const list = active.length > 0 ? active : [{ sk: 'default', position: { x: 8, y: 0, z: 8 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }]
        for (let idx = 0; idx < list.length; idx++) {
          const inst = list[idx]
          const instKey = `${elId}:${typeof inst.sk === 'string' ? inst.sk : idx}`
          nextLoungeKeys.add(instKey)
          const pos = vec3(inst.position, { x: 8, y: 0, z: 8 })
          const rot = vec3(inst.rotation, { x: 0, y: 0, z: 0 })
          const scl = vec3(inst.scale, { x: 1, y: 1, z: 1 })
          const sig = `${model.file}|${pos.x.toFixed(2)},${pos.y.toFixed(2)},${pos.z.toFixed(2)}|${rot.y.toFixed(1)}|${scl.x.toFixed(2)}`
          const existing = placedLounge.get(instKey)
          if (existing?.sig === sig) continue
          if (existing) removePlacedLounge(instKey)
          try {
            const placed = placeFurniture(model, {
              position: Vector3.create(pos.x, pos.y, pos.z),
              facing: rot.y,
              scale: scl.x > 0 ? scl.x : 1,
            })
            placedLounge.set(instKey, { sig, placed })
          } catch (err) {
            console.log('[Virvi] Could not place lounge seating:', String(err))
          }
        }
      }
      for (const oldKey of [...placedLounge.keys()]) {
        if (!nextLoungeKeys.has(oldKey)) removePlacedLounge(oldKey)
      }

      // ── 2. Companion Cat Kit (`dcl-cat-kit`, initialized once per session) ─
      if (catsInitialized) return
      const catEntries: Array<{
        coatKey: keyof typeof CAFE_CATS
        name: string
        pos: { x: number; y: number; z: number }
        radius: number
      }> = []

      for (const item of rawPacks) {
        if (!item || typeof item !== 'object') continue
        const el = item as Record<string, unknown>
        if (el.enabled === false || el.interactivePackId !== 'dcl-cat-kit') continue
        const cfg = el.config && typeof el.config === 'object' ? (el.config as Record<string, unknown>) : {}
        const coatRaw = typeof cfg.coat === 'string' ? cfg.coat.trim().toLowerCase() : 'calico'
        const coatKey = COAT_TO_CAT[coatRaw] ?? 'smudge'
        const expectedBody = `assets/dcl-cat-kit/cats/${coatKey}-body.glb`
        if (hasContentManifest && !bounds.files.has(expectedBody)) {
          if (!warnedMissingCats) {
            warnedMissingCats = true
            console.log('[Virvi] Companion Cat Kit assets are not deployed yet. Redeploy this scene from Sync & Worlds to bring your cats in-world.')
          }
          continue
        }
        const radius = clamp(num(cfg.wanderRadiusMeters, 4), 1.5, 16)
        const baseName = typeof el.name === 'string' && el.name.trim() ? el.name.trim() : CAFE_CATS[coatKey].name
        const instances = Array.isArray(el.instances) ? (el.instances as Array<Record<string, unknown>>) : []
        const active = instances.filter((i) => i && i.enabled !== false)
        const list = active.length > 0 ? active : [{ position: { x: 8, y: 0, z: 8 } }]
        for (const inst of list) {
          catEntries.push({ coatKey, name: baseName, pos: vec3(inst.position, { x: 8, y: 0, z: 8 }), radius })
        }
      }

      if (catEntries.length === 0) return
      catsInitialized = true

      try {
        const walkRects = catEntries.map((c) => {
          const x0 = clamp(c.pos.x - c.radius, bounds.minX, bounds.maxX - 1.5)
          const z0 = clamp(c.pos.z - c.radius, bounds.minZ, bounds.maxZ - 1.5)
          const x1 = clamp(c.pos.x + c.radius, x0 + 1.5, bounds.maxX)
          const z1 = clamp(c.pos.z + c.radius, z0 + 1.5, bounds.maxZ)
          return rect(x0, z0, x1, z1)
        })
        const spots = catEntries.map((c) => {
          const sx = clamp(c.pos.x, bounds.minX + 0.5, bounds.maxX - 0.5)
          const sz = clamp(c.pos.z, bounds.minZ + 0.5, bounds.maxZ - 0.5)
          return spot.bed(sx, sz)
        })
        // Add extra sunny/roam spots around each cat so they have places to stroll between
        for (const c of catEntries) {
          const off = Math.min(c.radius * 0.6, 2.5)
          const sx = clamp(c.pos.x + off, bounds.minX + 0.6, bounds.maxX - 0.6)
          const sz = clamp(c.pos.z + off, bounds.minZ + 0.6, bounds.maxZ - 0.6)
          spots.push(spot.sunny(sx, sz))
        }
        const usedKeys = new Set<string>()
        const cats: KitCat[] = catEntries.map((c, idx) => {
          const base = CAFE_CATS[c.coatKey]
          let key = base.key
          if (usedKeys.has(key)) key = `${base.key}-${idx + 1}`
          usedKeys.add(key)
          return {
            ...base,
            key,
            name: c.name,
            home: idx,
          }
        })
        const floorY = catEntries[0].pos.y
        const floors = defineFloors({
          floors: [{ name: 'ground', y: floorY, walk: walkRects }],
          spots,
        })
        addCats({ floors, cats, seats: () => currentSeat()?.position ?? null })
        console.log(`[Virvi] Spawned ${cats.length} Companion Cat Kit cat(s)`)
      } catch (err) {
        console.log('[Virvi] Companion Cat Kit failed to initialize:', String(err))
      }
    })()
  })
}
