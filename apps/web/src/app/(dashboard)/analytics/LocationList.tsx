'use client'
import Link from 'next/link'
import type { AnalyticsLocation } from '@/lib/analytics/types'
import { dashboardHref } from '@/lib/analytics/view'
import { Badge, PageHeader } from '@/components/ui'
import { countLabel } from '@/lib/format'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

const KIND_KEY: Record<AnalyticsLocation['kind'], MessageKey> = {
  parcels: 'analytics.kindParcels',
  world: 'analytics.kindWorld',
  preview: 'analytics.kindPreview',
  hyperfy: 'analytics.kindHyperfy',
  ar: 'analytics.kindAr',
}

export const formatDay = (iso: string, locale?: string) => new Date(iso).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' })

/** "Data from <since> to <until>" for an ended tenure; null while the tenure is current. */
export function tenureLabel(
  l: Pick<AnalyticsLocation, 'since' | 'until'>,
  t?: (key: MessageKey, params?: Record<string, string | number>) => string,
  locale?: string,
): string | null {
  if (!l.until) return null
  const until = formatDay(l.until, locale)
  if (l.since) {
    const since = formatDay(l.since, locale)
    return t ? t('analytics.tenureRange', { since, until }) : `Data from ${since} to ${until}`
  }
  return t ? t('analytics.tenureUntil', { until }) : `Data to ${until}`
}

export function LocationList({ locations, note }: { locations: AnalyticsLocation[]; note?: string }) {
  const { t, locale } = useI18n()
  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader crumbs={[t('library.crumbWorkspace'), t('analytics.title')]} title={t('analytics.title')} count={countLabel(locations.length)} subtitle={t('analytics.subtitle')} />
      {note && (
        <p className="mb-4 rounded-lg border border-gray-800 bg-gray-900 px-4 py-3 text-sm text-gray-300" role="status">{note}</p>
      )}
      {locations.length === 0 ? (
        <div className="rounded-lg border border-gray-800 bg-gray-900 p-6 text-sm text-gray-400">
          {t('analytics.emptyLocationsPrefix')} <code className="rounded bg-gray-800 px-1 py-0.5 text-gray-200">virvi-dcl</code>{' '}
          {t('analytics.emptyLocationsSuffix')}
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {locations.map((l) => {
            const tenure = tenureLabel(l, t, locale)
            return (
              <li key={l.id} className="min-w-0">
                <Link
                  href={dashboardHref(l.id)}
                  className="block h-full rounded-lg border border-gray-800 bg-gray-900 p-4 transition-colors hover:border-gray-700 focus-visible:border-blue-400 focus-visible:outline-none"
                >
                  <div className="flex items-start justify-between gap-3">
                    <h2 className="min-w-0 truncate font-semibold text-white">{l.title || l.locationKey}</h2>
                    <Badge>{KIND_KEY[l.kind] ? t(KIND_KEY[l.kind]) : l.kind}</Badge>
                  </div>
                  <p className="mt-1 truncate text-sm text-gray-400">{l.locationKey}</p>
                  {tenure && <p className="mt-2 text-xs text-gray-500">{tenure}</p>}
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
