'use client'
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useApi } from '@/lib/api'
import { API_URL } from '@/lib/config'
import { eventLiveHref, eventOverviewHref } from '@/lib/command-center'
import {
  defaultBookingWindow,
  formatSlotRange,
  placeKindLabel,
  validateBookingWindow,
  type PublicVenue,
  type SceneLivePlace,
} from '@/lib/virvi-city'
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
 *  - `mode="public"` (on `/cities`): shows live venues, platforms, upcoming availability, and "Book this space" -> `/virvi-cities?venue=...`.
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
  const api = useApi()
  const [venues, setVenues] = useState<PublicVenue[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [bookingVenueId, setBookingVenueId] = useState<string>(initialVenueId)

  // Booking form state
  const [title, setTitle] = useState(() => (showcaseName ? `${showcaseName} Showcase` : ''))
  const [description, setDescription] = useState(() =>
    showcaseName ? `Live multi-platform showcase of ${showcaseName} in Virvi City.` : '',
  )
  const [startsAt, setStartsAt] = useState('')
  const [endsAt, setEndsAt] = useState('')
  const [timezone, setTimezone] = useState(browserTimeZone)
  const [createEvent, setCreateEvent] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState<{
    venueName: string
    sceneId: string
    bookingTitle: string
    startsAt: string
    endsAt: string
    eventId: string | null
  } | null>(null)

  const loadVenues = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch(`${API_URL}/api/public/venues`)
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
      setError("Couldn't load rentable spaces right now.")
      setVenues([])
    }
  }, [initialVenueId, mode, showcaseName])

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
    if (!title && showcaseName) setTitle(`${showcaseName} Showcase`)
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
      setFormError(localErr)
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
        sceneId: activeVenue.sceneId,
        bookingTitle: res.booking.title,
        startsAt: res.booking.startsAt,
        endsAt: res.booking.endsAt,
        eventId: res.event?.id ?? null,
      })
      await loadVenues()
      onBooked?.()
    } catch (err: any) {
      setFormError(err?.body?.error || err?.message || "Couldn't complete booking.")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section aria-label="Rentable spaces in Virvi City" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-xl font-semibold text-white">Rentable Spaces</h2>
          <p className="mt-1 text-sm text-gray-400">
            Book a ready-to-use multi-platform venue with time-bounded host access, preset controls, streaming, and What&apos;s On listing — no land required.
          </p>
        </div>
      </div>

      {error && <p role="alert" className="text-sm text-amber-300">{error}</p>}

      {venues === null ? (
        <Skeleton rows={2} className="h-32" />
      ) : venues.length === 0 ? (
        <div className="rounded-lg border border-gray-800 bg-gray-900/70 p-6">
          <p className="text-sm font-medium text-white">No self-serve spaces are listed yet</p>
          <p className="mt-1 text-sm text-gray-400">
            Virvi City venues appear here automatically as soon as they are listed. In the meantime, you can deploy your own space or build assets in Design Studio.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Link href="/scenes/new" className="rounded-md bg-gray-800 px-3.5 py-2 text-xs font-medium text-white hover:bg-gray-700">
              Launch a new Space
            </Link>
            <Link href="/studio" className="rounded-md border border-gray-700 px-3.5 py-2 text-xs font-medium text-gray-200 hover:border-gray-500 hover:text-white">
              Open Design Studio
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
                      <h3 className="text-base font-semibold text-white">{v.name}</h3>
                      <Badge tone={v.upcomingBooked.some((b) => b.status === 'live') ? 'warning' : 'success'}>
                        {v.upcomingBooked.some((b) => b.status === 'live') ? 'In use now' : 'Available'}
                      </Badge>
                    </div>
                    {v.description && <p className="text-xs leading-relaxed text-gray-400">{v.description}</p>}

                    {v.places && v.places.length > 0 ? (
                      <ul className="space-y-1.5" aria-label="Places where this venue is live">
                        {v.places.map((p: SceneLivePlace, i: number) => (
                          <li
                            key={`${p.kind}-${p.label}-${i}`}
                            className="flex items-center justify-between gap-2 rounded-md border border-gray-800/80 bg-gray-950/60 px-2.5 py-1.5 text-xs"
                          >
                            <div className="min-w-0 truncate">
                              <span className="text-[11px] text-gray-400">{placeKindLabel(p.kind)}: </span>
                              <span className="font-medium text-gray-200">{p.label}</span>
                            </div>
                            {p.url && (
                              <a
                                href={p.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-blue-400 hover:text-blue-300"
                              >
                                Visit <ArrowUpRightIcon size={11} />
                              </a>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        <Badge tone="neutral">Live venue</Badge>
                      </div>
                    )}

                    <p className="text-xs text-gray-500">
                      {v.rules.minHours}–{v.rules.maxHours} hr slots · {v.rules.setupLeadMinutes} min setup lead · {v.timezone}
                    </p>

                    {v.upcomingBooked.length > 0 && (
                      <div className="rounded-md bg-gray-950/70 px-3 py-2 text-xs">
                        <p className="mb-1 font-medium text-gray-400">Upcoming reserved slots</p>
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
                        href={`/virvi-cities?venue=${encodeURIComponent(v.id)}`}
                        className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3.5 py-2 text-xs font-semibold text-accent-ink transition-colors hover:bg-accent-hover"
                      >
                        <CalendarIcon size={14} /> Book this space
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
                        <CalendarIcon size={14} /> {isSelected ? 'Booking selected' : 'Book this space'}
                      </button>
                    )}
                    <ReportContentButton targetType="scene" targetId={v.sceneId} label="Report space" />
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
            <CheckIcon size={16} /> Booked {confirmed.venueName}: {confirmed.bookingTitle}
          </div>
          <p className="mt-1 text-xs text-emerald-100/80">
            Host access and a dedicated preset clone are provisioned for {formatSlotRange(confirmed.startsAt, confirmed.endsAt, timezone)}.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {confirmed.eventId && (
              <>
                <Link href={eventOverviewHref(confirmed.eventId)} className="inline-flex items-center gap-1 rounded-md bg-emerald-600/30 px-3 py-1.5 text-xs font-medium text-white ring-1 ring-emerald-400/40 hover:bg-emerald-600/45">
                  Open Event &amp; List on What&apos;s On <ArrowUpRightIcon size={12} />
                </Link>
                <Link href={eventLiveHref(confirmed.eventId)} className="inline-flex items-center gap-1 rounded-md bg-gray-900 px-3 py-1.5 text-xs font-medium text-gray-100 hover:bg-gray-800">
                  Open Live Console <ArrowUpRightIcon size={12} />
                </Link>
              </>
            )}
            <Link href={`/scenes?id=${encodeURIComponent(confirmed.sceneId)}`} className="inline-flex items-center gap-1 rounded-md bg-gray-900 px-3 py-1.5 text-xs font-medium text-gray-100 hover:bg-gray-800">
              Configure Space &amp; Preset <ArrowUpRightIcon size={12} />
            </Link>
          </div>
        </div>
      )}

      {/* Timezone-aware booking form (dashboard mode) */}
      {mode === 'dashboard' && activeVenue && !confirmed && (
        <form onSubmit={submitBooking} className="space-y-4 rounded-lg border border-accent/30 bg-gray-900 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-white">Book {activeVenue.name}</h3>
              <p className="text-xs text-gray-400">
                Clones the venue preset for your slot, grants host controls ({activeVenue.rules.setupLeadMinutes} min early setup + {activeVenue.rules.graceMinutes} min wrap-up), and reserves the slot exclusively.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setBookingVenueId('')}
              className="rounded-md px-2.5 py-1 text-xs text-gray-400 hover:bg-gray-800 hover:text-white"
            >
              Close
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-xs text-gray-400">Event / showcase title</span>
              <input
                type="text"
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Rooftop Collection Showcase"
                className={INPUT}
              />
            </label>
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-xs text-gray-400">Description (optional)</span>
              <input
                type="text"
                maxLength={500}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What visitors can expect during your slot"
                className={INPUT}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">Start time ({timezone})</span>
              <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} className={INPUT} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">End time ({timezone})</span>
              <input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} className={INPUT} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">Timezone</span>
              <input type="text" value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder={activeVenue.timezone} className={INPUT} />
            </label>
            <label className="flex items-center gap-2 self-end pb-2 text-xs text-gray-300">
              <input
                type="checkbox"
                checked={createEvent}
                onChange={(e) => setCreateEvent(e.target.checked)}
                className="rounded border-gray-600"
              />
              <span>Create linked Event (Live Console + What&apos;s On listing)</span>
            </label>
          </div>

          {formError && <p role="alert" className="text-sm text-amber-300">{formError}</p>}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={submitting}
              className="clip-corner bg-accent px-4 py-2 text-sm font-semibold text-accent-ink transition-colors hover:bg-accent-hover disabled:opacity-50"
            >
              {submitting ? 'Reserving slot…' : 'Confirm booking'}
            </button>
            <span className="text-xs text-gray-500">
              Allowed duration: {activeVenue.rules.minHours}–{activeVenue.rules.maxHours} hours.
            </span>
          </div>
        </form>
      )}
    </section>
  )
}
