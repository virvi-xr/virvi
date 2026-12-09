'use client'
import Link from 'next/link'
import { ShieldIcon } from '@/components/icons'
import { useI18n } from '@/lib/i18n/context'

const REPO = 'https://github.com/virvi-xr/virvi'

export function TrustHubClient() {
  const { t } = useI18n()
  return (
    <div className="mx-auto max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/" className="text-sm text-gray-400 hover:text-white">
          {t('common.backToVirvi')}
        </Link>
        <div className="flex flex-wrap items-center gap-4 text-sm text-gray-400">
          <Link href="/proof/" className="hover:text-white">Virvi Proof</Link>
          <Link href="/trust/reputation/" className="hover:text-white">{t('trust.nav.reputation')}</Link>
          <Link href="/contracts/" className="hover:text-white">{t('trust.nav.splitContracts')}</Link>
          <Link href="/transparency/" className="hover:text-white">{t('landing.transparency')}</Link>
          <Link href="/continuity/" className="hover:text-white">{t('landing.continuity')}</Link>
          <Link href="/status/" className="hover:text-white">{t('landing.status')}</Link>
        </div>
      </div>

      {/* Hero */}
      <header className="mt-8 rounded-2xl border border-gray-800 bg-gray-900/60 p-6 sm:p-8">
        <p className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-accent">
          <ShieldIcon size={15} /> Virvi Trust
        </p>
        <h1 className="mt-3 text-3xl font-bold tracking-tight text-white sm:text-4xl">
          {t('trust.hero.title')}
        </h1>
        <p className="mt-3 max-w-3xl text-sm leading-relaxed text-gray-300 sm:text-base">
          {t('trust.hero.body')}
        </p>
      </header>

      {/* Trust Pillars */}
      <section aria-labelledby="trust-pillars-heading" className="mt-8">
        <h2 id="trust-pillars-heading" className="sr-only">
          {t('trust.pillarsSr')}
        </h2>
        <div className="grid gap-5 md:grid-cols-2">
          {/* 1. Virvi Proof */}
          <article className="flex flex-col justify-between rounded-2xl border border-blue-900/60 bg-gray-900/70 p-6">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-lg font-semibold text-white">Virvi Proof</h3>
                <div className="flex items-center gap-2">
                  <span className="rounded-full border border-emerald-800 bg-emerald-950/70 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                    {t('trust.badge.live')}
                  </span>
                  <span className="rounded-full border border-blue-800 bg-blue-950/70 px-2.5 py-0.5 text-[11px] font-medium text-blue-200">
                    {t('trust.badge.free')}
                  </span>
                </div>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-gray-300">{t('trust.proof.body')}</p>
              <ul className="mt-4 space-y-1.5 text-xs text-gray-400">
                <li>{t('trust.proof.b1')}</li>
                <li>{t('trust.proof.b2')}</li>
                <li>{t('trust.proof.b3')}</li>
              </ul>
            </div>
            <div className="mt-6 flex flex-wrap gap-2.5">
              <Link href="/proof/" className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500">
                {t('trust.proof.ctaExplore')}
              </Link>
              <Link href="/proof/manage/" className="rounded-lg border border-gray-700 bg-gray-800 px-3.5 py-2 text-xs font-semibold text-gray-200 hover:bg-gray-700 hover:text-white">
                {t('trust.proof.ctaManage')}
              </Link>
              <Link href="/proof/verify/" className="rounded-lg border border-gray-800 px-3.5 py-2 text-xs font-medium text-gray-300 hover:border-gray-700 hover:text-white">
                {t('trust.proof.ctaVerify')}
              </Link>
            </div>
          </article>

          {/* 2. Community Reputation */}
          <article className="flex flex-col justify-between rounded-2xl border border-emerald-900/60 bg-gray-900/70 p-6">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-lg font-semibold text-white">{t('trust.rep.title')}</h3>
                <div className="flex items-center gap-2">
                  <span className="rounded-full border border-emerald-800 bg-emerald-950/70 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                    {t('trust.badge.live')}
                  </span>
                  <span className="rounded-full border border-purple-800 bg-purple-950/70 px-2.5 py-0.5 text-[11px] font-medium text-purple-200">
                    {t('trust.badge.crossWorld')}
                  </span>
                </div>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-gray-300">{t('trust.rep.body')}</p>
              <ul className="mt-4 space-y-1.5 text-xs text-gray-400">
                <li>{t('trust.rep.b1')}</li>
                <li>{t('trust.rep.b2')}</li>
                <li>{t('trust.rep.b3')}</li>
              </ul>
            </div>
            <div className="mt-6 flex flex-wrap gap-2.5">
              <Link href="/trust/reputation/" className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500">
                {t('trust.rep.cta')}
              </Link>
            </div>
          </article>

          {/* 3. Split Contracts */}
          <article className="flex flex-col justify-between rounded-2xl border border-indigo-900/60 bg-gray-900/70 p-6">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-lg font-semibold text-white">{t('trust.splits.title')}</h3>
                <div className="flex items-center gap-2">
                  <span className="rounded-full border border-emerald-800 bg-emerald-950/70 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                    {t('trust.badge.live')}
                  </span>
                  <span className="rounded-full border border-indigo-800 bg-indigo-950/70 px-2.5 py-0.5 text-[11px] font-medium text-indigo-200">
                    {t('trust.badge.zeroCut')}
                  </span>
                </div>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-gray-300">{t('trust.splits.body')}</p>
              <ul className="mt-4 space-y-1.5 text-xs text-gray-400">
                <li>{t('trust.splits.b1')}</li>
                <li>{t('trust.splits.b2')}</li>
                <li>{t('trust.splits.b3')}</li>
              </ul>
            </div>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <Link href="/contracts/" className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500">
                {t('trust.splits.cta')}
              </Link>
              <a href={REPO} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-300 underline underline-offset-2 hover:text-white">
                {t('trust.splits.inspect')}
              </a>
            </div>
          </article>

          {/* 4. Build Transparency */}
          <article className="flex flex-col justify-between rounded-2xl border border-gray-800 bg-gray-900/60 p-6">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-lg font-semibold text-white">{t('trust.builds.title')}</h3>
                <span className="rounded-full border border-emerald-800 bg-emerald-950/70 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                  {t('trust.badge.live')}
                </span>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-gray-300">{t('trust.builds.body')}</p>
            </div>
            <div className="mt-6 flex flex-wrap gap-2.5">
              <Link href="/transparency/" className="rounded-lg border border-gray-700 bg-gray-800 px-4 py-2 text-xs font-semibold text-white hover:bg-gray-700">
                {t('trust.builds.cta')}
              </Link>
            </div>
          </article>

          {/* 5. Continuity */}
          <article className="flex flex-col justify-between rounded-2xl border border-gray-800 bg-gray-900/60 p-6">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-lg font-semibold text-white">{t('trust.continuity.title')}</h3>
                <span className="rounded-full border border-emerald-800 bg-emerald-950/70 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                  {t('trust.badge.live')}
                </span>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-gray-300">{t('trust.continuity.body')}</p>
            </div>
            <div className="mt-6 flex flex-wrap gap-2.5">
              <Link href="/continuity/" className="rounded-lg border border-gray-700 bg-gray-800 px-4 py-2 text-xs font-semibold text-white hover:bg-gray-700">
                {t('trust.continuity.cta')}
              </Link>
            </div>
          </article>
        </div>
      </section>

      {/* Footer links */}
      <footer className="mt-10 flex flex-wrap items-center justify-between gap-4 border-t border-gray-800 pt-6 text-xs text-gray-400">
        <p>{t('trust.footer.copy')}</p>
        <div className="flex flex-wrap gap-4">
          <Link href="/status/" className="hover:text-white">{t('trust.footer.systemStatus')}</Link>
          <Link href="/privacy/" className="hover:text-white">{t('landing.privacy')}</Link>
          <Link href="/terms/" className="hover:text-white">{t('landing.terms')}</Link>
          <Link href="/about/" className="hover:text-white">{t('landing.about')}</Link>
        </div>
      </footer>
    </div>
  )
}
