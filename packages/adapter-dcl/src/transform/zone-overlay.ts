// Admin-only in-world 3D visual indicator for Virvi City building boundaries & zoning.
// Purely client-side entities with NO colliders and castShadows: false, only spawned when
// a host or co-host explicitly toggles "Zones" on in Scene Layout — invisible to visitors
// and completely absent (0 entities) when toggled off.
import { engine, Entity, Transform, MeshRenderer, Material, TextShape, Billboard, BillboardMode } from '@dcl/sdk/ecs'
import { Color4, Vector3 } from '@dcl/sdk/math'
import {
  cityZoneLabel,
  zonePerimeterGeometry,
  type HUDCityBuilding,
  type HUDCityZone,
  type HUDCityZoneDraft,
} from '../city-zones.js'

const SELECTED_COLOR = Color4.create(1, 0.86, 0.22, 1)

const ZONE_COLORS: Record<HUDCityZone, Color4> = {
  storefront: Color4.create(0.22, 0.74, 0.97, 1),
  gallery: Color4.create(0.66, 0.55, 0.98, 1),
  music_venue: Color4.create(0.98, 0.75, 0.14, 1),
  club: Color4.create(0.91, 0.48, 0.98, 1),
  studio: Color4.create(0.2, 0.83, 0.6, 1),
  office: Color4.create(0.58, 0.64, 0.72, 1),
}

export class ZoneOverlay {
  private entities: Entity[] = []
  private lastKey = ''

  update(
    visible: boolean,
    buildings: readonly HUDCityBuilding[],
    selectedId: string | null,
    draft: HUDCityZoneDraft | null,
  ): void {
    if (!visible || buildings.length === 0) {
      this.clear()
      return
    }

    const key = buildings
      .map((b) => {
        const active = draft && draft.buildingId === b.id
        const a = active ? draft.area : b.area
        const z = active ? draft.zone : b.zone
        return `${b.id}:${b.id === selectedId ? 1 : 0}:${z}:${a.minX},${a.maxX},${a.minZ},${a.maxZ},${a.minY ?? ''},${a.maxY ?? ''}`
      })
      .join('|')

    if (key === this.lastKey) return
    this.clear()
    this.lastKey = key

    for (const b of buildings) {
      const isSelected = b.id === selectedId
      const activeDraft = draft && draft.buildingId === b.id ? draft : null
      const area = activeDraft ? activeDraft.area : b.area
      const zone = activeDraft ? activeDraft.zone : b.zone
      const color = isSelected ? SELECTED_COLOR : ZONE_COLORS[zone]
      const thickness = isSelected ? 0.08 : 0.045
      const height = isSelected ? 4.4 : 3.6
      const { bars, labelPosition } = zonePerimeterGeometry(area, { baseY: 0.08, height, thickness })

      for (const bar of bars) {
        const e = engine.addEntity()
        Transform.create(e, {
          position: Vector3.create(bar.position.x, bar.position.y, bar.position.z),
          scale: Vector3.create(bar.scale.x, bar.scale.y, bar.scale.z),
        })
        MeshRenderer.setBox(e)
        Material.setBasicMaterial(e, { diffuseColor: color, castShadows: false })
        this.entities.push(e)
      }

      const w = Math.round((area.maxX - area.minX) * 10) / 10
      const d = Math.round((area.maxZ - area.minZ) * 10) / 10
      const hasY = typeof area.minY === 'number' && typeof area.maxY === 'number' && area.maxY > area.minY
      const dims = hasY ? `${w}×${d}×${Math.round((area.maxY! - area.minY!) * 10) / 10}m` : `${w}×${d}m`
      const label = engine.addEntity()
      Transform.create(label, {
        position: Vector3.create(labelPosition.x, labelPosition.y, labelPosition.z),
      })
      Billboard.create(label, { billboardMode: BillboardMode.BM_Y })
      TextShape.create(label, {
        text: `${b.name}\n${cityZoneLabel(zone)} · ${dims}`,
        fontSize: isSelected ? 3.2 : 2.6,
        textColor: color,
        outlineWidth: 0.15,
        outlineColor: Color4.create(0.04, 0.05, 0.09, 1),
      })
      this.entities.push(label)
    }
  }

  clear(): void {
    for (const e of this.entities) engine.removeEntity(e)
    this.entities = []
    this.lastKey = ''
  }
}
