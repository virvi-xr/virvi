'use client'
import { useEffect, useState, type ComponentType } from 'react'
import { describeClick, HOVER_TEXT_MAX, type ClickEvent } from '@virvixr/shared'
import type { useApi } from '@/lib/api'
import { blankClickForm, clickFormOf, clickFromForm, CLICK_KINDS, type ClickForm, type ClickKind } from '@/lib/click-actions'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

type Api = ReturnType<typeof useApi>
type Picker = ComponentType<{ api: Api; accept?: string; onSelect: (url: string) => void; onClose: () => void }>

const INPUT = 'rounded-md border border-gray-700 bg-gray-950 px-2 py-1 text-sm text-white outline-none focus:border-blue-400'
const BTN = 'rounded-md border border-gray-700 px-2.5 py-1 text-xs text-gray-300 hover:border-gray-500 hover:text-white disabled:opacity-50'

const CLICK_KIND_KEYS: Record<ClickKind, MessageKey> = {
  none: 'sceneEd.clickKind.none',
  link: 'sceneEd.clickKind.link',
  sound: 'sceneEd.clickKind.sound',
  move: 'sceneEd.clickKind.move',
  teleport: 'sceneEd.clickKind.teleport',
}

const HOVER_PH_KEYS: Partial<Record<ClickKind, MessageKey>> = {
  link: 'sceneEd.clickHoverPh.link',
  sound: 'sceneEd.clickHoverPh.sound',
  move: 'sceneEd.clickHoverPh.move',
  teleport: 'sceneEd.clickHoverPh.teleport',
}

/**
 * What clicking the item does in-world (LIV-126): open a link (Decentraland asks the visitor first), play a sound,
 * move the visitor or teleport them, with its hover text. On a copy, "Same as the item" uses the item's action.
 */
export function ClickActionField({ value, onSave, api, MediaPicker, inherited }: {
  value: Partial<ClickEvent> | null | undefined
  onSave: (clickEvent: ClickEvent | null) => Promise<void> | void
  api: Api
  MediaPicker: Picker
  /** On a copy: the item's own action, which the copy uses unless it has one. */
  inherited?: Partial<ClickEvent> | null
}) {
  const { t } = useI18n()
  const own = value && value.type ? value : null
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState<ClickForm>(() => clickFormOf(own))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [picking, setPicking] = useState(false)
  useEffect(() => { if (!editing) setForm(clickFormOf(own)) }, [own, editing]) // eslint-disable-line react-hooks/exhaustive-deps

  const forCopy = inherited !== undefined
  const summary = own
    ? describeClick(own)
    : forCopy
      ? (inherited?.type ? t('sceneEd.clickSameAsItemDesc', { desc: describeClick(inherited) }) : t('sceneEd.clickSameAsItem'))
      : t('sceneEd.clickNothing')
  const set = <K extends keyof ClickForm>(k: K, v: ClickForm[K]) => setForm((f) => ({ ...f, [k]: v }))
  const setAt = (k: 'move' | 'camera', i: number, v: string) => setForm((f) => { const tuple = [...f[k]] as ClickForm['move']; tuple[i] = v; return { ...f, [k]: tuple } })

  const save = async () => {
    const c = clickFromForm(form)
    if (!c.ok) return setError(c.error)
    setBusy(true)
    setError('')
    try {
      await onSave(c.value)
      setEditing(false)
    } catch (e: any) {
      setError(e?.body?.message || e?.message || t('sceneEd.clickErrSave'))
    } finally {
      setBusy(false)
    }
  }

  if (!editing) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
        <span>{forCopy ? t('sceneEd.clickCopyPrefix') : t('sceneEd.clickItemPrefix')} <span className="text-gray-200">{summary}</span>{own?.hoverText ? <span className="text-gray-500"> · “{own.hoverText}”</span> : null}</span>
        <button type="button" className={BTN} onClick={() => { setForm(clickFormOf(own)); setError(''); setEditing(true) }}>{forCopy ? t('sceneEd.clickSetForCopy') : t('sceneEd.editBtn')}</button>
        {forCopy && own && <button type="button" className={BTN} disabled={busy} onClick={() => void onSave(null)}>{t('sceneEd.clickUseItems')}</button>}
      </div>
    )
  }

  return (
    <div className="space-y-2 rounded-md border border-gray-800 bg-gray-950 p-3 text-sm text-gray-300">
      <label className="flex items-center gap-2">{t('sceneEd.clickWhenClicks')}
        <select className={INPUT} value={form.kind} onChange={(e) => set('kind', e.target.value as ClickForm['kind'])}>
          {CLICK_KINDS.map((k) => <option key={k.kind} value={k.kind}>{forCopy && k.kind === 'none' ? t('sceneEd.clickSameAsItem') : t(CLICK_KIND_KEYS[k.kind])}</option>)}
        </select>
      </label>
      {form.kind === 'link' && (
        <label className="flex flex-col gap-1">{t('sceneEd.clickLinkLabel')}
          <input className={`${INPUT} w-full`} value={form.link} placeholder="https://" onChange={(e) => set('link', e.target.value)} />
          <span className="text-xs text-gray-500">{t('sceneEd.clickLinkHint')}</span>
        </label>
      )}
      {form.kind === 'sound' && (
        <div className="flex flex-wrap items-center gap-2">
          <input aria-label={t('sceneEd.clickSoundAria')} className={`${INPUT} min-w-0 flex-1`} value={form.sound} placeholder={t('sceneEd.clickSoundPlaceholder')} onChange={(e) => set('sound', e.target.value)} />
          <button type="button" className={BTN} onClick={() => setPicking(true)}>{t('sceneEd.chooseLibrary')}</button>
          {picking && <MediaPicker api={api} accept="audio/*" onSelect={(url) => { set('sound', url); setPicking(false) }} onClose={() => setPicking(false)} />}
        </div>
      )}
      {form.kind === 'move' && (
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">{t('sceneEd.clickMoveToLabel')}
            {(['x', 'y', 'z'] as const).map((a, i) => <input key={a} aria-label={t('sceneEd.clickMoveAxisAria', { axis: a })} className={`${INPUT} w-20`} value={form.move[i]} placeholder={a} onChange={(e) => setAt('move', i, e.target.value)} />)}
          </div>
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" className="accent-blue-500" checked={form.aimCamera} onChange={(e) => set('aimCamera', e.target.checked)} /> {t('sceneEd.clickAimCamera')}</label>
          {form.aimCamera && (
            <div className="flex flex-wrap items-center gap-2">
              {(['x', 'y', 'z'] as const).map((a, i) => <input key={a} aria-label={t('sceneEd.clickLookAxisAria', { axis: a })} className={`${INPUT} w-20`} value={form.camera[i]} placeholder={a} onChange={(e) => setAt('camera', i, e.target.value)} />)}
            </div>
          )}
        </div>
      )}
      {form.kind === 'teleport' && (
        <label className="flex flex-col gap-1">{t('sceneEd.clickParcelLabel')}
          <input className={`${INPUT} w-40`} value={form.teleport} placeholder="52,-20" onChange={(e) => set('teleport', e.target.value)} />
          <span className="text-xs text-gray-500">{t('sceneEd.clickTeleportHint')}</span>
        </label>
      )}
      {form.kind !== 'none' && (
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2">{t('sceneEd.clickHoverText')}
            <input className={`${INPUT} w-48`} value={form.hoverText} maxLength={HOVER_TEXT_MAX} placeholder={HOVER_PH_KEYS[form.kind] ? t(HOVER_PH_KEYS[form.kind]!) : ''} onChange={(e) => set('hoverText', e.target.value)} />
          </label>
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" className="accent-blue-500" checked={form.showFeedback} onChange={(e) => set('showFeedback', e.target.checked)} /> {t('sceneEd.clickHighlight')}</label>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
      <div className="flex gap-2">
        <button type="button" className="rounded-md bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50" disabled={busy} onClick={() => void save()}>{t('common.save')}</button>
        <button type="button" className={BTN} onClick={() => { setEditing(false); setForm(blankClickForm()) }}>{t('sceneEd.cancel')}</button>
      </div>
    </div>
  )
}
