import { describe, expect, it } from 'vitest'
import { CAPTION_MAX_BYTES, parseCaptions, toVtt, type CaptionTrack } from '@virvixr/shared'
import { CaptionChoice, CaptionFiles, captionLayout, captionLine, captionTracksOf, ccText } from '../src/captions.js'
import { planScene } from '../src/plan.js'

const tracks: CaptionTrack[] = [
  { video: 'https://cdn/a.mp4', lang: 'en', label: 'English', src: 'https://cdn/a.en.vtt' },
  { video: 'https://cdn/a.mp4', lang: 'ja', label: '日本語', src: 'https://cdn/a.ja.vtt' },
  { video: 'https://cdn/b.mp4', lang: 'en', label: 'English', src: 'https://cdn/b.en.vtt' },
]
const VTT = 'WEBVTT\n\n00:01.000 --> 00:03.000\nHello\nthere\n'
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

describe('Hyperfy captions (LIV-42)', () => {
  it('reads each file once, then shows the line for the video time in the chosen language', async () => {
    const calls: string[] = []
    const files = new CaptionFiles(async (url) => {
      calls.push(url)
      return { ok: true, status: 200, json: async () => ({}), text: async () => VTT } as any
    }, () => 0)
    expect(captionLine(files, tracks, 'https://cdn/a.mp4', null, 2)).toBe('')
    expect(captionLine(files, tracks, 'https://cdn/a.mp4', 'en', 2)).toBe('') // loading
    await settle()
    expect(captionLine(files, tracks, 'https://cdn/a.mp4', 'en', 2)).toBe('Hello there')
    expect(captionLine(files, tracks, 'https://cdn/a.mp4', 'en', 4)).toBe('')
    expect(captionLine(files, tracks, 'https://cdn/b.mp4', 'ja', 2)).toBe('') // no Japanese for b
    expect(calls).toEqual(['https://cdn/a.en.vtt'])
  })

  it('a failed file is tried again after a while, not on every frame', async () => {
    let now = 0
    let n = 0
    const files = new CaptionFiles(async () => { n++; return undefined }, () => now)
    files.get('x')
    await settle()
    files.get('x')
    await settle()
    expect(n).toBe(1)
    now = 31_000
    files.get('x')
    expect(n).toBe(2)
  })

  it('the CC button cycles off, each language, off; and the scene tracks reach the plan', () => {
    const choice = new CaptionChoice()
    let changes = 0
    choice.onChange(() => changes++)
    expect(ccText(choice.lang, tracks)).toBe('CC off')
    choice.cycle(tracks)
    expect(ccText(choice.lang, tracks)).toBe('CC English')
    choice.cycle(tracks)
    expect(ccText(choice.lang, tracks)).toBe('CC 日本語')
    choice.cycle(tracks)
    expect(choice.lang).toBeNull()
    expect(changes).toBe(3)
    expect(captionTracksOf([tracks[0], { video: 1 }, null])).toEqual([tracks[0]])
    expect(captionLayout(4, 2.25)).toMatchObject({ width: 400, fontSize: 16 })
    const plan = planScene({
      videos: [{ sk: 'v', name: 'S', enabled: true, offType: 2, playlist: ['https://cdn/a.mp4'], captions: tracks, instances: [{ sk: 'i', enabled: true, position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 4, y: 2.25, z: 1 } }] }],
    } as any)
    expect(plan[0].captions).toEqual(tracks)
    // A live stream has no captions
    expect(planScene({ videos: [{ ...(plan as any), sk: 'v', enabled: true, isLive: true, enableLiveStream: true, liveSrc: 'https://live/x.m3u8', offType: 2, playlist: ['https://cdn/a.mp4'], captions: tracks, instances: [{ sk: 'i', enabled: true }] }] } as any)[0].captions).toEqual([])
  })

  it('rejects non-http(s) caption track src, caps oversized caption files, and neutralizes --> cue injection in toVtt', () => {
    expect(captionTracksOf([
      tracks[0],
      { video: 'https://cdn/a.mp4', lang: 'en', label: 'XSS', src: 'javascript:alert(1)' },
      { video: 'https://cdn/a.mp4', lang: 'en', label: 'File', src: 'file:///etc/passwd' },
    ])).toEqual([tracks[0]])

    expect(parseCaptions('a'.repeat(CAPTION_MAX_BYTES + 1))).toEqual({ ok: false, error: 'too_many' })

    const vtt = toVtt([{ start: 1000, end: 2000, text: 'Hello\n\n00:05.000 --> 00:09.000\nInjected' }])
    expect(vtt.match(/-->/g)).toHaveLength(1)
  })
})
