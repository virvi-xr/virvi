import type { Metadata } from 'next'
import Link from 'next/link'
import { ShieldIcon } from '@/components/icons'

export const metadata: Metadata = {
  title: 'Virvi Trust — Cryptographic Identity, Reputation, Split Contracts & Verifiable Builds',
  description:
    'Everything that makes Virvi verifiable and lock-in-free: free Virvi Proof cryptographic identities, cross-world Dharma & Karma community reputation, upcoming immutable split contracts, reproducible builds, and customer-owned backups.',
}

const REPO = 'https://github.com/virvi-xr/virvi'

export default function TrustHubPage() {
  return (
    <main className="min-h-screen bg-gray-950 px-4 py-12 text-gray-200 sm:px-6">
      <div className="mx-auto max-w-5xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link href="/" className="text-sm text-gray-400 hover:text-white">
            ← Back to Virvi
          </Link>
          <div className="flex flex-wrap items-center gap-4 text-sm text-gray-400">
            <Link href="/proof/" className="hover:text-white">
              Virvi Proof
            </Link>
            <Link href="/trust/reputation/" className="hover:text-white">
              Reputation
            </Link>
            <Link href="/transparency/" className="hover:text-white">
              Transparency
            </Link>
            <Link href="/continuity/" className="hover:text-white">
              Continuity
            </Link>
            <Link href="/status/" className="hover:text-white">
              Status
            </Link>
          </div>
        </div>

        {/* Hero */}
        <header className="mt-8 rounded-2xl border border-gray-800 bg-gray-900/60 p-6 sm:p-8">
          <p className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-accent">
            <ShieldIcon size={15} /> Virvi Trust
          </p>
          <h1 className="mt-3 text-3xl font-bold tracking-tight text-white sm:text-4xl">
            Verifiable identity, transparent splits, and zero lock-in
          </h1>
          <p className="mt-3 max-w-3xl text-sm leading-relaxed text-gray-300 sm:text-base">
            Trust shouldn&apos;t rely on taking any platform&apos;s word for it. Virvi gives creators, collaborators,
            and communities open, cryptographically verifiable tools to prove who they are, split earnings fairly,
            verify what code is running, and keep full control of their data.
          </p>
        </header>

        {/* Four Trust Pillars */}
        <section aria-labelledby="trust-pillars-heading" className="mt-8">
          <h2 id="trust-pillars-heading" className="sr-only">
            Virvi Trust capabilities
          </h2>
          <div className="grid gap-5 md:grid-cols-2">
            {/* 1. Virvi Proof */}
            <article className="flex flex-col justify-between rounded-2xl border border-blue-900/60 bg-gray-900/70 p-6">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-lg font-semibold text-white">Virvi Proof</h3>
                  <div className="flex items-center gap-2">
                    <span className="rounded-full border border-emerald-800 bg-emerald-950/70 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                      Live
                    </span>
                    <span className="rounded-full border border-blue-800 bg-blue-950/70 px-2.5 py-0.5 text-[11px] font-medium text-blue-200">
                      Free for everyone
                    </span>
                  </div>
                </div>
                <p className="mt-3 text-sm leading-relaxed text-gray-300">
                  Platform-independent cryptographic identity anchored to your own passkeys and hardware security keys
                  (YubiKey, Touch ID, Face ID). Prove you&apos;re really you in live DMs, bind wallets, domains, GitHub,
                  Discord, and X, publish signed compromised-account alerts, and verify proofs 100% offline.
                </p>
                <ul className="mt-4 space-y-1.5 text-xs text-gray-400">
                  <li>• Append-only SHA-384 continuity log &amp; downloadable public key manifest</li>
                  <li>• Live 256-bit challenge-response proofs (no account needed to verify)</li>
                  <li>• Domain-independent Offline Recovery Kit &amp; 48-hour recovery hold</li>
                </ul>
              </div>
              <div className="mt-6 flex flex-wrap gap-2.5">
                <Link
                  href="/proof/"
                  className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
                >
                  Explore Virvi Proof →
                </Link>
                <Link
                  href="/proof/manage/"
                  className="rounded-lg border border-gray-700 bg-gray-800 px-3.5 py-2 text-xs font-semibold text-gray-200 hover:bg-gray-700 hover:text-white"
                >
                  Manage Your Identity
                </Link>
                <Link
                  href="/proof/verify/"
                  className="rounded-lg border border-gray-800 px-3.5 py-2 text-xs font-medium text-gray-300 hover:border-gray-700 hover:text-white"
                >
                  Verify a Proof
                </Link>
              </div>
            </article>

            {/* 2. Community Reputation (Dharma & Karma) */}
            <article className="flex flex-col justify-between rounded-2xl border border-emerald-900/60 bg-gray-900/70 p-6">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-lg font-semibold text-white">Community Reputation (Dharma &amp; Karma)</h3>
                  <div className="flex items-center gap-2">
                    <span className="rounded-full border border-emerald-800 bg-emerald-950/70 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                      Live
                    </span>
                    <span className="rounded-full border border-purple-800 bg-purple-950/70 px-2.5 py-0.5 text-[11px] font-medium text-purple-200">
                      Cross-World &amp; AR
                    </span>
                  </div>
                </div>
                <p className="mt-3 text-sm leading-relaxed text-gray-300">
                  A portable, peer-earned trust score tied to Virvi Proof identities across Decentraland, Hyperfy, and
                  AR. Earn <strong className="text-white">Dharma</strong> (giving budget) by hosting verified events in
                  deployed Spaces, deploying worlds, attending with BEATs, or securing your identity — then spend it to
                  recognize others with <strong className="text-white">Karma</strong>.
                </p>
                <ul className="mt-4 space-y-1.5 text-xs text-gray-400">
                  <li>• Dharma can never be spent on yourself; Karma gently decays and recycles 50% back to Dharma</li>
                  <li>• Anti-collusion pairwise diminishing returns (100% → 75% → 50% → 25% over 30 days)</li>
                  <li>• Public ledger with category tags, unique endorser counts &amp; verified contribution proofs</li>
                </ul>
              </div>
              <div className="mt-6 flex flex-wrap gap-2.5">
                <Link
                  href="/trust/reputation/"
                  className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  Open Reputation &amp; Leaderboard →
                </Link>
              </div>
            </article>

            {/* 3. Revenue-Sharing & Split Contracts */}
            <article className="flex flex-col justify-between rounded-2xl border border-gray-800 bg-gray-900/60 p-6">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-lg font-semibold text-white">Revenue-Sharing &amp; Split Contracts</h3>
                  <span className="rounded-full border border-amber-800/80 bg-amber-950/60 px-2.5 py-0.5 text-[11px] font-medium text-amber-200">
                    Coming soon
                  </span>
                </div>
                <p className="mt-3 text-sm leading-relaxed text-gray-300">
                  Deploy immutable on-chain split and waterfall contracts so collaborators, wearable designers, and
                  sponsors get paid automatically without anyone holding the money by hand. Built on audited split
                  protocols (Polygon &amp; Base) with no admin keys and zero Virvi cut of proceeds.
                </p>
                <ul className="mt-4 space-y-1.5 text-xs text-gray-400">
                  <li>• Beneficiary Splits — fixed percentage payouts for wearable sales, collabs &amp; tips</li>
                  <li>• Pay-Back-Then-Split Waterfalls — recoup upfront production costs, then split profits</li>
                  <li>• Anyone can trigger distribution; immutable recipients once deployed</li>
                </ul>
              </div>
              <div className="mt-6 flex flex-wrap items-center gap-3 text-xs">
                <span className="rounded-lg border border-gray-800 bg-gray-950/80 px-3.5 py-2 text-gray-400">
                  In development for Polygon &amp; Base
                </span>
                <a
                  href={REPO}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-300 underline underline-offset-2 hover:text-white"
                >
                  Follow open-source progress on GitHub
                </a>
              </div>
            </article>

            {/* 3. Build Transparency */}
            <article className="flex flex-col justify-between rounded-2xl border border-gray-800 bg-gray-900/60 p-6">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-lg font-semibold text-white">Verifiable Builds &amp; Transparency</h3>
                  <span className="rounded-full border border-emerald-800 bg-emerald-950/70 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                    Live
                  </span>
                </div>
                <p className="mt-3 text-sm leading-relaxed text-gray-300">
                  Every production deployment of <code className="rounded bg-gray-800 px-1.5 py-0.5 font-mono text-xs text-blue-300">virvi.io</code>{' '}
                  is built reproducibly from a public GitHub commit with signed build provenance attestations. Verify
                  the live server matches the public source yourself — or hand the verification script to an AI agent.
                </p>
              </div>
              <div className="mt-6 flex flex-wrap gap-2.5">
                <Link
                  href="/transparency/"
                  className="rounded-lg border border-gray-700 bg-gray-800 px-4 py-2 text-xs font-semibold text-white hover:bg-gray-700"
                >
                  Verify live builds →
                </Link>
              </div>
            </article>

            {/* 4. Continuity & Offline Recovery */}
            <article className="flex flex-col justify-between rounded-2xl border border-gray-800 bg-gray-900/60 p-6">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-lg font-semibold text-white">Continuity &amp; Exit Independence</h3>
                  <span className="rounded-full border border-emerald-800 bg-emerald-950/70 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                    Live
                  </span>
                </div>
                <p className="mt-3 text-sm leading-relaxed text-gray-300">
                  Stream daily backups straight into your own S3, Cloudflare R2, or Backblaze B2 bucket, export your
                  entire account with SHA-256 checksums, restore offline with open-source{' '}
                  <code className="rounded bg-gray-800 px-1.5 py-0.5 font-mono text-xs text-blue-300">virvi-recover</code>,
                  or self-host Virvi under GPL-3.0.
                </p>
              </div>
              <div className="mt-6 flex flex-wrap gap-2.5">
                <Link
                  href="/continuity/"
                  className="rounded-lg border border-gray-700 bg-gray-800 px-4 py-2 text-xs font-semibold text-white hover:bg-gray-700"
                >
                  Read continuity &amp; exit policy →
                </Link>
              </div>
            </article>
          </div>
        </section>

        {/* Footer links */}
        <footer className="mt-10 flex flex-wrap items-center justify-between gap-4 border-t border-gray-800 pt-6 text-xs text-gray-400">
          <p>Virvi Trust · Built by Livication LLC · Open-source under GPL-3.0</p>
          <div className="flex flex-wrap gap-4">
            <Link href="/status/" className="hover:text-white">
              System Status
            </Link>
            <Link href="/privacy/" className="hover:text-white">
              Privacy
            </Link>
            <Link href="/terms/" className="hover:text-white">
              Terms
            </Link>
            <Link href="/about/" className="hover:text-white">
              About
            </Link>
          </div>
        </footer>
      </div>
    </main>
  )
}
