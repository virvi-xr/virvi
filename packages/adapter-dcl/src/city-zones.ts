import type { EditArea } from '@virvixr/shared'

export const HUD_CITY_ZONES = ['storefront', 'music_venue', 'club', 'gallery', 'studio', 'office'] as const
export type HUDCityZone = (typeof HUD_CITY_ZONES)[number]

export interface HUDCityBuilding {
  id: string
  name: string
  zone: HUDCityZone
  status: string
  area: EditArea
  zoneRules: {
    allowAudio: boolean
    allowVideo: boolean
    allowModels: boolean
    allowImages: boolean
    maxItems: number
  }
}

export interface HUDCityZoneDraft {
  buildingId: string
  zone: HUDCityZone
  area: EditArea
  allowAudio: boolean
}

const ZONE_LABELS: Record<HUDCityZone, string> = {
  storefront: 'Storefront',
  music_venue: 'Music Venue',
  club: 'Club',
  gallery: 'Gallery',
  studio: 'Studio',
  office: 'Office',
}

export const HUD_ZONE_DEFAULT_AUDIO: Record<HUDCityZone, boolean> = {
  storefront: false,
  gallery: false,
  music_venue: true,
  club: true,
  studio: true,
  office: false,
}

const roundHalf = (n: number) => Math.round(n * 2) / 2
const round2 = (n: number) => Math.round(n * 100) / 100

export function cityZoneLabel(zone: string): string {
  return (ZONE_LABELS as Record<string, string>)[zone] ?? zone
}

export function nextCityZone(zone: HUDCityZone): HUDCityZone {
  const idx = HUD_CITY_ZONES.indexOf(zone)
  return HUD_CITY_ZONES[(idx + 1) % HUD_CITY_ZONES.length]
}

export function normalizeHudCityBuilding(raw: any): HUDCityBuilding | null {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || typeof raw.name !== 'string') return null
  const a = raw.area
  if (
    !a ||
    typeof a.minX !== 'number' ||
    typeof a.maxX !== 'number' ||
    typeof a.minZ !== 'number' ||
    typeof a.maxZ !== 'number'
  ) {
    return null
  }
  const zone: HUDCityZone = HUD_CITY_ZONES.includes(raw.zone) ? raw.zone : 'storefront'
  const r = raw.zoneRules && typeof raw.zoneRules === 'object' ? raw.zoneRules : {}
  return {
    id: raw.id,
    name: raw.name,
    zone,
    status: typeof raw.status === 'string' ? raw.status : 'available',
    area: { minX: a.minX, maxX: a.maxX, minZ: a.minZ, maxZ: a.maxZ },
    zoneRules: {
      allowAudio: typeof r.allowAudio === 'boolean' ? r.allowAudio : HUD_ZONE_DEFAULT_AUDIO[zone],
      allowVideo: typeof r.allowVideo === 'boolean' ? r.allowVideo : true,
      allowModels: typeof r.allowModels === 'boolean' ? r.allowModels : true,
      allowImages: typeof r.allowImages === 'boolean' ? r.allowImages : true,
      maxItems: typeof r.maxItems === 'number' ? r.maxItems : 40,
    },
  }
}

export function nudgeCityArea(
  area: EditArea,
  edge: 'minX' | 'maxX' | 'minZ' | 'maxZ',
  delta: number,
  minSpan = 1,
): EditArea {
  const next = { ...area }
  next[edge] = round2(next[edge] + delta)
  if (edge === 'minX' && next.minX > next.maxX - minSpan) next.minX = round2(next.maxX - minSpan)
  if (edge === 'maxX' && next.maxX < next.minX + minSpan) next.maxX = round2(next.minX + minSpan)
  if (edge === 'minZ' && next.minZ > next.maxZ - minSpan) next.minZ = round2(next.maxZ - minSpan)
  if (edge === 'maxZ' && next.maxZ < next.minZ + minSpan) next.maxZ = round2(next.minZ + minSpan)
  return next
}

/**
 * Updates either the SW (`min`) or NE (`max`) corner of an area from an admin's in-world position,
 * rounded to 0.5m and preserving at least 1m of span on both axes.
 */
export function setCornerFromPosition(
  area: EditArea,
  corner: 'min' | 'max',
  pos: { x: number; z: number },
  minSpan = 1,
): EditArea {
  const px = roundHalf(pos.x)
  const pz = roundHalf(pos.z)
  if (corner === 'min') {
    const maxX = px >= area.maxX - minSpan ? round2(px + minSpan) : area.maxX
    const maxZ = pz >= area.maxZ - minSpan ? round2(pz + minSpan) : area.maxZ
    return { minX: px, maxX, minZ: pz, maxZ }
  }
  const minX = px <= area.minX + minSpan ? round2(px - minSpan) : area.minX
  const minZ = pz <= area.minZ + minSpan ? round2(pz - minSpan) : area.minZ
  return { minX, maxX: px, minZ, maxZ: pz }
}

export function formatHudAreaSummary(area: EditArea): string {
  const w = round2(area.maxX - area.minX)
  const d = round2(area.maxZ - area.minZ)
  return `X ${area.minX}..${area.maxX} · Z ${area.minZ}..${area.maxZ} (${w}×${d}m)`
}

export interface ZoneBarSpec {
  position: { x: number; y: number; z: number }
  scale: { x: number; y: number; z: number }
}

/**
 * Computes the 12 thin wireframe bars (floor perimeter, corner posts, top perimeter)
 * plus floating label anchor for a 3D building zone boundary overlay.
 */
export function zonePerimeterGeometry(
  area: EditArea,
  opts?: { baseY?: number; height?: number; thickness?: number },
): { bars: ZoneBarSpec[]; labelPosition: { x: number; y: number; z: number } } {
  const baseY = opts?.baseY ?? 0.08
  const height = opts?.height ?? 4
  const t = opts?.thickness ?? 0.06
  const topY = baseY + height
  const midY = baseY + height / 2
  const cx = (area.minX + area.maxX) / 2
  const cz = (area.minZ + area.maxZ) / 2
  const spanX = Math.max(0.2, area.maxX - area.minX)
  const spanZ = Math.max(0.2, area.maxZ - area.minZ)

  const bars: ZoneBarSpec[] = [
    // Bottom perimeter (4)
    { position: { x: cx, y: baseY, z: area.minZ }, scale: { x: spanX + t, y: t, z: t } },
    { position: { x: cx, y: baseY, z: area.maxZ }, scale: { x: spanX + t, y: t, z: t } },
    { position: { x: area.minX, y: baseY, z: cz }, scale: { x: t, y: t, z: spanZ + t } },
    { position: { x: area.maxX, y: baseY, z: cz }, scale: { x: t, y: t, z: spanZ + t } },
    // Top perimeter (4)
    { position: { x: cx, y: topY, z: area.minZ }, scale: { x: spanX + t, y: t, z: t } },
    { position: { x: cx, y: topY, z: area.maxZ }, scale: { x: spanX + t, y: t, z: t } },
    { position: { x: area.minX, y: topY, z: cz }, scale: { x: t, y: t, z: spanZ + t } },
    { position: { x: area.maxX, y: topY, z: cz }, scale: { x: t, y: t, z: spanZ + t } },
    // Vertical corner posts (4)
    { position: { x: area.minX, y: midY, z: area.minZ }, scale: { x: t, y: height, z: t } },
    { position: { x: area.maxX, y: midY, z: area.minZ }, scale: { x: t, y: height, z: t } },
    { position: { x: area.minX, y: midY, z: area.maxZ }, scale: { x: t, y: height, z: t } },
    { position: { x: area.maxX, y: midY, z: area.maxZ }, scale: { x: t, y: height, z: t } },
  ]

  return {
    bars,
    labelPosition: { x: cx, y: topY + 0.65, z: cz },
  }
}
