import type { TrustGiftCategory } from './math.js'

export type DclTrustBadgeId =
  | 'dclcitizen'
  | 'land_architect'
  | 'fashionista'
  | 'emotionista'
  | 'event_enthusiast'
  | 'wearable_designer'
  | 'emote_creator'

export interface DclTrustBadgeDefinition {
  id: DclTrustBadgeId
  name: string
  requirement: string
  category: TrustGiftCategory
  requiredTierId: string | null
  requiredSteps: number | null
  minAgeDays: number | null
  defaultImageUrl: string
}

/**
 * The 7 canonical Decentraland Trust badges from MetaverseUnknower/dcl-trust, verified against
 * https://badges.decentraland.org/users/{address}/badges.
 */
export const DCL_TRUST_BADGES: readonly DclTrustBadgeDefinition[] = [
  {
    id: 'dclcitizen',
    name: 'Decentraland Citizen',
    requirement: 'Account 4+ weeks old',
    category: 'community_helper',
    requiredTierId: null,
    requiredSteps: null,
    minAgeDays: 28,
    defaultImageUrl: 'https://assets-cdn.decentraland.org/dclcitizen/2d/normal.png',
  },
  {
    id: 'land_architect',
    name: 'LAND Architect',
    requirement: 'Deployed a scene to Genesis City',
    category: 'builder_space',
    requiredTierId: null,
    requiredSteps: null,
    minAgeDays: null,
    defaultImageUrl: 'https://assets-cdn.decentraland.org/land_architect/2d/normal.png',
  },
  {
    id: 'fashionista',
    name: 'Fashionista (Bronze+)',
    requirement: '25+ wearables purchased',
    category: 'wearable_creator',
    requiredTierId: 'fashionista-bronze',
    requiredSteps: null,
    minAgeDays: null,
    defaultImageUrl: 'https://assets-cdn.decentraland.org/fashionista/bronze/2d/normal.png',
  },
  {
    id: 'emotionista',
    name: 'Emotionista (Bronze+)',
    requirement: '10+ emotes purchased',
    category: 'wearable_creator',
    requiredTierId: 'emotionista-bronze',
    requiredSteps: null,
    minAgeDays: null,
    defaultImageUrl: 'https://assets-cdn.decentraland.org/emotionista/bronze/2d/normal.png',
  },
  {
    id: 'event_enthusiast',
    name: 'Event Enthusiast',
    requirement: '5+ Decentraland events attended',
    category: 'event_host',
    requiredTierId: 'event-enthusiast-starter',
    requiredSteps: 5,
    minAgeDays: null,
    defaultImageUrl: 'https://assets-cdn.decentraland.org/event_enthusiast/starter/2d/normal.png',
  },
  {
    id: 'wearable_designer',
    name: 'Wearable Designer',
    requirement: '1+ wearable published',
    category: 'wearable_creator',
    requiredTierId: 'wearable-designer-starter',
    requiredSteps: null,
    minAgeDays: null,
    defaultImageUrl: 'https://assets-cdn.decentraland.org/wearable_designer/starter/2d/normal.png',
  },
  {
    id: 'emote_creator',
    name: 'Emote Creator',
    requirement: '1+ emote published',
    category: 'wearable_creator',
    requiredTierId: 'emote-creator-starter',
    requiredSteps: null,
    minAgeDays: null,
    defaultImageUrl: 'https://assets-cdn.decentraland.org/emote_creator/starter/2d/normal.png',
  },
] as const

export const DCL_TRUST_BADGE_MAP = new Map<DclTrustBadgeId, DclTrustBadgeDefinition>(
  DCL_TRUST_BADGES.map((b) => [b.id, b]),
)

export interface RawDclAchievedBadge {
  id: string
  name?: string
  completedAt?: string | number | null
  progress?: {
    stepsDone?: number
    achievedTiers?: Array<{ tierId: string; completedAt?: string | number | null }>
    lastCompletedTierName?: string | null
    lastCompletedTierImage?: string | null
  }
}

export interface QualifiedDclBadge {
  id: DclTrustBadgeId
  name: string
  requirement: string
  category: TrustGiftCategory
  tierName: string | null
  imageUrl: string
  wallet: string
}

export interface DclBadgeStatusItem {
  id: DclTrustBadgeId
  name: string
  requirement: string
  imageUrl: string
  earned: boolean
  tierName: string | null
}

function safeHttpsImageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048 || /[\x00-\x1f\x7f]/.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null
    return parsed.toString()
  } catch {
    return null
  }
}

function parseTimestampMs(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  const num = Number(raw)
  if (Number.isFinite(num) && num > 0) return num
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * Evaluates raw `data.achieved` badges from Decentraland's Badges API against the 7 Decentraland Trust criteria.
 */
export function evaluateDclTrustBadges(
  achieved: RawDclAchievedBadge[],
  wallet: string,
  now: Date = new Date(),
): QualifiedDclBadge[] {
  const walletLower = wallet.trim().toLowerCase()
  const byId = new Map<string, RawDclAchievedBadge>()
  for (const b of achieved) {
    if (b && typeof b.id === 'string') {
      byId.set(b.id.trim().toLowerCase(), b)
    }
  }

  const results: QualifiedDclBadge[] = []
  const nowMs = now.getTime()

  for (const def of DCL_TRUST_BADGES) {
    const raw = byId.get(def.id)
    if (!raw) continue

    if (def.minAgeDays !== null) {
      const completedMs = parseTimestampMs(raw.completedAt)
      const cutoffMs = nowMs - def.minAgeDays * 86_400_000
      if (completedMs === null || completedMs > cutoffMs) continue
    }

    if (def.requiredTierId !== null) {
      const tiers = raw.progress?.achievedTiers ?? []
      const hasTier = tiers.some((t) => t && t.tierId === def.requiredTierId)
      if (!hasTier) continue
    }

    if (def.requiredSteps !== null) {
      const steps = Number(raw.progress?.stepsDone ?? 0)
      if (!Number.isFinite(steps) || steps < def.requiredSteps) continue
    }

    const tierImage = safeHttpsImageUrl(raw.progress?.lastCompletedTierImage) ?? def.defaultImageUrl

    const tierName =
      typeof raw.progress?.lastCompletedTierName === 'string' && raw.progress.lastCompletedTierName.trim()
        ? raw.progress.lastCompletedTierName.trim()
        : null

    results.push({
      id: def.id,
      name: def.name,
      requirement: def.requirement,
      category: def.category,
      tierName,
      imageUrl: tierImage,
      wallet: walletLower,
    })
  }

  return results
}

const CACHE_TTL_MS = 15 * 60_000
const MAX_CACHE_ENTRIES = 500
const FETCH_TIMEOUT_MS = 4_000
const DCL_BADGES_BASE_URL = (process.env.DCL_BADGES_API_URL || 'https://badges.decentraland.org').replace(/\/+$/, '')

const badgeCache = new Map<string, { fetchedAt: number; achieved: RawDclAchievedBadge[] }>()

type BadgeFetcher = (walletLower: string) => Promise<RawDclAchievedBadge[] | null>

let customFetcherForTests: BadgeFetcher | null = null

export function setDclBadgeFetcherForTests(fetcher: BadgeFetcher | null) {
  customFetcherForTests = fetcher
  badgeCache.clear()
}

export function clearDclBadgeCache() {
  badgeCache.clear()
}

const ETH_ADDR_RE = /^0x[0-9a-f]{40}$/i

/**
 * Fetches achieved Decentraland badges for a wallet address with TTL caching and graceful timeout fallback.
 * Returns `null` if the upstream API is unreachable so callers can fall back to previously persisted awards.
 */
export async function fetchDclAchievedBadges(
  wallet: string,
  options: { forceRefresh?: boolean } = {},
): Promise<RawDclAchievedBadge[] | null> {
  const walletLower = wallet.trim().toLowerCase()
  if (!ETH_ADDR_RE.test(walletLower)) return []

  if (customFetcherForTests) {
    return customFetcherForTests(walletLower)
  }

  // Avoid live external network calls during vitest runs unless explicitly mocked
  if (process.env.VITEST || process.env.NODE_ENV === 'test') {
    return []
  }

  const now = Date.now()
  if (!options.forceRefresh) {
    const cached = badgeCache.get(walletLower)
    if (cached && now - cached.fetchedAt < CACHE_TTL_MS) {
      return cached.achieved
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(`${DCL_BADGES_BASE_URL}/users/${walletLower}/badges`, {
      redirect: 'error',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined)
      return null
    }
    const MAX_BADGE_BYTES = 2 * 1024 * 1024
    const declaredLen = Number(res.headers.get('content-length') ?? '')
    if (Number.isFinite(declaredLen) && declaredLen > MAX_BADGE_BYTES) {
      await res.body?.cancel().catch(() => undefined)
      return null
    }
    let text = ''
    if (res.body) {
      const reader = res.body.getReader()
      const chunks: Uint8Array[] = []
      let total = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value) continue
          total += value.byteLength
          if (total > MAX_BADGE_BYTES) {
            await reader.cancel().catch(() => undefined)
            return null
          }
          chunks.push(value)
        }
      } finally {
        reader.releaseLock()
      }
      text = Buffer.concat(chunks, total).toString('utf8')
    }
    const json = (text ? JSON.parse(text) : null) as { data?: { achieved?: RawDclAchievedBadge[] } } | null
    const achieved = Array.isArray(json?.data?.achieved) ? json.data.achieved : []

    if (badgeCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = badgeCache.keys().next().value
      if (oldestKey) badgeCache.delete(oldestKey)
    }
    badgeCache.set(walletLower, { fetchedAt: now, achieved })
    return achieved
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Maps verified badge count (0..7) to Decentraland Trust verified signal weight (0..3).
 * 1-2 badges => +1 signal · 3-4 badges => +2 signals · 5+ badges (original DCL Trust bar) => +3 signals.
 */
export function dclBadgeSignalWeight(uniqueEarnedCount: number): number {
  if (uniqueEarnedCount >= 5) return 3
  if (uniqueEarnedCount >= 3) return 2
  if (uniqueEarnedCount >= 1) return 1
  return 0
}
