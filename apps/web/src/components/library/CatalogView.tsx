'use client'
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { CATALOG_STYLES, CATALOG_VENUES, type CatalogPack } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { creditLine, licenseLabel } from '@/lib/catalog'
import { assetBudgetBadge, BUDGET_PRESETS, budgetFilterParams, type BudgetPresetId } from '@/lib/asset-budgets'
import { formatBytes, plural } from '@/lib/format'
import { formatTriangles, libraryHref, showCatalogStudioCta, type CatalogSource } from '@/lib/library'
import { Badge, EmptyState, SearchField, SelectField, useStoredView, ViewToggle } from '@/components/ui'
import { CubeIcon, GridIcon, LayersIcon, ListIcon, SparkleIcon } from '@/components/icons'
import { AddToSpace } from './AssetDetail'

const VIEW_KEY = 'virvi.library.catalog.view'
const PAGE_SIZE = 48

export function CatalogView({
  source,
  pack,
  author = '',
  savedIds,
  onSourceChange,
  onPackChange,
  onAuthorChange,
  onToggleSave,
}: {
  source: CatalogSource
  pack: string
  author?: string
  savedIds: string[]
  onSourceChange: (s: CatalogSource) => void
  onPackChange: (packId: string) => void
  onAuthorChange?: (author: string) => void
  onToggleSave: (id: string) => void
}) {
  const { token } = useAuth()
  const api = useApi()
  const [assets, setAssets] = useState<any[]>([])
  const [total, setTotal] = useState(0)
  const [packs, setPacks] = useState<CatalogPack[]>([])
  const [categories, setCategories] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [view, chooseView] = useStoredView(VIEW_KEY, ['grid', 'list'], 'grid')
  const [addingAssetId, setAddingAssetId] = useState<string | null>(null)

  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('')
  const [styleFilter, setStyleFilter] = useState('')
  const [venueFilter, setVenueFilter] = useState('')
  const [budgetFilter, setBudgetFilter] = useState<BudgetPresetId>('')
  const [tagFilter, setTagFilter] = useState('')

  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput), 300)
    return () => clearTimeout(t)
  }, [searchInput])

  useEffect(() => {
    if (!token) return
    api.getAssetCategories().then((d) => setCategories(d.categories ?? []), () => {})
    api.getCatalogPacks().then((d) => setPacks((d.packs ?? []).filter((p) => p.enabled)), () => {})
  }, [token, api])

  const filtering = !!(search || categoryFilter || styleFilter || venueFilter || budgetFilter || pack || author || tagFilter)

  const fetchAssets = useCallback(async (more = false) => {
    if (more) setLoadingMore(true)
    else setLoading(true)
    try {
      const params: Record<string, string> = {
        limit: String(PAGE_SIZE),
        offset: String(more ? assets.length : 0),
        scope: source === 'community' ? 'community' : 'public',
        ...budgetFilterParams(budgetFilter),
      }
      if (search) params.q = search
      if (categoryFilter) params.category = categoryFilter
      if (styleFilter) params.style = styleFilter
      if (venueFilter) params.venue = venueFilter
      if (pack && source !== 'community') params.pack = pack
      if (author) params.author = author
      if (tagFilter) params.tag = tagFilter
      const data = await api.getAssets(params)
      setAssets((prev) => (more ? [...prev, ...data.assets] : data.assets))
      setTotal(data.total)
    } catch {
      // ignore
    } finally {
      setLoading(false)
      setLoadingMore(false)
    }
  }, [api, source, search, categoryFilter, styleFilter, venueFilter, budgetFilter, pack, author, tagFilter, assets.length])

  useEffect(() => {
    if (!token) return
    void fetchAssets(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, source, search, categoryFilter, styleFilter, venueFilter, budgetFilter, pack, author, tagFilter])

  const clearFilters = () => {
    setSearchInput('')
    setSearch('')
    setCategoryFilter('')
    setStyleFilter('')
    setVenueFilter('')
    setBudgetFilter('')
    setTagFilter('')
    if (pack) onPackChange('')
    if (author) onAuthorChange?.('')
  }

  const savedSet = new Set(savedIds)

  return (
    <div>
      <p className="mb-4 text-xs text-gray-400">
        {source === 'community'
          ? 'Community-shared 3D models ready to drop into any space — zero storage used.'
          : 'Ready-made open-source 3D asset packs you can drop into any space — zero storage used.'}
      </p>

      {author && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-500/30 bg-blue-500/[0.06] px-4 py-3">
          <div>
            <p className="text-sm font-medium text-white">Creator portfolio: {author}</p>
            <p className="text-xs text-gray-400">
              {loading ? 'Loading models…' : `Showing ${plural(total, 'public model')} credited to ${author}.`}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onAuthorChange?.('')}
            className="rounded-md border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs text-gray-200 hover:border-gray-600 hover:text-white"
          >
            All creators
          </button>
        </div>
      )}

      {/* Pack showcase pills (e.g. Dhingia's buildings, Last Slice's models) */}
      {source === 'packs' && packs.length > 0 && (
        <div className="no-scrollbar mb-5 flex gap-2 overflow-x-auto pb-1">
          <button
            type="button"
            aria-pressed={pack === ''}
            onClick={() => onPackChange('')}
            className={`shrink-0 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors ${pack === '' ? 'border-accent bg-accent/15 text-accent' : 'border-gray-800 bg-gray-900 text-gray-300 hover:border-gray-700 hover:text-white'}`}
          >
            All packs
          </button>
          {packs.map((p) => {
            const active = pack === p.id
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={active}
                onClick={() => onPackChange(active ? '' : p.id)}
                className={`shrink-0 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors ${active ? 'border-accent bg-accent/15 text-accent' : 'border-gray-800 bg-gray-900 text-gray-300 hover:border-gray-700 hover:text-white'}`}
              >
                {p.name}
                {p.modelCount > 0 ? <span className="ml-1.5 tabular-nums text-gray-500">{p.modelCount}</span> : null}
              </button>
            )
          })}
        </div>
      )}

      {/* Filters */}
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <SearchField value={searchInput} onChange={setSearchInput} placeholder="Search Catalog models…" label="Search Catalog models" />
        <div className="ml-auto flex items-center gap-3">
          {!loading && <span className="text-sm text-gray-400">{plural(total, 'model')}</span>}
          <ViewToggle value={view} onChange={chooseView} options={[['grid', GridIcon, 'Grid view'], ['list', ListIcon, 'List view']]} />
        </div>
      </div>

      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <SelectField value={categoryFilter} onChange={setCategoryFilter} label="Category">
          <option value="">All Categories</option>
          {categories.map((cat) => <option key={cat} value={cat}>{cat}</option>)}
        </SelectField>
        <SelectField value={styleFilter} onChange={setStyleFilter} label="Style">
          <option value="">All Styles</option>
          {CATALOG_STYLES.map((s) => <option key={s} value={s}>{s}</option>)}
        </SelectField>
        <SelectField value={venueFilter} onChange={setVenueFilter} label="Venue">
          <option value="">Any Venue</option>
          {CATALOG_VENUES.map((v) => <option key={v} value={v}>{v[0].toUpperCase() + v.slice(1)}</option>)}
        </SelectField>
        <SelectField value={budgetFilter} onChange={(v) => setBudgetFilter(v as BudgetPresetId)} label="Performance budget">
          <option value="">Any Budget</option>
          {BUDGET_PRESETS.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
        </SelectField>
        {source === 'packs' && packs.length > 0 && (
          <SelectField value={pack} onChange={onPackChange} label="Pack">
            <option value="">All Packs</option>
            {packs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </SelectField>
        )}
        <div className="flex gap-2">
          <input
            type="text"
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
            placeholder="Filter by tag…"
            aria-label="Filter by tag"
            className="w-full min-w-0 rounded-md border border-gray-800 bg-gray-900 px-3 py-2.5 text-sm outline-none placeholder:text-gray-500 focus:border-blue-400"
          />
          {filtering && (
            <button type="button" onClick={clearFilters} className="shrink-0 rounded-md border border-gray-800 px-3 text-sm text-gray-400 hover:bg-white/[0.05] hover:text-white">
              Clear
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-hidden="true">
          {[0, 1, 2, 3].map((i) => <div key={i} className="h-72 animate-pulse rounded-lg border border-gray-800 bg-gray-900" />)}
        </div>
      ) : assets.length === 0 ? (
        filtering ? (
          <div className="rounded-lg border border-gray-800 bg-gray-900/70 px-6 py-10 text-center">
            <p className="text-sm text-gray-300">No Catalog models match those filters.</p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
              <button type="button" onClick={clearFilters} className="rounded-md border border-gray-700 px-4 py-2 text-sm text-gray-200 hover:border-gray-600">
                Clear filters
              </button>
              <Link href="/studio?kind=building" className="clip-corner inline-flex items-center gap-1.5 bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover">
                <SparkleIcon size={15} /> Build it in Design Studio
              </Link>
            </div>
          </div>
        ) : (
          <EmptyState
            icon={<LayersIcon size={40} />}
            title={source === 'community' ? 'Nothing shared by the community yet' : 'No Catalog models available'}
            body={source === 'community'
              ? 'Models other Virvi creators share to the Catalog appear here with creator credit.'
              : 'Open-source packs will appear here once enabled on this server.'}
          />
        )
      ) : (
        <>
          {view === 'grid' ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {assets.map((asset) => {
                const href = libraryHref({ id: asset.id, tab: 'catalog' })
                const saved = savedSet.has(asset.id)
                const license = licenseLabel(asset.license)
                const budget = assetBudgetBadge(asset)
                const openAdd = addingAssetId === asset.id
                return (
                  <article key={asset.id} className="corner-notch flex flex-col overflow-hidden rounded-lg border border-gray-800 bg-gray-900 transition-colors hover:border-gray-700">
                    <Link href={href} className="relative flex h-44 w-full items-center justify-center bg-gray-800/60">
                      {asset.thumbnailUrl ? (
                        <img src={asset.thumbnailUrl} alt={asset.name} className="h-full w-full object-cover" loading="lazy" />
                      ) : (
                        <CubeIcon size={40} strokeWidth={1.2} className="text-gray-500" />
                      )}
                      {license && (
                        <span className="absolute right-3 top-3 rounded border border-gray-700 bg-gray-950/80 px-2 py-0.5 text-[11px] text-gray-200 first-letter:uppercase">
                          {license}
                        </span>
                      )}
                    </Link>
                    <div className="flex-1 p-3.5">
                      <div className="flex items-start justify-between gap-2">
                        <Link href={href} className="truncate text-sm font-semibold text-white hover:text-blue-300" title={asset.name}>{asset.name}</Link>
                        {asset.category && <Badge tone="info">{asset.category}</Badge>}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-gray-400">
                        <span>
                          {[asset.triangleCount != null ? `${formatTriangles(asset.triangleCount)} tris` : null, asset.fileSizeBytes ? formatBytes(asset.fileSizeBytes) : null].filter(Boolean).join(' · ')}
                        </span>
                        {budget && <span title={budget.hint}><Badge tone={budget.tone}>{budget.label}</Badge></span>}
                      </div>
                      <p className="mt-0.5 truncate text-xs text-gray-500" title={asset.pack ? creditLine(asset) : asset.author || ''}>
                        {asset.pack ? (
                          creditLine(asset)
                        ) : asset.author ? (
                          <button
                            type="button"
                            onClick={() => onAuthorChange?.(asset.author)}
                            className="text-left text-gray-400 underline decoration-gray-600 underline-offset-2 hover:text-white"
                          >
                            by {asset.author}
                          </button>
                        ) : ''}
                      </p>
                    </div>
                    {openAdd && (
                      <div className="border-t border-gray-800 bg-gray-950/70 p-2.5">
                        <AddToSpace assetId={asset.id} compact />
                      </div>
                    )}
                    <footer className="flex items-center gap-2 border-t border-gray-800 p-2.5">
                      <button
                        type="button"
                        onClick={() => setAddingAssetId(openAdd ? null : asset.id)}
                        className="flex-1 rounded-md bg-gray-800/80 px-2.5 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-800"
                      >
                        {openAdd ? 'Close' : 'Add to space'}
                      </button>
                      <button
                        type="button"
                        onClick={() => onToggleSave(asset.id)}
                        className={`rounded-md border px-2.5 py-1.5 text-xs transition-colors ${saved ? 'border-accent/50 bg-accent/15 text-accent' : 'border-gray-700 text-gray-300 hover:border-gray-600 hover:text-white'}`}
                      >
                        {saved ? 'Saved' : 'Save'}
                      </button>
                    </footer>
                  </article>
                )
              })}
            </div>
          ) : (
            <div className="rounded-lg border border-gray-800 bg-gray-900">
              {assets.map((asset, i) => {
                const href = libraryHref({ id: asset.id, tab: 'catalog' })
                const saved = savedSet.has(asset.id)
                const license = licenseLabel(asset.license)
                return (
                  <div key={asset.id} className={`flex flex-wrap items-center gap-4 px-4 py-3 ${i === 0 ? '' : 'border-t border-gray-800'}`}>
                    <Link href={href} tabIndex={-1} aria-hidden="true" className="flex h-12 w-16 shrink-0 items-center justify-center overflow-hidden rounded bg-gray-800/60">
                      {asset.thumbnailUrl ? <img src={asset.thumbnailUrl} alt="" className="h-full w-full object-cover" loading="lazy" /> : <CubeIcon size={20} className="text-gray-500" />}
                    </Link>
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-2">
                        <Link href={href} className="truncate font-medium text-white hover:text-blue-300">{asset.name}</Link>
                        {asset.category && <Badge tone="info">{asset.category}</Badge>}
                        {license && <Badge>{license}</Badge>}
                      </p>
                      <p className="truncate text-xs text-gray-500">
                        {[asset.pack ? creditLine(asset) : asset.author ? `by ${asset.author}` : null, asset.triangleCount != null ? `${formatTriangles(asset.triangleCount)} tris` : null].filter(Boolean).join(' · ')}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Link href={href} className="rounded-md bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700">Add to space</Link>
                      <button
                        type="button"
                        onClick={() => onToggleSave(asset.id)}
                        className={`rounded-md border px-3 py-1.5 text-xs ${saved ? 'border-accent/50 bg-accent/15 text-accent' : 'border-gray-700 text-gray-300 hover:text-white'}`}
                      >
                        {saved ? 'Saved' : 'Save'}
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {assets.length < total && (
            <div className="mt-6 text-center">
              <button
                type="button"
                onClick={() => void fetchAssets(true)}
                disabled={loadingMore}
                className="rounded-md border border-gray-700 px-4 py-2 text-sm text-gray-200 hover:border-gray-500 disabled:opacity-50"
              >
                {loadingMore ? 'Loading…' : `Load more (${assets.length} of ${total})`}
              </button>
            </div>
          )}

          {showCatalogStudioCta(filtering, total) && (
            <div className="mt-8 flex flex-wrap items-center justify-between gap-4 rounded-lg border border-blue-700/60 bg-gradient-to-r from-blue-950/70 via-gray-900 to-gray-900 px-5 py-4">
              <div>
                <p className="text-sm font-medium text-white">Need something custom?</p>
                <p className="mt-0.5 text-xs text-gray-300">Generate a custom building, prop, or wearable in Design Studio and drop it straight into your space.</p>
              </div>
              <Link href="/studio?kind=building" className="clip-corner inline-flex items-center gap-1.5 bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover">
                <SparkleIcon size={15} /> Build it in Design Studio
              </Link>
            </div>
          )}
        </>
      )}
    </div>
  )
}
