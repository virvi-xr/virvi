'use client'
import { useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { legacyLibraryRedirect } from '@/lib/library'

/** Images & Video moved into the unified Library under My Library (LIV-261). */
export default function MediaMovedPage() {
  const router = useRouter()
  useEffect(() => {
    router.replace(legacyLibraryRedirect('media', window.location.search, window.location.hash))
  }, [router])
  return (
    <p className="p-6 text-sm text-gray-400">
      Moved to <Link href="/library?tab=mine" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">My Library</Link>.
    </p>
  )
}
