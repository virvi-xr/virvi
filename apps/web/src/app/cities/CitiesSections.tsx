'use client'
import { CityList } from '@/components/cities/CityList'
import { CityBuildingsShowcase } from '@/components/cities/CityBuildingsShowcase'
import { RentableVenuesShowcase } from '@/components/cities/RentableVenuesShowcase'
import { useI18n } from '@/lib/i18n/context'

/** virvi.io/cities's content: the Cities Virvi runs and their rentable multi-platform venues. */
export function CitiesSections() {
  const { t } = useI18n()
  return (
    <div className="mx-auto max-w-6xl space-y-14 px-4 pb-16 pt-14 sm:px-6 sm:pt-20">
      <section>
        <p className="text-sm font-medium uppercase tracking-[0.2em] text-accent">{t('cities.eyebrow')}</p>
        <h1 className="mt-3 max-w-3xl text-4xl font-semibold tracking-tight text-white sm:text-5xl">{t('cities.title')}</h1>
        <p className="mt-6 max-w-2xl text-lg leading-relaxed text-gray-300">{t('cities.lead')}</p>
        <div className="mt-10"><CityList /></div>
      </section>

      <RentableVenuesShowcase mode="public" />
      <CityBuildingsShowcase mode="public" />
    </div>
  )
}
