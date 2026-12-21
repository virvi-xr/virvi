'use client'

import { useEffect, useRef, useState } from 'react'
import { DCL_STREAM_SRC, validBookingSource } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { bookingChanges, type BookingElement, type BookingPreset } from '@/lib/booking-preset'
import { useI18n } from '@/lib/i18n/context'
import { BroadcastIcon, MediaIcon } from '@/components/icons'
import { MediaPicker } from '@/components/MediaPicker'
import { Badge, Breadcrumbs, Skeleton } from '@/components/ui'

const ACTION = 'rounded-md bg-gray-800 px-3 py-2 text-xs font-medium text-gray-100 hover:bg-gray-700'

function accessEnded(error: unknown) {
  const status = (error as { status?: number })?.status
  return status === 403 || status === 404 || status === 410
}

/** Resolve this particular booking on the server, even when the renter has other roles at the venue. */
export function BookingPresetEditor({ bookingId }: { bookingId: string }) {
  const { t } = useI18n()
  const api = useApi()
  const [preset, setPreset] = useState<BookingPreset | null>(null)
  const [failed, setFailed] = useState<'bookingPreset.unavailable' | 'bookingPreset.loadError' | null>(null)
  const [attempt, setAttempt] = useState(0)
  const revision = useRef(0)

  function onSaved(next: BookingElement) {
    // Ignore any refresh that started before this save finished.
    revision.current++
    setPreset(prev => prev && { ...prev, elements: prev.elements.map(e => e.id === next.id ? next : e) })
  }

  useEffect(() => {
    const refresh = async () => {
      const request = ++revision.current
      try {
        const result = await api.getBookingPreset(bookingId)
        if (request === revision.current) {
          setPreset(result.preset)
          setFailed(null)
        }
      } catch (error) {
        if (request !== revision.current) return
        if (accessEnded(error)) {
          setPreset(null)
          setFailed('bookingPreset.unavailable')
        } else setFailed('bookingPreset.loadError')
      }
    }
    void refresh()
    // Activation and expiry happen on the server. Keep unsaved fields mounted through those checks.
    const timer = setInterval(refresh, 30_000)
    return () => { revision.current++; clearInterval(timer) }
  }, [api, bookingId, attempt])

  return (
    <div className="mx-auto max-w-3xl">
      <Breadcrumbs crumbs={[{ href: '/virvi-cities/#bookings', label: t('venuePage.myBookings') }, t('bookingPreset.edit')]} />
      {failed && (
        <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 text-sm text-red-300">
          {t(failed)}
          <button type="button" className={ACTION} onClick={() => setAttempt(n => n + 1)}>{t('bookingPreset.retry')}</button>
        </div>
      )}
      {preset ? <BookingPresetPanel bookingId={bookingId} preset={preset} onSaved={onSaved} /> : !failed && <Skeleton rows={2} />}
    </div>
  )
}

type EditorProps = { bookingId: string; onSaved: (element: BookingElement) => void }

export function BookingPresetPanel({ bookingId, preset, onSaved }: EditorProps & { preset: BookingPreset }) {
  const { t, formatDateTime, locale } = useI18n()
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <>
      <header className="mb-5 space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="break-words text-3xl font-bold tracking-tight text-white">{preset.title}</h1>
          <Badge tone={preset.active ? 'success' : 'info'}>{t(preset.active ? 'bookingPreset.live' : 'bookingPreset.preparing')}</Badge>
        </div>
        <p className="text-sm text-gray-300">
          <strong className="text-white">{preset.venueName}</strong>{' · '}
          {dates.formatRange(new Date(preset.startsAt), new Date(preset.endsAt))} ({dates.resolvedOptions().timeZone})
        </p>
        <p className="max-w-prose text-sm leading-relaxed text-gray-300" role="status">
          {preset.active ? t('bookingPreset.liveHint') : t('bookingPreset.prepHint', { from: formatDateTime(preset.liveFrom) })}{' '}
          {t('bookingPreset.restore', { until: formatDateTime(preset.liveUntil) })}
        </p>
      </header>
      {preset.elements.length === 0 ? (
        <p className="text-sm text-gray-400">{t('bookingPreset.empty')}</p>
      ) : (
        <div className="divide-y divide-gray-800 rounded-lg border border-gray-800 bg-gray-900">
          {preset.elements.map(element => (
            <ElementEditor key={element.id} bookingId={bookingId} element={element} onSaved={onSaved} />
          ))}
        </div>
      )}
    </>
  )
}

function ElementEditor({ bookingId, element, onSaved }: EditorProps & { element: BookingElement }) {
  const api = useApi()
  const { t } = useI18n()
  const [draftSource, setDraftSource] = useState<string>()
  const [draftEnabled, setDraftEnabled] = useState<boolean>()
  const [picking, setPicking] = useState(false)
  const [status, setStatus] = useState<'saving' | 'saved' | 'failed' | 'unavailable' | null>(null)
  const source = draftSource ?? (element.type === 'video' ? element.liveSrc : element.textureSrc)
  const enabled = draftEnabled ?? (element.type === 'video' && element.enableLiveStream)
  const patch = bookingChanges(element, source, enabled)
  const invalid = patch && ('textureSrc' in patch || 'liveSrc' in patch || patch.enableLiveStream) && !validBookingSource(element.type, source.trim())

  function changeSource(url: string) {
    setDraftSource(url)
    setStatus(null)
  }
  async function save() {
    if (!patch || invalid || status === 'saving') return
    setStatus('saving')
    try {
      const result = await api.updateBookingElement(bookingId, element.id, patch)
      onSaved(result.element)
      setDraftSource(undefined)
      setDraftEnabled(undefined)
      setStatus('saved')
    } catch (error) {
      setStatus(accessEnded(error) ? 'unavailable' : 'failed')
    }
  }

  return (
    <fieldset disabled={status === 'saving'} aria-label={element.name} className="min-w-0 space-y-3 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex min-w-0 items-center gap-2 font-semibold text-white">
          {element.type === 'video' ? <BroadcastIcon className="shrink-0 text-accent" /> : <MediaIcon className="shrink-0 text-accent" />}
          <span className="break-words">{element.name}</span>
        </h2>
        {element.type === 'video' && (
          <label className="flex items-center gap-2 text-sm text-gray-200">
            <input type="checkbox" className="size-4 accent-accent" checked={enabled}
              onChange={e => { setDraftEnabled(e.target.checked); setStatus(null) }} />
            {t('bookingPreset.enabled')}
          </label>
        )}
      </div>
      <label className="block space-y-1 text-xs text-gray-300">
        <span>{t(element.type === 'video' ? 'bookingPreset.video' : 'bookingPreset.image')}</span>
        <input type="url" dir="ltr" maxLength={4096} placeholder="https://" autoComplete="off" spellCheck={false} value={source}
          onChange={e => changeSource(e.target.value)} aria-invalid={!!invalid}
          className="block w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white focus:border-accent" />
      </label>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {element.type === 'video' ? (
          <button type="button" className={ACTION} onClick={() => changeSource(DCL_STREAM_SRC)}>{t('bookingPreset.useDcl')}</button>
        ) : (
          <button type="button" className={ACTION} onClick={() => setPicking(true)}>{t('mediaPicker.titleMine')}</button>
        )}
        <div className="flex items-center gap-3">
          {status === 'saved' && <span role="status" className="text-xs text-green-300">{t('bookingPreset.saved')}</span>}
          <button type="button" onClick={save} disabled={!patch || !!invalid || status === 'saving'}
            className="rounded-md bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">
            {t(status === 'saving' ? 'ui.saving' : 'ui.save')}
          </button>
        </div>
      </div>
      {invalid && <p role="alert" className="text-sm text-red-300">{t(element.type === 'video' ? 'bookingPreset.badVideo' : 'bookingPreset.badImage')}</p>}
      {status === 'failed' && <p role="alert" className="text-sm text-red-300">{t('bookingPreset.saveError')}</p>}
      {status === 'unavailable' && <p role="alert" className="text-sm text-red-300">{t('bookingPreset.unavailable')}</p>}
      {picking && <MediaPicker api={api} accept="image/png,image/jpeg,image/webp" onClose={() => setPicking(false)}
        onSelect={url => { changeSource(url); setPicking(false) }} />}
    </fieldset>
  )
}
