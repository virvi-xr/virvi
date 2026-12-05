'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { TERMS_VERSION } from '@virvixr/shared'
import { BrandMark } from '@/components/BrandMark'
import { TermsCheckbox } from '@/components/TermsCheckbox'
import { getBrowserWallet, useAuth } from '@/lib/auth'
import { API_URL } from '@/lib/config'
import { startOAuth } from '@/lib/oauth-start'
import {
  fetchWelcomeBackPreview,
  formatDurationLabel,
  normalizeCodeInput,
  WELCOME_BACK_DETAILS,
  welcomeBackErrorMessage,
  type PublicWelcomeBackInvite,
  type WelcomeBackInviteKind,
  type WelcomeBackRsvpStatus,
} from '@/lib/welcome-back'

type AuthMode = 'register' | 'login'

export function WelcomeBackClient({ defaultKind = 'welcome_back' }: { defaultKind?: WelcomeBackInviteKind } = {}) {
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
        setLookupError('Enter the personal code from your invitation card.')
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
      setRedeemError(err?.message || 'Could not complete redemption. Please try again.')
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
      setRedeemError(err?.message || 'Could not redeem code.')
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
      setRedeemError(err?.code === 4001 ? 'Wallet sign-in cancelled' : err?.message || 'Wallet sign-in failed')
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
      setRedeemError(err?.message || 'Could not start sign-in')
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
      setRsvpError(err?.message || 'Could not save your RSVP. Please try again.')
    } finally {
      setRsvpBusy(false)
    }
  }

  const durationText = formatDurationLabel(invite?.durationMonths ?? WELCOME_BACK_DETAILS.defaultDurationMonths)
  const travelUsd = invite?.travelReimbursementUsd ?? WELCOME_BACK_DETAILS.defaultTravelUsd
  const tierLabel = invite?.tierLabel ?? 'Scale'
  const canRedeem = invite?.status === 'active'
  const isRedeemedByMe = Boolean(redeemDone || invite?.redeemedByMe)
  const effectiveKind: WelcomeBackInviteKind = invite?.inviteKind ?? defaultKind
  const isVipGuest = effectiveKind === 'vip_invite'
  const showTravelPerk = invite ? travelUsd > 0 : !isVipGuest || travelUsd > 0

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
          <Link href="/summit" className="hover:text-white">Virvi Summit</Link>
          <Link href="/continuity" className="hover:text-white">Continuity Policy</Link>
          <Link href="/transparency" className="hover:text-white">Transparency</Link>
          {signedInAccount && (
            <Link href="/scenes" className="rounded-md border border-gray-800 bg-gray-900 px-3 py-1.5 text-gray-200 hover:border-gray-700">
              Dashboard →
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
              {isVipGuest ? 'FOUNDER VIP INVITATION · VIRVI' : 'FORMER VLM CLIENT · PERSONAL INVITATION'}
            </span>
            {invite && (
              <span className="rounded-full border border-violet-500/40 bg-violet-500/10 px-3 py-1 font-mono text-xs text-violet-200">
                CODE: {invite.code}
              </span>
            )}
          </div>

          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-white">
            {isVipGuest
              ? invite
                ? `Hey ${invite.recipientName} — you’re personally invited to Virvi.`
                : 'You’re personally invited to Virvi.'
              : invite
                ? `Hey ${invite.recipientName} — I owe you an apology.`
                : 'I owe you an apology — and a fresh start.'}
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
                  We spent the last year building <strong className="text-white">Virvi</strong> from scratch as an
                  open-source platform for creators, studios, and event hosts — uniting virtual spaces, cross-world
                  sync, AI Design Studio, live events, BEATs, and non-custodial revenue-sharing contracts in one place.
                </p>
                <p>
                  Everything is engineered so you <strong className="text-white">always own your work</strong>:
                  owner-controlled daily backups, open recovery tooling (<code className="text-violet-300">virvi-recover</code>),
                  verifiable public builds at <Link href="/transparency" className="text-violet-300 underline hover:text-violet-200">/transparency</Link>,
                  and full GPL-3.0 self-hosting whenever you want to run it yourself.
                </p>
                <p>
                  I&apos;d love to welcome you in early with complimentary access — and host you face-to-face at our
                  Launch Summit in Florida to show you everything live and hear what you&apos;re building next.
                </p>
              </>
            ) : (
              <>
                <p>
                  In 2025, VLM disappeared suddenly without warning. You trusted us with your events, your spaces, and your
                  community — and going dark like that was completely unacceptable. No excuses.
                </p>
                <p>
                  We spent the last year rebuilding everything from scratch as <strong className="text-white">Virvi</strong>,
                  engineered specifically so you can <strong className="text-white">never get locked out again</strong>:
                  every scene has owner-controlled daily backups, open recovery tooling (<code className="text-violet-300">virvi-recover</code>),
                  verifiable public builds at <Link href="/transparency" className="text-violet-300 underline hover:text-violet-200">/transparency</Link>,
                  and full GPL-3.0 self-hosting if you ever want to run it yourself.
                </p>
                <p>
                  Words alone don&apos;t earn back trust. Below is my way of making it right — whether you want to jump right
                  back in, or meet face-to-face in Florida so I can apologize in person and show you what we built.
                </p>
              </>
            )}
          </div>

          <div className="mt-6 border-t border-gray-800 pt-5">
            <p className="text-base font-semibold text-white">{WELCOME_BACK_DETAILS.founderName}</p>
            <p className="text-sm italic text-amber-300/90">{WELCOME_BACK_DETAILS.founderAlias}</p>
            <p className="text-xs text-gray-400">
              {WELCOME_BACK_DETAILS.founderRole} ·{' '}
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
              {durationText} Free
            </p>
            <h2 className="mt-2 text-lg font-bold text-white">Virvi {tierLabel} Plan</h2>
            <p className="mt-1.5 text-sm text-gray-400">
              Our highest self-serve tier — 500 GB storage, 10 hosted worlds, unlimited deploys &amp; streams, cross-world
              broadcast, and 100 Design Studio prompts/day. $0, no credit card needed.
            </p>
          </div>

          <div className="rounded-xl border border-amber-500/35 bg-gray-900/80 p-5">
            <p className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
              Confirmed VIP Seat
            </p>
            <h2 className="mt-2 text-lg font-bold text-white">Virvi Launch Summit</h2>
            <p className="mt-1.5 text-sm text-gray-400">
              {WELCOME_BACK_DETAILS.summitDates} at {WELCOME_BACK_DETAILS.summitLocation}. Skip the waitlist — your
              in-person VIP spot is automatically confirmed when you RSVP.
            </p>
          </div>

          {showTravelPerk && (
            <div className="rounded-xl border border-amber-500/35 bg-gray-900/80 p-5">
              <p className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
                On Us
              </p>
              <h2 className="mt-2 text-lg font-bold text-white">${travelUsd} Travel Reimbursement</h2>
              <p className="mt-1.5 text-sm text-gray-400">
                Put it toward flights, hotel, or train to Melbourne, FL. Just check the travel box when you RSVP and
                we&apos;ll reach out directly to coordinate.
              </p>
            </div>
          )}
        </section>

        {/* Code Lookup Box (shown when no code loaded or user wants to enter another code) */}
        {(!invite || lookupError) && (
          <section className="rounded-2xl border border-gray-800 bg-gray-900/80 p-6 sm:p-8">
            <h2 className="text-xl font-semibold text-white">Enter your personal invite code</h2>
            <p className="mt-1 text-sm text-gray-400">
              You&apos;ll find your code on the card Steven sent you (e.g.{' '}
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
                aria-label="Personal invite code"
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
                {lookupLoading ? 'Checking…' : 'Unlock Invitation'}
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
                ? 'This code has already been redeemed'
                : invite.status === 'revoked'
                  ? 'This invite code is no longer active'
                  : 'This invite code has expired'}
            </h2>
            <p className="mt-2 text-sm text-gray-300">
              {invite.status === 'redeemed'
                ? 'If you redeemed this on your own account, sign in below to view or update your Summit VIP RSVP. Otherwise, email steven@livication.com and we’ll sort it out right away.'
                : 'Email steven@livication.com anytime and I’ll send you a fresh code immediately.'}
            </p>
            {invite.status === 'redeemed' && !signedInAccount && (
              <div className="mt-4">
                <Link
                  href={`/signin?next=${encodeURIComponent(`/welcome-back?code=${invite.code}`)}`}
                  className="inline-flex rounded-lg bg-violet-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-violet-500"
                >
                  Sign in to your account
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
                    ? `Claim ${durationText} of Virvi ${tierLabel}`
                    : `Create your Virvi account & redeem`}
                </h2>
                <p className="mt-1 text-sm text-gray-400">
                  Code <code className="font-mono text-amber-300">{invite.code}</code> will activate {durationText} of Virvi{' '}
                  {tierLabel} immediately — no credit card required.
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
                  {authMode === 'register' ? 'Already have a Virvi account? Sign in' : 'Need a new account? Create one'}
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
                  <p className="text-sm text-gray-400">Signed in as</p>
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
                  {redeemBusy ? 'Activating your plan…' : `Redeem ${durationText} of Virvi ${tierLabel}`}
                </button>
              </div>
            ) : (
              <div className="mt-6 space-y-5">
                <form onSubmit={handleAuthAndRedeem} className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    {authMode === 'register' && (
                      <div className="sm:col-span-2">
                        <label htmlFor="wb-name" className="mb-1 block text-sm text-gray-300">Display Name</label>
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
                      <label htmlFor="wb-email" className="mb-1 block text-sm text-gray-300">Email</label>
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
                      <label htmlFor="wb-password" className="mb-1 block text-sm text-gray-300">Password</label>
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
                      ? 'Creating account & activating Scale…'
                      : authMode === 'register'
                        ? `Create Account & Claim ${durationText} Free`
                        : `Sign In & Claim ${durationText} Free`}
                  </button>
                </form>

                {(providers.google || providers.discord || providers.apple || hasWallet) && (
                  <div className="border-t border-gray-800 pt-4">
                    <p className="mb-3 text-center text-xs uppercase tracking-wider text-gray-500">
                      Or continue with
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
                          Browser Wallet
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
                Activated
              </p>
              <h2 className="mt-1 text-2xl font-bold text-white">
                Welcome back, {invite.recipientName} — Virvi {redeemDone?.tierLabel ?? tierLabel} is live on your account.
              </h2>
              <p className="mt-2 text-sm text-gray-300">
                Your {durationText.toLowerCase()} of complimentary {redeemDone?.tierLabel ?? tierLabel} access is active now
                {redeemDone?.currentPeriodEnd
                  ? ` through ${new Date(redeemDone.currentPeriodEnd).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}`
                  : ''}
                .
              </p>
              {redeemDone?.hasStripeSubscription && (
                <p className="mt-2 text-sm text-amber-200">
                  It looks like you already had a paid Stripe subscription on this account — email{' '}
                  <a href={`mailto:${WELCOME_BACK_DETAILS.contactEmail}`} className="underline">
                    {WELCOME_BACK_DETAILS.contactEmail}
                  </a>{' '}
                  and we&apos;ll pause or refund your Stripe billing right away.
                </p>
              )}
              <div className="mt-5 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => router.push('/scenes')}
                  className="rounded-lg bg-violet-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-violet-500"
                >
                  Open Creator Workspace →
                </button>
                <Link
                  href="/settings?tab=billing"
                  className="rounded-lg border border-gray-700 bg-gray-900 px-5 py-2.5 text-sm text-gray-200 hover:border-gray-500"
                >
                  View Plan in Settings
                </Link>
              </div>
            </div>

            {invite.summitVip && (
              <div className="rounded-2xl border border-amber-500/40 bg-gray-900/90 p-6 sm:p-8">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
                      VIP Invitation · {WELCOME_BACK_DETAILS.summitDates}
                    </p>
                    <h3 className="mt-1 text-xl font-bold text-white">
                      RSVP for the Virvi Launch Summit ({WELCOME_BACK_DETAILS.summitLocation})
                    </h3>
                  </div>
                  {rsvpSaved && (
                    <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-300">
                      RSVP Saved
                    </span>
                  )}
                </div>

                <p className="mt-2 text-sm text-gray-400">
                  Let us know if you can make it out to Melbourne, FL — your VIP seat is automatically confirmed
                  {travelUsd > 0
                    ? `, and we’ll reach out directly once you RSVP to coordinate your $${travelUsd} travel reimbursement.`
                    : '.'}
                </p>

                <form onSubmit={handleRsvpSubmit} className="mt-5 space-y-4">
                  <div className="grid gap-3 sm:grid-cols-3">
                    {(
                      [
                        ['in_person', 'In Person (VIP)', 'Confirmed seat in Melbourne, FL'],
                        ['online', 'Joining Online', 'Live across Virvi worlds & stream'],
                        ['declined', 'Can’t Make It', 'Keep my 2-year Scale plan only'],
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
                          Party size (1–4)
                        </label>
                        <select
                          id="wb-party"
                          value={partySize}
                          onChange={(e) => setPartySize(Number(e.target.value))}
                          className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-sm text-white"
                        >
                          {[1, 2, 3, 4].map((n) => (
                            <option key={n} value={n}>
                              {n} {n === 1 ? 'person (just me)' : 'people'}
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
                            <strong className="text-amber-300">Include my ${travelUsd} travel reimbursement</strong>
                            <span className="block text-xs text-gray-400">
                              We&apos;ll reach out directly after you RSVP to arrange flights/hotel reimbursement.
                            </span>
                          </span>
                        </label>
                      )}
                    </div>
                  )}

                  {rsvpChoice !== 'declined' && (
                    <div>
                      <label htmlFor="wb-contact-email" className="mb-1 block text-sm text-gray-300">
                        Best email for VIP Summit &amp; travel details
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
                      {rsvpBusy ? 'Saving RSVP…' : rsvpSaved ? 'Update VIP RSVP' : 'Confirm VIP RSVP'}
                    </button>
                    {rsvpSaved && (
                      <p className="text-sm text-emerald-300">
                        Got it! We&apos;ll reach out directly with your VIP details — or email{' '}
                        <a href={`mailto:${WELCOME_BACK_DETAILS.contactEmail}`} className="underline">
                          {WELCOME_BACK_DETAILS.contactEmail}
                        </a>{' '}
                        anytime.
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
