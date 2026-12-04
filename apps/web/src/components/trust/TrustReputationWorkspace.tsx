'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useAuth } from '@/lib/auth'
import { ShieldIcon } from '@/components/icons'
import { SendKarmaForm } from '@/components/trust/SendKarmaForm'
import {
  fetchMyTrustOverview,
  fetchTrustLeaderboard,
  fetchTrustStats,
  syncMyTrustContributions,
  trustTierBadgeClasses,
  type MyTrustOverview,
  type TrustLeaderboardEntry,
  type TrustStatsData,
} from '@/lib/trust'

export default function TrustReputationWorkspace({ embedded = false }: { embedded?: boolean }) {
  const { user, token } = useAuth()
  const [stats, setStats] = useState<TrustStatsData | null>(null)
  const [entries, setEntries] = useState<TrustLeaderboardEntry[]>([])
  const [myTrust, setMyTrust] = useState<MyTrustOverview | null>(null)
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [giftTarget, setGiftTarget] = useState<TrustLeaderboardEntry | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const loadAll = useCallback(
    async (queryText = '') => {
      try {
        const [st, lb] = await Promise.all([fetchTrustStats(), fetchTrustLeaderboard(queryText, 60)])
        setStats(st)
        setEntries(lb.entries)
        if (token && user && !user.trial) {
          const mine = await fetchMyTrustOverview(token).catch(() => null)
          setMyTrust(mine)
        } else {
          setMyTrust(null)
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load Virvi Trust reputation data')
      } finally {
        setLoading(false)
      }
    },
    [token, user],
  )

  useEffect(() => {
    void loadAll(search)
  }, [loadAll, search])

  async function handleSyncContributions() {
    if (!token) return
    setSyncing(true)
    setError(null)
    setNotice(null)
    try {
      const updated = await syncMyTrustContributions(token)
      setMyTrust(updated)
      if (updated.newlyAwardedCount > 0) {
        setNotice(
          `Credited +${updated.newlyAwardedDharma.toFixed(2)} Dharma across ${updated.newlyAwardedCount} newly verified contribution${updated.newlyAwardedCount === 1 ? '' : 's'}!`,
        )
      } else {
        setNotice('All verified contributions are already up to date.')
      }
      await loadAll(search)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sync contributions')
    } finally {
      setSyncing(false)
    }
  }

  const myIdentityId = myTrust?.profile?.identity.id ?? null

  return (
    <div className={embedded ? 'max-w-5xl' : 'mx-auto max-w-5xl'}>
      {/* Top Navigation */}
      {!embedded && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4 text-sm text-gray-400">
            <Link href="/trust/" className="hover:text-white">
              ← Virvi Trust
            </Link>
            <Link href="/proof/" className="hover:text-white">
              Virvi Proof
            </Link>
          </div>
          <Link
            href="/proof/manage/"
            className="rounded-lg border border-blue-800 bg-blue-950/50 px-3.5 py-1.5 text-xs font-semibold text-blue-200 hover:bg-blue-900/60"
          >
            Manage Virvi Proof Identity
          </Link>
        </div>
      )}

      {/* Hero */}
      <header className={`${embedded ? '' : 'mt-6 '}rounded-2xl border border-gray-800 bg-gray-900/70 p-6 sm:p-8`}>
          <div className="flex flex-wrap items-center gap-2">
            <p className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-accent">
              <ShieldIcon size={15} /> Virvi Trust Reputation
            </p>
            <span className="rounded-full border border-emerald-800 bg-emerald-950/70 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
              Cross-Metaverse &amp; AR
            </span>
          </div>
          {embedded ? (
            <h2 className="mt-3 text-2xl font-bold tracking-tight text-white sm:text-3xl">
              Dharma &amp; Karma for the Open Metaverse
            </h2>
          ) : (
            <h1 className="mt-3 text-3xl font-bold tracking-tight text-white sm:text-4xl">
              Dharma &amp; Karma for the Open Metaverse
            </h1>
          )}
          <p className="mt-3 max-w-3xl text-sm leading-relaxed text-gray-300">
            Inspired by Decentraland Trust and expanded across every world Virvi supports (Decentraland, Hyperfy, AR,
            and live events). Earn <strong className="text-white">Dharma</strong> (your giving budget) from verified
            contributions — like deploying Spaces, hosting events in deployed Spaces, claiming BEATs, and anchoring your{' '}
            <strong className="text-white">Virvi Proof</strong> identity — then gift it to recognize others as{' '}
            <strong className="text-white">Karma</strong>.
          </p>

          {stats && (
            <dl className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                <dt className="text-[11px] uppercase tracking-wide text-gray-400">Proof Identities</dt>
                <dd className="mt-1 font-mono text-xl font-bold text-white">{stats.totals.identities}</dd>
              </div>
              <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                <dt className="text-[11px] uppercase tracking-wide text-gray-400">Karma Gifts Sent</dt>
                <dd className="mt-1 font-mono text-xl font-bold text-emerald-300">{stats.totals.karmaGifts}</dd>
              </div>
              <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                <dt className="text-[11px] uppercase tracking-wide text-gray-400">Karma Circulated</dt>
                <dd className="mt-1 font-mono text-xl font-bold text-blue-300">
                  {stats.totals.lifetimeKarmaCirculated.toFixed(2)}
                </dd>
              </div>
              <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                <dt className="text-[11px] uppercase tracking-wide text-gray-400">Contribution Awards</dt>
                <dd className="mt-1 font-mono text-xl font-bold text-purple-300">
                  {stats.totals.contributionAwards}
                </dd>
              </div>
            </dl>
          )}
        </header>

        {error && (
          <p role="alert" className="mt-4 rounded-xl border border-red-800 bg-red-950/50 p-3.5 text-sm text-red-200">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="mt-4 rounded-xl border border-emerald-800 bg-emerald-950/50 p-3.5 text-sm text-emerald-200">
            {notice}
          </p>
        )}

        {/* 2-Minute Explainer Video */}
        <section
          aria-labelledby="trust-explainer-heading"
          className="mt-8 rounded-2xl border border-gray-800 bg-gray-900/60 p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 id="trust-explainer-heading" className="text-lg font-semibold text-white">
                How Virvi Trust Works in 2 Minutes
              </h2>
              <p className="mt-0.5 text-xs text-gray-400">
                A quick walkthrough of Virvi Proof identity, Dharma &amp; Karma, Proof of Contribution, and sybil
                protections.
              </p>
            </div>
            <span className="rounded-full border border-cyan-800/80 bg-cyan-950/60 px-2.5 py-0.5 font-mono text-[11px] font-medium text-cyan-200">
              1:58 · HD Video
            </span>
          </div>
          <div className="mt-4 overflow-hidden rounded-xl border border-gray-800 bg-gray-950">
            <video
              controls
              playsInline
              preload="metadata"
              poster="/videos/virvi-trust-reputation-poster.webp"
              aria-label="Virvi Trust Reputation 2-minute explainer video"
              className="aspect-video w-full bg-gray-950"
            >
              <source src="/videos/virvi-trust-reputation-explainer.mp4" type="video/mp4" />
              <track
                kind="captions"
                src="/videos/virvi-trust-reputation-explainer.vtt"
                srcLang="en"
                label="English"
              />
              Your browser does not support embedded video.{' '}
              <a href="/videos/virvi-trust-reputation-explainer.mp4" className="text-blue-300 underline">
                Download the explainer MP4
              </a>
              .
            </video>
          </div>
        </section>

        {/* Your Reputation & Proof-of-Contribution Card */}
        <section aria-labelledby="my-trust-heading" className="mt-8 rounded-2xl border border-gray-800 bg-gray-900/60 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="my-trust-heading" className="text-lg font-semibold text-white">
              Your Dharma &amp; Karma
            </h2>
            {myTrust?.hasIdentity && myTrust.profile && (
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${trustTierBadgeClasses(
                    myTrust.profile.tier.tier,
                  )}`}
                >
                  {myTrust.profile.tier.label}
                </span>
                <button
                  type="button"
                  disabled={syncing}
                  onClick={handleSyncContributions}
                  className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                >
                  {syncing ? 'Checking contributions…' : 'Sync Contribution Awards'}
                </button>
              </div>
            )}
          </div>

          {!user || user.trial ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-gray-800 bg-gray-950/60 p-4 text-sm text-gray-300">
              <p>
                Sign in and claim a free <strong className="text-white">Virvi Proof</strong> identity to earn Dharma
                from your Spaces, Events, and BEATs and recognize other community members with Karma.
              </p>
              <Link
                href="/proof/manage/"
                className="shrink-0 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
              >
                Get Started Free →
              </Link>
            </div>
          ) : !myTrust?.hasIdentity || !myTrust.profile ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-blue-900/70 bg-blue-950/20 p-4 text-sm text-gray-300">
              <p>
                Create your free <strong className="text-white">Virvi Proof</strong> cryptographic identity to unlock
                your Dharma &amp; Karma balance.
              </p>
              <Link
                href="/proof/manage/"
                className="shrink-0 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
              >
                Create Free Virvi Proof →
              </Link>
            </div>
          ) : (
            <div className="mt-4 space-y-5">
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-4">
                  <div className="flex items-baseline justify-between">
                    <span className="text-xs font-medium uppercase tracking-wide text-blue-300">Dharma (To Give)</span>
                    <span className="font-mono text-xs text-gray-400">
                      Cap {myTrust.profile.maxDharma.toFixed(1)}
                    </span>
                  </div>
                  <p className="mt-1 font-mono text-2xl font-bold text-white">{myTrust.profile.dharma.toFixed(2)}</p>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-gray-800">
                    <div
                      className="h-full rounded-full bg-blue-500"
                      style={{
                        width: `${Math.min(100, (myTrust.profile.dharma / Math.max(1, myTrust.profile.maxDharma)) * 100)}%`,
                      }}
                    />
                  </div>
                  <p className="mt-1.5 text-[11px] text-gray-400">
                    Cannot be spent on yourself · Gift to recognize others
                  </p>
                </div>

                <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-4">
                  <span className="text-xs font-medium uppercase tracking-wide text-emerald-300">Karma (Earned)</span>
                  <p className="mt-1 font-mono text-2xl font-bold text-white">{myTrust.profile.karma.toFixed(2)}</p>
                  <p className="mt-2 text-[11px] text-gray-400">
                    Lifetime earned: <strong className="text-gray-200">{myTrust.profile.lifetimeKarmaEarned.toFixed(2)}</strong>
                  </p>
                  <p className="mt-0.5 text-[11px] text-gray-400">
                    50% of decayed Karma recycles back into your Dharma
                  </p>
                </div>

                <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-4">
                  <span className="text-xs font-medium uppercase tracking-wide text-purple-300">Community Reach</span>
                  <p className="mt-1 font-mono text-2xl font-bold text-white">
                    {myTrust.profile.uniqueEndorsersCount}{' '}
                    <span className="text-sm font-normal text-gray-400">
                      endorser{myTrust.profile.uniqueEndorsersCount === 1 ? '' : 's'}
                    </span>
                  </p>
                  <p className="mt-2 text-[11px] text-gray-400">
                    {myTrust.profile.giftsReceivedCount} received · {myTrust.profile.giftsSentCount} sent ·{' '}
                    {myTrust.profile.signals.verifiedSignalsCount} verified signal
                    {myTrust.profile.signals.verifiedSignalsCount === 1 ? '' : 's'}
                  </p>
                  <Link
                    href={`/proof/${encodeURIComponent(myTrust.profile.identity.handle)}/`}
                    className="mt-1 inline-block text-[11px] text-blue-300 underline underline-offset-2 hover:text-white"
                  >
                    View your public @{myTrust.profile.identity.handle} profile
                  </Link>
                </div>
              </div>

              {/* Verified Signals & Proof-of-Contribution Checklist */}
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-400">
                  Verified Signals &amp; Proof-of-Contribution Dharma
                </h3>
                <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                  {myTrust.profile.signals.highlights.map((h) => (
                    <li
                      key={h.key}
                      className={`rounded-xl border p-3 text-xs ${
                        h.verified
                          ? 'border-emerald-900/70 bg-emerald-950/20 text-emerald-100'
                          : 'border-gray-800 bg-gray-950/50 text-gray-400'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-white">{h.label}</span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                            h.verified
                              ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                              : 'bg-gray-800 text-gray-400'
                          }`}
                        >
                          {h.verified ? 'Verified' : 'Available'}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] opacity-90">{h.detail}</p>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </section>

        {/* Community Leaderboard & Directory */}
        <section aria-labelledby="leaderboard-heading" className="mt-8">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="leaderboard-heading" className="text-lg font-semibold text-white">
                Community Reputation Directory
              </h2>
              <p className="mt-0.5 text-xs text-gray-400">
                Ranked by live decayed Karma and unique community endorsers. Click any member to send Karma or inspect
                their cryptographic Virvi Proof profile.
              </p>
            </div>
            <div className="w-full sm:w-64">
              <label htmlFor="trust-search" className="sr-only">
                Search community members by handle or name
              </label>
              <input
                id="trust-search"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search @handle or name…"
                className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white placeholder-gray-500"
              />
            </div>
          </div>

          {loading ? (
            <div className="mt-4 rounded-xl border border-gray-800 bg-gray-900/40 p-8 text-center text-sm text-gray-400">
              Loading community reputation scores…
            </div>
          ) : entries.length === 0 ? (
            <div className="mt-4 rounded-xl border border-gray-800 bg-gray-900/40 p-8 text-center text-sm text-gray-400">
              No matching Virvi Proof identities found yet.
            </div>
          ) : (
            <div className="mt-4 space-y-2.5">
              {entries.map((entry, idx) => {
                const isSelf = myIdentityId === entry.id
                const isTarget = giftTarget?.id === entry.id
                return (
                  <div
                    key={entry.id}
                    className="rounded-xl border border-gray-800 bg-gray-900/60 p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <span className="w-6 text-center font-mono text-xs text-gray-500">#{idx + 1}</span>
                        {entry.avatarUrl ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={entry.avatarUrl}
                            alt={entry.displayName}
                            className="h-10 w-10 rounded-full border border-gray-700 object-cover"
                          />
                        ) : (
                          <span className="flex h-10 w-10 items-center justify-center rounded-full border border-gray-700 bg-gray-800 text-sm font-semibold text-white">
                            {entry.displayName.trim().charAt(0).toUpperCase() || '?'}
                          </span>
                        )}
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <Link
                              href={`/proof/${encodeURIComponent(entry.handle)}/`}
                              className="font-semibold text-white hover:text-blue-300"
                            >
                              {entry.displayName}
                            </Link>
                            <span className="font-mono text-xs text-gray-400">@{entry.handle}</span>
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${trustTierBadgeClasses(
                                entry.tier.tier,
                              )}`}
                            >
                              {entry.tier.label}
                            </span>
                          </div>
                          <p className="mt-0.5 text-xs text-gray-400">
                            <strong className="text-emerald-300">{entry.karma.toFixed(2)} Karma</strong> ·{' '}
                            {entry.uniqueEndorsersCount} endorser{entry.uniqueEndorsersCount === 1 ? '' : 's'} ·{' '}
                            <span className="text-blue-300">{entry.dharma.toFixed(2)} Dharma</span>
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`/proof/${encodeURIComponent(entry.handle)}/`}
                          className="rounded-lg border border-gray-700 bg-gray-800/80 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700"
                        >
                          Proof Profile
                        </Link>
                        {token && myTrust?.hasIdentity && myTrust.profile && !isSelf && (
                          <button
                            type="button"
                            onClick={() => setGiftTarget(isTarget ? null : entry)}
                            className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
                          >
                            {isTarget ? 'Close' : 'Send Karma'}
                          </button>
                        )}
                      </div>
                    </div>

                    {isTarget && token && myTrust?.profile && (
                      <div className="mt-3">
                        <SendKarmaForm
                          token={token}
                          idPrefix={`lb-gift-${entry.id}`}
                          recipient={{ id: entry.id, handle: entry.handle, displayName: entry.displayName }}
                          availableDharma={myTrust.profile.dharma}
                          eligibleToGift={myTrust.profile.tier.eligibleToGift}
                          priorPairGifts30d={myTrust.recentRecipientCounts30d?.[entry.id] ?? 0}
                          onSuccess={(msg) => {
                            setNotice(msg)
                            setGiftTarget(null)
                            void loadAll(search)
                          }}
                          onCancel={() => setGiftTarget(null)}
                        />
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </section>

        {/* Recent Community Recognition Feed */}
        {stats && stats.recentGifts.length > 0 && (
          <section aria-labelledby="recent-recognition-heading" className="mt-10">
            <h2 id="recent-recognition-heading" className="text-lg font-semibold text-white">
              Recent Community Recognition
            </h2>
            <ul className="mt-3 space-y-2">
              {stats.recentGifts.map((g) => (
                <li
                  key={g.id}
                  className="rounded-xl border border-gray-800 bg-gray-900/40 p-3.5 text-xs text-gray-300"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {g.from ? (
                        <Link
                          href={`/proof/${encodeURIComponent(g.from.handle)}/`}
                          className="font-semibold text-white hover:text-blue-300"
                        >
                          @{g.from.handle}
                        </Link>
                      ) : (
                        <span className="font-semibold text-gray-400">Member</span>
                      )}
                      <span className="text-gray-500">recognized</span>
                      <Link
                        href={`/proof/${encodeURIComponent(g.to.handle)}/`}
                        className="font-semibold text-white hover:text-blue-300"
                      >
                        @{g.to.handle}
                      </Link>
                      <span className="rounded bg-emerald-950 px-1.5 py-0.5 font-mono text-[11px] text-emerald-300 border border-emerald-800">
                        +{g.karmaAmount.toFixed(2)} Karma
                      </span>
                      <span className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] text-gray-300">
                        {g.categoryLabel}
                      </span>
                    </div>
                    <span className="text-[11px] text-gray-500">{new Date(g.createdAt).toLocaleString()}</span>
                  </div>
                  {g.reason && <p className="mt-1.5 text-gray-300">&ldquo;{g.reason}&rdquo;</p>}
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* How It Works & Transparent Rules */}
        {stats && (
          <section
            aria-labelledby="how-trust-works-heading"
            className="mt-10 rounded-2xl border border-gray-800 bg-gray-900/50 p-6 text-xs leading-relaxed text-gray-300"
          >
            <h2 id="how-trust-works-heading" className="text-base font-semibold text-white">
              How Virvi Dharma &amp; Karma Works
            </h2>
            <div className="mt-4 grid gap-4 md:grid-cols-3">
              <div className="rounded-xl border border-gray-800 bg-gray-950/60 p-4">
                <h3 className="text-sm font-semibold text-blue-300">1. Earn Dharma (Giving Budget)</h3>
                <p className="mt-1.5 text-gray-400">
                  Once your Virvi Proof identity has at least one verified signal, Dharma accrues gently at{' '}
                  <strong className="text-gray-200">+{stats.rules.dharmaAccrualPerDay}/day</strong> (up to{' '}
                  {stats.rules.baseMaxDharma}–{stats.rules.guardianMaxDharma} depending on tier) and via verified
                  Proof-of-Contribution awards: hosting events in confirmed deployed Spaces (+
                  {stats.rules.awards.hostedEventInDeployedSpace}), deploying Spaces (+
                  {stats.rules.awards.deployedSpace}), claiming BEATs (+{stats.rules.awards.beatAttendance}), and
                  securing/anchoring your Virvi Proof identity.
                </p>
              </div>
              <div className="rounded-xl border border-gray-800 bg-gray-950/60 p-4">
                <h3 className="text-sm font-semibold text-emerald-300">2. Gift Dharma → Peer Karma</h3>
                <p className="mt-1.5 text-gray-400">
                  Dharma can never be spent on yourself. Sending Dharma to another verified member converts it into
                  their public <strong className="text-gray-200">Karma</strong> with a category tag and note. Repeated
                  gifts to the same person within {stats.rules.pairwiseWindowDays} days scale down (100% → 75% → 50% →
                  25%) so broad community trust always outweighs two-account loops.
                </p>
              </div>
              <div className="rounded-xl border border-gray-800 bg-gray-950/60 p-4">
                <h3 className="text-sm font-semibold text-purple-300">3. Freshness &amp; 50% Recycling</h3>
                <p className="mt-1.5 text-gray-400">
                  Karma decays gently at{' '}
                  <strong className="text-gray-200">-{stats.rules.karmaDecayPerDay}/day</strong> so reputation reflects
                  active community contribution.{' '}
                  <strong className="text-gray-200">
                    {Math.round(stats.rules.karmaDecayToDharmaRatio * 100)}% of decayed Karma recycles back into your
                    own Dharma
                  </strong>{' '}
                  so trusted community guardians can keep recognizing emerging builders and hosts.
                </p>
              </div>
            </div>
          </section>
        )}
    </div>
  )
}
