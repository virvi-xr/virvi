/**
 * Pure conversion-bridge decisions (IA-3 / LIV-262):
 *  - Design Studio (Persona A) -> Spaces / Virvi City / Events / Drops (Persona C)
 *  - Analytics traffic milestone (Persona C) -> Scene Ad Spaces setup (Persona D)
 *
 * Kept React-free so every rule is unit-tested in Node.
 */
import type { SceneShape, StudioKind } from './studio'
import { showcaseCityHref } from './virvi-city'

export interface StudioNextStep {
  id: 'place-in-space' | 'virvi-city' | 'release-event' | 'wearable-drop' | 'showcase-event'
  eyebrow: string
  title: string
  body: string
  ctaLabel: string
  ctaHref: string
  secondaryLabel?: string
  secondaryHref?: string
}

export interface EventCreatePrefill {
  open: boolean
  name: string
  description: string
}

/** Minimum unique visitors in the active range before nudging a host to add an Ad Space. */
export const AD_SPACE_MIN_VISITORS = 10

const MAX_NAME_LEN = 120
const MAX_DESC_LEN = 500

/** Build a pre-filled `/events` create URL for launching a finalized design. */
export function eventCreateHref(opts: { name: string; description?: string }): string {
  const params = new URLSearchParams({ create: '1' })
  const name = opts.name.trim().slice(0, MAX_NAME_LEN)
  if (name) params.set('name', name)
  const desc = opts.description?.trim().slice(0, MAX_DESC_LEN)
  if (desc) params.set('desc', desc)
  return `/events?${params.toString()}`
}

/** Read `?create=1&name=...&desc=...` on `/events` so the create form opens pre-filled. */
export function parseEventCreatePrefill(params: Pick<URLSearchParams, 'get'>): EventCreatePrefill | null {
  if (params.get('create') !== '1') return null
  return {
    open: true,
    name: (params.get('name') ?? '').trim().slice(0, MAX_NAME_LEN),
    description: (params.get('desc') ?? '').trim().slice(0, MAX_DESC_LEN),
  }
}

/** Build a `/scenes/new` URL with an optional pre-filled space name. */
export function newSpaceHref(name?: string): string {
  const clean = name?.trim().slice(0, MAX_NAME_LEN)
  if (!clean) return '/scenes/new'
  return `/scenes/new?${new URLSearchParams({ name: clean }).toString()}`
}

/** Read `?name=...` on `/scenes/new` to pre-fill the space name when starting fresh. */
export function parseNewSpacePrefill(search: string): string {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  return (params.get('name') ?? '').trim().slice(0, MAX_NAME_LEN)
}

/**
 * Contextual next-step cards shown after at least one finalized piece is packaged and ready.
 * Never shown to Virvi support inspecting someone else's design.
 */
export function studioNextSteps(input: {
  kind: StudioKind
  sceneShape?: SceneShape | null
  designName: string
  readyCount: number
  support?: boolean
}): StudioNextStep[] {
  if (input.support || input.readyCount <= 0) return []
  const cleanName = input.designName.trim() || 'your design'

  if (input.kind === 'scene') {
    const noun = input.sceneShape === 'decor' ? 'decor piece' : 'build'
    return [
      {
        id: 'place-in-space',
        eyebrow: 'Put it in a world',
        title: `Place your ${noun} in a live space`,
        body: 'Your finalized 3D model is saved in My Library. Launch the New Space wizard for Decentraland, Hyperfy, or Virvi AR — or drop it straight into an existing space.',
        ctaLabel: 'Create a new space',
        ctaHref: newSpaceHref(input.designName),
        secondaryLabel: 'Open in My Library',
        secondaryHref: '/library?tab=mine&type=model',
      },
      {
        id: 'virvi-city',
        eyebrow: 'No land required',
        title: 'Showcase it in Virvi City',
        body: 'Book a multi-platform apartment, gallery, or storefront in Virvi City to show off your work across Decentraland and Hyperfy without buying land.',
        ctaLabel: 'Showcase in Virvi City',
        ctaHref: showcaseCityHref(input.designName),
      },
    ]
  }

  if (input.kind === 'wearable') {
    return [
      {
        id: 'release-event',
        eyebrow: 'Grow your audience',
        title: 'Launch with a release event',
        body: 'Schedule a release party, list it on What’s On so players across platforms can find it, and pair it with a live stream or space preset.',
        ctaLabel: 'Create release event',
        ctaHref: eventCreateHref({
          name: `${cleanName} Release Party`,
          description: `Launch event for ${cleanName}. Come try it on, hang out, and claim drops in-world.`,
        }),
      },
      {
        id: 'wearable-drop',
        eyebrow: 'Reward visitors',
        title: 'Run a Wearable Drop',
        body: 'Distribute your wearable through an in-world Reward kiosk, timed Drop, or event raffle with automatic claim tracking.',
        ctaLabel: 'Set up a Drop',
        ctaHref: '/drops',
      },
    ]
  }

  // Emote
  return [
    {
      id: 'showcase-event',
      eyebrow: 'Grow your audience',
      title: 'Host an emote showcase',
      body: 'Schedule a live launch event, list it on What’s On to reach players across platforms, and track emote plays in Analytics.',
      ctaLabel: 'Create showcase event',
      ctaHref: eventCreateHref({
        name: `${cleanName} Showcase`,
        description: `Live showcase event for the ${cleanName} emote. Jump in and try it together.`,
      }),
    },
    {
      id: 'virvi-city',
      eyebrow: 'No land required',
      title: 'Need a venue? Try Virvi City',
      body: 'Book a ready-to-use multi-platform venue slot in Virvi City across Decentraland and Hyperfy.',
      ctaLabel: 'Showcase in Virvi City',
      ctaHref: showcaseCityHref(input.designName),
    },
  ]
}

/** LocalStorage key storing per-scene dismissal of the Analytics Ad Space prompt. */
export const adSpacePromptDismissKey = (sceneId: string) => `virvi.analytics.adPrompt.dismissed.${sceneId}`

/** Deep-link directly to a scene's Ad Spaces tab. */
export const adSpaceSetupHref = (sceneId: string) => `/scenes?id=${encodeURIComponent(sceneId)}&tab=ad_space`

/**
 * Show a non-intrusive, dismissible Ad Space prompt on a Space's Analytics dashboard
 * when a manageable live Virvi scene has real visitor traffic and no Ad Spaces placed yet.
 */
export function shouldShowAdSpacePrompt(input: {
  virviSceneId: string | null
  canManage: boolean
  ended: boolean
  uniqueVisitors: number | null | undefined
  hasAdSpaces: boolean
  layoutKnown: boolean
  dismissed: boolean
}): boolean {
  if (!input.virviSceneId) return false
  if (!input.canManage || input.ended) return false
  if (!input.layoutKnown || input.hasAdSpaces) return false
  if (input.dismissed) return false
  return (input.uniqueVisitors ?? 0) >= AD_SPACE_MIN_VISITORS
}

/** Resolve an optional `?tab=` query param against allowed scene editor tabs. */
export function sceneTabFromParam<T extends string>(raw: string | null | undefined, allowed: readonly T[], fallback: T): T {
  if (!raw) return fallback
  return (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback
}
