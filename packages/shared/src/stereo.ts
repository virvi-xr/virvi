/**
 * Stereoscopic 3D video layouts for AR/VR headsets (Meta Quest & Apple Vision Pro).
 *
 * Stored in a video element's properties as `stereoMode` (flattened into scene snapshots alongside `liveSrc` and
 * `offType`). Default is `'none'` (standard 2D); `'none'` and `null` are omitted when stored so existing 2D
 * snapshots stay unchanged.
 */

export type VideoStereoMode = 'none' | 'sbs' | 'tb'

export const VIDEO_STEREO_MODES: readonly VideoStereoMode[] = ['none', 'sbs', 'tb']

export const VIDEO_STEREO_LABELS: Record<VideoStereoMode, string> = {
  none: '2D (Normal)',
  sbs: '3D Side-by-Side (SBS)',
  tb: '3D Top-Bottom (Over-Under)',
}

export const VIDEO_STEREO_HINTS: Record<VideoStereoMode, string> = {
  none: 'Standard flat video on all devices.',
  sbs: 'Left and right eyes packed side-by-side in one frame — renders in 3D on VR headsets and crops to one eye on phones.',
  tb: 'Left and right eyes stacked top-and-bottom — renders in 3D on VR headsets and crops to one eye on phones.',
}

export type StereoModeCheck = { ok: true; value: VideoStereoMode | null } | { ok: false; error: string }

const isStereoMode = (v: unknown): v is VideoStereoMode =>
  typeof v === 'string' && (VIDEO_STEREO_MODES as readonly string[]).includes(v)

/** Checked and tidied value for server writes; `'none'` and `null` normalize to `null` (omit). */
export function checkStereoMode(raw: unknown): StereoModeCheck {
  if (raw === null || raw === undefined || raw === 'none') return { ok: true, value: null }
  if (!isStereoMode(raw)) return { ok: false, error: 'Choose a video format: 2D (none), Side-by-Side (sbs), or Top-Bottom (tb).' }
  return { ok: true, value: raw }
}

/** Lenient reader for runtimes and editors; defaults to `'none'`. */
export function readStereoMode(raw: unknown): VideoStereoMode {
  return isStereoMode(raw) ? raw : 'none'
}
