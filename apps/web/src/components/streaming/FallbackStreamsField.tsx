'use client'
// A video screen's fallback list (LIV-163): community streams to show, in order, while its own stream is off.
import { useEffect, useState } from 'react'
import { COMMUNITY_RATINGS, type CommunityRating, type CommunityStreamListing } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { fallbackRows, moveItem } from '@/lib/community-streams'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

export function FallbackStreamsField({ value, onChange, liveOn, sceneId }: { value: string[]; onChange: (ids: string[]) => void; liveOn: boolean; sceneId: string }) {
  const { t } = useI18n()
  const api = useApi()
  const [all, setAll] = useState<CommunityStreamListing[] | null>(null)
  // The scene's rating limit (LIV-163): the list offers, and screens play, nothing rated above it
  const [maxRating, setMaxRating] = useState<CommunityRating | null>(null)
  const [ratingError, setRatingError] = useState<string | null>(null)
  const localizedRating = (r: CommunityRating) => t(`communityStreams.rating.${r}` as MessageKey)
  useEffect(() => {
    let live = true
    api.getScene(sceneId).then((r: any) => { if (live) setMaxRating((r?.scene ?? r)?.communityMaxRating ?? 'all') }).catch(() => { if (live) setMaxRating('all') })
    return () => { live = false }
  }, [api, sceneId])
  useEffect(() => {
    if (!maxRating) return
    let live = true
    api.listCommunityStreams(maxRating).then((r) => { if (live) setAll(r.streams) }).catch(() => { if (live) setAll([]) })
    return () => { live = false }
  }, [api, maxRating])
  const chooseRating = async (r: CommunityRating) => {
    setRatingError(null)
    const prev = maxRating
    setMaxRating(r)
    try { await api.updateScene(sceneId, { communityMaxRating: r }) } catch { setMaxRating(prev); setRatingError(t('fallbackStreams.ratingError')) }
  }
  const rows = fallbackRows(value, all).map((r) => {
    if (r.name === 'Not shown here') {
      return { ...r, name: t('fallbackStreams.notShownHere'), note: t('fallbackStreams.skippedNote') }
    }
    if (r.name === 'Loading…') {
      return { ...r, name: t('fallbackStreams.loading') }
    }
    return { ...r, note: r.live ? t('fallbackStreams.liveNow') : r.note }
  })
  const addable = (all ?? []).filter((s) => !value.includes(s.id))

  return (
    <div className="space-y-2">
      <span className="text-xs text-gray-500">{t('fallbackStreams.heading')}</span>
      <p className="text-xs text-gray-400">
        {t('fallbackStreams.desc')}
        {!liveOn && t('fallbackStreams.liveOnlyNote')}
      </p>
      <label className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
        {t('fallbackStreams.maxRatingLabel')}
        <select value={maxRating ?? 'all'} disabled={!maxRating} onChange={(e) => chooseRating(e.target.value as CommunityRating)}
          className="rounded border border-gray-800 bg-gray-950 px-2 py-1 text-xs text-white outline-none focus:border-blue-400">
          {COMMUNITY_RATINGS.map((r) => <option key={r} value={r}>{localizedRating(r)}</option>)}
        </select>
      </label>
      {ratingError && <p role="alert" className="text-xs text-red-300">{ratingError}</p>}
      {rows.length > 0 && (
        <ol className="space-y-1">
          {rows.map((r, i) => (
            <li key={r.id} className="flex items-center gap-2 rounded-md border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm">
              <span className="w-5 text-xs text-gray-500">{i + 1}.</span>
              <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${r.live ? 'bg-green-400' : 'bg-gray-500'}`} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-gray-200">{r.name}{r.note && <span className="text-gray-400"> · {r.note}</span>}</span>
              <button type="button" disabled={i === 0} onClick={() => onChange(moveItem(value, i, -1))} aria-label={t('fallbackStreams.moveUpAria', { name: r.name })} className="rounded px-1.5 text-gray-400 hover:text-white disabled:opacity-30">↑</button>
              <button type="button" disabled={i === rows.length - 1} onClick={() => onChange(moveItem(value, i, 1))} aria-label={t('fallbackStreams.moveDownAria', { name: r.name })} className="rounded px-1.5 text-gray-400 hover:text-white disabled:opacity-30">↓</button>
              <button type="button" onClick={() => onChange(value.filter((id) => id !== r.id))} aria-label={t('fallbackStreams.removeAria', { name: r.name })} className="rounded px-1.5 text-xs text-red-400 hover:text-red-300">{t('fallbackStreams.removeBtn')}</button>
            </li>
          ))}
        </ol>
      )}
      {addable.length > 0 ? (
        <select value="" aria-label={t('fallbackStreams.addAria')} onChange={(e) => { if (e.target.value) onChange([...value, e.target.value]) }}
          className="rounded border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400">
          <option value="">{t('fallbackStreams.addPlaceholder')}</option>
          {addable.map((s) => <option key={s.id} value={s.id}>{s.name} · {localizedRating(s.rating)}{s.live ? ` · ${t('fallbackStreams.liveNow')}` : ''}</option>)}
        </select>
      ) : all && all.length === 0 ? (
        <p className="text-xs text-gray-500">{t('fallbackStreams.emptyHint')}</p>
      ) : null}
    </div>
  )
}
