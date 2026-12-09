'use client'
import { useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { legacyLibraryRedirect } from '@/lib/library'
import { useI18n } from '@/lib/i18n/context'

/** 3D Models moved into the unified Library (Catalog / My Library, LIV-261). Preserves `?id=`, `?view=`, `?kind=`, and `?pack=`. */
export default function AssetsMovedPage() {
  const { t } = useI18n()
  const router = useRouter()
  useEffect(() => {
    router.replace(legacyLibraryRedirect('assets', window.location.search, window.location.hash))
  }, [router])
  return (
    <p className="p-6 text-sm text-gray-400">
      {t('rewards.movedToPrefix')} <Link href="/library?tab=catalog" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">{t('rewards.libraryCatalogLink')}</Link>.
    </p>
  )
}
