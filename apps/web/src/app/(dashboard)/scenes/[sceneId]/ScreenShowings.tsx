'use client'
import { useCallback, useEffect, useState, type ComponentType } from 'react'
import type { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { mediaLabel, useMediaNames } from '@/lib/media-names'
import { formatRunTime, localDate, timezoneOptions, viewerTimezone } from '@/lib/preset-schedules'
import { formatDuration } from '@/lib/format'
import {
  DELAY_STEP_MINUTES, eventChoices, followsEventLabel, showControlMessage, showNow, copiedMessage, copyDayChoices, copyResultMessage, copyShowingBody, copyTargets, copyToDaysBodies, nextWeekBodies, describeShowing, duplicateShowingForm, formToShowingBody, parseLength, previewAt, programmeLength, programmeProblem, showingToForm, WEEKDAYS,
  type ShowControl, type Showing, type ShowingEvent, type ShowingForm, type ShowingFormItem,
} from '@/lib/showings'

type Api = ReturnType<typeof useApi>
type Picker = ComponentType<{ api: Api; accept?: string; onSelect: (url: string) => void; onClose: () => void }>

const INPUT = 'rounded-md border border-gray-700 bg-gray-950 px-2 py-1 text-sm text-white outline-none focus:border-blue-400'
const BTN = 'rounded-md border border-gray-700 px-2.5 py-1 text-xs text-gray-300 hover:border-gray-500 hover:text-white disabled:opacity-50'

/**
 * Scheduled showings (LIV-87): a screen in Schedule mode plays programmes of videos at set times, and everyone in the
 * scene sees the same moment. Hosts, co-hosts, editors and booking crew with the playlist permission (the server checks).
 */
export function ScreenShowings({ api, sceneId, elementId, MediaPicker, screens = [] }: {
  api: Api; sceneId: string; elementId: string; MediaPicker: Picker
  /** The preset's video elements: the other ones are where a showing can be copied to. */
  screens?: Parameters<typeof copyTargets>[0]
}) {
  const { t } = useI18n()
  const viewerTz = viewerTimezone()
  const blank = (): ShowingForm => ({
    title: '', description: '', posterUrl: '', items: [], recurrence: 'weekly', weekdays: [new Date().getDay()],
    startDate: localDate(), startTime: '19:00', timezone: viewerTz, enabled: true, eventId: '',
  })
  const [showings, setShowings] = useState<Showing[] | null>(null)
  /** The scene's events, which a showing can follow. */
  const [events, setEvents] = useState<ShowingEvent[]>([])
  const [form, setForm] = useState<ShowingForm | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  /** The showing the open form was duplicated from, for the hint above it. */
  const [copiedFrom, setCopiedFrom] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** "Copy to…" open on one showing, with the screen chosen so far. */
  const [copying, setCopying] = useState<{ showingId: string; targetId: string } | null>(null)
  const [notice, setNotice] = useState('')
  /** "Copy to days…" open on one showing, with the days chosen so far. */
  const [copyingDays, setCopyingDays] = useState<{ showingId: string; days: number[] } | null>(null)
  const targets = copyTargets(screens, elementId)
  const [error, setError] = useState('')
  const [unknown, setUnknown] = useState<string[]>([])
  const [picking, setPicking] = useState(false)
  const [urlInput, setUrlInput] = useState('')
  const urls = [...new Set([...(showings ?? []).flatMap((s) => s.items.map((i) => i.url)), ...(form?.items.map((i) => i.url) ?? [])])]
  const names = useMediaNames(api, sceneId, urls)
  const name = (url: string) => mediaLabel(url, names).label

  const load = useCallback(() => {
    api.getShowings(elementId)
      .then((r) => { setShowings(r.showings); setEvents(r.events ?? []) })
      .catch((e: any) => { setShowings([]); setError(e?.status === 403 ? t('sceneEd.showErrForbidden') : e?.message || t('sceneEd.showErrLoad')) })
  }, [api, elementId, t])
  useEffect(() => { load() }, [load])

  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    setError('')
    setNotice('')
    setUnknown([])
    try {
      await work()
    } catch (e: any) {
      setError(e?.body?.message || e?.message || t('sceneEd.somethingWrong'))
      if (Array.isArray(e?.body?.urls)) setUnknown(e.body.urls)
    } finally {
      setBusy(false)
    }
  }

  const set = <K extends keyof ShowingForm>(k: K, v: ShowingForm[K]) => setForm((f) => (f ? { ...f, [k]: v } : f))
  const setItem = (i: number, patch: Partial<ShowingFormItem>) => form && set('items', form.items.map((it, j) => (j === i ? { ...it, ...patch } : it)))
  const addItem = (url: string) => form && set('items', [...form.items, { url, kind: 'video', length: '' }])
  const moveItem = (i: number, by: -1 | 1) => {
    if (!form) return
    const items = [...form.items]
    const j = i + by
    if (j < 0 || j >= items.length) return
    ;[items[i], items[j]] = [items[j], items[i]]
    set('items', items)
  }

  const problem = form ? programmeProblem(form.items) : null
  const save = () => form && !problem && run(async () => {
    if (editingId) await api.updateShowing(editingId, formToShowingBody(form))
    else await api.createShowing(elementId, formToShowingBody(form))
    setForm(null)
    setEditingId(null)
    load()
  })
  const copy = (s: Showing, targetId: string) => {
    const to = targets.find((tgt) => tgt.id === targetId)
    if (!to) return
    return run(async () => {
      await api.createShowing(to.id, copyShowingBody(s))
      setCopying(null)
      setNotice(copiedMessage(s, to))
    })
  }
  /** Creates each copy in turn; one refused for clashing (409) is listed, any other failure stops. */
  const createAll = (bodies: ReturnType<typeof copyShowingBody>[], done: () => void) => run(async () => {
    let copied = 0
    const clashed: string[] = []
    for (const b of bodies) {
      try {
        await api.createShowing(elementId, b)
        copied++
      } catch (e: any) {
        if (e?.status !== 409) throw e
        const when = b.recurrence === 'once' ? b.startDate : describeShowing({ ...b, items: [] }).split(' at ')[0]
        clashed.push(`${b.title || t('sceneEd.showUntitled')} — ${when}`)
      }
    }
    done()
    setNotice(copyResultMessage(copied, clashed))
    load()
  })
  const copyToDays = (s: Showing, days: number[]) => createAll(copyToDaysBodies(s, days), () => setCopyingDays(null))
  const nextWeek = nextWeekBodies(showings ?? [], localDate())
  const copyWeek = () => createAll(nextWeek, () => {})
  const control = (s: Showing, c: ShowControl) => run(async () => {
    await api.controlShowing(s.id, c, c === 'delay' ? DELAY_STEP_MINUTES : undefined)
    setNotice(showControlMessage(c, s.title))
    load()
  })
  const toggle = (s: Showing) => run(async () => { await api.updateShowing(s.id, { enabled: !s.enabled }); load() })
  const remove = (s: Showing) => run(async () => {
    await api.deleteShowing(s.id)
    // Deleting the one being edited closes its form (saving it would edit a showing that's gone)
    if (s.id === editingId) { setForm(null); setEditingId(null) }
    load()
  })

  return (
    <div className="space-y-3 rounded-md border border-gray-800 bg-gray-950/50 p-3">
      <div>
        <span className="text-xs text-gray-500">{t('sceneEd.showHeading')}</span>
        <p className="text-xs text-gray-500">{t('sceneEd.showDesc')}</p>
      </div>

      {showings === null ? <p className="text-sm text-gray-500">{t('common.loading')}</p> : showings.length === 0 && !form ? (
        <p className="text-sm text-gray-400">{t('sceneEd.showEmpty')}</p>
      ) : (
        <ul className="space-y-2">
          {showings.map((s) => (
            <li key={s.id} className={`rounded-md border border-gray-800 px-3 py-2 text-sm ${s.enabled ? '' : 'opacity-60'}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-white">{s.title || t('sceneEd.showUntitled')}{s.enabled ? '' : t('sceneEd.showPausedSuffix')}</span>
                <span className="flex gap-2">
                  <button type="button" className={BTN} disabled={busy} onClick={() => { setEditingId(s.id); setCopiedFrom(null); setForm(showingToForm(s)); setError(''); setUnknown([]) }}>{t('sceneEd.editBtn')}</button>
                  <button type="button" className={BTN} disabled={busy} onClick={() => { setEditingId(null); setCopiedFrom(s.title || t('sceneEd.showUntitled')); setForm(duplicateShowingForm(s)); setError(''); setUnknown([]) }}>{t('sceneEd.presetDuplicate')}</button>
                  {copyDayChoices(s).length > 0 && (
                    <button type="button" className={BTN} disabled={busy} aria-expanded={copyingDays?.showingId === s.id}
                      onClick={() => { setCopyingDays(copyingDays?.showingId === s.id ? null : { showingId: s.id, days: [] }); setError(''); setNotice('') }}>{t('sceneEd.showCopyDaysBtn')}</button>
                  )}
                  {targets.length > 0 && (
                    <button type="button" className={BTN} disabled={busy} aria-expanded={copying?.showingId === s.id}
                      onClick={() => { setCopying(copying?.showingId === s.id ? null : { showingId: s.id, targetId: targets[0].id }); setError(''); setNotice('') }}>{t('sceneEd.showCopyToBtn')}</button>
                  )}
                  <button type="button" className={BTN} disabled={busy} onClick={() => toggle(s)}>{s.enabled ? t('sceneEd.schedPause') : t('sceneEd.schedResume')}</button>
                  <button type="button" className={`${BTN} text-red-400`} disabled={busy} onClick={() => remove(s)}>{t('sceneEd.presetDelete')}</button>
                </span>
              </div>
              <p className="text-xs text-gray-400">
                {describeShowing(s)}
                {followsEventLabel(s, events) && (
                  <span className="ml-2 rounded bg-blue-900/40 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-blue-300" title={t('sceneEd.showFollowsEventTitle')}>{followsEventLabel(s, events)}</span>
                )}
              </p>
              <p className="text-xs text-gray-500">{s.items.map((i) => `${name(i.url)}${i.kind === 'ad' ? t('sceneEd.showAdSuffix') : ''}`).join(' → ')}</p>
              {(() => {
                const live = showNow(s, Date.now())
                const next = s.upcoming ? live.next : s.nextStarts[0]
                if (!s.enabled) return null
                return (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
                    {live.on && <span className="text-green-400">{t('sceneEd.showOnNow', { time: formatRunTime(live.on.endsAt, s.timezone, viewerTz) })}</span>}
                    {next && <span>{t('sceneEd.schedNextPrefix')} {formatRunTime(next, s.timezone, viewerTz)}</span>}
                    {s.upcoming && (live.on
                      ? <button type="button" className={BTN} disabled={busy} onClick={() => control(s, 'end')}>{t('sceneEd.showEndNow')}</button>
                      : <button type="button" className={BTN} disabled={busy} onClick={() => control(s, 'play-now')}>{t('sceneEd.showPlayNow')}</button>)}
                    {s.upcoming && next && <button type="button" className={BTN} disabled={busy} onClick={() => control(s, 'delay')}>{t('sceneEd.showDelayNext', { min: DELAY_STEP_MINUTES })}</button>}
                  </div>
                )
              })()}
              {copyingDays?.showingId === s.id && (
                <div className="mt-2 space-y-2 text-xs text-gray-300">
                  <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('sceneEd.showCopyDaysAria')}>
                    {copyDayChoices(s).map((d) => {
                      const on = copyingDays.days.includes(d)
                      return (
                        <button type="button" key={d} aria-pressed={on}
                          onClick={() => setCopyingDays({ showingId: s.id, days: on ? copyingDays.days.filter((x) => x !== d) : [...copyingDays.days, d] })}
                          className={`rounded-md border px-2 py-1 text-xs ${on ? 'border-blue-500 bg-blue-600/20 text-white' : 'border-gray-700 text-gray-400'}`}>{WEEKDAYS[d]}</button>
                      )
                    })}
                    <button type="button" className={BTN} disabled={busy || copyingDays.days.length === 0} onClick={() => void copyToDays(s, copyingDays.days)}>{t('sceneEd.copy')}</button>
                    <button type="button" className="text-xs text-gray-400 hover:text-white" onClick={() => setCopyingDays(null)}>{t('sceneEd.cancel')}</button>
                  </div>
                  <span className="block text-gray-500">
                    {s.recurrence === 'once' ? t('sceneEd.showCopyDaysOnceHint') : t('sceneEd.showCopyDaysRepeatHint')}
                    {t('sceneEd.showCopyDaysClashHint')}
                  </span>
                </div>
              )}
              {copying?.showingId === s.id && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-gray-300">
                  <label className="flex items-center gap-2">{t('sceneEd.showCopyToLabel')}
                    <select className={INPUT} value={copying.targetId} onChange={(e) => setCopying({ showingId: s.id, targetId: e.target.value })}>
                      {targets.map((tgt) => <option key={tgt.id} value={tgt.id}>{tgt.label}</option>)}
                    </select>
                  </label>
                  <button type="button" className={BTN} disabled={busy} onClick={() => void copy(s, copying.targetId)}>{t('sceneEd.copy')}</button>
                  <button type="button" className="text-xs text-gray-400 hover:text-white" onClick={() => setCopying(null)}>{t('sceneEd.cancel')}</button>
                  <span className="w-full text-gray-500">{t('sceneEd.showCopyToHint')}</span>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {form ? (
        <form className="space-y-3 rounded-md border border-gray-800 bg-gray-950 p-3" onSubmit={(e) => { e.preventDefault(); void save() }}>
          {copiedFrom && !editingId && (
            <p className="text-xs text-gray-400">{t('sceneEd.showCopiedFromHint', { name: copiedFrom })}</p>
          )}
          <div className="flex flex-wrap items-center gap-3 text-sm text-gray-300">
            <label className="flex items-center gap-2">{t('sceneEd.showTitleLabel')}
              <input className={`${INPUT} w-64`} value={form.title} maxLength={200} onChange={(e) => set('title', e.target.value)} placeholder={t('sceneEd.showTitlePlaceholder')} />
            </label>
            {events.length > 0 && (
              <label className="flex items-center gap-2">{t('sceneEd.showPlaysLabel')}
                <select className={INPUT} value={form.eventId} onChange={(e) => set('eventId', e.target.value)}>
                  <option value="">{t('sceneEd.showPlaysOwnTimes')}</option>
                  {eventChoices(events).map((e) => <option key={e.id} value={e.id} disabled={e.disabled}>{t('sceneEd.showPlaysWhenEvent', { event: e.label })}</option>)}
                </select>
              </label>
            )}
            {!form.eventId && (
              <label className="flex items-center gap-2">{t('sceneEd.schedRepeat')}
                <select className={INPUT} value={form.recurrence} onChange={(e) => set('recurrence', e.target.value as ShowingForm['recurrence'])}>
                  <option value="once">{t('sceneEd.schedOnce')}</option>
                  <option value="daily">{t('sceneEd.schedDaily')}</option>
                  <option value="weekly">{t('sceneEd.schedWeekly')}</option>
                </select>
              </label>
            )}
          </div>
          {form.eventId && (
            <p className="text-xs text-gray-400">{t('sceneEd.showFollowsEventHint')}</p>
          )}
          {!form.eventId && form.recurrence === 'weekly' && (
            <div className="flex flex-wrap gap-1" role="group" aria-label={t('sceneEd.schedDaysAria')}>
              {WEEKDAYS.map((d, i) => {
                const on = form.weekdays.includes(i)
                return (
                  <button type="button" key={d} aria-pressed={on}
                    onClick={() => set('weekdays', on ? form.weekdays.filter((x) => x !== i) : [...form.weekdays, i])}
                    className={`rounded-md border px-2 py-1 text-xs ${on ? 'border-blue-500 bg-blue-600/20 text-white' : 'border-gray-700 text-gray-400'}`}>{d}</button>
                )
              })}
            </div>
          )}
          {!form.eventId && <div className="flex flex-wrap items-center gap-3 text-sm text-gray-300">
            <label className="flex items-center gap-2">{form.recurrence === 'once' ? t('sceneEd.schedDate') : t('sceneEd.schedFrom')}
              <input type="date" className={INPUT} value={form.startDate} onChange={(e) => set('startDate', e.target.value)} required />
            </label>
            <label className="flex items-center gap-2">{t('sceneEd.schedAt')}
              <input type="time" className={INPUT} value={form.startTime} onChange={(e) => set('startTime', e.target.value)} required />
            </label>
            <label className="flex items-center gap-2">{t('sceneEd.schedTimezone')}
              <select className={`${INPUT} max-w-[14rem]`} value={form.timezone} onChange={(e) => set('timezone', e.target.value)}>
                {timezoneOptions(form.timezone).map((tz) => <option key={tz} value={tz}>{tz}</option>)}
              </select>
            </label>
          </div>}

          <div className="space-y-1">
            <span className="text-xs text-gray-500">{t('sceneEd.showProgrammeHint')}</span>
            {form.items.map((it, i) => (
              <div key={i} className={`flex flex-wrap items-center gap-2 rounded-md border px-2 py-1.5 text-sm ${unknown.includes(it.url) ? 'border-amber-500' : 'border-gray-800'}`}>
                <span className="w-5 text-xs text-gray-500">{i + 1}.</span>
                <span className="min-w-0 flex-1 truncate text-gray-300" title={it.url}>{name(it.url)}</span>
                <select className={INPUT} value={it.kind} onChange={(e) => setItem(i, { kind: e.target.value as ShowingFormItem['kind'] })} aria-label={t('sceneEd.showKindAria')}>
                  <option value="video">{t('sceneEd.showKindVideo')}</option>
                  <option value="ad">{t('sceneEd.showKindAd')}</option>
                </select>
                <input className={`${INPUT} w-24`} value={it.length} onChange={(e) => setItem(i, { length: e.target.value })}
                  placeholder={t('sceneEd.showLenPlaceholder')} aria-label={t('sceneEd.showLenAria')} title={t('sceneEd.showLenTitle')} />
                <button type="button" className="text-xs text-gray-400 hover:text-white disabled:opacity-30" disabled={i === 0} onClick={() => moveItem(i, -1)} aria-label={t('sceneEd.showMoveUpAria')}>↑</button>
                <button type="button" className="text-xs text-gray-400 hover:text-white disabled:opacity-30" disabled={i === form.items.length - 1} onClick={() => moveItem(i, 1)} aria-label={t('sceneEd.showMoveDownAria')}>↓</button>
                <button type="button" className="text-xs text-red-400 hover:text-red-300" onClick={() => set('items', form.items.filter((_, j) => j !== i))}>{t('sceneEd.rolesRemove')}</button>
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={BTN} onClick={() => setPicking(true)}>{t('sceneEd.showAddLibrary')}</button>
              <input aria-label={t('sceneEd.showPasteUrl')} className={`${INPUT} flex-1`} value={urlInput} onChange={(e) => setUrlInput(e.target.value)} placeholder={t('sceneEd.showPasteUrl')}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (urlInput.trim()) { addItem(urlInput.trim()); setUrlInput('') } } }} />
            </div>
            <Preview form={form} name={name} />
          </div>

          <p className="text-xs text-gray-500">{t('sceneEd.showRightsNotice')}</p>
          {problem && form.items.length > 0 && <p className="text-sm text-amber-300">{problem}</p>}
          <div className="flex gap-3">
            <button type="submit" disabled={busy || !!problem} className="rounded-md bg-blue-600 px-3 py-1 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50">{editingId ? t('common.save') : t('sceneEd.showAddBtn')}</button>
            <button type="button" className="text-sm text-gray-400 hover:text-white" onClick={() => { setForm(null); setEditingId(null); setError(''); setUnknown([]) }}>{t('sceneEd.cancel')}</button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={BTN} disabled={busy || showings === null} onClick={() => { setEditingId(null); setCopiedFrom(null); setForm(blank()) }}>{t('sceneEd.showAddBtn')}</button>
          {nextWeek.length > 0 && (
            <button type="button" className={BTN} disabled={busy} onClick={() => void copyWeek()}
              title={t('sceneEd.showCopyWeekTitle')}>
              {t('sceneEd.showCopyWeekBtn', { count: nextWeek.length })}
            </button>
          )}
        </div>
      )}

      {notice && <p role="status" className="text-sm text-green-400">{notice}</p>}
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      {picking && <MediaPicker api={api} accept="video/*" onSelect={(url) => { addItem(url); setPicking(false) }} onClose={() => setPicking(false)} />}
    </div>
  )
}

/** "At 14 minutes in, the screen is 4:02 into <film>", from the lengths typed or known so far. */
function Preview({ form, name }: { form: ShowingForm; name: (url: string) => string }) {
  const { t } = useI18n()
  const [minutes, setMinutes] = useState('14')
  const items = form.items.map((i) => ({ url: i.url, kind: i.kind, duration: parseLength(i.length) ?? 0 }))
  const known = items.length > 0 && items.every((i) => i.duration > 0)
  if (!known) return items.length ? <p className="text-xs text-gray-500">{t('sceneEd.showLenAutoHint')}</p> : null
  const total = formatDuration(programmeLength(items))
  const at = Math.max(0, Number(minutes) || 0) * 60
  return (
    <p className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
      <span>{t('sceneEd.showPreviewRuns', { total: total ?? '' })}</span>
      <input className={`${INPUT} w-16 py-0.5 text-xs`} type="number" min={0} value={minutes} onChange={(e) => setMinutes(e.target.value)} aria-label={t('sceneEd.showPreviewMinAria')} />
      <span>{t('sceneEd.showPreviewAfter', { preview: previewAt(items, at, name) })}</span>
    </p>
  )
}
