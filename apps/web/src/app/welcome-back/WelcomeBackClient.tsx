'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { TERMS_VERSION } from '@virvixr/shared'
import { BrandMark } from '@/components/BrandMark'
import { TermsCheckbox } from '@/components/TermsCheckbox'
import { getBrowserWallet, useAuth } from '@/lib/auth'
import { API_URL } from '@/lib/config'
import { useI18n } from '@/lib/i18n/context'
import { startOAuth } from '@/lib/oauth-start'
import {
  fetchWelcomeBackPreview,
  normalizeCodeInput,
  WELCOME_BACK_DETAILS,
  welcomeBackErrorMessage,
  type PublicWelcomeBackInvite,
  type WelcomeBackInviteKind,
  type WelcomeBackRsvpStatus,
} from '@/lib/welcome-back'

type AuthMode = 'register' | 'login'

export function WelcomeBackClient({ defaultKind = 'welcome_back' }: { defaultKind?: WelcomeBackInviteKind } = {}) {
  const { t, locale } = useI18n()
  const { user, token, loading: authLoading, register, login, loginWithWallet, oauthUrl } = useAuth()
  const router = useRouter()
  const searchParams = useSearchParams()
  const initialCode = normalizeCodeInput(searchParams.get('code') ?? '')

  const [codeInput, setCodeInput] = useState(initialCode)
  const [invite, setInvite] = useState<PublicWelcomeBackInvite | null>(null)
  const [lookupLoading, setLookupLoading] = useState(Boolean(initialCode))
  const [lookupError, setLookupError] = useState<string | null>(null)

  // Auth / Redemption state
  const [authMode, setAuthMode] = useState<AuthMode>('register')
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [agreed, setAgreed] = useState(false)
  const [hasWallet, setHasWallet] = useState(false)
  const [providers, setProviders] = useState<{ google: boolean; discord: boolean; apple?: boolean }>({
    google: false,
    discord: false,
    apple: false,
  })
  const [redeemBusy, setRedeemBusy] = useState(false)
  const [redeemError, setRedeemError] = useState<string | null>(null)
  const [redeemDone, setRedeemDone] = useState<{
    tierLabel: string
    currentPeriodEnd: string | null
    hasStripeSubscription: boolean
  } | null>(null)

  // VIP Summit RSVP state
  const [rsvpChoice, setRsvpChoice] = useState<WelcomeBackRsvpStatus>('in_person')
  const [partySize, setPartySize] = useState(1)
  const [travelReimbursement, setTravelReimbursement] = useState(true)
  const [rsvpEmail, setRsvpEmail] = useState('')
  const [rsvpBusy, setRsvpBusy] = useState(false)
  const [rsvpError, setRsvpError] = useState<string | null>(null)
  const [rsvpSaved, setRsvpSaved] = useState(false)

  const signedInAccount = Boolean(user && !user.trial)

  useEffect(() => {
    setHasWallet(getBrowserWallet() !== null)
    fetch(`${API_URL}/api/auth/providers`)
      .then((r) => r.json())
      .then(setProviders)
      .catch(() => {})
  }, [])

  const loadCode = useCallback(
    async (rawCode: string, authToken?: string | null) => {
      const normalized = normalizeCodeInput(rawCode)
      if (!normalized) {
        setLookupError(t('welcomeBack.errMissingCode'))
        return
      }
      setLookupLoading(true)
      setLookupError(null)
      setRedeemError(null)
      try {
        const preview = await fetchWelcomeBackPreview(normalized, authToken ?? token)
        setInvite(preview)
        setCodeInput(preview.code)
        if (!displayName && preview.recipientName) setDisplayName(preview.recipientName)
        if (preview.redeemedByMe) {
          setRedeemDone({
            tierLabel: preview.tierLabel,
            currentPeriodEnd: null,
            hasStripeSubscription: Boolean(preview.hasStripeSubscription),
          })
          if (preview.summitRsvpStatus) {
            setRsvpChoice(preview.summitRsvpStatus)
            setPartySize(preview.summitPartySize ?? 1)
            setTravelReimbursement(preview.travelReimbursementRequested)
            setRsvpSaved(true)
          }
        }
        // Keep URL in sync so OAuth / refresh returns straight here
        const resolvedKind: WelcomeBackInviteKind = preview.inviteKind ?? defaultKind
        const basePath = resolvedKind === 'vip_invite' ? '/vip' : '/welcome-back'
        const nextUrl = `${basePath}?code=${encodeURIComponent(preview.code)}`
        if (typeof window !== 'undefined' && `${window.location.pathname}${window.location.search}` !== nextUrl) {
          window.history.replaceState(null, '', nextUrl)
        }
      } catch (err: any) {
        setInvite(null)
        setLookupError(err?.message || welcomeBackErrorMessage('not_found', 404))
      } finally {
        setLookupLoading(false)
      }
    },
    [token, displayName],
  )

  useEffect(() => {
    if (initialCode && !authLoading) {
      loadCode(initialCode, token)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCode, authLoading, token])

  useEffect(() => {
    if (user?.email && !rsvpEmail) setRsvpEmail(user.email)
  }, [user?.email, rsvpEmail])

  const executeRedeem = useCallback(
    async (code: string, bearer: string) => {
      const res = await fetch(`${API_URL}/api/welcome-back/${encodeURIComponent(code)}/redeem`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bearer}` },
      })
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        throw new Error(welcomeBackErrorMessage(body?.error, res.status))
      }
      if (body?.invite) setInvite(body.invite)
      setRedeemDone({
        tierLabel: body?.subscription?.tierLabel ?? invite?.tierLabel ?? 'Scale',
        currentPeriodEnd: body?.subscription?.currentPeriodEnd ?? null,
        hasStripeSubscription: Boolean(body?.subscription?.hasStripeSubscription),
      })
    },
    [invite?.tierLabel],
  )

  const handleAuthAndRedeem = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!invite) return
    setRedeemError(null)
    setRedeemBusy(true)
    try {
      const freshToken =
        authMode === 'register'
          ? await register(email.trim(), password, displayName.trim() || invite.recipientName, undefined, TERMS_VERSION)
          : await login(email.trim(), password)
      await executeRedeem(invite.code, freshToken)
      setRsvpEmail((prev) => prev || email.trim())
    } catch (err: any) {
      setRedeemError(err?.message || t('welcomeBack.errRedeemFallback'))
    } finally {
      setRedeemBusy(false)
    }
  }

  const handleSignedInRedeem = async () => {
    if (!invite || !token) return
    setRedeemError(null)
    setRedeemBusy(true)
    try {
      await executeRedeem(invite.code, token)
    } catch (err: any) {
      setRedeemError(err?.message || t('welcomeBack.errRedeemCodeFallback'))
    } finally {
      setRedeemBusy(false)
    }
  }

  const handleWalletAndRedeem = async () => {
    if (!invite) return
    setRedeemError(null)
    setRedeemBusy(true)
    try {
      const freshToken = await loginWithWallet()
      await executeRedeem(invite.code, freshToken)
    } catch (err: any) {
      setRedeemError(err?.code === 4001 ? t('welcomeBack.errWalletCancelled') : err?.message || t('welcomeBack.errWalletFailed'))
    } finally {
      setRedeemBusy(false)
    }
  }

  const handleOAuth = async (provider: 'google' | 'discord' | 'apple') => {
    if (!invite) return
    setRedeemError(null)
    setRedeemBusy(true)
    const dest = `/welcome-back?code=${encodeURIComponent(invite.code)}`
    try {
      await startOAuth(provider, {
        oauthUrl: (p) => oauthUrl(p),
        remember: () => {
          try {
            sessionStorage.setItem('vlm_next', dest)
          } catch {}
        },
        navigate: (url) => {
          window.location.href = url
        },
      })
    } catch (err: any) {
      setRedeemError(err?.message || t('welcomeBack.errStartSignIn'))
      setRedeemBusy(false)
    }
  }

  const handleRsvpSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!invite || !token) return
    setRsvpError(null)
    setRsvpBusy(true)
    try {
      const res = await fetch(`${API_URL}/api/welcome-back/${encodeURIComponent(invite.code)}/rsvp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          attendance: rsvpChoice,
          partySize: rsvpChoice === 'in_person' ? partySize : undefined,
          travelReimbursementRequested: rsvpChoice === 'in_person' ? travelReimbursement : false,
          contactEmail: rsvpEmail.trim() || undefined,
        }),
      })
      const body = await res.json().catch(() => null)
      if (!res.ok) throw new Error(welcomeBackErrorMessage(body?.error, res.status))
      if (body?.invite) setInvite(body.invite)
      setRsvpSaved(true)
    } catch (err: any) {
      setRsvpError(err?.message || t('welcomeBack.errRsvpFallback'))
    } finally {
      setRsvpBusy(false)
    }
  }

  const months = invite?.durationMonths ?? WELCOME_BACK_DETAILS.defaultDurationMonths
  const durationText =
    months % 12 === 0
      ? months / 12 === 1
        ? t('welcomeBack.durationYearOne', { count: 1 })
        : t('welcomeBack.durationYearMany', { count: months / 12 })
      : t('welcomeBack.durationMonths', { count: months })
  const travelUsd = invite?.travelReimbursementUsd ?? WELCOME_BACK_DETAILS.defaultTravelUsd
  const tierLabel = invite?.tierLabel ?? 'Scale'
  const canRedeem = invite?.status === 'active'
  const isRedeemedByMe = Boolean(redeemDone || invite?.redeemedByMe)
  const effectiveKind: WelcomeBackInviteKind = invite?.inviteKind ?? defaultKind
  const isVipGuest = effectiveKind === 'vip_invite'
  const showTravelPerk = invite ? travelUsd > 0 : !isVipGuest || travelUsd > 0
  const legacyBrand = 'VLM'

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100">
      {/* Subtle ambient glow */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-40 left-1/4 h-96 w-96 rounded-full bg-violet-600/15 blur-3xl" />
        <div className="absolute bottom-0 right-1/4 h-96 w-96 rounded-full bg-amber-500/10 blur-3xl" />
      </div>

      <header className="relative z-10 mx-auto flex max-w-4xl items-center justify-between px-6 py-6">
        <Link href="/" className="hover:opacity-90">
          <BrandMark textClass="text-xl font-bold" />
        </Link>
        <div className="flex items-center gap-4 text-sm text-gray-400">
          <Link href="/summit" className="hover:text-white">{t('welcomeBack.navSummit')}</Link>
          <Link href="/continuity" className="hover:text-white">{t('welcomeBack.navContinuity')}</Link>
          <Link href="/transparency" className="hover:text-white">{t('welcomeBack.navTransparency')}</Link>
          {signedInAccount && (
            <Link href="/scenes" className="rounded-md border border-gray-800 bg-gray-900 px-3 py-1.5 text-gray-200 hover:border-gray-700">
              {t('welcomeBack.navDashboard')}
            </Link>
          )}
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-4xl px-6 pb-20 pt-4 space-y-8">
        {/* Hero & Personal Founder Letter */}
        <section className="rounded-2xl border border-gray-800/90 bg-gray-900/75 p-7 sm:p-10 shadow-2xl backdrop-blur">
          <div className="mb-5 flex flex-wrap items-center gap-2">
            <span
              className={`rounded-full border px-3 py-1 font-mono text-xs font-semibold tracking-wide ${
                isVipGuest
                  ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300'
                  : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
              }`}
            >
              {isVipGuest ? t('welcomeBack.badgeVip') : t('welcomeBack.badgeFormer', { legacy: legacyBrand })}
            </span>
            {invite && (
              <span className="rounded-full border border-violet-500/40 bg-violet-500/10 px-3 py-1 font-mono text-xs text-violet-200">
                {t('welcomeBack.codePill', { code: invite.code })}
              </span>
            )}
          </div>

          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-white">
            {isVipGuest
              ? invite
                ? t('welcomeBack.titleVipNamed', { name: invite.recipientName })
                : t('welcomeBack.titleVip')
              : invite
                ? t('welcomeBack.titleFormerNamed', { name: invite.recipientName })
                : t('welcomeBack.titleFormer')}
          </h1>
          {invite?.recipientOrg && (
            <p className="mt-1 text-base text-violet-300">{invite.recipientOrg}</p>
          )}

          {invite?.personalNote && (
            <blockquote className="mt-6 rounded-xl border-l-4 border-amber-400 bg-amber-500/10 px-5 py-4 text-base leading-relaxed text-amber-100">
              “{invite.personalNote}”
            </blockquote>
          )}

          <div className="mt-6 space-y-4 text-base leading-relaxed text-gray-300">
            {isVipGuest ? (
              <>
                <p>
                  {t('welcomeBack.vipP1Before')}<strong className="text-white">Virvi</strong>{t('welcomeBack.vipP1After')}
                </p>
                <p>
                  {t('welcomeBack.vipP2Before')}<strong className="text-white">{t('welcomeBack.vipP2Strong')}</strong>
                  {t('welcomeBack.vipP2Mid')}<code className="text-violet-300">virvi-recover</code>
                  {t('welcomeBack.vipP2Mid2')}<Link href="/transparency" className="text-violet-300 underline hover:text-violet-200">/transparency</Link>
                  {t('welcomeBack.vipP2After')}
                </p>
                <p>
                  {t('welcomeBack.vipP3')}
                </p>
              </>
            ) : (
              <>
                <p>
                  {t('welcomeBack.formerP1', { legacy: legacyBrand })}
                </p>
                <p>
                  {t('welcomeBack.formerP2Before')}<strong className="text-white">Virvi</strong>
                  {t('welcomeBack.formerP2Mid')}<strong className="text-white">{t('welcomeBack.formerP2Strong')}</strong>
                  {t('welcomeBack.formerP2Mid2')}<code className="text-violet-300">virvi-recover</code>
                  {t('welcomeBack.formerP2Mid3')}<Link href="/transparency" className="text-violet-300 underline hover:text-violet-200">/transparency</Link>
                  {t('welcomeBack.formerP2After')}
                </p>
                <p>
                  {t('welcomeBack.formerP3')}
                </p>
              </>
            )}
          </div>

          <div className="mt-6 border-t border-gray-800 pt-5">
            <p className="text-base font-semibold text-white">{WELCOME_BACK_DETAILS.founderName}</p>
            <p className="text-sm italic text-amber-300/90">{WELCOME_BACK_DETAILS.founderAlias}</p>
            <p className="text-xs text-gray-400">
              {t('welcomeBack.founderRole')} ·{' '}
              <a href={`mailto:${WELCOME_BACK_DETAILS.contactEmail}`} className="underline hover:text-gray-200">
                {WELCOME_BACK_DETAILS.contactEmail}
              </a>
            </p>
          </div>
        </section>

        {/* What's Included */}
        <section className={`grid gap-4 ${showTravelPerk ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
          <div className="rounded-xl border border-violet-500/35 bg-gray-900/80 p-5">
            <p className="font-mono text-xs font-semibold uppercase tracking-wider text-violet-300">
              {t('welcomeBack.perkFreeEyebrow', { duration: durationText })}
            </p>
            <h2 className="mt-2 text-lg font-bold text-white">{t('welcomeBack.perkPlanTitle', { tier: tierLabel })}</h2>
            <p className="mt-1.5 text-sm text-gray-400">
              {t('welcomeBack.perkPlanBody')}
            </p>
          </div>

          <div className="rounded-xl border border-amber-500/35 bg-gray-900/80 p-5">
            <p className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
              {t('welcomeBack.perkVipEyebrow')}
            </p>
            <h2 className="mt-2 text-lg font-bold text-white">{t('welcomeBack.perkSummitTitle')}</h2>
            <p className="mt-1.5 text-sm text-gray-400">
              {t('welcomeBack.perkSummitBody', { dates: WELCOME_BACK_DETAILS.summitDates, location: WELCOME_BACK_DETAILS.summitLocation })}
            </p>
          </div>

          {showTravelPerk && (
            <div className="rounded-xl border border-amber-500/35 bg-gray-900/80 p-5">
              <p className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
                {t('welcomeBack.perkTravelEyebrow')}
              </p>
              <h2 className="mt-2 text-lg font-bold text-white">{t('welcomeBack.perkTravelTitle', { amount: travelUsd })}</h2>
              <p className="mt-1.5 text-sm text-gray-400">
                {t('welcomeBack.perkTravelBody')}
              </p>
            </div>
          )}
        </section>

        {/* Code Lookup Box (shown when no code loaded or user wants to enter another code) */}
        {(!invite || lookupError) && (
          <section className="rounded-2xl border border-gray-800 bg-gray-900/80 p-6 sm:p-8">
            <h2 className="text-xl font-semibold text-white">{t('welcomeBack.enterCodeTitle')}</h2>
            <p className="mt-1 text-sm text-gray-400">
              {t('welcomeBack.enterCodeSubBefore')}
              <code className="text-amber-300">{isVipGuest ? 'VIP-ALEX-7K9P' : 'WB-ALEX-7K9P'}</code>).
            </p>
            <form
              className="mt-4 flex flex-col gap-3 sm:flex-row"
              onSubmit={(e) => {
                e.preventDefault()
                loadCode(codeInput)
              }}
            >
              <input
                type="text"
                aria-label={t('welcomeBack.enterCodeAria')}
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                placeholder={isVipGuest ? 'VIP-YOURNAME-XXXX' : 'WB-YOURNAME-XXXX'}
                className="flex-1 rounded-lg border border-gray-700 bg-gray-950 px-4 py-3 font-mono text-base text-white placeholder:text-gray-500 focus:border-violet-500 focus:outline-none"
                required
              />
              <button
                type="submit"
                disabled={lookupLoading}
                className="rounded-lg bg-violet-600 px-6 py-3 text-sm font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
              >
                {lookupLoading ? t('welcomeBack.checkingBtn') : t('welcomeBack.unlockBtn')}
              </button>
            </form>
            {lookupError && (
              <p role="alert" className="mt-3 rounded-lg border border-red-900/70 bg-red-950/40 px-4 py-2.5 text-sm text-red-200">
                {lookupError}
              </p>
            )}
          </section>
        )}

        {/* Code Status: Invalid / Already Redeemed by Someone Else / Revoked / Expired */}
        {invite && !canRedeem && !isRedeemedByMe && (
          <section className="rounded-2xl border border-amber-800/60 bg-amber-950/30 p-6 sm:p-8">
            <h2 className="text-xl font-semibold text-amber-200">
              {invite.status === 'redeemed'
                ? t('welcomeBack.statusRedeemedTitle')
                : invite.status === 'revoked'
                  ? t('welcomeBack.statusRevokedTitle')
                  : t('welcomeBack.statusExpiredTitle')}
            </h2>
            <p className="mt-2 text-sm text-gray-300">
              {invite.status === 'redeemed'
                ? t('welcomeBack.statusRedeemedBody')
                : t('welcomeBack.statusInactiveBody')}
            </p>
            {invite.status === 'redeemed' && !signedInAccount && (
              <div className="mt-4">
                <Link
                  href={`/signin?next=${encodeURIComponent(`/welcome-back?code=${invite.code}`)}`}
                  className="inline-flex rounded-lg bg-violet-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-violet-500"
                >
                  {t('welcomeBack.signInToAccount')}
                </Link>
              </div>
            )}
          </section>
        )}

        {/* Active Code -> Create Account & Redeem (or 1-Click Redeem if already signed in) */}
        {invite && canRedeem && !isRedeemedByMe && (
          <section className="rounded-2xl border border-violet-500/40 bg-gray-900/90 p-6 sm:p-8 shadow-xl">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="text-2xl font-bold text-white">
                  {signedInAccount
                    ? t('welcomeBack.claimTitleSignedIn', { duration: durationText, tier: tierLabel })
                    : t('welcomeBack.claimTitleNew')}
                </h2>
                <p className="mt-1 text-sm text-gray-400">
                  {t('welcomeBack.claimSubBefore')}<code className="font-mono text-amber-300">{invite.code}</code>
                  {t('welcomeBack.claimSubAfter', { duration: durationText, tier: tierLabel })}
                </p>
              </div>
              {!signedInAccount && (
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode((m) => (m === 'register' ? 'login' : 'register'))
                    setRedeemError(null)
                  }}
                  className="text-sm text-violet-300 underline hover:text-violet-200"
                >
                  {authMode === 'register' ? t('welcomeBack.switchToLogin') : t('welcomeBack.switchToRegister')}
                </button>
              )}
            </div>

            {redeemError && (
              <p role="alert" className="mt-4 rounded-lg border border-red-900 bg-red-950/50 px-4 py-3 text-sm text-red-200">
                {redeemError}
              </p>
            )}

            {signedInAccount ? (
              <div className="mt-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between rounded-xl border border-gray-800 bg-gray-950/70 p-5">
                <div>
                  <p className="text-sm text-gray-400">{t('welcomeBack.signedInAs')}</p>
                  <p className="text-base font-semibold text-white">
                    {user?.displayName} {user?.email ? <span className="font-normal text-gray-400">({user.email})</span> : null}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={redeemBusy}
                  onClick={handleSignedInRedeem}
                  className="rounded-lg bg-violet-600 px-6 py-3 text-sm font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
                >
                  {redeemBusy ? t('welcomeBack.activatingBtn') : t('welcomeBack.redeemBtn', { duration: durationText, tier: tierLabel })}
                </button>
              </div>
            ) : (
              <div className="mt-6 space-y-5">
                <form onSubmit={handleAuthAndRedeem} className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    {authMode === 'register' && (
                      <div className="sm:col-span-2">
                        <label htmlFor="wb-name" className="mb-1 block text-sm text-gray-300">{t('welcomeBack.fieldName')}</label>
                        <input
                          id="wb-name"
                          type="text"
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                          placeholder={invite.recipientName}
                          required
                          className="w-full rounded-lg border border-gray-700 bg-gray-950 px-4 py-2.5 text-white focus:border-violet-500 focus:outline-none"
                        />
                      </div>
                    )}
                    <div>
                      <label htmlFor="wb-email" className="mb-1 block text-sm text-gray-300">{t('welcomeBack.fieldEmail')}</label>
                      <input
                        id="wb-email"
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                        className="w-full rounded-lg border border-gray-700 bg-gray-950 px-4 py-2.5 text-white focus:border-violet-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label htmlFor="wb-password" className="mb-1 block text-sm text-gray-300">{t('welcomeBack.fieldPassword')}</label>
                      <input
                        id="wb-password"
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        minLength={8}
                        required
                        className="w-full rounded-lg border border-gray-700 bg-gray-950 px-4 py-2.5 text-white focus:border-violet-500 focus:outline-none"
                      />
                    </div>
                  </div>

                  {authMode === 'register' && (
                    <TermsCheckbox checked={agreed} onChange={setAgreed} />
                  )}

                  <button
                    type="submit"
                    disabled={redeemBusy || (authMode === 'register' && !agreed)}
                    className="w-full rounded-lg bg-violet-600 px-6 py-3 text-base font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
                  >
                    {redeemBusy
                      ? t('welcomeBack.submittingCreate')
                      : authMode === 'register'
                        ? t('welcomeBack.submitRegister', { duration: durationText })
                        : t('welcomeBack.submitLogin', { duration: durationText })}
                  </button>
                </form>

                {(providers.google || providers.discord || providers.apple || hasWallet) && (
                  <div className="border-t border-gray-800 pt-4">
                    <p className="mb-3 text-center text-xs uppercase tracking-wider text-gray-500">
                      {t('welcomeBack.orContinueWith')}
                    </p>
                    <div className="flex flex-wrap justify-center gap-2">
                      {providers.google && (
                        <button
                          type="button"
                          disabled={redeemBusy}
                          onClick={() => handleOAuth('google')}
                          className="rounded-lg border border-gray-700 bg-gray-950 px-4 py-2 text-sm text-gray-200 hover:border-gray-500"
                        >
                          Google
                        </button>
                      )}
                      {providers.discord && (
                        <button
                          type="button"
                          disabled={redeemBusy}
                          onClick={() => handleOAuth('discord')}
                          className="rounded-lg border border-gray-700 bg-gray-950 px-4 py-2 text-sm text-gray-200 hover:border-gray-500"
                        >
                          Discord
                        </button>
                      )}
                      {providers.apple && (
                        <button
                          type="button"
                          disabled={redeemBusy}
                          onClick={() => handleOAuth('apple')}
                          className="rounded-lg border border-gray-700 bg-gray-950 px-4 py-2 text-sm text-gray-200 hover:border-gray-500"
                        >
                          Apple
                        </button>
                      )}
                      {hasWallet && (
                        <button
                          type="button"
                          disabled={redeemBusy}
                          onClick={handleWalletAndRedeem}
                          className="rounded-lg border border-orange-500/40 bg-orange-950/30 px-4 py-2 text-sm text-orange-200 hover:border-orange-400"
                        >
                          {t('welcomeBack.browserWallet')}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* Redeemed Confirmation + VIP Summit RSVP & $500 Travel Reimbursement */}
        {invite && isRedeemedByMe && (
          <section className="space-y-6">
            <div className="rounded-2xl border border-emerald-500/40 bg-emerald-950/25 p-6 sm:p-8">
              <p className="font-mono text-xs font-semibold uppercase tracking-wider text-emerald-300">
                {t('welcomeBack.activatedEyebrow')}
              </p>
              <h2 className="mt-1 text-2xl font-bold text-white">
                {t('welcomeBack.activatedTitle', { name: invite.recipientName, tier: redeemDone?.tierLabel ?? tierLabel })}
              </h2>
              <p className="mt-2 text-sm text-gray-300">
                {redeemDone?.currentPeriodEnd
                  ? t('welcomeBack.activatedBodyThrough', {
                      duration: durationText.toLowerCase(),
                      tier: redeemDone?.tierLabel ?? tierLabel,
                      date: new Date(redeemDone.currentPeriodEnd).toLocaleDateString(locale, { year: 'numeric', month: 'long', day: 'numeric' }),
                    })
                  : t('welcomeBack.activatedBody', {
                      duration: durationText.toLowerCase(),
                      tier: redeemDone?.tierLabel ?? tierLabel,
                    })}
              </p>
              {redeemDone?.hasStripeSubscription && (
                <p className="mt-2 text-sm text-amber-200">
                  {t('welcomeBack.stripeNoticeBefore')}
                  <a href={`mailto:${WELCOME_BACK_DETAILS.contactEmail}`} className="underline">
                    {WELCOME_BACK_DETAILS.contactEmail}
                  </a>
                  {t('welcomeBack.stripeNoticeAfter')}
                </p>
              )}
              <div className="mt-5 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => router.push('/scenes')}
                  className="rounded-lg bg-violet-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-violet-500"
                >
                  {t('welcomeBack.openWorkspace')}
                </button>
                <Link
                  href="/settings?tab=billing"
                  className="rounded-lg border border-gray-700 bg-gray-900 px-5 py-2.5 text-sm text-gray-200 hover:border-gray-500"
                >
                  {t('welcomeBack.viewPlanSettings')}
                </Link>
              </div>
            </div>

            {invite.summitVip && (
              <div className="rounded-2xl border border-amber-500/40 bg-gray-900/90 p-6 sm:p-8">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
                      {t('welcomeBack.rsvpEyebrow', { dates: WELCOME_BACK_DETAILS.summitDates })}
                    </p>
                    <h3 className="mt-1 text-xl font-bold text-white">
                      {t('welcomeBack.rsvpTitle', { location: WELCOME_BACK_DETAILS.summitLocation })}
                    </h3>
                  </div>
                  {rsvpSaved && (
                    <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-300">
                      {t('welcomeBack.rsvpSavedPill')}
                    </span>
                  )}
                </div>

                <p className="mt-2 text-sm text-gray-400">
                  {travelUsd > 0
                    ? t('welcomeBack.rsvpIntroTravel', { amount: travelUsd })
                    : t('welcomeBack.rsvpIntroBase')}
                </p>

                <form onSubmit={handleRsvpSubmit} className="mt-5 space-y-4">
                  <div className="grid gap-3 sm:grid-cols-3">
                    {(
                      [
                        ['in_person', t('welcomeBack.rsvpInPersonTitle'), t('welcomeBack.rsvpInPersonSub')],
                        ['online', t('welcomeBack.rsvpOnlineTitle'), t('welcomeBack.rsvpOnlineSub')],
                        ['declined', t('welcomeBack.rsvpDeclinedTitle'), t('welcomeBack.rsvpDeclinedSub')],
                      ] as const
                    ).map(([value, title, sub]) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => setRsvpChoice(value)}
                        className={`rounded-xl border p-4 text-left transition ${
                          rsvpChoice === value
                            ? 'border-amber-400 bg-amber-500/10 text-white'
                            : 'border-gray-800 bg-gray-950/60 text-gray-300 hover:border-gray-700'
                        }`}
                      >
                        <div className="text-sm font-semibold">{title}</div>
                        <div className="mt-0.5 text-xs text-gray-400">{sub}</div>
                      </button>
                    ))}
                  </div>

                  {rsvpChoice === 'in_person' && (
                    <div className="grid gap-4 rounded-xl border border-gray-800 bg-gray-950/60 p-4 sm:grid-cols-2">
                      <div>
                        <label htmlFor="wb-party" className="mb-1 block text-sm text-gray-300">
                          {t('welcomeBack.rsvpPartyLabel')}
                        </label>
                        <select
                          id="wb-party"
                          value={partySize}
                          onChange={(e) => setPartySize(Number(e.target.value))}
                          className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-sm text-white"
                        >
                          {[1, 2, 3, 4].map((n) => (
                            <option key={n} value={n}>
                              {n === 1 ? t('welcomeBack.rsvpPartyOne', { count: n }) : t('welcomeBack.rsvpPartyMany', { count: n })}
                            </option>
                          ))}
                        </select>
                      </div>

                      {travelUsd > 0 && (
                        <label className="flex items-start gap-3 cursor-pointer pt-1">
                          <input
                            type="checkbox"
                            checked={travelReimbursement}
                            onChange={(e) => setTravelReimbursement(e.target.checked)}
                            className="mt-1 h-4 w-4 rounded border-gray-600 bg-gray-900 accent-amber-400"
                          />
                          <span className="text-sm text-gray-200">
                            <strong className="text-amber-300">{t('welcomeBack.rsvpTravelTitle', { amount: travelUsd })}</strong>
                            <span className="block text-xs text-gray-400">
                              {t('welcomeBack.rsvpTravelSub')}
                            </span>
                          </span>
                        </label>
                      )}
                    </div>
                  )}

                  {rsvpChoice !== 'declined' && (
                    <div>
                      <label htmlFor="wb-contact-email" className="mb-1 block text-sm text-gray-300">
                        {t('welcomeBack.rsvpEmailLabel')}
                      </label>
                      <input
                        id="wb-contact-email"
                        type="email"
                        value={rsvpEmail}
                        onChange={(e) => setRsvpEmail(e.target.value)}
                        placeholder="you@studio.com"
                        required
                        className="w-full max-w-md rounded-lg border border-gray-700 bg-gray-950 px-4 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
                      />
                    </div>
                  )}

                  {rsvpError && (
                    <p role="alert" className="text-sm text-red-400">{rsvpError}</p>
                  )}

                  <div className="flex flex-wrap items-center gap-4">
                    <button
                      type="submit"
                      disabled={rsvpBusy}
                      className="rounded-lg bg-amber-500 px-5 py-2.5 text-sm font-semibold text-gray-950 hover:bg-amber-400 disabled:opacity-50"
                    >
                      {rsvpBusy ? t('welcomeBack.rsvpSaving') : rsvpSaved ? t('welcomeBack.rsvpUpdateBtn') : t('welcomeBack.rsvpConfirmBtn')}
                    </button>
                    {rsvpSaved && (
                      <p className="text-sm text-emerald-300">
                        {t('welcomeBack.rsvpDoneBefore')}
                        <a href={`mailto:${WELCOME_BACK_DETAILS.contactEmail}`} className="underline">
                          {WELCOME_BACK_DETAILS.contactEmail}
                        </a>
                        {t('welcomeBack.rsvpDoneAfter')}
                      </p>
                    )}
                  </div>
                </form>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  )
}
