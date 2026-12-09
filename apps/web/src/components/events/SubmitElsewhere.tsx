'use client'
// Prepared "Submit on <platform>" hand-off for platforms without a create-event API (LIV-90).
import { useEffect, useMemo, useState } from 'react'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import type { EventLocationsBundle, MetaversePlatform } from '@/lib/event-locations'
import { formatEventSubmissionCopy, submitTargetsForEvent, type SubmissionEventInput, type SubmitLocationLike } from '@/lib/submit-elsewhere'
import { safeHttpUrl } from '@/lib/safe-url'
import { ArrowUpRightIcon } from '@/components/icons'

export function SubmitElsewhere({
  eventId,
  event,
  locationsBundle,
  onLinked,
}: {
  eventId: string
  event: SubmissionEventInput
  locationsBundle: EventLocationsBundle | null
  onLinked: () => void
}) {
  const { t } = useI18n()
  const api = useApi()
  const [open, setOpen] = useState(false)
  const [registry, setRegistry] = useState<MetaversePlatform[]>([])
  const locations = useMemo<SubmitLocationLike[]>(() => {
    if (!locationsBundle) return []
    return [
      ...locationsBundle.explicit,
      ...locationsBundle.derived.filter((d) => !d.hidden),
    ]
  }, [locationsBundle])

  useEffect(() => {
    if (!open || registry.length > 0) return
    api.getPlatforms()
      .then((r) => setRegistry(r.platforms ?? []))
      .catch(() => {})
  }, [api, open, registry.length])

  const targets = useMemo(() => submitTargetsForEvent(locations, registry), [locations, registry])
  const [selectedSlug, setSelectedSlug] = useState<string>(targets[0]?.slug ?? 'second-life')
  useEffect(() => {
    if (targets.length && !targets.some((item) => item.slug === selectedSlug)) {
      setSelectedSlug(targets[0].slug)
    }
  }, [targets, selectedSlug])

  const target = targets.find((item) => item.slug === selectedSlug) ?? targets[0]
  const matchingLocation = useMemo(() => {
    if (!target) return locations[0] ?? null
    return locations.find((l) => l.platformSlug === target.slug || (target.slug === 'second-life' && l.platformSlug === 'secondlife')) ?? locations[0] ?? null
  }, [locations, target])

  const copyText = useMemo(() => formatEventSubmissionCopy(event, matchingLocation), [event, matchingLocation])
  const [copied, setCopied] = useState(false)
  const [listingUrl, setListingUrl] = useState('')
  const [linking, setLinking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)

  const copyDetails = async () => {
    try {
      await navigator.clipboard.writeText(copyText)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setError(t('submitElsewhere.copyError'))
    }
  }

  const handleLink = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = listingUrl.trim()
    if (!trimmed || !target) return
    setLinking(true)
    setError(null)
    setStatus(null)
    try {
      await api.linkEventListing(eventId, {
        url: trimmed,
        platform: target.slug,
        relation: 'published',
        manual: true,
      })
      setListingUrl('')
      setStatus(t('submitElsewhere.linkedStatus', { platform: target.name }))
      onLinked()
    } catch (err: any) {
      setError(err?.body?.message ?? t('submitElsewhere.linkError'))
    } finally {
      setLinking(false)
    }
  }

  const submitHref = safeHttpUrl(target?.submitUrl)

  return (
    <section aria-labelledby="submit-elsewhere-heading" className="rounded-lg border border-gray-800 bg-gray-900 p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="submit-elsewhere-heading" className="text-lg font-semibold">{t('submitElsewhere.title')}</h2>
          <p className="text-gray-400">{t('submitElsewhere.subtitle')}</p>
        </div>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-gray-200 hover:border-gray-600 hover:text-white"
        >
          {open ? t('submitElsewhere.hide') : t('submitElsewhere.prepare')}
        </button>
      </div>

      {open && target && (
        <div className="mt-4 space-y-4 border-t border-gray-800 pt-4">
          <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-[200px] flex-1">
              <span className="mb-1 block text-xs text-gray-400">{t('submitElsewhere.platform')}</span>
              <select
                value={target.slug}
                onChange={(e) => { setSelectedSlug(e.target.value); setStatus(null); setError(null) }}
                className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-white outline-none focus:border-blue-400"
              >
                {targets.map((item) => (
                  <option key={item.slug} value={item.slug}>{item.name}</option>
                ))}
              </select>
            </label>
            {submitHref && (
              <a
                href={submitHref}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-blue-500/40 bg-blue-950/30 px-3 py-2 text-blue-200 underline underline-offset-2 hover:bg-blue-950/60"
              >
                {t('submitElsewhere.submitOn', { platform: target.name })} <ArrowUpRightIcon size={12} />
              </a>
            )}
          </div>
          <p className="text-xs text-gray-400">{target.note}</p>

          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label htmlFor="submit-elsewhere-copy" className="text-xs text-gray-400">{t('submitElsewhere.preparedLabel')}</label>
              <button
                type="button"
                onClick={copyDetails}
                className="rounded-md bg-gray-800 px-2.5 py-1 text-xs text-gray-100 hover:bg-gray-700"
              >
                {copied ? t('submitElsewhere.copied') : t('submitElsewhere.copyDetails')}
              </button>
            </div>
            <textarea
              id="submit-elsewhere-copy"
              readOnly
              rows={6}
              value={copyText}
              className="w-full rounded-md border border-gray-800 bg-gray-950 p-3 font-mono text-xs text-gray-200 outline-none focus:border-blue-400"
            />
          </div>

          <form onSubmit={handleLink} className="space-y-2">
            <label htmlFor="submit-elsewhere-url" className="block text-xs text-gray-400">
              {t('submitElsewhere.pasteUrlLabel', { platform: target.name })}
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id="submit-elsewhere-url"
                type="url"
                value={listingUrl}
                onChange={(e) => setListingUrl(e.target.value)}
                placeholder={t('submitElsewhere.urlPlaceholder', { platform: target.name })}
                className="min-w-[220px] flex-1 rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-white outline-none focus:border-blue-400"
              />
              <button
                type="submit"
                disabled={linking || !listingUrl.trim()}
                className="rounded-md bg-blue-600 px-3 py-2 text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {linking ? t('submitElsewhere.linking') : t('submitElsewhere.linkListing')}
              </button>
            </div>
            {status && <p role="status" className="text-emerald-300">{status}</p>}
            {error && <p role="alert" className="text-red-300">{error}</p>}
          </form>
        </div>
      )}
    </section>
  )
}
