import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { Virvi } from '../src/Virvi.js'

const adapter = {
  capabilities: { platformName: 'decentraland' },
  getPlatformUser: async () => ({ id: 'u' }),
  getSceneInfo: async () => ({ sceneId: null }),
  getEnvironment: async () => ({}),
  getAuthProof: async () => ({}),
  registerSystem: () => {},
  unregisterSystem: () => {},
} as any

describe('Virvi.authenticate binding', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('a new sign-in starts with no binding, so a failed one never keeps the previous scene', async () => {
    const ok = { accessToken: 'a', refreshToken: 'r', user: { id: 'u', role: 'user' }, scene: { sceneId: 's1', locationId: 'l1' } }
    let fail = false
    vi.stubGlobal('fetch', vi.fn(async () => (fail ? new Response('{}', { status: 500 }) : new Response(JSON.stringify(ok), { status: 200 }))))
    const virvi = new Virvi(adapter)
    await virvi.authenticate({ apiUrl: 'https://api.example' } as any)
    expect(virvi.binding).toEqual({ sceneId: 's1', locationId: 'l1' })
    fail = true
    await expect(virvi.authenticate({ apiUrl: 'https://api.example' } as any)).rejects.toBeTruthy()
    expect(virvi.binding).toBeNull()
  })
})

const answer = (sceneId: string | null, editing?: object) =>
  ({ accessToken: 'a', refreshToken: null, user: { id: 'u', role: 'user' }, scene: { sceneId, locationId: 'l1' }, ...(editing ? { editing } : {}) })

function signedAdapter(answers: Array<object | Error>) {
  const signedRequest = vi.fn(async () => {
    const a = answers.length > 1 ? answers.shift()! : answers[0]
    if (a instanceof Error) throw a
    return { status: 200, body: JSON.stringify(a) }
  })
  const systems = new Set<(dt: number) => void>()
  return {
    adapter: { ...adapter, signedRequest, registerSystem: (f: any) => systems.add(f), unregisterSystem: (f: any) => systems.delete(f) },
    signedRequest,
    systems,
  }
}

const off = { state: 'off', reason: 'preview_unapproved', preview: true }
const on = { state: 'on', role: 'host', editAreas: null, preview: { approvalId: 'p1', expiresAt: '2026-12-13T00:00:00Z' } }
const cfg = { apiUrl: 'https://api.example' } as any

describe('Virvi.editingStatus', () => {
  // A first sign-in that fails on the signed path falls back to a plain fetch: make that fail too.
  beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 }))))
  afterEach(() => vi.unstubAllGlobals())

  it('carries the answer\'s editing status, and null when the server sent none', async () => {
    const { adapter: a } = signedAdapter([answer('s1', off), answer('s1')])
    const virvi = new Virvi(a)
    expect(virvi.editingStatus).toBeNull()
    await virvi.authenticate(cfg)
    expect(virvi.editingStatus).toEqual(off)
    await virvi.authenticate(cfg)
    expect(virvi.editingStatus).toBeNull()
  })

  it('a failed sign-in clears a previous editing status', async () => {
    const { adapter: a } = signedAdapter([answer('s1', off), new Error('down')])
    const virvi = new Virvi(a)
    await virvi.authenticate(cfg)
    await expect(virvi.authenticate(cfg)).rejects.toBeTruthy()
    expect(virvi.editingStatus).toBeNull()
  })
})

describe('Virvi.signInAgain', () => {
  function setup(answers: Array<object | Error>) {
    const { adapter: a, signedRequest, systems } = signedAdapter(answers)
    const virvi = new Virvi(a)
    const colyseus = (virvi as any).colyseus
    const leave = vi.spyOn(colyseus, 'leaveRoom').mockImplementation(() => {})
    const connect = vi.spyOn(virvi, 'connectToScene').mockResolvedValue({} as any)
    return { virvi, signedRequest, systems, leave, connect }
  }

  it('refreshes binding and editing and leaves a working connection alone when the scene is unchanged', async () => {
    const { virvi, leave, connect } = setup([answer('s1', off), answer('s1', on)])
    await virvi.authenticate(cfg)
    await virvi.signInAgain()
    expect(virvi.editingStatus).toEqual(on)
    expect(virvi.binding).toEqual({ sceneId: 's1', locationId: 'l1' })
    expect(leave).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
  })

  it('reconnects the room when the bound scene changed (null to the configured scene)', async () => {
    const { virvi, systems, leave, connect } = setup([answer(null, off), answer('s1', on)])
    await virvi.authenticate(cfg)
    expect(systems.size).toBe(0)
    await virvi.signInAgain()
    expect(virvi.binding?.sceneId).toBe('s1')
    expect(leave).toHaveBeenCalledTimes(1)
    expect(connect).toHaveBeenCalledWith('s1', undefined)
    expect(systems.size).toBe(1)
  })

  it('leaves the room and stops renewal when the binding goes from a scene to null', async () => {
    const { virvi, systems, leave, connect } = setup([answer('s1', on), answer(null, off)])
    await virvi.authenticate(cfg)
    expect(systems.size).toBe(1)
    ;(virvi as any)._sceneId = 's1'
    ;(virvi as any).setState('connected', { sceneId: 's1' })
    await virvi.signInAgain()
    expect(virvi.binding?.sceneId).toBeNull()
    expect(virvi.editingStatus).toEqual(off)
    expect(leave).toHaveBeenCalledTimes(1)
    expect(connect).not.toHaveBeenCalled()
    expect(systems.size).toBe(0)
    expect(virvi.sceneId).toBeNull()
    expect(virvi.connectionState).toBe('authenticated')
  })

  it('moves from one scene to another: leaves once and connects the new scene', async () => {
    const { virvi, leave, connect } = setup([answer('s1', on), answer('s2', on)])
    await virvi.authenticate(cfg)
    await virvi.signInAgain()
    expect(virvi.binding?.sceneId).toBe('s2')
    expect(leave).toHaveBeenCalledTimes(1)
    expect(connect).toHaveBeenCalledTimes(1)
    expect(connect).toHaveBeenCalledWith('s2', undefined)
  })

  it('repeats the options of the first connect when it reconnects', async () => {
    const { virvi, connect } = setup([answer('s1', on), answer('s2', on)])
    await virvi.authenticate(cfg)
    ;(virvi as any).connectOpts = { hud: true }
    await virvi.signInAgain()
    expect(connect).toHaveBeenCalledWith('s2', { hud: true })
  })

  it('rejects and keeps the previous state when the sign-in fails', async () => {
    const { virvi, leave, connect } = setup([answer('s1', off), new Error('offline')])
    await virvi.authenticate(cfg)
    await expect(virvi.signInAgain()).rejects.toThrow('offline')
    expect(virvi.editingStatus).toEqual(off)
    expect(virvi.binding?.sceneId).toBe('s1')
    expect(leave).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
  })

  it('hands the room the new pass only when the same scene stays bound (no auth_renew with a visitor pass)', async () => {
    // The waiting poll: a preview not yet approved stays unbound, sign-in after sign-in
    const { virvi } = setup([answer(null, off)])
    await virvi.authenticate(cfg)
    const colyseus = (virvi as any).colyseus
    vi.spyOn(colyseus, 'getRoom').mockReturnValue({})
    const send = vi.spyOn(colyseus, 'send').mockImplementation(() => {})
    await virvi.signInAgain()
    await virvi.signInAgain()
    expect(send.mock.calls.filter(([type]) => type === 'auth_renew')).toHaveLength(0)
  })

  it('still hands the room the new pass when the same scene stays bound', async () => {
    const { virvi } = setup([answer('s1', on)])
    await virvi.authenticate(cfg)
    const colyseus = (virvi as any).colyseus
    vi.spyOn(colyseus, 'getRoom').mockReturnValue({})
    const send = vi.spyOn(colyseus, 'send').mockImplementation(() => {})
    await virvi.signInAgain()
    expect(send.mock.calls.filter(([type]) => type === 'auth_renew')).toHaveLength(1)
  })

  it('a scene to null, or one scene to another: no auth_renew to the room being left', async () => {
    for (const next of [answer(null, off), answer('s2', on)]) {
      const { virvi } = setup([answer('s1', on), next])
      await virvi.authenticate(cfg)
      const colyseus = (virvi as any).colyseus
      vi.spyOn(colyseus, 'getRoom').mockReturnValue({})
      const send = vi.spyOn(colyseus, 'send').mockImplementation(() => {})
      await virvi.signInAgain()
      expect(send.mock.calls.filter(([type]) => type === 'auth_renew')).toHaveLength(0)
    }
  })

  it('shares one sign-in between overlapping calls', async () => {
    const { virvi, signedRequest } = setup([answer('s1', off)])
    await virvi.authenticate(cfg)
    await Promise.all([virvi.signInAgain(), virvi.signInAgain()])
    expect(signedRequest).toHaveBeenCalledTimes(2)
  })
})

describe('Virvi.connectToScene listeners', () => {
  it('reconnecting twice runs the scene_initialized effects once per event, for the current scene', async () => {
    const { adapter: a } = signedAdapter([answer('s1', on)])
    const virvi = new Virvi(a)
    await virvi.authenticate(cfg)
    const colyseus = (virvi as any).colyseus
    vi.spyOn(colyseus, 'connect').mockImplementation(() => {})
    vi.spyOn(colyseus, 'joinSceneRoom').mockResolvedValue({} as any)
    const start = vi.spyOn((virvi as any).ads, 'start').mockResolvedValue(undefined as any)
    const seen: unknown[] = []
    virvi.onStateChange((st: string, d: any) => { if (st === 'connected') seen.push(d.sceneId) })
    for (const id of ['s1', 's2', 's3']) {
      const p = virvi.connectToScene(id)
      await vi.waitFor(() => expect((colyseus.joinSceneRoom as any)).toHaveBeenCalledTimes(['s1', 's2', 's3'].indexOf(id) + 1))
      ;(virvi as any).events.emit('scene_initialized')
      await p
    }
    expect(seen).toEqual(['s1', 's2', 's3'])
    expect(start).toHaveBeenCalledTimes(3)
  })
})
