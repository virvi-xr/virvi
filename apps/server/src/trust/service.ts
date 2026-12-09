import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import {
  arSpaces,
  beatClaims,
  events,
  eventSceneLinks,
  hyperfyWorlds,
  identities,
  identityBindings,
  identityCredentials,
  identityRecoveryMethods,
  sceneDeployments,
  scenes,
  trustLedgerEvents,
  trustProfiles,
  userAuthMethods,
  users,
} from '../db/schema.js'
import { isIdentityUrn } from '../proof/handles.js'
import { formatShortFingerprint } from '../proof/canonical.js'
import {
  DCL_TRUST_BADGE_MAP,
  DCL_TRUST_BADGES,
  dclBadgeSignalWeight,
  evaluateDclTrustBadges,
  fetchDclAchievedBadges,
  type DclBadgeStatusItem,
  type DclTrustBadgeId,
  type QualifiedDclBadge,
} from './dcl-badges.js'
import {
  computeTrustTier,
  normalizeTrustCategory,
  pairwiseEffectiveness,
  projectTrustBalances,
  round4,
  TRUST_GIFT_CATEGORY_LABELS,
  TRUST_RULES,
  type TrustGiftCategory,
  type TrustTierInfo,
} from './math.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export class TrustError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export interface VerifiedSignalSummary {
  verifiedSignalsCount: number
  deployedSpacesCount: number
  hostedEventsCount: number
  beatAttendanceCount: number
  independentFactorsCount: number
  hasHardwareOrMultiFactor: boolean
  hasOfflineRecoveryKit: boolean
  activeBindingsCount: number
  genesisAnchoredBindingsCount: number
  dclTrustBadgesCount: number
  dclTrustBadges: DclBadgeStatusItem[]
  highlights: Array<{ key: string; label: string; detail: string; verified: boolean }>
}

interface CandidateAward {
  sourceKey: string
  dharmaAmount: number
  category: TrustGiftCategory
  reason: string
  metadata: Record<string, unknown>
  monthlyBucket?: 'hosted_event' | 'beat_attendance'
}

export interface FormattedLedgerEntry {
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

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, '\\$&')
}

async function resolveIdentity(handleOrUrnOrId: string) {
  const trimmed = handleOrUrnOrId.trim()
  if (!trimmed || trimmed.length > 200) return null
  const baseCond = UUID_RE.test(trimmed)
    ? eq(identities.id, trimmed)
    : isIdentityUrn(trimmed)
      ? eq(identities.urn, trimmed.toLowerCase())
      : eq(identities.handle, trimmed.replace(/^@/, '').toLowerCase())
  const [row] = await db
    .select({ ident: identities })
    .from(identities)
    .innerJoin(users, eq(users.id, identities.ownerUserId))
    .where(and(baseCond, eq(identities.status, 'active'), isNull(users.suspendedAt)))
    .limit(1)
  return row?.ident ?? null
}

function countIndependentFactorBuckets(
  creds: Array<{ id: string; storageClass: string; aaguid: string }>,
  recoveryCount: number,
): number {
  let count = 0
  const syncedAaguids = new Set<string>()
  for (const c of creds) {
    if (c.storageClass === 'device_bound') {
      count++
    } else {
      syncedAaguids.add(c.aaguid || '00000000-0000-0000-0000-000000000000')
    }
  }
  count += syncedAaguids.size
  if (recoveryCount > 0) count++
  return count
}

const ETH_ADDRESS_RE = /^0x[0-9a-f]{40}$/i

/**
 * Resolves the 7 canonical Decentraland Trust badges across all verified Ethereum wallets linked
 * to this user/identity with strict anti-stacking:
 *  - Earning the same badge on multiple wallets linked to one account only credits ONCE.
 *  - Earning the same badge across multiple Virvi Proof identities on one account only credits ONCE.
 *  - Moving/re-binding the same wallet to a second Virvi account never re-credits already-claimed badges.
 */
async function collectDclTrustBadgesForIdentity(
  identityId: string,
  ownerUserId: string,
  wallets: string[],
  forceRefresh = false,
): Promise<{
  dclTrustBadges: DclBadgeStatusItem[]
  dclTrustBadgesCount: number
  dclBadgeAwards: CandidateAward[]
}> {
  const uniqueWallets = Array.from(
    new Set(wallets.map((w) => w.trim().toLowerCase()).filter((w) => ETH_ADDRESS_RE.test(w))),
  ).slice(0, 10)

  const userBadgeSourceKeys = DCL_TRUST_BADGES.map((b) => `dcl_badge:user:${ownerUserId}:${b.id}`)

  const [ownerBadgeRows, walletBadgeRows] = await Promise.all([
    db
      .select({
        sourceKey: trustLedgerEvents.sourceKey,
        toIdentityId: trustLedgerEvents.toIdentityId,
        metadata: trustLedgerEvents.metadata,
      })
      .from(trustLedgerEvents)
      .where(inArray(trustLedgerEvents.sourceKey, userBadgeSourceKeys)),
    uniqueWallets.length > 0
      ? db
          .select({
            toIdentityId: trustLedgerEvents.toIdentityId,
            metadata: trustLedgerEvents.metadata,
          })
          .from(trustLedgerEvents)
          .where(
            and(
              eq(trustLedgerEvents.kind, 'contribution_award'),
              sql`${trustLedgerEvents.sourceKey} LIKE 'dcl_badge:%'`,
              or(
                inArray(sql`${trustLedgerEvents.metadata}->>'wallet'`, uniqueWallets),
                sql`${trustLedgerEvents.metadata}->'wallets' ?| array[${sql.join(
                  uniqueWallets.map((w) => sql`${w}`),
                  sql`, `,
                )}]`,
              ),
            ),
          )
      : Promise.resolve([]),
  ])

  const ownerAwardByBadgeId = new Map<
    DclTrustBadgeId,
    { toIdentityId: string; wallet: string; wallets: string[]; tierName: string | null; imageUrl: string | null }
  >()
  for (const row of ownerBadgeRows) {
    const meta = (row.metadata ?? {}) as Record<string, unknown>
    const rawId = typeof meta.dclBadgeId === 'string' ? meta.dclBadgeId : row.sourceKey?.split(':').pop()
    if (!rawId || !DCL_TRUST_BADGE_MAP.has(rawId as DclTrustBadgeId)) continue
    const primaryWallet = typeof meta.wallet === 'string' ? meta.wallet.toLowerCase() : ''
    const allWallets = Array.isArray(meta.wallets)
      ? meta.wallets.filter((x): x is string => typeof x === 'string').map((x) => x.toLowerCase())
      : primaryWallet
        ? [primaryWallet]
        : []
    ownerAwardByBadgeId.set(rawId as DclTrustBadgeId, {
      toIdentityId: row.toIdentityId,
      wallet: primaryWallet,
      wallets: allWallets,
      tierName: typeof meta.tierName === 'string' ? meta.tierName : null,
      imageUrl: typeof meta.imageUrl === 'string' ? meta.imageUrl : null,
    })
  }

  // Maps `${walletLower}:${badgeId}` -> claiming identityId so another account cannot reuse any wallet-badge pair
  const claimedWalletBadgeOwner = new Map<string, string>()
  for (const row of walletBadgeRows) {
    const meta = (row.metadata ?? {}) as Record<string, unknown>
    const bId = typeof meta.dclBadgeId === 'string' ? meta.dclBadgeId : ''
    if (!bId) continue
    const wList = new Set<string>()
    if (typeof meta.wallet === 'string' && meta.wallet) wList.add(meta.wallet.toLowerCase())
    if (Array.isArray(meta.wallets)) {
      for (const item of meta.wallets) {
        if (typeof item === 'string' && item) wList.add(item.toLowerCase())
      }
    }
    for (const w of wList) {
      claimedWalletBadgeOwner.set(`${w}:${bId}`, row.toIdentityId)
    }
  }

  const earnedByBadgeId = new Map<DclTrustBadgeId, QualifiedDclBadge>()
  const qualifyingWalletsByBadgeId = new Map<DclTrustBadgeId, Set<string>>()

  if (uniqueWallets.length > 0) {
    const now = new Date()
    const fetchedPerWallet = await Promise.all(
      uniqueWallets.map(async (w) => ({
        wallet: w,
        achieved: await fetchDclAchievedBadges(w, { forceRefresh }),
      })),
    )

    for (const { wallet, achieved } of fetchedPerWallet) {
      if (!achieved || achieved.length === 0) continue
      const qualified = evaluateDclTrustBadges(achieved, wallet, now)
      for (const badge of qualified) {
        // 1. Never stack across multiple Virvi Proof identities owned by the same user
        const priorOwnerAward = ownerAwardByBadgeId.get(badge.id)
        if (priorOwnerAward && priorOwnerAward.toIdentityId !== identityId) continue
        // 2. Never re-credit a wallet's badge if another Virvi account already claimed it
        const priorWalletClaimant = claimedWalletBadgeOwner.get(`${wallet}:${badge.id}`)
        if (priorWalletClaimant && priorWalletClaimant !== identityId) continue

        // 3. Track all qualifying wallets for this badge (so none of them can later be re-used on another account)
        let walletSet = qualifyingWalletsByBadgeId.get(badge.id)
        if (!walletSet) {
          walletSet = new Set<string>()
          qualifyingWalletsByBadgeId.set(badge.id, walletSet)
        }
        walletSet.add(wallet)

        // Deduplicate: earning the same badge on multiple wallets only credits ONCE
        if (!earnedByBadgeId.has(badge.id)) {
          earnedByBadgeId.set(badge.id, badge)
        }
      }
    }
  }

  // Preserve badges already credited to THIS identity even if badges.decentraland.org is temporarily unreachable
  for (const [badgeId, persisted] of ownerAwardByBadgeId.entries()) {
    if (persisted.toIdentityId !== identityId || earnedByBadgeId.has(badgeId)) continue
    const def = DCL_TRUST_BADGE_MAP.get(badgeId)
    if (!def) continue
    earnedByBadgeId.set(badgeId, {
      id: def.id,
      name: def.name,
      requirement: def.requirement,
      category: def.category,
      tierName: persisted.tierName,
      imageUrl: persisted.imageUrl || def.defaultImageUrl,
      wallet: persisted.wallet,
    })
    qualifyingWalletsByBadgeId.set(badgeId, new Set(persisted.wallets))
  }

  const dclTrustBadges: DclBadgeStatusItem[] = DCL_TRUST_BADGES.map((def) => {
    const earned = earnedByBadgeId.get(def.id)
    return {
      id: def.id,
      name: def.name,
      requirement: def.requirement,
      imageUrl: earned?.imageUrl ?? def.defaultImageUrl,
      earned: Boolean(earned),
      tierName: earned?.tierName ?? null,
    }
  })

  const dclBadgeAwards: CandidateAward[] = Array.from(earnedByBadgeId.values()).map((badge) => {
    const wallets = Array.from(qualifyingWalletsByBadgeId.get(badge.id) ?? [badge.wallet]).filter(Boolean)
    return {
      sourceKey: `dcl_badge:user:${ownerUserId}:${badge.id}`,
      dharmaAmount: TRUST_RULES.awards.dclTrustBadge,
      category: badge.category,
      reason: `Verified Decentraland Trust badge: ${badge.name}${badge.tierName ? ` (${badge.tierName})` : ''}`,
      metadata: {
        dclBadgeId: badge.id,
        badgeName: badge.name,
        tierName: badge.tierName,
        imageUrl: badge.imageUrl,
        wallet: badge.wallet,
        wallets,
        ownerUserId,
      },
    }
  })

  return {
    dclTrustBadges,
    dclTrustBadgesCount: earnedByBadgeId.size,
    dclBadgeAwards,
  }
}

/**
 * Inspects real authoritative Virvi tables (Proof keys/bindings, deployed Spaces across DCL/Hyperfy/AR,
 * hosted Events in confirmed deployed Spaces, verified BEAT attendance, and Decentraland Trust badges)
 * to compute verified signals and idempotent Proof-of-Contribution Dharma awards.
 */
export async function collectVerifiedSignalsAndAwards(
  identityId: string,
  ownerUserId: string,
  options: { forceRefreshBadges?: boolean } = {},
): Promise<{ signals: VerifiedSignalSummary; awards: CandidateAward[] }> {
  const now = new Date()
  const thirtyMinAgo = new Date(now.getTime() - 30 * 60_000)

  const [
    activeCreds,
    activeRecoveries,
    activeBindings,
    walletAuthRows,
    ownedScenes,
    deployedDcl,
    runningHyperfy,
    publishedAr,
    ownedEvents,
    claimedBeats,
  ] = await Promise.all([
    db
      .select({ id: identityCredentials.id, storageClass: identityCredentials.storageClass, aaguid: identityCredentials.aaguid })
      .from(identityCredentials)
      .where(and(eq(identityCredentials.identityId, identityId), eq(identityCredentials.status, 'active'))),
    db
      .select({ id: identityRecoveryMethods.id })
      .from(identityRecoveryMethods)
      .where(and(eq(identityRecoveryMethods.identityId, identityId), eq(identityRecoveryMethods.status, 'active'))),
    db
      .select({
        id: identityBindings.id,
        kind: identityBindings.kind,
        externalId: identityBindings.externalId,
        displayLabel: identityBindings.displayLabel,
        anchorsGenesisFingerprint: identityBindings.anchorsGenesisFingerprint,
      })
      .from(identityBindings)
      .where(and(eq(identityBindings.identityId, identityId), eq(identityBindings.status, 'active'))),
    db
      .select({ identifier: userAuthMethods.identifier, metadata: userAuthMethods.metadata })
      .from(userAuthMethods)
      .where(and(eq(userAuthMethods.userId, ownerUserId), eq(userAuthMethods.type, 'wallet'))),
    db
      .select({ id: scenes.id, name: scenes.name })
      .from(scenes)
      .where(and(eq(scenes.ownerId, ownerUserId), isNull(scenes.deletedAt))),
    db
      .select({
        id: sceneDeployments.id,
        sceneId: sceneDeployments.sceneId,
        platform: sceneDeployments.platform,
        sceneName: scenes.name,
      })
      .from(sceneDeployments)
      .innerJoin(scenes, eq(sceneDeployments.sceneId, scenes.id))
      .where(
        and(
          eq(scenes.ownerId, ownerUserId),
          isNull(scenes.deletedAt),
          eq(sceneDeployments.status, 'deployed'),
          isNull(sceneDeployments.removedAt),
        ),
      ),
    db
      .select({ id: hyperfyWorlds.id, sceneId: hyperfyWorlds.sceneId, name: hyperfyWorlds.name })
      .from(hyperfyWorlds)
      .where(
        and(
          eq(hyperfyWorlds.ownerId, ownerUserId),
          eq(hyperfyWorlds.status, 'running'),
          isNull(hyperfyWorlds.purgedAt),
        ),
      ),
    db
      .select({ id: arSpaces.id, sceneId: arSpaces.sceneId, name: arSpaces.name })
      .from(arSpaces)
      .innerJoin(scenes, eq(arSpaces.sceneId, scenes.id))
      .where(and(eq(scenes.ownerId, ownerUserId), isNull(scenes.deletedAt), eq(arSpaces.published, true))),
    db
      .select({
        id: events.id,
        name: events.name,
        startTime: events.startTime,
        endTime: events.endTime,
      })
      .from(events)
      .where(and(eq(events.ownerId, ownerUserId), lte(events.startTime, now))),
    db
      .select({ id: beatClaims.id, beatId: beatClaims.beatId, source: beatClaims.source })
      .from(beatClaims)
      .where(
        and(
          eq(beatClaims.userId, ownerUserId),
          eq(beatClaims.deleteRequested, false),
          inArray(beatClaims.status, ['claimed', 'minting', 'minted']),
        ),
      ),
  ])

  const deployedSceneIds = new Set<string>()
  const deployedSpaceAwards: CandidateAward[] = []
  const seenSpaceKeys = new Set<string>()

  for (const d of deployedDcl) {
    deployedSceneIds.add(d.sceneId)
    const key = `deployed_space:${d.platform}:${d.sceneId}`
    if (!seenSpaceKeys.has(key) && deployedSpaceAwards.length < TRUST_RULES.awards.deployedSpaceCap) {
      seenSpaceKeys.add(key)
      deployedSpaceAwards.push({
        sourceKey: key,
        dharmaAmount: TRUST_RULES.awards.deployedSpace,
        category: 'builder_space',
        reason: `Confirmed deployed ${d.platform === 'decentraland' ? 'Decentraland' : d.platform} Space: ${d.sceneName}`,
        metadata: { sceneId: d.sceneId, platform: d.platform, deploymentId: d.id },
      })
    }
  }
  for (const hw of runningHyperfy) {
    deployedSceneIds.add(hw.sceneId)
    const key = `deployed_space:hyperfy:${hw.id}`
    if (!seenSpaceKeys.has(key) && deployedSpaceAwards.length < TRUST_RULES.awards.deployedSpaceCap) {
      seenSpaceKeys.add(key)
      deployedSpaceAwards.push({
        sourceKey: key,
        dharmaAmount: TRUST_RULES.awards.deployedSpace,
        category: 'builder_space',
        reason: `Confirmed running Hyperfy Space: ${hw.name}`,
        metadata: { sceneId: hw.sceneId, hyperfyWorldId: hw.id, platform: 'hyperfy' },
      })
    }
  }
  for (const ar of publishedAr) {
    deployedSceneIds.add(ar.sceneId)
    const key = `deployed_space:ar:${ar.id}`
    if (!seenSpaceKeys.has(key) && deployedSpaceAwards.length < TRUST_RULES.awards.deployedSpaceCap) {
      seenSpaceKeys.add(key)
      deployedSpaceAwards.push({
        sourceKey: key,
        dharmaAmount: TRUST_RULES.awards.deployedSpace,
        category: 'ar_experience',
        reason: `Confirmed published AR Space: ${ar.name}`,
        metadata: { sceneId: ar.sceneId, arSpaceId: ar.id, platform: 'ar' },
      })
    }
  }

  // Hosted events linked to at least one confirmed deployed Space (started >=30 min ago or already ended)
  let hostedEventsCount = 0
  const hostedEventAwards: CandidateAward[] = []
  const eligibleEvents = ownedEvents.filter((ev) => {
    if (!ev.startTime) return false
    if (ev.endTime && ev.endTime <= now) return true
    return ev.startTime <= thirtyMinAgo
  })
  if (eligibleEvents.length > 0 && deployedSceneIds.size > 0) {
    const links = await db
      .select({ eventId: eventSceneLinks.eventId, sceneId: eventSceneLinks.sceneId })
      .from(eventSceneLinks)
      .where(inArray(eventSceneLinks.eventId, eligibleEvents.map((e) => e.id)))
    const linkedByEvent = new Map<string, string[]>()
    for (const l of links) {
      if (!deployedSceneIds.has(l.sceneId)) continue
      const arr = linkedByEvent.get(l.eventId) ?? []
      arr.push(l.sceneId)
      linkedByEvent.set(l.eventId, arr)
    }
    for (const ev of eligibleEvents) {
      const matchedScenes = linkedByEvent.get(ev.id)
      if (!matchedScenes || matchedScenes.length === 0) continue
      hostedEventsCount++
      hostedEventAwards.push({
        sourceKey: `hosted_event:${ev.id}`,
        dharmaAmount: TRUST_RULES.awards.hostedEventInDeployedSpace,
        category: 'event_host',
        reason: `Hosted verified event "${ev.name}" in a confirmed deployed Space`,
        metadata: { eventId: ev.id, sceneId: matchedScenes[0] },
        monthlyBucket: 'hosted_event',
      })
    }
  }

  // Verified BEAT attendance awards
  const beatAwards: CandidateAward[] = claimedBeats.map((b) => ({
    sourceKey: `beat_attendance:${b.id}`,
    dharmaAmount: TRUST_RULES.awards.beatAttendance,
    category: 'community_helper',
    reason: `Verified event attendance (BEAT claim via ${b.source})`,
    metadata: { beatId: b.beatId, beatClaimId: b.id, source: b.source },
    monthlyBucket: 'beat_attendance',
  }))

  // Virvi Proof security & external binding awards
  const independentFactorsCount = countIndependentFactorBuckets(activeCreds, activeRecoveries.length)
  const hasDeviceBound = activeCreds.some((c) => c.storageClass === 'device_bound')
  const hasHardwareOrMultiFactor = hasDeviceBound || independentFactorsCount >= 2
  const hasOfflineRecoveryKit = activeRecoveries.length > 0

  const proofAwards: CandidateAward[] = []
  if (hasHardwareOrMultiFactor) {
    proofAwards.push({
      sourceKey: `proof_independent_factors:${identityId}`,
      dharmaAmount: TRUST_RULES.awards.independentFactors,
      category: 'safety_moderation',
      reason: hasDeviceBound
        ? 'Enrolled a hardware / device-bound signing key on Virvi Proof'
        : 'Enrolled 2+ independent signing factors on Virvi Proof',
      metadata: { independentFactorsCount, hasDeviceBound },
    })
  }
  if (hasOfflineRecoveryKit) {
    proofAwards.push({
      sourceKey: `proof_recovery_kit:${identityId}`,
      dharmaAmount: TRUST_RULES.awards.offlineRecoveryKit,
      category: 'safety_moderation',
      reason: 'Enrolled a domain-independent Offline Recovery Kit on Virvi Proof',
      metadata: {},
    })
  }
  const bindingAwards: CandidateAward[] = activeBindings
    .slice(0, TRUST_RULES.awards.externalBindingCap)
    .map((b) => ({
      sourceKey: `proof_binding:${b.id}`,
      dharmaAmount: b.anchorsGenesisFingerprint
        ? TRUST_RULES.awards.genesisAnchoredBinding
        : TRUST_RULES.awards.externalBinding,
      category: 'general',
      reason: b.anchorsGenesisFingerprint
        ? `Verified out-of-band Genesis Fingerprint anchor (${b.kind}: ${b.displayLabel})`
        : `Verified external account binding (${b.kind}: ${b.displayLabel})`,
      metadata: { bindingId: b.id, kind: b.kind, anchorsGenesisFingerprint: b.anchorsGenesisFingerprint },
    }))

  const genesisAnchoredBindingsCount = activeBindings.filter((b) => b.anchorsGenesisFingerprint).length
  const deployedSpacesCount = deployedSceneIds.size

  // Verified Decentraland Trust badges across bound & verified Ethereum wallets (deduped once per badge & wallet)
  const verifiedWallets = [
    ...activeBindings.filter((b) => b.kind === 'ethereum').map((b) => b.externalId),
    ...walletAuthRows
      .filter((w) => (w.metadata as { verified?: boolean } | null)?.verified === true)
      .map((w) => w.identifier),
  ]
  const { dclTrustBadges, dclTrustBadgesCount, dclBadgeAwards } = await collectDclTrustBadgesForIdentity(
    identityId,
    ownerUserId,
    verifiedWallets,
    Boolean(options.forceRefreshBadges),
  )

  // Distinct verified signals count (used for progressive Sybil resistance & tiering)
  let verifiedSignalsCount = 0
  if (hasHardwareOrMultiFactor) verifiedSignalsCount += 1
  if (hasOfflineRecoveryKit) verifiedSignalsCount += 1
  verifiedSignalsCount += Math.min(3, activeBindings.length)
  verifiedSignalsCount += Math.min(2, deployedSpacesCount)
  if (hostedEventsCount > 0) verifiedSignalsCount += 1
  if (claimedBeats.length > 0) verifiedSignalsCount += 1
  verifiedSignalsCount += dclBadgeSignalWeight(dclTrustBadgesCount)

  const highlights: VerifiedSignalSummary['highlights'] = [
    {
      key: 'dcl_badges',
      label: 'Decentraland Trust Badges',
      detail:
        dclTrustBadgesCount > 0
          ? `${dclTrustBadgesCount}/${DCL_TRUST_BADGES.length} Decentraland Trust badge${dclTrustBadgesCount === 1 ? '' : 's'} verified (+${TRUST_RULES.awards.dclTrustBadge} Dharma each · once per badge)`
          : `Link or bind a Decentraland wallet with Trust badges (+${TRUST_RULES.awards.dclTrustBadge} Dharma each · once per badge)`,
      verified: dclTrustBadgesCount > 0,
    },
    {
      key: 'hosted_events',
      label: 'Hosted Events in Deployed Spaces',
      detail:
        hostedEventsCount > 0
          ? `${hostedEventsCount} confirmed hosted event${hostedEventsCount === 1 ? '' : 's'} (+${TRUST_RULES.awards.hostedEventInDeployedSpace} Dharma each)`
          : `Host an event in a confirmed deployed Space (+${TRUST_RULES.awards.hostedEventInDeployedSpace} Dharma)`,
      verified: hostedEventsCount > 0,
    },
    {
      key: 'deployed_spaces',
      label: 'Confirmed Deployed Spaces (DCL / Hyperfy / AR)',
      detail:
        deployedSpacesCount > 0
          ? `${deployedSpacesCount} live Space${deployedSpacesCount === 1 ? '' : 's'} across ${ownedScenes.length} total (+${TRUST_RULES.awards.deployedSpace} Dharma each)`
          : `Deploy a Decentraland, Hyperfy, or AR Space (+${TRUST_RULES.awards.deployedSpace} Dharma)`,
      verified: deployedSpacesCount > 0,
    },
    {
      key: 'beat_attendance',
      label: 'Verified Event Attendance (BEATs)',
      detail:
        claimedBeats.length > 0
          ? `${claimedBeats.length} verified BEAT claim${claimedBeats.length === 1 ? '' : 's'} (+${TRUST_RULES.awards.beatAttendance} Dharma each)`
          : `Attend a verified Virvi event & claim a BEAT (+${TRUST_RULES.awards.beatAttendance} Dharma)`,
      verified: claimedBeats.length > 0,
    },
    {
      key: 'proof_bindings',
      label: 'Verified External Account / Domain Bindings',
      detail:
        activeBindings.length > 0
          ? `${activeBindings.length} verified binding${activeBindings.length === 1 ? '' : 's'}${genesisAnchoredBindingsCount > 0 ? ` (${genesisAnchoredBindingsCount} Genesis-anchored)` : ''}`
          : `Bind a wallet, domain, GitHub, Discord, or X on Virvi Proof (+${TRUST_RULES.awards.externalBinding}–${TRUST_RULES.awards.genesisAnchoredBinding} Dharma)`,
      verified: activeBindings.length > 0,
    },
    {
      key: 'proof_security',
      label: 'Hardware Key / Multi-Factor & Offline Recovery',
      detail: hasHardwareOrMultiFactor
        ? `${independentFactorsCount} independent factor${independentFactorsCount === 1 ? '' : 's'}${hasOfflineRecoveryKit ? ' · Offline Recovery Kit' : ''}`
        : `Enroll a hardware security key / 2nd factor (+${TRUST_RULES.awards.independentFactors} Dharma) or Offline Recovery Kit (+${TRUST_RULES.awards.offlineRecoveryKit} Dharma)`,
      verified: hasHardwareOrMultiFactor || hasOfflineRecoveryKit,
    },
  ]

  return {
    signals: {
      verifiedSignalsCount,
      deployedSpacesCount,
      hostedEventsCount,
      beatAttendanceCount: claimedBeats.length,
      independentFactorsCount,
      hasHardwareOrMultiFactor,
      hasOfflineRecoveryKit,
      activeBindingsCount: activeBindings.length,
      genesisAnchoredBindingsCount,
      dclTrustBadgesCount,
      dclTrustBadges,
      highlights,
    },
    awards: [...dclBadgeAwards, ...hostedEventAwards, ...deployedSpaceAwards, ...beatAwards, ...proofAwards, ...bindingAwards],
  }
}

async function loadProfileRow(identityId: string) {
  const [existing] = await db
    .select()
    .from(trustProfiles)
    .where(eq(trustProfiles.identityId, identityId))
    .limit(1)
  if (existing) return existing
  await db
    .insert(trustProfiles)
    .values({ identityId })
    .onConflictDoNothing()
  const [created] = await db
    .select()
    .from(trustProfiles)
    .where(eq(trustProfiles.identityId, identityId))
    .limit(1)
  return created
}

async function formatLedgerRows(
  rows: Array<typeof trustLedgerEvents.$inferSelect>,
): Promise<FormattedLedgerEntry[]> {
  if (rows.length === 0) return []
  const ids = new Set<string>()
  for (const r of rows) {
    ids.add(r.toIdentityId)
    if (r.fromIdentityId) ids.add(r.fromIdentityId)
  }
  const identRows = await db
    .select({
      id: identities.id,
      urn: identities.urn,
      handle: identities.handle,
      displayName: identities.displayName,
      avatarUrl: identities.avatarUrl,
    })
    .from(identities)
    .where(inArray(identities.id, Array.from(ids)))
  const byId = new Map(identRows.map((i) => [i.id, i]))

  return rows
    .map((r): FormattedLedgerEntry | null => {
      const to = byId.get(r.toIdentityId)
      if (!to) return null
      const from = r.fromIdentityId ? (byId.get(r.fromIdentityId) ?? null) : null
      const cat = normalizeTrustCategory(r.category)
      return {
        id: r.id,
        kind: r.kind,
        from,
        to,
        dharmaAmount: round4(r.dharmaAmount),
        karmaAmount: round4(r.karmaAmount),
        effectiveness: r.effectiveness,
        category: cat,
        categoryLabel: TRUST_GIFT_CATEGORY_LABELS[cat],
        reason: r.reason,
        metadata: r.metadata,
        createdAt: r.createdAt.toISOString(),
      }
    })
    .filter((x): x is FormattedLedgerEntry => x !== null)
}

/**
 * Idempotently syncs any newly earned Proof-of-Contribution Dharma for an identity.
 * Safe to call repeatedly: every award has a unique `sourceKey` and respects monthly caps.
 */
export async function syncContributionsForIdentity(
  identityId: string,
  options: { forceRefreshBadges?: boolean } = {},
): Promise<{
  newlyAwardedCount: number
  newlyAwardedDharma: number
  signals: VerifiedSignalSummary
}> {
  if (!UUID_RE.test(identityId)) {
    throw new TrustError(404, 'identity_not_found', 'Virvi Proof identity not found')
  }
  const [ident] = await db
    .select()
    .from(identities)
    .where(and(eq(identities.id, identityId), eq(identities.status, 'active')))
    .limit(1)
  if (!ident) throw new TrustError(404, 'identity_not_found', 'Virvi Proof identity not found')

  const { signals, awards } = await collectVerifiedSignalsAndAwards(ident.id, ident.ownerUserId, options)
  if (awards.length === 0) {
    await loadProfileRow(ident.id)
    return { newlyAwardedCount: 0, newlyAwardedDharma: 0, signals }
  }

  const keys = awards.map((a) => a.sourceKey)
  const existingKeys = new Set(
    (
      await db
        .select({ sourceKey: trustLedgerEvents.sourceKey })
        .from(trustLedgerEvents)
        .where(inArray(trustLedgerEvents.sourceKey, keys))
    )
      .map((r) => r.sourceKey)
      .filter((k): k is string => Boolean(k)),
  )

  const pending = awards.filter((a) => !existingKeys.has(a.sourceKey))
  if (pending.length === 0) {
    await loadProfileRow(ident.id)
    return { newlyAwardedCount: 0, newlyAwardedDharma: 0, signals }
  }

  const now = new Date()
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 86_400_000)
  let newlyAwardedCount = 0
  let newlyAwardedDharma = 0

  await db.transaction(async (tx) => {
    await tx.insert(trustProfiles).values({ identityId: ident.id, lastCalculatedAt: now }).onConflictDoNothing()
    const [row] = await tx
      .select()
      .from(trustProfiles)
      .where(eq(trustProfiles.identityId, ident.id))
      .for('update')

    // Re-check monthly contribution caps inside the row lock so concurrent syncs cannot exceed caps
    const recentContributionRows = await tx
      .select({ sourceKey: trustLedgerEvents.sourceKey })
      .from(trustLedgerEvents)
      .where(
        and(
          eq(trustLedgerEvents.toIdentityId, ident.id),
          eq(trustLedgerEvents.kind, 'contribution_award'),
          gte(trustLedgerEvents.createdAt, thirtyDaysAgo),
        ),
      )

    let hostedInMonth = recentContributionRows.filter((r) => r.sourceKey?.startsWith('hosted_event:')).length
    let beatsInMonth = recentContributionRows.filter((r) => r.sourceKey?.startsWith('beat_attendance:')).length

    const toCredit: CandidateAward[] = []
    for (const a of pending) {
      if (a.monthlyBucket === 'hosted_event') {
        if (hostedInMonth >= TRUST_RULES.awards.hostedEventMonthlyCap) continue
        hostedInMonth++
      } else if (a.monthlyBucket === 'beat_attendance') {
        if (beatsInMonth >= TRUST_RULES.awards.beatAttendanceMonthlyCap) continue
        beatsInMonth++
      }
      toCredit.push(a)
    }

    if (toCredit.length === 0) return

    const tierInfo = computeTrustTier({
      karma: Number(row.karmaBalance),
      uniqueEndorsers: Number(row.uniqueEndorsersCount),
      verifiedSignalsCount: signals.verifiedSignalsCount,
    })

    const projected = projectTrustBalances({
      dharmaBalance: Number(row.dharmaBalance),
      karmaBalance: Number(row.karmaBalance),
      maxDharma: tierInfo.maxDharma,
      eligibleForPassiveAccrual: tierInfo.eligibleToGift,
      lastCalculatedAt: new Date(row.lastCalculatedAt),
      now,
    })

    let addedDharma = 0
    for (const award of toCredit) {
      // Atomic anti-stacking guard for Decentraland badges: serialize & verify none of the wallets claimed this badge before
      if (award.sourceKey.startsWith('dcl_badge:')) {
        const meta = award.metadata as { dclBadgeId?: unknown; wallet?: unknown; wallets?: unknown }
        const badgeId = typeof meta.dclBadgeId === 'string' ? meta.dclBadgeId : ''
        const candidateWallets = Array.from(
          new Set(
            [
              typeof meta.wallet === 'string' ? meta.wallet.toLowerCase() : '',
              ...(Array.isArray(meta.wallets)
                ? meta.wallets.filter((x): x is string => typeof x === 'string').map((x) => x.toLowerCase())
                : []),
            ].filter(Boolean),
          ),
        ).sort()
        if (badgeId && candidateWallets.length > 0) {
          for (const w of candidateWallets) {
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`dcl_badge:${w}:${badgeId}`}))`)
          }
          const [existingWalletClaim] = await tx
            .select({ id: trustLedgerEvents.id })
            .from(trustLedgerEvents)
            .where(
              and(
                eq(trustLedgerEvents.kind, 'contribution_award'),
                sql`${trustLedgerEvents.sourceKey} LIKE 'dcl_badge:%'`,
                sql`${trustLedgerEvents.metadata}->>'dclBadgeId' = ${badgeId}`,
                or(
                  inArray(sql`${trustLedgerEvents.metadata}->>'wallet'`, candidateWallets),
                  sql`${trustLedgerEvents.metadata}->'wallets' ?| array[${sql.join(
                    candidateWallets.map((w) => sql`${w}`),
                    sql`, `,
                  )}]`,
                ),
              ),
            )
            .limit(1)
          if (existingWalletClaim) continue
        }
      }

      const inserted = await tx
        .insert(trustLedgerEvents)
        .values({
          kind: 'contribution_award',
          fromIdentityId: null,
          toIdentityId: ident.id,
          dharmaAmount: award.dharmaAmount,
          karmaAmount: 0,
          effectiveness: 1,
          category: award.category,
          reason: award.reason,
          sourceKey: award.sourceKey,
          metadata: award.metadata,
          createdAt: now,
        })
        .onConflictDoNothing()
        .returning({ id: trustLedgerEvents.id })

      if (inserted.length > 0) {
        newlyAwardedCount++
        addedDharma += award.dharmaAmount
      }
    }

    if (addedDharma > 0) {
      newlyAwardedDharma = round4(addedDharma)
      const nextDharma = round4(Math.min(tierInfo.maxDharma, projected.dharma + addedDharma))
      await tx
        .update(trustProfiles)
        .set({
          dharmaBalance: nextDharma,
          karmaBalance: projected.karma,
          lifetimeDharmaAwarded: round4(Number(row.lifetimeDharmaAwarded) + addedDharma),
          lastCalculatedAt: now,
          updatedAt: now,
        })
        .where(eq(trustProfiles.identityId, ident.id))
    }
  })

  return { newlyAwardedCount, newlyAwardedDharma, signals }
}

/**
 * Public live Trust profile for any Virvi Proof identity (by handle, URN, or UUID).
 */
export async function getTrustProfile(handleOrUrnOrId: string, viewerUserId?: string | null) {
  const ident = await resolveIdentity(handleOrUrnOrId)
  if (!ident) return null

  const [profile, { signals }, recentRows] = await Promise.all([
    loadProfileRow(ident.id),
    collectVerifiedSignalsAndAwards(ident.id, ident.ownerUserId),
    db
      .select()
      .from(trustLedgerEvents)
      .where(or(eq(trustLedgerEvents.toIdentityId, ident.id), eq(trustLedgerEvents.fromIdentityId, ident.id)))
      .orderBy(desc(trustLedgerEvents.createdAt))
      .limit(30),
  ])

  const now = new Date()
  const preTier = computeTrustTier({
    karma: profile.karmaBalance,
    uniqueEndorsers: profile.uniqueEndorsersCount,
    verifiedSignalsCount: signals.verifiedSignalsCount,
  })
  const projected = projectTrustBalances({
    dharmaBalance: profile.dharmaBalance,
    karmaBalance: profile.karmaBalance,
    maxDharma: preTier.maxDharma,
    eligibleForPassiveAccrual: preTier.eligibleToGift,
    lastCalculatedAt: profile.lastCalculatedAt,
    now,
  })
  const tier: TrustTierInfo = computeTrustTier({
    karma: projected.karma,
    uniqueEndorsers: profile.uniqueEndorsersCount,
    verifiedSignalsCount: signals.verifiedSignalsCount,
  })

  // Optional pairwise effectiveness preview for signed-in viewer (counted across all of viewer's identities)
  let viewerPairEffectiveness: number | null = null
  let viewerPriorPairGifts30d: number | null = null
  if (viewerUserId && UUID_RE.test(viewerUserId) && viewerUserId !== ident.ownerUserId) {
    const viewerIdents = await db
      .select({ id: identities.id })
      .from(identities)
      .where(eq(identities.ownerUserId, viewerUserId))
    const viewerIds = viewerIdents.map((r) => r.id)
    if (viewerIds.length > 0) {
      const windowStart = new Date(now.getTime() - TRUST_RULES.pairwiseWindowDays * 86_400_000)
      const [pairCountRow] = await db
        .select({ cnt: sql<number>`count(*)::int` })
        .from(trustLedgerEvents)
        .where(
          and(
            eq(trustLedgerEvents.kind, 'karma_gift'),
            inArray(trustLedgerEvents.fromIdentityId, viewerIds),
            eq(trustLedgerEvents.toIdentityId, ident.id),
            gte(trustLedgerEvents.createdAt, windowStart),
          ),
        )
      viewerPriorPairGifts30d = Number(pairCountRow?.cnt ?? 0)
      viewerPairEffectiveness = pairwiseEffectiveness(viewerPriorPairGifts30d)
    }
  }

  const formattedHistory = await formatLedgerRows(recentRows)

  return {
    identity: {
      id: ident.id,
      urn: ident.urn,
      handle: ident.handle,
      displayName: ident.displayName,
      avatarUrl: ident.avatarUrl,
      shortGenesisFingerprint: formatShortFingerprint(ident.genesisFingerprint),
      createdAt: ident.createdAt.toISOString(),
    },
    dharma: projected.dharma,
    maxDharma: tier.maxDharma,
    karma: projected.karma,
    lifetimeKarmaEarned: round4(profile.lifetimeKarmaEarned),
    lifetimeDharmaGifted: round4(profile.lifetimeDharmaGifted),
    lifetimeDharmaAwarded: round4(profile.lifetimeDharmaAwarded),
    giftsReceivedCount: profile.giftsReceivedCount,
    giftsSentCount: profile.giftsSentCount,
    uniqueEndorsersCount: profile.uniqueEndorsersCount,
    tier,
    signals,
    lastCalculatedAt: profile.lastCalculatedAt.toISOString(),
    projectedAt: now.toISOString(),
    viewerPairEffectiveness,
    viewerPriorPairGifts30d,
    history: formattedHistory,
  }
}

/**
 * Gift Dharma from caller's Virvi Proof identity to another Virvi Proof identity as Karma.
 * Fully atomic with deterministic row-lock ordering and 30-day pairwise diminishing returns.
 */
export async function giftKarma(params: {
  userId: string
  fromIdentityId?: string
  toIdentity: string
  amount: unknown
  category?: unknown
  reason?: unknown
}) {
  const rawAmount =
    typeof params.amount === 'number'
      ? params.amount
      : typeof params.amount === 'string' && params.amount.trim() !== ''
        ? Number(params.amount.trim())
        : Number.NaN
  if (!Number.isFinite(rawAmount)) {
    throw new TrustError(400, 'invalid_amount', 'Amount must be a valid number')
  }
  const amount = Math.round(rawAmount * 100) / 100
  if (amount < TRUST_RULES.minGiftAmount || amount > TRUST_RULES.maxGiftAmount) {
    throw new TrustError(
      400,
      'invalid_amount',
      `Gift amount must be between ${TRUST_RULES.minGiftAmount} and ${TRUST_RULES.maxGiftAmount} Dharma`,
    )
  }

  const category = normalizeTrustCategory(params.category)
  const reason =
    typeof params.reason === 'string'
      ? params.reason.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim().slice(0, 500)
      : ''

  if (!UUID_RE.test(params.userId)) {
    throw new TrustError(
      403,
      'proof_identity_required',
      'Create a free Virvi Proof identity first to earn Dharma and send Karma.',
    )
  }

  // Resolve active sender identity owned by userId
  let senderIdent
  if (params.fromIdentityId !== undefined && params.fromIdentityId !== '') {
    if (!UUID_RE.test(params.fromIdentityId)) {
      throw new TrustError(400, 'invalid_identity_id', 'fromIdentityId must be a valid UUID')
    }
    const [row] = await db
      .select()
      .from(identities)
      .where(
        and(
          eq(identities.id, params.fromIdentityId),
          eq(identities.ownerUserId, params.userId),
          eq(identities.status, 'active'),
        ),
      )
      .limit(1)
    senderIdent = row
  } else {
    const [row] = await db
      .select()
      .from(identities)
      .where(and(eq(identities.ownerUserId, params.userId), eq(identities.status, 'active')))
      .orderBy(identities.createdAt)
      .limit(1)
    senderIdent = row
  }

  if (!senderIdent) {
    throw new TrustError(
      403,
      'proof_identity_required',
      'Create a free Virvi Proof identity first to earn Dharma and send Karma.',
    )
  }

  const recipientIdent = await resolveIdentity(params.toIdentity)
  if (!recipientIdent) {
    throw new TrustError(404, 'recipient_not_found', 'Recipient Virvi Proof identity not found')
  }
  if (senderIdent.id === recipientIdent.id || senderIdent.ownerUserId === recipientIdent.ownerUserId) {
    throw new TrustError(400, 'cannot_gift_self', 'You cannot gift Dharma to your own Virvi Proof identities')
  }

  // Sync sender contributions first so any newly earned Dharma is available
  const senderSync = await syncContributionsForIdentity(senderIdent.id)
  if (senderSync.signals.verifiedSignalsCount <= 0) {
    throw new TrustError(
      403,
      'trust_eligibility_required',
      'Add at least one verified signal (an external binding, 2nd key, deployed Space, hosted Event, or BEAT claim) to unlock gifting Karma.',
    )
  }

  const recipientSignals = (await collectVerifiedSignalsAndAwards(recipientIdent.id, recipientIdent.ownerUserId)).signals
  const now = new Date()
  const windowStart = new Date(now.getTime() - TRUST_RULES.pairwiseWindowDays * 86_400_000)

  const txResult = await db.transaction(async (tx) => {
    await tx
      .insert(trustProfiles)
      .values([
        { identityId: senderIdent.id, lastCalculatedAt: now },
        { identityId: recipientIdent.id, lastCalculatedAt: now },
      ])
      .onConflictDoNothing()

    // Lock both profiles in deterministic UUID order to prevent deadlocks
    const orderedIds = [senderIdent.id, recipientIdent.id].sort()
    const lockedRows = await tx
      .select()
      .from(trustProfiles)
      .where(inArray(trustProfiles.identityId, orderedIds))
      .orderBy(trustProfiles.identityId)
      .for('update')

    const byId = new Map(lockedRows.map((r) => [r.identityId, r]))
    const sRow = byId.get(senderIdent.id)!
    const rRow = byId.get(recipientIdent.id)!

    const sTier = computeTrustTier({
      karma: Number(sRow.karmaBalance),
      uniqueEndorsers: Number(sRow.uniqueEndorsersCount),
      verifiedSignalsCount: senderSync.signals.verifiedSignalsCount,
    })
    const rTier = computeTrustTier({
      karma: Number(rRow.karmaBalance),
      uniqueEndorsers: Number(rRow.uniqueEndorsersCount),
      verifiedSignalsCount: recipientSignals.verifiedSignalsCount,
    })

    const sProj = projectTrustBalances({
      dharmaBalance: Number(sRow.dharmaBalance),
      karmaBalance: Number(sRow.karmaBalance),
      maxDharma: sTier.maxDharma,
      eligibleForPassiveAccrual: sTier.eligibleToGift,
      lastCalculatedAt: new Date(sRow.lastCalculatedAt),
      now,
    })
    const rProj = projectTrustBalances({
      dharmaBalance: Number(rRow.dharmaBalance),
      karmaBalance: Number(rRow.karmaBalance),
      maxDharma: rTier.maxDharma,
      eligibleForPassiveAccrual: rTier.eligibleToGift,
      lastCalculatedAt: new Date(rRow.lastCalculatedAt),
      now,
    })

    if (sProj.dharma < amount) {
      throw new TrustError(
        400,
        'insufficient_dharma',
        `Insufficient Dharma balance (available: ${sProj.dharma.toFixed(2)}, requested: ${amount.toFixed(2)})`,
      )
    }

    // Rolling 30-day pairwise diminishing returns + all-time unique endorser check
    // Scoped across ALL identities owned by senderIdent.ownerUserId so multiple identities on
    // one account cannot inflate uniqueEndorsersCount or bypass pairwise diminishing returns.
    const senderOwnedRows = await tx
      .select({ id: identities.id })
      .from(identities)
      .where(eq(identities.ownerUserId, senderIdent.ownerUserId))
    const senderOwnedIds = senderOwnedRows.length > 0 ? senderOwnedRows.map((r) => r.id) : [senderIdent.id]

    const pairHistory = await tx
      .select({ createdAt: trustLedgerEvents.createdAt })
      .from(trustLedgerEvents)
      .where(
        and(
          eq(trustLedgerEvents.kind, 'karma_gift'),
          inArray(trustLedgerEvents.fromIdentityId, senderOwnedIds),
          eq(trustLedgerEvents.toIdentityId, recipientIdent.id),
        ),
      )

    const recentPairCount = pairHistory.filter((r) => r.createdAt >= windowStart).length
    const isNewEndorser = pairHistory.length === 0
    const effectiveness = pairwiseEffectiveness(recentPairCount)
    const karmaAwarded = round4(amount * effectiveness)

    const nextSenderDharma = round4(Math.max(0, sProj.dharma - amount))
    const nextRecipientKarma = round4(rProj.karma + karmaAwarded)

    await tx
      .update(trustProfiles)
      .set({
        dharmaBalance: nextSenderDharma,
        karmaBalance: sProj.karma,
        lifetimeDharmaGifted: round4(Number(sRow.lifetimeDharmaGifted) + amount),
        giftsSentCount: Number(sRow.giftsSentCount) + 1,
        lastCalculatedAt: now,
        updatedAt: now,
      })
      .where(eq(trustProfiles.identityId, senderIdent.id))

    await tx
      .update(trustProfiles)
      .set({
        dharmaBalance: rProj.dharma,
        karmaBalance: nextRecipientKarma,
        lifetimeKarmaEarned: round4(Number(rRow.lifetimeKarmaEarned) + karmaAwarded),
        giftsReceivedCount: Number(rRow.giftsReceivedCount) + 1,
        uniqueEndorsersCount: Number(rRow.uniqueEndorsersCount) + (isNewEndorser ? 1 : 0),
        lastCalculatedAt: now,
        updatedAt: now,
      })
      .where(eq(trustProfiles.identityId, recipientIdent.id))

    const [event] = await tx
      .insert(trustLedgerEvents)
      .values({
        kind: 'karma_gift',
        fromIdentityId: senderIdent.id,
        toIdentityId: recipientIdent.id,
        dharmaAmount: amount,
        karmaAmount: karmaAwarded,
        effectiveness,
        category,
        reason,
        metadata: {
          priorPairGifts30d: recentPairCount,
          isNewEndorser,
        },
        createdAt: now,
      })
      .returning()

    return {
      event,
      senderDharma: nextSenderDharma,
      recipientKarma: nextRecipientKarma,
      effectiveness,
      karmaAwarded,
    }
  })

  const [formatted] = await formatLedgerRows([txResult.event])
  return {
    gift: formatted,
    senderDharma: txResult.senderDharma,
    recipientKarma: txResult.recipientKarma,
    effectiveness: txResult.effectiveness,
    karmaAwarded: txResult.karmaAwarded,
  }
}

/**
 * Public Trust Directory / Leaderboard ranked by live projected Karma.
 */
export async function getTrustLeaderboard(params: { q?: string; limit?: number } = {}) {
  const rawLimit = Number(params.limit)
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.max(1, Math.min(100, Math.floor(rawLimit))) : 50
  const search = (params.q ?? '').trim().slice(0, 100).toLowerCase()
  const now = new Date()

  const whereClauses = [eq(identities.status, 'active'), isNull(users.suspendedAt)]
  if (search) {
    const pattern = `%${escapeLike(search)}%`
    whereClauses.push(
      or(
        sql`lower(${identities.handle}) LIKE ${pattern} ESCAPE '\\'`,
        sql`lower(${identities.displayName}) LIKE ${pattern} ESCAPE '\\'`,
        sql`lower(${identities.urn}) LIKE ${pattern} ESCAPE '\\'`,
      )!,
    )
  }

  const rows = await db
    .select({
      identityId: identities.id,
      ownerUserId: identities.ownerUserId,
      urn: identities.urn,
      handle: identities.handle,
      displayName: identities.displayName,
      avatarUrl: identities.avatarUrl,
      genesisFingerprint: identities.genesisFingerprint,
      createdAt: identities.createdAt,
      dharmaBalance: trustProfiles.dharmaBalance,
      karmaBalance: trustProfiles.karmaBalance,
      lifetimeKarmaEarned: trustProfiles.lifetimeKarmaEarned,
      giftsReceivedCount: trustProfiles.giftsReceivedCount,
      uniqueEndorsersCount: trustProfiles.uniqueEndorsersCount,
      lastCalculatedAt: trustProfiles.lastCalculatedAt,
    })
    .from(identities)
    .innerJoin(users, eq(users.id, identities.ownerUserId))
    .leftJoin(trustProfiles, eq(identities.id, trustProfiles.identityId))
    .where(and(...whereClauses))
    .orderBy(
      desc(sql`coalesce(${trustProfiles.karmaBalance}, 0)`),
      desc(sql`coalesce(${trustProfiles.uniqueEndorsersCount}, 0)`),
      desc(identities.createdAt),
    )
    .limit(200)

  const filtered = rows

  // Batch counts for active bindings & device-bound keys for fast leaderboard tiering
  const identIds = filtered.map((r) => r.identityId)
  const bindingCounts = new Map<string, number>()
  const deviceKeyCounts = new Map<string, number>()
  if (identIds.length > 0) {
    const [bRows, cRows] = await Promise.all([
      db
        .select({ identityId: identityBindings.identityId, cnt: sql<number>`count(*)::int` })
        .from(identityBindings)
        .where(and(inArray(identityBindings.identityId, identIds), eq(identityBindings.status, 'active')))
        .groupBy(identityBindings.identityId),
      db
        .select({ identityId: identityCredentials.identityId, cnt: sql<number>`count(*)::int` })
        .from(identityCredentials)
        .where(
          and(
            inArray(identityCredentials.identityId, identIds),
            eq(identityCredentials.status, 'active'),
            eq(identityCredentials.storageClass, 'device_bound'),
          ),
        )
        .groupBy(identityCredentials.identityId),
    ])
    for (const b of bRows) bindingCounts.set(b.identityId, Number(b.cnt))
    for (const c of cRows) deviceKeyCounts.set(c.identityId, Number(c.cnt))
  }

  const entries = filtered.map((r) => {
    const baseSignals =
      Math.min(3, bindingCounts.get(r.identityId) ?? 0) +
      ((deviceKeyCounts.get(r.identityId) ?? 0) > 0 ? 1 : 0) +
      ((r.dharmaBalance ?? 0) > 0 || (r.karmaBalance ?? 0) > 0 ? 1 : 0)
    const lastCalc = r.lastCalculatedAt ? new Date(r.lastCalculatedAt) : r.createdAt
    const preTier = computeTrustTier({
      karma: Number(r.karmaBalance ?? 0),
      uniqueEndorsers: Number(r.uniqueEndorsersCount ?? 0),
      verifiedSignalsCount: baseSignals,
    })
    const proj = projectTrustBalances({
      dharmaBalance: Number(r.dharmaBalance ?? 0),
      karmaBalance: Number(r.karmaBalance ?? 0),
      maxDharma: preTier.maxDharma,
      eligibleForPassiveAccrual: preTier.eligibleToGift,
      lastCalculatedAt: lastCalc,
      now,
    })
    const tier = computeTrustTier({
      karma: proj.karma,
      uniqueEndorsers: Number(r.uniqueEndorsersCount ?? 0),
      verifiedSignalsCount: baseSignals,
    })
    return {
      id: r.identityId,
      urn: r.urn,
      handle: r.handle,
      displayName: r.displayName,
      avatarUrl: r.avatarUrl,
      shortGenesisFingerprint: formatShortFingerprint(r.genesisFingerprint),
      dharma: proj.dharma,
      maxDharma: tier.maxDharma,
      karma: proj.karma,
      lifetimeKarmaEarned: round4(Number(r.lifetimeKarmaEarned ?? 0)),
      giftsReceivedCount: Number(r.giftsReceivedCount ?? 0),
      uniqueEndorsersCount: Number(r.uniqueEndorsersCount ?? 0),
      tier,
      createdAt: r.createdAt.toISOString(),
    }
  })

  entries.sort((a, b) => {
    if (b.karma !== a.karma) return b.karma - a.karma
    if (b.uniqueEndorsersCount !== a.uniqueEndorsersCount) return b.uniqueEndorsersCount - a.uniqueEndorsersCount
    return b.dharma - a.dharma
  })

  return {
    entries: entries.slice(0, limit),
    total: entries.length,
    projectedAt: now.toISOString(),
  }
}

export async function getTrustStats() {
  const [identityCountRow, giftStatsRow, awardStatsRow, recentGifts] = await Promise.all([
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(identities)
      .innerJoin(users, eq(users.id, identities.ownerUserId))
      .where(and(eq(identities.status, 'active'), isNull(users.suspendedAt))),
    db
      .select({
        totalGifts: sql<number>`count(*)::int`,
        totalKarmaGifted: sql<number>`coalesce(sum(${trustLedgerEvents.karmaAmount}), 0)::double precision`,
      })
      .from(trustLedgerEvents)
      .where(eq(trustLedgerEvents.kind, 'karma_gift')),
    db
      .select({
        totalAwards: sql<number>`count(*)::int`,
        totalDharmaAwarded: sql<number>`coalesce(sum(${trustLedgerEvents.dharmaAmount}), 0)::double precision`,
      })
      .from(trustLedgerEvents)
      .where(eq(trustLedgerEvents.kind, 'contribution_award')),
    db
      .select()
      .from(trustLedgerEvents)
      .where(eq(trustLedgerEvents.kind, 'karma_gift'))
      .orderBy(desc(trustLedgerEvents.createdAt))
      .limit(12),
  ])

  return {
    rules: TRUST_RULES,
    categories: TRUST_GIFT_CATEGORY_LABELS,
    totals: {
      identities: Number(identityCountRow[0]?.cnt ?? 0),
      karmaGifts: Number(giftStatsRow[0]?.totalGifts ?? 0),
      lifetimeKarmaCirculated: round4(Number(giftStatsRow[0]?.totalKarmaGifted ?? 0)),
      contributionAwards: Number(awardStatsRow[0]?.totalAwards ?? 0),
      lifetimeDharmaAwarded: round4(Number(awardStatsRow[0]?.totalDharmaAwarded ?? 0)),
    },
    recentGifts: await formatLedgerRows(recentGifts),
  }
}

export async function getMyTrustOverview(userId: string, selectedIdentityId?: string) {
  const ownedIdentities = await db
    .select({
      id: identities.id,
      urn: identities.urn,
      handle: identities.handle,
      displayName: identities.displayName,
      avatarUrl: identities.avatarUrl,
    })
    .from(identities)
    .where(and(eq(identities.ownerUserId, userId), eq(identities.status, 'active')))
    .orderBy(identities.createdAt)

  if (ownedIdentities.length === 0) {
    return {
      hasIdentity: false as const,
      identities: [] as Array<{
        id: string
        urn: string
        handle: string
        displayName: string
        avatarUrl: string | null
      }>,
      profile: null,
      newlyAwardedCount: 0,
      newlyAwardedDharma: 0,
      rules: TRUST_RULES,
    }
  }

  const ident =
    selectedIdentityId && UUID_RE.test(selectedIdentityId)
      ? (ownedIdentities.find((row) => row.id === selectedIdentityId) ?? ownedIdentities[0])
      : ownedIdentities[0]

  const sync = await syncContributionsForIdentity(ident.id)
  const profile = await getTrustProfile(ident.id)
  const windowStart = new Date(Date.now() - TRUST_RULES.pairwiseWindowDays * 86_400_000)

  const allOwnedIdentityRows = await db
    .select({ id: identities.id })
    .from(identities)
    .where(eq(identities.ownerUserId, userId))
  const allOwnedIdentityIds =
    allOwnedIdentityRows.length > 0 ? allOwnedIdentityRows.map((row) => row.id) : [ident.id]

  const [
    pairRows,
    receivedRows,
    sentRows,
    awardRows,
    categoryRows,
    recentContributionRows,
    leaderboard,
  ] = await Promise.all([
    db
      .select({
        toIdentityId: trustLedgerEvents.toIdentityId,
        cnt: sql<number>`count(*)::int`,
      })
      .from(trustLedgerEvents)
      .where(
        and(
          eq(trustLedgerEvents.kind, 'karma_gift'),
          inArray(trustLedgerEvents.fromIdentityId, allOwnedIdentityIds),
          gte(trustLedgerEvents.createdAt, windowStart),
        ),
      )
      .groupBy(trustLedgerEvents.toIdentityId),
    db
      .select()
      .from(trustLedgerEvents)
      .where(and(eq(trustLedgerEvents.kind, 'karma_gift'), eq(trustLedgerEvents.toIdentityId, ident.id)))
      .orderBy(desc(trustLedgerEvents.createdAt))
      .limit(25),
    db
      .select()
      .from(trustLedgerEvents)
      .where(and(eq(trustLedgerEvents.kind, 'karma_gift'), eq(trustLedgerEvents.fromIdentityId, ident.id)))
      .orderBy(desc(trustLedgerEvents.createdAt))
      .limit(25),
    db
      .select()
      .from(trustLedgerEvents)
      .where(and(eq(trustLedgerEvents.kind, 'contribution_award'), eq(trustLedgerEvents.toIdentityId, ident.id)))
      .orderBy(desc(trustLedgerEvents.createdAt))
      .limit(25),
    db
      .select({
        category: trustLedgerEvents.category,
        totalKarma: sql<number>`coalesce(sum(${trustLedgerEvents.karmaAmount}), 0)::double precision`,
        count: sql<number>`count(*)::int`,
      })
      .from(trustLedgerEvents)
      .where(and(eq(trustLedgerEvents.kind, 'karma_gift'), eq(trustLedgerEvents.toIdentityId, ident.id)))
      .groupBy(trustLedgerEvents.category),
    db
      .select({ sourceKey: trustLedgerEvents.sourceKey })
      .from(trustLedgerEvents)
      .where(
        and(
          eq(trustLedgerEvents.toIdentityId, ident.id),
          eq(trustLedgerEvents.kind, 'contribution_award'),
          gte(trustLedgerEvents.createdAt, windowStart),
        ),
      ),
    getTrustLeaderboard({ limit: 100 }),
  ])

  const [historyReceived, historySent, historyAwards] = await Promise.all([
    formatLedgerRows(receivedRows),
    formatLedgerRows(sentRows),
    formatLedgerRows(awardRows),
  ])

  const recentRecipientCounts30d: Record<string, number> = {}
  for (const row of pairRows) {
    recentRecipientCounts30d[row.toIdentityId] = Number(row.cnt)
  }

  const karmaByCategory = categoryRows
    .map((r) => {
      const cat = normalizeTrustCategory(r.category)
      return {
        category: cat,
        label: TRUST_GIFT_CATEGORY_LABELS[cat],
        totalKarma: round4(Number(r.totalKarma ?? 0)),
        count: Number(r.count ?? 0),
      }
    })
    .filter((r) => r.count > 0)
    .sort((a, b) => b.totalKarma - a.totalKarma)

  const rankIndex = leaderboard.entries.findIndex((e) => e.id === ident.id)
  const standing = {
    rank: rankIndex >= 0 ? rankIndex + 1 : null,
    totalIdentities: leaderboard.total,
  }

  const hostedEventsMonthlyUsed = recentContributionRows.filter((r) => r.sourceKey?.startsWith('hosted_event:')).length
  const beatsMonthlyUsed = recentContributionRows.filter((r) => r.sourceKey?.startsWith('beat_attendance:')).length

  const quotas = {
    hostedEventsMonthly: {
      used: hostedEventsMonthlyUsed,
      cap: TRUST_RULES.awards.hostedEventMonthlyCap,
      reward: TRUST_RULES.awards.hostedEventInDeployedSpace,
    },
    beatsMonthly: {
      used: beatsMonthlyUsed,
      cap: TRUST_RULES.awards.beatAttendanceMonthlyCap,
      reward: TRUST_RULES.awards.beatAttendance,
    },
    deployedSpaces: {
      used: Math.min(TRUST_RULES.awards.deployedSpaceCap, profile?.signals.deployedSpacesCount ?? 0),
      cap: TRUST_RULES.awards.deployedSpaceCap,
      reward: TRUST_RULES.awards.deployedSpace,
    },
    externalBindings: {
      used: Math.min(TRUST_RULES.awards.externalBindingCap, profile?.signals.activeBindingsCount ?? 0),
      cap: TRUST_RULES.awards.externalBindingCap,
      reward: TRUST_RULES.awards.externalBinding,
      genesisReward: TRUST_RULES.awards.genesisAnchoredBinding,
    },
    dclTrustBadges: {
      used: profile?.signals.dclTrustBadgesCount ?? 0,
      cap: TRUST_RULES.awards.dclTrustBadgeCap,
      reward: TRUST_RULES.awards.dclTrustBadge,
    },
  }

  return {
    hasIdentity: true as const,
    identities: ownedIdentities,
    profile,
    newlyAwardedCount: sync.newlyAwardedCount,
    newlyAwardedDharma: sync.newlyAwardedDharma,
    recentRecipientCounts30d,
    standing,
    karmaByCategory,
    quotas,
    historyReceived,
    historySent,
    historyAwards,
    rules: TRUST_RULES,
  }
}
