/**
 * Interactive Scene Packs ("Kits") Manifest & Registry (LIV-304).
 *
 * Standardizes reusable interactive feature packs (such as `dcl-boardgame-kit`, `dcl-lounge-kit`,
 * and `dcl-cat-kit`) so creators can browse, install, place, configure, and remove multiplayer
 * mini-games and interactive behaviors inside their Virvi spaces without coding from scratch.
 */

export type InteractivePackCategory = 'games' | 'social' | 'companions' | 'stage'

export type InteractivePackPlatform = 'decentraland' | 'hyperfy' | 'virvi'

export type InteractivePackConfigField =
  | {
      key: string
      label: string
      description?: string
      type: 'boolean'
      defaultValue: boolean
    }
  | {
      key: string
      label: string
      description?: string
      type: 'number'
      defaultValue: number
      min: number
      max: number
      step?: number
    }
  | {
      key: string
      label: string
      description?: string
      type: 'select'
      defaultValue: string
      options: ReadonlyArray<{ value: string; label: string }>
    }

export interface InteractivePackVariant {
  id: string
  name: string
  summary: string
  /** Recommended table/footprint size in meters (width, depth, height). */
  footprintMeters: { width: number; depth: number; height: number }
  /** Estimated Decentraland triangle budget for one placed instance. */
  estimatedTriangles: number
  /** Maximum active seated players (0 for ambient/non-player kits). */
  maxPlayers: number
  /** Whether spectators in the same scene see live synced state. */
  spectatorsSupported: boolean
  /** Optional boardgame engine key when backed by `@virvixr/shared` boardgames. */
  boardgameId?: 'chess' | 'checkers' | 'battleship'
  configFields: ReadonlyArray<InteractivePackConfigField>
}

export interface InteractivePackManifest {
  id: string
  packageName: string
  version: string
  name: string
  tagline: string
  description: string
  category: InteractivePackCategory
  platforms: ReadonlyArray<InteractivePackPlatform>
  multiplayerSync: boolean
  variants: ReadonlyArray<InteractivePackVariant>
}

export interface InteractivePackElementProperties {
  interactivePackId: string
  variantId: string
  packVersion: string
  config: Record<string, boolean | number | string>
}

const BOARD_THEME_FIELD: InteractivePackConfigField = {
  key: 'tableTheme',
  label: 'Table Theme',
  description: 'Visual style of the tabletop and pieces',
  type: 'select',
  defaultValue: 'classic_wood',
  options: [
    { value: 'classic_wood', label: 'Classic Wood' },
    { value: 'obsidian_neon', label: 'Obsidian Neon' },
    { value: 'marble_ivory', label: 'Marble & Ivory' },
  ],
}

const TURN_TIMER_FIELD: InteractivePackConfigField = {
  key: 'turnTimerSeconds',
  label: 'Turn Timer (seconds)',
  description: '0 disables the per-turn clock',
  type: 'number',
  defaultValue: 0,
  min: 0,
  max: 600,
  step: 15,
}

const ALLOW_SPECTATORS_FIELD: InteractivePackConfigField = {
  key: 'allowSpectators',
  label: 'Allow Spectators',
  description: 'Let nearby visitors watch the live match',
  type: 'boolean',
  defaultValue: true,
}

export const INTERACTIVE_SCENE_PACKS: ReadonlyArray<InteractivePackManifest> = [
  {
    id: 'dcl-boardgame-kit',
    packageName: 'dcl-boardgame-kit',
    version: '1.0.0',
    name: 'Board Game Kit',
    tagline: 'Drop-in multiplayer Chess, Checkers, and Battleship tables',
    description:
      'Turn any lounge, plaza, or venue into a playable tabletop hangout with synced 3D boards, legal-move validation, turn clocks, spectator views, and one-click rematches.',
    category: 'games',
    platforms: ['decentraland', 'hyperfy', 'virvi'],
    multiplayerSync: true,
    variants: [
      {
        id: 'chess',
        name: 'Chess Table',
        summary: 'Full standard Chess with legal-move validation, castling, en passant, promotion, checkmate & stalemate detection.',
        footprintMeters: { width: 1.6, depth: 1.6, height: 0.9 },
        estimatedTriangles: 2400,
        maxPlayers: 2,
        spectatorsSupported: true,
        boardgameId: 'chess',
        configFields: [BOARD_THEME_FIELD, TURN_TIMER_FIELD, ALLOW_SPECTATORS_FIELD],
      },
      {
        id: 'checkers',
        name: 'Checkers Table',
        summary: 'Classic 8x8 Checkers with mandatory captures, multi-jump chains, and automatic kinging.',
        footprintMeters: { width: 1.4, depth: 1.4, height: 0.9 },
        estimatedTriangles: 1400,
        maxPlayers: 2,
        spectatorsSupported: true,
        boardgameId: 'checkers',
        configFields: [
          BOARD_THEME_FIELD,
          TURN_TIMER_FIELD,
          ALLOW_SPECTATORS_FIELD,
          {
            key: 'forcedJumps',
            label: 'Mandatory Captures',
            description: 'Require players to take available jumps',
            type: 'boolean',
            defaultValue: true,
          },
        ],
      },
      {
        id: 'battleship',
        name: 'Battleship Station',
        summary: 'Two-player 10x10 naval strategy table with hidden fleet placement and server-enforced fog of war.',
        footprintMeters: { width: 2.0, depth: 1.4, height: 1.1 },
        estimatedTriangles: 2100,
        maxPlayers: 2,
        spectatorsSupported: true,
        boardgameId: 'battleship',
        configFields: [
          {
            key: 'tableTheme',
            label: 'Console Style',
            type: 'select',
            defaultValue: 'radar_green',
            options: [
              { value: 'radar_green', label: 'Tactical Radar' },
              { value: 'ocean_slate', label: 'Ocean Slate' },
              { value: 'neon_arcade', label: 'Neon Arcade' },
            ],
          },
          TURN_TIMER_FIELD,
          ALLOW_SPECTATORS_FIELD,
        ],
      },
    ],
  },
  {
    id: 'dcl-lounge-kit',
    packageName: 'dcl-lounge-kit',
    version: '1.0.0',
    name: 'Lounge & Seating Kit',
    tagline: 'Interactive sittable chairs, couches, and social lounge seating',
    description:
      'Built on dcl-sittables so visitors can click to sit on couches, stools, and theater seats with clean camera framing and stand-up prompts.',
    category: 'social',
    platforms: ['decentraland'],
    multiplayerSync: true,
    variants: [
      {
        id: 'lounge_seating',
        name: 'Interactive Seating Node',
        summary: 'Configurable multi-seat lounge anchor compatible with custom furniture models.',
        footprintMeters: { width: 2.2, depth: 1.0, height: 0.9 },
        estimatedTriangles: 800,
        maxPlayers: 4,
        spectatorsSupported: false,
        configFields: [
          {
            key: 'seatCount',
            label: 'Seat Count',
            type: 'number',
            defaultValue: 2,
            min: 1,
            max: 6,
            step: 1,
          },
          {
            key: 'showSitPrompt',
            label: 'Show Click-to-Sit Hover Prompt',
            type: 'boolean',
            defaultValue: true,
          },
        ],
      },
    ],
  },
  {
    id: 'dcl-cat-kit',
    packageName: 'dcl-cat-kit',
    version: '1.0.0',
    name: 'Companion Cat Kit',
    tagline: 'Roaming, pettable virtual cats that bring venues to life',
    description:
      'Drop friendly animated cats into your space that wander within a configurable radius, nap on surfaces, and react when visitors pet them.',
    category: 'companions',
    platforms: ['decentraland'],
    multiplayerSync: false,
    variants: [
      {
        id: 'roaming_cat',
        name: 'Roaming Companion Cat',
        summary: 'An interactive cat with customizable coat, wander radius, and pet reactions.',
        footprintMeters: { width: 0.6, depth: 0.6, height: 0.5 },
        estimatedTriangles: 1600,
        maxPlayers: 0,
        spectatorsSupported: true,
        configFields: [
          {
            key: 'coat',
            label: 'Coat Pattern',
            type: 'select',
            defaultValue: 'calico',
            options: [
              { value: 'calico', label: 'Calico' },
              { value: 'tuxedo', label: 'Tuxedo' },
              { value: 'orange_tabby', label: 'Orange Tabby' },
              { value: 'void_black', label: 'Midnight Black' },
            ],
          },
          {
            key: 'wanderRadiusMeters',
            label: 'Wander Radius (meters)',
            type: 'number',
            defaultValue: 4,
            min: 1,
            max: 16,
            step: 1,
          },
          {
            key: 'pettable',
            label: 'Allow Visitors to Pet',
            type: 'boolean',
            defaultValue: true,
          },
        ],
      },
    ],
  },
]

export function getInteractivePack(packId: string): InteractivePackManifest | null {
  return INTERACTIVE_SCENE_PACKS.find((p) => p.id === packId) ?? null
}

export function getInteractivePackVariant(
  packId: string,
  variantId: string,
): { pack: InteractivePackManifest; variant: InteractivePackVariant } | null {
  const pack = getInteractivePack(packId)
  if (!pack) return null
  const variant = pack.variants.find((v) => v.id === variantId)
  if (!variant) return null
  return { pack, variant }
}

/** Validates and normalizes user-provided config values against a variant's schema. */
export function sanitizeInteractivePackConfig(
  variant: InteractivePackVariant,
  raw: unknown,
): Record<string, boolean | number | string> {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const out: Record<string, boolean | number | string> = {}
  for (const field of variant.configFields) {
    const val = input[field.key]
    if (field.type === 'boolean') {
      out[field.key] = typeof val === 'boolean' ? val : field.defaultValue
    } else if (field.type === 'number') {
      const n = typeof val === 'number' && Number.isFinite(val) ? val : field.defaultValue
      out[field.key] = Math.min(field.max, Math.max(field.min, n))
    } else if (field.type === 'select') {
      const allowed = field.options.some((o) => o.value === val)
      out[field.key] = typeof val === 'string' && allowed ? val : field.defaultValue
    }
  }
  return out
}

export function isInteractivePackElementProperties(props: unknown): props is InteractivePackElementProperties {
  if (!props || typeof props !== 'object' || Array.isArray(props)) return false
  const p = props as Record<string, unknown>
  return typeof p.interactivePackId === 'string' && typeof p.variantId === 'string'
}
