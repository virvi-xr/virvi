'use client'
/**
 * Multi-Location & Extensible World / Metaverse Places Card (LIV-289).
 * Lets organizers:
 *  - See auto-derived locations from linked Virvi scenes ("From linked scene: <Name>") and toggle visibility.
 *  - Add one or many manual locations across ANY major virtual world, livestream, or physical space —
 *    no linked Virvi scene required.
 *  - Search a categorized World/Metaverse dropdown or click "+ Add a world / metaverse" so any platform can add itself.
 */
import { useEffect, useMemo, useState } from 'react'
import type { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { Badge } from '@/components/ui'
import { ArrowUpRightIcon, PlusIcon } from '@/components/icons'
import { safeHttpUrl } from '@/lib/safe-url'
import {
  PLATFORM_CATEGORY_LABELS,
  PLATFORM_CATEGORY_ORDER,
  buildDclPlayUrlFromInput,
  groupPlatformsByCategory,
  type EventLocationsBundle,
  type ExplicitLocationDraft,
  type MetaversePlatform,
  type MetaversePlatformCategory,
} from '@/lib/event-locations'

const field = 'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

export function EventLocationsCard({
  eventId,
  initialBundle,
  api,
  onChanged,
}: {
  eventId: string
  initialBundle?: EventLocationsBundle | null
  api: ReturnType<typeof useApi>
  onChanged?: () => void
}) {
  const { t } = useI18n()
  const [bundle, setBundle] = useState<EventLocationsBundle>(
    initialBundle ?? { derived: [], explicit: [], hiddenDerived: [] },
  )
  const [platforms, setPlatforms] = useState<MetaversePlatform[]>([])
  const [loadingPlatforms, setLoadingPlatforms] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')

  // Add-location composer
  const [showAdd, setShowAdd] = useState(false)
  const [worldQuery, setWorldQuery] = useState('')
  const [selectedSlug, setSelectedSlug] = useState('decentraland')
  const [dclMode, setDclMode] = useState<'parcels' | 'world'>('parcels')
  const [dclValue, setDclValue] = useState('')
  const [locLabel, setLocLabel] = useState('')
  const [locUrl, setLocUrl] = useState('')

  // Self-service "+ Add a world / metaverse" form
  const [showNewWorld, setShowNewWorld] = useState(false)
  const [newWorldName, setNewWorldName] = useState('')
  const [newWorldUrl, setNewWorldUrl] = useState('')
  const [newWorldCategory, setNewWorldCategory] = useState<MetaversePlatformCategory>('webxr')
  const [newWorldHint, setNewWorldHint] = useState('')
  const [creatingWorld, setCreatingWorld] = useState(false)

  useEffect(() => {
    if (initialBundle) setBundle(initialBundle)
  }, [initialBundle])

  useEffect(() => {
    let live = true
    api.getPlatforms()
      .then((d) => { if (live) { setPlatforms(d.platforms ?? []); setLoadingPlatforms(false) } })
      .catch(() => { if (live) setLoadingPlatforms(false) })
    if (!initialBundle) {
      api.getEventLocations(eventId)
        .then((b) => { if (live) setBundle(b) })
        .catch(() => {})
    }
    return () => { live = false }
  }, [api, eventId, initialBundle])

  const selectedPlatform = useMemo(
    () => platforms.find((p) => p.slug === selectedSlug) ?? null,
    [platforms, selectedSlug],
  )
  const groupedPlatforms = useMemo(
    () => groupPlatformsByCategory(platforms, worldQuery),
    [platforms, worldQuery],
  )

  const dclPreview = useMemo(
    () => (selectedSlug === 'decentraland' ? buildDclPlayUrlFromInput(dclMode, dclValue) : null),
    [selectedSlug, dclMode, dclValue],
  )

  const persist = async (nextExplicit: ExplicitLocationDraft[], nextHidden: string[], msg = t('eventLoc.saved')) => {
    setBusy(true)
    setError('')
    setStatus('')
    try {
      const saved = await api.saveEventLocations(eventId, {
        locations: nextExplicit.map((loc) => ({
          platformId: loc.platformId,
          platformSlug: loc.platformSlug,
          customPlatformName: loc.customPlatformName,
          label: loc.label || null,
          joinUrl: loc.joinUrl || null,
          metadata: loc.metadata,
          isPrimary: loc.isPrimary,
        })),
        hiddenDerived: nextHidden,
      })
      setBundle(saved)
      setStatus(msg)
      onChanged?.()
      return true
    } catch (err: any) {
      setError(err?.body?.message ?? t('eventLoc.saveErr'))
      return false
    } finally {
      setBusy(false)
    }
  }

  const explicitAsDrafts = (): ExplicitLocationDraft[] =>
    bundle.explicit.map((e) => ({
      platformId: e.platformId,
      platformSlug: e.platformSlug,
      platformName: e.platformName,
      accentColor: e.accentColor,
      customPlatformName: e.customPlatformName,
      label: e.label ?? '',
      joinUrl: e.joinUrl ?? '',
      metadata: e.metadata,
      isPrimary: e.isPrimary,
    }))

  const handleAddLocation = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')

    let label = locLabel.trim()
    let joinUrl = locUrl.trim()
    let metadata: ExplicitLocationDraft['metadata'] = null

    if (selectedSlug === 'decentraland') {
      const parsed = buildDclPlayUrlFromInput(dclMode, dclValue)
      if (parsed.error || !parsed.joinUrl) {
        setError(parsed.error ?? t('eventLoc.errDcl'))
        return
      }
      joinUrl = parsed.joinUrl
      metadata = parsed.metadata
      if (!label) label = parsed.label ?? ''
    } else if (selectedSlug === 'virvi-ar' || selectedPlatform?.category === 'physical') {
      if (!label && !joinUrl) {
        setError(t('eventLoc.errPhysical'))
        return
      }
      metadata = { kind: 'physical', address: label || undefined }
    } else {
      if (!joinUrl || !joinUrl.startsWith('https://')) {
        setError(t('eventLoc.errHttps'))
        return
      }
      metadata = { kind: selectedSlug === 'secondlife' ? 'slurl' : 'url' }
    }

    const current = explicitAsDrafts()
    const next: ExplicitLocationDraft[] = [
      ...current,
      {
        platformId: selectedPlatform?.id ?? null,
        platformSlug: selectedSlug,
        platformName: selectedPlatform?.name ?? selectedSlug,
        accentColor: selectedPlatform?.accentColor ?? '#60a5fa',
        customPlatformName: selectedPlatform ? null : selectedSlug,
        label,
        joinUrl,
        metadata,
        isPrimary: current.length === 0,
      },
    ]

    const ok = await persist(next, bundle.hiddenDerived, t('eventLoc.added'))
    if (ok) {
      setDclValue('')
      setLocLabel('')
      setLocUrl('')
      setShowAdd(false)
    }
  }

  const handleRemoveExplicit = async (idx: number) => {
    const next = explicitAsDrafts().filter((_, i) => i !== idx)
    if (next.length > 0 && !next.some((l) => l.isPrimary)) next[0].isPrimary = true
    await persist(next, bundle.hiddenDerived, t('eventLoc.removed'))
  }

  const handleSetPrimary = async (idx: number) => {
    const next = explicitAsDrafts().map((l, i) => ({ ...l, isPrimary: i === idx }))
    await persist(next, bundle.hiddenDerived, t('eventLoc.primaryUpdated'))
  }

  const handleToggleDerived = async (sourceKey: string) => {
    const set = new Set(bundle.hiddenDerived)
    if (set.has(sourceKey)) set.delete(sourceKey)
    else set.add(sourceKey)
    await persist(explicitAsDrafts(), [...set], t('eventLoc.visibilityUpdated'))
  }

  const handleCreateCustomWorld = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newWorldName.trim() || !newWorldUrl.trim()) {
      setError(t('eventLoc.errNewWorldReq'))
      return
    }
    setCreatingWorld(true)
    setError('')
    try {
      const { platform } = await api.createPlatform({
        name: newWorldName.trim(),
        homepageUrl: newWorldUrl.trim(),
        category: newWorldCategory,
        joinHint: newWorldHint.trim() || undefined,
      })
      setPlatforms((prev) => [...prev, platform].sort((a, b) => a.name.localeCompare(b.name)))
      setSelectedSlug(platform.slug)
      setWorldQuery('')
      setNewWorldName('')
      setNewWorldUrl('')
      setNewWorldHint('')
      setShowNewWorld(false)
      setStatus(t('eventLoc.worldAdded', { name: platform.name }))
    } catch (err: any) {
      setError(err?.body?.message ?? t('eventLoc.errNewWorld'))
    } finally {
      setCreatingWorld(false)
    }
  }

  const totalActive = bundle.explicit.length + bundle.derived.filter((d) => !d.hidden).length

  return (
    <section aria-labelledby="event-locations-heading" className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="event-locations-heading" className="text-lg font-semibold">{t('eventLoc.title')}</h2>
            <Badge tone={totalActive > 0 ? 'success' : 'neutral'}>
              {totalActive === 0
                ? t('eventLoc.noPlacesBadge')
                : totalActive === 1
                  ? t('eventLoc.placeOne', { count: totalActive })
                  : t('eventLoc.placeMany', { count: totalActive })}
            </Badge>
          </div>
          <p className="mt-1 text-sm text-gray-400">
            {t('eventLoc.subtitle')}
          </p>
        </div>
        {!showAdd && (
          <button
            type="button"
            onClick={() => { setShowAdd(true); setError(''); setStatus('') }}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
          >
            <PlusIcon size={15} /> {t('eventLoc.addLocationBtn')}
          </button>
        )}
      </div>

      {/* Auto-derived locations from linked Virvi scenes */}
      {bundle.derived.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">{t('eventLoc.derivedTitle')}</h3>
          <ul className="space-y-2">
            {bundle.derived.map((d) => {
              const href = safeHttpUrl(d.joinUrl)
              return (
                <li
                  key={d.sourceKey}
                  className={`flex flex-wrap items-center justify-between gap-3 rounded-md border px-3 py-2.5 text-sm ${d.hidden ? 'border-gray-800 bg-gray-950/40 opacity-60' : 'border-gray-800 bg-gray-950/80'}`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="inline-block h-2 w-2 rounded-full"
                        style={{ backgroundColor: d.accentColor || '#60a5fa' }}
                        aria-hidden="true"
                      />
                      <span className="font-medium text-white">{d.platformName}</span>
                      <span className="text-gray-300">{d.label}</span>
                      <Badge tone="info">{t('eventLoc.fromLinkedScene', { name: d.sceneName })}</Badge>
                    </div>
                    {href && (
                      <a
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-blue-300 underline underline-offset-2 hover:text-blue-200"
                      >
                        {href} <ArrowUpRightIcon size={11} />
                      </a>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleToggleDerived(d.sourceKey)}
                    className="rounded border border-gray-700 px-2.5 py-1 text-xs text-gray-300 hover:border-gray-500 disabled:opacity-50"
                  >
                    {d.hidden ? t('eventLoc.showOnEvent') : t('eventLoc.hide')}
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {/* Explicit / manual locations */}
      {bundle.explicit.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">{t('eventLoc.addedTitle')}</h3>
          <ul className="space-y-2">
            {bundle.explicit.map((loc, idx) => {
              const href = safeHttpUrl(loc.joinUrl)
              return (
                <li
                  key={loc.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-gray-800 bg-gray-950/80 px-3 py-2.5 text-sm"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="inline-block h-2 w-2 rounded-full"
                        style={{ backgroundColor: loc.accentColor || '#60a5fa' }}
                        aria-hidden="true"
                      />
                      <span className="font-medium text-white">{loc.platformName}</span>
                      {loc.label && <span className="text-gray-300">{loc.label}</span>}
                      {loc.isPrimary && <Badge tone="success">{t('eventLoc.primaryBadge')}</Badge>}
                    </div>
                    {href && (
                      <a
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-blue-300 underline underline-offset-2 hover:text-blue-200"
                      >
                        {href} <ArrowUpRightIcon size={11} />
                      </a>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {!loc.isPrimary && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSetPrimary(idx)}
                        className="rounded border border-gray-700 px-2.5 py-1 text-xs text-gray-300 hover:border-gray-500 disabled:opacity-50"
                      >
                        {t('eventLoc.makePrimary')}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRemoveExplicit(idx)}
                      className="text-xs text-red-400 hover:text-red-300 disabled:opacity-50"
                    >
                      {t('eventLoc.remove')}
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {bundle.derived.length === 0 && bundle.explicit.length === 0 && !showAdd && (
        <p className="text-sm text-gray-500">
          {t('eventLoc.emptyBefore')}<span className="text-gray-300">{t('eventLoc.addLocationBtn')}</span>{t('eventLoc.emptyAfter')}
        </p>
      )}

      {/* Add-location form */}
      {showAdd && (
        <form onSubmit={handleAddLocation} className="space-y-3 rounded-md border border-gray-800 bg-gray-950/60 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-white">{t('eventLoc.addHeading')}</h3>
            <button
              type="button"
              onClick={() => setShowNewWorld((v) => !v)}
              className="text-xs font-medium text-blue-300 hover:text-blue-200"
            >
              {showNewWorld ? t('eventLoc.closeCustomWorld') : t('eventLoc.addCustomWorldBtn')}
            </button>
          </div>

          {showNewWorld ? (
            <div className="space-y-3 rounded-md border border-blue-900/50 bg-blue-950/20 p-3">
              <p className="text-xs text-blue-200">
                {t('eventLoc.customWorldHint')}
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-400">{t('eventLoc.worldNameLabel')}</span>
                  <input
                    type="text"
                    value={newWorldName}
                    onChange={(e) => setNewWorldName(e.target.value)}
                    placeholder={t('eventLoc.worldNamePlaceholder')}
                    className={field}
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-400">{t('eventLoc.homepageLabel')}</span>
                  <input
                    type="url"
                    value={newWorldUrl}
                    onChange={(e) => setNewWorldUrl(e.target.value)}
                    placeholder="https://hyperrealm.example"
                    className={field}
                  />
                </label>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-400">{t('eventLoc.categoryLabel')}</span>
                  <select
                    value={newWorldCategory}
                    onChange={(e) => setNewWorldCategory(e.target.value as MetaversePlatformCategory)}
                    className={field}
                  >
                    {PLATFORM_CATEGORY_ORDER.map((c) => (
                      <option key={c} value={c}>{PLATFORM_CATEGORY_LABELS[c]}</option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-400">{t('eventLoc.joinHintLabel')}</span>
                  <input
                    type="text"
                    value={newWorldHint}
                    onChange={(e) => setNewWorldHint(e.target.value)}
                    placeholder="https://hyperrealm.example/room/..."
                    className={field}
                  />
                </label>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={creatingWorld}
                  onClick={(e) => void handleCreateCustomWorld(e)}
                  className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {creatingWorld ? t('eventLoc.addingWorld') : t('eventLoc.saveSelectWorld')}
                </button>
                <button
                  type="button"
                  onClick={() => setShowNewWorld(false)}
                  className="rounded-md bg-gray-800 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-700"
                >
                  {t('common.cancel')}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-400">{t('eventLoc.searchWorldsLabel')}</span>
                  <input
                    type="search"
                    value={worldQuery}
                    onChange={(e) => setWorldQuery(e.target.value)}
                    placeholder={t('eventLoc.searchWorldsPlaceholder')}
                    className={field}
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-400">{t('eventLoc.worldSelectLabel')}</span>
                  <select
                    aria-label={t('eventLoc.worldSelectAria')}
                    value={selectedSlug}
                    onChange={(e) => setSelectedSlug(e.target.value)}
                    disabled={loadingPlatforms}
                    className={field}
                  >
                    {groupedPlatforms.map((group) => (
                      <optgroup key={group.category} label={group.label}>
                        {group.items.map((p) => (
                          <option key={p.slug} value={p.slug}>
                            {p.name}{p.verified ? '' : t('eventLoc.customSuffix')}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </label>
              </div>

              {selectedSlug === 'decentraland' ? (
                <div className="space-y-3">
                  <div className="flex gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => setDclMode('parcels')}
                      className={`rounded-md border px-3 py-1.5 font-medium ${dclMode === 'parcels' ? 'border-blue-500 bg-blue-600/20 text-blue-200' : 'border-gray-700 text-gray-400 hover:text-white'}`}
                    >
                      {t('eventLoc.dclParcelsBtn')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDclMode('world')}
                      className={`rounded-md border px-3 py-1.5 font-medium ${dclMode === 'world' ? 'border-blue-500 bg-blue-600/20 text-blue-200' : 'border-gray-700 text-gray-400 hover:text-white'}`}
                    >
                      {t('eventLoc.dclWorldBtn')}
                    </button>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block">
                      <span className="mb-1 block text-xs text-gray-400">
                        {dclMode === 'world' ? t('eventLoc.dclWorldName') : t('eventLoc.dclParcelCoords')}
                      </span>
                      <input
                        type="text"
                        value={dclValue}
                        onChange={(e) => setDclValue(e.target.value)}
                        placeholder={dclMode === 'world' ? 'myworld.dcl.eth' : '10,-20'}
                        className={field}
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-xs text-gray-400">{t('eventLoc.placeLabelOpt')}</span>
                      <input
                        type="text"
                        value={locLabel}
                        onChange={(e) => setLocLabel(e.target.value)}
                        placeholder={t('eventLoc.placeLabelPlaceholder')}
                        className={field}
                      />
                    </label>
                  </div>
                  {dclPreview?.joinUrl && (
                    <p className="text-xs text-emerald-300">
                      {t('eventLoc.joinLinkPrefix')} <span className="font-mono">{dclPreview.joinUrl}</span>
                    </p>
                  )}
                </div>
              ) : selectedSlug === 'virvi-ar' || selectedPlatform?.category === 'physical' ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1 block text-xs text-gray-400">{t('eventLoc.venueCityLabel')}</span>
                    <input
                      type="text"
                      value={locLabel}
                      onChange={(e) => setLocLabel(e.target.value)}
                      placeholder={t('eventLoc.venueCityPlaceholder')}
                      className={field}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-xs text-gray-400">{t('eventLoc.mapLinkLabel')}</span>
                    <input
                      type="url"
                      value={locUrl}
                      onChange={(e) => setLocUrl(e.target.value)}
                      placeholder="https://maps.google.com/..."
                      className={field}
                    />
                  </label>
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1 block text-xs text-gray-400">{t('eventLoc.joinUrlLabel')}</span>
                    <input
                      type="url"
                      value={locUrl}
                      onChange={(e) => setLocUrl(e.target.value)}
                      placeholder={selectedPlatform?.joinHint || 'https://...'}
                      className={field}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-xs text-gray-400">{t('eventLoc.roomNameLabel')}</span>
                    <input
                      type="text"
                      value={locLabel}
                      onChange={(e) => setLocLabel(e.target.value)}
                      placeholder={t('eventLoc.roomNamePlaceholder')}
                      className={field}
                    />
                  </label>
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {busy ? t('eventLoc.saving') : t('eventLoc.saveLocation')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => { setShowAdd(false); setError('') }}
                  className="rounded-md bg-gray-800 px-4 py-2 text-sm text-gray-200 hover:bg-gray-700"
                >
                  {t('common.cancel')}
                </button>
              </div>
            </>
          )}
        </form>
      )}

      {status && <p role="status" className="text-xs text-emerald-300">{status}</p>}
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
    </section>
  )
}
