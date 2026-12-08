/**
 * Pure Rewards Hub decisions (IA-5 / LIV-264):
 * Consolidates BEATs, Wearable Drops (Direct / Kiosk), and Live Raffles under `/rewards`
 * with one unified creation picker, shared eligibility metadata, and lossless legacy redirects.
 */

export type RewardTab = 'all' | 'drops' | 'beats' | 'raffles'
export type RewardKind = 'beat' | 'drop' | 'raffle'

export interface RewardTypeOption {
  kind: RewardKind
  brand: string
  title: string
  description: string
  eligibility: string[]
  ctaLabel: string
}

/** The 3 reward types offered in the unified `/rewards` creation picker. */
export const REWARD_TYPES: readonly RewardTypeOption[] = [
  {
    kind: 'beat',
    brand: 'BEAT',
    title: 'Attendance Proof (BEAT)',
    description: 'ERC-1155 attendance tokens visitors claim after staying in your space or scanning an event ARC at the door.',
    eligibility: ['Wallet required to mint', 'Presence timer or door scan', 'Attach to Spaces or Events'],
    ctaLabel: 'Create BEAT',
  },
  {
    kind: 'drop',
    brand: 'Drop',
    title: 'Wearable Drop (Direct / Kiosk)',
    description: 'Mint Decentraland wearables or emotes automatically from a dedicated drop wallet — direct claim or in-world Reward Kiosk.',
    eligibility: ['Wallet required', 'Optional presence timer & claim cap', 'Attach to Spaces & Events'],
    ctaLabel: 'Create Drop',
  },
  {
    kind: 'raffle',
    brand: 'Raffle',
    title: 'Live Raffle',
    description: 'Run live in-world prize drawings with verified presence entries, timed snapshots, and a synced spinning wheel.',
    eligibility: ['Wallet required', 'Minimum presence timer', 'Runs inside a Space'],
    ctaLabel: 'Create Raffle',
  },
] as const

export function parseRewardTab(raw: string | null | undefined): RewardTab {
  if (raw === 'drops' || raw === 'beats' || raw === 'raffles') return raw
  return 'all'
}

export function rewardsHref(opts: {
  tab?: RewardTab
  id?: string | null
  sub?: 'collected' | 'hosting' | 'contracts' | null
  scene?: string | null
  create?: boolean
  prefix?: string
} = {}): string {
  const prefix = opts.prefix ?? ''
  const params = new URLSearchParams()
  if (opts.tab && opts.tab !== 'all') params.set('tab', opts.tab)
  if (opts.id) params.set('id', opts.id)
  if (opts.sub) params.set('sub', opts.sub)
  if (opts.scene) params.set('scene', opts.scene)
  if (opts.create) params.set('create', '1')
  const q = params.toString()
  return `${prefix}/rewards${q ? `?${q}` : ''}`
}

/** Lossless redirect from legacy `/drops` or `/giveaways` into `/rewards?tab=drops...`. */
export function legacyDropsRedirect(search: string, hash = ''): string {
  const incoming = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  const out = new URLSearchParams()
  out.set('tab', 'drops')
  for (const [k, v] of incoming.entries()) {
    if (k === 'tab') continue
    out.set(k, v)
  }
  return `/rewards?${out.toString()}${hash && hash !== '#' ? hash : ''}`
}

/** Lossless redirect from legacy `/beats` into `/rewards?tab=beats...` (preserving `id`, `payment`, and `hosting|collected`). */
export function legacyBeatsRedirect(search: string, hash = ''): string {
  const incoming = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  const out = new URLSearchParams()
  out.set('tab', 'beats')
  for (const [k, v] of incoming.entries()) {
    if (k === 'tab') {
      if (v === 'hosting' || v === 'collected') out.set('sub', v)
      continue
    }
    out.set(k, v)
  }
  return `/rewards?${out.toString()}${hash && hash !== '#' ? hash : ''}`
}
