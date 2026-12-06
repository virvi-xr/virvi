import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { CAPTION_LABEL_MAX, CAPTION_MAX_BYTES, captionLang, parseCaptions, toVtt, type CaptionTrack } from '@virvixr/shared'
import { db } from '../db/connection.js'
import { mediaAssets, mediaCaptions, sceneElements, scenes, screenShowings } from '../db/schema.js'
import { createStorage } from '../storage/index.js'
import { isUuid } from '../auth/scene-from.js'
import { publishSceneTouched } from '../realtime/bus.js'
import { flatProperties } from '../services/scene-serializer.js'
import { normalizeUrl } from '../streaming/live-status.js'

/**
 * Captions for videos in the media library (LIV-42). A host adds a WebVTT or SRT file per language to one of their
 * videos; it's checked, stored as clean WebVTT, and listed on every screen that plays that video when the scene is sent.
 */
const storage = createStorage()

export class CaptionError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message)
  }
}

export interface CaptionRow {
  id: string
  lang: string
  label: string
  url: string
  cueCount: number
  createdAt: Date
}

const view = (r: typeof mediaCaptions.$inferSelect): CaptionRow => ({ id: r.id, lang: r.lang, label: r.label, url: r.url, cueCount: r.cueCount, createdAt: r.createdAt })

async function ownVideo(user: { id: string; role?: string }, mediaId: string) {
  if (!isUuid(mediaId)) throw new CaptionError(404, 'not_found', 'Video not found.')
  const asset = await db.query.mediaAssets.findFirst({ where: eq(mediaAssets.id, mediaId) })
  if (!asset) throw new CaptionError(404, 'not_found', 'Video not found.')
  if (asset.ownerId !== user.id && user.role !== 'admin') throw new CaptionError(403, 'forbidden', 'Forbidden')
  if (!asset.contentType.toLowerCase().startsWith('video/')) throw new CaptionError(400, 'not_a_video', 'Captions go on videos.')
  return asset
}

/** The videos' captions, by video id, in language order. */
export async function captionsOf(mediaIds: string[]): Promise<Map<string, CaptionRow[]>> {
  const out = new Map<string, CaptionRow[]>()
  const valid = mediaIds.filter(isUuid)
  if (!valid.length) return out
  const rows = await db.select().from(mediaCaptions).where(inArray(mediaCaptions.mediaId, valid)).orderBy(asc(mediaCaptions.createdAt))
  for (const r of rows) out.set(r.mediaId, [...(out.get(r.mediaId) ?? []), view(r)])
  return out
}

/** Adds (or replaces) the video's captions in `lang`. */
export async function addCaption(
  user: { id: string; role?: string },
  mediaId: string,
  body: { lang?: unknown; label?: unknown; text?: unknown },
): Promise<CaptionRow> {
  const asset = await ownVideo(user, mediaId)
  const lang = captionLang(body.lang)
  if (!lang) throw new CaptionError(400, 'bad_lang', 'Choose the language of the captions.')
  const label = typeof body.label === 'string' ? body.label.trim().slice(0, CAPTION_LABEL_MAX) : ''
  if (!label) throw new CaptionError(400, 'bad_label', 'Give the captions a name, like "English".')
  if (typeof body.text !== 'string') throw new CaptionError(400, 'bad_file', 'Choose a .vtt or .srt file.')
  if (Buffer.byteLength(body.text) > CAPTION_MAX_BYTES) throw new CaptionError(413, 'too_large', 'Caption files can be up to 1 MB.')
  const parsed = parseCaptions(body.text)
  if (!parsed.ok) {
    throw new CaptionError(400, parsed.error === 'too_many' ? 'too_many' : 'not_captions',
      parsed.error === 'too_many' ? 'That file has too many captions.' : "That file doesn't have any captions Virvi can read. Use a WebVTT (.vtt) or SubRip (.srt) file.")
  }
  const key = `${asset.ownerId}/captions/${randomUUID()}.vtt`
  const url = await storage.upload(key, Buffer.from(toVtt(parsed.cues), 'utf8'), 'text/vtt')
  const [old] = await db.select().from(mediaCaptions).where(and(eq(mediaCaptions.mediaId, mediaId), eq(mediaCaptions.lang, lang)))
  let row: typeof mediaCaptions.$inferSelect
  if (old) {
    ;[row] = await db.update(mediaCaptions).set({ label, storageKey: key, url, cueCount: parsed.cues.length }).where(eq(mediaCaptions.id, old.id)).returning()
    await storage.delete(old.storageKey).catch(() => {})
  } else {
    ;[row] = await db.insert(mediaCaptions).values({ mediaId, lang, label, storageKey: key, url, cueCount: parsed.cues.length }).returning()
  }
  await touchScenesPlaying(asset.publicUrl)
  return view(row)
}

export async function deleteCaption(user: { id: string; role?: string }, mediaId: string, captionId: string): Promise<void> {
  const asset = await ownVideo(user, mediaId)
  if (!isUuid(captionId)) throw new CaptionError(404, 'not_found', 'Captions not found.')
  const [row] = await db.delete(mediaCaptions).where(and(eq(mediaCaptions.id, captionId), eq(mediaCaptions.mediaId, mediaId))).returning()
  if (!row) throw new CaptionError(404, 'not_found', 'Captions not found.')
  await storage.delete(row.storageKey).catch(() => {})
  await touchScenesPlaying(asset.publicUrl)
}

/** Before a video is deleted: its caption files go too (the rows go with the video). */
export async function deleteCaptionFiles(mediaId: string): Promise<void> {
  if (!isUuid(mediaId)) return
  const rows = await db.select({ key: mediaCaptions.storageKey }).from(mediaCaptions).where(eq(mediaCaptions.mediaId, mediaId))
  for (const r of rows) await storage.delete(r.key).catch(() => {})
}

const playlistOf = (v: Record<string, unknown>): string[] =>
  Array.isArray(v.playlist) ? v.playlist.map(normalizeUrl).filter(Boolean) : []

/** Caption tracks for these video URLs (media library videos only), by URL. */
export async function tracksByUrl(urls: string[]): Promise<Map<string, CaptionTrack[]>> {
  const out = new Map<string, CaptionTrack[]>()
  if (!urls.length) return out
  const rows = await db.select({ video: mediaAssets.publicUrl, lang: mediaCaptions.lang, label: mediaCaptions.label, src: mediaCaptions.url })
    .from(mediaCaptions).innerJoin(mediaAssets, eq(mediaAssets.id, mediaCaptions.mediaId))
    .where(inArray(mediaAssets.publicUrl, urls)).orderBy(asc(mediaCaptions.createdAt))
  for (const r of rows) {
    const video = normalizeUrl(r.video)
    out.set(video, [...(out.get(video) ?? []), { video, lang: r.lang, label: r.label, src: r.src }])
  }
  return out
}

const withTracks = <E extends Record<string, unknown>>(v: E, by: Map<string, CaptionTrack[]>): E => {
  // Always the server's list: anything saved on the element under that name is dropped
  const { captions: _stored, ...rest } = v
  const tracks = playlistOf(v).flatMap((u) => by.get(u) ?? [])
  return (tracks.length ? { ...rest, captions: tracks } : rest) as unknown as E
}

/** A serialized preset with each video's caption tracks (`captions`), from the media library. */
export async function withCaptions<P extends { videos: Record<string, unknown>[] }>(preset: P): Promise<P> {
  const urls = [...new Set(preset.videos.flatMap(playlistOf))]
  if (!urls.length && !preset.videos.some((v) => 'captions' in v)) return preset
  const by = await tracksByUrl(urls)
  return { ...preset, videos: preset.videos.map((v) => withTracks(v, by)) }
}

/** Same for one serialized video element. */
export async function withCaptionsVideo<E extends Record<string, unknown>>(element: E): Promise<E> {
  return withTracks(element, await tracksByUrl(playlistOf(element)))
}

/** Captions changed: every scene whose live preset plays the video hears about it. */
async function touchScenesPlaying(videoUrl: string | null): Promise<void> {
  const url = normalizeUrl(videoUrl)
  if (!url) return
  try {
    const rows = await db.select({ sceneId: scenes.id, properties: sceneElements.properties }).from(sceneElements)
      .innerJoin(scenes, eq(scenes.activePresetId, sceneElements.presetId))
      .where(eq(sceneElements.type, 'video'))
    const hit = new Set<string>()
    for (const r of rows) if (playlistOf(flatProperties(r.properties)).includes(url)) hit.add(r.sceneId)
    // Scheduled showings that play it (LIV-87)
    const shows = await db.select({ sceneId: screenShowings.sceneId }).from(screenShowings)
      .where(sql`${screenShowings.items} @> ${JSON.stringify([{ url }])}::jsonb`)
    for (const r of shows) hit.add(r.sceneId)
    for (const id of hit) await publishSceneTouched(id)
  } catch (err) {
    console.error('[captions] scene touch failed:', err)
  }
}
