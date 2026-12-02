'use client'
import { useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { legacyDropsRedirect } from '@/lib/rewards'

/** Legacy `/giveaways` route (IA-5 / LIV-264): forwards to `/rewards?tab=drops` while keeping `?id=` and hash. */
export default function GiveawaysRedirectPage() {
  const router = useRouter()
  useEffect(() => {
    router.replace(legacyDropsRedirect(window.location.search, window.location.hash))
  }, [router])
  return (
    <p className="text-sm text-gray-400">
      Giveaways are now Drops under <Link href="/rewards?tab=drops" className="text-blue-300 underline">Rewards</Link>.
    </p>
  )
}
