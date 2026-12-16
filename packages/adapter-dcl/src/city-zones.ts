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

const DEFAULT_HUD_ZONE_HEIGHT = 8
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
  const hasY = typeof a.minY === 'number' && typeof a.maxY === 'number' && a.maxY > a.minY
  const zone: HUDCityZone = HUD_CITY_ZONES.includes(raw.zone) ? raw.zone : 'storefront'
  const r = raw.zoneRules && typeof raw.zoneRules === 'object' ? raw.zoneRules : {}
  return {
    id: raw.id,
    name: raw.name,
    zone,
    status: typeof raw.status === 'string' ? raw.status : 'available',
    area: hasY
      ? { minX: a.minX, maxX: a.maxX, minZ: a.minZ, maxZ: a.maxZ, minY: a.minY, maxY: a.maxY }
      : { minX: a.minX, maxX: a.maxX, minZ: a.minZ, maxZ: a.maxZ },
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
  edge: 'minX' | 'maxX' | 'minZ' | 'maxZ' | 'minY' | 'maxY',
  delta: number,
  minSpan = 1,
): EditArea {
  const next: EditArea = { ...area }
  if (edge === 'minY' || edge === 'maxY') {
    next.minY = typeof next.minY === 'number' ? next.minY : 0
    next.maxY = typeof next.maxY === 'number' ? next.maxY : DEFAULT_HUD_ZONE_HEIGHT
    next[edge] = round2(next[edge]! + delta)
    if (edge === 'minY' && next.minY > next.maxY - minSpan) next.minY = round2(next.maxY - minSpan)
    if (edge === 'maxY' && next.maxY < next.minY + minSpan) next.maxY = round2(next.minY + minSpan)
    return next
  }
  next[edge] = round2(next[edge] + delta)
  if (edge === 'minX' && next.minX > next.maxX - minSpan) next.minX = round2(next.maxX - minSpan)
  if (edge === 'maxX' && next.maxX < next.minX + minSpan) next.maxX = round2(next.minX + minSpan)
  if (edge === 'minZ' && next.minZ > next.maxZ - minSpan) next.minZ = round2(next.maxZ - minSpan)
  if (edge === 'maxZ' && next.maxZ < next.minZ + minSpan) next.maxZ = round2(next.minZ + minSpan)
  return next
}

/**
 * Updates either the SW (`min`) or NE (`max`) corner of an area from an admin's in-world position,
 * rounded to 0.5m and preserving at least 1m of span on both axes (and keeping any vertical bounds).
 */
export function setCornerFromPosition(
  area: EditArea,
  corner: 'min' | 'max',
  pos: { x: number; z: number },
  minSpan = 1,
): EditArea {
  const px = roundHalf(pos.x)
  const pz = roundHalf(pos.z)
  const yPart =
    typeof area.minY === 'number' && typeof area.maxY === 'number'
      ? { minY: area.minY, maxY: area.maxY }
      : {}
  if (corner === 'min') {
    const maxX = px >= area.maxX - minSpan ? round2(px + minSpan) : area.maxX
    const maxZ = pz >= area.maxZ - minSpan ? round2(pz + minSpan) : area.maxZ
    return { minX: px, maxX, minZ: pz, maxZ, ...yPart }
  }
  const minX = px <= area.minX + minSpan ? round2(px - minSpan) : area.minX
  const minZ = pz <= area.minZ + minSpan ? round2(pz - minSpan) : area.minZ
  return { minX, maxX: px, minZ, maxZ: pz, ...yPart }
}

export function formatHudAreaSummary(area: EditArea): string {
  const w = round2(area.maxX - area.minX)
  const d = round2(area.maxZ - area.minZ)
  if (typeof area.minY === 'number' && typeof area.maxY === 'number') {
    return `X ${area.minX}..${area.maxX} · Z ${area.minZ}..${area.maxZ} · Y ${area.minY}..${area.maxY}m`
  }
  return `X ${area.minX}..${area.maxX} · Z ${area.minZ}..${area.maxZ} (${w}×${d}m)`
}

export interface ZoneBarSpec {
  position: { x: number; y: number; z: number }
  scale: { x: number; y: number; z: number }
}

/**
 * Computes the 12 thin wireframe bars (floor perimeter, corner posts, ceiling perimeter)
 * plus floating label anchor for a 3D building zone boundary overlay.
 * When area.minY / area.maxY are set, renders the exact configured vertical volume.
 */
export function zonePerimeterGeometry(
  area: EditArea,
  opts?: { baseY?: number; height?: number; thickness?: number },
): { bars: ZoneBarSpec[]; labelPosition: { x: number; y: number; z: number } } {
  const hasY = typeof area.minY === 'number' && typeof area.maxY === 'number' && area.maxY > area.minY
  const baseY = hasY ? (area.minY === 0 ? 0.08 : area.minY!) : (opts?.baseY ?? 0.08)
  const topY = hasY ? area.maxY! : baseY + (opts?.height ?? 4)
  const height = Math.max(0.2, topY - baseY)
  const t = opts?.thickness ?? 0.06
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
