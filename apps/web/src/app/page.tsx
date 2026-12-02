'use client'
import { useAuth } from '@/lib/auth'
import { landingRoute } from '@/lib/landing-route'
import { ADVERTISE_PAGE } from '@/lib/site'
import { useRouter, useSearchParams } from 'next/navigation'
import { Suspense, useCallback, useEffect, useState } from 'react'
import { BeatBand } from './_landing/BeatBand'
import { Closing } from './_landing/Closing'
import { Doors } from './_landing/Doors'
import { EarlyAccessForm } from './_landing/EarlyAccessForm'
import { EarnBand } from './_landing/EarnBand'
import { Features } from './_landing/Features'
import { Footer } from './_landing/Footer'
import { Measurement } from './_landing/Measurement'
import { Nav } from './_landing/Nav'
import { TrustStrip } from './_landing/TrustStrip'
import { TryNowModal } from './_landing/TryNowModal'

/** Client-only redirect check: keeps root `/` statically indexable while forwarding signed-in hosts to `/scenes`. */
function LandingRedirect() {
  const { user, loading, scenePass } = useAuth()
  const router = useRouter()
  const search = useSearchParams().toString()
  const route = landingRoute({ search: search ? `?${search}` : '', loading, signedIn: !!user, scenePass: !!scenePass, trial: !!user?.trial })
  const go = typeof route === 'object' ? route.go : null

  useEffect(() => {
    if (go) router.replace(go)
  }, [go, router])

  return null
}

export default function LandingPage() {
  const router = useRouter()
  const [formOpen, setFormOpen] = useState(false)
  const [tryOpen, setTryOpen] = useState(false)

  const onAdvertise = useCallback(() => {
    if (ADVERTISE_PAGE) router.push(ADVERTISE_PAGE)
    else setFormOpen(true)
  }, [router])
  const closeForm = useCallback(() => setFormOpen(false), [])
  const openTry = useCallback(() => setTryOpen(true), [])
  const closeTry = useCallback(() => setTryOpen(false), [])

  return (
    <div className="min-h-screen bg-gray-950">
      <Suspense fallback={null}>
        <LandingRedirect />
      </Suspense>
      <Nav onAdvertise={onAdvertise} onTry={openTry} />
      <main>
        <Doors onAdvertise={onAdvertise} />
        <Features />
        <EarnBand />
        <BeatBand />
        <Measurement onAdvertise={onAdvertise} />
        <TrustStrip />
        <Closing onTry={openTry} />
      </main>
      <Footer onAdvertise={onAdvertise} />
      <EarlyAccessForm open={formOpen} onClose={closeForm} />
      <TryNowModal open={tryOpen} onClose={closeTry} />
    </div>
  )
}
