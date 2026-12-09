import type { Metadata } from 'next'
import DmcaClient from '@/components/dmca/DmcaClient'

export const metadata: Metadata = {
  title: 'IP & DMCA Policy',
  description: 'How to submit a DMCA copyright takedown notice or counter-notice on Virvi, and our repeat-infringer policy.',
}

export default function DmcaPage() {
  return (
    <main className="min-h-screen bg-gray-950 px-4 py-12 sm:px-6">
      <DmcaClient />
    </main>
  )
}
