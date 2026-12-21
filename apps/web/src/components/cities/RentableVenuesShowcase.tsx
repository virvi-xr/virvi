'use client'
import { bookingPresetHref } from '@/lib/booking-preset'
import { venueErrorText } from '@/lib/venue-errors'
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useApi } from '@/lib/api'
import { API_URL } from '@/lib/config'
import { eventLiveHref, eventOverviewHref } from '@/lib/command-center'
import {
  defaultBookingWindow,
  formatSlotRange,
  validateBookingWindow,
  venuePageHref,
  type PublicVenue,
  type SceneLivePlace,
  type ScenePlaceKind,
} from '@/lib/virvi-city'
import { useI18n } from '@/lib/i18n/context'
import { ArrowUpRightIcon, CalendarIcon, CheckIcon } from '@/components/icons'
import { Badge, Skeleton } from '@/components/ui'
import { ReportContentButton } from '@/components/ReportContentButton'

const INPUT = 'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/**
 * Live multi-platform rentable venue showcase backed by `/api/public/venues` and
 * `/api/venues/:venueId/book` (IA-6 / LIV-265).
 *  - `mode="public"` (on `/cities`): shows live venues, platforms, upcoming availability, and "Book this space" -> the venue's own page, `/venues/<link name>/`.
 *  - `mode="dashboard"` (on `/virvi-cities`): adds inline timezone-aware booking flow with Design Studio showcase prefill.
 */
export function RentableVenuesShowcase({
  mode,
  initialVenueId = '',
  showcaseName = '',
  onBooked,
}: {
  mode: 'public' | 'dashboard'
  initialVenueId?: string
  showcaseName?: string
  onBooked?: () => void
}) {
  const { t } = useI18n()
  const api = useApi()
  const [venues, setVenues] = useState<PublicVenue[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [bookingVenueId, setBookingVenueId] = useState<string>(initialVenueId)

  // Booking form state
  const [title, setTitle] = useState(() => (showcaseName ? t('cities.showcaseDefaultTitle', { name: showcaseName }) : ''))
  const [description, setDescription] = useState(() =>
    showcaseName ? t('cities.showcaseDefaultDesc', { name: showcaseName }) : '',
  )
  const [startsAt, setStartsAt] = useState('')
  const [endsAt, setEndsAt] = useState('')
  // The event's time zone. The start and end fields are always read in the browser's own zone (`zone`), and say so.
  const [timezone, setTimezone] = useState(browserTimeZone)
  const [zone] = useState(browserTimeZone)
  const [createEvent, setCreateEvent] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState<{
    venueName: string
    bookingId: string | null
    bookingTitle: string
    startsAt: string
    endsAt: string
    eventId: string | null
  } | null>(null)

  const placeLabel = (kind: ScenePlaceKind): string => {
    switch (kind) {
      case 'dcl_world': return t('cities.placeDclWorld')
      case 'dcl_parcels': return t('cities.placeDclParcels')
      case 'hyperfy': return t('cities.placeHyperfy')
      case 'ar': return t('cities.placeAr')
    }
  }

  // `fresh` skips the browser's one-minute copy of the list, so a booking just made shows as reserved
  const loadVenues = useCallback(async (fresh = false) => {
    setError(null)
    try {
      const res = await fetch(`${API_URL}/api/public/venues`, fresh ? { cache: 'reload' } : undefined)
      if (!res.ok) throw new Error('Failed to load venues')
      const data = await res.json()
      const list: PublicVenue[] = data.venues ?? []
      setVenues(list)
      if (mode === 'dashboard') {
        const picked =
          (initialVenueId && list.find((v) => v.id === initialVenueId)) ||
          (showcaseName && list[0]) ||
          null
        if (picked) {
          setBookingVenueId(picked.id)
          const win = defaultBookingWindow(new Date(), picked.rules.minHours)
          setStartsAt((prev) => prev || win.startsAt)
          setEndsAt((prev) => prev || win.endsAt)
        }
      }
    } catch {
      setError(t('cities.loadError'))
      setVenues([])
    }
  }, [initialVenueId, mode, showcaseName, t])

  useEffect(() => {
    void loadVenues()
  }, [loadVenues])

  const openBooking = (venue: PublicVenue) => {
    setBookingVenueId(venue.id)
    setConfirmed(null)
    setFormError(null)
    const win = defaultBookingWindow(new Date(), venue.rules.minHours)
    setStartsAt(win.startsAt)
    setEndsAt(win.endsAt)
    if (!title && showcaseName) setTitle(t('cities.showcaseDefaultTitle', { name: showcaseName }))
  }

  const activeVenue = venues?.find((v) => v.id === bookingVenueId) ?? null

  const submitBooking = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!activeVenue || submitting) return
    setFormError(null)
    const startIso = startsAt ? new Date(startsAt).toISOString() : ''
    const endIso = endsAt ? new Date(endsAt).toISOString() : ''
    const localErr = validateBookingWindow({
      title,
      startsAtIso: startIso,
      endsAtIso: endIso,
      rules: activeVenue.rules,
      bookedSlots: activeVenue.upcomingBooked,
    })
    if (localErr) {
      if (localErr.startsWith('Add a title')) setFormError(t('cities.valNeedTitle'))
      else if (localErr.startsWith('Choose a valid')) setFormError(t('cities.valInvalidTimes'))
      else if (localErr.startsWith('End time')) setFormError(t('cities.valEndBeforeStart'))
      else if (localErr.startsWith('That time slot')) setFormError(t('cities.valEnded'))
      else if (localErr.startsWith('That start time')) setFormError(t('cities.valStartPast'))
      else if (localErr.startsWith('Bookings here')) setFormError(t('cities.valDuration', { min: activeVenue.rules.minHours, max: activeVenue.rules.maxHours }))
      else if (localErr.startsWith('That window overlaps')) setFormError(t('cities.valOverlap'))
      else setFormError(localErr)
      return
    }
    setSubmitting(true)
    try {
      const res = await api.bookVenue(activeVenue.id, {
        title: title.trim(),
        description: description.trim() || undefined,
        startsAt: startIso,
        endsAt: endIso,
        timezone: timezone.trim() || activeVenue.timezone,
        createEvent,
      })
      setConfirmed({
        venueName: activeVenue.name,
        bookingId: res.hostGrant?.scopes?.includes('screens') === false ? null : res.booking.id,
        bookingTitle: res.booking.title,
        startsAt: res.booking.startsAt,
        endsAt: res.booking.endsAt,
        eventId: res.event?.id ?? null,
      })
      await loadVenues(true)
      onBooked?.()
    } catch (err: any) {
      setFormError(venueErrorText(err, t, 'cities.bookingErrorFallback'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section aria-label={t('cities.rentableAria')} className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-xl font-semibold text-white">{t('cities.rentableTitle')}</h2>
          <p className="mt-1 text-sm text-gray-400">
            {t('cities.rentableLead')}
          </p>
        </div>
      </div>

      {error && <p role="alert" className="text-sm text-amber-300">{error}</p>}

      {venues === null ? (
        <Skeleton rows={2} className="h-32" />
      ) : venues.length === 0 ? (
        <div className="rounded-lg border border-gray-800 bg-gray-900/70 p-6">
          <p className="text-sm font-medium text-white">{t('cities.emptyTitle')}</p>
          <p className="mt-1 text-sm text-gray-400">
            {t('cities.emptyBody')}
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Link href="/scenes/new" className="rounded-md bg-gray-800 px-3.5 py-2 text-xs font-medium text-white hover:bg-gray-700">
              {t('cities.launchSpace')}
            </Link>
            <Link href="/studio" className="rounded-md border border-gray-700 px-3.5 py-2 text-xs font-medium text-gray-200 hover:border-gray-500 hover:text-white">
              {t('cities.openStudio')}
            </Link>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {venues.map((v) => {
            const isSelected = mode === 'dashboard' && bookingVenueId === v.id
            return (
              <article
                key={v.id}
                className={`flex flex-col justify-between overflow-hidden rounded-lg border bg-gray-900 transition-colors ${
                  isSelected ? 'border-accent' : 'border-gray-800'
                }`}
              >
                <div>
                  {v.thumbnailUrl ? (
                    <img src={v.thumbnailUrl} alt="" className="aspect-video w-full object-cover" />
                  ) : (
                    <div aria-hidden="true" className="flex aspect-video w-full items-center justify-center bg-gradient-to-br from-blue-950 via-gray-900 to-gray-950 text-2xl font-semibold text-white/60">
                      {v.name.slice(0, 2).toUpperCase()}
                    </div>
                  )}
                  <div className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-base font-semibold text-white"><Link href={venuePageHref(v.slug)} className="hover:underline">{v.name}</Link></h3>
                      <Badge tone={v.upcomingBooked.some((b) => b.status === 'live') ? 'warning' : 'success'}>
                        {v.upcomingBooked.some((b) => b.status === 'live') ? t('cities.inUseNow') : t('cities.available')}
                      </Badge>
                    </div>
                    {v.description && <p className="text-xs leading-relaxed text-gray-400">{v.description}</p>}

                    {v.places && v.places.length > 0 ? (
                      <ul className="space-y-1.5" aria-label={t('cities.placesAria')}>
                        {v.places.map((p: SceneLivePlace, i: number) => (
                          <li
                            key={`${p.kind}-${p.label}-${i}`}
                            className="flex items-center justify-between gap-2 rounded-md border border-gray-800/80 bg-gray-950/60 px-2.5 py-1.5 text-xs"
                          >
                            <div className="min-w-0 truncate">
                              <span className="text-[11px] text-gray-400">{placeLabel(p.kind)}: </span>
                              <span className="font-medium text-gray-200">{p.label}</span>
                            </div>
                            {p.url && (
                              <a
                                href={p.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-blue-400 hover:text-blue-300"
                              >
                                {t('cities.visit')} <ArrowUpRightIcon size={11} />
                              </a>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        <Badge tone="neutral">{t('cities.liveVenueBadge')}</Badge>
                      </div>
                    )}

                    <p className="text-xs text-gray-500">
                      {t('cities.slotSummary', { min: v.rules.minHours, max: v.rules.maxHours, lead: v.rules.setupLeadMinutes, tz: v.timezone })}
                    </p>

                    {v.upcomingBooked.length > 0 && (
                      <div className="rounded-md bg-gray-950/70 px-3 py-2 text-xs">
                        <p className="mb-1 font-medium text-gray-400">{t('cities.upcomingReserved')}</p>
                        <ul className="space-y-0.5 text-gray-500">
                          {v.upcomingBooked.slice(0, 3).map((slot) => (
                            <li key={`${slot.startsAt}-${slot.endsAt}`}>
                              {formatSlotRange(slot.startsAt, slot.endsAt, v.timezone)}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                </div>

                <div className="border-t border-gray-800 px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {mode === 'public' ? (
                      <Link
                        href={venuePageHref(v.slug)}
                        className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3.5 py-2 text-xs font-semibold text-accent-ink transition-colors hover:bg-accent-hover"
                      >
                        <CalendarIcon size={14} /> {t('cities.bookSpace')}
                      </Link>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openBooking(v)}
                        className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-semibold transition-colors ${
                          isSelected
                            ? 'bg-accent text-accent-ink'
                            : 'bg-gray-800 text-white hover:bg-gray-700'
                        }`}
                      >
                        <CalendarIcon size={14} /> {isSelected ? t('cities.bookingSelected') : t('cities.bookSpace')}
                      </button>
                    )}
                    <ReportContentButton targetType="scene" targetId={v.sceneId} label={t('cities.reportSpace')} />
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {/* Confirmation card */}
      {confirmed && (
        <div role="status" className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-5 text-sm">
          <div className="flex items-center gap-2 font-semibold text-emerald-200">
            <CheckIcon size={16} /> {t('cities.bookedTitle', { venue: confirmed.venueName, title: confirmed.bookingTitle })}
          </div>
          <p className="mt-1 text-xs text-emerald-100/80">
            {t('cities.bookedSummary', { range: formatSlotRange(confirmed.startsAt, confirmed.endsAt, zone) })}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {confirmed.bookingId && (
              <Link href={bookingPresetHref(confirmed.bookingId)} className="inline-flex items-center gap-1 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover">
                {t('bookingPreset.edit')} <ArrowUpRightIcon size={12} />
              </Link>
            )}
            {confirmed.eventId && (
              <>
                <Link href={eventOverviewHref(confirmed.eventId)} className="inline-flex items-center gap-1 rounded-md bg-emerald-600/30 px-3 py-1.5 text-xs font-medium text-white ring-1 ring-emerald-400/40 hover:bg-emerald-600/45">
                  {t('cities.openEvent')} <ArrowUpRightIcon size={12} />
                </Link>
                <Link href={eventLiveHref(confirmed.eventId)} className="inline-flex items-center gap-1 rounded-md bg-gray-900 px-3 py-1.5 text-xs font-medium text-gray-100 hover:bg-gray-800">
                  {t('cities.openLiveConsole')} <ArrowUpRightIcon size={12} />
                </Link>
              </>
            )}
          </div>
        </div>
      )}

      {/* Timezone-aware booking form (dashboard mode) */}
      {mode === 'dashboard' && activeVenue && !confirmed && (
        <form onSubmit={submitBooking} className="space-y-4 rounded-lg border border-accent/30 bg-gray-900 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-white">{t('cities.bookHeading', { venue: activeVenue.name })}</h3>
              <p className="text-xs text-gray-400">
                {t('cities.bookSub', { lead: activeVenue.rules.setupLeadMinutes, grace: activeVenue.rules.graceMinutes })}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setBookingVenueId('')}
              className="rounded-md px-2.5 py-1 text-xs text-gray-400 hover:bg-gray-800 hover:text-white"
            >
              {t('cities.close')}
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-xs text-gray-400">{t('cities.fieldTitle')}</span>
              <input
                type="text"
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t('cities.fieldTitlePlaceholder')}
                className={INPUT}
              />
            </label>
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-xs text-gray-400">{t('cities.fieldDesc')}</span>
              <input
                type="text"
                maxLength={500}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t('cities.fieldDescPlaceholder')}
                className={INPUT}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">{t('cities.fieldStart', { tz: zone })}</span>
              <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} className={INPUT} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">{t('cities.fieldEnd', { tz: zone })}</span>
              <input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} className={INPUT} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">{t('cities.fieldTimezone')}</span>
              <input type="text" value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder={activeVenue.timezone} className={INPUT} />
            </label>
            <label className="flex items-center gap-2 self-end pb-2 text-xs text-gray-300">
              <input
                type="checkbox"
                checked={createEvent}
                onChange={(e) => setCreateEvent(e.target.checked)}
                className="rounded border-gray-600"
              />
              <span>{t('cities.fieldCreateEvent')}</span>
            </label>
          </div>

          {formError && <p role="alert" className="text-sm text-amber-300">{formError}</p>}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={submitting}
              className="clip-corner bg-accent px-4 py-2 text-sm font-semibold text-accent-ink transition-colors hover:bg-accent-hover disabled:opacity-50"
            >
              {submitting ? t('cities.reserving') : t('cities.confirmBooking')}
            </button>
            <span className="text-xs text-gray-500">
              {t('cities.allowedDuration', { min: activeVenue.rules.minHours, max: activeVenue.rules.maxHours })}
            </span>
          </div>
        </form>
      )}
    </section>
  )
}
