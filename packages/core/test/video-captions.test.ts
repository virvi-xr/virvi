import { describe, it, expect, vi } from 'vitest'
import { SceneManager } from '../src/SceneManager.js'
import { VirviStorageImpl } from '../src/storage.js'
import { EventBus } from '../src/events/EventBus.js'

/** LIV-42: captions on Decentraland screens, through the platform adapter. */
const VTT = 'WEBVTT\n\n00:01.000 --> 00:03.000\nHello\n\n00:04.000 --> 00:05.000\nBye\n'
const tracks = [
  { video: 'https://cdn/a.mp4', lang: 'en', label: 'English', src: 'https://cdn/a.en.vtt' },
  { video: 'https://cdn/a.mp4', lang: 'ja', label: '日本語', src: 'https://cdn/a.ja.vtt' },
]
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

function setup(extra: Record<string, unknown> = {}) {
  let next = 1
  let position: number | null = null
  const systems: Array<(dt: number) => void> = []
  const clicks = new Map<number, () => void>()
  const texts = new Map<number, string>()
  const adapter: any = {
    capabilities: { video: true, platformName: 'test' },
    createEntity: vi.fn(() => next++),
    destroyEntity: vi.fn(),
    setTransform: vi.fn(),
    setPlaneRenderer: vi.fn(),
    setMaterial: vi.fn(),
    setCollider: vi.fn(),
    removeCollider: vi.fn(),
    createVideoPlayer: vi.fn(),
    onPointerDown: vi.fn((e: number, _o: unknown, cb: () => void) => clicks.set(e, cb)),
    removePointerEvents: vi.fn((e: number) => clicks.delete(e)),
    setText: vi.fn((e: number, t: string) => texts.set(e, t)),
    getVideoPosition: vi.fn(() => position),
    fetchText: vi.fn(async () => VTT),
    registerSystem: vi.fn((f: (dt: number) => void) => systems.push(f)),
    unregisterSystem: vi.fn((f: (dt: number) => void) => systems.splice(systems.indexOf(f), 1)),
    ...extra,
  }
  const sm = new SceneManager(adapter, VirviStorageImpl.create(), new EventBus())
  const tick = () => { for (const s of [...systems]) s(0.3) }
  return { adapter, sm, clicks, texts, tick, setPosition: (p: number | null) => { position = p }, systems }
}

const inst = { sk: 'i1', enabled: true, position: { x: 8, y: 2, z: 8 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 4, y: 2.25, z: 1 } }
const screen = (extra: Record<string, unknown> = {}) => ({ sk: 'v1', name: 'Screen', enabled: true, offType: 2, playlist: ['https://cdn/a.mp4'], captions: tracks, instances: [inst], ...extra })

describe('captions on screens (LIV-42)', () => {
  it('a CC button cycles languages; the line follows the video time; off shows nothing', async () => {
    const { sm, clicks, texts, tick, setPosition, adapter } = setup()
    sm.handlePresetUpdate({ action: 'init', scenePreset: { videos: [screen()] } })
    expect(clicks.size).toBe(1)
    const [plate, press] = [...clicks.entries()][0]
    expect([...texts.values()]).toContain('CC off')
    setPosition(2)
    tick()
    expect([...texts.values()].filter((t) => t === 'Hello')).toHaveLength(0) // off
    press()
    expect([...texts.values()]).toContain('CC English')
    await settle() // the file loads
    tick()
    expect([...texts.values()]).toContain('Hello')
    expect(adapter.fetchText).toHaveBeenCalledWith('https://cdn/a.en.vtt')
    setPosition(4.5)
    tick()
    expect([...texts.values()]).toContain('Bye')
    press()
    press() // ja, then off
    expect([...texts.values()]).toContain('CC off')
    expect(plate).toBeGreaterThan(0)
  })

  it('no tracks, a live stream, or a platform without the pieces: no button', () => {
    const a = setup()
    a.sm.handlePresetUpdate({ action: 'init', scenePreset: { videos: [screen({ captions: [] })] } })
    expect(a.clicks.size).toBe(0)
    const b = setup()
    b.sm.handlePresetUpdate({ action: 'init', scenePreset: { videos: [screen({ isLive: true, enableLiveStream: true, liveSrc: 'https://live/x.m3u8' })] } })
    expect(b.clicks.size).toBe(0)
    const c = setup({ fetchText: undefined })
    c.sm.handlePresetUpdate({ action: 'init', scenePreset: { videos: [screen()] } })
    expect(c.clicks.size).toBe(0)
  })

  it('the button and line go with the screen, and when it changes to another mode', () => {
    const { sm, clicks, adapter } = setup()
    sm.handlePresetUpdate({ action: 'init', scenePreset: { videos: [screen()] } })
    expect(clicks.size).toBe(1)
    sm.handlePresetUpdate({ action: 'upsert', element: 'video', elementData: screen({ offType: 1, offImageSrc: 'https://img/x.png' }) })
    expect(clicks.size).toBe(0)
    sm.handlePresetUpdate({ action: 'upsert', element: 'video', elementData: screen() })
    expect(clicks.size).toBe(1)
    sm.handlePresetUpdate({ action: 'delete', element: 'video', elementData: { sk: 'v1' } })
    expect(clicks.size).toBe(0)
    expect(adapter.destroyEntity).toHaveBeenCalled()
  })
})

describe('captions on scheduled screens (LIV-42)', () => {
  const T0 = Date.UTC(2026, 10, 6, 0, 0)
  const FILM_VTT = 'WEBVTT\n\n00:05:00.000 --> 00:05:10.000\nFive minutes in\n'
  function scheduled() {
    let next = 1
    const clock = { now: T0 }
    const systems = new Set<(dt: number) => void>()
    const clicks = new Map<number, () => void>()
    const texts = new Map<number, string>()
    const adapter: any = {
      capabilities: { video: true, platformName: 'test' },
      createEntity: vi.fn(() => next++), destroyEntity: vi.fn(), setTransform: vi.fn(), setPlaneRenderer: vi.fn(),
      setMaterial: vi.fn(), setCollider: vi.fn(), removeCollider: vi.fn(), createVideoPlayer: vi.fn(),
      onPointerDown: vi.fn((e: number, _o: unknown, cb: () => void) => clicks.set(e, cb)),
      removePointerEvents: vi.fn((e: number) => clicks.delete(e)),
      setText: vi.fn((e: number, t: string) => texts.set(e, t)),
      getVideoPosition: vi.fn(() => null), // never used for a scheduled screen: the show's clock is
      fetchText: vi.fn(async () => FILM_VTT),
      registerSystem: vi.fn((f: any) => systems.add(f)), unregisterSystem: vi.fn((f: any) => systems.delete(f)),
    }
    const sm = new SceneManager(adapter, VirviStorageImpl.create(), new EventBus(), null, () => clock.now)
    const tick = (ms: number) => { clock.now += ms; for (const f of [...systems]) f(ms / 1000) }
    return { adapter, sm, clock, tick, clicks, texts }
  }
  const film = { video: 'https://cdn/film.mp4', lang: 'en', label: 'English', src: 'https://cdn/film.en.vtt' }
  const show = { showingId: 's1', startsAt: T0, title: 'Film', items: [{ url: 'https://cdn/reel.mp4', duration: 60, kind: 'ad' as const }, { url: 'https://cdn/film.mp4', duration: 5400 }] }
  const screen = { sk: 'v1', name: 'Screen', enabled: true, offType: 6, playlist: [], instances: [inst] }

  it('shows the film line by the show clock; nothing during the ad or the sign', async () => {
    const { sm, clicks, texts, tick } = scheduled()
    sm.handlePresetUpdate({ action: 'init', scenePreset: { videos: [screen] } })
    sm.handleScreenShowings({ elementId: 'v1', serverTime: T0, showings: [show], captions: [film] })
    expect(clicks.size).toBe(1)
    ;[...clicks.values()][0]() // English
    await settle()
    tick(300)
    expect([...texts.values()]).not.toContain('Five minutes in') // the ad
    tick((60 + 300 + 2) * 1000 - 300) // 5 min 2 s into the film, past the "Now showing" sign
    tick(300) // the next check, once the sign has come down: the film's file starts loading
    await settle()
    tick(300)
    expect([...texts.values()]).toContain('Five minutes in')
  })

  it('films that gain captions later get the button without restarting the screen', () => {
    const { sm, clicks, adapter } = scheduled()
    sm.handlePresetUpdate({ action: 'init', scenePreset: { videos: [screen] } })
    sm.handleScreenShowings({ elementId: 'v1', serverTime: T0, showings: [show] })
    expect(clicks.size).toBe(0)
    const players = adapter.createVideoPlayer.mock.calls.length
    sm.handleScreenShowings({ elementId: 'v1', serverTime: T0, showings: [show], captions: [film] })
    expect(clicks.size).toBe(1)
    expect(adapter.createVideoPlayer.mock.calls.length).toBe(players)
  })
})
