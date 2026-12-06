import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { checkStereoMode, readStereoMode } from '@virvixr/shared'
import { serializeSingleElement } from '../src/services/scene-serializer.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, testApp, tokenFor } from './helpers/factories.js'

describe('3D video stereoMode', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); app = await testApp() })
  afterEach(() => app.close())

  it('checks and reads valid stereo modes cleanly', () => {
    expect(checkStereoMode(undefined)).toEqual({ ok: true, value: null })
    expect(checkStereoMode(null)).toEqual({ ok: true, value: null })
    expect(checkStereoMode('none')).toEqual({ ok: true, value: null })
    expect(checkStereoMode('sbs')).toEqual({ ok: true, value: 'sbs' })
    expect(checkStereoMode('tb')).toEqual({ ok: true, value: 'tb' })
    expect(checkStereoMode('anaglyph').ok).toBe(false)
    expect(checkStereoMode(123).ok).toBe(false)
    expect(readStereoMode('sbs')).toBe('sbs')
    expect(readStereoMode('tb')).toBe('tb')
    expect(readStereoMode('bogus')).toBe('none')
    expect(readStereoMode(undefined)).toBe('none')
  })

  it('stores sbs/tb on video elements, omits none/null, serializes flat, and rejects invalid or non-video stereoMode', async () => {
    const user = await createUser()
    const { preset } = await createScene(user, 'AR Cinema')
    const headers = { authorization: `Bearer ${tokenFor(user)}` }

    // Create SBS video screen
    const created = await app.inject({
      method: 'POST',
      url: `/api/presets/${preset.id}/elements`,
      headers,
      payload: {
        type: 'video',
        name: '3D Screen',
        properties: { liveSrc: 'https://stream.example/3d.m3u8', enableLiveStream: true, stereoMode: 'sbs' },
      },
    })
    expect(created.statusCode).toBe(201)
    const el = created.json().element
    expect(el.properties.stereoMode).toBe('sbs')
    expect(serializeSingleElement(el).stereoMode).toBe('sbs')

    // Switch to TB
    const toTb = await app.inject({
      method: 'PUT',
      url: `/api/elements/${el.id}`,
      headers,
      payload: { properties: { ...el.properties, stereoMode: 'tb' } },
    })
    expect(toTb.statusCode).toBe(200)
    expect(toTb.json().element.properties.stereoMode).toBe('tb')

    // Clearing back to 'none' or null removes the key
    const toNone = await app.inject({
      method: 'PUT',
      url: `/api/elements/${el.id}`,
      headers,
      payload: { properties: { ...el.properties, stereoMode: 'none' } },
    })
    expect(toNone.statusCode).toBe(200)
    expect(toNone.json().element.properties.stereoMode).toBeUndefined()

    // Invalid value rejected with 400 bad_stereo_mode
    const bad = await app.inject({
      method: 'PUT',
      url: `/api/elements/${el.id}`,
      headers,
      payload: { properties: { ...el.properties, stereoMode: 'vr360' } },
    })
    expect(bad.statusCode).toBe(400)
    expect(bad.json().error).toBe('bad_stereo_mode')

    // Non-video element rejects non-null stereoMode
    const nonVideo = await app.inject({
      method: 'POST',
      url: `/api/presets/${preset.id}/elements`,
      headers,
      payload: { type: 'image', name: 'Poster', properties: { textureSrc: 'https://cdn.example/a.png', stereoMode: 'sbs' } },
    })
    expect(nonVideo.statusCode).toBe(400)
    expect(nonVideo.json().error).toBe('bad_stereo_mode')
  })
})
