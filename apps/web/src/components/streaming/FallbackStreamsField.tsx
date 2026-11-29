'use client'
// A video screen's fallback list (LIV-163): community streams to show, in order, while its own stream is off.
import { useEffect, useState } from 'react'
import type { CommunityStreamListing } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { fallbackRows, moveItem, ratingLabel } from '@/lib/community-streams'

export function FallbackStreamsField({ value, onChange, liveOn }: { value: string[]; onChange: (ids: string[]) => void; liveOn: boolean }) {
  const api = useApi()
  const [all, setAll] = useState<CommunityStreamListing[] | null>(null)
  useEffect(() => {
    let live = true
    api.listCommunityStreams().then((r) => { if (live) setAll(r.streams) }).catch(() => { if (live) setAll([]) })
    return () => { live = false }
  }, [api])
  const rows = fallbackRows(value, all)
  const addable = (all ?? []).filter((s) => !value.includes(s.id))

  return (
    <div className="space-y-2">
      <span className="text-xs text-gray-500">When my stream is off</span>
      <p className="text-xs text-gray-400">
        Community streams to show instead, first live one first. After them the screen shows its off-air content below.
        {!liveOn && ' They play only while live streaming is on for this screen.'}
      </p>
      {rows.length > 0 && (
        <ol className="space-y-1">
          {rows.map((r, i) => (
            <li key={r.id} className="flex items-center gap-2 rounded-md border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm">
              <span className="w-5 text-xs text-gray-500">{i + 1}.</span>
              <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${r.live ? 'bg-green-400' : 'bg-gray-500'}`} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-gray-200">{r.name}{r.note && <span className="text-gray-400"> · {r.note}</span>}</span>
              <button type="button" disabled={i === 0} onClick={() => onChange(moveItem(value, i, -1))} aria-label={`Move ${r.name} up`} className="rounded px-1.5 text-gray-400 hover:text-white disabled:opacity-30">↑</button>
              <button type="button" disabled={i === rows.length - 1} onClick={() => onChange(moveItem(value, i, 1))} aria-label={`Move ${r.name} down`} className="rounded px-1.5 text-gray-400 hover:text-white disabled:opacity-30">↓</button>
              <button type="button" onClick={() => onChange(value.filter((id) => id !== r.id))} aria-label={`Remove ${r.name}`} className="rounded px-1.5 text-xs text-red-400 hover:text-red-300">Remove</button>
            </li>
          ))}
        </ol>
      )}
      {addable.length > 0 ? (
        <select value="" aria-label="Add a community stream" onChange={(e) => { if (e.target.value) onChange([...value, e.target.value]) }}
          className="rounded border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400">
          <option value="">Add a community stream…</option>
          {addable.map((s) => <option key={s.id} value={s.id}>{s.name} · {ratingLabel(s.rating)}{s.live ? ' · live now' : ''}</option>)}
        </select>
      ) : all && all.length === 0 ? (
        <p className="text-xs text-gray-500">No community streams yet. Browse and share them on the Streaming page.</p>
      ) : null}
    </div>
  )
}
