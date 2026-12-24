import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const signedFetch = vi.hoisted(() => vi.fn())
vi.mock('~system/SignedFetch', () => ({ signedFetch }))

const sdk = vi.hoisted(() => {
  const stub = () => ({})
  const component = { createOrReplace: stub, getMutableOrNull: stub, getOrNull: () => null, has: () => false, deleteFrom: stub }
  return {
    ecs: {
      engine: { addEntity: () => 42, removeEntity: stub, addSystem: stub },
      GltfContainer: component,
      MeshCollider: { setBox: stub, setSphere: stub, setPlane: stub, deleteFrom: stub },
      ColliderLayer: { CL_NONE: 0, CL_POINTER: 1, CL_PHYSICS: 2 },
      Transform: component,
      MeshRenderer: { setPlane: stub, setBox: stub },
      Material: { setPbrMaterial: stub, setBasicMaterial: stub, Texture: { Common: stub, Video: stub } },
      AudioSource: component,
      Name: component,
      TextShape: component,
      PointerEvents: component,
      VideoPlayer: component,
      VideoEvent: { has: () => false },
      videoEventsSystem: { getVideoState: stub },
      VideoState: { VS_PLAYING: 3, VS_PAUSED: 4 },
      pointerEventsSystem: { onPointerDown: stub, removeOnPointerDown: stub, onPointerHoverEnter: stub, onPointerHoverLeave: stub, removeOnPointerHoverEnter: stub, removeOnPointerHoverLeave: stub },
      InputAction: { IA_POINTER: 0 },
      AvatarShape: component,
      AvatarBase: component,
      AvatarEquippedData: component,
    },
  }
})
vi.mock('@dcl/sdk/ecs', () => sdk.ecs)
vi.mock('@dcl/sdk/math', () => ({
  Vector3: { create: (x: number, y: number, z: number) => ({ x, y, z }) },
  Quaternion: { fromEulerDegrees: () => ({ x: 0, y: 0, z: 0, w: 1 }) },
  Color3: { White: () => ({}), create: () => ({}) },
  Color4: { create: () => ({}), White: () => ({}), Black: () => ({}) },
}))

import { CAPTION_MAX_BYTES } from '@virvixr/shared'
import { DclAdapter, isSafeExternalUrl } from '../src/DclAdapter.js'

describe('DclAdapter security hardening', () => {
  const origFetch = globalThis.fetch
  let adapter: DclAdapter

  beforeEach(() => {
    adapter = new DclAdapter()
  })

  afterEach(() => {
    globalThis.fetch = origFetch
  })

  it('preserves an empty Cast relay response and never retries a private request unsigned', async () => {
    const url = 'https://api.virvi.io/api/dcl/cast-relay/fixture/park'
    globalThis.fetch = vi.fn()
    signedFetch.mockResolvedValueOnce({ ok: true, status: 204, body: '' })
    const res = await adapter.signedOnlyRequest(url, { method: 'GET', body: '' })
    expect(res).toEqual({ status: 204, body: '' })
    expect(signedFetch.mock.calls[0][0].init).not.toHaveProperty('body')
    signedFetch.mockRejectedValueOnce(new Error('failed'))
    await expect(adapter.signedOnlyRequest(url, { method: 'POST', body: '{}' })).rejects.toThrow('failed')
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('isSafeExternalUrl rejects backslash host confusion, credentials, invalid ports, and control chars', () => {
    expect(isSafeExternalUrl('https://virvi.io/path?q=1#h')).toBe(true)
    expect(isSafeExternalUrl('http://localhost:3000/test')).toBe(true)

    for (const bad of [
      '',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'https://user:pass@virvi.io/',
      'https://evil.com\\@virvi.io/',
      'https://evil.com\\path',
      'https://virvi.io:0/',
      'https://virvi.io:99999/',
      'https://virvi.io/\r\nX-Test: 1',
      `https://virvi.io/${'a'.repeat(2000)}`,
    ]) {
      expect(isSafeExternalUrl(bad), bad).toBe(false)
    }
  })

  it('fetchText validates URL and enforces CAPTION_MAX_BYTES limit', async () => {
    await expect(adapter.fetchText('file:///etc/passwd')).rejects.toThrow(/Invalid text URL/)
    await expect(adapter.fetchText('https://user:pass@virvi.io/a.vtt')).rejects.toThrow(/Invalid text URL/)

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response('WEBVTT', { headers: { 'content-length': String(CAPTION_MAX_BYTES + 1) } }),
    ) as any
    await expect(adapter.fetchText('https://cdn.virvi.io/a.vtt')).rejects.toThrow(/Response too large/)

    globalThis.fetch = vi.fn().mockResolvedValue(new Response('x'.repeat(CAPTION_MAX_BYTES + 1))) as any
    await expect(adapter.fetchText('https://cdn.virvi.io/a.vtt')).rejects.toThrow(/Response too large/)

    globalThis.fetch = vi.fn().mockResolvedValue(new Response('WEBVTT\n\n00:00.000 --> 00:01.000\nHi\n')) as any
    await expect(adapter.fetchText('https://cdn.virvi.io/a.vtt')).resolves.toContain('WEBVTT')
  })

  it('movePlayer ignores non-finite coordinates without throwing', async () => {
    await expect(adapter.movePlayer({ x: Number.NaN, y: 0, z: 0 })).resolves.toBeUndefined()
    await expect(adapter.movePlayer({ x: 1, y: 2, z: 3 }, { x: Number.POSITIVE_INFINITY, y: 0, z: 0 })).resolves.toBeUndefined()
  })

  it('destroyEntity clears video position watch entries', () => {
    adapter.createVideoPlayer(7, { src: 'https://cdn.virvi.io/v.mp4' })
    expect(adapter.getVideoPosition(7)).toBeNull()
    adapter.destroyEntity(7)
    expect((adapter as any).positionWatched.has(7)).toBe(false)
    expect((adapter as any).positionReports.size).toBe(0)
  })
})
