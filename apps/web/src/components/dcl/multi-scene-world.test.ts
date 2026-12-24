import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { parseMultiSceneWorld, pinWorldScenes } from '@virvixr/shared'
import { MultiSceneWorldPanel, WorldRelayPanel, watchRelay, worldDraft } from './MultiSceneWorldPanel'
import { LinkedLocationCard } from './LinkedLocationCard'
import type { DclLinkedLocation, WorldRelayStatus } from '@/lib/api'

vi.mock('@/lib/api', () => ({ useApi: () => ({}) }))
vi.mock('@/lib/i18n/context', () => ({ useI18n: () => ({
  t:(key:string,vars?:{source?:string})=>key+(vars?.source??''),
  formatDateTime: (iso:string)=>iso,
}) }))
vi.mock('@/components/ui', () => ({ ConfirmAction: ({ children }: { children:string }) => children, Badge: () => null }))
vi.mock('@/lib/wizard/run', () => ({jumpInUrl:()=>'/visit'}))
vi.mock('@/lib/deploy', () => ({signErrorMessage:()=>''}))

const world='auroracity.dcl.eth'
const live=[
  {base:'0,0',name:'Aurora Gardens',sceneId:'bafygardens'},
  {base:'0,19',name:'Mountain and Hearth',sceneId:'bafymountain'},
  {base:'52,19',name:'Trick Park',sceneId:'bafypark'},
]
const draft=worldDraft(world,{layout:null,live,verified:null})

describe('Server Cast relay', () => {
  const off: WorldRelayStatus = { available: true, enabled: false, canManage: true, state: 'disabled', parts: [] }
  const pairing: WorldRelayStatus = { ...off, enabled: true, state: 'pairing', parts: [
    { id: 'part-3', state: 'busy', expiresAt: null },
    { id: 'part-1', state: 'live', expiresAt: '2026-12-25T10:10:00.000Z' },
    { id: 'unknown', state: 'failed', expiresAt: 'private' },
  ] }
  const panel = (status: WorldRelayStatus | null, ready = true, stale = false) =>
    renderToStaticMarkup(createElement(WorldRelayPanel, {
      layout: draft, status, busy: false, ready, stale, onToggle: () => {},
    }))
  it('only offers opt-in for a verified layout with an available server and an authorized owner', () => {
    expect(panel(off)).toContain('multiScene.relay.enable')
    for (const html of [panel(null), panel(off, false), panel(off, true, true),
      panel({ ...off, canManage: false }), panel({ ...off, available: false })]) {
      expect(html).not.toContain('multiScene.relay.enable')
    }
    expect(panel({ ...off, canManage: false })).toContain('multiScene.relay.owner')
    expect(panel({ ...off, available: false })).toContain('multiScene.relay.unavailable')
  })
  it('matches status by saved part, reports missing and busy scenes, and shows localized expiry', () => {
    const html = panel(pairing)
    expect(html).toContain('multiScene.relay.introAurora Gardens')
    expect(html).toContain('multiScene.relay.state.pairing')
    expect(html).toMatch(/Aurora Gardens.*part.live.*2026-12-25T10:10:00.000Z.*Mountain and Hearth.*part.missing.*Trick Park.*part.busy/)
    expect(html).not.toContain('private')
    expect(html).not.toContain('part.failed')
    expect(panel({ ...pairing, state: 'live' })).toContain('multiScene.relay.state.live')
  })
  it('keeps stop available for the owner even with missing deployments or stale status', () => {
    const stale = panel({ ...pairing, available: false }, false, true)
    expect(stale).toContain('multiScene.relay.disable')
    expect(stale).toContain('multiScene.relay.stale')
    expect(stale).not.toContain('multiScene.relay.part.live')
    expect(panel({ ...pairing, canManage: false })).not.toContain('multiScene.relay.disable')
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
  it('cancels a pending read on mutation or close and never accepts a late response', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('document', { hidden: false })
    let complete!: (status: WorldRelayStatus) => void
    const read = vi.fn((_signal: AbortSignal) => new Promise<WorldRelayStatus>(resolve => { complete = resolve }))
    const update = vi.fn()
    const close = watchRelay(read, update)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(read).toHaveBeenCalledTimes(1)
    close()
    expect(read.mock.calls[0][0].aborted).toBe(true)
    complete(pairing)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(update).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalledTimes(1)
  })
  it('skips hidden tabs, clears stale health on errors and recovers without user action', async () => {
    vi.useFakeTimers()
    const tab = { hidden: true }
    vi.stubGlobal('document', tab)
    const read = vi.fn(async () => pairing).mockRejectedValueOnce(new Error('offline'))
    const update = vi.fn()
    const close = watchRelay(read, update)
    expect(read).not.toHaveBeenCalled()
    tab.hidden = false
    await vi.advanceTimersByTimeAsync(20_000)
    expect(update.mock.calls).toEqual([[null], [pairing]])
    close()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(read).toHaveBeenCalledTimes(2)
  })
})

describe('Multi-Scene Worlds',()=>{
  it('maps stable parcels to current deployment IDs independently of API order',()=>{
    const saved={...draft,source:draft.scenes[2].id}
    expect(worldDraft(world,{layout:saved,live:[],verified:null})).toEqual(saved)
    expect(pinWorldScenes(saved,[...live].reverse())?.scenes.map(s=>s.sceneId)).toEqual(live.map(s=>s.sceneId))
    expect(pinWorldScenes(saved,live.slice(0,2))).toBeNull()
    expect(pinWorldScenes(saved,[...live,live[2]])).toBeNull()
    const next=live.map(s=>({...s,sceneId:s.sceneId+'v2'}))
    expect(pinWorldScenes(saved,next)?.scenes[1].sceneId).toBe('bafymountainv2')
    expect(draft.scenes[0].sceneId).toBeUndefined()
  })
  it('rejects mismatched worlds, unknown fields, duplicate or malformed parts and private links',()=>{
    expect(parseMultiSceneWorld(draft,world)).toEqual(draft)
    expect(parseMultiSceneWorld(draft,'another.eth')).toBeNull()
    for(const bad of [{source:'missing'},{version:2},{url:'private'},{scenes:draft.scenes.slice(0,1)}])
      expect(parseMultiSceneWorld({...draft,...bad},world)).toBeNull()
    for(const bad of [{base:'0,00'},{base:'2147483648,0'},{name:'trick park'},{id:'part-2'},
      {name:'https://cast2.decentraland.org/s/secret'},{token:'secret'},{name:'bad\nname'},{name:'x'.repeat(65)}])
      expect(parseMultiSceneWorld({...draft,scenes:[{...draft.scenes[0],...bad},...draft.scenes.slice(1)]},world)).toBeNull()
  })
  it('shows the selected source and renders names as text',()=>{
    const saved={...draft,scenes:draft.scenes.map(s=>({...s,name:'<b>'+s.name+'</b>'}))}
    const html=renderToStaticMarkup(createElement(MultiSceneWorldPanel,{sceneId:'one',setupId:'link',world,saved,onSaved:()=>{}}))
    expect(html).toContain('&lt;b&gt;Aurora Gardens&lt;/b&gt;')
    expect(html).toContain('aria-expanded="false"')
  })
  it('only offers World layout management to authorized SDK World managers',()=>{
    const location:DclLinkedLocation={kind:'world',id:'setup',locationKey:world,worldName:world,base:'0,0',
      parcels:[],deploymentEntityId:null,startedAt:'2026-01-01',adoptable:false,worldLayout:draft}
    const card=(canManage:boolean,kind:DclLinkedLocation['kind'])=>renderToStaticMarkup(createElement(LinkedLocationCard,{
      location:{...location,kind},sceneId:'one',canManage,onUnlinked:()=>{},onAdopted:()=>{}}))
    expect(card(true,'world')).toContain('multiScene.title')
    expect(card(false,'world')).not.toContain('multiScene.title')
    expect(card(true,'parcels')).not.toContain('multiScene.title')
  })
})
