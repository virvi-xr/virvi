'use client'
import { useI18n } from '@/lib/i18n/context'

export function AppSignedInClient() {
  const { t } = useI18n()
  return (
    <main className="mx-auto flex min-h-screen max-w-md items-center px-4">
      <div className="w-full rounded-xl border border-gray-800 bg-gray-900 p-6 text-center">
        <h1 className="mb-2 text-lg font-semibold text-gray-100">{t('appSignedIn.title')}</h1>
        <p className="text-sm text-gray-300">{t('appSignedIn.body')}</p>
      </div>
    </main>
  )
}
