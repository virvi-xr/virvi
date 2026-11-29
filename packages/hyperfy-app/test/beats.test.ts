import { describe, expect, it } from 'vitest'
import type { HyperfyBeat } from '@virvixr/shared'
import { BEAT_POLL, BeatPoller, BeatPresence, beatCardText } from '../src/beats.js'
import { BeatCardView } from '../src/beat-card-view.js'
import type { UiNode } from '../src/hud/view.js'

type Res = { ok: boolean; status: number; json(): Promise<unknown> } | undefined
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Fake = Record<string, any>

const beat = (over: Partial<HyperfyBeat> = {}): HyperfyBeat => ({
  id: 'b1', name: 'Gig', imageUrl: null, minPresentSeconds: 600, endsAt: '2030-01-01T00:00:00Z',
  code: 'b1.1.sig.h', claimUrl: 'https://virvi.io/claim/?c=1', qrUrl: 'https://api.virvi.io/api/hyperfy/beat-qr.png?c=1', refreshInMs: 12_000, ...over,
})
const ok = (body: unknown): Res => ({ ok: true, status: 200, json: async () => body })
const status = (code: number): Res => ({ ok: false, status: code, json: async () => ({}) })
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

function poller(responses: Res[]) {
  const seen: Array<HyperfyBeat | null> = []
  const delays: number[] = []
  const timers: Array<() => void> = []
  const urls: string[] = []
  const p = new BeatPoller({
    feedUrl: 'https://api.virvi.io', worldKey: 'k',
    fetch: async (url) => { urls.push(url); return responses.shift() },
    setTimeout: (fn, ms) => { timers.push(fn); delays.push(ms); return 0 },
    onBeat: (b) => seen.push(b),
  })
  return { p, seen, delays, urls, tick: async () => { timers.shift()!(); await settle() } }
}

describe('BeatPoller', () => {
  it('passes on each BEAT and asks again just after its code changes', async () => {
    const h = poller([ok({ beat: beat() }), ok({ beat: beat({ refreshInMs: 1 }) }), ok({ beat: null })])
    h.p.start()
    await settle()
    expect(h.urls[0]).toBe('https://api.virvi.io/api/hyperfy/beat')
    expect(h.seen).toEqual([beat()])
    expect(h.delays).toEqual([12_500])
    await h.tick()
    expect(h.delays[1]).toBe(BEAT_POLL.minMs)
    await h.tick()
    expect(h.seen[2]).toBeNull()
    expect(h.delays[2]).toBe(BEAT_POLL.idleMs)
  })

  it('keeps the last BEAT through a lost request; a refused key clears it', async () => {
    const h = poller([ok({ beat: beat() }), undefined, status(500), status(401)])
    h.p.start()
    await settle()
    await h.tick()
    await h.tick()
    expect(h.seen).toHaveLength(1)
    expect(h.delays.slice(1)).toEqual([BEAT_POLL.failMs, BEAT_POLL.failMs])
    await h.tick()
    expect(h.seen[1]).toBeNull()
  })
})

describe('BeatPresence', () => {
  it('shows the time left, then the code once the visitor has stayed long enough', () => {
    const p = new BeatPresence()
    p.enter('a', 0)
    p.enter('a', 500_000) // entering again keeps the first arrival
    expect(p.cardFor('a', beat(), 0)).toEqual({ status: 'waiting', beatId: 'b1', name: 'Gig', minutesLeft: 10 })
    expect(p.cardFor('a', beat(), 541_000)).toMatchObject({ status: 'waiting', minutesLeft: 1 })
    expect(p.cardFor('a', beat(), 600_000)).toEqual({ status: 'ready', beatId: 'b1', name: 'Gig', claimUrl: beat().claimUrl, qrUrl: beat().qrUrl })
    expect(p.cardFor('a', beat({ minPresentSeconds: 0 }), 0)?.status).toBe('ready')
    expect(p.cardFor('a', null, 0)).toBeNull()
    expect(p.cardFor('nobody', beat(), 0)).toBeNull()
    p.leave('a')
    expect(p.players()).toEqual([])
  })

  it('words the card', () => {
    expect(beatCardText({ status: 'waiting', beatId: 'b', name: 'Gig', minutesLeft: 1 }).body).toBe('Stay about 1 more minute to earn it.')
    expect(beatCardText({ status: 'waiting', beatId: 'b', name: 'Gig', minutesLeft: 4 })).toEqual({ title: 'Earn the Gig BEAT', body: 'Stay about 4 more minutes to earn it.' })
  })
})

describe('BeatCardView', () => {
  function host() {
    const shown: Fake[] = []
    return {
      shown,
      create(type: string, data: Record<string, unknown> = {}): UiNode {
        const n: Fake = { type, ...data, children: [] as Fake[], add(c: Fake) { this.children.push(c) }, remove() {} }
        return n as UiNode
      },
      add(n: Fake) { shown.push(n) },
      remove(n: Fake) { shown.splice(shown.indexOf(n), 1) },
    }
  }
  const find = (n: Fake, pred: (x: Fake) => boolean): Fake | undefined => (pred(n) ? n : n.children?.map((c: Fake) => find(c, pred)).find(Boolean))
  const ready = (qrUrl = 'q1') => ({ status: 'ready' as const, beatId: 'b1', name: 'Gig', claimUrl: 'https://virvi.io/claim/?c=1', qrUrl })

  it('draws the QR and opens the claim link; a new code swaps the QR in place; Hide keeps it away for that BEAT', () => {
    const h = host()
    const opened: string[] = []
    const v = new BeatCardView(h, (u) => opened.push(u))
    v.render({ status: 'waiting', beatId: 'b1', name: 'Gig', minutesLeft: 3 })
    expect(h.shown).toHaveLength(1)
    expect(find(h.shown[0], (x) => x.type === 'uiimage')).toBeUndefined()
    v.render(ready())
    const root = h.shown[0]
    expect(find(root, (x) => x.type === 'uiimage')?.src).toBe('q1')
    find(root, (x) => x.children?.some((c: Fake) => c.value === 'Claim on virvi.io'))!.onPointerDown()
    expect(opened).toEqual(['https://virvi.io/claim/?c=1'])
    v.render(ready('q2'))
    expect(h.shown).toEqual([root])
    expect(find(root, (x) => x.type === 'uiimage')?.src).toBe('q2')
    find(root, (x) => x.children?.some((c: Fake) => c.value === 'Hide'))!.onPointerDown()
    expect(h.shown).toEqual([])
    v.render(ready('q3'))
    expect(h.shown).toEqual([])
    v.render({ ...ready(), beatId: 'b2' })
    expect(h.shown).toHaveLength(1)
    v.render(null)
    expect(h.shown).toEqual([])
  })
})
