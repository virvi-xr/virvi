'use client'
import { useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { legacyLibraryRedirect } from '@/lib/library'
import { useI18n } from '@/lib/i18n/context'

/** Images & Video moved into the unified Library under My Library (LIV-261). */
export default function MediaMovedPage() {
  const { t } = useI18n()
  const router = useRouter()
  useEffect(() => {
    router.replace(legacyLibraryRedirect('media', window.location.search, window.location.hash))
  }, [router])
  return (
    <p className="p-6 text-sm text-gray-400">
      {t('rewards.movedToPrefix')} <Link href="/library?tab=mine" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">{t('rewards.myLibraryLink')}</Link>.
    </p>
  )
}
