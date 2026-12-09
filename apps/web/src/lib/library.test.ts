import { describe, expect, it } from 'vitest'
import {
  formatTriangles,
  legacyLibraryRedirect,
  libraryHref,
  modelNameFromFile,
  readLibraryRoute,
  readSavedCatalogIds,
  routeUploadFiles,
  showCatalogStudioCta,
  storageQuotaInfo,
  toggleSavedCatalogId,
  writeSavedCatalogIds,
} from './library'

const sp = (q: string) => new URLSearchParams(q)

describe('readLibraryRoute & libraryHref (LIV-261)', () => {
  it('defaults to My Library and reads explicit tab/filter/source/pack/author', () => {
    expect(readLibraryRoute(sp(''))).toEqual({ tab: 'mine', filter: 'all', source: 'packs', pack: '', author: '' })
    expect(readLibraryRoute(sp('tab=mine&filter=studio'))).toEqual({ tab: 'mine', filter: 'studio', source: 'packs', pack: '', author: '' })
    expect(readLibraryRoute(sp('tab=catalog&source=community'))).toEqual({ tab: 'catalog', filter: 'all', source: 'community', pack: '', author: '' })
    expect(readLibraryRoute(sp('tab=catalog&pack=dhingia-buildings'))).toEqual({ tab: 'catalog', filter: 'all', source: 'packs', pack: 'dhingia-buildings', author: '' })
    expect(readLibraryRoute(sp('tab=catalog&source=community&author=Aria+Craft'))).toEqual({ tab: 'catalog', filter: 'all', source: 'community', pack: '', author: 'Aria Craft' })
  })

  it('maps legacy /assets?view=…&kind=… params into the unified library route', () => {
    expect(readLibraryRoute(sp('view=all'))).toEqual({ tab: 'catalog', filter: 'all', source: 'packs', pack: '', author: '' })
    expect(readLibraryRoute(sp('view=community'))).toEqual({ tab: 'catalog', filter: 'all', source: 'community', pack: '', author: '' })
    expect(readLibraryRoute(sp('view=mine&kind=studio'))).toEqual({ tab: 'mine', filter: 'studio', source: 'packs', pack: '', author: '' })
    expect(readLibraryRoute(sp('view=mine&kind=uploads'))).toEqual({ tab: 'mine', filter: 'models', source: 'packs', pack: '', author: '' })
  })

  it('builds clean links for tabs, filters, packs, creators and detail items', () => {
    expect(libraryHref({ tab: 'mine' })).toBe('/library?tab=mine')
    expect(libraryHref({ tab: 'mine', filter: 'saved' })).toBe('/library?tab=mine&filter=saved')
    expect(libraryHref({ tab: 'catalog', pack: 'last-slice' })).toBe('/library?tab=catalog&pack=last-slice')
    expect(libraryHref({ tab: 'catalog', source: 'community' })).toBe('/library?tab=catalog&source=community')
    expect(libraryHref({ tab: 'catalog', source: 'community', author: 'Aria Craft' })).toBe('/library?tab=catalog&source=community&author=Aria+Craft')
    expect(libraryHref({ id: 'a1', tab: 'catalog' })).toBe('/library?id=a1&tab=catalog')
  })

  it('forwards legacy /media and /assets URLs without double query strings', () => {
    expect(legacyLibraryRedirect('media', '')).toBe('/library?tab=mine')
    expect(legacyLibraryRedirect('assets', '')).toBe('/library?tab=catalog')
    expect(legacyLibraryRedirect('assets', '?id=abc')).toBe('/library?tab=catalog&id=abc')
    expect(legacyLibraryRedirect('assets', '?view=community')).toBe('/library?tab=catalog&source=community')
    expect(legacyLibraryRedirect('assets', '?view=mine&kind=studio')).toBe('/library?tab=mine&filter=studio')
    expect(legacyLibraryRedirect('assets', '?view=mine&kind=uploads')).toBe('/library?tab=mine&filter=models')
    expect(legacyLibraryRedirect('assets', '?pack=dhingia', '#top')).toBe('/library?tab=catalog&pack=dhingia#top')
  })
})

describe('universal upload routing & formatting', () => {
  it('auto-routes mixed file drops into media vs 3D models without rejecting GLBs', () => {
    const files = [
      { name: 'poster.png', type: 'image/png' },
      { name: 'stage_arch.glb', type: '' },
      { name: 'promo.mp4', type: 'video/mp4' },
      { name: 'chair.GLB', type: 'model/gltf-binary' },
    ]
    const { media, models } = routeUploadFiles(files)
    expect(media.map((f) => f.name)).toEqual(['poster.png', 'promo.mp4'])
    expect(models.map((f) => f.name)).toEqual(['stage_arch.glb', 'chair.GLB'])
  })

  it('derives clean model names from filenames', () => {
    expect(modelNameFromFile('cyber_stage-arch.glb')).toBe('cyber stage arch')
    expect(modelNameFromFile('chair.GLTF')).toBe('chair')
    expect(modelNameFromFile('.glb')).toBe('Untitled model')
  })

  it('formats triangle counts and storage quota bars', () => {
    expect(formatTriangles(850)).toBe('850')
    expect(formatTriangles(12_400)).toBe('12.4K')
    expect(formatTriangles(1_500_000)).toBe('1.5M')

    expect(storageQuotaInfo(250 * 1024 * 1024, 500 * 1024 * 1024)).toMatchObject({ pct: 50, tone: 'ok' })
    expect(storageQuotaInfo(420 * 1024 * 1024, 500 * 1024 * 1024)).toMatchObject({ pct: 84, tone: 'warn' })
    expect(storageQuotaInfo(490 * 1024 * 1024, 500 * 1024 * 1024)).toMatchObject({ pct: 98, tone: 'full' })
    expect(storageQuotaInfo(1024, null)).toMatchObject({ limitLabel: 'Unlimited', pct: null, tone: 'ok' })
  })

  it('shows the Design Studio CTA on empty or narrow filtered Catalog searches', () => {
    expect(showCatalogStudioCta(false, 0)).toBe(false)
    expect(showCatalogStudioCta(true, 0)).toBe(true)
    expect(showCatalogStudioCta(true, 6)).toBe(true)
    expect(showCatalogStudioCta(true, 7)).toBe(false)
  })
})

describe('saved Catalog bookmarks', () => {
  it('toggles and persists unique saved ids', () => {
    const store = new Map<string, string>()
    const kv = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } }
    expect(readSavedCatalogIds(kv)).toEqual([])
    const a = toggleSavedCatalogId([], 'm1')
    const b = toggleSavedCatalogId(a, 'm2')
    writeSavedCatalogIds(b, kv)
    expect(readSavedCatalogIds(kv)).toEqual(['m2', 'm1'])
    expect(toggleSavedCatalogId(b, 'm1')).toEqual(['m2'])
  })
})
