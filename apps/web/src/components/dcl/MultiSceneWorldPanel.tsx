'use client'

import { useEffect, useState } from 'react'
import { parseMultiSceneWorld, type MultiSceneWorld, type WorldPart } from '@virvixr/shared'
import { useApi, type WorldLayoutStatus, type WorldRelayStatus } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { ConfirmAction } from '@/components/ui'

const button = 'rounded-md border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs font-medium text-gray-100 hover:bg-gray-800 disabled:opacity-50'
const input = 'w-full min-w-0 rounded border border-gray-700 bg-gray-950 px-2 py-1.5 text-sm text-white focus:border-blue-400'
const primary = 'rounded-md bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-700 disabled:opacity-50'

// A slow response must not overlap the next read or undo a later owner action.
export function watchRelay(read: (signal: AbortSignal) => Promise<WorldRelayStatus>, update: (status: WorldRelayStatus | null) => void) {
  const controller = new AbortController()
  const { signal } = controller
  let timer: ReturnType<typeof setTimeout>
  async function poll() {
    let delay = 10_000
    if (!document.hidden) {
      try {
        const next = await read(signal)
        if (!signal.aborted) update(next)
        if (!next.enabled) delay = 30_000
      } catch {
        if (!signal.aborted) update(null)
      }
    }
    if (!signal.aborted) timer = setTimeout(poll, delay)
  }
  void poll()
  return () => {
    controller.abort()
    clearTimeout(timer)
  }
}

export function WorldRelayPanel({ layout, status, ready, busy, stale, onToggle }: {
  layout: MultiSceneWorld
  status: WorldRelayStatus | null
  ready: boolean
  busy: boolean
  stale: boolean
  onToggle: (enabled: boolean) => void
}) {
  const { t, formatDateTime } = useI18n()
  const source = layout.scenes.find(s => s.id === layout.source)?.name ?? layout.source
  const enabled = status?.enabled
  const canStart = ready && status?.available && !stale
  return <section aria-label={t('multiScene.relay.title')} className="space-y-2 rounded-lg border border-gray-800 bg-gray-900 p-3 leading-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-medium text-white">{t('multiScene.relay.title')}</h3>
      <span role="status" className={stale || status?.state === 'failed' || status?.state === 'paused' ? 'text-amber-300' : enabled ? 'text-emerald-300' : 'text-gray-400'}>
        {stale ? t('multiScene.relay.stale') : status ? t(`multiScene.relay.state.${status.state}`) : t('multiScene.working')}
      </span>
    </div>
    <p>{t('multiScene.relay.intro', { source })}</p>
    {enabled && !stale && <ul className="divide-y divide-gray-800 rounded-md bg-gray-950/60 px-2">
      {layout.scenes.map(row => {
        const part = status.parts.find(p => p.id === row.id)
        const state = part?.state ?? 'missing'
        const expires = part?.expiresAt && Number.isFinite(Date.parse(part.expiresAt)) ? part.expiresAt : null
        return <li key={row.id} className="grid items-center gap-x-3 py-1.5 sm:grid-cols-[minmax(0,1fr)_minmax(6rem,1fr)_minmax(8rem,1fr)]">
          <span className="min-w-0 break-words font-medium text-gray-100">
            {row.name}{row.id === layout.source && <span className="ml-2 text-blue-300">{t('multiScene.source')}</span>}
          </span>
          <span className={state === 'missing' || state === 'failed' || state === 'busy' ? 'text-amber-300' : 'text-emerald-300'}>
            {t(`multiScene.relay.part.${state}`)}
          </span>
          {expires && <time className="text-gray-400 sm:text-end" dateTime={expires}>
            {t('multiScene.relay.expires', { time: formatDateTime(expires, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }) })}
          </time>}
        </li>
      })}
    </ul>}
    {status && !status.available && <p className="text-amber-300">{t('multiScene.relay.unavailable')}</p>}
    {status && !status.canManage && <p className="text-gray-400">{t('multiScene.relay.owner')}</p>}
    {status?.canManage && <>
      {(status.available || enabled) && <p className="text-gray-300">{t('multiScene.relay.pair')}</p>}
      {(enabled || canStart) && <fieldset disabled={busy}>
        {enabled
          ? <ConfirmAction key="disable" prompt={t('multiScene.relay.disablePrompt')} confirmLabel={t('multiScene.relay.disable')}
              onConfirm={() => onToggle(false)} className={button+' text-red-300'}>{t('multiScene.relay.disable')}</ConfirmAction>
          : <ConfirmAction key="enable" danger={false} prompt={t('multiScene.relay.enablePrompt')} confirmLabel={t('multiScene.relay.enable')}
              onConfirm={() => onToggle(true)} className={primary}>{t('multiScene.relay.enable')}</ConfirmAction>}
      </fieldset>}
    </>}
  </section>
}

export function worldDraft(world: string, status: WorldLayoutStatus): MultiSceneWorld {
  if (status.layout) return status.layout
  const scenes = status.live.slice(0,16).map((s,i) => ({ id: 'part-'+(i+1), name: s.name, base: s.base }))
  while (scenes.length < 2) scenes.push({ id: 'part-'+(scenes.length+1), name: '', base: '' })
  return { version: 1, world, source: scenes[0].id, scenes }
}

export function MultiSceneWorldPanel({ sceneId, setupId, world, saved, onSaved }: {
  sceneId: string; setupId: string; world: string; saved: MultiSceneWorld | null
  onSaved: (v: MultiSceneWorld | null) => void
}) {
  const { t } = useI18n()
  const api = useApi()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<WorldLayoutStatus | null>(null)
  const [relay, setRelay] = useState<WorldRelayStatus | null>(null)
  const [stale, setStale] = useState(false)
  const [draft, setDraft] = useState<MultiSceneWorld | null>(null)
  const [error, setError] = useState('')
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  const valid = parseMultiSceneWorld(draft, world)
  useEffect(() => {
    if (!open || busy || !saved) return
    return watchRelay(signal => api.worldRelay(sceneId, setupId, signal), current => {
      setStale(!current)
      if (current) setRelay(current)
    })
  }, [api, sceneId, setupId, open, busy, saved])
  const run = async (fn: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setError('')
    try { await fn() } catch (err) {
      switch (err instanceof Error && err.message) {
        case 'not_world_owner': setError(t('multiScene.relay.wallet')); break
        case 'owner_required': setError(t('multiScene.relay.owner')); break
        case 'relay_unavailable': setError(t('multiScene.relay.unavailable')); break
        case 'deploy_all_scenes': setError(t('multiScene.wait')); break
        case 'link_changed': setError(t('multiScene.changed')); break
        default: setError(t('multiScene.error'))
      }
    } finally { setBusy(false) }
  }
  async function refresh(reset = false) {
    const next = await api.worldLayout(sceneId,setupId)
    setStatus(next)
    if (reset || !draft) setDraft(worldDraft(world,next))
    onSaved(next.layout)
    return next
  }
  const save = (value: MultiSceneWorld | null) => run(async () => {
    const result = await api.saveWorldLayout(sceneId,setupId,value)
    setRelay(null)
    setStale(false)
    onSaved(result.layout)
    setDraft(result.layout)
    setStatus(null)
    if (result.layout) await refresh(true)
    else setOpen(false)
  })
  const toggleRelay = (enabled: boolean) => run(async () => {
    if (enabled) {
      const current = await refresh()
      if (!current.verified || JSON.stringify(draft) !== JSON.stringify(current.layout)) {
        setError(t('multiScene.changed'))
        return
      }
    }
    setRelay(await api.saveWorldRelay(sceneId, setupId, enabled))
    setStale(false)
  })
  const download = () => run(async () => {
    const current = await refresh()
    if (!current.verified || JSON.stringify(draft) !== JSON.stringify(current.layout)) {
      setError(t('multiScene.changed'))
      return
    }
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([JSON.stringify(current.verified,null,2)],{ type: 'application/json' }))
    link.download = 'virvi-world.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  })
  function update(row: WorldPart, patch: Partial<WorldPart>) {
    if (draft) setDraft({ ...draft, scenes: draft.scenes.map(s => s === row ? { ...s, ...patch } : s) })
  }
  function add() {
    if (!draft || draft.scenes.length >= 16) return
    let n = draft.scenes.length+1
    while (draft.scenes.some(s => s.id === 'part-'+n)) n++
    setDraft({ ...draft, scenes: [...draft.scenes, { id: 'part-'+n, name: '', base: '' }] })
  }
  return (
    <div className="rounded-md border border-gray-700 bg-gray-950/60 text-xs text-gray-300">
      <button type="button" className="flex w-full flex-wrap items-center justify-between gap-2 p-3 text-left hover:bg-gray-800/50"
        aria-expanded={open} disabled={busy} onClick={() => {
          setOpen(!open)
          if (!open) {
            setRelay(null)
            setStale(false)
            void run(() => refresh().then(() => undefined))
          }
        }}>
        <span className="font-medium text-white">{t('multiScene.title')}</span>
        <span className="text-blue-300">{saved ? t('multiScene.summary',{ count: saved.scenes.length, source: saved.scenes.find(s=>s.id===saved.source)?.name ?? saved.source }) : t('multiScene.setup')} {open ? '▴' : '▾'}</span>
      </button>
      {open && <div className="space-y-3 border-t border-gray-800 p-3">
        <p className="max-w-3xl leading-5">{t('multiScene.intro')}</p>
        {draft && <fieldset disabled={busy || (relay?.enabled && !relay.canManage)} className="space-y-2">
          <legend className="sr-only">{t('multiScene.title')}</legend>
          {draft.scenes.map((row,i) => {
            const found = !!row.base && status?.live.some(s => s.base === row.base)
            const source = row.id === draft.source
            return <div key={row.id} className="grid grid-cols-2 items-end gap-2 rounded-md bg-gray-900 p-2 sm:grid-cols-[6rem_1fr_6rem_5rem_2rem]">
              <label className="flex cursor-pointer items-center gap-1.5 py-2 text-blue-200">
                <input type="radio" name={'source-'+setupId} checked={source} onChange={() => setDraft({ ...draft, source: row.id })} />
                {t('multiScene.source')}
              </label>
              <label>{t('multiScene.scene',{ number:i+1 })}<input className={input} maxLength={64} value={row.name} onChange={e => update(row,{ name:e.target.value })}/></label>
              <label>{t('multiScene.base')}<input className={input} placeholder="0,0" maxLength={23} value={row.base} onChange={e => update(row,{ base:e.target.value })}/></label>
              <span className={'py-2 '+(found ? 'text-emerald-300' : 'text-amber-200')}>{t(found?'multiScene.found':'multiScene.pending')}</span>
              <button type="button" className="rounded py-1 text-lg text-gray-400 hover:text-red-300 disabled:opacity-30" aria-label={t('multiScene.remove',{number:i+1})}
                disabled={source || draft.scenes.length<=2} onClick={()=>setDraft({...draft,scenes:draft.scenes.filter(s=>s!==row)})}>×</button>
            </div>
          })}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={button} disabled={draft.scenes.length>=16} onClick={add}>{t('multiScene.add')}</button>
            <label className={button+' cursor-pointer focus-within:ring-2'}>
              {t('multiScene.import')}
              <input className="sr-only" type="file" accept=".json,application/json" onChange={e=>{
                const file=e.currentTarget.files?.[0]
                e.currentTarget.value=''
                if (file) void run(async()=>{
                  let result: MultiSceneWorld | null = null
                  try { if(file.size<=16384) result=parseMultiSceneWorld(JSON.parse(await file.text()),world) } catch { /* invalid JSON */ }
                  if (!result) setError(t('multiScene.invalid'))
                  else setDraft({...result,scenes:result.scenes.map(({id,name,base})=>({id,name,base}))})
                })
              }} />
            </label>
            {saved && dirty && valid && (relay?.enabled || !relay || stale)
              ? <ConfirmAction prompt={t('multiScene.relay.editPrompt')} confirmLabel={t('multiScene.save')}
                  onConfirm={() => save(valid)} className={primary}>{t('multiScene.save')}</ConfirmAction>
              : <button type="button" disabled={!dirty || !valid} onClick={()=>save(valid)} className={primary}>{t('multiScene.save')}</button>}
            {saved && <ConfirmAction prompt={t('multiScene.confirm')} confirmLabel={t('multiScene.clear')} onConfirm={()=>save(null)} className="ml-auto text-red-300">{t('multiScene.clear')}</ConfirmAction>}
          </div>
          {!valid && <p className="text-gray-400">{t('multiScene.invalid')}</p>}
        </fieldset>}
        {saved && <WorldRelayPanel layout={saved} status={relay} stale={stale} busy={busy}
          ready={!dirty && !!status?.verified} onToggle={toggleRelay} />}
        {saved && !dirty && !status?.verified && <p className="text-gray-400">{t('multiScene.wait')}</p>}
        {saved && !dirty && status?.verified && relay && !relay.enabled && !stale && <details className="text-gray-400">
          <summary className="cursor-pointer text-blue-300">{t('multiScene.local')}</summary>
          <p className="my-2 max-w-xl leading-5">{t('multiScene.arm')}</p>
          <button type="button" className={button} disabled={busy} onClick={download}>{t('multiScene.export')}</button>
        </details>}
        <div className="flex items-center gap-3">
          <button type="button" disabled={busy} className="text-blue-300 underline underline-offset-2 hover:text-blue-200" onClick={()=>run(async()=>{await refresh()})}>{t('multiScene.check')}</button>
          {busy && <span role="status">{t('multiScene.working')}</span>}
          {error && <span className="text-red-300" role="alert">{error}</span>}
        </div>
      </div>}
    </div>
  )
}
