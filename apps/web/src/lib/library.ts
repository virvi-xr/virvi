import { formatBytes } from './format'
import { isModelFile, splitModelFiles } from './libraries'

/**
 * Unified Library (LIV-261): ownership vs. discovery.
 * - `mine` (My Library): your images, video, uploaded 3D models, finalized Design Studio pieces, and saved Catalog bookmarks.
 * - `catalog` (Catalog): open-source packs (Dhingia, Last Slice, etc.) and community-shared 3D models.
 */

export type LibraryTab = 'mine' | 'catalog'
export type MyLibraryFilter = 'all' | 'media' | 'models' | 'studio' | 'saved'
export type CatalogSource = 'packs' | 'community'

const MY_FILTERS: MyLibraryFilter[] = ['all', 'media', 'models', 'studio', 'saved']

export const UNIVERSAL_UPLOAD_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,audio/mpeg,audio/ogg,audio/wav,audio/mp4,.mp3,.ogg,.wav,.m4a,.glb'
export const UNIVERSAL_UPLOAD_RULES = 'PNG, JPG, WebP, GIF (≤ 10 MB), MP4/WebM video (≤ 70 MB), MP3/OGG/WAV/M4A audio (≤ 25 MB), or GLB 3D models (≤ 50 MB)'

/** Reads `/library` query params, including legacy `/assets?view=…&kind=…` links forwarded by redirects. */
export function readLibraryRoute(params: Pick<URLSearchParams, 'get'>): {
  tab: LibraryTab
  filter: MyLibraryFilter
  source: CatalogSource
  pack: string
  author: string
} {
  const rawTab = params.get('tab')
  const legacyView = params.get('view')
  const tab: LibraryTab =
    rawTab === 'catalog' || (rawTab !== 'mine' && (legacyView === 'all' || legacyView === 'community'))
      ? 'catalog'
      : 'mine'

  const rawFilter = params.get('filter')
  const legacyKind = params.get('kind')
  let filter: MyLibraryFilter = 'all'
  if (rawFilter && MY_FILTERS.includes(rawFilter as MyLibraryFilter)) {
    filter = rawFilter as MyLibraryFilter
  } else if (legacyKind === 'studio') {
    filter = 'studio'
  } else if (legacyKind === 'uploads') {
    filter = 'models'
  }

  const rawSource = params.get('source')
  const source: CatalogSource = rawSource === 'community' || legacyView === 'community' ? 'community' : 'packs'
  const pack = params.get('pack') ?? ''
  const author = params.get('author') ?? ''

  return { tab, filter, source, pack, author }
}

export function libraryHref(opts: {
  tab?: LibraryTab
  filter?: MyLibraryFilter
  source?: CatalogSource
  pack?: string
  author?: string
  id?: string
}): string {
  const q = new URLSearchParams()
  if (opts.id) {
    q.set('id', opts.id)
    if (opts.tab) q.set('tab', opts.tab)
    return `/library?${q.toString()}`
  }
  const tab = opts.tab ?? 'mine'
  q.set('tab', tab)
  if (tab === 'mine' && opts.filter && opts.filter !== 'all') q.set('filter', opts.filter)
  if (tab === 'catalog') {
    if (opts.source === 'community') q.set('source', 'community')
    if (opts.pack) q.set('pack', opts.pack)
    if (opts.author) q.set('author', opts.author)
  }
  return `/library?${q.toString()}`
}

/** Computes the query-preserving `/library` target when forwarding legacy `/media` or `/assets` URLs. */
export function legacyLibraryRedirect(from: 'media' | 'assets', search: string, hash = ''): string {
  const incoming = new URLSearchParams(search.replace(/^\?/, ''))
  const h = hash.replace(/^#/, '')
  const out = new URLSearchParams()
  const id = incoming.get('id')
  if (from === 'media') {
    out.set('tab', 'mine')
    if (id) out.set('id', id)
  } else {
    const view = incoming.get('view')
    const kind = incoming.get('kind')
    if (view === 'mine') {
      out.set('tab', 'mine')
      if (kind === 'studio') out.set('filter', 'studio')
      else if (kind === 'uploads') out.set('filter', 'models')
    } else {
      out.set('tab', 'catalog')
      if (view === 'community') out.set('source', 'community')
    }
    if (id) out.set('id', id)
    const pack = incoming.get('pack')
    if (pack) out.set('pack', pack)
  }
  return `/library?${out.toString()}${h ? `#${h}` : ''}`
}

/** Splits any mixed file drop into media uploads (images/video) and 3D model uploads (.glb/.gltf). */
export function routeUploadFiles<F extends { name: string; type?: string }>(files: F[]): { media: F[]; models: F[] } {
  return splitModelFiles(files)
}

export { isModelFile }

/** Clean default model name derived from an uploaded `.glb` filename. */
export function modelNameFromFile(filename: string): string {
  const base = filename.replace(/\.(glb|gltf)$/i, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
  return base || 'Untitled model'
}

export function formatTriangles(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`
  return String(count)
}

/** Storage quota bar summary for My Library. */
export function storageQuotaInfo(usedBytes: number, limitBytes: number | null | undefined): {
  usedLabel: string
  limitLabel: string
  pct: number | null
  tone: 'ok' | 'warn' | 'full'
} {
  const used = Math.max(0, Number(usedBytes) || 0)
  const usedLabel = formatBytes(used)
  if (limitBytes == null || !Number.isFinite(limitBytes) || limitBytes <= 0) {
    return { usedLabel, limitLabel: 'Unlimited', pct: null, tone: 'ok' }
  }
  const pct = Math.min(100, Math.round((used / limitBytes) * 100))
  const tone = pct >= 95 ? 'full' : pct >= 80 ? 'warn' : 'ok'
  return { usedLabel, limitLabel: formatBytes(limitBytes), pct, tone }
}

/** Show the Design Studio CTA in Catalog when a filtered search comes up empty or narrow. */
export function showCatalogStudioCta(filtering: boolean, total: number): boolean {
  return filtering && total <= 6
}

// ── Saved Catalog Bookmarks (zero storage used; persisted per browser) ──────

const SAVED_KEY = 'virvi.library.saved'
type KV = Pick<Storage, 'getItem' | 'setItem'>

export function readSavedCatalogIds(storage: KV = localStorage): string[] {
  try {
    const raw = storage.getItem(SAVED_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return [...new Set(parsed.filter((x): x is string => typeof x === 'string' && x.length > 0))]
  } catch {
    return []
  }
}

export function writeSavedCatalogIds(ids: string[], storage: KV = localStorage): void {
  try {
    storage.setItem(SAVED_KEY, JSON.stringify([...new Set(ids)]))
  } catch {
    // storage unavailable
  }
}

export function toggleSavedCatalogId(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [id, ...ids]
}
