'use client'

import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  exportTrustBookJson,
  importTrustBookJson,
  loadPinnedIdentities,
  unpinIdentity,
  type PinnedIdentity,
} from '@/lib/proof'

export default function ProofLandingPage() {
  const router = useRouter()
  const [query, setQuery] = useState('')
  const [pinned, setPinned] = useState<PinnedIdentity[]>([])
  const [trustBookMsg, setTrustBookMsg] = useState<string | null>(null)

  useEffect(() => {
    setPinned(loadPinnedIdentities())
  }, [])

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
        setTrustBookMsg(`Imported Trust Book (${merged.length} pinned identities).`)
      })
      .catch((err) => {
        setTrustBookMsg(err instanceof Error ? err.message : 'Invalid Trust Book JSON file')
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
            <Link href="/trust/" className="hover:text-white">
              ← Virvi Trust
            </Link>
            <Link href="/" className="hover:text-white">
              Virvi Home
            </Link>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              href="/proof/verify/"
              className="rounded-lg border border-gray-700 bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800"
            >
              Verify a Proof
            </Link>
            <Link
              href="/proof/manage/"
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500"
            >
              Create or Manage Identity
            </Link>
          </div>
        </div>

        <header className="mt-8 rounded-2xl border border-gray-800 bg-gray-900/70 p-6 sm:p-10">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs font-semibold uppercase tracking-widest text-blue-400">
              Virvi Proof · Cryptographic Identity &amp; Continuity
            </p>
            <span className="rounded-full border border-emerald-700/80 bg-emerald-950/70 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
              Free for everyone
            </span>
          </div>
          <h1 className="mt-3 text-3xl font-bold tracking-tight text-white sm:text-4xl">
            Your identity. Your keys. Your proof.
          </h1>
          <p className="mt-4 max-w-2xl text-base leading-relaxed text-gray-300">
            Prove you control an established digital identity using passkeys or FIDO2 hardware keys — without relying on
            a single wallet, email address, social account, or centralized provider. Virvi Proof is completely free for
            everyone: no subscription, cryptocurrency wallet, or special hardware required.
          </p>

          <form onSubmit={handleLookup} className="mt-6 flex flex-col gap-3 sm:flex-row">
            <div className="flex-1">
              <label htmlFor="proof-lookup-input" className="sr-only">
                Look up a Virvi Proof handle or persistent Identity ID
              </label>
              <input
                id="proof-lookup-input"
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Enter a handle (e.g. unknower) or urn:virvi:identity:..."
                className="w-full rounded-lg border border-gray-700 bg-gray-950 px-4 py-2.5 text-sm text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg bg-white px-5 py-2.5 text-sm font-semibold text-gray-950 hover:bg-gray-200"
            >
              Look up identity
            </button>
          </form>
        </header>

        <section
          aria-labelledby="proof-explainer-heading"
          className="mt-8 rounded-2xl border border-gray-800 bg-gray-900/60 p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 id="proof-explainer-heading" className="text-lg font-semibold text-white">
                How Virvi Proof Works in 2 Minutes
              </h2>
              <p className="mt-0.5 text-xs text-gray-400">
                Persistent URNs, passkeys &amp; YubiKeys, SHA-384 hash-chained continuity, cross-platform bindings, and
                live proof challenges.
              </p>
            </div>
            <span className="rounded-full border border-cyan-800/80 bg-cyan-950/60 px-2.5 py-0.5 font-mono text-[11px] font-medium text-cyan-200">
              1:37 · HD Video
            </span>
          </div>
          <div className="mt-4 overflow-hidden rounded-xl border border-gray-800 bg-gray-950">
            <video
              controls
              playsInline
              preload="metadata"
              poster="/videos/virvi-proof-poster.webp"
              aria-label="Virvi Proof 2-minute explainer video"
              className="aspect-video w-full bg-gray-950"
            >
              <source src="/videos/virvi-proof-explainer.mp4" type="video/mp4" />
              <track
                kind="captions"
                src="/videos/virvi-proof-explainer.vtt"
                srcLang="en"
                label="English"
              />
              Your browser does not support embedded video.{' '}
              <a href="/videos/virvi-proof-explainer.mp4" className="text-blue-300 underline">
                Download the explainer MP4
              </a>
              .
            </video>
          </div>
        </section>

        <section className="mt-8 rounded-xl border border-gray-800 bg-gray-900/50 p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold text-white">Your Browser Trust Book ({pinned.length})</h2>
              <p className="mt-1 text-xs text-gray-400">
                Pin immutable identity URNs, SHA-384 genesis fingerprints, and known key sets locally so lookalike
                handles or unexpected key changes trigger an alert immediately.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {pinned.length > 0 && (
                <button
                  type="button"
                  onClick={handleExportTrustBook}
                  className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-700"
                >
                  Export Trust Book JSON
                </button>
              )}
              <label className="cursor-pointer rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 text-xs font-medium text-gray-300 hover:bg-gray-800">
                Import Trust Book JSON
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
              No identities pinned yet. Open any public Virvi Proof profile and click &ldquo;Pin Persistent ID&rdquo;.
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
                      Open profile
                    </Link>
                    <button
                      type="button"
                      onClick={() => setPinned(unpinIdentity(p.urn))}
                      className="text-xs text-gray-400 hover:text-red-400"
                    >
                      Unpin
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="mt-8 grid gap-4 sm:grid-cols-2">
          <div className="rounded-xl border border-gray-800 bg-gray-900/40 p-5">
            <h2 className="text-base font-semibold text-white">1. Persistent Identity</h2>
            <p className="mt-2 text-sm leading-relaxed text-gray-400">
              Every identity has an immutable <code className="text-blue-300">urn:virvi:identity:…</code> identifier and
              SHA-384 Genesis Fingerprint independent of handles, wallets, or social logins. Pseudonymous identities are
              fully supported.
            </p>
          </div>
          <div className="rounded-xl border border-gray-800 bg-gray-900/40 p-5">
            <h2 className="text-base font-semibold text-white">2. Replaceable Signing Keys</h2>
            <p className="mt-2 text-sm leading-relaxed text-gray-400">
              Enroll Face ID, Touch ID, Windows Hello, Android passkeys, or YubiKeys via WebAuthn/FIDO2. Virvi never
              receives your private keys and requires fresh biometric or PIN user verification for every sensitive
              operation.
            </p>
          </div>
          <div className="rounded-xl border border-gray-800 bg-gray-900/40 p-5">
            <h2 className="text-base font-semibold text-white">3. Hash-Chained Continuity</h2>
            <p className="mt-2 text-sm leading-relaxed text-gray-400">
              Every credential enrollment, rotation, and revocation appends a SHA-384 hash-chained security event backed
              by a cryptographic assertion, exportable as a public JSON key manifest.
            </p>
          </div>
          <div className="rounded-xl border border-gray-800 bg-gray-900/40 p-5">
            <h2 className="text-base font-semibold text-white">4. Post-Quantum Ready Architecture</h2>
            <p className="mt-2 text-sm leading-relaxed text-gray-400">
              Built with SHA-384 integrity digests, explicit algorithm allowlists, and crypto-agile key &amp; proof
              envelopes designed to support hybrid post-quantum signatures (ML-DSA-87) without breaking existing
              identities.
            </p>
          </div>
        </section>
      </div>
    </main>
  )
}
