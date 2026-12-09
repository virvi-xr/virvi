'use client'
import { useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { selectorOptions } from '@virvixr/shared'
import { ACTIONS_PER_RULE, CLICKABLE, ITEM_WHEN, SELECTOR, SLIDER, describeRule, volumeTargets, brightnessTargets, localTimeZone, ruleTargets, timeZones, triggerFor, whenChoices, type DraftWhen, type RuleAction, type SceneRule } from '@/lib/scene-rules'

interface El { id: string; name: string; type: string; properties?: any }
interface Preset { id: string; name: string }

const SELECT = 'rounded border border-gray-800 bg-gray-950 px-2 py-1.5 text-sm text-white outline-none focus:border-blue-400'

type Draft = { name: string; widgetId: string; when: DraftWhen; timezone: string; forClicker: boolean; actions: RuleAction[] }

/** Scene rules (LIV-196): "when this widget does this, do that", for the preset being edited. */
export function SceneRules({ presetId, elements, presets }: { presetId: string; elements: El[]; presets: Preset[] }) {
  const { t } = useI18n()
  const api = useApi()
  const [rules, setRules] = useState<SceneRule[] | null>(null)
  const [limit, setLimit] = useState(50)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const widgets = elements.filter((e) => e.type === 'widget' && Number(e.properties?.controlType ?? 0) !== 0)
  const clickables = elements.filter((e) => CLICKABLE.has(e.type))
  const targets = ruleTargets(elements)
  const loud = volumeTargets(elements)
  const bright = brightnessTargets(elements)
  const poolFor = (type: RuleAction['type']) => (type === 'volume' ? loud : type === 'brightness' ? bright : targets)
  const isItem = (id: string) => clickables.some((c) => c.id === id)
  const choicesFor = (id: string) => (isItem(id) ? ITEM_WHEN : whenChoices(widgetType(id)))

  const load = async () => {
    try { const r = await api.getPresetRules(presetId); setRules(r.rules); setLimit(r.limit); setError(null) } catch (e: any) { setError(e?.message ?? t('sceneEd.rulesErrLoad')) }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setDraft(null); load() }, [presetId])

  const widgetType = (id: string) => Number(widgets.find((w) => w.id === id)?.properties?.controlType ?? 0)
  const start = () => {
    const w = widgets[0] ?? clickables[0]
    if (!w) return
    setDraft({ name: '', widgetId: w.id, when: choicesFor(w.id)[0].value, timezone: localTimeZone(), forClicker: false, actions: [targets[0] ? { type: 'show', elementId: targets[0].id } : { type: 'preset', presetId: presets[0]?.id ?? '' }] })
  }
  const save = async () => {
    if (!draft) return
    setBusy(true)
    try {
      await api.createRule(presetId, { name: draft.name.trim(), trigger: triggerFor(draft.widgetId, draft.when, draft.timezone, draft.forClicker), actions: draft.actions })
      setDraft(null)
      await load()
    } catch (e: any) { setError(e?.message ?? t('sceneEd.rulesErrSave')) } finally { setBusy(false) }
  }
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try { await fn(); await load() } catch (e: any) { setError(e?.message ?? t('sceneEd.stateErrSave')) } finally { setBusy(false) }
  }
  // A volume action takes the slider's value: only offered for a Slider's change
  const fromSlider = !!draft && !isItem(draft.widgetId) && widgetType(draft.widgetId) === SLIDER
  const fromSelector = !!draft && !isItem(draft.widgetId) && widgetType(draft.widgetId) === SELECTOR
  const selectorOpts = draft && fromSelector ? selectorOptions(widgets.find((w) => w.id === draft.widgetId)?.properties) : []
  const chooseAction = (): RuleAction => ({ type: 'choose', choices: selectorOpts.map((o) => ({ option: o, elementId: targets[0]?.id ?? '' })) })
  const setAction = (i: number, a: RuleAction) => setDraft((d) => d && { ...d, actions: d.actions.map((x, j) => (j === i ? a : x)) })

  return (
    <section aria-labelledby="rules-heading" className="mt-6 rounded-lg border border-gray-800 bg-gray-900 p-4">
      <div className="mb-1 flex items-center justify-between">
        <h2 id="rules-heading" className="text-sm font-medium text-gray-300">{t('sceneEd.rulesTitle')}</h2>
        {!draft && (widgets.length > 0 || clickables.length > 0) && rules && rules.length < limit && (
          <button type="button" onClick={start} className="rounded bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-500">{t('sceneEd.rulesAddBtn')}</button>
        )}
      </div>
      <p className="mb-3 text-sm text-gray-400">
        {t('sceneEd.rulesDesc')}
      </p>
      {error && <p role="alert" className="mb-3 text-sm text-red-300">{error}</p>}
      {widgets.length === 0 && clickables.length === 0 && <p className="text-sm text-gray-400">{t('sceneEd.rulesNeedFirst')}</p>}

      {draft && (
        <div className="mb-4 space-y-3 rounded border border-gray-800 p-3">
          <div className="flex flex-wrap items-center gap-2 text-sm text-gray-300">
            <span>{t('sceneEd.rulesWhen')}</span>
            <select aria-label={t('sceneEd.rulesWidgetOrItemAria')} className={SELECT} value={draft.widgetId}
              onChange={(e) => {
                const id = e.target.value
                const slider = !isItem(id) && widgetType(id) === SLIDER
                const selector = !isItem(id) && widgetType(id) === SELECTOR
                const actions = draft.actions.map((a): RuleAction =>
                  (!slider && (a.type === 'volume' || a.type === 'brightness')) || (!selector && a.type === 'choose')
                    ? { type: 'show', elementId: targets[0]?.id ?? '' }
                    : a)
                setDraft({ ...draft, widgetId: id, when: choicesFor(id)[0].value, actions })
              }}>
              {widgets.length > 0 && <optgroup label={t('sceneEd.rulesGroupWidgets')}>{widgets.map((w) => <option key={w.id} value={w.id}>{w.name || 'Widget'}</option>)}</optgroup>}
              {clickables.length > 0 && <optgroup label={t('sceneEd.rulesGroupClickables')}>{clickables.map((c) => <option key={c.id} value={c.id}>{c.name || c.type}</option>)}</optgroup>}
            </select>
            <select aria-label={t('sceneEd.rulesWhenItAria')} className={SELECT} value={draft.when} onChange={(e) => setDraft({ ...draft, when: e.target.value as DraftWhen })}>
              {choicesFor(draft.widgetId).map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
            {draft.when === 'time' && (
              <select aria-label={t('sceneEd.rulesTimezoneAria')} className={SELECT} value={draft.timezone} onChange={(e) => setDraft({ ...draft, timezone: e.target.value })}>
                {timeZones().map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}
              </select>
            )}
          </div>
          {draft.actions.map((a, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 text-sm text-gray-300">
              <span>{i === 0 ? t('sceneEd.rulesDo') : t('sceneEd.rulesThen')}</span>
              <select aria-label={t('sceneEd.rulesActionAria', { index: i + 1 })} className={SELECT} value={a.type} onChange={(e) => {
                const type = e.target.value as RuleAction['type']
                if (type === 'preset') return setAction(i, { type, presetId: presets[0]?.id ?? '' })
                if (type === 'choose') return setAction(i, chooseAction())
                const pool = poolFor(type)
                const keep = 'elementId' in a && pool.some((item) => item.id === a.elementId) ? a.elementId : pool[0]?.id ?? ''
                setAction(i, { type, elementId: keep })
              }}>
                <option value="show" disabled={!targets.length}>{t('sceneEd.rulesActShow')}</option>
                <option value="hide" disabled={!targets.length}>{t('sceneEd.rulesActHide')}</option>
                <option value="toggle" disabled={!targets.length}>{t('sceneEd.rulesActToggle')}</option>
                <option value="preset" disabled={draft.forClicker}>{t('sceneEd.rulesActPreset')}</option>
                {fromSelector && <option value="choose" disabled={!targets.length || !selectorOpts.length}>{t('sceneEd.rulesActChoose')}</option>}
                {fromSlider && <option value="volume" disabled={!loud.length}>{t('sceneEd.rulesActVolume')}</option>}
                {fromSlider && <option value="brightness" disabled={!bright.length}>{t('sceneEd.rulesActBrightness')}</option>}
              </select>
              {a.type === 'choose' ? (
                <span className="flex w-full flex-col gap-1 pl-6">
                  {a.choices.map((c, j) => (
                    <span key={c.option} className="flex items-center gap-2">
                      <span className="w-32 truncate text-gray-400">{c.option}</span>
                      <select aria-label={t('sceneEd.rulesItemForOptAria', { option: c.option })} className={SELECT} value={c.elementId}
                        onChange={(e) => setAction(i, { type: 'choose', choices: a.choices.map((x, k) => (k === j ? { ...x, elementId: e.target.value } : x)) })}>
                        {targets.map((item) => <option key={item.id} value={item.id}>{item.name || item.type}</option>)}
                      </select>
                    </span>
                  ))}
                </span>
              ) : a.type === 'preset' ? (
                <select aria-label={t('sceneEd.rulesPresetForActAria', { index: i + 1 })} className={SELECT} value={a.presetId} onChange={(e) => setAction(i, { type: 'preset', presetId: e.target.value })}>
                  {presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              ) : (
                <select aria-label={t('sceneEd.rulesItemForActAria', { index: i + 1 })} className={SELECT} value={a.elementId} onChange={(e) => setAction(i, { type: a.type, elementId: e.target.value })}>
                  {poolFor(a.type).map((item) => <option key={item.id} value={item.id}>{item.name || item.type}</option>)}
                </select>
              )}
              {draft.actions.length > 1 && (
                <button type="button" onClick={() => setDraft({ ...draft, actions: draft.actions.filter((_, j) => j !== i) })} className="text-xs text-red-300 hover:text-red-200">{t('sceneEd.rolesRemove')}</button>
              )}
            </div>
          ))}
          {draft.actions.length < ACTIONS_PER_RULE && (
            <button type="button" onClick={() => setDraft({ ...draft, actions: [...draft.actions, draft.actions[draft.actions.length - 1]] })} className="text-xs text-blue-300 underline hover:text-blue-200">{t('sceneEd.rulesAnotherAction')}</button>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <input aria-label={t('sceneEd.rulesNameAria')} placeholder={t('sceneEd.rulesNamePlaceholder')} maxLength={80} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={`${SELECT} w-56`} />
            <button type="button" disabled={busy} onClick={save} className="rounded bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50">{t('sceneEd.rulesSaveBtn')}</button>
            <button type="button" onClick={() => setDraft(null)} className="text-sm text-gray-400 hover:text-gray-200">{t('sceneEd.cancel')}</button>
          </div>
          <p className="text-xs text-gray-400">{describeRule({ trigger: triggerFor(draft.widgetId, draft.when, draft.timezone, draft.forClicker), actions: draft.actions }, elements, presets)}</p>
          {draft.when === 'click' && (
            <label className="flex items-center gap-2 text-sm text-gray-300">
              <input type="checkbox" checked={draft.forClicker}
                onChange={(e) => setDraft({ ...draft, forClicker: e.target.checked, actions: e.target.checked ? draft.actions.map((a) => (a.type === 'show' || a.type === 'hide' || a.type === 'toggle') ? a : { type: 'show', elementId: targets[0]?.id ?? '' }) : draft.actions })} />
              {t('sceneEd.rulesForClicker')}
            </label>
          )}
          {draft.when === 'click' && <p className="text-xs text-gray-400">{t('sceneEd.rulesClickHint')}</p>}
          {draft.when === 'time' && <p className="text-xs text-gray-400">{t('sceneEd.rulesTimeHint')}</p>}
        </div>
      )}

      {rules && rules.length === 0 && !draft && (widgets.length > 0 || clickables.length > 0) && <p className="text-sm text-gray-400">{t('sceneEd.rulesEmpty')}</p>}
      {rules && rules.length > 0 && (
        <ul className="divide-y divide-gray-800 text-sm">
          {rules.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-3 py-2">
              <span className={`min-w-0 ${r.enabled ? 'text-gray-200' : 'text-gray-500'}`}>
                {r.name && <span className="font-medium">{r.name}: </span>}
                {describeRule(r, elements, presets)}
              </span>
              <span className="flex shrink-0 items-center gap-3">
                <label className="flex items-center gap-1 text-xs text-gray-400">
                  <input type="checkbox" checked={r.enabled} disabled={busy} onChange={() => act(() => api.updateRule(r.id, { enabled: !r.enabled }))} className="accent-blue-500" />
                  {t('sceneEd.rulesOn')}
                </label>
                <button type="button" disabled={busy} onClick={() => act(() => api.deleteRule(r.id))} aria-label={t('sceneEd.rulesDeleteAria', { name: r.name || describeRule(r, elements, presets) })} className="text-xs text-red-300 hover:text-red-200">{t('sceneEd.stateDeleteBtn')}</button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
