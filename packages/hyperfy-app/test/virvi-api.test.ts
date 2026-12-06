import { describe, expect, it } from 'vitest'
import { VirviApi } from '../src/virvi-api.js'

type Res = { ok: boolean; status: number; json(): Promise<unknown> } | undefined
type Call = { url: string; init: { method?: string; headers?: Record<string, string>; body?: string } }
const res = (status: number, body: unknown = {}): Res => ({ ok: status >= 200 && status < 300, status, json: async () => body })

function make(responses: Array<Res | Error>, pass: string | null = 'P', renew: (() => string | null) | null = null) {
  const calls: Call[] = []
  let auth = 0
  const api = new VirviApi({
    feedUrl: 'https://api.example',
    fetch: async (url, init) => {
      calls.push({ url, init: init as Call['init'] })
      const r = responses.shift()
      if (r instanceof Error) throw r
      return r
    },
    getPass: () => pass,
    onAuthFailure: async () => {
      auth++
      const next = renew ? renew() : null
      if (!next) return false
      pass = next
      return true
    },
  })
  return { api, calls, auth: () => auth }
}
const T = { position: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 45, z: 0 }, scale: { x: 1, y: 1, z: 1 } }
const body = (c: Call) => JSON.parse(c.init.body!)

describe('VirviApi', () => {
  it("lists the scene's streams (LIV-53)", async () => {
    const s = { id: 's1', name: 'Main Stage', hlsPlaylistUrl: 'https://live/main.m3u8', live: true, mine: false }
    const t = make([res(200, { streams: [s] })])
    expect(await t.api.listStreams('sc1')).toEqual({ ok: true, value: [s] })
    expect(t.calls[0].url).toBe('https://api.example/api/scenes/sc1/streams')
  })

  it("sets a screen's live source, keeping its other properties (PUT replaces them whole)", async () => {
    const scene = { scene: { id: 'sc1', activePresetId: 'p1', presets: [{ id: 'p1', name: 'Day', elements: [{ id: 'v1', type: 'video', properties: { offType: 1, liveSrc: 'old', volume: 0.5 } }] }] } }
    const t = make([res(200, scene), res(200, { element: {} })])
    expect((await t.api.setLiveSource('sc1', 'v1', 'https://live/main.m3u8')).ok).toBe(true)
    expect(t.calls.map((c) => [c.init.method, c.url])).toEqual([['GET', 'https://api.example/api/scenes/sc1'], ['PUT', 'https://api.example/api/elements/v1']])
    expect(body(t.calls[1])).toEqual({ properties: { offType: 1, liveSrc: 'https://live/main.m3u8', volume: 0.5 } })
  })

  it('a screen no longer in the scene is invalid, and nothing is written', async () => {
    const t = make([res(200, { scene: { id: 'sc1', presets: [{ id: 'p1', elements: [] }] } })])
    expect(await t.api.setLiveSource('sc1', 'v1', 'https://live/main.m3u8')).toEqual({ ok: false, reason: 'invalid' })
    expect(t.calls).toHaveLength(1)
  })

  it("removes every copy of an element and says how many went (LIV-12)", async () => {
    const t = make([res(200, { deleted: 3 })])
    expect(await t.api.deleteInstances('m1')).toEqual({ ok: true, value: { deleted: 3 } })
    expect(t.calls.map((c) => [c.init.method, c.url])).toEqual([['DELETE', 'https://api.example/api/elements/m1/instances']])
  })

  it("sets a screen's off image, keeping its other properties; '' clears it (LIV-54)", async () => {
    const scene = { scene: { id: 'sc1', presets: [{ id: 'p1', elements: [{ id: 'v1', properties: { offType: 2, liveSrc: 'x', offImageSrc: 'old.png' } }] }] } }
    const t = make([res(200, scene), res(200, { element: {} }), res(200, scene), res(200, { element: {} })])
    expect((await t.api.setOffImage('sc1', 'v1', 'https://cdn/poster.png')).ok).toBe(true)
    expect(body(t.calls[1])).toEqual({ properties: { offType: 2, liveSrc: 'x', offImageSrc: 'https://cdn/poster.png' } })
    expect((await t.api.setOffImage('sc1', 'v1', '')).ok).toBe(true)
    expect(body(t.calls[3])).toEqual({ properties: { offType: 2, liveSrc: 'x', offImageSrc: '' } })
  })

  it("sets an object's click action alone, and passes on the server's reason for refusing one (LIV-126)", async () => {
    const t = make([res(200, { element: {} }), res(400, { error: 'bad_click', message: 'Teleport to parcel coordinates like 52,-20.' })])
    const click = { type: 1, externalLink: 'https://tickets.example', showFeedback: false }
    expect((await t.api.setClick('m1', click)).ok).toBe(true)
    expect([t.calls[0].init.method, t.calls[0].url]).toEqual(['PUT', 'https://api.example/api/elements/m1'])
    expect(body(t.calls[0])).toEqual({ clickEvent: click })
    expect(await t.api.setClick('m1', { type: 5 })).toEqual({ ok: false, reason: 'invalid', message: 'Teleport to parcel coordinates like 52,-20.' })
  })

  it('403 on save maps to the no-access reason', async () => {
    const t = make([res(403, { error: 'Forbidden' })])
    expect(await t.api.saveTransform('i1', T)).toEqual({ ok: false, reason: 'no_access' })
    expect(t.auth()).toBe(0)
  })

  it('a 401 renews and retries once with the fresh pass', async () => {
    const t = make([res(401), res(200, { ok: 1 })], 'OLD', () => 'NEW')
    expect(await t.api.saveTransform('i1', T)).toEqual({ ok: true, value: { ok: 1 } })
    expect(t.auth()).toBe(1)
    expect(t.calls.map((c) => c.init.headers!.Authorization)).toEqual(['Bearer OLD', 'Bearer NEW'])
    expect(body(t.calls[1])).toEqual(body(t.calls[0]))
  })

  it('no pass renews first, then sends; a second 401 after renewing is auth without another retry', async () => {
    const n = make([res(200, {})], null, () => 'NEW')
    expect((await n.api.setEnabled('e1', true)).ok).toBe(true)
    expect(n.calls.map((c) => c.init.headers!.Authorization)).toEqual(['Bearer NEW'])
    const twice = make([res(401), res(401)], 'OLD', () => 'NEW')
    expect(await twice.api.setEnabled('e1', true)).toEqual({ ok: false, reason: 'auth' })
    expect(twice.calls).toHaveLength(2)
    expect(twice.auth()).toBe(1)
  })

  it('401 is auth and calls onAuthFailure; no pass is auth without a request', async () => {
    const t = make([res(401)])
    expect(await t.api.setEnabled('e1', true)).toEqual({ ok: false, reason: 'auth' })
    expect(t.auth()).toBe(1)
    const n = make([], null)
    expect(await n.api.setEnabled('e1', true)).toEqual({ ok: false, reason: 'auth' })
    expect(n.calls).toHaveLength(0)
    expect(n.auth()).toBe(1)
  })

  it('undefined fetch is lost-connection, then recovers', async () => {
    const t = make([undefined, new Error('boom'), res(200, { instance: { id: 'i1' } })])
    expect(await t.api.saveTransform('i1', T)).toEqual({ ok: false, reason: 'lost' })
    expect(await t.api.saveTransform('i1', T)).toEqual({ ok: false, reason: 'lost' })
    expect((await t.api.saveTransform('i1', T)).ok).toBe(true)
  })

  it("lists a screen's showings with their shows' starts in ms, and sends the host controls (LIV-87)", async () => {
    const raw = { id: 'sh1', title: 'Film', enabled: true, upcoming: [{ startsAt: '2027-01-15T08:00:00.000Z', lengthSeconds: 600 }] }
    const t = make([res(200, { showings: [raw, { id: 'sh2', title: null, enabled: false }] }), res(200, { showing: {} }), res(200, { showing: {} }), res(200, { showing: {} })])
    expect(await t.api.listShowings('v1')).toEqual({
      ok: true,
      value: [
        { id: 'sh1', title: 'Film', enabled: true, upcoming: [{ startsAt: Date.UTC(2027, 0, 15, 8), lengthSeconds: 600 }] },
        { id: 'sh2', title: '', enabled: false, upcoming: [] },
      ],
    })
    await t.api.controlShowing('sh1', 'delay', 5)
    await t.api.controlShowing('sh1', 'end')
    await t.api.controlShowing('sh1', 'play-now')
    expect(t.calls.map((c) => [c.init.method, c.url])).toEqual([
      ['GET', 'https://api.example/api/elements/v1/showings'],
      ['POST', 'https://api.example/api/showings/sh1/delay'],
      ['POST', 'https://api.example/api/showings/sh1/end'],
      ['POST', 'https://api.example/api/showings/sh1/play-now'],
    ])
    expect(t.calls.slice(1).map(body)).toEqual([{ minutes: 5 }, {}, {}])
  })

  it("a refused request keeps the server's message", async () => {
    const t = make([res(409, { error: 'showing_overlap', message: 'That would run into "Late", at 21:05.' }), res(409, { error: 'x' })])
    expect(await t.api.controlShowing('sh1', 'play-now')).toEqual({ ok: false, reason: 'invalid', message: 'That would run into "Late", at 21:05.' })
    expect(await t.api.controlShowing('sh1', 'play-now')).toEqual({ ok: false, reason: 'invalid' })
  })

  it('maps 400/404/409 to invalid and 5xx to server', async () => {
    const t = make([res(400), res(404), res(409), res(500), res(502)])
    const r = []
    for (let i = 0; i < 5; i++) r.push(await t.api.setLive('e1', true))
    expect(r.map((x) => (x.ok ? 'ok' : x.reason))).toEqual(['invalid', 'invalid', 'invalid', 'server', 'server'])
  })

  it('uses the real routes and bodies, with the pass as a bearer', async () => {
    const t = make([
      res(200, { instance: {} }),
      res(200, { element: {} }),
      res(200, { scene: {} }),
      res(200, { element: {} }),
      res(200, { items: [{ id: 'l1', name: 'Chair', kind: 'model', url: 'u' }] }),
      res(200, { assets: [{ id: 'a1', name: 'Rock' }], total: 1 }),
      res(201, { id: 'l2' }),
    ])
    await t.api.saveTransform('i1', T)
    await t.api.setEnabled('e1', false)
    await t.api.setPreset('s1', 'p1')
    await t.api.setLive('e1', true)
    const lib = await t.api.listLibrary('s1')
    const cat = await t.api.listCatalog('rock & roll')
    await t.api.addFromCatalog('s1', { id: 'a1' })
    const seen = t.calls.map((c) => `${c.init.method} ${c.url.replace('https://api.example', '')}`)
    expect(seen).toEqual([
      'PUT /api/instances/i1',
      'PUT /api/elements/e1',
      'PUT /api/scenes/s1',
      'POST /api/elements/e1/live',
      'GET /api/scenes/s1/library',
      'GET /api/assets?q=rock%20%26%20roll&limit=24',
      'POST /api/scenes/s1/library',
    ])
    expect(body(t.calls[0])).toEqual(T)
    expect(body(t.calls[1])).toEqual({ enabled: false })
    expect(body(t.calls[2])).toEqual({ activePresetId: 'p1' })
    expect(body(t.calls[3])).toEqual({ enabled: true })
    expect(t.calls[4].init.body).toBeUndefined()
    expect(body(t.calls[6])).toEqual({ assetItemId: 'a1' })
    expect(t.calls.every((c) => c.init.headers!.Authorization === 'Bearer P')).toBe(true)
    expect(lib).toEqual({ ok: true, value: [{ id: 'l1', name: 'Chair', kind: 'model', url: 'u' }] })
    expect(cat).toEqual({ ok: true, value: { assets: [{ id: 'a1', name: 'Rock' }], total: 1 } })
  })

  it('placeModel creates a model element then its instance; a failed instance removes the element', async () => {
    const t = make([res(201, { element: { id: 'e9' } }), res(201, { instance: { id: 'i9' } })])
    const r = await t.api.placeModel('p1', 'https://cdn/x/My%20Rock.glb', T)
    expect(r).toEqual({ ok: true, value: { elementId: 'e9', instanceId: 'i9' } })
    expect(t.calls[0].url).toBe('https://api.example/api/presets/p1/elements')
    expect(body(t.calls[0])).toEqual({ type: 'model', name: 'My Rock', properties: { modelSrc: 'https://cdn/x/My%20Rock.glb' } })
    expect(t.calls[1].url).toBe('https://api.example/api/elements/e9/instances')
    expect(body(t.calls[1])).toEqual(T)

    const f = make([res(201, { element: { id: 'e9' } }), res(403), res(200)])
    expect(await f.api.placeModel('p1', 'https://cdn/r.glb', T)).toEqual({ ok: false, reason: 'no_access' })
    expect(f.calls[2].init.method).toBe('DELETE')
    expect(f.calls[2].url).toBe('https://api.example/api/elements/e9')
  })

  it('placeModel takes a given name over the URL\'s file name, without .glb', async () => {
    const t = make([res(201, { element: { id: 'e9' } }), res(201, { instance: { id: 'i9' } })])
    await t.api.placeModel('p1', 'https://cdn/u/3cb079fe-bc44-4ebf-87db-459e003c7c3f.glb', T, ' Chair.glb ')
    expect(body(t.calls[0]).name).toBe('Chair')
  })

  it('getScene reads the scene and its presets with the pass', async () => {
    const t = make([res(200, { scene: { id: 's1', activePresetId: 'p1', presets: [{ id: 'p1', name: 'Day' }, { id: 'p2', name: 'Night', extra: 1 }] } })])
    expect(await t.api.getScene('s1')).toEqual({ ok: true, value: { id: 's1', activePresetId: 'p1', presets: [{ id: 'p1', name: 'Day' }, { id: 'p2', name: 'Night' }] } })
    expect(t.calls[0].url).toBe('https://api.example/api/scenes/s1')
    expect(t.calls[0].init).toMatchObject({ method: 'GET', headers: { Authorization: 'Bearer P' } })
  })

  it('encodes controlShowing control segment to prevent path traversal', async () => {
    const t = make([res(200, { ok: true })])
    await t.api.controlShowing('sh1', '../admin' as any)
    expect(t.calls[0].url).toBe('https://api.example/api/showings/sh1/..%2Fadmin')
  })
})
