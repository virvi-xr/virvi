import type { Metadata } from 'next'
import { ContinuityClient } from './ContinuityClient'

export const metadata: Metadata = {
  title: 'Service Continuity, Discontinuation & Migration Policy',
  description:
    'Clear notice targets, export and self-hosting migration procedures, retention and deletion rules, and independent offline recovery links for Virvi.',
}

// Keep in step with apps/docs/src/content/docs/continuity.md (LIV-253).
export default function ContinuityPage() {
  return (
    <main className="min-h-screen bg-gray-950 px-4 py-12 sm:px-6">
      <ContinuityClient />
    </main>
  )
}
