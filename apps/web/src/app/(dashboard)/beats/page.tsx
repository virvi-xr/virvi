'use client'
import { useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { legacyBeatsRedirect } from '@/lib/rewards'

/**
 * Legacy `/beats` dashboard route (IA-5 / LIV-264):
 * Signed-out visitors are handled by `beatsExplainerFor` in `(dashboard)/layout.tsx`.
 * Signed-in hosts forward cleanly to `/rewards?tab=beats` while preserving `?id=`, `?payment=`, and `?tab=hosting|collected`.
 */
export default function BeatsRedirectPage() {
  const router = useRouter()
  useEffect(() => {
    router.replace(legacyBeatsRedirect(window.location.search, window.location.hash))
  }, [router])
  return (
    <p className="text-sm text-gray-400">
      BEATs have moved to <Link href="/rewards?tab=beats" className="text-blue-300 underline">Rewards</Link>.
    </p>
  )
}
