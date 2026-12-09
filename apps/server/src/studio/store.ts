import { config } from '../config.js'
import { privateStoreFromUri, r2PrivateStore, localPrivateStore, memoryPrivateStore, type PrivateStore } from '../storage/private-store.js'

/**
 * The private studio bucket. Every design file (workspace, GLBs, checker reports, render frames) lives here, never in
 * the public uploads bucket; the browser only ever gets render frames, through signed URLs (render-urls.ts).
 * The implementation is the shared private store (storage/private-store.ts).
 */
export type StudioStore = PrivateStore

export const workspaceKey = (designId: string) => `designs/${designId}/workspace.tar.gz`
export const jobFileKey = (designId: string, jobId: string, path: string) => `designs/${designId}/jobs/${jobId}/${path}`
/** A file the owner uploaded (studio/uploads.ts). */
export const uploadKey = (designId: string, uploadId: string) => `designs/${designId}/uploads/${uploadId}`

// The worker's file paths, from apps/studio-worker/CONTRACT.md
// pieces/<category>/<file>.glb|json (and pieces/emote/<file>.ogg|mp3, an emote's sound), checks/<category>.txt, checks/<category>/<view>-blank-<nnn>.png (a render's blank
// frame), renders/<category>/<viewKey>/<nnn>.webp, previews/<category>/(male|female).glb (untextured clay preview mesh, LIV-179),
// final/<category>/package.zip and, for a scene piece, final/<category>/thumbnail.png
const FILE_PATH = /^(pieces\/([a-z_]+)\/[A-Za-z0-9._-]+\.(glb|json|ogg|mp3)|checks\/([a-z_]+)(?:\.txt|\/[a-z0-9-]+\.png)|renders\/([a-z_]+)\/[a-z0-9-]+\/[0-9]{3}\.webp|previews\/([a-z_]+)\/(male|female)\.glb|final\/([a-z_]+)\/(?:package\.zip|thumbnail\.png))$/
const MAX_PATH = 200

export function checkFilePath(
  path: string,
): { ok: true; kind: 'piece' | 'check' | 'render' | 'preview' | 'final'; category: string } | { ok: false; reason: string } {
  if (path.length > MAX_PATH) return { ok: false, reason: `path is longer than ${MAX_PATH} characters` }
  if (path.split('/').some((seg) => seg === '..' || seg === '.')) return { ok: false, reason: 'path has a relative segment' }
  const m = FILE_PATH.exec(path)
  if (!m) return { ok: false, reason: 'path is not a piece, check, render, preview or package file' }
  if (m[2] && (m[3] === 'ogg' || m[3] === 'mp3') && m[2] !== 'emote') return { ok: false, reason: 'only an emote has a sound' }
  if (m[2]) return { ok: true, kind: 'piece', category: m[2] }
  if (m[4]) return { ok: true, kind: 'check', category: m[4] }
  if (m[5]) return { ok: true, kind: 'render', category: m[5] }
  if (m[6]) return { ok: true, kind: 'preview', category: m[6] }
  return { ok: true, kind: 'final', category: m[8] }
}

export function r2StudioStore(uri = config.studioS3Uri): StudioStore {
  if (!uri) throw new Error('STUDIO_S3_URI is not set')
  return r2PrivateStore(uri)
}

export const localStudioStore = localPrivateStore
export const memoryStudioStore = memoryPrivateStore

let store: StudioStore | null = null

/** The configured store: file:// is local, anything else R2. Tests replace it with setStudioStore. */
export function getStudioStore(): StudioStore {
  if (!store) {
    const uri = config.studioS3Uri
    if (!uri) throw new Error('STUDIO_S3_URI is not set')
    store = privateStoreFromUri(uri)
  }
  return store
}

export function setStudioStore(s: StudioStore | null): void {
  store = s
}

/** An emote revision's sound: the one .ogg or .mp3 among its files (the worker sends at most one). */
export const soundFile = (category: string, files: string[]): string | null =>
  category === 'emote' ? files.find((f) => /^pieces\/emote\/[A-Za-z0-9._-]+\.(ogg|mp3)$/.test(f)) ?? null : null

/** A wearable revision's untextured clay preview path for a body shape (LIV-179). */
export const previewMeshPath = (category: string, bodyShape: 'male' | 'female') =>
  `previews/${category}/${bodyShape}.glb`

/** Picks the source wearable GLB for a body shape (matching worker's glbs_by_shape: _male/_female, else single unisex GLB). */
export function wearableGlbFile(category: string, files: string[], bodyShape: 'male' | 'female'): string | null {
  const prefix = `pieces/${category}/`
  const glbs = files.filter((f) => f.startsWith(prefix) && f.endsWith('.glb'))
  if (!glbs.length) return null
  const suffix = `_${bodyShape}.glb`
  const exact = glbs.find((f) => f.toLowerCase().endsWith(suffix))
  if (exact) return exact
  const unisex = glbs.find((f) => !/_(?:male|female)\.glb$/i.test(f))
  return unisex ?? null
}
