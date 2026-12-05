'use client'
import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ADVERTISE_PAGE } from '@/lib/site'
import { fetchDownloadsInfo, type DownloadsInfo } from '@/lib/downloads'
import { EarlyAccessForm } from '../_landing/EarlyAccessForm'
import { Footer } from '../_landing/Footer'
import { Nav } from '../_landing/Nav'
import { TryNowModal } from '../_landing/TryNowModal'
import { DownloadsSections } from './DownloadsSections'

/** virvi.io/downloads, in the landing page's header and footer. Versions come from the server once the page loads. */
export function DownloadsLanding() {
  const router = useRouter()
  const [info, setInfo] = useState<DownloadsInfo | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [tryOpen, setTryOpen] = useState(false)
  const onAdvertise = useCallback(() => {
    if (ADVERTISE_PAGE) router.push(ADVERTISE_PAGE)
    else setFormOpen(true)
  }, [router])

  useEffect(() => { void fetchDownloadsInfo().then(setInfo) }, [])

  return (
    <div className="min-h-screen overflow-x-hidden bg-gray-950">
      <Nav onAdvertise={onAdvertise} onTry={() => setTryOpen(true)} />
      <main>
        <DownloadsSections info={info} />
      </main>
      <Footer onAdvertise={onAdvertise} />
      <EarlyAccessForm open={formOpen} onClose={() => setFormOpen(false)} />
      <TryNowModal open={tryOpen} onClose={() => setTryOpen(false)} />
    </div>
  )
}
