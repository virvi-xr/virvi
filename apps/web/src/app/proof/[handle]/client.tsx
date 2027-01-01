'use client'

import { useEffect, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import ProfileBannerAvatar from '@/components/proof/ProfileBannerAvatar'
import { SendKarmaForm } from '@/components/trust/SendKarmaForm'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import {
  createLiveChallenge,
  evaluateTrustBook,
  fetchPublicProfile,
  pinIdentity,
  publicManifestDownloadUrl,
  unpinIdentity,
  type BindingKind,
  type CredentialAttestationType,
  type CredentialStorageClass,
  type PinnedIdentity,
  type PublicProofEvent,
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
  type TrustGiftCategory,
  type TrustProfileData,
  type TrustTierId,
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
  const { t, locale } = useI18n()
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

  const localizedTier = (tier: TrustTierId, fallback: string) => t(`trust.tier.${tier}` as MessageKey) || fallback
  const localizedCat = (cat: TrustGiftCategory | undefined, fallback: string) =>
    cat ? (t(`trust.cat.${cat}` as MessageKey) || fallback) : fallback
  const localizedStorage = (sc: CredentialStorageClass) =>
    sc === 'device_bound'
      ? t('proofEnum.storage.device_bound')
      : sc === 'synced'
        ? t('proofEnum.storage.synced')
        : t('proofEnum.storage.unknown')
  const localizedAttestation = (att: CredentialAttestationType) => {
    switch (att) {
      case 'hardware_verified': return t('proofEnum.att.hardware_verified')
      case 'basic': return t('proofEnum.att.basic')
      case 'self': return t('proofEnum.att.self')
      case 'none': return t('proofEnum.att.none')
      default: return t('proofEnum.att.unknown')
    }
  }
  const localizedBindingKind = (kind: BindingKind) => t(`proofEnum.bind.${kind}` as MessageKey)
  const localizedEvent = (evType: PublicProofEvent['eventType']) => t(`proofEnum.ev.${evType}` as MessageKey)
  const localizedBindingStatus = (status: string) => {
    switch (status) {
      case 'active': return t('proofProfile.bindingStatus.active')
      case 'compromised': return t('proofProfile.bindingStatus.compromised')
      case 'disputed': return t('proofProfile.bindingStatus.disputed')
      case 'revoked': return t('proofProfile.bindingStatus.revoked')
      default: return status
    }
  }

  useEffect(() => {
    const key = extractHandleFromLocation()
    setLookupKey(key)
    if (!key) {
      setLoading(false)
      setError(t('proofProfile.errNoHandle'))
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
        setError(err instanceof Error ? err.message : t('proofProfile.errLoad'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      setChallengeError(err instanceof Error ? err.message : t('proofProfile.errCreateChallenge'))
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
  const isOwnProfile = Boolean(
    trustProfile &&
      (viewerIdentity?.identity.id === trustProfile.identity.id ||
        myTrust?.identities?.some((i) => i.id === trustProfile.identity.id)),
  )
  const priorPairGifts30d =
    trustProfile && myTrust?.recentRecipientCounts30d
      ? (myTrust.recentRecipientCounts30d[trustProfile.identity.id] ?? 0)
      : 0

  return (
    <main className="min-h-screen bg-gray-950 px-4 py-10 text-gray-200 sm:px-6">
      <div className="mx-auto max-w-4xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <a href="/proof/" className="text-sm text-gray-400 hover:text-white">
            {t('proof.nav.back')}
          </a>
          <a
            href="/proof/manage/"
            className="text-sm font-medium text-blue-400 hover:text-blue-300"
          >
            {t('proof.nav.manage')}
          </a>
        </div>

        {loading && (
          <div className="mt-8 rounded-2xl border border-gray-800 bg-gray-900/60 p-8 text-center text-sm text-gray-400">
            {t('proofProfile.loading')}
          </div>
        )}

        {!loading && error && (
          <div className="mt-8 rounded-2xl border border-red-900/60 bg-red-950/30 p-8">
            <h1 className="text-xl font-semibold text-white">{t('proofProfile.notFoundTitle')}</h1>
            <p className="mt-2 text-sm text-red-200">{error}</p>
            {lookupKey && (
              <p className="mt-2 font-mono text-xs text-gray-400">{t('proofProfile.lookedUp', { key: lookupKey })}</p>
            )}
            <Link
              href="/proof/"
              className="mt-5 inline-block rounded-lg bg-gray-800 px-4 py-2 text-sm font-medium text-white hover:bg-gray-700"
            >
              {t('proofProfile.searchAnother')}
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
                      {alert.severity === 'critical' ? t('proofProfile.alertCritical') : t('proofProfile.alertNotice')}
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
                      {profile.continuity.chainValid ? t('proofProfile.logVerified') : t('proofProfile.logWarning')}
                    </span>
                    {typeof profile.continuity.independentFactorCount === 'number' && (
                      <span className="rounded-full border border-blue-800 bg-blue-950/60 px-2.5 py-0.5 text-xs font-medium text-blue-200">
                        {profile.continuity.independentFactorCount === 1
                          ? t('proofProfile.factorOne', { count: profile.continuity.independentFactorCount })
                          : t('proofProfile.factorMany', { count: profile.continuity.independentFactorCount })}
                      </span>
                    )}
                    {profile.continuity.postQuantumReady && (
                      <span
                        title={t('proofProfile.pqTooltip')}
                        className="rounded-full border border-purple-700 bg-purple-950/70 px-2.5 py-0.5 text-xs font-semibold text-purple-200"
                      >
                        {t('proofProfile.pqBadge')}
                      </span>
                    )}
                    {profile.continuity.hasOfflineRecoveryKit && (
                      <span className="rounded-full border border-purple-800 bg-purple-950/60 px-2.5 py-0.5 text-xs font-medium text-purple-200">
                        {t('proofProfile.recoveryBadge')}
                      </span>
                    )}
                    {(profile.continuity.routineUpgradeCount ?? 0) > 0 && (
                      <span className="rounded-full border border-sky-800 bg-sky-950/60 px-2.5 py-0.5 text-xs font-medium text-sky-200">
                        {profile.continuity.routineUpgradeCount === 1
                          ? '1 routine device upgrade · continuity intact'
                          : `${profile.continuity.routineUpgradeCount} routine device upgrades · continuity intact`}
                      </span>
                    )}
                  </div>
                  {profile.identity.bio && (
                    <p className="mt-3 max-w-2xl text-sm leading-relaxed text-gray-300">
                      {profile.identity.bio}
                    </p>
                  )}
                  <p className="mt-3 text-xs text-gray-400">
                    {t('proofProfile.established', {
                      date: new Date(profile.identity.createdAt).toLocaleDateString(locale, {
                        year: 'numeric',
                        month: 'long',
                        day: 'numeric',
                      }),
                    })}{' '}
                    · {t('proofProfile.issuer')} <code className="text-gray-300">{profile.issuer}</code> · {t('proofProfile.rpId')}{' '}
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
                    {pinned ? t('proofProfile.pinnedBtn') : t('proofProfile.pinBtn')}
                  </button>
                  <a
                    href={publicManifestDownloadUrl(profile.identity.handle)}
                    className="rounded-lg border border-blue-700 bg-blue-950/60 px-3.5 py-2 text-xs font-semibold text-blue-200 hover:bg-blue-900/60"
                  >
                    {t('proofProfile.downloadManifest')}
                  </a>
                </div>
              </div>

              <dl className="mt-6 grid gap-3 rounded-xl border border-gray-800 bg-gray-950/80 p-4 sm:grid-cols-2">
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-gray-400">
                    {t('proofProfile.dtUrn')}
                  </dt>
                  <dd className="mt-1 flex items-center justify-between gap-2 font-mono text-xs text-white">
                    <span className="break-all">{profile.identity.urn}</span>
                    <button
                      type="button"
                      onClick={() => copyValue('urn', profile.identity.urn)}
                      className="shrink-0 rounded bg-gray-800 px-2 py-1 text-[11px] text-gray-300 hover:bg-gray-700"
                    >
                      {copiedField === 'urn' ? t('proofProfile.copied') : t('proofProfile.copy')}
                    </button>
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-gray-400">
                    {t('proofProfile.dtGenesis')}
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
                      {copiedField === 'fp' ? t('proofProfile.copied') : t('proofProfile.copyFullSha')}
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
                    {t('proofProfile.holdTitle', { hours: profile.pendingRecoveryHold.holdHours })}
                  </p>
                  <p className="mt-1">
                    {t('proofProfile.holdBodyBefore')}
                    <strong>{new Date(profile.pendingRecoveryHold.executableAt).toLocaleString(locale)}</strong>
                    {t('proofProfile.holdBodyAfter')}
                  </p>
                </div>
              )}

              {/* Live Proof request, Encrypted Chat & Proof verification CTAs */}
              <div className="mt-5 grid gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-indigo-900/60 bg-indigo-950/20 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-white">Encrypted Chat</h2>
                    <Link
                      href={`/proof/chat/?with=${encodeURIComponent(profile.identity.handle)}`}
                      className="rounded bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500"
                    >
                      Message
                    </Link>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-gray-400">
                    Start a post-quantum end-to-end encrypted chat with{' '}
                    <strong className="text-gray-200">@{profile.identity.handle}</strong> with optional inline Virvi Proof signatures.
                  </p>
                </div>
                <div className="rounded-xl border border-emerald-900/60 bg-emerald-950/20 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-white">{t('proofProfile.liveCtaTitle')}</h2>
                    <button
                      type="button"
                      onClick={() => setShowChallengeForm((v) => !v)}
                      className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                    >
                      {showChallengeForm ? t('reputation.closeBtn') : t('proofProfile.liveCtaStart')}
                    </button>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-gray-400">
                    {t('proofProfile.liveCtaBodyBefore')}
                    <strong className="text-gray-200">@{profile.identity.handle}</strong>
                    {t('proofProfile.liveCtaBodyAfter')}
                  </p>
                </div>
                <div className="rounded-xl border border-blue-900/60 bg-blue-950/20 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-white">{t('proofProfile.verifyCtaTitle')}</h2>
                    <Link
                      href="/proof/verify/"
                      className="rounded bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-500"
                    >
                      {t('proofProfile.verifyCtaBtn')}
                    </Link>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-gray-400">
                    {t('proofProfile.verifyCtaBodyBefore')}
                    <code className="text-blue-300">.virviproof.json</code>
                    {t('proofProfile.verifyCtaBodyAfter')}
                  </p>
                </div>
              </div>

              {showChallengeForm && (
                <form
                  onSubmit={handleRequestLiveProof}
                  className="mt-4 space-y-3 rounded-xl border border-emerald-800/70 bg-gray-950/80 p-4"
                >
                  <p className="text-xs text-gray-300">
                    {t('proofProfile.challengeIntroBefore')}
                    <strong>@{profile.identity.handle}</strong>
                    {t('proofProfile.challengeIntroAfter')}
                  </p>
                  {challengeError && (
                    <p role="alert" className="text-xs text-red-400">
                      {challengeError}
                    </p>
                  )}
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div>
                      <label htmlFor="live-recipient" className="block text-xs text-gray-300">
                        {t('proofProfile.challengeNameLabel')}
                      </label>
                      <input
                        id="live-recipient"
                        type="text"
                        maxLength={160}
                        value={challengeRecipient}
                        onChange={(e) => setChallengeRecipient(e.target.value)}
                        placeholder={t('proofProfile.challengeNamePlaceholder')}
                        className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white"
                      />
                    </div>
                    <div>
                      <label htmlFor="live-platform" className="block text-xs text-gray-300">
                        {t('proofProfile.challengePlatformLabel')}
                      </label>
                      <input
                        id="live-platform"
                        type="text"
                        maxLength={64}
                        value={challengePlatform}
                        onChange={(e) => setChallengePlatform(e.target.value)}
                        placeholder={t('proofProfile.challengePlatformPlaceholder')}
                        className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white"
                      />
                    </div>
                    <div>
                      <label htmlFor="live-ttl" className="block text-xs text-gray-300">
                        {t('proofProfile.challengeExpiryLabel')}
                      </label>
                      <select
                        id="live-ttl"
                        value={challengeTtl}
                        onChange={(e) => setChallengeTtl(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white"
                      >
                        <option value="180">{t('proofProfile.challengeTtl3')}</option>
                        <option value="300">{t('proofProfile.challengeTtl5')}</option>
                        <option value="600">{t('proofProfile.challengeTtl10')}</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label htmlFor="live-desc" className="block text-xs text-gray-300">
                      {t('proofProfile.challengeContextLabel')}
                    </label>
                    <input
                      id="live-desc"
                      type="text"
                      maxLength={240}
                      value={challengeDescription}
                      onChange={(e) => setChallengeDescription(e.target.value)}
                      placeholder={t('proofProfile.challengeContextPlaceholder')}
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
                      {t('proofProfile.challengeRequirePq')}
                    </label>
                  )}
                  <button
                    type="submit"
                    disabled={creatingChallenge}
                    className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {creatingChallenge ? t('proofProfile.challengeCreating') : t('proofProfile.challengeSubmit')}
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
                        {t('proofProfile.repTitle')}
                      </h2>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${trustTierBadgeClasses(trustProfile.tier.tier)}`}
                      >
                        {localizedTier(trustProfile.tier.tier, trustProfile.tier.label)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-gray-400">
                      {t('proofProfile.repSub')}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {!isOwnProfile && token && viewerIdentity && (
                      <button
                        type="button"
                        onClick={() => setShowSendKarma((v) => !v)}
                        className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                      >
                        {showSendKarma ? t('proofProfile.closeSendKarma') : t('reputation.sendKarmaBtn')}
                      </button>
                    )}
                    {!token && (
                      <Link
                        href={`/signin/?next=${encodeURIComponent(`/proof/${profile.identity.handle}/`)}`}
                        className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 hover:text-white"
                      >
                        {t('proofProfile.signInToSendKarma')}
                      </Link>
                    )}
                    {token && !viewerIdentity && myTrust !== null && (
                      <Link
                        href="/proof/manage/"
                        className="rounded-lg border border-blue-800 bg-blue-950/60 px-3 py-1.5 text-xs font-medium text-blue-200 hover:bg-blue-900/60"
                      >
                        {t('proofProfile.claimProofToSendKarma')}
                      </Link>
                    )}
                    <Link
                      href="/trust/reputation/"
                      className="text-xs font-medium text-blue-300 underline underline-offset-2 hover:text-white"
                    >
                      {t('proofProfile.leaderboardLink')}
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
                      {t('proofProfile.lifetimeSub', { amount: trustProfile.lifetimeKarmaEarned.toFixed(2) })}
                    </dd>
                  </div>
                  <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                    <dt className="text-[11px] uppercase tracking-wide text-gray-400">{t('proofProfile.uniqueEndorsers')}</dt>
                    <dd className="mt-1 font-mono text-xl font-bold text-white">
                      {trustProfile.uniqueEndorsersCount}
                    </dd>
                    <dd className="mt-0.5 text-[11px] text-gray-400">
                      {trustProfile.giftsReceivedCount === 1
                        ? t('proofProfile.giftsReceivedOne', { count: trustProfile.giftsReceivedCount })
                        : t('proofProfile.giftsReceivedMany', { count: trustProfile.giftsReceivedCount })}
                    </dd>
                  </div>
                  <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                    <dt className="text-[11px] uppercase tracking-wide text-gray-400">{t('proofProfile.dharmaBudget')}</dt>
                    <dd className="mt-1 font-mono text-xl font-bold text-blue-300">
                      {trustProfile.dharma.toFixed(2)}
                      <span className="text-xs font-normal text-gray-400"> / {trustProfile.maxDharma}</span>
                    </dd>
                    <dd className="mt-0.5 text-[11px] text-gray-400">
                      {trustProfile.giftsSentCount === 1
                        ? t('proofProfile.recognitionsSentOne', { count: trustProfile.giftsSentCount })
                        : t('proofProfile.recognitionsSentMany', { count: trustProfile.giftsSentCount })}
                    </dd>
                  </div>
                  <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                    <dt className="text-[11px] uppercase tracking-wide text-gray-400">{t('proofProfile.verifiedSignals')}</dt>
                    <dd className="mt-1 font-mono text-xl font-bold text-purple-300">
                      {trustProfile.signals.verifiedSignalsCount}
                    </dd>
                    <dd className="mt-0.5 text-[11px] text-gray-400">
                      {t('proofProfile.spacesEventsSummary', {
                        spaces:
                          trustProfile.signals.deployedSpacesCount === 1
                            ? t('proofProfile.spaceOne', { count: trustProfile.signals.deployedSpacesCount })
                            : t('proofProfile.spaceMany', { count: trustProfile.signals.deployedSpacesCount }),
                        events:
                          trustProfile.signals.hostedEventsCount === 1
                            ? t('proofProfile.eventOne', { count: trustProfile.signals.hostedEventsCount })
                            : t('proofProfile.eventMany', { count: trustProfile.signals.hostedEventsCount }),
                      })}
                    </dd>
                  </div>
                </dl>

                {trustProfile.signals.dclTrustBadges &&
                  trustProfile.signals.dclTrustBadges.some((b) => b.earned) && (
                    <div className="mt-4">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                        {t('proofProfile.dclBadgesTitle')}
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
                      {t('reputation.recentTitle')}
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
                                <span className="font-semibold text-gray-300">{t('proofProfile.communityFallback')}</span>
                              )}
                              <span className="rounded bg-emerald-950 px-2 py-0.5 font-mono text-[11px] text-emerald-300 border border-emerald-800/80">
                                +{entry.karmaAmount.toFixed(2)} Karma
                              </span>
                              <span className="rounded bg-gray-800 px-2 py-0.5 text-[11px] text-gray-300">
                                {localizedCat(entry.category, entry.categoryLabel)}
                              </span>
                            </div>
                            <span className="text-[11px] text-gray-400">
                              {new Date(entry.createdAt).toLocaleDateString(locale)}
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
                  {t('proofProfile.activeKeysTitle', { count: activeCreds.length })}
                </h2>
                <p className="text-xs text-gray-400">
                  {t('proofProfile.activeKeysSummary', {
                    device: profile.continuity.deviceBoundCredentialCount,
                    synced: profile.continuity.syncedCredentialCount,
                  })}
                  {(profile.continuity.activePqCredentialCount ?? 0) > 0
                    ? t('proofProfile.activeKeysPqSuffix', { count: profile.continuity.activePqCredentialCount ?? 0 })
                    : ''}
                </p>
              </div>
              <p className="mt-1 text-xs text-gray-400">
                {t('proofProfile.storageNote')}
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
                            {t('proofProfile.genesisKey')}
                          </span>
                        )}
                        {isPq ? (
                          <span className="rounded border border-purple-700 bg-purple-950 px-2 py-0.5 text-[11px] font-semibold text-purple-200">
                            {t('proofProfile.pqBadgeKey')}
                          </span>
                        ) : (
                          <span
                            className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                              c.storageClass === 'device_bound'
                                ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                                : 'bg-amber-950 text-amber-300 border border-amber-800'
                            }`}
                          >
                            {localizedStorage(c.storageClass)}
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
                            ? t('proofProfile.hidePublicKey')
                            : t('proofProfile.hideJwk')
                          : isPq
                            ? t('proofProfile.inspectPublicKey')
                            : t('proofProfile.inspectJwk')}
                      </button>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs text-gray-400">
                      <span>{t('proofProfile.refLabel', { ref: c.reference })}</span>
                      <span>{t('proofProfile.keyFpLabel', { fp: c.shortKeyFingerprint })}</span>
                      <span>{isPq ? 'NIST FIPS 204 ML-DSA' : localizedAttestation(c.attestationType)}</span>
                      <span>{t('proofProfile.addedDate', { date: new Date(c.createdAt).toLocaleDateString(locale) })}</span>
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
                  {t('proofProfile.revokedTitle', { count: revokedCreds.length })}
                </h2>
                <div className="mt-3 space-y-2">
                  {revokedCreds.map((c) => (
                    <div
                      key={c.id}
                      className="rounded-xl border border-gray-800/80 bg-gray-900/30 p-4 text-sm text-gray-400"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-gray-300 line-through">{c.label}</span>
                        {c.revokeCategory === 'device_upgrade' ? (
                          <span className="rounded bg-sky-950/70 px-2 py-0.5 text-[11px] text-sky-200 border border-sky-800/70">
                            Retired · Device upgrade
                          </span>
                        ) : c.revokeCategory === 'device_lost' ? (
                          <span className="rounded bg-amber-950/70 px-2 py-0.5 text-[11px] text-amber-200 border border-amber-800/70">
                            Lost device
                          </span>
                        ) : (
                          <span className="rounded bg-red-950 px-2 py-0.5 text-[11px] text-red-300 border border-red-900">
                            {c.revokeCategory === 'compromised' ? 'Compromised' : t('proofProfile.revokedBadge')}
                          </span>
                        )}
                        <span className="font-mono text-xs">{c.shortKeyFingerprint}</span>
                      </div>
                      <p className="mt-1 text-xs">
                        {t('proofProfile.revokedAt', { date: c.revokedAt ? new Date(c.revokedAt).toLocaleString(locale) : '—' })}
                        {c.revokeReason ? t('proofProfile.revokeReason', { reason: c.revokeReason }) : ''}
                      </p>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Authorized AI Agents (Publicly Listed Delegations) */}
            {(profile.publicDelegations?.length ?? 0) > 0 && (
              <section className="mt-8">
                <h2 className="text-lg font-semibold text-white">
                  Authorized AI Agents ({profile.publicDelegations!.length})
                </h2>
                <p className="mt-1 text-xs text-gray-400">
                  These AI agents hold cryptographically signed, scope-limited delegations authorized by @{profile.identity.handle}.
                  They are explicitly badged as AI Agents and can never sign human passkey proofs.
                </p>
                <div className="mt-3 space-y-2.5">
                  {profile.publicDelegations!.map((d) => (
                    <div
                      key={d.delegationId}
                      className="rounded-xl border border-indigo-800/60 bg-indigo-950/20 p-4 text-xs text-gray-200"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-white">{d.delegateLabel}</span>
                        <span className="rounded-full border border-indigo-500/40 bg-indigo-500/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-indigo-200">
                          AI Agent · Authorized by @{profile.identity.handle}
                        </span>
                        <span className="font-mono text-[11px] text-gray-400">
                          {d.delegateAlgorithm} · {d.delegateKeyFingerprint.slice(0, 12)}…
                        </span>
                      </div>
                      <p className="mt-1.5 text-gray-400">
                        Scopes: {d.scopes.join(', ')} · Audience: <code className="text-gray-300">{d.audience}</code> ·
                        Expires {new Date(d.expiresAt).toLocaleDateString(locale)}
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
                  {t('proofProfile.bindingsTitle', { count: visibleBindings.length })}
                </h2>
                <p className="mt-1 text-xs text-gray-400">
                  {t('proofProfile.bindingsSub')}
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
                          <span className="font-semibold text-white">{localizedBindingKind(b.kind)}</span>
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
                            {localizedBindingStatus(b.status)}
                          </span>
                          {b.anchorsGenesisFingerprint && b.status === 'active' && (
                            <span className="rounded bg-blue-950 px-2 py-0.5 text-[10px] font-medium text-blue-200 border border-blue-800">
                              {t('proofProfile.genesisAnchored')}
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] text-gray-400">
                          {t('proofProfile.verifiedDate', { date: new Date(b.verifiedAt).toLocaleDateString(locale) })}
                        </span>
                      </div>

                      {b.status === 'compromised' && (
                        <p className="mt-2 leading-relaxed text-red-200">
                          <strong>{t('proofProfile.compromisedReportLead')}</strong>
                          {t('proofProfile.compromisedReportBody', {
                            date: b.compromisedAt ? new Date(b.compromisedAt).toLocaleString(locale) : '—',
                            note: b.compromiseNote ?? '',
                          })}
                        </p>
                      )}
                      {b.status === 'disputed' && b.disputeReason && (
                        <p className="mt-2 leading-relaxed text-amber-200">
                          <strong>{t('proofProfile.disputedClaimLead')}</strong> {b.disputeReason}
                        </p>
                      )}
                      {b.status === 'revoked' && (
                        <p className="mt-1.5 text-gray-400">
                          {t('proofProfile.unboundAt', { date: b.revokedAt ? new Date(b.revokedAt).toLocaleString(locale) : '—' })}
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
              <section className="mt-8" aria-label={t('proofProfile.attestationsAria')}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-lg font-semibold text-white">
                    {t('proofProfile.attestationsTitle', { count: receivedAttestations.length })}
                  </h2>
                  <span className="text-xs text-indigo-300">
                    {t('proofProfile.attestationsSub')}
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
                            <span className="font-mono text-gray-300">{att.attesterIdentity ?? t('proofProfile.unknownAttester')}</span>
                          )}
                        </div>
                        <span className="text-gray-400">
                          {new Date(att.issuedAt).toLocaleDateString(locale)}
                          {att.expiresAt ? t('proofProfile.expiresDate', { date: new Date(att.expiresAt).toLocaleDateString(locale) }) : ''}
                        </span>
                      </div>
                      <p className="mt-2 text-sm text-gray-100">&ldquo;{att.statement}&rdquo;</p>
                      {att.context && (
                        <p className="mt-1 text-[11px] text-gray-400">{t('proofProfile.contextLabel', { context: att.context })}</p>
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
                  {t('proofProfile.logTitle', { count: profile.continuityLog.length })}
                </h2>
                <span className="font-mono text-xs text-gray-400">
                  {t('proofProfile.logChainMeta', { algo: profile.continuity.hashAlgorithm })}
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
                        #{ev.seq} · {localizedEvent(ev.eventType)}
                      </span>
                      <span className="text-gray-400">
                        {new Date(ev.occurredAt).toLocaleString(locale)}
                      </span>
                    </div>
                    <div className="mt-2 font-mono text-[11px] text-gray-400 break-all">
                      <div>{t('proofProfile.eventSha', { hash: ev.eventHash.slice(0, 32) })}</div>
                      {ev.prevEventHash && (
                        <div>{t('proofProfile.prevSha', { hash: ev.prevEventHash.slice(0, 32) })}</div>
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
                  {t('proofProfile.freeTitle')}
                </p>
                <p className="mt-0.5 text-xs text-gray-400">
                  {t('proofProfile.freeBody')}
                </p>
              </div>
              <Link
                href="/proof/manage/"
                className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
              >
                {t('proofProfile.freeCta')}
              </Link>
            </aside>
          </>
        )}
      </div>
    </main>
  )
}
