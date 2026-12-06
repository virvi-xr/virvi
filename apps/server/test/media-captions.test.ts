import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { captionAt, nextCaptionLang, parseCaptions, toVtt, captionLangs, tracksFor } from '@virvixr/shared'
import { db } from '../src/db/connection.js'
import { mediaAssets, mediaCaptions, screenShowings } from '../src/db/schema.js'
import { screenShowingsMessages } from '../src/scenes/showings.js'
import { sceneSnapshot } from '../src/hyperfy/snapshot.js'
import { captionsOf, deleteCaption, deleteCaptionFiles } from '../src/media/captions.js'
import { resetDb } from './helpers/db.js'
import { createElement, createScene, createUser, testApp, tokenFor } from './helpers/factories.js'

const SRT = `1
00:00:01,000 --> 00:00:03,500
<i>Hello</i> there

2
00:00:04,000 --> 00:00:05,000
{\\an8}Second &amp; last
`
const VTT = `WEBVTT - a title

NOTE a comment

intro
00:01.000 --> 00:02.000 align:start
Bonjour

00:01.500 --> 00:03.000
<v Ana>Overlap</v>
`

describe('caption files (LIV-42)', () => {
  it('reads SRT and WebVTT, drops markup and non-cues, and writes clean WebVTT', () => {
    const srt = parseCaptions(SRT)
    expect(srt).toEqual({ ok: true, cues: [{ start: 1000, end: 3500, text: 'Hello there' }, { start: 4000, end: 5000, text: 'Second & last' }] })
    const vtt = parseCaptions(VTT)
    expect(vtt.ok && vtt.cues).toEqual([{ start: 1000, end: 2000, text: 'Bonjour' }, { start: 1500, end: 3000, text: 'Overlap' }])
    expect(toVtt(srt.ok ? srt.cues : [])).toBe('WEBVTT\n\n00:00:01.000 --> 00:00:03.500\nHello there\n\n00:00:04.000 --> 00:00:05.000\nSecond & last\n')
    expect(parseCaptions(toVtt(srt.ok ? srt.cues : []))).toEqual(srt)
    expect(parseCaptions('')).toEqual({ ok: false, error: 'empty' })
    expect(parseCaptions('just some text\n\nmore')).toEqual({ ok: false, error: 'not_captions' })
    expect(parseCaptions('00:00:05,000 --> 00:00:01,000\nbackwards')).toEqual({ ok: false, error: 'not_captions' })
  })

  it('finds the line for a moment, overlaps included, and cycles languages', () => {
    const p = parseCaptions(VTT)
    const cues = p.ok ? p.cues : []
    expect(captionAt(cues, 500)).toBe('')
    expect(captionAt(cues, 1200)).toBe('Bonjour')
    expect(captionAt(cues, 1700)).toBe('Bonjour\nOverlap')
    expect(captionAt(cues, 2500)).toBe('Overlap')
    expect(captionAt(cues, 3000)).toBe('')
    expect(nextCaptionLang(['en', 'ja'], null)).toBe('en')
    expect(nextCaptionLang(['en', 'ja'], 'en')).toBe('ja')
    expect(nextCaptionLang(['en', 'ja'], 'ja')).toBeNull()
    expect(nextCaptionLang([], null)).toBeNull()
    const tracks = [{ video: 'a', lang: 'en', label: 'English', src: '1' }, { video: 'b', lang: 'ja', label: '日本語', src: '2' }, { video: 'b', lang: 'en', label: 'English', src: '3' }]
    expect(captionLangs(tracks)).toEqual(['en', 'ja'])
    expect(tracksFor(tracks, 'b').map((t) => t.src)).toEqual(['2', '3'])
  })
})

describe('captions on media library videos', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); app = await testApp() })
  afterEach(async () => { await app.close() })

  async function setup() {
    const owner = await createUser()
    const [video] = await db.insert(mediaAssets).values({ ownerId: owner.id, filename: 'film.mp4', contentType: 'video/mp4', sizeBytes: 1, storageKey: 'k/film.mp4', publicUrl: 'https://cdn.example/film.mp4' }).returning()
    const [image] = await db.insert(mediaAssets).values({ ownerId: owner.id, filename: 'p.png', contentType: 'image/png', sizeBytes: 1, storageKey: 'k/p.png', publicUrl: 'https://cdn.example/p.png' }).returning()
    const as = { authorization: `Bearer ${tokenFor(owner)}` }
    const add = (mediaId: string, payload: Record<string, unknown>) => app.inject({ method: 'POST', url: `/api/media/${mediaId}/captions`, headers: as, payload })
    return { owner, video, image, as, add }
  }

  it('adds a track per language (a second file in a language replaces it), lists and deletes them', async () => {
    const { video, as, add } = await setup()
    const en = await add(video.id, { lang: 'en', label: 'English', text: SRT })
    expect(en.statusCode, en.body).toBe(201)
    expect(en.json().caption).toMatchObject({ lang: 'en', label: 'English', cueCount: 2 })
    expect(en.json().caption.url).toMatch(/\.vtt$/)
    const ja = await add(video.id, { lang: 'ja', label: '日本語', text: VTT })
    expect(ja.statusCode).toBe(201)
    const again = await add(video.id, { lang: 'en', label: 'English (SDH)', text: VTT })
    expect(again.json().caption.id).toBe(en.json().caption.id)
    const list = (await app.inject({ method: 'GET', url: '/api/media', headers: as })).json().assets
    const mine = list.find((a: any) => a.id === video.id)
    expect(mine.captions.map((c: any) => [c.lang, c.label])).toEqual([['en', 'English (SDH)'], ['ja', '日本語']])
    expect(list.find((a: any) => a.contentType === 'image/png').captions).toBeUndefined()
    const del = await app.inject({ method: 'DELETE', url: `/api/media/${video.id}/captions/${ja.json().caption.id}`, headers: as })
    expect(del.statusCode).toBe(204)
    expect(await db.select().from(mediaCaptions)).toHaveLength(1)
    // Deleting the video takes its captions with it
    expect((await app.inject({ method: 'DELETE', url: `/api/media/${video.id}`, headers: as })).statusCode).toBe(204)
    expect(await db.select().from(mediaCaptions)).toHaveLength(0)
  })

  it('refuses images, bad languages, files that are not captions, and other people', async () => {
    const { video, image, add } = await setup()
    expect((await add(image.id, { lang: 'en', label: 'English', text: SRT })).json().error).toBe('not_a_video')
    expect((await add(video.id, { lang: 'English', label: 'English', text: SRT })).json().error).toBe('bad_lang')
    expect((await add(video.id, { lang: 'en', label: ' ', text: SRT })).json().error).toBe('bad_label')
    expect((await add(video.id, { lang: 'en', label: 'English', text: 'hello' })).json().error).toBe('not_captions')
    expect((await add(video.id, { lang: 'en', label: 'English', text: 'x'.repeat(1_000_001) })).statusCode).toBe(413)
    const stranger = await createUser()
    const res = await app.inject({ method: 'POST', url: `/api/media/${video.id}/captions`, headers: { authorization: `Bearer ${tokenFor(stranger)}` }, payload: { lang: 'en', label: 'English', text: SRT } })
    expect(res.statusCode).toBe(403)
  })

  it('screens that play the video list its tracks when the scene is sent; nothing stored on the element leaks', async () => {
    const { owner, video, add } = await setup()
    const { scene, preset } = await createScene(owner)
    await createElement(preset.id, { type: 'video', name: 'Screen', properties: { playlist: [video.publicUrl, 'https://elsewhere.example/x.mp4'], captions: [{ video: 'x', lang: 'xx', label: 'fake', src: 'https://evil.example' }] } })
    await createElement(preset.id, { type: 'video', name: 'Other', properties: { playlist: ['https://elsewhere.example/x.mp4'] } })
    const before = (await sceneSnapshot(scene.id))!
    const videos = (before.scene as any).videos
    expect(videos.every((v: any) => v.captions === undefined)).toBe(true)
    const en = (await add(video.id, { lang: 'en', label: 'English', text: SRT })).json().caption
    const after = (await sceneSnapshot(scene.id))!
    expect(after.version).not.toBe(before.version)
    const screen = (after.scene as any).videos.find((v: any) => v.name === 'Screen')
    expect(screen.captions).toEqual([{ video: video.publicUrl, lang: 'en', label: 'English', src: en.url }])
    expect((after.scene as any).videos.find((v: any) => v.name === 'Other').captions).toBeUndefined()
    // The stored file is clean WebVTT
    const [row] = await db.select().from(mediaCaptions).where(eq(mediaCaptions.id, en.id))
    expect(row.cueCount).toBe(2)
  })

  it('scheduled showings carry their films\' captions, not the ads\'', async () => {
    const { owner, video, add } = await setup()
    const { scene, preset } = await createScene(owner)
    const screen = await createElement(preset.id, { type: 'video', name: 'Cinema', properties: { offType: 6 } })
    const [ad] = await db.insert(mediaAssets).values({ ownerId: owner.id, filename: 'ad.mp4', contentType: 'video/mp4', sizeBytes: 1, storageKey: 'k/ad.mp4', publicUrl: 'https://cdn.example/ad.mp4' }).returning()
    await db.insert(screenShowings).values({ sceneId: scene.id, elementId: screen.id, title: 'Film', recurrence: 'daily', startDate: '2020-01-01', startTime: '00:00', timezone: 'UTC',
      items: [{ url: ad.publicUrl!, duration: 30, kind: 'ad' }, { url: video.publicUrl!, duration: 5400, kind: 'video' }] })
    expect((await screenShowingsMessages([screen.id]))[0].captions).toBeUndefined()
    const en = (await add(video.id, { lang: 'en', label: 'English', text: SRT })).json().caption
    await add(ad.id, { lang: 'en', label: 'English', text: SRT })
    const [msg] = await screenShowingsMessages([screen.id])
    expect(msg.showings.length).toBeGreaterThan(0)
    expect(msg.captions).toEqual([{ video: video.publicUrl, lang: 'en', label: 'English', src: en.url }])
  })

  it('rejects non-UUID media and caption ids with 404 instead of 500', async () => {
    const { owner, video } = await setup()
    expect(await captionsOf(['not-a-uuid'])).toEqual(new Map())
    await deleteCaptionFiles('not-a-uuid')
    await expect(deleteCaption(owner, 'not-a-uuid', 'not-a-uuid')).rejects.toMatchObject({ status: 404, code: 'not_found' })
    await expect(deleteCaption(owner, video.id, 'not-a-uuid')).rejects.toMatchObject({ status: 404, code: 'not_found' })
  })
})
