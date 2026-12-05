'use client'

import { API_URL } from './config'

export type TrustTierId = 'newcomer' | 'verified' | 'contributor' | 'guardian'

export type TrustGiftCategory =
  | 'event_host'
  | 'builder_space'
  | 'wearable_creator'
  | 'ar_experience'
  | 'community_helper'
  | 'safety_moderation'
  | 'collaboration'
  | 'general'

export const TRUST_CATEGORY_OPTIONS: Array<{ value: TrustGiftCategory; label: string }> = [
  { value: 'event_host', label: 'Event Host' },
  { value: 'builder_space', label: 'Builder / Space' },
  { value: 'wearable_creator', label: 'Wearable / Emote Creator' },
  { value: 'ar_experience', label: 'AR Experience' },
  { value: 'community_helper', label: 'Community Helper' },
  { value: 'safety_moderation', label: 'Safety & Moderation' },
  { value: 'collaboration', label: 'Collaboration' },
  { value: 'general', label: 'General Appreciation' },
]

export interface TrustTierInfo {
  tier: TrustTierId
  label: string
  maxDharma: number
  eligibleToGift: boolean
}

export interface TrustSignalHighlight {
  key: string
  label: string
  detail: string
  verified: boolean
}

export interface DclTrustBadgeItem {
  id: string
  name: string
  requirement: string
  imageUrl: string
  earned: boolean
  tierName: string | null
}

export interface TrustSignalSummary {
  verifiedSignalsCount: number
  deployedSpacesCount: number
  hostedEventsCount: number
  beatAttendanceCount: number
  independentFactorsCount: number
  hasHardwareOrMultiFactor: boolean
  hasOfflineRecoveryKit: boolean
  activeBindingsCount: number
  genesisAnchoredBindingsCount: number
  dclTrustBadgesCount?: number
  dclTrustBadges?: DclTrustBadgeItem[]
  highlights: TrustSignalHighlight[]
}

export interface TrustLedgerEntry {
  id: string
  kind: 'karma_gift' | 'contribution_award'
  from: { id: string; urn: string; handle: string; displayName: string; avatarUrl: string | null } | null
  to: { id: string; urn: string; handle: string; displayName: string; avatarUrl: string | null }
  dharmaAmount: number
  karmaAmount: number
  effectiveness: number
  category: TrustGiftCategory
  categoryLabel: string
  reason: string
  metadata: Record<string, unknown>
  createdAt: string
}

export interface TrustProfileData {
  identity: {
    id: string
    urn: string
    handle: string
    displayName: string
    avatarUrl: string | null
    shortGenesisFingerprint: string
    createdAt: string
  }
  dharma: number
  maxDharma: number
  karma: number
  lifetimeKarmaEarned: number
  lifetimeDharmaGifted: number
  lifetimeDharmaAwarded: number
  giftsReceivedCount: number
  giftsSentCount: number
  uniqueEndorsersCount: number
  tier: TrustTierInfo
  signals: TrustSignalSummary
  lastCalculatedAt: string
  projectedAt: string
  history: TrustLedgerEntry[]
}

export interface TrustLeaderboardEntry {
  id: string
  urn: string
  handle: string
  displayName: string
  avatarUrl: string | null
  shortGenesisFingerprint: string
  dharma: number
  maxDharma: number
  karma: number
  lifetimeKarmaEarned: number
  giftsReceivedCount: number
  uniqueEndorsersCount: number
  tier: TrustTierInfo
  createdAt: string
}

export interface TrustStatsData {
  rules: {
    baseMaxDharma: number
    contributorMaxDharma: number
    guardianMaxDharma: number
    dharmaAccrualPerDay: number
    karmaDecayPerDay: number
    karmaDecayToDharmaRatio: number
    minGiftAmount: number
    maxGiftAmount: number
    pairwiseWindowDays: number
    awards: {
      hostedEventInDeployedSpace: number
      hostedEventMonthlyCap: number
      deployedSpace: number
      deployedSpaceCap: number
      beatAttendance: number
      beatAttendanceMonthlyCap: number
      independentFactors: number
      offlineRecoveryKit: number
      externalBinding: number
      genesisAnchoredBinding: number
      externalBindingCap: number
      dclTrustBadge?: number
      dclTrustBadgeCap?: number
    }
  }
  categories: Record<TrustGiftCategory, string>
  totals: {
    identities: number
    karmaGifts: number
    lifetimeKarmaCirculated: number
    contributionAwards: number
    lifetimeDharmaAwarded: number
  }
  recentGifts: TrustLedgerEntry[]
}

export interface MyTrustIdentityOption {
  id: string
  urn: string
  handle: string
  displayName: string
  avatarUrl: string | null
}

export interface TrustCategorySummary {
  category: TrustGiftCategory
  label: string
  totalKarma: number
  count: number
}

export interface TrustQuotaItem {
  used: number
  cap: number
  reward: number
  genesisReward?: number
}

export interface MyTrustQuotas {
  hostedEventsMonthly: TrustQuotaItem
  beatsMonthly: TrustQuotaItem
  deployedSpaces: TrustQuotaItem
  externalBindings: TrustQuotaItem
  dclTrustBadges?: TrustQuotaItem
}

export interface MyTrustOverview {
  hasIdentity: boolean
  identities?: MyTrustIdentityOption[]
  profile: TrustProfileData | null
  newlyAwardedCount: number
  newlyAwardedDharma: number
  recentRecipientCounts30d?: Record<string, number>
  standing?: {
    rank: number | null
    totalIdentities: number
  }
  karmaByCategory?: TrustCategorySummary[]
  quotas?: MyTrustQuotas
  historyReceived?: TrustLedgerEntry[]
  historySent?: TrustLedgerEntry[]
  historyAwards?: TrustLedgerEntry[]
  rules?: TrustStatsData['rules']
}

async function trustJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  })
  const text = await res.text()
  const body = text ? (JSON.parse(text) as Record<string, unknown>) : {}
  if (!res.ok) {
    throw new Error(String(body.message || body.error || `Request failed (${res.status})`))
  }
  return body as T
}

export function fetchTrustStats(): Promise<TrustStatsData> {
  return trustJson('/api/trust/stats')
}

export function fetchTrustLeaderboard(q?: string, limit = 50): Promise<{
  entries: TrustLeaderboardEntry[]
  total: number
  projectedAt: string
}> {
  const params = new URLSearchParams()
  if (q && q.trim()) params.set('q', q.trim())
  params.set('limit', String(limit))
  return trustJson(`/api/trust/leaderboard?${params.toString()}`)
}

export function fetchTrustProfile(handleOrUrn: string): Promise<TrustProfileData> {
  return trustJson(`/api/trust/profiles/${encodeURIComponent(handleOrUrn)}`)
}

export function fetchMyTrustOverview(token: string, identityId?: string): Promise<MyTrustOverview> {
  const query = identityId ? `?identityId=${encodeURIComponent(identityId)}` : ''
  return trustJson(`/api/trust/me${query}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
}

export function syncMyTrustContributions(token: string, identityId?: string): Promise<MyTrustOverview> {
  return trustJson('/api/trust/sync-contributions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify(identityId ? { identityId } : {}),
  })
}

export function sendKarmaGift(
  token: string,
  input: { fromIdentityId?: string; toIdentity: string; amount: number; category: TrustGiftCategory; reason: string },
): Promise<{
  gift: TrustLedgerEntry
  senderDharma: number
  recipientKarma: number
  effectiveness: number
  karmaAwarded: number
}> {
  return trustJson('/api/trust/gift', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify(input),
  })
}

export function pairwiseEffectivenessClient(priorGifts30d: number): number {
  if (priorGifts30d <= 0) return 1
  if (priorGifts30d === 1) return 0.75
  if (priorGifts30d === 2) return 0.5
  return 0.25
}

export function trustTierBadgeClasses(tier: TrustTierId): string {
  switch (tier) {
    case 'guardian':
      return 'border-purple-700/80 bg-purple-950/60 text-purple-200'
    case 'contributor':
      return 'border-blue-700/80 bg-blue-950/60 text-blue-200'
    case 'verified':
      return 'border-emerald-700/80 bg-emerald-950/60 text-emerald-200'
    default:
      return 'border-gray-700 bg-gray-900 text-gray-300'
  }
}
