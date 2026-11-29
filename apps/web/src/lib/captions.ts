/** Captions for videos in the media library (LIV-42): what the dashboard says about them. */
import { CAPTION_LANGUAGES, CAPTION_MAX_BYTES } from '@virvixr/shared'

export interface CaptionTrackRow {
  id: string
  lang: string
  label: string
  url: string
  cueCount: number
}

export const CAPTION_ACCEPT = '.vtt,.srt,text/vtt,application/x-subrip'
export const OTHER_LANG = 'other'

/** The language's own name for the picker's default label, or the tag itself. */
export function defaultCaptionLabel(lang: string): string {
  return CAPTION_LANGUAGES.find((l) => l.lang === lang)?.label ?? lang
}

/** "English · 42 lines" */
export function captionSummary(t: CaptionTrackRow): string {
  return `${t.label} · ${t.cueCount === 1 ? '1 line' : `${t.cueCount} lines`}`
}

/** Why a file can't be used, checked before it's sent; null when it can. */
export function captionFileProblem(file: { name: string; size: number }): string | null {
  if (!/\.(vtt|srt)$/i.test(file.name)) return 'Choose a WebVTT (.vtt) or SubRip (.srt) file.'
  if (file.size > CAPTION_MAX_BYTES) return 'Caption files can be up to 1 MB.'
  return null
}

/** The server's words for a refused caption file, or a plain fallback. */
export function captionErrorMessage(err: { body?: { message?: unknown } } | null | undefined): string {
  const m = err?.body?.message
  return typeof m === 'string' && m ? m : "Couldn't add the captions. Try again."
}
