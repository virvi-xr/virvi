import type { Metadata } from 'next'
import { Suspense } from 'react'
import { AdvertiseClient } from './AdvertiseClient'

export const metadata: Metadata = {
  title: 'Advertise with Virvi',
  description:
    'Launch self-serve image and video ad campaigns across live virtual worlds with transparent traffic-based CPMs, verified 4-level delivery reports, and card checkout.',
}

export default function AdvertisePage() {
  return (
    <main className="min-h-screen bg-gray-950 text-gray-100">
      <Suspense
        fallback={
          <div className="mx-auto max-w-6xl px-4 py-20 text-center text-sm text-gray-400">
            Loading Virvi Ad Network…
          </div>
        }
      >
        <AdvertiseClient />
      </Suspense>
    </main>
  )
}
