'use client'
// virvi.io/venues/<link name>: one venue, shareable. Anyone can see where it is live and when it is reserved;
// a signed-in account books it here.
import { bookingPresetHref } from '@/lib/booking-preset'
import { venueErrorText } from '@/lib/venue-errors'
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { API_URL } from '@/lib/config'
import { eventLiveHref, eventOverviewHref } from '@/lib/command-center'
import {
  defaultBookingWindow,
  formatSlotRange,
  validateBookingWindow,
  venuePageHref,
  venueSlugFromPath,
  type PublicVenue,
  type ScenePlaceKind,
} from '@/lib/virvi-city'
import { useI18n } from '@/lib/i18n/context'
import { ArrowUpRightIcon, CalendarIcon, CheckIcon, CopyIcon } from '@/components/icons'
import { Badge } from '@/components/ui'
import { ReportContentButton } from '@/components/ReportContentButton'

const INPUT = 'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

export function VenueBookingPage() {
  const { t } = useI18n()
  const api = useApi()
  const { user, loading: authLoading } = useAuth()
  const [venue, setVenue] = useState<PublicVenue | null | 'missing'>(null)
  const [copied, setCopied] = useState(false)

  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [startsAt, setStartsAt] = useState('')
  const [endsAt, setEndsAt] = useState('')
  const [createEvent, setCreateEvent] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState<{ bookingId: string | null; title: string; startsAt: string; endsAt: string; eventId: string | null } | null>(null)
  // Times typed in the form are in the visitor's own time zone; the venue's time is shown next to them.
  const [zone] = useState(browserTimeZone)

  // `fresh` skips the browser's one-minute copy of the venue, so a booking just made shows as reserved
  const load = useCallback(async (fresh = false) => {
    const slug = venueSlugFromPath(window.location.pathname)
    if (!slug) return setVenue('missing')
    try {
      const res = await fetch(`${API_URL}/api/public/venues/by-slug/${encodeURIComponent(slug)}`, fresh ? { cache: 'reload' } : undefined)
      if (!res.ok) return setVenue('missing')
      const found: PublicVenue = (await res.json()).venue
      setVenue(found)
      const win = defaultBookingWindow(new Date(), found.rules.minHours)
      setStartsAt((prev) => prev || win.startsAt)
      setEndsAt((prev) => prev || win.endsAt)
    } catch {
      setVenue('missing')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (venue && venue !== 'missing') document.title = t('venuePage.docTitle', { venue: venue.name })
  }, [venue, t])

  if (venue === null) {
    return <p className="py-32 text-center text-gray-400">{t('venuePage.loading')}</p>
  }
  if (venue === 'missing') {
    return (
      <section className="mx-auto max-w-6xl px-4 py-24 sm:px-6">
        <h1 className="text-4xl font-semibold tracking-tight text-white">{t('venuePage.missingTitle')}</h1>
        <p className="mt-3 max-w-md text-gray-400">{t('venuePage.missingBody')}</p>
        <a href="/cities/" className="clip-corner mt-6 inline-block bg-accent px-6 py-3 text-sm font-semibold text-accent-ink hover:bg-accent-hover">
          {t('venuePage.seeAll')}
        </a>
      </section>
    )
  }

  const v = venue
  const liveNow = v.upcomingBooked.some((b) => b.status === 'live')
  const canBook = !!user && !user.trial
  const pagePath = venuePageHref(v.slug)

  const placeLabel = (kind: ScenePlaceKind): string => {
    switch (kind) {
      case 'dcl_world': return t('cities.placeDclWorld')
      case 'dcl_parcels': return t('cities.placeDclParcels')
      case 'hyperfy': return t('cities.placeHyperfy')
      case 'ar': return t('cities.placeAr')
    }
  }

  const startIso = startsAt && !Number.isNaN(Date.parse(startsAt)) ? new Date(startsAt).toISOString() : ''
  const endIso = endsAt && !Number.isNaN(Date.parse(endsAt)) ? new Date(endsAt).toISOString() : ''

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${pagePath}`)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard blocked: the address bar still has the link
    }
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submitting) return
    setFormError(null)
    const localErr = validateBookingWindow({
      title,
      startsAtIso: startIso,
      endsAtIso: endIso,
      rules: v.rules,
      bookedSlots: v.upcomingBooked,
    })
    if (localErr) {
      if (localErr.startsWith('Add a title')) setFormError(t('cities.valNeedTitle'))
      else if (localErr.startsWith('Choose a valid')) setFormError(t('cities.valInvalidTimes'))
      else if (localErr.startsWith('End time')) setFormError(t('cities.valEndBeforeStart'))
      else if (localErr.startsWith('That time slot')) setFormError(t('cities.valEnded'))
      else if (localErr.startsWith('That start time')) setFormError(t('cities.valStartPast'))
      else if (localErr.startsWith('Bookings here')) setFormError(t('cities.valDuration', { min: v.rules.minHours, max: v.rules.maxHours }))
      else if (localErr.startsWith('That window overlaps')) setFormError(t('cities.valOverlap'))
      else setFormError(localErr)
      return
    }
    setSubmitting(true)
    try {
      const res = await api.bookVenue(v.id, {
        title: title.trim(),
        description: description.trim() || undefined,
        startsAt: startIso,
        endsAt: endIso,
        timezone: zone,
        createEvent,
      })
      setConfirmed({
        bookingId: res.hostGrant?.scopes?.includes('screens') === false ? null : res.booking.id,
        title: res.booking.title,
        startsAt: res.booking.startsAt,
        endsAt: res.booking.endsAt,
        eventId: res.event?.id ?? null,
      })
      await load(true)
    } catch (err: any) {
      setFormError(venueErrorText(err, t, 'cities.bookingErrorFallback'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16">
      <a href="/cities/" className="text-xs font-medium text-gray-400 hover:text-white">← {t('venuePage.seeAll')}</a>

      <div className="mt-4 grid grid-cols-1 gap-8 lg:grid-cols-5">
        {/* The venue */}
        <div className="space-y-6 lg:col-span-3">
          {v.thumbnailUrl ? (
            <img src={v.thumbnailUrl} alt="" className="aspect-video w-full rounded-lg border border-gray-800 object-cover" />
          ) : (
            <div aria-hidden="true" className="flex aspect-video w-full items-center justify-center rounded-lg border border-gray-800 bg-gradient-to-br from-blue-950 via-gray-900 to-gray-950 text-5xl font-semibold text-white/60">
              {v.name.slice(0, 2).toUpperCase()}
            </div>
          )}

          <div>
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-3xl font-semibold tracking-tight text-white sm:text-4xl">{v.name}</h1>
              <Badge tone={liveNow ? 'warning' : 'success'}>{liveNow ? t('cities.inUseNow') : t('cities.available')}</Badge>
            </div>
            {v.description && <p className="mt-3 max-w-2xl text-sm leading-relaxed text-gray-300">{v.description}</p>}
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={copyLink}
                className="inline-flex items-center gap-1.5 rounded-md border border-gray-700 px-3 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-500 hover:text-white"
              >
                {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                <span aria-live="polite">{copied ? t('venuePage.copied') : t('venuePage.copyLink')}</span>
              </button>
              <ReportContentButton targetType="scene" targetId={v.sceneId} label={t('cities.reportSpace')} />
            </div>
          </div>

          {v.places.length > 0 && (
            <div>
              <h2 className="text-sm font-semibold text-white">{t('venuePage.liveIn')}</h2>
              <ul className="mt-2 space-y-1.5" aria-label={t('cities.placesAria')}>
                {v.places.map((p, i) => (
                  <li
                    key={`${p.kind}-${p.label}-${i}`}
                    className="flex items-center justify-between gap-3 rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-sm"
                  >
                    <div className="min-w-0 truncate">
                      <span className="text-xs text-gray-400">{placeLabel(p.kind)}: </span>
                      <span className="font-medium text-gray-100">{p.label}</span>
                    </div>
                    {p.url && (
                      <a href={p.url} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-0.5 text-xs font-medium text-blue-400 hover:text-blue-300">
                        {t('cities.visit')} <ArrowUpRightIcon size={12} />
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <h2 className="text-sm font-semibold text-white">{t('venuePage.rulesTitle')}</h2>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-gray-300">
              <li>{t('venuePage.ruleLength', { min: v.rules.minHours, max: v.rules.maxHours })}</li>
              <li>{t('venuePage.ruleSetup', { lead: v.rules.setupLeadMinutes })}</li>
              <li>{t('venuePage.ruleGrace', { grace: v.rules.graceMinutes })}</li>
              <li>{t('venuePage.ruleBuffer', { buffer: v.rules.bufferMinutes })}</li>
            </ul>
          </div>

          <div>
            <h2 className="text-sm font-semibold text-white">{t('venuePage.reservedTitle')}</h2>
            {v.upcomingBooked.length === 0 ? (
              <p className="mt-2 text-sm text-gray-400">{t('venuePage.reservedNone')}</p>
            ) : (
              <>
                <ul className="mt-2 space-y-1.5">
                  {v.upcomingBooked.map((slot) => (
                    <li key={`${slot.startsAt}-${slot.endsAt}`} className="flex items-center justify-between gap-3 rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-gray-200">
                      <span>{formatSlotRange(slot.startsAt, slot.endsAt, v.timezone)}</span>
                      {slot.status === 'live' && <Badge tone="warning">{t('venuePage.liveNow')}</Badge>}
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-xs text-gray-500">{t('venuePage.reservedNote', { tz: v.timezone })}</p>
              </>
            )}
          </div>
        </div>

        {/* Booking */}
        <div className="lg:col-span-2">
          <div className="rounded-lg border border-accent/30 bg-gray-900 p-5 lg:sticky lg:top-24">
            <h2 className="flex items-center gap-2 text-base font-semibold text-white">
              <CalendarIcon size={16} /> {t('cities.bookHeading', { venue: v.name })}
            </h2>

            {confirmed ? (
              <div role="status" className="mt-4 rounded-md border border-emerald-500/40 bg-emerald-500/10 p-4 text-sm">
                <div className="flex items-center gap-2 font-semibold text-emerald-200">
                  <CheckIcon size={16} /> {t('cities.bookedTitle', { venue: v.name, title: confirmed.title })}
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
                      <Link href={eventLiveHref(confirmed.eventId)} className="inline-flex items-center gap-1 rounded-md bg-gray-950 px-3 py-1.5 text-xs font-medium text-gray-100 hover:bg-gray-800">
                        {t('cities.openLiveConsole')} <ArrowUpRightIcon size={12} />
                      </Link>
                    </>
                  )}
                  <Link href="/virvi-cities/#bookings" className="inline-flex items-center gap-1 rounded-md bg-gray-950 px-3 py-1.5 text-xs font-medium text-gray-100 hover:bg-gray-800">
                    {t('venuePage.myBookings')} <ArrowUpRightIcon size={12} />
                  </Link>
                </div>
              </div>
            ) : authLoading ? (
              <p className="mt-4 text-sm text-gray-400">{t('venuePage.loading')}</p>
            ) : !canBook ? (
              <div className="mt-3">
                <p className="text-sm text-gray-300">{t('venuePage.signInLead')}</p>
                <a
                  href={`/signin?next=${encodeURIComponent(pagePath)}`}
                  className="clip-corner mt-4 inline-block bg-accent px-5 py-2.5 text-sm font-semibold text-accent-ink hover:bg-accent-hover"
                >
                  {t('venuePage.signInCta')}
                </a>
              </div>
            ) : (
              <form onSubmit={submit} className="mt-3 space-y-3">
                <p className="text-xs text-gray-400">
                  {t('cities.bookSub', { lead: v.rules.setupLeadMinutes, grace: v.rules.graceMinutes })}
                </p>
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-400">{t('cities.fieldTitle')}</span>
                  <input type="text" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('cities.fieldTitlePlaceholder')} className={INPUT} />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-400">{t('cities.fieldDesc')}</span>
                  <input type="text" maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('cities.fieldDescPlaceholder')} className={INPUT} />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-400">{t('cities.fieldStart', { tz: zone })}</span>
                  <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} className={INPUT} />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-400">{t('cities.fieldEnd', { tz: zone })}</span>
                  <input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} className={INPUT} />
                </label>
                {startIso && endIso && zone !== v.timezone && (
                  <p className="text-xs text-gray-400">
                    {t('venuePage.atVenue', { range: formatSlotRange(startIso, endIso, v.timezone), tz: v.timezone })}
                  </p>
                )}
                <label className="flex items-center gap-2 text-xs text-gray-300">
                  <input type="checkbox" checked={createEvent} onChange={(e) => setCreateEvent(e.target.checked)} className="rounded border-gray-600" />
                  <span>{t('cities.fieldCreateEvent')}</span>
                </label>

                {formError && <p role="alert" className="text-sm text-amber-300">{formError}</p>}

                <button
                  type="submit"
                  disabled={submitting}
                  className="clip-corner bg-accent px-4 py-2 text-sm font-semibold text-accent-ink transition-colors hover:bg-accent-hover disabled:opacity-50"
                >
                  {submitting ? t('cities.reserving') : t('cities.confirmBooking')}
                </button>
                <p className="text-xs text-gray-500">{t('cities.allowedDuration', { min: v.rules.minHours, max: v.rules.maxHours })}</p>
              </form>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
