'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { SendKarmaForm } from '@/components/trust/SendKarmaForm'
import {
  fetchMyTrustOverview,
  fetchTrustLeaderboard,
  syncMyTrustContributions,
  trustTierBadgeClasses,
  type MyTrustOverview,
  type TrustLeaderboardEntry,
  type TrustProfileData,
} from '@/lib/trust'

type LedgerTab = 'received' | 'sent' | 'awards'

interface QuickRecipient {
  id: string
  handle: string
  displayName: string
  avatarUrl: string | null
}

function formatShortDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

function TierProgressCard({ profile }: { profile: TrustProfileData }) {
  const { t } = useI18n()
  const { tier, signals, karma, uniqueEndorsersCount } = profile
  const sigCount = signals.verifiedSignalsCount

  if (tier.tier === 'newcomer') {
    return (
      <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-4 flex flex-col justify-between">
        <div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium uppercase tracking-wide text-amber-300">{t('identity.repNextTier')}</span>
            <span className="text-[11px] text-gray-400">{t('identity.repTierVerifiedMember')}</span>
          </div>
          <p className="mt-1 text-sm font-semibold text-white">{t('identity.repUnlockTitle')}</p>
          <p className="mt-1 text-[11px] text-gray-400">
            {t('identity.repUnlockDesc')}
          </p>
        </div>
        <div className="mt-3">
          <div className="flex items-center justify-between text-[11px] text-gray-300">
            <span>{t('identity.repVerifiedSignals')}</span>
            <span className="font-mono">{sigCount} / 1</span>
          </div>
          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-gray-800">
            <div className="h-full rounded-full bg-amber-500" style={{ width: `${Math.min(100, sigCount * 100)}%` }} />
          </div>
        </div>
      </div>
    )
  }

  if (tier.tier === 'verified') {
    const signalPct = Math.min(100, (sigCount / 3) * 100)
    const karmaMet = karma >= 10
    const endorsersMet = uniqueEndorsersCount >= 3
    return (
      <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-4 flex flex-col justify-between">
        <div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium uppercase tracking-wide text-purple-300">{t('identity.repNextTier')}</span>
            <span className="text-[11px] text-gray-400">{t('identity.repCap10to125')}</span>
          </div>
          <p className="mt-1 text-sm font-semibold text-white">{t('identity.repTierContributor')}</p>
          <p className="mt-0.5 text-[11px] text-gray-400">{t('identity.repEitherPath')}</p>
        </div>
        <div className="mt-2.5 space-y-2 text-[11px]">
          <div>
            <div className="flex items-center justify-between text-gray-300">
              <span>{t('identity.repPathA')}</span>
              <span className="font-mono">{sigCount} / 3</span>
            </div>
            <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-gray-800">
              <div className="h-full rounded-full bg-blue-500" style={{ width: `${signalPct}%` }} />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1 text-gray-400">
            <span>{t('identity.repPathB')}</span>
            <span className="font-mono">
              <span className={karmaMet ? 'text-emerald-300' : 'text-gray-300'}>
                {t('identity.repPathBKarma', { karma: karma.toFixed(1) })}
              </span>
              {' · '}
              <span className={endorsersMet ? 'text-emerald-300' : 'text-gray-300'}>
                {t('identity.repPathBEndorsers', { count: String(uniqueEndorsersCount) })}
              </span>
            </span>
          </div>
        </div>
      </div>
    )
  }

  if (tier.tier === 'contributor') {
    const items = [
      { label: t('identity.repVerifiedSignals'), current: sigCount, target: 5, met: sigCount >= 5, fmt: `${sigCount}/5` },
      { label: t('identity.repLiveKarma'), current: karma, target: 25, met: karma >= 25, fmt: `${karma.toFixed(1)}/25` },
      {
        label: t('identity.repUniqueEndorsers'),
        current: uniqueEndorsersCount,
        target: 5,
        met: uniqueEndorsersCount >= 5,
        fmt: `${uniqueEndorsersCount}/5`,
      },
    ]
    return (
      <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-4 flex flex-col justify-between">
        <div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium uppercase tracking-wide text-purple-300">{t('identity.repNextTier')}</span>
            <span className="text-[11px] text-gray-400">{t('identity.repCap125to15')}</span>
          </div>
          <p className="mt-1 text-sm font-semibold text-white">{t('identity.repTierGuardian')}</p>
        </div>
        <ul className="mt-2.5 space-y-1.5 text-[11px]">
          {items.map((item) => (
            <li key={item.label} className="flex items-center justify-between gap-2">
              <span className={item.met ? 'text-emerald-300' : 'text-gray-300'}>
                {item.met ? '✓ ' : '○ '}
                {item.label}
              </span>
              <span className={`font-mono ${item.met ? 'text-emerald-300' : 'text-gray-400'}`}>{item.fmt}</span>
            </li>
          ))}
        </ul>
      </div>
    )
  }

  const buffer = karma - 25
  return (
    <div className="rounded-xl border border-purple-900/60 bg-purple-950/20 p-4 flex flex-col justify-between">
      <div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium uppercase tracking-wide text-purple-300">{t('identity.repTopTierActive')}</span>
          <span className="font-mono text-[11px] text-purple-200">{t('identity.repCap15')}</span>
        </div>
        <p className="mt-1 text-sm font-semibold text-white">{t('identity.repTierGuardian')}</p>
        <p className="mt-1 text-[11px] text-gray-300">
          {t('identity.repTopTierDesc', { signals: String(sigCount), endorsers: String(uniqueEndorsersCount) })}
        </p>
      </div>
      <p className="mt-3 text-[11px] text-gray-300">
        {buffer >= 3 ? (
          <span>
            {t('identity.repBufferAbove1')}{' '}
            <strong className="font-mono text-emerald-300">+{buffer.toFixed(1)}</strong>{' '}
            {t('identity.repBufferAbove2')}
          </span>
        ) : (
          <span className="text-amber-300">
            {t('identity.repBufferClose', { karma: karma.toFixed(1) })}
          </span>
        )}
      </p>
    </div>
  )
}

export default function PersonalReputationWorkspace({ onOpenProofTab }: { onOpenProofTab?: () => void }) {
  const { t } = useI18n()
  const { user, token } = useAuth()
  const [overview, setOverview] = useState<MyTrustOverview | null>(null)
  const [selectedIdentityId, setSelectedIdentityId] = useState<string | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [ledgerTab, setLedgerTab] = useState<LedgerTab>('received')
  const [hasPickedTab, setHasPickedTab] = useState(false)

  // Quick-gift state
  const [memberQuery, setMemberQuery] = useState('')
  const [searchResults, setSearchResults] = useState<TrustLeaderboardEntry[]>([])
  const [searching, setSearching] = useState(false)
  const [giftTarget, setGiftTarget] = useState<QuickRecipient | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)

  // Feedback
  const [copiedLink, setCopiedLink] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const loadOverview = useCallback(
    async (identityId?: string, showAutoSyncNotice = false) => {
      if (!token || !user || user.trial) {
        setOverview(null)
        setLoading(false)
        return
      }
      try {
        setError(null)
        const data = await fetchMyTrustOverview(token, identityId)
        setOverview(data)
        if (data.profile && !identityId) {
          setSelectedIdentityId(data.profile.identity.id)
        }
        if (showAutoSyncNotice && data.newlyAwardedCount > 0) {
          setNotice(
            data.newlyAwardedCount === 1
              ? t('identity.repAutoCreditedOne', { dharma: data.newlyAwardedDharma.toFixed(2) })
              : t('identity.repAutoCreditedMany', {
                  dharma: data.newlyAwardedDharma.toFixed(2),
                  count: String(data.newlyAwardedCount),
                }),
          )
        }
        if (!hasPickedTab) {
          const recCount = data.historyReceived?.length ?? 0
          const awardCount = data.historyAwards?.length ?? 0
          if (recCount === 0 && awardCount > 0) {
            setLedgerTab('awards')
          } else {
            setLedgerTab('received')
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : t('identity.repLoadErr'))
      } finally {
        setLoading(false)
      }
    },
    [token, user, hasPickedTab, t],
  )

  useEffect(() => {
    void loadOverview(selectedIdentityId, true)
  }, [loadOverview, selectedIdentityId])

  const myIdentityId = overview?.profile?.identity.id ?? null
  const myIdentityIds = useMemo(() => {
    const ids = new Set<string>()
    if (myIdentityId) ids.add(myIdentityId)
    for (const ident of overview?.identities ?? []) ids.add(ident.id)
    return ids
  }, [myIdentityId, overview?.identities])

  // Debounced member lookup for quick Karma gifting
  useEffect(() => {
    const q = memberQuery.trim()
    if (!q) {
      setSearchResults([])
      setSearching(false)
      return
    }
    let cancelled = false
    setSearching(true)
    const timer = setTimeout(() => {
      fetchTrustLeaderboard(q, 8)
        .then((res) => {
          if (cancelled) return
          setSearchResults(res.entries.filter((e) => !myIdentityIds.has(e.id)))
        })
        .catch(() => {
          if (!cancelled) setSearchResults([])
        })
        .finally(() => {
          if (!cancelled) setSearching(false)
        })
    }, 200)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [memberQuery, myIdentityIds])

  // Unique recent peers who recognized you (for 1-click quick-pick chips)
  const recentPeers = useMemo<QuickRecipient[]>(() => {
    const seen = new Set<string>()
    const list: QuickRecipient[] = []
    for (const row of overview?.historyReceived ?? []) {
      if (!row.from || myIdentityIds.has(row.from.id) || seen.has(row.from.id)) continue
      seen.add(row.from.id)
      list.push({
        id: row.from.id,
        handle: row.from.handle,
        displayName: row.from.displayName,
        avatarUrl: row.from.avatarUrl,
      })
      if (list.length >= 5) break
    }
    return list
  }, [overview?.historyReceived, myIdentityIds])

  async function handleSync() {
    if (!token) return
    setSyncing(true)
    setError(null)
    setNotice(null)
    try {
      const updated = await syncMyTrustContributions(token, selectedIdentityId)
      setOverview(updated)
      if (updated.newlyAwardedCount > 0) {
        setNotice(
          updated.newlyAwardedCount === 1
            ? t('identity.repSyncedOne', { dharma: updated.newlyAwardedDharma.toFixed(2) })
            : t('identity.repSyncedMany', {
                dharma: updated.newlyAwardedDharma.toFixed(2),
                count: String(updated.newlyAwardedCount),
              }),
        )
      } else {
        setNotice(t('identity.repSyncUpToDate'))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('identity.repSyncErr'))
    } finally {
      setSyncing(false)
    }
  }

  async function handleCopyProfileLink(handle: string) {
    try {
      const url = `${window.location.origin}/proof/${encodeURIComponent(handle)}/`
      await navigator.clipboard.writeText(url)
      setCopiedLink(true)
      setTimeout(() => setCopiedLink(false), 2000)
    } catch {
      // Clipboard blocked; ignore silently
    }
  }

  function openQuickGift(target?: QuickRecipient) {
    if (target) {
      setGiftTarget(target)
      setMemberQuery('')
      setSearchResults([])
    }
    searchInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    if (!target) {
      searchInputRef.current?.focus()
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-24 animate-pulse rounded-2xl border border-gray-800 bg-gray-900/50" />
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="h-36 animate-pulse rounded-xl border border-gray-800 bg-gray-900/50" />
          <div className="h-36 animate-pulse rounded-xl border border-gray-800 bg-gray-900/50" />
          <div className="h-36 animate-pulse rounded-xl border border-gray-800 bg-gray-900/50" />
        </div>
        <div className="h-64 animate-pulse rounded-2xl border border-gray-800 bg-gray-900/50" />
      </div>
    )
  }

  if (!user || user.trial) {
    return (
      <section className="rounded-2xl border border-gray-800 bg-gray-900/60 p-6">
        <h2 className="text-lg font-semibold text-white">{t('identity.repSignInTitle')}</h2>
        <p className="mt-2 max-w-2xl text-sm text-gray-300">
          {t('identity.repSignInDesc')}
        </p>
        <div className="mt-4 flex flex-wrap gap-2.5">
          <Link
            href="/trust/reputation/"
            className="rounded-lg border border-gray-700 bg-gray-800 px-3.5 py-2 text-xs font-medium text-gray-200 hover:bg-gray-700"
          >
            {t('identity.repHowItWorks')}
          </Link>
        </div>
      </section>
    )
  }

  if (!overview?.hasIdentity || !overview.profile) {
    return (
      <section className="rounded-2xl border border-blue-900/60 bg-gradient-to-br from-blue-950/30 via-gray-900/70 to-gray-900/70 p-6 sm:p-7">
        <p className="text-xs font-semibold uppercase tracking-wider text-blue-300">{t('identity.repStep1of1')}</p>
        <h2 className="mt-1.5 text-xl font-semibold text-white">{t('identity.repClaimTitle')}</h2>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-gray-300">
          {t('identity.repClaimDesc1')} <strong className="text-white">Virvi Proof</strong>{' '}
          {t('identity.repClaimDesc2')}
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          {onOpenProofTab ? (
            <button
              type="button"
              onClick={onOpenProofTab}
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
            >
              {t('identity.repCreateFreeProof')}
            </button>
          ) : (
            <Link
              href="/identity"
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
            >
              {t('identity.repCreateFreeProof')}
            </Link>
          )}
          <Link
            href="/trust/reputation/"
            className="rounded-lg border border-gray-700 bg-gray-800/80 px-3.5 py-2 text-xs font-medium text-gray-200 hover:bg-gray-700"
          >
            {t('identity.repHowItWorks')}
          </Link>
        </div>
      </section>
    )
  }

  const profile = overview.profile
  const rules = overview.rules
  const accrualPerDay = rules?.dharmaAccrualPerDay ?? 0.5
  const decayPerDay = rules?.karmaDecayPerDay ?? 0.1
  const recycleRatio = rules?.karmaDecayToDharmaRatio ?? 0.5
  const recycledPerDay = profile.karma > 0 ? decayPerDay * recycleRatio : 0
  const totalInflowPerDay = profile.tier.eligibleToGift ? accrualPerDay + recycledPerDay : 0
  const isAtDharmaCap = profile.tier.eligibleToGift && profile.dharma >= profile.maxDharma - 0.01
  const daysToFull =
    totalInflowPerDay > 0 && !isAtDharmaCap
      ? Math.max(0, (profile.maxDharma - profile.dharma) / totalInflowPerDay)
      : 0

  const received = overview.historyReceived ?? []
  const sent = overview.historySent ?? []
  const awards = overview.historyAwards ?? []
  const categories = overview.karmaByCategory ?? []
  const quotas = overview.quotas
  const ownedIdentities = overview.identities ?? []
  const standing = overview.standing

  // Sort actionable signals: unverified / open opportunities first, verified below
  const sortedHighlights = [...profile.signals.highlights].sort((a, b) => Number(a.verified) - Number(b.verified))

  function quotaNote(key: string): string | null {
    if (!quotas) return null
    switch (key) {
      case 'dcl_badges':
        return quotas.dclTrustBadges
          ? t('identity.repQuotaBadges', {
              used: String(quotas.dclTrustBadges.used),
              cap: String(quotas.dclTrustBadges.cap),
              reward: String(quotas.dclTrustBadges.reward),
            })
          : null
      case 'hosted_events':
        return t('identity.repQuotaMonth', {
          used: String(quotas.hostedEventsMonthly.used),
          cap: String(quotas.hostedEventsMonthly.cap),
          reward: String(quotas.hostedEventsMonthly.reward),
        })
      case 'deployed_spaces':
        return t('identity.repQuotaSpaces', {
          used: String(quotas.deployedSpaces.used),
          cap: String(quotas.deployedSpaces.cap),
          reward: String(quotas.deployedSpaces.reward),
        })
      case 'beat_attendance':
        return t('identity.repQuotaMonth', {
          used: String(quotas.beatsMonthly.used),
          cap: String(quotas.beatsMonthly.cap),
          reward: String(quotas.beatsMonthly.reward),
        })
      case 'proof_bindings':
        return t('identity.repQuotaBindings', {
          used: String(quotas.externalBindings.used),
          cap: String(quotas.externalBindings.cap),
          reward: String(quotas.externalBindings.reward),
          genesis: String(quotas.externalBindings.genesisReward ?? 1),
        })
      default:
        return null
    }
  }

  function renderSignalAction(key: string, verified: boolean) {
    const labelMap: Record<string, { label: string; href?: string; proofTab?: boolean }> = {
      dcl_badges: {
        label: verified ? t('identity.repActManageWallets') : t('identity.repActBindWallet'),
        proofTab: true,
      },
      proof_bindings: {
        label: verified ? t('identity.repActAddBinding') : t('identity.repActBindAccount'),
        proofTab: true,
      },
      proof_security: {
        label: verified ? t('identity.repActManageKeys') : t('identity.repActAddSecondFactor'),
        proofTab: true,
      },
      deployed_spaces: {
        label: verified ? t('identity.repActViewSpaces') : t('identity.repActDeploySpace'),
        href: '/scenes',
      },
      hosted_events: {
        label: verified ? t('identity.repActViewEvents') : t('identity.repActHostEvent'),
        href: '/events',
      },
      beat_attendance: { label: t('identity.repActFindEvents'), href: '/whats-on' },
    }
    const cfg = labelMap[key]
    if (!cfg) return null
    if (cfg.proofTab) {
      return onOpenProofTab ? (
        <button
          type="button"
          onClick={onOpenProofTab}
          className="text-[11px] font-medium text-blue-300 hover:text-white"
        >
          {cfg.label} →
        </button>
      ) : (
        <Link href="/identity" className="text-[11px] font-medium text-blue-300 hover:text-white">
          {cfg.label} →
        </Link>
      )
    }
    return (
      <Link href={cfg.href!} className="text-[11px] font-medium text-blue-300 hover:text-white">
        {cfg.label} →
      </Link>
    )
  }

  const activeLedgerRows = ledgerTab === 'received' ? received : ledgerTab === 'sent' ? sent : awards

  return (
    <div className="space-y-6">
      {/* Alerts */}
      {error && (
        <p role="alert" className="rounded-xl border border-red-800 bg-red-950/50 p-3.5 text-sm text-red-200">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-xl border border-emerald-800 bg-emerald-950/50 p-3.5 text-sm text-emerald-200">
          {notice}
        </p>
      )}

      {/* Personal Standing Header + 3 Live-Economics Cards */}
      <section aria-labelledby="personal-standing-heading" className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            {profile.identity.avatarUrl ? (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={profile.identity.avatarUrl}
                alt={profile.identity.displayName}
                className="h-11 w-11 rounded-full border border-gray-700 object-cover"
              />
            ) : (
              <span className="flex h-11 w-11 items-center justify-center rounded-full border border-gray-700 bg-gray-800 text-base font-semibold text-white">
                {profile.identity.displayName.trim().charAt(0).toUpperCase() || '?'}
              </span>
            )}
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="personal-standing-heading" className="text-base font-semibold text-white">
                  {profile.identity.displayName}
                </h2>
                <span className="font-mono text-xs text-gray-400">@{profile.identity.handle}</span>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${trustTierBadgeClasses(
                    profile.tier.tier,
                  )}`}
                >
                  {profile.tier.label}
                </span>
                {standing?.rank != null && (
                  <span className="rounded-full border border-gray-700 bg-gray-800/80 px-2.5 py-0.5 font-mono text-[11px] text-gray-200">
                    {t('identity.repRank', { rank: String(standing.rank), total: String(standing.totalIdentities) })}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-gray-400">
                {profile.signals.verifiedSignalsCount === 1
                  ? t('identity.repSummaryOne', {
                      received: String(profile.giftsReceivedCount),
                      sent: String(profile.giftsSentCount),
                    })
                  : t('identity.repSummaryMany', {
                      signals: String(profile.signals.verifiedSignalsCount),
                      received: String(profile.giftsReceivedCount),
                      sent: String(profile.giftsSentCount),
                    })}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {ownedIdentities.length > 1 && (
              <select
                aria-label={t('identity.repSelectIdentityAria')}
                value={profile.identity.id}
                onChange={(e) => {
                  setGiftTarget(null)
                  setSelectedIdentityId(e.target.value)
                }}
                className="rounded-lg border border-gray-700 bg-gray-950 px-2.5 py-1.5 text-xs text-gray-200"
              >
                {ownedIdentities.map((idOpt) => (
                  <option key={idOpt.id} value={idOpt.id}>
                    @{idOpt.handle}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={() => handleCopyProfileLink(profile.identity.handle)}
              className="rounded-lg border border-gray-700 bg-gray-800/80 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700"
            >
              {copiedLink ? t('identity.repLinkCopied') : t('identity.repCopyProfileLink')}
            </button>
            <Link
              href={`/proof/${encodeURIComponent(profile.identity.handle)}/`}
              className="rounded-lg border border-gray-800 bg-gray-950 px-3 py-1.5 text-xs font-medium text-gray-300 hover:border-gray-700 hover:text-white"
            >
              {t('identity.repPublicProfile')}
            </Link>
            <button
              type="button"
              disabled={syncing}
              onClick={handleSync}
              className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50"
            >
              {syncing ? t('identity.repSyncing') : t('identity.repSyncAwards')}
            </button>
          </div>
        </div>

        {/* 3 Live-Economics Cards */}
        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          {/* Karma Card */}
          <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs font-medium uppercase tracking-wide text-emerald-300">
                  {t('identity.repKarmaCardTitle')}
                </span>
                <span className="font-mono text-[11px] text-gray-400">
                  {profile.uniqueEndorsersCount === 1
                    ? t('identity.repEndorserOne')
                    : t('identity.repEndorserMany', { count: String(profile.uniqueEndorsersCount) })}
                </span>
              </div>
              <p className="mt-1 font-mono text-2xl font-bold text-white">{profile.karma.toFixed(2)}</p>
              <p className="mt-1 text-[11px] text-gray-400">
                {t('identity.repLifetimeEarned')}{' '}
                <strong className="font-mono text-gray-200">{profile.lifetimeKarmaEarned.toFixed(2)}</strong>
              </p>
            </div>
            <p className="mt-3 text-[11px] text-gray-400">
              {profile.karma > 0 ? (
                <>
                  {t('identity.repFreshnessPrefix')}{' '}
                  <span className="font-mono text-gray-300">-{decayPerDay.toFixed(2)}{t('identity.repPerDay')}</span> ·{' '}
                  <span className="font-mono text-blue-300">+{recycledPerDay.toFixed(2)}{t('identity.repPerDay')}</span>{' '}
                  {t('identity.repRecyclesToDharma')}
                </>
              ) : (
                <>{t('identity.repKarmaEmpty', { handle: profile.identity.handle })}</>
              )}
            </p>
          </div>

          {/* Dharma Card */}
          <div
            className={`rounded-xl border p-4 flex flex-col justify-between ${
              isAtDharmaCap ? 'border-blue-800/80 bg-blue-950/20' : 'border-gray-800 bg-gray-950/70'
            }`}
          >
            <div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs font-medium uppercase tracking-wide text-blue-300">
                  {t('identity.repDharmaCardTitle')}
                </span>
                <span className="font-mono text-[11px] text-gray-400">
                  {t('identity.repCapValue', { cap: profile.maxDharma.toFixed(1) })}
                </span>
              </div>
              <p className="mt-1 font-mono text-2xl font-bold text-white">{profile.dharma.toFixed(2)}</p>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-gray-800">
                <div
                  className={`h-full rounded-full ${isAtDharmaCap ? 'bg-blue-400' : 'bg-blue-500'}`}
                  style={{
                    width: `${Math.min(100, (profile.dharma / Math.max(1, profile.maxDharma)) * 100)}%`,
                  }}
                />
              </div>
            </div>
            <div className="mt-3 text-[11px]">
              {!profile.tier.eligibleToGift ? (
                <p className="text-amber-300">
                  {t('identity.repDharmaPaused', { rate: accrualPerDay.toFixed(2) })}
                </p>
              ) : isAtDharmaCap ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-blue-200">{t('identity.repDharmaFull')}</span>
                  <button
                    type="button"
                    onClick={() => openQuickGift()}
                    className="font-semibold text-blue-300 underline underline-offset-2 hover:text-white"
                  >
                    {t('identity.repGiftNow')}
                  </button>
                </div>
              ) : (
                <p className="text-gray-400">
                  {t('identity.repAccruing')}{' '}
                  <span className="font-mono text-gray-200">+{totalInflowPerDay.toFixed(2)}{t('identity.repPerDay')}</span>
                  {recycledPerDay > 0 ? t('identity.repInclRecycled') : ''} ·{' '}
                  {daysToFull < 1
                    ? t('identity.repFullUnderDay')
                    : t('identity.repFullInDays', { days: String(Math.ceil(daysToFull)) })}
                </p>
              )}
            </div>
          </div>

          {/* Next Tier Card */}
          <TierProgressCard profile={profile} />
        </div>
      </section>

      {/* Quick Recognize Someone Bar */}
      <section
        aria-labelledby="quick-recognize-heading"
        className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 id="quick-recognize-heading" className="text-sm font-semibold text-white">
              {t('identity.repRecognizeTitle')}
            </h3>
            <p className="mt-0.5 text-xs text-gray-400">
              {profile.tier.eligibleToGift
                ? t('identity.repRecognizeEligible', { dharma: profile.dharma.toFixed(2) })
                : t('identity.repRecognizeIneligible')}
            </p>
          </div>
          {profile.tier.eligibleToGift && (
            <div className="w-full sm:w-72">
              <label htmlFor="personal-recognize-search" className="sr-only">
                {t('identity.repSearchAria')}
              </label>
              <input
                ref={searchInputRef}
                id="personal-recognize-search"
                type="search"
                value={memberQuery}
                onChange={(e) => setMemberQuery(e.target.value)}
                placeholder={t('identity.repSearchPlaceholder')}
                className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
              />
            </div>
          )}
        </div>

        {/* Quick-pick chips from recent endorsers */}
        {profile.tier.eligibleToGift && !memberQuery.trim() && recentPeers.length > 0 && !giftTarget && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-[11px] text-gray-400">{t('identity.repRecentlyRecognized')}</span>
            {recentPeers.map((peer) => (
              <button
                key={peer.id}
                type="button"
                onClick={() => openQuickGift(peer)}
                className="rounded-full border border-gray-700 bg-gray-800/80 px-2.5 py-1 text-[11px] text-gray-200 hover:border-blue-600 hover:text-white"
              >
                @{peer.handle}
              </button>
            ))}
          </div>
        )}

        {/* Search results dropdown */}
        {profile.tier.eligibleToGift && memberQuery.trim() && (
          <div className="mt-3 rounded-xl border border-gray-800 bg-gray-950/80 p-2">
            {searching ? (
              <p className="px-2 py-2 text-xs text-gray-400">{t('identity.repSearching')}</p>
            ) : searchResults.length === 0 ? (
              <p className="px-2 py-2 text-xs text-gray-400">
                {t('identity.repNoMatches', { query: memberQuery.trim() })}
              </p>
            ) : (
              <ul className="divide-y divide-gray-800/80">
                {searchResults.map((entry) => (
                  <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 px-2 py-2 text-xs">
                    <div className="flex items-center gap-2.5">
                      <span className="font-semibold text-white">{entry.displayName}</span>
                      <span className="font-mono text-gray-400">@{entry.handle}</span>
                      <span className="text-[11px] text-emerald-300">{entry.karma.toFixed(1)} Karma</span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        openQuickGift({
                          id: entry.id,
                          handle: entry.handle,
                          displayName: entry.displayName,
                          avatarUrl: entry.avatarUrl,
                        })
                      }
                      className="rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-500"
                    >
                      {t('identity.repSelect')}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Inline SendKarmaForm */}
        {giftTarget && token && (
          <div className="mt-4">
            <SendKarmaForm
              token={token}
              idPrefix={`personal-gift-${giftTarget.id}`}
              fromIdentityId={profile.identity.id}
              recipient={giftTarget}
              availableDharma={profile.dharma}
              eligibleToGift={profile.tier.eligibleToGift}
              priorPairGifts30d={overview.recentRecipientCounts30d?.[giftTarget.id] ?? 0}
              onSuccess={(msg) => {
                setNotice(msg)
                setGiftTarget(null)
                setHasPickedTab(true)
                setLedgerTab('sent')
                void loadOverview(profile.identity.id, false)
              }}
              onCancel={() => setGiftTarget(null)}
            />
          </div>
        )}
      </section>

      {/* Main 2-Column Workspace: Personal Activity (Left) + Earn Signals Checklist (Right) */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left Column: Strengths + Personal Ledger */}
        <section aria-labelledby="personal-activity-heading" className="lg:col-span-7 space-y-5">
          {categories.length > 0 && (
            <div className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-400">{t('identity.repKnownFor')}</h3>
              <div className="mt-3 flex flex-wrap gap-2">
                {categories.map((cat) => (
                  <div
                    key={cat.category}
                    className="inline-flex items-center gap-2 rounded-lg border border-gray-800 bg-gray-950/80 px-3 py-1.5 text-xs"
                  >
                    <span className="font-medium text-white">{cat.label}</span>
                    <span className="font-mono text-emerald-300">+{cat.totalKarma.toFixed(1)}</span>
                    <span className="text-[11px] text-gray-400">({cat.count})</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 id="personal-activity-heading" className="text-sm font-semibold text-white">
                {t('identity.repActivityTitle')}
              </h3>
              <div className="inline-flex rounded-lg border border-gray-800 bg-gray-950 p-0.5 text-xs">
                {(
                  [
                    { key: 'received', label: t('identity.repTabReceived', { count: String(received.length) }) },
                    { key: 'sent', label: t('identity.repTabSent', { count: String(sent.length) }) },
                    { key: 'awards', label: t('identity.repTabAwards', { count: String(awards.length) }) },
                  ] as Array<{ key: LedgerTab; label: string }>
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                      setHasPickedTab(true)
                      setLedgerTab(item.key)
                    }}
                    className={`rounded-md px-2.5 py-1 transition-colors ${
                      ledgerTab === item.key ? 'bg-white/[0.08] font-medium text-white' : 'text-gray-400 hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {activeLedgerRows.length === 0 ? (
              <div className="mt-4 rounded-xl border border-dashed border-gray-800 bg-gray-950/40 p-6 text-center text-xs text-gray-400">
                {ledgerTab === 'received' && (
                  <>
                    <p className="text-gray-300">{t('identity.repEmptyReceived')}</p>
                    <p className="mt-1">
                      {t('identity.repEmptyReceivedHint1')}{' '}
                      <span className="font-mono text-gray-200">@{profile.identity.handle}</span>{' '}
                      {t('identity.repEmptyReceivedHint2')}
                    </p>
                  </>
                )}
                {ledgerTab === 'sent' && (
                  <>
                    <p className="text-gray-300">{t('identity.repEmptySent')}</p>
                    <p className="mt-1">
                      {profile.tier.eligibleToGift
                        ? t('identity.repEmptySentEligible')
                        : t('identity.repEmptySentIneligible')}
                    </p>
                  </>
                )}
                {ledgerTab === 'awards' && (
                  <>
                    <p className="text-gray-300">{t('identity.repEmptyAwards')}</p>
                    <p className="mt-1">
                      {t('identity.repEmptyAwardsHint')}
                    </p>
                  </>
                )}
              </div>
            ) : (
              <ul className="mt-4 space-y-2.5">
                {activeLedgerRows.map((entry) => (
                  <li
                    key={entry.id}
                    className="rounded-xl border border-gray-800 bg-gray-950/60 p-3.5 text-xs text-gray-300"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {ledgerTab === 'received' && (
                          <>
                            {entry.from ? (
                              <Link
                                href={`/proof/${encodeURIComponent(entry.from.handle)}/`}
                                className="font-semibold text-white hover:text-blue-300"
                              >
                                @{entry.from.handle}
                              </Link>
                            ) : (
                              <span className="font-semibold text-gray-300">{t('identity.repCommunityMember')}</span>
                            )}
                            <span className="rounded border border-emerald-800 bg-emerald-950 px-1.5 py-0.5 font-mono text-[11px] text-emerald-300">
                              +{entry.karmaAmount.toFixed(2)} Karma
                            </span>
                            <span className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] text-gray-300">
                              {entry.categoryLabel}
                            </span>
                          </>
                        )}

                        {ledgerTab === 'sent' && (
                          <>
                            <span className="text-gray-400">{t('identity.repTo')}</span>
                            <Link
                              href={`/proof/${encodeURIComponent(entry.to.handle)}/`}
                              className="font-semibold text-white hover:text-blue-300"
                            >
                              @{entry.to.handle}
                            </Link>
                            <span className="rounded border border-blue-900 bg-blue-950/70 px-1.5 py-0.5 font-mono text-[11px] text-blue-200">
                              -{entry.dharmaAmount.toFixed(2)} Dharma → +{entry.karmaAmount.toFixed(2)} Karma
                            </span>
                            <span className="rounded bg-gray-800 px-1.5 py-0.5 font-mono text-[10px] text-gray-300">
                              {Math.round(entry.effectiveness * 100)}%
                            </span>
                            <span className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] text-gray-300">
                              {entry.categoryLabel}
                            </span>
                          </>
                        )}

                        {ledgerTab === 'awards' && (
                          <>
                            <span className="rounded border border-blue-900 bg-blue-950/70 px-1.5 py-0.5 font-mono text-[11px] text-blue-200">
                              +{entry.dharmaAmount.toFixed(2)} Dharma
                            </span>
                            <span className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] text-gray-300">
                              {entry.categoryLabel}
                            </span>
                          </>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-gray-500">{formatShortDate(entry.createdAt)}</span>
                        {ledgerTab === 'received' &&
                          entry.from &&
                          !myIdentityIds.has(entry.from.id) &&
                          profile.tier.eligibleToGift &&
                          profile.dharma >= 0.1 && (
                            <button
                              type="button"
                              onClick={() =>
                                openQuickGift({
                                  id: entry.from!.id,
                                  handle: entry.from!.handle,
                                  displayName: entry.from!.displayName,
                                  avatarUrl: entry.from!.avatarUrl,
                                })
                              }
                              className="rounded border border-gray-700 bg-gray-800 px-2 py-0.5 text-[11px] font-medium text-gray-200 hover:bg-gray-700 hover:text-white"
                            >
                              {t('identity.repRecognizeBack')}
                            </button>
                          )}
                      </div>
                    </div>

                    {entry.reason && (
                      <p className="mt-1.5 leading-relaxed text-gray-300">
                        {ledgerTab === 'awards' ? entry.reason : `“${entry.reason}”`}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* Right Column: Actionable Signals & Earn Checklist */}
        <aside aria-labelledby="earn-signals-heading" className="lg:col-span-5 space-y-4">
          {profile.signals.dclTrustBadges && profile.signals.dclTrustBadges.length > 0 && (
            <div className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-white">{t('identity.repDclBadgesTitle')}</h3>
                <span className="font-mono text-xs text-gray-400">
                  {t('identity.repDclBadgesEarned', {
                    earned: String(profile.signals.dclTrustBadgesCount ?? 0),
                    total: String(profile.signals.dclTrustBadges.length),
                  })}
                </span>
              </div>
              <p className="mt-1 text-xs text-gray-400">
                {t('identity.repDclBadgesDesc', {
                  reward: (rules?.awards.dclTrustBadge ?? 0.75).toFixed(2),
                })}
              </p>
              <ul className="mt-3.5 grid gap-2 sm:grid-cols-2 lg:grid-cols-1">
                {profile.signals.dclTrustBadges.map((badge) => (
                  <li
                    key={badge.id}
                    className={`flex items-center gap-3 rounded-xl border p-2.5 text-xs ${
                      badge.earned
                        ? 'border-emerald-900/60 bg-emerald-950/15 text-gray-100'
                        : 'border-gray-800/80 bg-gray-950/50 text-gray-400 opacity-75'
                    }`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={badge.imageUrl}
                      alt={badge.name}
                      className={`h-9 w-9 shrink-0 object-contain ${badge.earned ? '' : 'grayscale opacity-60'}`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-semibold text-white">{badge.name}</span>
                        <span
                          className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                            badge.earned
                              ? 'border border-emerald-800 bg-emerald-950 text-emerald-300'
                              : 'bg-gray-800 text-gray-400'
                          }`}
                        >
                          {badge.earned ? (badge.tierName || t('identity.repVerified')) : t('identity.repLocked')}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-gray-400">{badge.requirement}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5">
            <div className="flex items-center justify-between gap-2">
              <h3 id="earn-signals-heading" className="text-sm font-semibold text-white">
                {t('identity.repEarnTitle')}
              </h3>
              <span className="font-mono text-xs text-gray-400">
                {t('identity.repEarnCount', { count: String(profile.signals.verifiedSignalsCount) })}
              </span>
            </div>
            <p className="mt-1 text-xs text-gray-400">
              {t('identity.repEarnDesc')}
            </p>

            <ul className="mt-4 space-y-2.5">
              {sortedHighlights.map((h) => {
                const quota = quotaNote(h.key)
                return (
                  <li
                    key={h.key}
                    className={`rounded-xl border p-3.5 text-xs ${
                      h.verified
                        ? 'border-emerald-900/60 bg-emerald-950/15 text-gray-200'
                        : 'border-gray-800 bg-gray-950/70 text-gray-300'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-semibold text-white">
                        {h.verified ? '✓ ' : ''}
                        {h.label}
                      </span>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                          h.verified
                            ? 'border border-emerald-800 bg-emerald-950 text-emerald-300'
                            : 'bg-gray-800 text-gray-300'
                        }`}
                      >
                        {h.verified ? t('identity.repVerified') : t('identity.repAvailable')}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-gray-400">{h.detail}</p>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      {quota ? <span className="font-mono text-[10px] text-gray-500">{quota}</span> : <span />}
                      {renderSignalAction(h.key, h.verified)}
                    </div>
                  </li>
                )
              })}
            </ul>
          </div>

          <div className="rounded-xl border border-gray-800/80 bg-gray-900/40 p-4 text-xs text-gray-400 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-medium text-gray-200">{t('identity.repDirTitle')}</p>
              <p className="mt-0.5 text-[11px] text-gray-400">
                {t('identity.repDirDesc')}
              </p>
            </div>
            <Link
              href="/trust/reputation/"
              className="shrink-0 rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 hover:text-white"
            >
              {t('identity.repOpenPublicPage')}
            </Link>
          </div>
        </aside>
      </div>
    </div>
  )
}
