'use client'

import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useI18n } from '@/lib/i18n/context'
import { LanguagePicker } from '@/components/LanguagePicker'
import {
  fetchPublicWelcomeDropStatus,
  interpolateWelcomeDrop,
  resolveWelcomeDropLocale,
  WELCOME_DROP_COPY,
  type PublicWelcomeDropStatus,
} from '@/lib/welcome-drop-copy'
import {
  exportTrustBookJson,
  importTrustBookJson,
  loadPinnedIdentities,
  unpinIdentity,
  type PinnedIdentity,
} from '@/lib/proof'

export default function ProofLandingPage() {
  const { t, locale } = useI18n()
  const router = useRouter()
  const [query, setQuery] = useState('')
  const [pinned, setPinned] = useState<PinnedIdentity[]>([])
  const [trustBookMsg, setTrustBookMsg] = useState<string | null>(null)
  const [dropStatus, setDropStatus] = useState<PublicWelcomeDropStatus | null>(null)

  useEffect(() => {
    setPinned(loadPinnedIdentities())
    void fetchPublicWelcomeDropStatus().then((s) => {
      if (s) setDropStatus(s)
    })
  }, [])

  const dropCopy = WELCOME_DROP_COPY[resolveWelcomeDropLocale(null, locale)]

  function handleExportTrustBook() {
    const blob = new Blob([exportTrustBookJson()], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'virvi-proof-trust-book.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  function handleImportTrustBook(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    file
      .text()
      .then((text) => {
        const merged = importTrustBookJson(text)
        setPinned(merged)
        setTrustBookMsg(t('proof.landing.trustBookImported', { count: merged.length }))
      })
      .catch((err) => {
        setTrustBookMsg(err instanceof Error ? err.message : t('proof.landing.trustBookInvalid'))
      })
  }

  function handleLookup(e: FormEvent) {
    e.preventDefault()
    const clean = query.trim()
    if (!clean) return
    const normalized = clean.startsWith('@') ? clean.slice(1) : clean
    router.push(`/proof/${encodeURIComponent(normalized)}/`)
  }

  return (
    <main className="min-h-screen bg-gray-950 px-4 py-12 text-gray-200 sm:px-6">
      <div className="mx-auto max-w-4xl">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-4 text-sm text-gray-400">
            <a href="/trust/" className="hover:text-white">
              {t('proof.nav.trustBack')}
            </a>
            <a href="/" className="hover:text-white">
              {t('proof.nav.home')}
            </a>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <LanguagePicker compact id="proof-landing-lang" />
            <a
              href="/proof/verify/"
              className="rounded-lg border border-gray-700 bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800"
            >
              {t('proof.nav.verify')}
            </a>
            <a
              href="/proof/manage/"
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500"
            >
              {t('proof.nav.createManage')}
            </a>
          </div>
        </div>

        <header className="mt-8 rounded-2xl border border-gray-800 bg-gray-900/70 p-6 sm:p-10">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs font-semibold uppercase tracking-widest text-blue-400">
              {t('proof.landing.eyebrow')}
            </p>
            <span className="rounded-full border border-emerald-700/80 bg-emerald-950/70 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
              {t('trust.badge.free')}
            </span>
          </div>
          <h1 className="mt-3 text-3xl font-bold tracking-tight text-white sm:text-4xl">
            {t('proof.landing.title')}
          </h1>
          <p className="mt-4 max-w-2xl text-base leading-relaxed text-gray-300">
            {t('proof.landing.body')}
          </p>

          <form onSubmit={handleLookup} className="mt-6 flex flex-col gap-3 sm:flex-row">
            <div className="flex-1">
              <label htmlFor="proof-lookup-input" className="sr-only">
                {t('proof.landing.lookupLabel')}
              </label>
              <input
                id="proof-lookup-input"
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('proof.landing.lookupPlaceholder')}
                className="w-full rounded-lg border border-gray-700 bg-gray-950 px-4 py-2.5 text-sm text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg bg-white px-5 py-2.5 text-sm font-semibold text-gray-950 hover:bg-gray-200"
            >
              {t('proof.landing.lookupSubmit')}
            </button>
          </form>
        </header>

        {dropStatus?.enabled && (
          <section
            aria-label={dropCopy.badge}
            className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-emerald-500/40 bg-emerald-950/30 p-5"
          >
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-emerald-300">
                  {dropCopy.badge}
                </span>
                <span className="rounded-full border border-gray-700 bg-gray-900/70 px-2.5 py-0.5 text-[11px] font-medium text-gray-200">
                  {interpolateWelcomeDrop(
                    (dropStatus.slotsRemaining ?? 0) > 0 ? dropCopy.spotsLeft : dropCopy.spotsFull,
                    {
                      amount: dropStatus.amountMana ?? 100,
                      max: dropStatus.maxClaims ?? 50,
                      remaining: dropStatus.slotsRemaining ?? 0,
                    },
                  )}
                </span>
              </div>
              <h2 className="text-base font-semibold text-white">
                {interpolateWelcomeDrop(dropCopy.promoBannerTitle, {
                  amount: dropStatus.amountMana ?? 100,
                  max: dropStatus.maxClaims ?? 50,
                })}
              </h2>
              <p className="text-xs text-gray-300">
                {interpolateWelcomeDrop(dropCopy.promoBannerBody, {
                  amount: dropStatus.amountMana ?? 100,
                  max: dropStatus.maxClaims ?? 50,
                })}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href="/proof/welcome-drop/"
                className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-gray-950 hover:bg-emerald-400"
              >
                {dropCopy.ctaViewDetails}
              </a>
              <a
                href="/proof/manage/"
                className="rounded-lg border border-emerald-500/40 bg-gray-900/80 px-4 py-2 text-xs font-semibold text-emerald-200 hover:bg-gray-800"
              >
                {dropCopy.ctaStart}
              </a>
            </div>
          </section>
        )}

        <section
          aria-labelledby="proof-explainer-heading"
          className="mt-8 rounded-2xl border border-gray-800 bg-gray-900/60 p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 id="proof-explainer-heading" className="text-lg font-semibold text-white">
                {t('proof.landing.videoTitle')}
              </h2>
              <p className="mt-0.5 text-xs text-gray-400">
                {t('proof.landing.videoSubtitle')}
              </p>
            </div>
            <span className="rounded-full border border-cyan-800/80 bg-cyan-950/60 px-2.5 py-0.5 font-mono text-[11px] font-medium text-cyan-200">
              {t('proof.landing.videoBadge')}
            </span>
          </div>
          <div className="mt-4 overflow-hidden rounded-xl border border-gray-800 bg-gray-950">
            <video
              controls
              playsInline
              preload="metadata"
              poster="/videos/virvi-proof-poster.webp"
              aria-label={t('proof.landing.videoAria')}
              className="aspect-video w-full bg-gray-950"
            >
              <source src="/videos/virvi-proof-explainer.mp4" type="video/mp4" />
              <track
                kind="captions"
                src="/videos/virvi-proof-explainer.vtt"
                srcLang="en"
                label="English"
              />
              {t('proof.landing.videoFallback')}{' '}
              <a href="/videos/virvi-proof-explainer.mp4" className="text-blue-300 underline">
                {t('proof.landing.videoDownload')}
              </a>
              .
            </video>
          </div>
        </section>

        <section className="mt-8 rounded-xl border border-gray-800 bg-gray-900/50 p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold text-white">{t('proof.landing.trustBookTitle', { count: pinned.length })}</h2>
              <p className="mt-1 text-xs text-gray-400">
                {t('proof.landing.trustBookBody')}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {pinned.length > 0 && (
                <button
                  type="button"
                  onClick={handleExportTrustBook}
                  className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-700"
                >
                  {t('proof.landing.trustBookExport')}
                </button>
              )}
              <label className="cursor-pointer rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 text-xs font-medium text-gray-300 hover:bg-gray-800">
                {t('proof.landing.trustBookImport')}
                <input
                  type="file"
                  accept=".json,application/json"
                  onChange={handleImportTrustBook}
                  className="hidden"
                />
              </label>
            </div>
          </div>
          {trustBookMsg && <p className="mt-2 text-xs text-blue-300">{trustBookMsg}</p>}
          {pinned.length === 0 ? (
            <p className="mt-4 text-xs text-gray-500">
              {t('proof.landing.trustBookEmpty')}
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-gray-800">
              {pinned.map((p) => (
                <li key={p.urn} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <Link
                      href={`/proof/${encodeURIComponent(p.urn)}/`}
                      className="font-semibold text-white hover:text-blue-400"
                    >
                      {p.displayName}{' '}
                      <span className="font-normal text-gray-400">@{p.handle}</span>
                    </Link>
                    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs text-gray-400">
                      <span>{p.urn}</span>
                      <span className="text-blue-300">{p.shortGenesisFingerprint}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <Link
                      href={`/proof/${encodeURIComponent(p.urn)}/`}
                      className="text-sm font-medium text-blue-400 hover:text-blue-300"
                    >
                      {t('proof.landing.openProfile')}
                    </Link>
                    <button
                      type="button"
                      onClick={() => setPinned(unpinIdentity(p.urn))}
                      className="text-xs text-gray-400 hover:text-red-400"
                    >
                      {t('proof.landing.unpin')}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="mt-8 grid gap-4 sm:grid-cols-2">
          <div className="rounded-xl border border-gray-800 bg-gray-900/40 p-5">
            <h2 className="text-base font-semibold text-white">{t('proof.landing.p1.title')}</h2>
            <p className="mt-2 text-sm leading-relaxed text-gray-400">{t('proof.landing.p1.body')}</p>
          </div>
          <div className="rounded-xl border border-gray-800 bg-gray-900/40 p-5">
            <h2 className="text-base font-semibold text-white">{t('proof.landing.p2.title')}</h2>
            <p className="mt-2 text-sm leading-relaxed text-gray-400">{t('proof.landing.p2.body')}</p>
          </div>
          <div className="rounded-xl border border-gray-800 bg-gray-900/40 p-5">
            <h2 className="text-base font-semibold text-white">{t('proof.landing.p3.title')}</h2>
            <p className="mt-2 text-sm leading-relaxed text-gray-400">{t('proof.landing.p3.body')}</p>
          </div>
          <div className="rounded-xl border border-gray-800 bg-gray-900/40 p-5">
            <h2 className="text-base font-semibold text-white">{t('proof.landing.p4.title')}</h2>
            <p className="mt-2 text-sm leading-relaxed text-gray-400">{t('proof.landing.p4.body')}</p>
          </div>
        </section>
      </div>
    </main>
  )
}
