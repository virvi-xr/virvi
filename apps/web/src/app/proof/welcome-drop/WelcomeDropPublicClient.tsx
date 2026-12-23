'use client'

import { useEffect, useState } from 'react'
import { LOCALE_LIST, type VirviLocale } from '@virvixr/shared'
import { useI18n } from '@/lib/i18n/context'
import { LanguagePicker, LocaleFlag } from '@/components/LanguagePicker'
import {
  fetchPublicWelcomeDropStatus,
  interpolateWelcomeDrop,
  resolveWelcomeDropLocale,
  WELCOME_DROP_COPY,
  type PublicWelcomeDropStatus,
} from '@/lib/welcome-drop-copy'
import { WelcomeDropEligibilityChecker } from './WelcomeDropEligibilityChecker'

const CONTRACT_SOURCE_URL =
  'https://github.com/virvi-xr/virvi/blob/main/contracts/src/VirviProofWelcomeDrop.sol'

export function WelcomeDropPublicClient() {
  const { locale, setLocale } = useI18n()
  const [status, setStatus] = useState<PublicWelcomeDropStatus | null>(null)
  const [urlLangApplied, setUrlLangApplied] = useState(false)

  // Allow direct shareable language links like /proof/welcome-drop/?lang=es or ?lang=ja
  useEffect(() => {
    if (urlLangApplied || typeof window === 'undefined') return
    setUrlLangApplied(true)
    const langParam = new URLSearchParams(window.location.search).get('lang')
    if (langParam) {
      const resolved = resolveWelcomeDropLocale(langParam, locale)
      if (resolved !== locale) {
        void setLocale(resolved).catch(() => {})
      }
    }
  }, [locale, setLocale, urlLangApplied])

  useEffect(() => {
    let active = true
    const load = () => {
      void fetchPublicWelcomeDropStatus().then((next) => {
        if (active && next) setStatus(next)
      })
    }
    load()
    const timer = setInterval(load, 60_000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [])

  const activeLocale: VirviLocale = resolveWelcomeDropLocale(null, locale)
  const c = WELCOME_DROP_COPY[activeLocale]

  const amount = status?.amountMana ?? 100
  const max = status?.maxClaims ?? 50
  const remaining = status?.slotsRemaining ?? max
  const claimed = status?.slotsClaimed ?? Math.max(0, max - remaining)
  const fillPct = max > 0 ? Math.min(100, Math.round((claimed / max) * 100)) : 0
  const vars = { amount, max, remaining }

  const contractUrl =
    status?.contractAddress && status?.explorerBaseUrl
      ? `${status.explorerBaseUrl}/address/${status.contractAddress}`
      : null

  const statusPill = !status
    ? { label: c.liveBadge, cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300' }
    : !status.enabled
      ? { label: c.closedBadge, cls: 'border-gray-700 bg-gray-800 text-gray-300' }
      : status.paused
        ? { label: c.pausedBadge, cls: 'border-amber-500/40 bg-amber-500/15 text-amber-200' }
        : remaining <= 0
          ? { label: interpolateWelcomeDrop(c.fullBadge, vars), cls: 'border-gray-700 bg-gray-800 text-gray-300' }
          : { label: c.liveBadge, cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300' }

  const switchLang = (code: VirviLocale) => {
    void setLocale(code).catch(() => {})
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href)
      url.searchParams.set('lang', code)
      window.history.replaceState({}, '', url.toString())
    }
  }

  return (
    <main className="min-h-screen bg-gray-950 px-4 py-10 text-gray-200 sm:px-6">
      <div className="mx-auto max-w-4xl space-y-8">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-4 text-sm text-gray-400">
            <a href="/proof/" className="hover:text-white">
              {c.backToProof}
            </a>
            <a href="/" className="hover:text-white">
              {c.backToHome}
            </a>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <LanguagePicker compact id="welcome-drop-lang" />
            <a
              href="/proof/manage/"
              className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-gray-950 hover:bg-emerald-400"
            >
              {c.ctaStart}
            </a>
          </div>
        </div>

        {/* Quick 9-language bar for international visitors */}
        <nav aria-label="Language" className="flex flex-wrap items-center gap-1.5">
          {LOCALE_LIST.map((item) => {
            const active = item.code === activeLocale
            return (
              <button
                key={item.code}
                type="button"
                onClick={() => switchLang(item.code)}
                aria-pressed={active}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors ${
                  active
                    ? 'border-emerald-500/60 bg-emerald-500/15 font-semibold text-emerald-200'
                    : 'border-gray-800 bg-gray-900/70 text-gray-400 hover:border-gray-700 hover:text-white'
                }`}
              >
                <LocaleFlag locale={item.code} />
                <span>{item.nativeName}</span>
              </button>
            )
          })}
        </nav>

        {/* Hero */}
        <header className="rounded-2xl border border-emerald-500/35 bg-gradient-to-b from-emerald-950/35 to-gray-900/80 p-6 sm:p-10">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-3 py-0.5 text-xs font-semibold uppercase tracking-wide text-emerald-300">
              {c.badge}
            </span>
            <span className={`rounded-full border px-3 py-0.5 text-xs font-medium ${statusPill.cls}`}>
              {statusPill.label}
            </span>
          </div>

          <h1 className="mt-4 text-3xl font-bold tracking-tight text-white sm:text-4xl">
            {interpolateWelcomeDrop(c.title, vars)}
          </h1>
          <p className="mt-3 max-w-2xl text-base leading-relaxed text-gray-300">
            {interpolateWelcomeDrop(c.subtitle, vars)}
          </p>

          {/* Live pool progress */}
          {status?.enabled && (
            <div className="mt-6 rounded-xl border border-gray-800 bg-gray-950/70 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="font-semibold text-white">
                  {remaining > 0
                    ? interpolateWelcomeDrop(c.spotsLeft, vars)
                    : interpolateWelcomeDrop(c.spotsFull, vars)}
                </span>
                <span className="font-mono text-xs text-emerald-300">
                  {claimed} / {max}
                </span>
              </div>
              <div
                role="progressbar"
                aria-valuenow={claimed}
                aria-valuemin={0}
                aria-valuemax={max}
                aria-label={interpolateWelcomeDrop(c.spotsLeft, vars)}
                className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-gray-800"
              >
                <div
                  className="h-full rounded-full bg-emerald-400 transition-all"
                  style={{ width: `${fillPct}%` }}
                />
              </div>
            </div>
          )}

          {/* Key facts */}
          <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-gray-800 bg-gray-950/60 p-4">
              <p className="text-xs text-gray-400">{c.statRewardLabel}</p>
              <p className="mt-1 text-lg font-semibold text-white">{amount} MANA</p>
            </div>
            <div className="rounded-xl border border-gray-800 bg-gray-950/60 p-4">
              <p className="text-xs text-gray-400">{c.statNetworkLabel}</p>
              <p className="mt-1 text-lg font-semibold text-white">{c.statNetworkValue}</p>
            </div>
            <div className="rounded-xl border border-gray-800 bg-gray-950/60 p-4">
              <p className="text-xs text-gray-400">{c.statPayoutLabel}</p>
              <p className="mt-1 text-lg font-semibold text-emerald-300">{c.statPayoutValue}</p>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <a
              href="/proof/manage/"
              className="rounded-lg bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-gray-950 hover:bg-emerald-400"
            >
              {c.ctaStart}
            </a>
            {contractUrl && (
              <a
                href={contractUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-lg border border-gray-700 bg-gray-900 px-4 py-2.5 text-sm font-medium text-gray-200 hover:border-gray-500 hover:text-white"
              >
                {c.ctaViewContract}
              </a>
            )}
            <a
              href={CONTRACT_SOURCE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-lg border border-gray-800 bg-gray-950 px-4 py-2.5 text-sm font-medium text-gray-300 hover:border-gray-600 hover:text-white"
            >
              {c.ctaOpenSource}
            </a>
          </div>
        </header>

        {/* Interactive Step-by-Step Eligibility Check */}
        <WelcomeDropEligibilityChecker
          locale={activeLocale}
          status={status}
          ctaStartLabel={c.ctaStart}
        />

        {/* Eligibility requirements */}
        <section aria-labelledby="elig-heading" className="space-y-4">
          <div>
            <h2 id="elig-heading" className="text-2xl font-semibold text-white">
              {c.eligHeading}
            </h2>
            <p className="mt-1 text-sm text-gray-400">{c.eligIntro}</p>
          </div>

          {/* Step 1: Wallet */}
          <div className="rounded-xl border border-gray-800 bg-gray-900/60 p-5">
            <span className="rounded-full border border-blue-500/40 bg-blue-500/15 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-blue-300">
              {c.req1Badge}
            </span>
            <h3 className="mt-2 text-lg font-semibold text-white">{c.req1Title}</h3>
            <p className="mt-1 text-sm leading-relaxed text-gray-300">
              {interpolateWelcomeDrop(c.req1Body, vars)}
            </p>
          </div>

          {/* Step 2: Second proof options */}
          <div className="rounded-xl border border-gray-800 bg-gray-900/60 p-5 space-y-4">
            <div>
              <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-emerald-300">
                {c.req2Badge}
              </span>
              <h3 className="mt-2 text-lg font-semibold text-white">{c.req2Title}</h3>
              <p className="mt-1 text-sm text-gray-400">{c.req2Intro}</p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-gray-800 bg-gray-950/70 p-4">
                <h4 className="font-semibold text-white">{c.optGithubTitle}</h4>
                <p className="mt-1 text-xs leading-relaxed text-gray-400">{c.optGithubBody}</p>
              </div>
              <div className="rounded-lg border border-gray-800 bg-gray-950/70 p-4">
                <h4 className="font-semibold text-white">{c.optDiscordTitle}</h4>
                <p className="mt-1 text-xs leading-relaxed text-gray-400">{c.optDiscordBody}</p>
              </div>
              <div className="rounded-lg border border-gray-800 bg-gray-950/70 p-4">
                <h4 className="font-semibold text-white">{c.optDomainTitle}</h4>
                <p className="mt-1 text-xs leading-relaxed text-gray-400">{c.optDomainBody}</p>
              </div>
              {(status?.olderWalletEnabled ?? true) && (
                <div className="rounded-lg border border-gray-800 bg-gray-950/70 p-4">
                  <h4 className="font-semibold text-white">{c.optWalletTitle}</h4>
                  <p className="mt-1 text-xs leading-relaxed text-gray-400">{c.optWalletBody}</p>
                </div>
              )}
            </div>
          </div>

          {/* Rules / anti-sybil notes */}
          <div className="rounded-xl border border-amber-500/25 bg-amber-950/15 p-5">
            <h3 className="text-sm font-semibold text-amber-200">{c.rulesHeading}</h3>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-xs leading-relaxed text-amber-100/85">
              <li>{c.ruleNoX}</li>
              <li>{c.ruleOnePerId}</li>
              <li>{interpolateWelcomeDrop(c.ruleFirstCome, vars)}</li>
              <li>{c.ruleNoGas}</li>
            </ul>
          </div>
        </section>

        {/* Step-by-step How to join */}
        <section aria-labelledby="how-heading" className="space-y-4">
          <h2 id="how-heading" className="text-2xl font-semibold text-white">
            {c.howHeading}
          </h2>
          <ol className="grid gap-4 sm:grid-cols-2">
            {[
              { n: 1, title: c.howStep1Title, body: c.howStep1Body },
              { n: 2, title: c.howStep2Title, body: c.howStep2Body },
              { n: 3, title: c.howStep3Title, body: c.howStep3Body },
              {
                n: 4,
                title: interpolateWelcomeDrop(c.howStep4Title, vars),
                body: interpolateWelcomeDrop(c.howStep4Body, vars),
              },
            ].map((step) => (
              <li
                key={step.n}
                className="rounded-xl border border-gray-800 bg-gray-900/50 p-5"
              >
                <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-emerald-500/20 text-xs font-bold text-emerald-300">
                  {step.n}
                </span>
                <h3 className="mt-3 text-base font-semibold text-white">{step.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-gray-400">{step.body}</p>
              </li>
            ))}
          </ol>

          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-gray-800 bg-gray-900/70 p-5">
            <p className="text-xs text-gray-400">{c.shareNote}</p>
            <a
              href="/proof/manage/"
              className="shrink-0 rounded-lg bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-gray-950 hover:bg-emerald-400"
            >
              {c.ctaStart}
            </a>
          </div>
        </section>
      </div>
    </main>
  )
}
