import type { Metadata } from 'next'
import { TrustHubClient } from './TrustHubClient'

export const metadata: Metadata = {
  title: 'Virvi Trust — Cryptographic Identity, Reputation, Split Contracts & Verifiable Builds',
  description:
    'Everything that makes Virvi verifiable and lock-in-free: free Virvi Proof cryptographic identities, cross-world Dharma & Karma community reputation, immutable 0xSplits v2.2 revenue-sharing split contracts, reproducible builds, and customer-owned backups.',
}

export default function TrustHubPage() {
  return (
    <main className="min-h-screen bg-gray-950 px-4 py-12 text-gray-200 sm:px-6">
      <TrustHubClient />
    </main>
  )
}
