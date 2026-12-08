'use client'

import { useEffect, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import ProfileBannerAvatar from '@/components/proof/ProfileBannerAvatar'
import { SendKarmaForm } from '@/components/trust/SendKarmaForm'
import { useAuth } from '@/lib/auth'
import {
  attestationLabel,
  bindingKindLabel,
  createLiveChallenge,
  evaluateTrustBook,
  eventLabel,
  fetchPublicProfile,
  pinIdentity,
  publicManifestDownloadUrl,
  storageClassLabel,
  unpinIdentity,
  type PinnedIdentity,
  type PublicProofProfile,
  type TrustBookAlert,
} from '@/lib/proof'
import {
  fetchPublicProfileAttestations,
  type PublicReceivedAttestation,
} from '@/lib/proof-phase2'
import {
  fetchMyTrustOverview,
  fetchTrustProfile,
  trustTierBadgeClasses,
  type MyTrustOverview,
  type TrustProfileData,
} from '@/lib/trust'

function extractHandleFromLocation(): string {
  if (typeof window === 'undefined') return ''
  const parts = window.location.pathname.replace(/^\/+|\/+$/g, '').split('/')
  if (parts[0] === 'proof' && parts[1] && parts[1] !== '_') {
    try {
      return decodeURIComponent(parts[1])
    } catch {
      return parts[1]
    }
  }
  return ''
}

export default function ProofProfileClient() {
  const router = useRouter()
  const { user, token } = useAuth()
  const [lookupKey, setLookupKey] = useState('')
  const [profile, setProfile] = useState<PublicProofProfile | null>(null)
  const [trustProfile, setTrustProfile] = useState<TrustProfileData | null>(null)
  const [receivedAttestations, setReceivedAttestations] = useState<PublicReceivedAttestation[]>([])
  const [myTrust, setMyTrust] = useState<MyTrustOverview | null>(null)
  const [showSendKarma, setShowSendKarma] = useState(false)
  const [karmaNotice, setKarmaNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [pinned, setPinned] = useState<PinnedIdentity | null>(null)
  const [trustAlerts, setTrustAlerts] = useState<TrustBookAlert[]>([])
  const [copiedField, setCopiedField] = useState<string | null>(null)
  const [expandedKeyId, setExpandedKeyId] = useState<string | null>(null)
  const [showChallengeForm, setShowChallengeForm] = useState(false)
  const [challengeRecipient, setChallengeRecipient] = useState('')
  const [challengePlatform, setChallengePlatform] = useState('')
  const [challengeDescription, setChallengeDescription] = useState('')
  const [challengeTtl, setChallengeTtl] = useState('300')
  const [challengeRequirePq, setChallengeRequirePq] = useState(false)
  const [creatingChallenge, setCreatingChallenge] = useState(false)
  const [challengeError, setChallengeError] = useState<string | null>(null)

  useEffect(() => {
    const key = extractHandleFromLocation()
    setLookupKey(key)
    if (!key) {
      setLoading(false)
      setError('No identity handle or URN specified.')
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    fetchPublicProfile(key)
      .then((data) => {
        if (cancelled) return
        setProfile(data)
        const tb = evaluateTrustBook({
          urn: data.identity.urn,
          handle: data.identity.handle,
          genesisFingerprint: data.identity.genesisFingerprint,
          activeKeyFingerprints: data.credentials
            .filter((c) => c.status === 'active')
            .map((c) => c.keyFingerprint),
        })
        setPinned(tb.pinned)
        setTrustAlerts(tb.alerts)
        fetchTrustProfile(data.identity.handle)
          .then((tp) => {
            if (!cancelled) setTrustProfile(tp)
          })
          .catch(() => {})
        fetchPublicProfileAttestations(data.identity.handle)
          .then((att) => {
            if (!cancelled && att) setReceivedAttestations(att.attestations)
          })
          .catch(() => {})
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : 'Unable to load identity profile')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!token || !user || user.trial) {
      setMyTrust(null)
      return
    }
    let cancelled = false
    fetchMyTrustOverview(token)
      .then((overview) => {
        if (!cancelled) setMyTrust(overview)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [token, user])

  async function refreshTrustAfterGift(message: string) {
    setKarmaNotice(message)
    setShowSendKarma(false)
    if (profile) {
      fetchTrustProfile(profile.identity.handle)
        .then((tp) => setTrustProfile(tp))
        .catch(() => {})
    }
    if (token && user && !user.trial) {
      fetchMyTrustOverview(token)
        .then((overview) => setMyTrust(overview))
        .catch(() => {})
    }
  }

  function copyValue(label: string, value: string) {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return
    navigator.clipboard.writeText(value).then(() => {
      setCopiedField(label)
      setTimeout(() => setCopiedField((prev) => (prev === label ? null : prev)), 2000)
    }).catch(() => {})
  }

  function togglePin() {
    if (!profile) return
    if (pinned) {
      unpinIdentity(profile.identity.urn)
      setPinned(null)
      setTrustAlerts([])
    } else {
      const activeKeyFingerprints = profile.credentials
        .filter((c) => c.status === 'active')
        .map((c) => c.keyFingerprint)
      const next = pinIdentity({
        urn: profile.identity.urn,
        handle: profile.identity.handle,
        displayName: profile.identity.displayName,
        genesisFingerprint: profile.identity.genesisFingerprint,
        shortGenesisFingerprint: profile.identity.shortGenesisFingerprint,
        knownKeyFingerprints: activeKeyFingerprints,
        lastEventCount: profile.continuity.eventCount,
      })
      setPinned(next.find((p) => p.urn === profile.identity.urn) ?? null)
      setTrustAlerts([])
    }
  }

  async function handleRequestLiveProof(e: FormEvent) {
    e.preventDefault()
    if (!profile) return
    setCreatingChallenge(true)
    setChallengeError(null)
    try {
      const created = await createLiveChallenge({
        target: profile.identity.urn,
        recipient: challengeRecipient.trim() || undefined,
        platform: challengePlatform.trim() || undefined,
        description: challengeDescription.trim() || undefined,
        ttlSeconds: Number(challengeTtl) || 300,
        requirePostQuantum: challengeRequirePq || undefined,
      })
      router.push(`/proof/challenge/${encodeURIComponent(created.challengeCode)}/`)
    } catch (err) {
      setChallengeError(err instanceof Error ? err.message : 'Unable to create live challenge')
      setCreatingChallenge(false)
    }
  }

  const activeCreds = profile?.credentials.filter((c) => c.status === 'active') ?? []
  const revokedCreds = profile?.credentials.filter((c) => c.status === 'revoked' && !c.archivedAt) ?? []
  const visibleBindings = (profile?.bindings ?? []).filter((b) => !(b.status === 'revoked' && b.archivedAt))
  const receivedGifts = (trustProfile?.history ?? []).filter(
    (entry) => entry.kind === 'karma_gift' && entry.to.id === trustProfile?.identity.id,
  )
  const viewerIdentity = myTrust?.hasIdentity ? myTrust.profile : null
  const isOwnProfile = Boolean(viewerIdentity && trustProfile && viewerIdentity.identity.id === trustProfile.identity.id)
  const priorPairGifts30d =
    trustProfile && myTrust?.recentRecipientCounts30d
      ? (myTrust.recentRecipientCounts30d[trustProfile.identity.id] ?? 0)
      : 0

  return (
    <main className="min-h-screen bg-gray-950 px-4 py-10 text-gray-200 sm:px-6">
      <div className="mx-auto max-w-4xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link href="/proof/" className="text-sm text-gray-400 hover:text-white">
            ← Virvi Proof
          </Link>
          <Link
            href="/proof/manage/"
            className="text-sm font-medium text-blue-400 hover:text-blue-300"
          >
            Manage your identity
          </Link>
        </div>

        {loading && (
          <div className="mt-8 rounded-2xl border border-gray-800 bg-gray-900/60 p-8 text-center text-sm text-gray-400">
            Loading cryptographic identity profile…
          </div>
        )}

        {!loading && error && (
          <div className="mt-8 rounded-2xl border border-red-900/60 bg-red-950/30 p-8">
            <h1 className="text-xl font-semibold text-white">Identity not found</h1>
            <p className="mt-2 text-sm text-red-200">{error}</p>
            {lookupKey && (
              <p className="mt-2 font-mono text-xs text-gray-400">Looked up: {lookupKey}</p>
            )}
            <Link
              href="/proof/"
              className="mt-5 inline-block rounded-lg bg-gray-800 px-4 py-2 text-sm font-medium text-white hover:bg-gray-700"
            >
              Search another handle or ID
            </Link>
          </div>
        )}

        {!loading && profile && (
          <>
            {trustAlerts.length > 0 && (
              <div role="alert" className="mt-6 space-y-2">
                {trustAlerts.map((alert, idx) => (
                  <div
                    key={idx}
                    className={`rounded-xl border p-4 text-sm ${
                      alert.severity === 'critical'
                        ? 'border-red-500 bg-red-950/70 text-red-100'
                        : 'border-amber-600 bg-amber-950/60 text-amber-100'
                    }`}
                  >
                    <strong className="font-semibold">
                      {alert.severity === 'critical' ? 'Trust Book Alert: ' : 'Trust Book Notice: '}
                    </strong>
                    {alert.message}
                  </div>
                ))}
              </div>
            )}

            <header className="mt-6 overflow-hidden rounded-2xl border border-gray-800 bg-gray-900/70">
              <ProfileBannerAvatar
                displayName={profile.identity.displayName}
                handle={profile.identity.handle}
                avatarUrl={profile.identity.avatarUrl}
                bannerUrl={profile.identity.bannerUrl}
              />
              <div className="px-6 pb-6 pt-4 sm:px-8 sm:pb-8">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="text-2xl font-bold text-white sm:text-3xl">
                      {profile.identity.displayName}
                    </h1>
                    <span className="rounded-full border border-gray-700 bg-gray-800 px-2.5 py-0.5 font-mono text-xs text-gray-300">
                      @{profile.identity.handle}
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                        profile.continuity.chainValid
                          ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                          : 'bg-red-950 text-red-300 border border-red-800'
                      }`}
                    >
                      {profile.continuity.chainValid ? 'SHA-384 Log Verified' : 'Log Integrity Warning'}
                    </span>
                    {typeof profile.continuity.independentFactorCount === 'number' && (
                      <span className="rounded-full border border-blue-800 bg-blue-950/60 px-2.5 py-0.5 text-xs font-medium text-blue-200">
                        {profile.continuity.independentFactorCount} Independent Factor
                        {profile.continuity.independentFactorCount === 1 ? '' : 's'}
                      </span>
                    )}
                    {profile.continuity.postQuantumReady && (
                      <span
                        title="Protected with NIST FIPS 204 ML-DSA post-quantum signatures"
                        className="rounded-full border border-purple-700 bg-purple-950/70 px-2.5 py-0.5 text-xs font-semibold text-purple-200"
                      >
                        Quantum-Safe
                      </span>
                    )}
                    {profile.continuity.hasOfflineRecoveryKit && (
                      <span className="rounded-full border border-purple-800 bg-purple-950/60 px-2.5 py-0.5 text-xs font-medium text-purple-200">
                        Offline Recovery Root Key
                      </span>
                    )}
                  </div>
                  {profile.identity.bio && (
                    <p className="mt-3 max-w-2xl text-sm leading-relaxed text-gray-300">
                      {profile.identity.bio}
                    </p>
                  )}
                  <p className="mt-3 text-xs text-gray-400">
                    Established {new Date(profile.identity.createdAt).toLocaleDateString(undefined, {
                      year: 'numeric',
                      month: 'long',
                      day: 'numeric',
                    })}{' '}
                    · Issuer <code className="text-gray-300">{profile.issuer}</code> · RP ID{' '}
                    <code className="text-gray-300">{profile.rpId}</code>
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={togglePin}
                    className={`rounded-lg border px-3.5 py-2 text-xs font-semibold ${
                      pinned
                        ? 'border-emerald-700 bg-emerald-950/60 text-emerald-200 hover:bg-emerald-900/60'
                        : 'border-gray-700 bg-gray-800 text-white hover:bg-gray-700'
                    }`}
                  >
                    {pinned ? '✓ Pinned in Browser' : 'Pin Persistent ID'}
                  </button>
                  <a
                    href={publicManifestDownloadUrl(profile.identity.handle)}
                    className="rounded-lg border border-blue-700 bg-blue-950/60 px-3.5 py-2 text-xs font-semibold text-blue-200 hover:bg-blue-900/60"
                  >
                    Download Public Key Manifest (JSON)
                  </a>
                </div>
              </div>

              <dl className="mt-6 grid gap-3 rounded-xl border border-gray-800 bg-gray-950/80 p-4 sm:grid-cols-2">
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-gray-400">
                    Persistent Identity Identifier (Immutable)
                  </dt>
                  <dd className="mt-1 flex items-center justify-between gap-2 font-mono text-xs text-white">
                    <span className="break-all">{profile.identity.urn}</span>
                    <button
                      type="button"
                      onClick={() => copyValue('urn', profile.identity.urn)}
                      className="shrink-0 rounded bg-gray-800 px-2 py-1 text-[11px] text-gray-300 hover:bg-gray-700"
                    >
                      {copiedField === 'urn' ? 'Copied' : 'Copy'}
                    </button>
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-gray-400">
                    Genesis Fingerprint (SHA-384)
                  </dt>
                  <dd className="mt-1 flex items-center justify-between gap-2 font-mono text-xs text-blue-300">
                    <span title={profile.identity.genesisFingerprint}>
                      {profile.identity.shortGenesisFingerprint}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyValue('fp', profile.identity.genesisFingerprint)}
                      className="shrink-0 rounded bg-gray-800 px-2 py-1 text-[11px] text-gray-300 hover:bg-gray-700"
                    >
                      {copiedField === 'fp' ? 'Copied' : 'Copy full SHA-384'}
                    </button>
                  </dd>
                </div>
              </dl>

              {profile.pendingRecoveryHold && (
                <div
                  role="alert"
                  className="mt-4 rounded-xl border-2 border-red-700 bg-red-950/60 p-4 text-xs text-red-100"
                >
                  <p className="font-bold uppercase tracking-wide text-red-200">
                    Active Time-Delayed Recovery Hold ({profile.pendingRecoveryHold.holdHours}h)
                  </p>
                  <p className="mt-1">
                    A domain-independent Offline Recovery Kit initiated recovery for this identity. Completion is held
                    until <strong>{new Date(profile.pendingRecoveryHold.executableAt).toLocaleString()}</strong> so any
                    existing authorized credential can freeze it if unauthorized. Exercise extra caution until resolved.
                  </p>
                </div>
              )}

              {/* Live Proof request & Proof verification CTAs */}
              <div className="mt-5 grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-emerald-900/60 bg-emerald-950/20 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-white">Request Live Identity Proof</h2>
                    <button
                      type="button"
                      onClick={() => setShowChallengeForm((v) => !v)}
                      className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                    >
                      {showChallengeForm ? 'Close' : 'Start Live Challenge'}
                    </button>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-gray-400">
                    Recommended for active conversations — no Virvi account required. Generate a single-use 256-bit
                    challenge bound to your conversation so{' '}
                    <strong className="text-gray-200">@{profile.identity.handle}</strong> can prove live key control.
                  </p>
                </div>
                <div className="rounded-xl border border-blue-900/60 bg-blue-950/20 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-white">Verify an Existing Proof</h2>
                    <Link
                      href="/proof/verify/"
                      className="rounded bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-500"
                    >
                      Open Verifier
                    </Link>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-gray-400">
                    Paste or upload a signed <code className="text-blue-300">.virviproof.json</code> artifact to
                    independently verify its WebAuthn signature in your browser (or 100% offline with the downloaded
                    manifest).
                  </p>
                </div>
              </div>

              {showChallengeForm && (
                <form
                  onSubmit={handleRequestLiveProof}
                  className="mt-4 space-y-3 rounded-xl border border-emerald-800/70 bg-gray-950/80 p-4"
                >
                  <p className="text-xs text-gray-300">
                    Fill in your conversation context so <strong>@{profile.identity.handle}</strong> sees exactly who
                    is asking and where (anti-relay protection).
                  </p>
                  {challengeError && (
                    <p role="alert" className="text-xs text-red-400">
                      {challengeError}
                    </p>
                  )}
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div>
                      <label htmlFor="live-recipient" className="block text-xs text-gray-300">
                        Your Name / Handle
                      </label>
                      <input
                        id="live-recipient"
                        type="text"
                        maxLength={160}
                        value={challengeRecipient}
                        onChange={(e) => setChallengeRecipient(e.target.value)}
                        placeholder="e.g. @alice"
                        className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white"
                      />
                    </div>
                    <div>
                      <label htmlFor="live-platform" className="block text-xs text-gray-300">
                        Platform
                      </label>
                      <input
                        id="live-platform"
                        type="text"
                        maxLength={64}
                        value={challengePlatform}
                        onChange={(e) => setChallengePlatform(e.target.value)}
                        placeholder="Discord, Decentraland, Call…"
                        className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white"
                      />
                    </div>
                    <div>
                      <label htmlFor="live-ttl" className="block text-xs text-gray-300">
                        Challenge Expiry
                      </label>
                      <select
                        id="live-ttl"
                        value={challengeTtl}
                        onChange={(e) => setChallengeTtl(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white"
                      >
                        <option value="180">3 minutes</option>
                        <option value="300">5 minutes (default)</option>
                        <option value="600">10 minutes</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label htmlFor="live-desc" className="block text-xs text-gray-300">
                      Conversation Context (cryptographically bound to the proof)
                    </label>
                    <input
                      id="live-desc"
                      type="text"
                      maxLength={240}
                      value={challengeDescription}
                      onChange={(e) => setChallengeDescription(e.target.value)}
                      placeholder="e.g. Confirming identity in our Discord DM before transfer"
                      className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white"
                    />
                  </div>
                  {profile.continuity.postQuantumReady && (
                    <label className="flex items-center gap-2 text-xs text-purple-200">
                      <input
                        type="checkbox"
                        checked={challengeRequirePq}
                        onChange={(e) => setChallengeRequirePq(e.target.checked)}
                        className="rounded border-purple-600"
                      />
                      Require Quantum-Safe proof (Virvi Proof v2)
                    </label>
                  )}
                  <button
                    type="submit"
                    disabled={creatingChallenge}
                    className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {creatingChallenge ? 'Creating 256-bit challenge…' : 'Generate Live Challenge Link'}
                  </button>
                </form>
              )}
              </div>
            </header>

            {/* Virvi Trust Reputation (Dharma & Karma) */}
            {trustProfile && (
              <section
                aria-labelledby="profile-reputation-heading"
                className="mt-8 rounded-2xl border border-gray-800 bg-gray-900/60 p-6"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 id="profile-reputation-heading" className="text-lg font-semibold text-white">
                        Community Reputation (Dharma &amp; Karma)
                      </h2>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${trustTierBadgeClasses(trustProfile.tier.tier)}`}
                      >
                        {trustProfile.tier.label}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-gray-400">
                      Peer-earned cross-world trust anchored to this cryptographic identity. Dharma cannot be spent on
                      yourself; Karma gently decays and recycles 50% back into Dharma.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {!isOwnProfile && token && viewerIdentity && (
                      <button
                        type="button"
                        onClick={() => setShowSendKarma((v) => !v)}
                        className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                      >
                        {showSendKarma ? 'Close Send Karma' : 'Send Karma'}
                      </button>
                    )}
                    {!token && (
                      <Link
                        href={`/signin/?next=${encodeURIComponent(`/proof/${profile.identity.handle}/`)}`}
                        className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 hover:text-white"
                      >
                        Sign in to Send Karma
                      </Link>
                    )}
                    {token && !viewerIdentity && myTrust !== null && (
                      <Link
                        href="/proof/manage/"
                        className="rounded-lg border border-blue-800 bg-blue-950/60 px-3 py-1.5 text-xs font-medium text-blue-200 hover:bg-blue-900/60"
                      >
                        Claim Free Proof to Send Karma
                      </Link>
                    )}
                    <Link
                      href="/trust/reputation/"
                      className="text-xs font-medium text-blue-300 underline underline-offset-2 hover:text-white"
                    >
                      Leaderboard &amp; Rules →
                    </Link>
                  </div>
                </div>

                {karmaNotice && (
                  <p
                    role="status"
                    className="mt-4 rounded-xl border border-emerald-800/80 bg-emerald-950/50 px-3.5 py-2.5 text-xs text-emerald-200"
                  >
                    {karmaNotice}
                  </p>
                )}

                <dl className="mt-4 grid gap-3 sm:grid-cols-4">
                  <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                    <dt className="text-[11px] uppercase tracking-wide text-gray-400">Karma</dt>
                    <dd className="mt-1 font-mono text-xl font-bold text-emerald-300">
                      {trustProfile.karma.toFixed(2)}
                    </dd>
                    <dd className="mt-0.5 text-[11px] text-gray-400">
                      {trustProfile.lifetimeKarmaEarned.toFixed(2)} lifetime
                    </dd>
                  </div>
                  <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                    <dt className="text-[11px] uppercase tracking-wide text-gray-400">Unique Endorsers</dt>
                    <dd className="mt-1 font-mono text-xl font-bold text-white">
                      {trustProfile.uniqueEndorsersCount}
                    </dd>
                    <dd className="mt-0.5 text-[11px] text-gray-400">
                      {trustProfile.giftsReceivedCount} gift{trustProfile.giftsReceivedCount === 1 ? '' : 's'} received
                    </dd>
                  </div>
                  <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                    <dt className="text-[11px] uppercase tracking-wide text-gray-400">Dharma Budget</dt>
                    <dd className="mt-1 font-mono text-xl font-bold text-blue-300">
                      {trustProfile.dharma.toFixed(2)}
                      <span className="text-xs font-normal text-gray-400"> / {trustProfile.maxDharma}</span>
                    </dd>
                    <dd className="mt-0.5 text-[11px] text-gray-400">
                      {trustProfile.giftsSentCount} recognition{trustProfile.giftsSentCount === 1 ? '' : 's'} sent
                    </dd>
                  </div>
                  <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                    <dt className="text-[11px] uppercase tracking-wide text-gray-400">Verified Signals</dt>
                    <dd className="mt-1 font-mono text-xl font-bold text-purple-300">
                      {trustProfile.signals.verifiedSignalsCount}
                    </dd>
                    <dd className="mt-0.5 text-[11px] text-gray-400">
                      {trustProfile.signals.deployedSpacesCount} space{trustProfile.signals.deployedSpacesCount === 1 ? '' : 's'} ·{' '}
                      {trustProfile.signals.hostedEventsCount} event{trustProfile.signals.hostedEventsCount === 1 ? '' : 's'}
                    </dd>
                  </div>
                </dl>

                {trustProfile.signals.dclTrustBadges &&
                  trustProfile.signals.dclTrustBadges.some((b) => b.earned) && (
                    <div className="mt-4">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                        Verified Decentraland Trust Badges
                      </p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {trustProfile.signals.dclTrustBadges
                          .filter((b) => b.earned)
                          .map((badge) => (
                            <span
                              key={badge.id}
                              title={`${badge.name} — ${badge.requirement}`}
                              className="inline-flex items-center gap-2 rounded-full border border-emerald-800/70 bg-emerald-950/30 px-2.5 py-1 text-[11px] text-emerald-100"
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={badge.imageUrl} alt={badge.name} className="h-4 w-4 object-contain" />
                              <span className="font-medium">{badge.name}</span>
                              {badge.tierName && <span className="text-emerald-300">· {badge.tierName}</span>}
                            </span>
                          ))}
                      </div>
                    </div>
                  )}

                {trustProfile.signals.highlights.some((h) => h.verified) && (
                  <div className="mt-4 flex flex-wrap gap-1.5">
                    {trustProfile.signals.highlights
                      .filter((h) => h.verified)
                      .map((h) => (
                        <span
                          key={h.key}
                          title={h.detail}
                          className="rounded-full border border-gray-700 bg-gray-800/80 px-2.5 py-1 text-[11px] text-gray-200"
                        >
                          ✓ {h.label}: <span className="text-gray-400">{h.detail}</span>
                        </span>
                      ))}
                  </div>
                )}

                {showSendKarma && !isOwnProfile && token && viewerIdentity && (
                  <div className="mt-4">
                    <SendKarmaForm
                      token={token}
                      idPrefix="proof-profile-karma"
                      recipient={{
                        id: trustProfile.identity.id,
                        handle: trustProfile.identity.handle,
                        displayName: trustProfile.identity.displayName,
                      }}
                      availableDharma={viewerIdentity.dharma}
                      eligibleToGift={viewerIdentity.tier.eligibleToGift}
                      priorPairGifts30d={priorPairGifts30d}
                      onSuccess={refreshTrustAfterGift}
                      onCancel={() => setShowSendKarma(false)}
                    />
                  </div>
                )}

                {receivedGifts.length > 0 && (
                  <div className="mt-5 border-t border-gray-800 pt-4">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-400">
                      Recent Community Recognition
                    </h3>
                    <ul className="mt-2.5 space-y-2">
                      {receivedGifts.slice(0, 5).map((entry) => (
                        <li
                          key={entry.id}
                          className="rounded-xl border border-gray-800/80 bg-gray-950/60 p-3 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              {entry.from ? (
                                <Link
                                  href={`/proof/${encodeURIComponent(entry.from.handle)}/`}
                                  className="font-semibold text-blue-300 underline underline-offset-2 hover:text-white"
                                >
                                  @{entry.from.handle}
                                </Link>
                              ) : (
                                <span className="font-semibold text-gray-300">Community</span>
                              )}
                              <span className="rounded bg-emerald-950 px-2 py-0.5 font-mono text-[11px] text-emerald-300 border border-emerald-800/80">
                                +{entry.karmaAmount.toFixed(2)} Karma
                              </span>
                              <span className="rounded bg-gray-800 px-2 py-0.5 text-[11px] text-gray-300">
                                {entry.categoryLabel}
                              </span>
                            </div>
                            <span className="text-[11px] text-gray-400">
                              {new Date(entry.createdAt).toLocaleDateString()}
                            </span>
                          </div>
                          {entry.reason && (
                            <p className="mt-1.5 text-gray-300 leading-relaxed">{entry.reason}</p>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            )}

            {/* Active Public Signing Keys */}
            <section className="mt-8">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-lg font-semibold text-white">
                  Active Public Signing Keys ({activeCreds.length})
                </h2>
                <p className="text-xs text-gray-400">
                  {profile.continuity.deviceBoundCredentialCount} device-bound ·{' '}
                  {profile.continuity.syncedCredentialCount} synced passkey
                  {(profile.continuity.activePqCredentialCount ?? 0) > 0
                    ? ` · ${profile.continuity.activePqCredentialCount} post-quantum ML-DSA`
                    : ''}
                </p>
              </div>
              <p className="mt-1 text-xs text-gray-400">
                Storage class is derived strictly from WebAuthn authenticator flags (BE/BS). Two devices sharing a
                synced passkey are not treated as independent security factors.
              </p>

              <div className="mt-4 space-y-3">
                {activeCreds.map((c) => {
                  const isPq = c.kind === 'pq_mldsa'
                  return (
                  <div
                    key={c.id}
                    className={`rounded-xl border p-4 ${
                      isPq ? 'border-purple-800/70 bg-purple-950/20' : 'border-gray-800 bg-gray-900/60'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-white">{c.label}</span>
                        {c.isGenesis && (
                          <span className="rounded bg-blue-950 px-2 py-0.5 text-[11px] font-medium text-blue-300 border border-blue-800">
                            Genesis Key
                          </span>
                        )}
                        {isPq ? (
                          <span className="rounded border border-purple-700 bg-purple-950 px-2 py-0.5 text-[11px] font-semibold text-purple-200">
                            Post-Quantum (FIPS 204)
                          </span>
                        ) : (
                          <span
                            className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                              c.storageClass === 'device_bound'
                                ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                                : 'bg-amber-950 text-amber-300 border border-amber-800'
                            }`}
                          >
                            {storageClassLabel(c.storageClass)}
                          </span>
                        )}
                        <span className="rounded bg-gray-800 px-2 py-0.5 font-mono text-[11px] text-gray-300">
                          {c.algorithm}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setExpandedKeyId(expandedKeyId === c.id ? null : c.id)}
                        className="text-xs text-blue-400 hover:text-blue-300"
                      >
                        {expandedKeyId === c.id
                          ? isPq
                            ? 'Hide Public Key'
                            : 'Hide JWK'
                          : isPq
                            ? 'Inspect Public Key'
                            : 'Inspect JWK'}
                      </button>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs text-gray-400">
                      <span>Ref: {c.reference}</span>
                      <span>Key FP: {c.shortKeyFingerprint}</span>
                      <span>{isPq ? 'NIST FIPS 204 ML-DSA' : attestationLabel(c.attestationType)}</span>
                      <span>Added {new Date(c.createdAt).toLocaleDateString()}</span>
                    </div>
                    {expandedKeyId === c.id && c.publicKeyJwk && (
                      <pre className="mt-3 overflow-x-auto rounded-lg border border-gray-800 bg-gray-950 p-3 font-mono text-[11px] text-gray-300">
                        {JSON.stringify(c.publicKeyJwk, null, 2)}
                      </pre>
                    )}
                    {expandedKeyId === c.id && isPq && c.publicKeyRaw && (
                      <pre className="mt-3 overflow-x-auto rounded-lg border border-purple-900/70 bg-gray-950 p-3 font-mono text-[11px] text-purple-200 break-all whitespace-pre-wrap">
                        {JSON.stringify(
                          {
                            algorithm: c.algorithm,
                            keyFingerprint: c.keyFingerprint,
                            publicKeyRaw: c.publicKeyRaw,
                          },
                          null,
                          2,
                        )}
                      </pre>
                    )}
                  </div>
                  )
                })}
              </div>
            </section>

            {/* Revoked Keys */}
            {revokedCreds.length > 0 && (
              <section className="mt-8">
                <h2 className="text-lg font-semibold text-white">
                  Revoked Credentials ({revokedCreds.length})
                </h2>
                <div className="mt-3 space-y-2">
                  {revokedCreds.map((c) => (
                    <div
                      key={c.id}
                      className="rounded-xl border border-gray-800/80 bg-gray-900/30 p-4 text-sm text-gray-400"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-gray-300 line-through">{c.label}</span>
                        <span className="rounded bg-red-950 px-2 py-0.5 text-[11px] text-red-300 border border-red-900">
                          Revoked
                        </span>
                        <span className="font-mono text-xs">{c.shortKeyFingerprint}</span>
                      </div>
                      <p className="mt-1 text-xs">
                        Revoked {c.revokedAt ? new Date(c.revokedAt).toLocaleString() : '—'}
                        {c.revokeReason ? ` · Reason: ${c.revokeReason}` : ''}
                      </p>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Verified External Accounts, Out-of-Band Anchors & Compromised Account Notices (LIV-271) */}
            {visibleBindings.length > 0 && (
              <section className="mt-8">
                <h2 className="text-lg font-semibold text-white">
                  External Account Bindings ({visibleBindings.length})
                </h2>
                <p className="mt-1 text-xs text-gray-400">
                  External accounts are associated with — never controlling — this persistent identity. A compromised
                  wallet or social account cannot sign proofs or alter Virvi Proof credentials.
                </p>
                <div className="mt-3 space-y-2.5">
                  {visibleBindings.map((b) => (
                    <div
                      key={b.id}
                      className={`rounded-xl border p-4 text-xs ${
                        b.status === 'compromised'
                          ? 'border-red-800 bg-red-950/40 text-red-100'
                          : b.status === 'disputed'
                            ? 'border-amber-700 bg-amber-950/40 text-amber-100'
                            : b.status === 'revoked'
                              ? 'border-gray-800 bg-gray-900/30 text-gray-400'
                              : 'border-gray-800 bg-gray-900/60 text-gray-200'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-white">{bindingKindLabel(b.kind)}</span>
                          <span className="font-mono text-blue-300 break-all">{b.displayLabel}</span>
                          <span
                            className={`rounded px-2 py-0.5 text-[10px] font-semibold uppercase ${
                              b.status === 'active'
                                ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                                : b.status === 'compromised'
                                  ? 'bg-red-900 text-red-100 border border-red-700'
                                  : b.status === 'disputed'
                                    ? 'bg-amber-900 text-amber-100 border border-amber-700'
                                    : 'bg-gray-800 text-gray-400'
                            }`}
                          >
                            {b.status}
                          </span>
                          {b.anchorsGenesisFingerprint && b.status === 'active' && (
                            <span className="rounded bg-blue-950 px-2 py-0.5 text-[10px] font-medium text-blue-200 border border-blue-800">
                              Genesis Fingerprint Anchored Out-of-Band
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] text-gray-400">
                          Verified {new Date(b.verifiedAt).toLocaleDateString()}
                        </span>
                      </div>

                      {b.status === 'compromised' && (
                        <p className="mt-2 leading-relaxed text-red-200">
                          <strong>Authenticated Compromised Account Report</strong> (signed by this identity&apos;s
                          enrolled Virvi Proof key on{' '}
                          {b.compromisedAt ? new Date(b.compromisedAt).toLocaleString() : '—'} — controller report, not
                          independently adjudicated theft): {b.compromiseNote}
                        </p>
                      )}
                      {b.status === 'disputed' && b.disputeReason && (
                        <p className="mt-2 leading-relaxed text-amber-200">
                          <strong>Disputed Claim:</strong> {b.disputeReason}
                        </p>
                      )}
                      {b.status === 'revoked' && (
                        <p className="mt-1.5 text-gray-400">
                          Unbound {b.revokedAt ? new Date(b.revokedAt).toLocaleString() : '—'}
                          {b.compromiseNote ? ` · ${b.compromiseNote}` : ''}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Community Peer Attestations (Specific Signed Claims — Not a Score) */}
            {receivedAttestations.length > 0 && (
              <section className="mt-8" aria-label="Signed Community Peer Attestations">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-lg font-semibold text-white">
                    Signed Peer Attestations ({receivedAttestations.length})
                  </h2>
                  <span className="text-xs text-indigo-300">
                    Specific revocable vouches · Never a social-credit score
                  </span>
                </div>
                <div className="mt-3 space-y-2.5">
                  {receivedAttestations.map((att) => (
                    <div
                      key={att.id}
                      className="rounded-xl border border-indigo-900/60 bg-indigo-950/20 p-4 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full border border-indigo-500/40 bg-indigo-500/20 px-2.5 py-0.5 font-mono text-[11px] font-medium text-indigo-200">
                            {att.category}
                          </span>
                          {att.attesterHandle ? (
                            <Link
                              href={`/proof/${encodeURIComponent(att.attesterHandle)}/`}
                              className="font-semibold text-white hover:text-indigo-300"
                            >
                              @{att.attesterHandle}
                            </Link>
                          ) : (
                            <span className="font-mono text-gray-300">{att.attesterIdentity ?? 'Unknown attester'}</span>
                          )}
                        </div>
                        <span className="text-gray-400">
                          {new Date(att.issuedAt).toLocaleDateString()}
                          {att.expiresAt ? ` · Expires ${new Date(att.expiresAt).toLocaleDateString()}` : ''}
                        </span>
                      </div>
                      <p className="mt-2 text-sm text-gray-100">&ldquo;{att.statement}&rdquo;</p>
                      {att.context && (
                        <p className="mt-1 text-[11px] text-gray-400">Context: {att.context}</p>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Continuity & Security Event Log */}
            <section className="mt-8">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold text-white">
                  Identity Continuity Log ({profile.continuityLog.length})
                </h2>
                <span className="font-mono text-xs text-gray-400">
                  Append-only · {profile.continuity.hashAlgorithm} hash chain
                </span>
              </div>
              <ol className="mt-3 space-y-2">
                {profile.continuityLog.map((ev) => (
                  <li
                    key={ev.id}
                    className="rounded-xl border border-gray-800 bg-gray-900/40 p-4 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-white">
                        #{ev.seq} · {eventLabel(ev.eventType)}
                      </span>
                      <span className="text-gray-400">
                        {new Date(ev.occurredAt).toLocaleString()}
                      </span>
                    </div>
                    <div className="mt-2 font-mono text-[11px] text-gray-400 break-all">
                      <div>Event SHA-384: {ev.eventHash.slice(0, 32)}…</div>
                      {ev.prevEventHash && (
                        <div>Prev SHA-384: {ev.prevEventHash.slice(0, 32)}…</div>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            </section>

            {/* Free for Everyone CTA */}
            <aside className="mt-10 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-emerald-900/70 bg-emerald-950/20 px-6 py-5">
              <div>
                <p className="text-sm font-semibold text-white">
                  Virvi Proof is free for everyone.
                </p>
                <p className="mt-0.5 text-xs text-gray-400">
                  Claim your own persistent cryptographic identity with passkeys or a YubiKey — no paid plan, wallet, or
                  extra hardware required.
                </p>
              </div>
              <Link
                href="/proof/manage/"
                className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
              >
                Create your free Virvi Proof →
              </Link>
            </aside>
          </>
        )}
      </div>
    </main>
  )
}
