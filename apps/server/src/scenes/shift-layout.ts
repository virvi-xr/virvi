/**
 * Shifts all scene-local X/Z coordinates in a Virvi scene by `(dx, dz)` metres:
 * - Root `scene_element_instances` (`parent_instance_id IS NULL`) across ALL presets of the scene
 *   (child instances are positioned relative to their parent, so they follow automatically)
 * - Virvi City zoned buildings (`city_buildings.area`)
 * - Tenant edit areas (`scene_roles.area`)
 *
 * Used both when resizing a Decentraland World / Genesis City plot (expanding or shrinking West/South)
 * and when shifting a standalone build's layout from Scene Settings.
 */
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm'
import type { EditArea } from '@virvixr/shared'
import { db } from '../db/connection.js'
import { cityBuildings, sceneElementInstances, sceneElements, scenePresets, sceneRoles, scenes } from '../db/schema.js'
import { publishVenueEvent } from '../realtime/bus.js'

export interface LayoutShiftSummary {
  dx: number
  dz: number
  instancesShifted: number
  buildingsShifted: number
  roleAreasShifted: number
}

const roundCoord = (n: number) => {
  const r = Math.round(n * 1000) / 1000
  return Object.is(r, -0) ? 0 : r
}

/** Pure helper: shifts a stored instance position `{ x, y, z }` by `(dx, dz)` metres. */
export function shiftPosition(raw: unknown, dx: number, dz: number): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const pos = raw as Record<string, unknown>
  const x = typeof pos.x === 'number' && Number.isFinite(pos.x) ? pos.x : 0
  const y = typeof pos.y === 'number' && Number.isFinite(pos.y) ? pos.y : 0
  const z = typeof pos.z === 'number' && Number.isFinite(pos.z) ? pos.z : 0
  return { ...pos, x: roundCoord(x + dx), y, z: roundCoord(z + dz) }
}

/** Pure helper: shifts a 2D/3D EditArea `{ minX, maxX, minZ, maxZ, minY?, maxY? }` by `(dx, dz)` metres. */
export function shiftArea<T extends Pick<EditArea, 'minX' | 'maxX' | 'minZ' | 'maxZ'>>(area: T, dx: number, dz: number): T {
  return {
    ...area,
    minX: roundCoord(area.minX + dx),
    maxX: roundCoord(area.maxX + dx),
    minZ: roundCoord(area.minZ + dz),
    maxZ: roundCoord(area.maxZ + dz),
  }
}

type DbLike = Pick<typeof db, 'select' | 'update'>

/**
 * Shifts every root instance, zoned building, and tenant edit area in `sceneId` by `(dx, dz)` metres.
 * Run inside a transaction when paired with a destination plot update.
 */
export async function shiftSceneLayout(tx: DbLike, sceneId: string, dx: number, dz: number): Promise<LayoutShiftSummary> {
  if (dx === 0 && dz === 0) {
    return { dx: 0, dz: 0, instancesShifted: 0, buildingsShifted: 0, roleAreasShifted: 0 }
  }
  const now = new Date()

  // 1. All presets of the scene -> all elements -> all root instances (`parentInstanceId IS NULL`)
  const presetRows = await tx.select({ id: scenePresets.id }).from(scenePresets).where(eq(scenePresets.sceneId, sceneId))
  let instancesShifted = 0
  if (presetRows.length > 0) {
    const elementRows = await tx
      .select({ id: sceneElements.id })
      .from(sceneElements)
      .where(inArray(sceneElements.presetId, presetRows.map((p) => p.id)))
    if (elementRows.length > 0) {
      const rootInstances = await tx
        .select({ id: sceneElementInstances.id, position: sceneElementInstances.position })
        .from(sceneElementInstances)
        .where(and(inArray(sceneElementInstances.elementId, elementRows.map((e) => e.id)), isNull(sceneElementInstances.parentInstanceId)))
      for (const inst of rootInstances) {
        const nextPos = shiftPosition(inst.position ?? { x: 0, y: 0, z: 0 }, dx, dz)
        if (!nextPos) continue
        await tx
          .update(sceneElementInstances)
          .set({ position: nextPos, updatedAt: now })
          .where(eq(sceneElementInstances.id, inst.id))
        instancesShifted++
      }
    }
  }

  // 2. Virvi City zoned buildings
  const buildings = await tx
    .select({ id: cityBuildings.id, area: cityBuildings.area })
    .from(cityBuildings)
    .where(eq(cityBuildings.sceneId, sceneId))
  let buildingsShifted = 0
  for (const b of buildings) {
    if (!b.area || typeof b.area !== 'object') continue
    await tx
      .update(cityBuildings)
      .set({ area: shiftArea(b.area, dx, dz), updatedAt: now })
      .where(eq(cityBuildings.id, b.id))
    buildingsShifted++
  }

  // 3. Tenant edit areas (scene_roles.area)
  const roles = await tx
    .select({ id: sceneRoles.id, area: sceneRoles.area })
    .from(sceneRoles)
    .where(and(eq(sceneRoles.sceneId, sceneId), isNotNull(sceneRoles.area)))
  let roleAreasShifted = 0
  for (const r of roles) {
    if (!r.area || typeof r.area !== 'object') continue
    await tx
      .update(sceneRoles)
      .set({ area: shiftArea(r.area, dx, dz) })
      .where(eq(sceneRoles.id, r.id))
    roleAreasShifted++
  }

  return { dx, dz, instancesShifted, buildingsShifted, roleAreasShifted }
}

/** Notifies connected scene rooms & tenants after a layout shift so live clients refresh immediately. */
export async function broadcastLayoutShift(sceneId: string, summary: LayoutShiftSummary): Promise<void> {
  if (summary.instancesShifted > 0) {
    const [scene] = await db.select({ activePresetId: scenes.activePresetId }).from(scenes).where(eq(scenes.id, sceneId)).limit(1)
    if (scene?.activePresetId) {
      await publishVenueEvent({ type: 'preset_changed', sceneId, presetId: scene.activePresetId }).catch((err) => {
        console.error('[shift-layout] preset_changed broadcast failed:', err)
      })
    }
  }
  if (summary.roleAreasShifted > 0) {
    await publishVenueEvent({ type: 'grants_changed', sceneId }).catch((err) => {
      console.error('[shift-layout] grants_changed broadcast failed:', err)
    })
  }
}
