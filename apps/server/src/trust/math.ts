/**
 * Pure, deterministic math for Virvi Trust Reputation (Dharma & Karma).
 *
 * Inspired by Decentraland Trust (https://github.com/MetaverseUnknower/dcl-trust), generalized across all
 * metaverse worlds and AR spaces, anchored to Virvi Proof cryptographic identities, and hardened against
 * Sybil farming & 2-party wash-trading:
 *
 * - Dharma is your giving budget (cannot be spent on yourself). It accrues gently over time once you have
 *   at least one verified contribution/identity signal, AND increases via Proof-of-Contribution awards
 *   (deploying Spaces, hosting Events in deployed Spaces, BEAT attendance, Virvi Proof security/bindings).
 * - Karma is earned community reputation gifted by other verified identities. It decays slowly over time
 *   so reputation stays fresh, and 50% of decayed Karma recycles back into your own Dharma giving budget.
 * - Pairwise diminishing returns over a rolling 30-day window reward broad community recognition over
 *   2-account ping-pong gifting.
 */

export const TRUST_RULES = {
  /** Base Dharma cap for verified participants. */
  baseMaxDharma: 10,
  /** Dharma cap for Contributors. */
  contributorMaxDharma: 12.5,
  /** Dharma cap for Community Guardians. */
  guardianMaxDharma: 15,
  /** Passive Dharma accrued per day for eligible identities (0.5/day ≈ 0.0003472/min). */
  dharmaAccrualPerDay: 0.5,
  /** Karma decayed per day (0.1/day ≈ 0.0000694/min; 5x slower than passive Dharma accrual). */
  karmaDecayPerDay: 0.1,
  /** Fraction of decayed Karma recycled back into the holder's own Dharma (honors dcl-trust's 50% rule). */
  karmaDecayToDharmaRatio: 0.5,
  /** Minimum & maximum Dharma per single gift. */
  minGiftAmount: 0.1,
  maxGiftAmount: 10,
  /** Rolling window (days) for pairwise diminishing returns. */
  pairwiseWindowDays: 30,
  /** Contribution award weights (Dharma credited directly up to maxDharma; never self-spendable). */
  awards: {
    hostedEventInDeployedSpace: 2.0,
    hostedEventMonthlyCap: 4,
    deployedSpace: 1.5,
    deployedSpaceCap: 5,
    beatAttendance: 1.0,
    beatAttendanceMonthlyCap: 10,
    independentFactors: 1.5,
    offlineRecoveryKit: 1.0,
    externalBinding: 0.75,
    genesisAnchoredBinding: 1.0,
    externalBindingCap: 6,
    dclTrustBadge: 0.75,
    dclTrustBadgeCap: 7,
  },
} as const

export const TRUST_GIFT_CATEGORIES = [
  'event_host',
  'builder_space',
  'wearable_creator',
  'ar_experience',
  'community_helper',
  'safety_moderation',
  'collaboration',
  'general',
] as const

export type TrustGiftCategory = (typeof TRUST_GIFT_CATEGORIES)[number]

export const TRUST_GIFT_CATEGORY_LABELS: Record<TrustGiftCategory, string> = {
  event_host: 'Event Host',
  builder_space: 'Builder / Space',
  wearable_creator: 'Wearable / Emote Creator',
  ar_experience: 'AR Experience',
  community_helper: 'Community Helper',
  safety_moderation: 'Safety & Moderation',
  collaboration: 'Collaboration',
  general: 'General Appreciation',
}

export function normalizeTrustCategory(raw: unknown): TrustGiftCategory {
  if (typeof raw === 'string' && (TRUST_GIFT_CATEGORIES as readonly string[]).includes(raw)) {
    return raw as TrustGiftCategory
  }
  return 'general'
}

export type TrustTierId = 'newcomer' | 'verified' | 'contributor' | 'guardian'

export interface TrustTierInfo {
  tier: TrustTierId
  label: string
  maxDharma: number
  eligibleToGift: boolean
}

export function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000
}

/**
 * Progressive cross-platform Sybil-resistant tiering.
 * Empty burner accounts (0 verified signals) cannot passively farm Dharma or send Karma until they have
 * at least 1 verified signal (e.g. bound wallet/domain/social, 2nd key, deployed Space, hosted Event, or BEAT).
 */
export function computeTrustTier(input: {
  karma: number
  uniqueEndorsers: number
  verifiedSignalsCount: number
}): TrustTierInfo {
  if (input.verifiedSignalsCount <= 0) {
    return {
      tier: 'newcomer',
      label: 'Newcomer',
      maxDharma: TRUST_RULES.baseMaxDharma,
      eligibleToGift: false,
    }
  }
  if (input.verifiedSignalsCount >= 5 && input.karma >= 25 && input.uniqueEndorsers >= 5) {
    return {
      tier: 'guardian',
      label: 'Community Guardian',
      maxDharma: TRUST_RULES.guardianMaxDharma,
      eligibleToGift: true,
    }
  }
  if (input.verifiedSignalsCount >= 3 || (input.karma >= 10 && input.uniqueEndorsers >= 3)) {
    return {
      tier: 'contributor',
      label: 'Verified Contributor',
      maxDharma: TRUST_RULES.contributorMaxDharma,
      eligibleToGift: true,
    }
  }
  return {
    tier: 'verified',
    label: 'Verified Member',
    maxDharma: TRUST_RULES.baseMaxDharma,
    eligibleToGift: true,
  }
}

/**
 * Rolling 30-day pairwise diminishing returns so 2 accounts cannot endlessly bounce Dharma back & forth:
 * 1st gift: 100% · 2nd: 75% · 3rd: 50% · 4th+: 25%.
 */
export function pairwiseEffectiveness(priorPairGiftsInWindow: number): number {
  if (priorPairGiftsInWindow <= 0) return 1
  if (priorPairGiftsInWindow === 1) return 0.75
  if (priorPairGiftsInWindow === 2) return 0.5
  return 0.25
}

export interface ProjectedTrustBalances {
  dharma: number
  karma: number
  passiveDharmaAccrued: number
  karmaDecayed: number
  recycledDharma: number
}

/**
 * Deterministic lazy accrual & decay projection between `lastCalculatedAt` and `now`.
 * Eliminates the 1-minute cron drift bugs of dcl-trust while keeping identical circular economics.
 */
export function projectTrustBalances(input: {
  dharmaBalance: number
  karmaBalance: number
  maxDharma: number
  eligibleForPassiveAccrual: boolean
  lastCalculatedAt: Date
  now: Date
}): ProjectedTrustBalances {
  const elapsedMs = Math.max(0, input.now.getTime() - input.lastCalculatedAt.getTime())
  const elapsedDays = elapsedMs / 86_400_000

  const currentDharma = Math.max(0, Number(input.dharmaBalance) || 0)
  const currentKarma = Math.max(0, Number(input.karmaBalance) || 0)

  const passiveDharmaAccrued = input.eligibleForPassiveAccrual
    ? elapsedDays * TRUST_RULES.dharmaAccrualPerDay
    : 0

  const rawDecay = elapsedDays * TRUST_RULES.karmaDecayPerDay
  const karmaDecayed = Math.min(currentKarma, rawDecay)
  const recycledDharma = karmaDecayed * TRUST_RULES.karmaDecayToDharmaRatio

  const karma = round4(Math.max(0, currentKarma - karmaDecayed))
  const dharma = round4(Math.min(input.maxDharma, currentDharma + passiveDharmaAccrued + recycledDharma))

  return {
    dharma,
    karma,
    passiveDharmaAccrued: round4(passiveDharmaAccrued),
    karmaDecayed: round4(karmaDecayed),
    recycledDharma: round4(recycledDharma),
  }
}
