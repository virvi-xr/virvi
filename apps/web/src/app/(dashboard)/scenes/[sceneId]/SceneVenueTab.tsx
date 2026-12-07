'use client'
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { DEFAULT_VENUE_RULES, type VenueRules } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import {
  formatSlotRange,
  placeKindLabel,
  slugifyVenueName,
  type SceneLivePlace,
  type SceneVenueOverview,
} from '@/lib/virvi-city'
import { ArrowUpRightIcon, CheckIcon } from '@/components/icons'
import { Badge } from '@/components/ui'

const INPUT =
  'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

function elementKindLabel(type: 'video' | 'image' | 'sound'): string {
  if (type === 'video') return 'Screen'
  if (type === 'image') return 'Poster'
  return 'Sound'
}

/**
 * Venue tab on the scene page (LIV-291).
 * Owners and admins only: turns a scene into a bookable venue, shows every live place
 * where the scene runs (Decentraland Worlds, Genesis City parcels, Hyperfy, AR), lets the
 * owner configure booking rules and renter-changeable items, and lists it on Virvi City.
 */
export function SceneVenueTab({
  sceneId,
  sceneName,
}: {
  sceneId: string
  sceneName: string
}) {
  const api = useApi()
  const [overview, setOverview] = useState<SceneVenueOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [name, setName] = useState('')
  const [slug, setSlug] = useState('')
  const [slugTouched, setSlugTouched] = useState(false)
  const [description, setDescription] = useState('')
  const [timezone, setTimezone] = useState(browserTimeZone)
  const [rules, setRules] = useState<VenueRules>({ ...DEFAULT_VENUE_RULES })
  const [rentableIds, setRentableIds] = useState<string[]>([])
  const [isListed, setIsListed] = useState(false)

  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savedMsg, setSavedMsg] = useState<string | null>(null)

  const hydrateForm = useCallback(
    (data: SceneVenueOverview) => {
      if (data.venue) {
        setName(data.venue.name)
        setSlug(data.venue.slug)
        setSlugTouched(true)
        setDescription(data.venue.description ?? '')
        setTimezone(data.venue.timezone || 'UTC')
        setRules({ ...DEFAULT_VENUE_RULES, ...data.venue.rules })
        setRentableIds(data.venue.rentableElementIds ?? [])
        setIsListed(data.venue.isListed)
      } else {
        setName(sceneName)
        setSlug(slugifyVenueName(sceneName))
        setSlugTouched(false)
        setDescription('')
        setTimezone(browserTimeZone())
        setRules({ ...DEFAULT_VENUE_RULES })
        setRentableIds([])
        setIsListed(false)
      }
    },
    [sceneName],
  )

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const data = await api.getSceneVenue(sceneId)
      setOverview(data)
      hydrateForm(data)
    } catch (err: any) {
      setLoadError(err?.body?.error || err?.message || "Couldn't load venue settings.")
    } finally {
      setLoading(false)
    }
  }, [api, hydrateForm, sceneId])

  useEffect(() => {
    void load()
  }, [load])

  const handleNameChange = (next: string) => {
    setName(next)
    if (!slugTouched) setSlug(slugifyVenueName(next))
  }

  const lockedRentableIds = new Set(
    overview?.hasActiveBookings && overview.venue ? overview.venue.rentableElementIds : [],
  )

  const toggleRentable = (id: string) => {
    setRentableIds((prev) => {
      if (prev.includes(id)) {
        if (lockedRentableIds.has(id)) return prev
        return prev.filter((x) => x !== id)
      }
      return [...prev, id]
    })
  }

  const updateRule = (key: keyof VenueRules, raw: string) => {
    const parsed = Number(raw)
    setRules((prev) => ({ ...prev, [key]: Number.isFinite(parsed) && parsed >= 0 ? parsed : 0 }))
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!overview || saving) return
    setSaveError(null)
    setSavedMsg(null)

    const cleanName = name.trim()
    const cleanSlug = slug.trim().toLowerCase()
    if (!cleanName) return setSaveError('Enter a venue name.')
    if (!cleanSlug) return setSaveError('Enter a link name.')

    setSaving(true)
    try {
      if (overview.venue) {
        await api.updateVenue(overview.venue.id, {
          name: cleanName,
          slug: cleanSlug,
          description: description.trim(),
          timezone: timezone.trim() || 'UTC',
          rules,
          rentableElementIds: rentableIds,
          isListed: overview.places.length > 0 ? isListed : false,
        })
        setSavedMsg('Venue settings saved.')
      } else {
        await api.createVenue({
          sceneId,
          name: cleanName,
          slug: cleanSlug,
          description: description.trim() || undefined,
          timezone: timezone.trim() || 'UTC',
          rules,
          rentableElementIds: rentableIds,
          isListed: overview.places.length > 0 ? isListed : false,
        })
        setSavedMsg('This scene is now a venue.')
      }
      await load()
    } catch (err: any) {
      setSaveError(err?.body?.error || err?.message || "Couldn't save venue settings.")
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return <p className="py-6 text-sm text-gray-400">Loading venue settings…</p>
  }

  if (loadError) {
    return (
      <div role="alert" className="rounded-lg border border-red-900/60 bg-red-950/30 p-4 text-sm text-red-200">
        {loadError}
      </div>
    )
  }

  if (!overview) return null

  const { venue, places, defaultPreset, rentableCandidates, upcomingBookings, hasActiveBookings } = overview
  const hasPlaces = places.length > 0

  return (
    <div className="space-y-6">
      {/* Live places card */}
      <section className="rounded-lg border border-gray-800 bg-gray-900 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-white">Where this scene is live</h2>
            <p className="mt-1 text-xs text-gray-400">
              A venue covers every place this scene runs. A booking takes over all of them together because they share the scene&apos;s presets.
            </p>
          </div>
          {venue && venue.isListed && (
            <div className="flex flex-wrap gap-2">
              <Link
                href="/cities"
                className="inline-flex items-center gap-1 rounded-md border border-gray-700 px-3 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-500 hover:text-white"
              >
                Public Virvi City <ArrowUpRightIcon size={12} />
              </Link>
              <Link
                href={`/virvi-cities?venue=${encodeURIComponent(venue.id)}`}
                className="inline-flex items-center gap-1 rounded-md bg-accent/15 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/25"
              >
                Booking link <ArrowUpRightIcon size={12} />
              </Link>
            </div>
          )}
        </div>

        {hasPlaces ? (
          <ul className="mt-4 divide-y divide-gray-800 rounded-md border border-gray-800 bg-gray-950/60">
            {places.map((p: SceneLivePlace, i: number) => (
              <li key={`${p.kind}-${p.label}-${i}`} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="neutral">{placeKindLabel(p.kind)}</Badge>
                  <span className="font-medium text-white">{p.label}</span>
                  {p.detail && <span className="text-xs text-gray-400">({p.detail})</span>}
                </div>
                {p.url && (
                  <a
                    href={p.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300"
                  >
                    Visit <ArrowUpRightIcon size={12} />
                  </a>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <div className="mt-4 rounded-md border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-200">
            <p className="font-medium">This scene isn&apos;t live anywhere yet.</p>
            <p className="mt-1 text-amber-100/80">
              You can still set it up as a venue now, but it can&apos;t be listed on Virvi City until it is live in at least one Decentraland World, Genesis City parcel, Hyperfy world, or published AR space.
            </p>
            <Link
              href={`/sync?scene=${encodeURIComponent(sceneId)}`}
              className="mt-2.5 inline-flex items-center gap-1 rounded-md bg-amber-500/20 px-3 py-1.5 text-xs font-medium text-amber-50 hover:bg-amber-500/30"
            >
              Open Sync &amp; Worlds <ArrowUpRightIcon size={12} />
            </Link>
          </div>
        )}
      </section>

      {/* Create / edit venue form */}
      <form onSubmit={handleSubmit} className="space-y-5 rounded-lg border border-gray-800 bg-gray-900 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-white">
              {venue ? 'Venue settings' : 'Make this a venue'}
            </h2>
            {defaultPreset ? (
              <p className="mt-1 text-xs text-gray-400">
                {venue ? (
                  <>
                    Default preset: <span className="font-medium text-gray-200">{defaultPreset.name}</span>. Each booking starts from a copy of this preset, and the venue returns to it when the booking ends.
                  </>
                ) : (
                  <>
                    Your current live preset (<span className="font-medium text-gray-200">{defaultPreset.name}</span>) becomes the venue&apos;s default preset — the venue returns to it automatically after each booking.
                  </>
                )}
              </p>
            ) : (
              <p className="mt-1 text-xs text-amber-300">
                Make a preset live before turning this scene into a venue.
              </p>
            )}
          </div>
          {venue && (
            <Badge tone={venue.isListed ? 'success' : 'neutral'}>
              {venue.isListed ? 'Listed on Virvi City' : 'Unlisted'}
            </Badge>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs text-gray-400">Venue name</span>
            <input
              type="text"
              maxLength={120}
              required
              value={name}
              onChange={(e) => handleNameChange(e.target.value)}
              placeholder="e.g. Rooftop Lounge"
              className={INPUT}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-gray-400">Link name</span>
            <input
              type="text"
              maxLength={80}
              required
              value={slug}
              onChange={(e) => {
                setSlugTouched(true)
                setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))
              }}
              placeholder="rooftop-lounge"
              className={INPUT}
            />
          </label>
          <label className="block sm:col-span-2">
            <span className="mb-1 block text-xs text-gray-400">Description</span>
            <textarea
              rows={3}
              maxLength={1000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What kind of events, showcases, or meetups fit this venue?"
              className={INPUT}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-gray-400">Timezone</span>
            <input
              type="text"
              maxLength={100}
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              placeholder="America/New_York"
              className={INPUT}
            />
          </label>
        </div>

        {/* Booking rules */}
        <fieldset className="space-y-3 border-t border-gray-800 pt-4">
          <legend className="text-xs font-semibold uppercase tracking-wider text-gray-400">Booking rules</legend>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">Min hours</span>
              <input
                type="number"
                min={0.5}
                step={0.5}
                value={rules.minHours}
                onChange={(e) => updateRule('minHours', e.target.value)}
                className={INPUT}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">Max hours</span>
              <input
                type="number"
                min={1}
                step={0.5}
                value={rules.maxHours}
                onChange={(e) => updateRule('maxHours', e.target.value)}
                className={INPUT}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">Setup lead (min)</span>
              <input
                type="number"
                min={0}
                step={5}
                value={rules.setupLeadMinutes}
                onChange={(e) => updateRule('setupLeadMinutes', e.target.value)}
                className={INPUT}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">Grace after (min)</span>
              <input
                type="number"
                min={0}
                step={5}
                value={rules.graceMinutes}
                onChange={(e) => updateRule('graceMinutes', e.target.value)}
                className={INPUT}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-gray-400">Buffer (min)</span>
              <input
                type="number"
                min={0}
                step={5}
                value={rules.bufferMinutes}
                onChange={(e) => updateRule('bufferMinutes', e.target.value)}
                className={INPUT}
              />
            </label>
          </div>
        </fieldset>

        {/* Renter-changeable items */}
        <fieldset className="space-y-2.5 border-t border-gray-800 pt-4">
          <legend className="text-xs font-semibold uppercase tracking-wider text-gray-400">
            Screens, posters &amp; sounds renters may change
          </legend>
          <p className="text-xs text-gray-400">
            Choose which items from <span className="text-gray-200">{defaultPreset?.name ?? 'the live preset'}</span> renters and their crew can swap during a booking.
          </p>
          {hasActiveBookings && (
            <p className="text-xs text-amber-300">
              Active or upcoming bookings depend on currently checked items — you can add more items, but wait until bookings end before unchecking existing ones.
            </p>
          )}
          {rentableCandidates.length === 0 ? (
            <p className="rounded-md border border-gray-800 bg-gray-950/60 px-3 py-2.5 text-xs text-gray-500">
              No video screens, image posters, or sounds are in this preset yet.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {rentableCandidates.map((item) => {
                const checked = rentableIds.includes(item.id)
                const locked = checked && lockedRentableIds.has(item.id)
                return (
                  <label
                    key={item.id}
                    className={`flex items-center gap-2.5 rounded-md border px-3 py-2 text-sm transition-colors ${
                      checked
                        ? 'border-accent/40 bg-accent/10 text-white'
                        : 'border-gray-800 bg-gray-950/60 text-gray-300 hover:border-gray-700'
                    } ${locked ? 'opacity-80' : 'cursor-pointer'}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={locked}
                      onChange={() => toggleRentable(item.id)}
                      className="rounded border-gray-600"
                    />
                    <span className="truncate font-medium">{item.name || 'Untitled'}</span>
                    <span className="ml-auto shrink-0 rounded bg-gray-800 px-1.5 py-0.5 text-[11px] text-gray-400">
                      {elementKindLabel(item.type)}
                    </span>
                  </label>
                )
              })}
            </div>
          )}
        </fieldset>

        {/* Listing switch */}
        <div className="border-t border-gray-800 pt-4">
          <label className={`flex items-start gap-3 ${hasPlaces ? 'cursor-pointer' : 'opacity-60'}`}>
            <input
              type="checkbox"
              checked={hasPlaces && isListed}
              disabled={!hasPlaces}
              onChange={(e) => setIsListed(e.target.checked)}
              className="mt-1 rounded border-gray-600"
            />
            <div>
              <span className="block text-sm font-medium text-white">List on Virvi City</span>
              <span className="block text-xs text-gray-400">
                {hasPlaces
                  ? 'Show this venue on /cities so organizers can view its live places and book open slots.'
                  : 'Deploy this scene to at least one live place before listing it on Virvi City.'}
              </span>
            </div>
          </label>
        </div>

        {saveError && (
          <p role="alert" className="text-sm text-amber-300">
            {saveError}
          </p>
        )}
        {savedMsg && (
          <p role="status" className="inline-flex items-center gap-1.5 text-sm text-emerald-300">
            <CheckIcon size={14} /> {savedMsg}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={saving || !defaultPreset}
            className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-accent-ink transition-colors hover:bg-accent-hover disabled:opacity-50"
          >
            {saving ? 'Saving…' : venue ? 'Save venue settings' : 'Make this a venue'}
          </button>
        </div>
      </form>

      {/* Upcoming bookings */}
      {venue && (
        <section className="rounded-lg border border-gray-800 bg-gray-900 p-5">
          <h2 className="text-base font-semibold text-white">Upcoming bookings</h2>
          {upcomingBookings.length === 0 ? (
            <p className="mt-2 text-xs text-gray-400">No upcoming bookings yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-gray-800 rounded-md border border-gray-800 bg-gray-950/60">
              {upcomingBookings.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-sm">
                  <div>
                    <p className="font-medium text-white">{b.title}</p>
                    <p className="text-xs text-gray-400">
                      {formatSlotRange(b.startsAt, b.endsAt, venue.timezone)}
                    </p>
                  </div>
                  <Badge tone={b.status === 'live' ? 'warning' : 'success'}>
                    {b.status === 'live' ? 'Live now' : b.status}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  )
}
