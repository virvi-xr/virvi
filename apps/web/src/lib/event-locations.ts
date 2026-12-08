/**
 * Extensible World / Metaverse Registry & Multi-Location Event types/helpers (LIV-289).
 */

export type MetaversePlatformCategory =
  | 'virvi'
  | 'web3'
  | 'webxr'
  | 'vr'
  | 'gaming'
  | 'spatial'
  | 'stream'
  | 'physical'
  | 'custom'

export interface MetaversePlatform {
  id: string
  slug: string
  name: string
  category: MetaversePlatformCategory
  homepageUrl: string | null
  iconUrl: string | null
  accentColor: string | null
  joinUrlTemplate: string | null
  joinHint: string | null
  verified: boolean
  createdByUserId: string | null
  createdAt: string
}

export interface EventLocationMetadata {
  kind?: 'parcels' | 'world' | 'slurl' | 'url' | 'physical'
  x?: number
  y?: number
  worldName?: string
  address?: string
  city?: string
}

export interface DerivedEventLocation {
  sourceKey: string
  sceneId: string
  sceneName: string
  platformSlug: string
  platformName: string
  accentColor: string | null
  label: string
  joinUrl: string | null
  metadata: EventLocationMetadata | null
  hidden: boolean
}

export interface ExplicitEventLocation {
  id: string
  eventId: string
  platformId: string | null
  platformSlug: string
  platformName: string
  accentColor: string | null
  customPlatformName: string | null
  label: string | null
  joinUrl: string | null
  metadata: EventLocationMetadata | null
  sortOrder: number
  isPrimary: boolean
}

export interface EventLocationsBundle {
  derived: DerivedEventLocation[]
  explicit: ExplicitEventLocation[]
  hiddenDerived: string[]
}

export interface ExplicitLocationDraft {
  platformId: string | null
  platformSlug: string
  platformName: string
  accentColor: string | null
  customPlatformName: string | null
  label: string
  joinUrl: string
  metadata: EventLocationMetadata | null
  isPrimary: boolean
}

export const PLATFORM_CATEGORY_ORDER: readonly MetaversePlatformCategory[] = [
  'virvi',
  'web3',
  'webxr',
  'vr',
  'gaming',
  'spatial',
  'stream',
  'physical',
  'custom',
]

export const PLATFORM_CATEGORY_LABELS: Record<MetaversePlatformCategory, string> = {
  virvi: 'Virvi-Integrated Worlds',
  web3: 'Web3 Worlds',
  webxr: 'WebXR & Open Metaverse',
  vr: 'Social VR',
  gaming: 'Gaming Platforms',
  spatial: '2D & Spatial Web',
  stream: 'Livestream & Audio Stages',
  physical: 'Physical / In-Person / AR',
  custom: 'Community & Custom Worlds',
}

const PARCEL_RE = /^(-?\d{1,4})\s*,\s*(-?\d{1,4})$/
const WORLD_RE = /^[a-z0-9][a-z0-9-]{0,62}(\.[a-z0-9-]{1,63})+$/i

export function buildDclPlayUrlFromInput(mode: 'parcels' | 'world', value: string): {
  joinUrl: string | null
  metadata: EventLocationMetadata | null
  label: string | null
  error: string | null
} {
  const trimmed = value.trim()
  if (!trimmed) {
    return { joinUrl: null, metadata: null, label: null, error: mode === 'world' ? 'Enter a World name (e.g. myworld.dcl.eth).' : 'Enter parcel coordinates (e.g. 10,-20).' }
  }
  if (mode === 'parcels') {
    const m = PARCEL_RE.exec(trimmed)
    if (!m) return { joinUrl: null, metadata: null, label: null, error: 'Use x,y coordinates like 10,-20.' }
    const x = Number(m[1])
    const y = Number(m[2])
    const label = `${x},${y}`
    return {
      joinUrl: `https://decentraland.org/play/?position=${encodeURIComponent(label)}`,
      metadata: { kind: 'parcels', x, y },
      label,
      error: null,
    }
  }
  const worldName = trimmed.toLowerCase()
  if (!WORLD_RE.test(worldName)) {
    return { joinUrl: null, metadata: null, label: null, error: 'Enter a Decentraland World like myworld.dcl.eth.' }
  }
  return {
    joinUrl: `https://decentraland.org/play/?realm=${encodeURIComponent(worldName)}`,
    metadata: { kind: 'world', worldName },
    label: worldName,
    error: null,
  }
}

export function groupPlatformsByCategory(platforms: MetaversePlatform[], query: string): Array<{
  category: MetaversePlatformCategory
  label: string
  items: MetaversePlatform[]
}> {
  const q = query.trim().toLowerCase()
  const filtered = q
    ? platforms.filter((p) =>
        p.name.toLowerCase().includes(q) ||
        p.slug.toLowerCase().includes(q) ||
        (PLATFORM_CATEGORY_LABELS[p.category] ?? '').toLowerCase().includes(q),
      )
    : platforms
  const byCat = new Map<MetaversePlatformCategory, MetaversePlatform[]>()
  for (const p of filtered) {
    const list = byCat.get(p.category) ?? []
    list.push(p)
    byCat.set(p.category, list)
  }
  return PLATFORM_CATEGORY_ORDER
    .filter((c) => (byCat.get(c)?.length ?? 0) > 0)
    .map((c) => ({ category: c, label: PLATFORM_CATEGORY_LABELS[c], items: byCat.get(c)! }))
}
