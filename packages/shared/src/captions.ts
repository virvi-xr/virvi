/**
 * Captions and subtitles for in-world video (LIV-42). A host adds a WebVTT (.vtt) or SubRip (.srt) file per language to a
 * video in the media library; Virvi stores it as WebVTT. Screens that play that video list its tracks in the scene
 * (`captions` on the video element), and each platform reads the file and shows the line for the video's time.
 * Dependency-free: the server, the dashboard, Decentraland and the Hyperfy app share it.
 */

/** One caption: from `start` to `end` (ms into the video), its text (lines joined by \n, tags removed). */
export interface CaptionCue {
  start: number
  end: number
  text: string
}

/** A caption track as a scene lists it: the video it's for, its language (a BCP 47 tag), its name, and its WebVTT file. */
export interface CaptionTrack {
  video: string
  lang: string
  label: string
  src: string
}

export const CAPTION_MAX_BYTES = 1_000_000
export const CAPTION_MAX_CUES = 20_000
export const CAPTION_LABEL_MAX = 40

/**
 * The languages offered first (LIV-28's nine). Any other BCP 47 tag is accepted too.
 */
export const CAPTION_LANGUAGES: ReadonlyArray<{ lang: string; label: string }> = [
  { lang: 'en', label: 'English' },
  { lang: 'ja', label: '日本語' },
  { lang: 'es', label: 'Español' },
  { lang: 'pt-BR', label: 'Português (Brasil)' },
  { lang: 'ko', label: '한국어' },
  { lang: 'zh-Hans', label: '简体中文' },
  { lang: 'ru', label: 'Русский' },
  { lang: 'fr', label: 'Français' },
  { lang: 'de', label: 'Deutsch' },
]

const LANG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/
/** A usable language tag (lowercase primary language, as BCP 47 writes it), or null. */
export function captionLang(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return LANG.test(t) ? t : null
}

/** `hh:mm:ss.mmm`, `mm:ss.mmm` or SRT's `hh:mm:ss,mmm` in ms, or null. */
function time(s: string): number | null {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/.exec(s.trim())
  if (!m) return null
  const [, h, min, sec, frac] = m
  if (Number(min) > 59 || Number(sec) > 59) return null
  return ((Number(h ?? 0) * 60 + Number(min)) * 60 + Number(sec)) * 1000 + Number(frac.padEnd(3, '0'))
}

/** Text with WebVTT/SRT markup removed (`<i>`, `<c.x>`, `<00:01.000>`, `{\an8}`) and entities decoded. */
function plain(lines: string[]): string {
  return lines
    .join('\n')
    .replace(/<[^>]*>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .split('\n').map((l) => l.trim()).filter(Boolean).join('\n')
}

export type CaptionParse = { ok: true; cues: CaptionCue[] } | { ok: false; error: 'empty' | 'not_captions' | 'too_many' }

/**
 * Reads a WebVTT or SRT file. Blocks without a valid `start --> end` line (WebVTT's header, NOTE, STYLE and REGION
 * blocks, SRT's numbers) are skipped; cues come back sorted by start. A file with no cue at all is `not_captions`.
 */
export function parseCaptions(text: string): CaptionParse {
  if (typeof text !== 'string') return { ok: false, error: 'empty' }
  if (text.length > CAPTION_MAX_BYTES) return { ok: false, error: 'too_many' }
  const src = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n')
  if (!src.trim()) return { ok: false, error: 'empty' }
  const cues: CaptionCue[] = []
  for (const block of src.split(/\n{2,}/)) {
    const lines = block.split('\n')
    const at = lines.findIndex((l) => l.includes('-->'))
    if (at < 0 || at > 1) continue
    const [a, rest] = lines[at].split('-->')
    const start = time(a)
    const end = time((rest ?? '').trim().split(/\s+/)[0] ?? '')
    if (start === null || end === null || end <= start) continue
    const t = plain(lines.slice(at + 1))
    if (!t) continue
    cues.push({ start, end, text: t })
    if (cues.length > CAPTION_MAX_CUES) return { ok: false, error: 'too_many' }
  }
  if (!cues.length) return { ok: false, error: 'not_captions' }
  cues.sort((x, y) => x.start - y.start || x.end - y.end)
  return { ok: true, cues }
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0')
function stamp(ms: number): string {
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor(ms / 60_000) % 60
  const s = Math.floor(ms / 1000) % 60
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms % 1000, 3)}`
}

/** Cues as a clean WebVTT file (what Virvi stores and serves). */
export function toVtt(cues: CaptionCue[]): string {
  const safeCueText = (text: string) =>
    text.replace(/\r\n?/g, '\n').replace(/-->/g, '—>').split('\n').map((l) => l.trim()).filter(Boolean).join('\n')
  return `WEBVTT\n\n${cues.map((c) => `${stamp(c.start)} --> ${stamp(c.end)}\n${safeCueText(c.text)}`).join('\n\n')}\n`
}

/** The text showing at `ms` into the video (overlapping cues joined), or '' for none. */
export function captionAt(cues: CaptionCue[], ms: number): string {
  // Cues are sorted by start: find the last one starting at or before ms, then look back for any still running
  let lo = 0
  let hi = cues.length - 1
  let last = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (cues[mid].start <= ms) {
      last = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  const on: string[] = []
  for (let i = last; i >= 0 && i > last - 8; i--) if (cues[i].end > ms) on.unshift(cues[i].text)
  return on.join('\n')
}

const CAPTION_HTTP_SRC = /^https?:\/\/[^\s/?#:@\\\x00-\x1f\x7f]+(?::\d{1,5})?(?:[/?#][^\s\x00-\x1f\x7f]*)?$/i

/** The caption tracks a scene gave a video element, checked (anything malformed or non-http(s) src is left out). */
export function checkCaptionTracks(raw: unknown): CaptionTrack[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((t): t is CaptionTrack => {
    if (!t || typeof t !== 'object') return false
    const o = t as Record<string, unknown>
    return ['video', 'lang', 'label', 'src'].every((k) => typeof o[k] === 'string') && CAPTION_HTTP_SRC.test(o.src as string)
  })
}

/** The tracks for `video` among a screen's tracks, in the order they were listed. */
export const tracksFor = (tracks: readonly CaptionTrack[] | undefined, video: string): CaptionTrack[] => (tracks ?? []).filter((t) => t.video === video)

/** A screen's caption setting the visitor cycles through: off, then each language its videos have. */
export function nextCaptionLang(langs: readonly string[], current: string | null): string | null {
  if (!langs.length) return null
  if (current === null) return langs[0]
  const i = langs.indexOf(current)
  return i < 0 || i === langs.length - 1 ? null : langs[i + 1]
}

/** The languages a screen's tracks cover, in first-listed order. */
export const captionLangs = (tracks: readonly CaptionTrack[] | undefined): string[] => [...new Set((tracks ?? []).map((t) => t.lang))]
