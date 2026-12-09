'use client'
import { useEffect, useState } from 'react'
import type { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { copyName, PRESET_NAME_MAX, presetDisplayName } from '@/lib/presets'
import { liveStatusText, viewerTimezone, type LiveStatus } from '@/lib/preset-schedules'

type Api = ReturnType<typeof useApi>
interface PresetItem { id: string; name: string }

const BTN = 'rounded-md border border-gray-700 px-2.5 py-1 text-xs text-gray-300 hover:border-gray-500 hover:text-white disabled:opacity-50'
const INPUT = 'rounded-md border border-gray-700 bg-gray-950 px-2 py-1 text-sm text-white outline-none focus:border-blue-400'

/**
 * The scene editor's preset bar (LIV-84): which preset is live and which one is being edited (they can differ), and
 * New, Rename, Duplicate, Delete and Make live. Server refusals (e.g. "This is the default preset for venue X") show
 * under the bar.
 */
export function PresetBar({ api, sceneId, presets, activePresetId, editingId, onSelect, onCreated, onRenamed, onDeleted, onMadeLive, schedules = true }: {
  api: Api
  /** false: don't read the schedules for the live line (a trial: schedules are account-only). */
  schedules?: boolean
  sceneId: string
  presets: PresetItem[]
  activePresetId: string | null
  editingId: string | undefined
  onSelect: (id: string) => void
  onCreated: (id: string) => void
  onRenamed: (id: string, name: string) => void
  onDeleted: (id: string) => void
  onMadeLive: (id: string) => void
}) {
  const { t } = useI18n()
  const editing = presets.find((p) => p.id === editingId)
  const [mode, setMode] = useState<null | 'new' | 'rename' | 'delete' | 'live'>(null)
  const [name, setName] = useState('')
  const [copy, setCopy] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const names = presets.map((p) => p.name)
  const [status, setStatus] = useState<LiveStatus | null>(null)

  // Why the live preset is live (LIV-86). Only hosts, co-hosts and editors can read schedules; others see no line.
  useEffect(() => {
    if (!schedules) return
    let gone = false
    const load = () => api.getPresetSchedules(sceneId).then((r) => { if (!gone) setStatus(r.status) }).catch(() => { if (!gone) setStatus(null) })
    load()
    const timer = setInterval(load, 60_000)
    return () => { gone = true; clearInterval(timer) }
  }, [api, sceneId, activePresetId, schedules])
  const statusText = status && liveStatusText(status, (id) => {
    const p = presets.find((x) => x.id === id)
    return p ? presetDisplayName(p.name) : null
  }, viewerTimezone())

  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await work()
      setMode(null)
    } catch (e: any) {
      setError(e?.body?.message || e?.message || t('sceneEd.somethingWrong'))
    } finally {
      setBusy(false)
    }
  }

  const open = (m: typeof mode) => {
    setError('')
    setMode(m)
    if (m === 'new') { setCopy(true); setName(editing ? copyName(editing.name, names) : t('sceneEd.presetNew')) }
    if (m === 'rename' && editing) setName(editing.name)
  }

  const create = () => run(async () => {
    const { preset } = await api.createPreset(sceneId, { name: name.trim(), ...(copy && editing ? { fromPresetId: editing.id } : {}) })
    onCreated(preset.id)
  })
  const rename = () => run(async () => {
    if (!editing) return
    const { preset } = await api.renamePreset(editing.id, name.trim())
    onRenamed(preset.id, preset.name)
  })
  const remove = () => run(async () => {
    if (!editing) return
    await api.deletePreset(editing.id)
    onDeleted(editing.id)
  })
  const makeLive = () => run(async () => {
    if (!editing) return
    await api.activatePreset(editing.id)
    onMadeLive(editing.id)
  })

  const isLive = !!editing && editing.id === activePresetId
  const nameOk = name.trim().length > 0 && name.trim().length <= PRESET_NAME_MAX

  return (
    <div className="mb-4 rounded-lg border border-gray-800 bg-gray-900 px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor="preset-select" className="text-xs font-medium uppercase tracking-wider text-gray-500">{t('sceneEd.presetLabel')}</label>
        <select id="preset-select" value={editingId ?? ''} onChange={(e) => { setMode(null); setError(''); onSelect(e.target.value) }}
          className="rounded-md border border-gray-700 bg-gray-950 px-2 py-1 text-sm text-white">
          {presets.map((p) => (
            <option key={p.id} value={p.id}>{presetDisplayName(p.name)}{p.id === activePresetId ? t('sceneEd.presetLiveSuffix') : ''}</option>
          ))}
        </select>
        {editing && (isLive
          ? <span className="inline-flex items-center gap-1.5 text-xs text-green-400"><span className="h-1.5 w-1.5 rounded-full bg-green-400" />{t('sceneEd.presetLiveHint')}</span>
          : <span className="text-xs text-amber-300">{t('sceneEd.presetNotLiveHint', { name: presetDisplayName(presets.find((p) => p.id === activePresetId)?.name ?? t('sceneEd.presetNothing')) })}</span>)}
        <span className="ml-auto flex flex-wrap gap-2">
          {editing && !isLive && <button type="button" className="rounded-md bg-green-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-green-600 disabled:opacity-50" disabled={busy} onClick={() => open('live')}>{t('sceneEd.presetMakeLive')}</button>}
          <button type="button" className={BTN} disabled={busy} onClick={() => open('new')}>{t('sceneEd.presetNew')}</button>
          {editing && <button type="button" className={BTN} disabled={busy} onClick={() => open('rename')}>{t('sceneEd.presetRename')}</button>}
          {editing && <button type="button" className={BTN} disabled={busy} onClick={() => run(async () => {
            const { preset } = await api.createPreset(sceneId, { name: copyName(editing.name, names), fromPresetId: editing.id })
            onCreated(preset.id)
          })}>{t('sceneEd.presetDuplicate')}</button>}
          {editing && <button type="button" className={`${BTN} hover:border-red-500 hover:text-red-300`} disabled={busy} onClick={() => open('delete')}>{t('sceneEd.presetDelete')}</button>}
        </span>
      </div>

      {statusText && (statusText.why || statusText.next) && (
        <p className="mt-2 flex flex-wrap gap-x-4 text-xs text-gray-400">
          {statusText.why && <span>{statusText.why}</span>}
          {statusText.next && <span>{statusText.next}</span>}
        </p>
      )}

      {mode === 'new' && (
        <form className="mt-3 flex flex-wrap items-center gap-3 border-t border-gray-800 pt-3" onSubmit={(e) => { e.preventDefault(); if (nameOk) void create() }}>
          <input aria-label={t('sceneEd.presetNewNameAria')} className={INPUT} value={name} maxLength={PRESET_NAME_MAX} onChange={(e) => setName(e.target.value)} autoFocus />
          {editing && (
            <span className="flex gap-3 text-sm text-gray-300">
              <label className="flex items-center gap-1.5"><input type="radio" checked={copy} onChange={() => { setCopy(true); setName(copyName(editing.name, names)) }} />{t('sceneEd.presetCopyOf', { name: presetDisplayName(editing.name) })}</label>
              <label className="flex items-center gap-1.5"><input type="radio" checked={!copy} onChange={() => { setCopy(false); setName(t('sceneEd.presetNew')) }} />{t('sceneEd.presetBlank')}</label>
            </span>
          )}
          <button type="submit" className="rounded-md bg-blue-600 px-3 py-1 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50" disabled={busy || !nameOk}>{t('sceneEd.presetCreate')}</button>
          <button type="button" className="text-sm text-gray-400 hover:text-white" onClick={() => setMode(null)}>{t('sceneEd.cancel')}</button>
        </form>
      )}

      {mode === 'rename' && editing && (
        <form className="mt-3 flex flex-wrap items-center gap-3 border-t border-gray-800 pt-3" onSubmit={(e) => { e.preventDefault(); if (nameOk) void rename() }}>
          <input aria-label={t('sceneEd.presetNameAria')} className={INPUT} value={name} maxLength={PRESET_NAME_MAX} onChange={(e) => setName(e.target.value)} autoFocus />
          <button type="submit" className="rounded-md bg-blue-600 px-3 py-1 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50" disabled={busy || !nameOk}>{t('common.save')}</button>
          <button type="button" className="text-sm text-gray-400 hover:text-white" onClick={() => setMode(null)}>{t('sceneEd.cancel')}</button>
        </form>
      )}

      {mode === 'delete' && editing && (
        <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-gray-800 pt-3 text-sm text-gray-300">
          {t('sceneEd.presetDeletePrompt', { name: presetDisplayName(editing.name) })}
          <button type="button" className="rounded-md bg-red-600 px-3 py-1 text-sm font-medium text-white hover:bg-red-500 disabled:opacity-50" disabled={busy} onClick={() => void remove()}>{t('sceneEd.presetDelete')}</button>
          <button type="button" className="text-gray-400 hover:text-white" onClick={() => setMode(null)}>{t('sceneEd.cancel')}</button>
        </div>
      )}

      {mode === 'live' && editing && (
        <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-gray-800 pt-3 text-sm text-gray-300">
          {t('sceneEd.presetMakeLivePrompt', { name: presetDisplayName(editing.name) })}
          <button type="button" className="rounded-md bg-green-700 px-3 py-1 text-sm font-medium text-white hover:bg-green-600 disabled:opacity-50" disabled={busy} onClick={() => void makeLive()}>{t('sceneEd.presetMakeLive')}</button>
          <button type="button" className="text-gray-400 hover:text-white" onClick={() => setMode(null)}>{t('sceneEd.cancel')}</button>
        </div>
      )}

      {error && <p role="alert" className="mt-2 text-sm text-red-400">{error}</p>}
    </div>
  )
}
