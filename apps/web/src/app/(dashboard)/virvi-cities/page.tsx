'use client'
// Dashboard Virvi City showcase & booking workspace (IA-6 / LIV-265).
import { roleKey } from '@/lib/venue-crew'
import { bookingPresetHref } from '@/lib/booking-preset'
import { venueErrorText } from '@/lib/venue-errors'
import { Suspense, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { bookingStatusKey, formatSlotRange, parseCityQuery, type MyVenueBooking } from '@/lib/virvi-city'
import { CityList } from '@/components/cities/CityList'
import { CityBuildingsShowcase } from '@/components/cities/CityBuildingsShowcase'
import { RentableVenuesShowcase } from '@/components/cities/RentableVenuesShowcase'
import { BookingPresetEditor } from '@/components/cities/BookingPresetEditor'
import { BookingCrewPanel } from '@/components/cities/BookingCrewPanel'
import { ArrowUpRightIcon } from '@/components/icons'
import { Badge, ConfirmAction, PageHeader, Skeleton } from '@/components/ui'

export default function VirviCitiesPage() {
  return (
    <Suspense fallback={<Skeleton />}>
      <VirviCitiesContent />
    </Suspense>
  )
}

function VirviCitiesContent() {
  const bookingId = useSearchParams().get('booking')?.trim()
  const { user } = useAuth()
  if (bookingId) return <BookingPresetEditor key={`${user?.id}:${bookingId}`} bookingId={bookingId} />
  return <CitiesDashboard />
}

function CitiesDashboard() {
  const { t } = useI18n()
  const { token, user } = useAuth()
  const api = useApi()
  const searchParams = useSearchParams()
  const { showcaseName, venueId } = parseCityQuery(searchParams)
  const [bookings, setBookings] = useState<MyVenueBooking[] | null>(null)
  const [cancelError, setCancelError] = useState<string | null>(null)
  const [crewOpenFor, setCrewOpenFor] = useState<string | null>(null)

  const loadBookings = useCallback(() => {
    if (!token || user?.trial) {
      setBookings([])
      return
    }
    api.getMyVenueBookings()
      .then((d) => setBookings(d.bookings ?? []))
      .catch(() => setBookings([]))
  }, [api, token, user?.trial])

  useEffect(() => {
    loadBookings()
  }, [loadBookings])

  const cancel = async (bookingId: string) => {
    setCancelError(null)
    try {
      await api.cancelVenueBooking(bookingId)
      loadBookings()
    } catch (err: any) {
      setCancelError(venueErrorText(err, t, 'virviCities.cancelError'))
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-10">
      <PageHeader
        crumbs={[t('dash.crumb.workspace'), t('dash.crumb.virviCity')]}
        title={t('virviCities.title')}
        subtitle={t('virviCities.subtitle')}
        actions={
          <a
            href="/cities/"
            className="inline-flex items-center gap-1 rounded-md border border-gray-700 px-3 py-1.5 text-xs text-gray-200 hover:border-gray-500 hover:text-white"
          >
            {t('virviCities.publicLink')} <ArrowUpRightIcon size={13} />
          </a>
        }
      />

      {showcaseName && (
        <div role="status" className="rounded-lg border border-accent/35 bg-accent/10 px-4 py-3 text-sm text-gray-100">
          {t('virviCities.showcaseBannerBefore')}
          <strong className="text-white">{showcaseName}</strong>
          {t('virviCities.showcaseBannerAfter')}
        </div>
      )}

      <RentableVenuesShowcase
        mode="dashboard"
        initialVenueId={venueId}
        showcaseName={showcaseName}
        onBooked={loadBookings}
      />

      <CityBuildingsShowcase mode="dashboard" />

      {/* Active & upcoming bookings */}
      {!user?.trial && (
        <section id="bookings" aria-label={t('virviCities.bookingsAria')} className="space-y-3">
          <h2 className="text-lg font-semibold text-white">{t('virviCities.bookingsTitle')}</h2>
          {cancelError && <p role="alert" className="text-sm text-red-400">{cancelError}</p>}
          {bookings === null ? (
            <Skeleton rows={1} className="h-16" />
          ) : bookings.length === 0 ? (
            <p className="rounded-lg border border-gray-800 bg-gray-900/60 px-4 py-3 text-sm text-gray-400">
              {t('virviCities.bookingsEmpty')}
            </p>
          ) : (
            <ul className="divide-y divide-gray-800 rounded-lg border border-gray-800 bg-gray-900">
              {bookings.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-sm font-medium text-white">{b.title}</p>
                      <Badge tone={b.status === 'live' ? 'success' : 'info'}>{bookingStatusKey(b.status) ? t(bookingStatusKey(b.status)!) : b.status}</Badge>
                      <Badge tone="neutral">{roleKey(b.role) ? t(roleKey(b.role)!) : b.role}</Badge>
                    </div>
                    <p className="mt-0.5 text-xs text-gray-400">
                      {b.venue?.name ? `${b.venue.name} · ` : ''}
                      {formatSlotRange(b.startsAt, b.endsAt, b.venue?.timezone)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {b.scopes.includes('screens') && (
                      <Link
                        href={bookingPresetHref(b.id)}
                        className="rounded-md bg-brand-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-700"
                      >
                        {t('bookingPreset.edit')}
                      </Link>
                    )}
                    {b.venue?.sceneId && (
                      <Link
                        href={`/scenes?id=${encodeURIComponent(b.venue.sceneId)}`}
                        className="rounded-md bg-gray-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-700"
                      >
                        {t('virviCities.openSpace')}
                      </Link>
                    )}
                    {b.scopes.includes('crew') && (
                      <button
                        type="button"
                        aria-expanded={crewOpenFor === b.id}
                        onClick={() => setCrewOpenFor(crewOpenFor === b.id ? null : b.id)}
                        className="rounded-md bg-gray-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-700"
                      >
                        {crewOpenFor === b.id ? t('crew.hide') : t('crew.manage')}
                      </button>
                    )}
                    {b.role === 'host' && (
                      <ConfirmAction
                        prompt={t('virviCities.cancelPrompt')}
                        confirmLabel={t('virviCities.cancelConfirm')}
                        onConfirm={() => cancel(b.id)}
                        className="rounded-md bg-red-900/30 px-3 py-1.5 text-xs text-red-300 hover:bg-red-900/50"
                      >
                        {t('streaming.cancel')}
                      </ConfirmAction>
                    )}
                  </div>
                  {crewOpenFor === b.id && (
                    <BookingCrewPanel bookingId={b.id} caller={{ grantId: b.grantId ?? null, role: b.role, scopes: b.scopes }} />
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section aria-label={t('virviCities.worldsAria')} className="space-y-3">
        <h2 className="text-lg font-semibold text-white">{t('virviCities.worldsTitle')}</h2>
        <CityList />
      </section>
    </div>
  )
}
