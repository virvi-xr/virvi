'use client'
import { CityList } from '@/components/cities/CityList'
import { RentableVenuesShowcase } from '@/components/cities/RentableVenuesShowcase'

/** virvi.io/cities's content: the Cities Virvi runs and their rentable multi-platform venues. */
export function CitiesSections() {
  return (
    <div className="mx-auto max-w-6xl space-y-14 px-4 pb-16 pt-14 sm:px-6 sm:pt-20">
      <section>
        <p className="text-sm font-medium uppercase tracking-[0.2em] text-accent">Virvi Cities</p>
        <h1 className="mt-3 max-w-3xl text-4xl font-semibold tracking-tight text-white sm:text-5xl">Cities you can visit</h1>
        <p className="mt-6 max-w-2xl text-lg leading-relaxed text-gray-300">Worlds run by Virvi, with apartments, stores and venues to look around — or book for your own showcase.</p>
        <div className="mt-10"><CityList /></div>
      </section>

      <RentableVenuesShowcase mode="public" />
    </div>
  )
}
