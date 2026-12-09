'use client'
import { useEffect, useState } from 'react'
import { FRAME_STYLE_HINTS, FRAME_SWATCHES, FRAME_THICKNESS, type FrameSettings, type FrameStyle } from '@virvixr/shared'
import { ColorSwatches } from './ColorSwatches'
import { FRAME_CHOICES, frameChoiceOf, frameFormOf, frameSaved, pickFrameChoice, thicknessFrom, type FrameChoice } from '@/lib/frames'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'

const BTN = 'rounded-md border border-gray-700 px-2.5 py-1 text-xs text-gray-300 hover:border-gray-500 hover:text-white disabled:opacity-50'

const CHOICE_KEYS: Record<FrameChoice, MessageKey> = {
  none: 'sceneEd.frameStyle.none',
  thin: 'sceneEd.frameStyle.thin',
  classic: 'sceneEd.frameStyle.classic',
  gallery: 'sceneEd.frameStyle.gallery',
}

const HINT_KEYS: Record<FrameStyle, MessageKey> = {
  thin: 'sceneEd.frameHint.thin',
  classic: 'sceneEd.frameHint.classic',
  gallery: 'sceneEd.frameHint.gallery',
}

const SWATCH_KEYS: Record<string, MessageKey> = {
  '#1c1c1c': 'sceneEd.swatch.black',
  '#f2f2f2': 'sceneEd.swatch.white',
  '#6b4a2b': 'sceneEd.swatch.wood',
  '#b08850': 'sceneEd.swatch.oak',
  '#c9a227': 'sceneEd.swatch.gold',
  '#a8a9ad': 'sceneEd.swatch.silver',
}

/**
 * A frame around the picture or screen (LIV-129): None, Thin, Classic or Gallery, its colour and thickness.
 * Every copy of the item gets it; it shows in-world as soon as it's saved.
 */
export function FrameField({ properties, onSave }: {
  properties: Record<string, any>
  /** Saves the element's properties whole (the frame with the rest). */
  onSave: (properties: Record<string, unknown>) => Promise<void> | void
}) {
  const { t } = useI18n()
  const saved = properties.frame
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState<FrameSettings>(() => frameFormOf(saved))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const savedKey = JSON.stringify(saved ?? null)
  useEffect(() => { if (!editing) setForm(frameFormOf(saved)) }, [savedKey, editing]) // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    const r = frameSaved(properties, form)
    if (!r.ok) return setError(r.error)
    setBusy(true)
    setError('')
    try {
      await onSave(r.properties)
      setEditing(false)
    } catch (e: any) {
      setError(e?.body?.message || e?.message || t('sceneEd.frameErrSave'))
    } finally {
      setBusy(false)
    }
  }

  const localizedSummary = (() => {
    const f = frameFormOf(saved)
    if (!f.enabled) return t('sceneEd.frameStyle.none')
    const colorName = SWATCH_KEYS[f.color] ? t(SWATCH_KEYS[f.color]) : (FRAME_SWATCHES.find((s) => s.color === f.color)?.label ?? f.color)
    return `${t(CHOICE_KEYS[f.style])} · ${colorName} · ${f.thickness}%`
  })()

  if (!editing) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
        <span>{t('sceneEd.frameLabel')} <span className="text-gray-200">{localizedSummary}</span></span>
        <button type="button" className={BTN} onClick={() => { setForm(frameFormOf(saved)); setError(''); setEditing(true) }}>{t('sceneEd.editBtn')}</button>
      </div>
    )
  }

  const choice = frameChoiceOf(form)
  return (
    <div className="space-y-3 rounded-md border border-gray-800 bg-gray-950 p-3 text-sm text-gray-300">
      <div className="space-y-1">
        <div role="radiogroup" aria-label={t('sceneEd.frameStyleAria')} onKeyDown={rovingKeys} className="flex flex-wrap gap-1">
          {FRAME_CHOICES.map((c, i) => (
            <button key={c.choice} type="button" role="radio" aria-checked={choice === c.choice} tabIndex={rovingTabIndex(choice === c.choice, i, FRAME_CHOICES.some((x) => x.choice === choice))}
              onClick={() => setForm((f) => pickFrameChoice(f, c.choice))}
              className={`rounded-md border px-3 py-1 text-xs ${choice === c.choice ? 'border-blue-500 bg-blue-600/20 text-white' : 'border-gray-700 text-gray-300 hover:border-gray-500'}`}>
              {t(CHOICE_KEYS[c.choice])}
            </button>
          ))}
        </div>
        <p className="text-xs text-gray-500">{form.enabled ? (HINT_KEYS[form.style] ? t(HINT_KEYS[form.style]) : FRAME_STYLE_HINTS[form.style]) : t('sceneEd.noFrameHint')}</p>
      </div>
      {form.enabled && (
        <>
          <ColorSwatches value={form.color} onChange={(color) => setForm((f) => ({ ...f, color }))} />
          <label className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-gray-500">{t('sceneEd.thicknessLabel')}</span>
            <input type="range" min={FRAME_THICKNESS.min} max={FRAME_THICKNESS.max} step={FRAME_THICKNESS.step} value={form.thickness}
              onChange={(e) => { const th = thicknessFrom(e.target.value); if (th !== null) setForm((f) => ({ ...f, thickness: th })) }}
              className="w-40 accent-blue-500" />
            <span className="w-10 text-xs text-gray-200">{form.thickness}%</span>
            <span className="text-xs text-gray-500">{t('sceneEd.thicknessHint')}</span>
          </label>
        </>
      )}
      {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
      <div className="flex gap-2">
        <button type="button" className="rounded-md bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50" disabled={busy} onClick={() => void save()}>{t('common.save')}</button>
        <button type="button" className={BTN} onClick={() => { setEditing(false); setError('') }}>{t('sceneEd.cancel')}</button>
      </div>
    </div>
  )
}
