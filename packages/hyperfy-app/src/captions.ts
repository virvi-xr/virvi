/**
 * Captions on Hyperfy screens (LIV-42). A screen whose videos have caption tracks gets a CC button under its bottom-right
 * corner: each press moves the visitor's choice on (off, then each language, then off), for every screen in the world.
 * While a language is on, the line for the video's current time shows along the screen's bottom edge. Files are read
 * once each. Sandbox-agnostic: app.ts passes its node factory and fetch.
 */
import { captionAt, captionLangs, nextCaptionLang, parseCaptions, type CaptionCue, type CaptionTrack } from '@virvixr/shared'
import type { ScriptFetch } from './poller.js'

/** World UI is 1 cm a pixel. */
const PX_PER_M = 100

/** Caption box for a `w` x `h` m screen: as wide as the screen, three lines at about a fourteenth of its height. */
export function captionLayout(w: number, h: number): { width: number; height: number; fontSize: number; position: [number, number, number] } {
  const ah = Math.abs(h)
  const fontSize = Math.min(60, Math.max(12, Math.round((ah * PX_PER_M) / 14)))
  return {
    width: Math.max(200, Math.round(Math.abs(w) * PX_PER_M)),
    height: Math.round(fontSize * 1.25 * 3 + 16),
    fontSize,
    position: [0, -ah / 2 + ah * 0.03, 0.03],
  }
}

/** The CC button under the screen's bottom-right corner. */
export function ccLayout(w: number, h: number): { width: number; height: number; fontSize: number; position: [number, number, number] } {
  const fontSize = Math.min(28, Math.max(12, Math.round(Math.abs(h) * 6)))
  return { width: Math.round(fontSize * 9), height: Math.round(fontSize * 2), fontSize, position: [Math.abs(w) / 2, -Math.abs(h) / 2 - 0.02, 0.03] }
}

/** The button's words for the visitor's choice. */
export function ccText(lang: string | null, tracks: readonly CaptionTrack[]): string {
  if (!lang) return 'CC off'
  return `CC ${tracks.find((t) => t.lang === lang)?.label ?? lang}`
}

/** The caption tracks a scene gave a video element, checked. */
export function captionTracksOf(raw: unknown): CaptionTrack[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((t): t is CaptionTrack => !!t && typeof t === 'object' &&
    ['video', 'lang', 'label', 'src'].every((k) => typeof (t as Record<string, unknown>)[k] === 'string'))
}

/** Reads each caption file once; a failed read shows nothing and is tried again later. */
export class CaptionFiles {
  private readonly cues = new Map<string, CaptionCue[]>()
  private readonly loading = new Set<string>()
  constructor(private readonly fetch: ScriptFetch, private readonly now: () => number) {}
  private readonly failedAt = new Map<string, number>()

  /** The file's cues, or null while it loads (starting the load). */
  get(src: string): CaptionCue[] | null {
    const got = this.cues.get(src)
    if (got) return got
    if (this.loading.has(src) || this.now() - (this.failedAt.get(src) ?? -Infinity) < 30_000) return null
    this.loading.add(src)
    void this.fetch(src, {})
      .then(async (res) => {
        // Hyperfy's fetch answers with json(); a caption file isn't JSON, so read text where the answer has it
        const r = res as (Awaited<ReturnType<ScriptFetch>> & { text?: () => Promise<string> }) | undefined
        if (!r?.ok || typeof r.text !== 'function') throw new Error('unreadable')
        const parsed = parseCaptions(await r.text())
        this.cues.set(src, parsed.ok ? parsed.cues : [])
      })
      .catch(() => this.failedAt.set(src, this.now()))
      .finally(() => this.loading.delete(src))
    return null
  }
}

/**
 * What a screen shows: the text for `seconds` into `video` in `lang`, '' for none (off, no track, not loaded yet). Lines
 * are joined with spaces: Hyperfy's text wraps at spaces and ignores line breaks.
 */
export function captionLine(files: Pick<CaptionFiles, 'get'>, tracks: readonly CaptionTrack[], video: string, lang: string | null, seconds: number): string {
  if (!lang) return ''
  const track = tracks.find((t) => t.video === video && t.lang === lang) ?? null
  if (!track) return ''
  const cues = files.get(track.src)
  return cues ? captionAt(cues, Math.max(0, seconds) * 1000).replace(/\s*\n\s*/g, ' ') : ''
}

/** The visitor's caption choice, shared by every screen in the world. */
export class CaptionChoice {
  lang: string | null = null
  private readonly listeners = new Set<() => void>()
  /** The next choice for a screen with these tracks. */
  cycle(tracks: readonly CaptionTrack[]): void {
    this.lang = nextCaptionLang(captionLangs(tracks), this.lang)
    for (const l of this.listeners) l()
  }
  onChange(cb: () => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }
}
