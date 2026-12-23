'use client'

import { useEffect, useState } from 'react'
import type { VirviLocale } from '@virvixr/shared'
import { getBrowserWallet, useAuth } from '@/lib/auth'
import { useApi } from '@/lib/api'
import type { PublicWelcomeDropStatus } from '@/lib/welcome-drop-copy'
import {
  interpolateChecker,
  runPublicWelcomeDropPrecheck,
  WELCOME_DROP_CHECKER_COPY,
  type WelcomeDropPrecheckResponse,
} from '@/lib/welcome-drop-checker'

type SignedInDropStatus = Awaited<ReturnType<ReturnType<typeof useApi>['getProofWelcomeDropStatus']>>
type SecondProofChoice = 'discord' | 'github' | 'domain' | 'older_wallet' | 'only_x' | null

function shortAddr(addr: string | null | undefined): string {
  if (!addr) return ''
  return addr.length >= 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr
}

export function WelcomeDropEligibilityChecker({
  locale,
  status,
  ctaStartLabel,
}: {
  locale: VirviLocale
  status: PublicWelcomeDropStatus | null
  ctaStartLabel: string
}) {
  const c = WELCOME_DROP_CHECKER_COPY[locale]
  const auth = useAuth()
  const api = useApi()

  const amount = status?.amountMana ?? 100
  const olderWalletEnabled = status?.olderWalletEnabled ?? true

  // Signed-in live account status (only fetched when an authenticated non-trial session exists)
  const [signedInStatus, setSignedInStatus] = useState<SignedInDropStatus | null>(null)
  useEffect(() => {
    if (auth.loading || !auth.token || !auth.user || auth.user.trial) {
      setSignedInStatus(null)
      return
    }
    let cancelled = false
    api
      .getProofWelcomeDropStatus()
      .then((res) => {
        if (!cancelled) setSignedInStatus(res)
      })
      .catch(() => {
        // Non-blocking on public page
      })
    return () => {
      cancelled = true
    }
  }, [api, auth.loading, auth.token, auth.user])

  // Stepper state
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [hasWallet, setHasWallet] = useState<'yes' | 'no' | null>(null)
  const [walletInput, setWalletInput] = useState('')
  const [walletCheck, setWalletCheck] = useState<Extract<WelcomeDropPrecheckResponse, { kind: 'wallet' }> | null>(null)
  const [walletChecking, setWalletChecking] = useState(false)
  const [hasBrowserWallet, setHasBrowserWallet] = useState(false)

  const [secondChoice, setSecondChoice] = useState<SecondProofChoice>(null)
  const [discordOldEnough, setDiscordOldEnough] = useState<'yes' | 'no' | null>(null)
  const [discordIdInput, setDiscordIdInput] = useState('')
  const [discordIdCheck, setDiscordIdCheck] = useState<Extract<WelcomeDropPrecheckResponse, { kind: 'discord_id' }> | null>(null)

  const [githubInput, setGithubInput] = useState('')
  const [githubCheck, setGithubCheck] = useState<Extract<WelcomeDropPrecheckResponse, { kind: 'github' }> | null>(null)
  const [domainInput, setDomainInput] = useState('')
  const [domainCheck, setDomainCheck] = useState<Extract<WelcomeDropPrecheckResponse, { kind: 'domain' }> | null>(null)
  const [step2Checking, setStep2Checking] = useState(false)

  useEffect(() => {
    setHasBrowserWallet(Boolean(getBrowserWallet()))
  }, [])

  const routeLabel = (route?: 'outgoing_tx_ethereum' | 'outgoing_tx_polygon' | 'dcl_name_ethereum' | 'dcl_wearable_polygon') => {
    if (route === 'outgoing_tx_ethereum') return c.routeTxEth
    if (route === 'outgoing_tx_polygon') return c.routeTxPoly
    if (route === 'dcl_name_ethereum') return c.routeDclName
    if (route === 'dcl_wearable_polygon') return c.routeDclWearable
    return c.step2WalletChoice
  }

  const runWalletCheck = async (addressOverride?: string) => {
    const target = (addressOverride ?? walletInput).trim()
    if (!target) return
    setHasWallet('yes')
    setWalletChecking(true)
    const res = await runPublicWelcomeDropPrecheck({ kind: 'wallet', value: target })
    setWalletChecking(false)
    if (res && res.kind === 'wallet') {
      setWalletCheck(res)
      if (res.normalized) setWalletInput(res.normalized)
      if (res.qualifiesAsSecondProof) {
        setSecondChoice('older_wallet')
      }
    }
  }

  const detectBrowserWallet = async () => {
    const provider = getBrowserWallet()
    if (!provider) return
    try {
      const accounts = (await provider.request({ method: 'eth_requestAccounts' })) as string[]
      if (accounts?.[0]) {
        setWalletInput(accounts[0])
        void runWalletCheck(accounts[0])
      }
    } catch {
      // User dismissed wallet prompt
    }
  }

  const runGithubCheck = async () => {
    const target = githubInput.trim()
    if (!target) return
    setStep2Checking(true)
    const res = await runPublicWelcomeDropPrecheck({ kind: 'github', value: target })
    setStep2Checking(false)
    if (res && res.kind === 'github') {
      setGithubCheck(res)
    }
  }

  const runDomainCheck = async () => {
    const target = domainInput.trim()
    if (!target) return
    setStep2Checking(true)
    const res = await runPublicWelcomeDropPrecheck({ kind: 'domain', value: target })
    setStep2Checking(false)
    if (res && res.kind === 'domain') {
      setDomainCheck(res)
    }
  }

  const runDiscordIdCheck = async () => {
    const target = discordIdInput.trim()
    if (!target) return
    setStep2Checking(true)
    const res = await runPublicWelcomeDropPrecheck({ kind: 'discord_id', value: target })
    setStep2Checking(false)
    if (res && res.kind === 'discord_id') {
      setDiscordIdCheck(res)
      if (res.valid) {
        setDiscordOldEnough(res.qualified ? 'yes' : 'no')
      }
    }
  }

  const resetAll = () => {
    setStep(1)
    setHasWallet(null)
    setWalletInput('')
    setWalletCheck(null)
    setSecondChoice(null)
    setDiscordOldEnough(null)
    setDiscordIdInput('')
    setDiscordIdCheck(null)
    setGithubInput('')
    setGithubCheck(null)
    setDomainInput('')
    setDomainCheck(null)
  }

  // Computed readiness
  const step1Ready = hasWallet === 'yes' && (!walletCheck || walletCheck.valid)
  const olderWalletAutoPass = Boolean(walletCheck?.valid && walletCheck.qualifiesAsSecondProof)
  const secondProofReady =
    olderWalletAutoPass ||
    (secondChoice === 'discord' && discordOldEnough === 'yes') ||
    (secondChoice === 'github' && Boolean(githubCheck?.qualified)) ||
    (secondChoice === 'domain' && Boolean(domainCheck?.qualified))

  const walletDetail = walletCheck?.normalized
    ? shortAddr(walletCheck.normalized)
    : c.step1Label

  const secondProofDetail = olderWalletAutoPass
    ? routeLabel(walletCheck?.route)
    : secondChoice === 'discord'
      ? c.step2DiscordChoice
      : secondChoice === 'github'
        ? githubCheck?.normalized
          ? `GitHub @${githubCheck.normalized}`
          : c.step2GithubChoice
        : secondChoice === 'domain'
          ? domainCheck?.registrableDomain ?? c.step2DomainChoice
          : c.step2Label

  return (
    <section
      aria-labelledby="checker-heading"
      className="rounded-2xl border border-emerald-500/35 bg-gray-900/75 p-5 sm:p-7 space-y-5"
    >
      {/* Live Signed-In Account Progress Banner */}
      {signedInStatus?.enabled && (
        <div className="rounded-xl border border-blue-500/35 bg-blue-950/25 p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-blue-300">
              {c.signedInBannerTitle}
            </span>
            <a
              href="/proof/manage/"
              className="text-xs font-semibold text-emerald-300 hover:text-emerald-200 underline underline-offset-2"
            >
              {c.signedInManageBtn}
            </a>
          </div>
          {signedInStatus.entry ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-emerald-200">
              <span>
                {signedInStatus.entry.status === 'paid'
                  ? interpolateChecker(c.signedInPaid, { amount, wallet: shortAddr(signedInStatus.entry.walletAddress) })
                  : signedInStatus.entry.status === 'sent'
                    ? interpolateChecker(c.signedInSent, { amount, wallet: shortAddr(signedInStatus.entry.walletAddress) })
                    : interpolateChecker(c.signedInQueued, { amount, wallet: shortAddr(signedInStatus.entry.walletAddress) })}
              </span>
              {signedInStatus.entry.explorerUrl && (
                <a
                  href={signedInStatus.entry.explorerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-semibold text-emerald-300 underline underline-offset-2 hover:text-white"
                >
                  {c.signedInViewTx}
                </a>
              )}
            </div>
          ) : signedInStatus.excluded ? (
            <p className="text-xs text-gray-300">{c.signedInExcluded}</p>
          ) : signedInStatus.identifierCollision ? (
            <p className="text-xs text-amber-200">{c.signedInCollision}</p>
          ) : signedInStatus.checklist ? (
            <p className="text-sm text-gray-200">
              {interpolateChecker(c.signedInProgress, {
                step1: signedInStatus.checklist.hasVerifiedWallet
                  ? `✓ ${shortAddr(signedInStatus.checklist.walletAddress)}`
                  : '○',
                step2: signedInStatus.checklist.hasSecondProof ? '✓' : '○',
              })}
            </p>
          ) : null}
        </div>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="checker-heading" className="text-xl font-semibold text-white">
            {c.heading}
          </h2>
          <p className="mt-1 text-sm text-gray-400">{c.subheading}</p>
        </div>
        {(step > 1 || hasWallet !== null || secondChoice !== null) && (
          <button
            type="button"
            onClick={resetAll}
            className="text-xs text-gray-400 hover:text-white underline underline-offset-2"
          >
            {c.resetBtn}
          </button>
        )}
      </div>

      {/* Stepper navigation pills */}
      <ol className="grid grid-cols-3 gap-2">
        {(
          [
            { n: 1 as const, label: c.step1Label, done: step1Ready },
            { n: 2 as const, label: c.step2Label, done: secondProofReady },
            { n: 3 as const, label: c.step3Label, done: step === 3 && step1Ready && secondProofReady },
          ] as const
        ).map((item) => {
          const active = step === item.n
          return (
            <li key={item.n}>
              <button
                type="button"
                onClick={() => setStep(item.n)}
                aria-current={active ? 'step' : undefined}
                className={`w-full rounded-lg border px-3 py-2 text-left text-xs font-semibold transition-colors flex items-center justify-between gap-2 ${
                  active
                    ? 'border-emerald-500/70 bg-emerald-500/15 text-emerald-200'
                    : item.done
                      ? 'border-emerald-500/30 bg-gray-950/70 text-emerald-300 hover:border-emerald-500/50'
                      : 'border-gray-800 bg-gray-950/60 text-gray-400 hover:border-gray-700 hover:text-gray-200'
                }`}
              >
                <span className="truncate">{item.label}</span>
                {item.done && <span aria-hidden="true">✓</span>}
              </button>
            </li>
          )
        })}
      </ol>

      {/* STEP 1: Wallet */}
      {step === 1 && (
        <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-5 space-y-4">
          <p className="text-sm font-medium text-white">{c.step1Prompt}</p>

          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={() => setHasWallet('yes')}
              aria-pressed={hasWallet === 'yes'}
              className={`rounded-lg border px-4 py-2 text-sm font-semibold transition-colors ${
                hasWallet === 'yes'
                  ? 'border-emerald-500 bg-emerald-500/20 text-emerald-200'
                  : 'border-gray-700 bg-gray-900 text-gray-200 hover:border-gray-500'
              }`}
            >
              {c.step1Yes}
            </button>
            <button
              type="button"
              onClick={() => {
                setHasWallet('no')
                setWalletCheck(null)
              }}
              aria-pressed={hasWallet === 'no'}
              className={`rounded-lg border px-4 py-2 text-sm font-semibold transition-colors ${
                hasWallet === 'no'
                  ? 'border-amber-500 bg-amber-500/15 text-amber-200'
                  : 'border-gray-700 bg-gray-900 text-gray-200 hover:border-gray-500'
              }`}
            >
              {c.step1No}
            </button>
          </div>

          {hasWallet === 'no' && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 p-3.5 text-xs leading-relaxed text-amber-100">
              {interpolateChecker(c.step1NoWalletHelp, { amount })}
            </div>
          )}

          {hasWallet !== 'no' && (
            <div className="space-y-2 pt-1">
              <label htmlFor="wd-wallet-input" className="block text-xs text-gray-400">
                {c.step1WalletInputLabel}
              </label>
              <div className="flex flex-wrap gap-2">
                <input
                  id="wd-wallet-input"
                  type="text"
                  value={walletInput}
                  onChange={(e) => {
                    setWalletInput(e.target.value)
                    setWalletCheck(null)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void runWalletCheck()
                    }
                  }}
                  placeholder={c.step1WalletPlaceholder}
                  className="min-w-[220px] flex-1 rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 font-mono text-xs text-white placeholder:text-gray-500 focus:border-emerald-500 focus:outline-none"
                />
                {hasBrowserWallet && (
                  <button
                    type="button"
                    onClick={() => void detectBrowserWallet()}
                    className="rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs font-medium text-gray-200 hover:border-gray-500 hover:text-white"
                  >
                    {c.step1DetectWallet}
                  </button>
                )}
                <button
                  type="button"
                  disabled={!walletInput.trim() || walletChecking}
                  onClick={() => void runWalletCheck()}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {walletChecking ? c.checking : c.step1CheckBtn}
                </button>
              </div>

              {walletCheck && (
                <div
                  className={`rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed ${
                    !walletCheck.valid
                      ? 'border-red-500/40 bg-red-950/30 text-red-200'
                      : walletCheck.qualifiesAsSecondProof
                        ? 'border-emerald-500/50 bg-emerald-950/35 text-emerald-200'
                        : 'border-blue-500/40 bg-blue-950/30 text-blue-200'
                  }`}
                >
                  {!walletCheck.valid
                    ? c.step1InvalidWallet
                    : walletCheck.qualifiesAsSecondProof
                      ? interpolateChecker(c.step1WalletQualifiesBoth, {
                          wallet: shortAddr(walletCheck.normalized),
                          route: routeLabel(walletCheck.route),
                        })
                      : walletCheck.retryable
                        ? interpolateChecker(c.step1WalletRetry, {
                            wallet: shortAddr(walletCheck.normalized),
                          })
                        : interpolateChecker(c.step1WalletValidNeedsStep2, {
                            wallet: shortAddr(walletCheck.normalized),
                            amount,
                          })}
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end pt-2">
            <button
              type="button"
              disabled={hasWallet === null}
              onClick={() => setStep(olderWalletAutoPass ? 3 : 2)}
              className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-gray-950 hover:bg-emerald-400 disabled:opacity-40"
            >
              {c.nextBtn}
            </button>
          </div>
        </div>
      )}

      {/* STEP 2: Second Proof */}
      {step === 2 && (
        <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-5 space-y-4">
          {olderWalletAutoPass && (
            <div className="rounded-lg border border-emerald-500/50 bg-emerald-950/35 px-4 py-3 text-xs text-emerald-200">
              {interpolateChecker(c.step2AutoQualified, { route: routeLabel(walletCheck?.route) })}
            </div>
          )}

          <p className="text-sm font-medium text-white">{c.step2Prompt}</p>

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {(
              [
                { id: 'discord' as const, label: c.step2DiscordChoice },
                { id: 'github' as const, label: c.step2GithubChoice },
                { id: 'domain' as const, label: c.step2DomainChoice },
                ...(olderWalletEnabled ? [{ id: 'older_wallet' as const, label: c.step2WalletChoice }] : []),
                { id: 'only_x' as const, label: c.step2OnlyXChoice },
              ] as const
            ).map((opt) => {
              const selected = secondChoice === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSecondChoice(opt.id)}
                  aria-pressed={selected}
                  className={`rounded-lg border px-3.5 py-2.5 text-left text-xs font-semibold transition-colors ${
                    selected
                      ? opt.id === 'only_x'
                        ? 'border-amber-500/60 bg-amber-950/30 text-amber-200'
                        : 'border-emerald-500/70 bg-emerald-500/15 text-emerald-200'
                      : 'border-gray-800 bg-gray-900/70 text-gray-300 hover:border-gray-600 hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              )
            })}
          </div>

          {/* Discord sub-panel */}
          {secondChoice === 'discord' && (
            <div className="rounded-lg border border-gray-800 bg-gray-900/60 p-4 space-y-3">
              <p className="text-xs font-medium text-gray-200">{c.step2DiscordQuestion}</p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setDiscordOldEnough('yes')}
                  aria-pressed={discordOldEnough === 'yes'}
                  className={`rounded-lg border px-3.5 py-1.5 text-xs font-semibold ${
                    discordOldEnough === 'yes'
                      ? 'border-emerald-500 bg-emerald-500/20 text-emerald-200'
                      : 'border-gray-700 bg-gray-950 text-gray-300 hover:border-gray-500'
                  }`}
                >
                  {c.step2DiscordYes}
                </button>
                <button
                  type="button"
                  onClick={() => setDiscordOldEnough('no')}
                  aria-pressed={discordOldEnough === 'no'}
                  className={`rounded-lg border px-3.5 py-1.5 text-xs font-semibold ${
                    discordOldEnough === 'no'
                      ? 'border-amber-500 bg-amber-500/15 text-amber-200'
                      : 'border-gray-700 bg-gray-950 text-gray-300 hover:border-gray-500'
                  }`}
                >
                  {c.step2DiscordNo}
                </button>
              </div>
              <div className="space-y-1.5 pt-1">
                <label htmlFor="wd-discord-id" className="block text-[11px] text-gray-400">
                  {c.step2DiscordIdOptional}
                </label>
                <div className="flex gap-2">
                  <input
                    id="wd-discord-id"
                    type="text"
                    value={discordIdInput}
                    onChange={(e) => {
                      setDiscordIdInput(e.target.value)
                      setDiscordIdCheck(null)
                    }}
                    placeholder={c.step2DiscordIdPlaceholder}
                    className="flex-1 rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 font-mono text-xs text-white placeholder:text-gray-500 focus:border-emerald-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={!discordIdInput.trim() || step2Checking}
                    onClick={() => void runDiscordIdCheck()}
                    className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    {step2Checking ? c.checking : c.checkBtn}
                  </button>
                </div>
                {discordIdCheck && (
                  <p
                    className={`text-xs ${
                      discordIdCheck.qualified ? 'text-emerald-300' : 'text-amber-300'
                    }`}
                  >
                    {!discordIdCheck.valid
                      ? c.discordIdInvalid
                      : discordIdCheck.qualified
                        ? interpolateChecker(c.discordIdPass, { days: discordIdCheck.accountAgeDays })
                        : interpolateChecker(c.discordIdTooNew, {
                            days: discordIdCheck.accountAgeDays,
                            remaining: discordIdCheck.daysRemaining,
                          })}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* GitHub sub-panel */}
          {secondChoice === 'github' && (
            <div className="rounded-lg border border-gray-800 bg-gray-900/60 p-4 space-y-2.5">
              <div className="flex gap-2">
                <input
                  type="text"
                  aria-label={c.step2GithubChoice}
                  value={githubInput}
                  onChange={(e) => {
                    setGithubInput(e.target.value)
                    setGithubCheck(null)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void runGithubCheck()
                    }
                  }}
                  placeholder={c.step2GithubPlaceholder}
                  className="flex-1 rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white placeholder:text-gray-500 focus:border-emerald-500 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={!githubInput.trim() || step2Checking}
                  onClick={() => void runGithubCheck()}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {step2Checking ? c.checking : c.checkBtn}
                </button>
              </div>
              {githubCheck && (
                <p className={`text-xs ${githubCheck.qualified ? 'text-emerald-300' : 'text-amber-300'}`}>
                  {githubCheck.qualified
                    ? interpolateChecker(c.githubPass, {
                        value: githubCheck.normalized ?? githubInput.trim(),
                        days: githubCheck.accountAgeDays,
                      })
                    : githubCheck.reason === 'too_new'
                      ? interpolateChecker(c.githubTooNew, {
                          value: githubCheck.normalized ?? githubInput.trim(),
                          days: githubCheck.accountAgeDays,
                          remaining: githubCheck.daysRemaining,
                        })
                      : githubCheck.retryable
                        ? c.githubRetry
                        : c.githubNotFound}
                </p>
              )}
            </div>
          )}

          {/* Domain sub-panel */}
          {secondChoice === 'domain' && (
            <div className="rounded-lg border border-gray-800 bg-gray-900/60 p-4 space-y-2.5">
              <div className="flex gap-2">
                <input
                  type="text"
                  aria-label={c.step2DomainChoice}
                  value={domainInput}
                  onChange={(e) => {
                    setDomainInput(e.target.value)
                    setDomainCheck(null)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void runDomainCheck()
                    }
                  }}
                  placeholder={c.step2DomainPlaceholder}
                  className="flex-1 rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white placeholder:text-gray-500 focus:border-emerald-500 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={!domainInput.trim() || step2Checking}
                  onClick={() => void runDomainCheck()}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {step2Checking ? c.checking : c.checkBtn}
                </button>
              </div>
              {domainCheck && (
                <p className={`text-xs ${domainCheck.qualified ? 'text-emerald-300' : 'text-amber-300'}`}>
                  {domainCheck.qualified
                    ? interpolateChecker(c.domainPass, { value: domainCheck.registrableDomain ?? domainInput.trim() })
                    : domainCheck.reason === 'private_suffix'
                      ? c.domainPrivateSuffix
                      : c.domainInvalid}
                </p>
              )}
            </div>
          )}

          {/* Older Wallet sub-panel */}
          {secondChoice === 'older_wallet' && (
            <div className="rounded-lg border border-gray-800 bg-gray-900/60 p-4 space-y-2.5">
              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  aria-label={c.step2WalletChoice}
                  value={walletInput}
                  onChange={(e) => {
                    setWalletInput(e.target.value)
                    setWalletCheck(null)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void runWalletCheck()
                    }
                  }}
                  placeholder={c.step1WalletPlaceholder}
                  className="min-w-[200px] flex-1 rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-xs text-white placeholder:text-gray-500 focus:border-emerald-500 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={!walletInput.trim() || walletChecking}
                  onClick={() => void runWalletCheck()}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {walletChecking ? c.checking : c.step1CheckBtn}
                </button>
              </div>
              {walletCheck && (
                <p className={`text-xs ${walletCheck.qualifiesAsSecondProof ? 'text-emerald-300' : 'text-amber-300'}`}>
                  {!walletCheck.valid
                    ? c.step1InvalidWallet
                    : walletCheck.qualifiesAsSecondProof
                      ? interpolateChecker(c.step1WalletQualifiesBoth, {
                          wallet: shortAddr(walletCheck.normalized),
                          route: routeLabel(walletCheck.route),
                        })
                      : walletCheck.retryable
                        ? interpolateChecker(c.step1WalletRetry, { wallet: shortAddr(walletCheck.normalized) })
                        : interpolateChecker(c.step1WalletValidNeedsStep2, {
                            wallet: shortAddr(walletCheck.normalized),
                            amount,
                          })}
                </p>
              )}
            </div>
          )}

          {/* Only X notice */}
          {secondChoice === 'only_x' && (
            <div className="rounded-lg border border-amber-500/35 bg-amber-950/25 p-3.5 text-xs leading-relaxed text-amber-200">
              {c.step2OnlyXExplain}
            </div>
          )}

          <div className="flex items-center justify-between pt-2">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="rounded-lg border border-gray-700 bg-gray-900 px-3.5 py-2 text-xs font-medium text-gray-300 hover:border-gray-500 hover:text-white"
            >
              {c.backBtn}
            </button>
            <button
              type="button"
              onClick={() => setStep(3)}
              className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-gray-950 hover:bg-emerald-400"
            >
              {c.nextBtn}
            </button>
          </div>
        </div>
      )}

      {/* STEP 3: Personalized Result */}
      {step === 3 && (
        <div
          className={`rounded-xl border p-5 space-y-4 ${
            !step1Ready
              ? 'border-blue-500/40 bg-blue-950/20'
              : secondProofReady
                ? 'border-emerald-500/50 bg-emerald-950/25'
                : 'border-amber-500/40 bg-amber-950/20'
          }`}
        >
          <div>
            <h3 className="text-lg font-semibold text-white">
              {!step1Ready
                ? c.resultNeedWalletTitle
                : secondProofReady
                  ? interpolateChecker(c.resultEligibleTitle, { amount })
                  : c.resultAlmostTitle}
            </h3>
            <p className="mt-1 text-sm leading-relaxed text-gray-300">
              {!step1Ready
                ? interpolateChecker(c.resultNeedWalletBody, { amount })
                : secondProofReady
                  ? interpolateChecker(c.resultEligibleBody, { amount })
                  : c.resultAlmostBody}
            </p>
          </div>

          <div className="rounded-lg border border-gray-800 bg-gray-950/75 p-4 space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">
              {c.resultPlanHeading}
            </p>
            <ul className="space-y-2 text-xs text-gray-200">
              <li className="flex items-start gap-2">
                <span className="text-emerald-400">1.</span>
                <span>{c.planStepSignIn}</span>
              </li>
              <li className="flex items-start gap-2">
                <span className={step1Ready ? 'text-emerald-400' : 'text-amber-300'}>
                  {step1Ready ? '✓' : '2.'}
                </span>
                <span>{interpolateChecker(c.planStepWallet, { detail: walletDetail })}</span>
              </li>
              {!olderWalletAutoPass && (
                <li className="flex items-start gap-2">
                  <span className={secondProofReady ? 'text-emerald-400' : 'text-amber-300'}>
                    {secondProofReady ? '✓' : '3.'}
                  </span>
                  <span>{interpolateChecker(c.planStepSecondProof, { detail: secondProofDetail })}</span>
                </li>
              )}
              <li className="flex items-start gap-2">
                <span className="text-emerald-400">{olderWalletAutoPass ? '3.' : '4.'}</span>
                <span>{interpolateChecker(c.planStepPayout, { amount })}</span>
              </li>
            </ul>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="rounded-lg border border-gray-700 bg-gray-900 px-3.5 py-2 text-xs font-medium text-gray-300 hover:border-gray-500 hover:text-white"
            >
              {c.backBtn}
            </button>
            <a
              href="/proof/manage/"
              className="rounded-lg bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-gray-950 hover:bg-emerald-400"
            >
              {ctaStartLabel}
            </a>
          </div>
        </div>
      )}
    </section>
  )
}
