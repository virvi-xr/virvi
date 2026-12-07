'use client'
// Dashboard Virvi City showcase & booking workspace (IA-6 / LIV-265).
import { Suspense, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { formatSlotRange, parseCityQuery, type MyVenueBooking } from '@/lib/virvi-city'
import { CityList } from '@/components/cities/CityList'
import { RentableVenuesShowcase } from '@/components/cities/RentableVenuesShowcase'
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
  const { token, user } = useAuth()
  const api = useApi()
  const searchParams = useSearchParams()
  const { showcaseName, venueId } = parseCityQuery(searchParams)
  const [bookings, setBookings] = useState<MyVenueBooking[] | null>(null)
  const [cancelError, setCancelError] = useState<string | null>(null)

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
      setCancelError(err?.body?.error || err?.message || "Couldn't cancel that booking.")
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-10">
      <PageHeader
        crumbs={['Workspace', 'Virvi City']}
        title="Cities"
        subtitle="Multi-platform worlds run by Virvi — tour live spaces or book a venue slot without buying land."
        actions={
          <a
            href="/cities/"
            className="inline-flex items-center gap-1 rounded-md border border-gray-700 px-3 py-1.5 text-xs text-gray-200 hover:border-gray-500 hover:text-white"
          >
            Public Cities page <ArrowUpRightIcon size={13} />
          </a>
        }
      />

      {showcaseName && (
        <div role="status" className="rounded-lg border border-accent/35 bg-accent/10 px-4 py-3 text-sm text-gray-100">
          Ready to showcase <strong className="text-white">{showcaseName}</strong> without owning land — pick a rentable Virvi City space below to reserve your slot and launch a linked Event.
        </div>
      )}

      <RentableVenuesShowcase
        mode="dashboard"
        initialVenueId={venueId}
        showcaseName={showcaseName}
        onBooked={loadBookings}
      />

      {/* Active & upcoming bookings */}
      {!user?.trial && (
        <section aria-label="My venue bookings" className="space-y-3">
          <h2 className="text-lg font-semibold text-white">Your Upcoming Bookings</h2>
          {cancelError && <p role="alert" className="text-sm text-red-400">{cancelError}</p>}
          {bookings === null ? (
            <Skeleton rows={1} className="h-16" />
          ) : bookings.length === 0 ? (
            <p className="rounded-lg border border-gray-800 bg-gray-900/60 px-4 py-3 text-sm text-gray-400">
              No active venue bookings yet. Reserve any space above to get time-bounded host access and preset controls.
            </p>
          ) : (
            <ul className="divide-y divide-gray-800 rounded-lg border border-gray-800 bg-gray-900">
              {bookings.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-sm font-medium text-white">{b.title}</p>
                      <Badge tone={b.status === 'live' ? 'success' : 'info'}>{b.status}</Badge>
                      <Badge tone="neutral">{b.role}</Badge>
                    </div>
                    <p className="mt-0.5 text-xs text-gray-400">
                      {b.venue?.name ? `${b.venue.name} · ` : ''}
                      {formatSlotRange(b.startsAt, b.endsAt, b.venue?.timezone)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {b.venue?.sceneId && (
                      <Link
                        href={`/scenes?id=${encodeURIComponent(b.venue.sceneId)}`}
                        className="rounded-md bg-gray-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-700"
                      >
                        Open Space
                      </Link>
                    )}
                    {b.role === 'host' && (
                      <ConfirmAction
                        prompt="Cancel this booking? Host access and its preset will end immediately."
                        confirmLabel="Cancel booking"
                        onConfirm={() => cancel(b.id)}
                        className="rounded-md bg-red-900/30 px-3 py-1.5 text-xs text-red-300 hover:bg-red-900/50"
                      >
                        Cancel
                      </ConfirmAction>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section aria-label="Worlds you can visit" className="space-y-3">
        <h2 className="text-lg font-semibold text-white">Explore Live Worlds</h2>
        <CityList />
      </section>
    </div>
  )
}
