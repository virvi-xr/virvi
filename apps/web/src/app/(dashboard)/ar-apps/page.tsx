'use client'
// The dashboard's AR tab: the Virvi apps, and the way into each scene's AR spaces (set up on the scene's own page).
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { PageHeader } from '@/components/ui'
import { ArAppCards } from '@/components/ar/ArAppCards'

type SceneRow = { id: string; name: string }

export default function ArAppsPage() {
  const { token } = useAuth()
  const { t } = useI18n()
  const api = useApi()
  const [scenes, setScenes] = useState<SceneRow[] | null>(null)

  useEffect(() => {
    if (!token) return
    let cancelled = false
    api.getScenes()
      .then((r) => { if (!cancelled) setScenes((r.scenes ?? []).map((s: any) => ({ id: String(s.id), name: s.name || t('arApps.untitledScene') }))) })
      .catch(() => { if (!cancelled) setScenes([]) })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  return (
    <div className="max-w-5xl">
      <PageHeader crumbs={[t('eventsPage.crumbWorkspace'), { label: t('arApps.crumbSpaces'), href: '/scenes' }, t('arApps.crumbTitle')]} title={t('arApps.title')} subtitle={t('arApps.subtitle')} />

      <section aria-labelledby="ar-apps">
        <h2 id="ar-apps" className="mb-3 text-lg font-semibold">{t('arApps.appsHeading')}</h2>
        <ArAppCards />
        <p className="mt-3 text-sm text-gray-400"><a href="/ar/" className="underline underline-offset-2 hover:text-white">{t('arApps.arPageLink')}</a>{t('arApps.arPageMore')}</p>
      </section>

      <section aria-labelledby="ar-setup" className="mt-10">
        <h2 id="ar-setup" className="mb-1 text-lg font-semibold">{t('arApps.setupHeading')}</h2>
        <p className="mb-3 text-sm text-gray-400">{t('arApps.setupDesc')}</p>
        {scenes === null ? (
          <p className="text-sm text-gray-500">{t('arApps.loadingScenes')}</p>
        ) : scenes.length === 0 ? (
          <p className="text-sm text-gray-400">{t('arApps.noScenesBefore')}<Link href="/scenes" className="text-blue-300 underline">{t('arApps.makeOne')}</Link>{t('arApps.noScenesAfter')}</p>
        ) : (
          <ul className="divide-y divide-gray-800 rounded-lg border border-gray-800">
            {scenes.map((s) => (
              <li key={s.id}>
                <Link href={`/scenes?id=${encodeURIComponent(s.id)}`} className="flex items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-white/[0.03]">
                  <span className="min-w-0 truncate text-gray-200">{s.name}</span>
                  <span className="shrink-0 text-gray-500">{t('arApps.arSpacesArrow')}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-4 text-sm text-gray-400">
          {t('arApps.headsetsBefore')}<Link href="/settings" className="text-blue-300 underline">{t('arApps.settingsLink')}</Link>{t('arApps.headsetsAfter')}
        </p>
      </section>
    </div>
  )
}
