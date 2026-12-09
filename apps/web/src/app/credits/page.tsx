'use client'

import { useEffect, useState } from 'react'
import type { CatalogPack } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { licenseLabel } from '@/lib/catalog'
import { useI18n } from '@/lib/i18n/context'
import { safeHttpUrl } from '@/lib/safe-url'

/** Public credits for the open-source model catalog: every pack with models, its artists, license and source. */
export default function CreditsPage() {
  const { t, formatNumber } = useI18n()
  const api = useApi()
  const [packs, setPacks] = useState<CatalogPack[] | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    api.getCatalogPacks().then((d) => setPacks(d.packs), () => setFailed(true))
  }, [])

  return (
    <main className="mx-auto max-w-3xl px-4 py-10 space-y-6">
      <h1 className="text-3xl font-bold">{t('credits.title')}</h1>
      <p className="text-gray-400">
        {t('credits.subtitle')}
      </p>
      {failed && <p className="text-red-400">{t('credits.failed')}</p>}
      {!packs && !failed && <p className="text-gray-500">{t('common.loading')}</p>}
      {packs?.map((p) => {
        const sourceHref = safeHttpUrl(p.sourceUrl)
        return (
        <section key={p.id} className="rounded-xl border border-gray-800 bg-gray-900 p-4 space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-semibold">{p.name}</h2>
            <span className="text-xs text-gray-500">{t('credits.modelsCount', { count: formatNumber(p.modelCount) })} · {licenseLabel(p.license)}</span>
          </div>
          {sourceHref ? (
            <a href={sourceHref} target="_blank" rel="noopener noreferrer" className="text-sm text-blue-400 underline underline-offset-2 hover:text-blue-300 break-all">{p.sourceUrl}</a>
          ) : (
            <span className="text-sm text-gray-400 break-all">{p.sourceUrl}</span>
          )}
          {p.attribution.length > 120 ? (
            <pre className="whitespace-pre-wrap rounded-lg bg-gray-950 p-3 text-xs text-gray-400">{p.attribution}</pre>
          ) : (
            <p className="text-sm text-gray-400">{p.attribution}</p>
          )}
        </section>
        )
      })}
    </main>
  )
}
