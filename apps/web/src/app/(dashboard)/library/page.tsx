'use client'
import { Suspense, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  libraryHref,
  readLibraryRoute,
  readSavedCatalogIds,
  toggleSavedCatalogId,
  writeSavedCatalogIds,
  type CatalogSource,
  type LibraryTab,
  type MyLibraryFilter,
} from '@/lib/library'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'
import { PageHeader, Skeleton } from '@/components/ui'
import { AssetDetail } from '@/components/library/AssetDetail'
import { MyLibraryView } from '@/components/library/MyLibraryView'
import { CatalogView } from '@/components/library/CatalogView'

export default function LibraryPage() {
  return (
    <Suspense fallback={<Skeleton />}>
      <LibraryContent />
    </Suspense>
  )
}

function LibraryContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const selectedId = searchParams.get('id')
  const route = readLibraryRoute(searchParams)
  const [savedIds, setSavedIds] = useState<string[]>([])

  useEffect(() => {
    setSavedIds(readSavedCatalogIds())
  }, [])

  const onToggleSave = (id: string) => {
    setSavedIds((prev) => {
      const next = toggleSavedCatalogId(prev, id)
      writeSavedCatalogIds(next)
      return next
    })
  }

  if (selectedId) {
    return (
      <AssetDetail
        assetId={selectedId}
        backTab={route.tab}
        saved={savedIds.includes(selectedId)}
        onToggleSave={onToggleSave}
        onDeleted={() => router.push(libraryHref({ tab: 'mine' }))}
      />
    )
  }

  const goTab = (tab: LibraryTab) => router.replace(libraryHref({ tab }))
  const goFilter = (filter: MyLibraryFilter) => router.replace(libraryHref({ tab: 'mine', filter }))
  const goSource = (source: CatalogSource) => router.replace(libraryHref({ tab: 'catalog', source }))
  const goPack = (pack: string) => router.replace(libraryHref({ tab: 'catalog', source: 'packs', pack }))
  const goAuthor = (author: string) => router.replace(libraryHref({ tab: 'catalog', source: route.source, author: author || undefined }))

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        crumbs={['Workspace', 'Library']}
        title="Library"
        subtitle={
          route.tab === 'mine'
            ? 'Your images, videos, uploaded 3D models, Design Studio pieces, and saved Catalog bookmarks.'
            : 'Open-source asset packs and community-shared 3D models ready to place in your spaces.'
        }
      />

      <div
        role="tablist"
        aria-label="Library sections"
        onKeyDown={rovingKeys}
        className="no-scrollbar -mx-1 mb-6 flex gap-1 overflow-x-auto border-b border-gray-800 px-1"
      >
        {([
          { key: 'mine', label: 'My Library', active: route.tab === 'mine', onClick: () => goTab('mine') },
          { key: 'packs', label: 'Asset Packs', active: route.tab === 'catalog' && route.source === 'packs', onClick: () => goSource('packs') },
          { key: 'community', label: 'Community', active: route.tab === 'catalog' && route.source === 'community', onClick: () => goSource('community') },
        ] as const).map((t, i) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={t.active}
            tabIndex={rovingTabIndex(t.active, i, true)}
            onClick={t.onClick}
            className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${t.active ? 'border-accent text-white' : 'border-transparent text-gray-400 hover:text-white'}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {route.tab === 'mine' ? (
        <MyLibraryView
          filter={route.filter}
          onFilterChange={goFilter}
          savedIds={savedIds}
          onToggleSave={onToggleSave}
          onBrowseCatalog={() => goTab('catalog')}
        />
      ) : (
        <CatalogView
          source={route.source}
          pack={route.pack}
          author={route.author}
          savedIds={savedIds}
          onSourceChange={goSource}
          onPackChange={goPack}
          onAuthorChange={goAuthor}
          onToggleSave={onToggleSave}
        />
      )}
    </div>
  )
}
