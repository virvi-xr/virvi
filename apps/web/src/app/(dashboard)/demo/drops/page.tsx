'use client'
import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import { DemoApiProvider } from '@/components/DemoApi'
import { DropsSection } from '@/components/rewards/DropsSection'
import { Skeleton } from '@/components/ui'

/** The Drops page over a sample set-up; changes stay in this browser. */
export default function DemoDropsPage() {
  return (
    <DemoApiProvider>
      <Suspense fallback={<Skeleton />}>
        <DemoDropsContent />
      </Suspense>
    </DemoApiProvider>
  )
}

function DemoDropsContent() {
  const selectedId = useSearchParams().get('id')
  return (
    <div className="mx-auto max-w-7xl">
      <DropsSection selectedId={selectedId} standalone />
    </div>
  )
}
