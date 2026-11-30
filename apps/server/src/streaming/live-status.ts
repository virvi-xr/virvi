import { eq } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { streamingServers, scenes, sceneElements } from '../db/schema.js'
import { serializeSingleElement } from '../services/scene-serializer.js'
import { publishSceneTouched } from '../realtime/bus.js'
import { isDclStream } from '@virvixr/shared'

/** URLs are compared exactly after trimming (creators paste them). */
export const normalizeUrl = (u: unknown): string => (typeof u === 'string' ? u.trim() : '')

async function liveUrls(): Promise<Set<string>> {
  const rows = await db
    .select({ url: streamingServers.hlsPlaylistUrl })
    .from(streamingServers)
    .where(eq(streamingServers.status, 'live'))
  return new Set(rows.map((r) => normalizeUrl(r.url)).filter(Boolean))
}

const mark = <E extends Record<string, unknown>>(v: E, live: Set<string>): E => {
  const src = normalizeUrl(v.liveSrc)
  // Decentraland's own stream (LIV-245): Virvi can't see it, so it counts as live; Decentraland shows it while it's on
  if (isDclStream(src)) return { ...v, isLive: true, liveSrc: src }
  return src && live.has(src) ? { ...v, isLive: true, liveSrc: src } : v
}

/** Serialized preset with `isLive: true` on videos whose liveSrc is a live Virvi stream (no query when no video has a liveSrc). */
export async function withLiveStatus<P extends { videos: Record<string, unknown>[] }>(preset: P): Promise<P> {
  if (!preset.videos.some((v) => normalizeUrl(v.liveSrc))) return preset
  const live = await liveUrls()
  return live.size || preset.videos.some((v) => isDclStream(v.liveSrc)) ? { ...preset, videos: preset.videos.map((v) => mark(v, live)) } : preset
}

/**
 * For platforms other than Decentraland (Hyperfy's feed): a screen set to Decentraland's own stream has nothing it
 * can play there, so it shows its off content or its fallback list instead. Run before withLiveStatus.
 */
export function withoutDclStreams<P extends { videos: Record<string, unknown>[] }>(preset: P): P {
  if (!preset.videos.some((v) => isDclStream(v.liveSrc))) return preset
  return { ...preset, videos: preset.videos.map((v) => (isDclStream(v.liveSrc) ? { ...v, liveSrc: '', isLive: false } : v)) }
}

/** Same for one serialized video element. */
export async function withLiveVideo<E extends Record<string, unknown>>(element: E): Promise<E> {
  if (!normalizeUrl(element.liveSrc)) return element
  return mark(element, await liveUrls())
}

/** A stream went live/offline: touch every scene whose active preset has a video playing it. */
export async function touchScenesPlayingStream(playlistUrl: string): Promise<void> {
  try {
    const url = normalizeUrl(playlistUrl)
    if (!url) return
    const videos = await db
      .select({ sceneId: scenes.id, element: sceneElements })
      .from(sceneElements)
      .innerJoin(scenes, eq(scenes.activePresetId, sceneElements.presetId))
      .where(eq(sceneElements.type, 'video'))
    const hit = new Set<string>()
    for (const v of videos) if (normalizeUrl(serializeSingleElement(v.element).liveSrc) === url) hit.add(v.sceneId)
    for (const id of hit) await publishSceneTouched(id)
  } catch (err) {
    console.error('[live-status] scene touch for stream failed:', err)
  }
}
