import { describe, it, expect, vi } from 'vitest'
import { Virvi } from '../src/Virvi.js'

const makeAdapter = () =>
  ({
    capabilities: { platformName: 'decentraland' },
    getPlatformUser: async () => ({ id: 'u1', displayName: 'Ada', walletAddress: '0x00000000000000000000000000000000000000aa' }),
    getSceneInfo: async () => ({ sceneId: null }),
    getEnvironment: async () => ({}),
    getAuthProof: async () => ({}),
    registerSystem: () => {},
    unregisterSystem: () => {},
  }) as any

function wireFakeColyseus(virvi: Virvi) {
  const handlers = new Map<string, (msg: unknown) => void>()
  const joinSceneRoom = vi.fn(async () => ({ sessionId: 'sess-1' }))
  const colyseus = (virvi as any).colyseus
  colyseus.connect = vi.fn()
  colyseus.joinSceneRoom = joinSceneRoom
  colyseus.onMessage = vi.fn((type: string, cb: (msg: unknown) => void) => {
    handlers.set(type, cb)
  })
  colyseus.onLeave = vi.fn()
  colyseus.getRoom = vi.fn(() => ({ sessionId: 'sess-1' }))
  colyseus.isConnected = vi.fn(() => true)
  return { handlers, joinSceneRoom }
}

describe('Virvi.connectToScene options (LIV-192)', () => {
  it('passes source=scene and hud=false by default', async () => {
    const virvi = new Virvi(makeAdapter())
    const { handlers, joinSceneRoom } = wireFakeColyseus(virvi)
    const handlePreset = vi.spyOn((virvi as any).sceneManager, 'handlePresetUpdate').mockImplementation(() => {})
    const startAds = vi.spyOn((virvi as any).ads, 'start').mockResolvedValue(undefined)

    const p = virvi.connectToScene('scene-1')
    await vi.waitFor(() => expect(joinSceneRoom).toHaveBeenCalledTimes(1))
    expect(joinSceneRoom).toHaveBeenCalledWith(
      'scene-1',
      expect.objectContaining({ source: 'scene', hud: false }),
    )

    handlers.get('scene_preset_update')?.({ action: 'init', scenePreset: { sk: 'p1' } })
    await p
    expect(handlePreset).toHaveBeenCalledTimes(1)
    expect(startAds).toHaveBeenCalledTimes(1)
  })

  it('supports wearable content-free mode (renderContent=false) and fans out onRoomMessage', async () => {
    const virvi = new Virvi(makeAdapter())
    const { handlers, joinSceneRoom } = wireFakeColyseus(virvi)
    const handlePreset = vi.spyOn((virvi as any).sceneManager, 'handlePresetUpdate').mockImplementation(() => {})
    const handleChange = vi.spyOn((virvi as any).sceneManager, 'handlePresetChange').mockImplementation(() => {})
    const handleVideo = vi.spyOn((virvi as any).sceneManager, 'handleVideoStatus').mockImplementation(() => {})
    const startAds = vi.spyOn((virvi as any).ads, 'start').mockResolvedValue(undefined)

    const seen: unknown[] = []
    const off = virvi.onRoomMessage('scene_preset_update', (m) => seen.push(m))

    const p = virvi.connectToScene('scene-2', { source: 'wearable', hud: true, renderContent: false })
    await vi.waitFor(() => expect(joinSceneRoom).toHaveBeenCalledTimes(1))
    expect(joinSceneRoom).toHaveBeenCalledWith(
      'scene-2',
      expect.objectContaining({ source: 'wearable', hud: true }),
    )

    const initMsg = { action: 'init', scenePreset: { sk: 'p2' } }
    handlers.get('scene_preset_update')?.(initMsg)
    await p

    handlers.get('scene_change_preset')?.({ scenePreset: { sk: 'p3' } })
    handlers.get('scene_video_status')?.({ sk: 'v1', live: true })

    expect(handlePreset).not.toHaveBeenCalled()
    expect(handleChange).not.toHaveBeenCalled()
    expect(handleVideo).not.toHaveBeenCalled()
    expect(startAds).not.toHaveBeenCalled()
    expect(seen).toEqual([initMsg])

    off()
    handlers.get('scene_preset_update')?.({ action: 'update' })
    expect(seen).toHaveLength(1)
  })
})
