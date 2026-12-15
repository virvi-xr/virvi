'use client'
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { CATALOG_STYLES, CATALOG_VENUES, type CatalogPack } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { creditLine, licenseLabel } from '@/lib/catalog'
import { assetBudgetBadge, BUDGET_PRESETS, budgetFilterParams, type BudgetPresetId } from '@/lib/asset-budgets'
import { formatBytes } from '@/lib/format'
import { formatTriangles, libraryHref, showCatalogStudioCta, type CatalogSource } from '@/lib/library'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { Badge, EmptyState, SearchField, SelectField, useStoredView, ViewToggle } from '@/components/ui'
import { CubeIcon, GridIcon, LayersIcon, ListIcon, SparkleIcon } from '@/components/icons'
import { AddToSpace } from './AssetDetail'
import { AddModelsToSpaceBar } from './AddModelsToSpaceBar'

const BUDGET_PRESET_KEYS: Record<string, MessageKey> = {
  mobile: 'catalog.budgetPresetMobile',
  parcel1: 'catalog.budgetPresetParcel1',
  parcel4: 'catalog.budgetPresetParcel4',
}

const BUDGET_BADGE_KEYS: Record<string, { label: MessageKey; hint: MessageKey }> = {
  Lightweight: { label: 'catalog.budgetBadgeLightweight', hint: 'catalog.budgetHintLightweight' },
  '1-Parcel Ready': { label: 'catalog.budgetBadgeParcel1', hint: 'catalog.budgetHintParcel1' },
  'Multi-Parcel': { label: 'catalog.budgetBadgeMulti', hint: 'catalog.budgetHintMulti' },
  Heavy: { label: 'catalog.budgetBadgeHeavy', hint: 'catalog.budgetHintHeavy' },
}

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
  const { t } = useI18n()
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
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())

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
  const selectableIds = assets.filter((a) => a.canUse !== false).map((a) => a.id)
  const selectedIdsList = Array.from(selectedIds)
  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <div>
      <p className="mb-4 text-xs text-gray-400">
        {source === 'community'
          ? t('catalog.introCommunity')
          : t('catalog.introPacks')}
      </p>

      {author && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-500/30 bg-blue-500/[0.06] px-4 py-3">
          <div>
            <p className="text-sm font-medium text-white">{t('catalog.creatorPortfolio', { author })}</p>
            <p className="text-xs text-gray-400">
              {loading
                ? t('catalog.loadingModels')
                : total === 1
                  ? t('catalog.creatorPortfolioOne', { author })
                  : t('catalog.creatorPortfolioMany', { count: total, author })}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onAuthorChange?.('')}
            className="rounded-md border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs text-gray-200 hover:border-gray-600 hover:text-white"
          >
            {t('catalog.allCreators')}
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
            {t('catalog.allPacks')}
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
        <SearchField value={searchInput} onChange={setSearchInput} placeholder={t('catalog.searchPlaceholder')} label={t('catalog.searchLabel')} />
        <div className="ml-auto flex flex-wrap items-center gap-3">
          {selectableIds.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (selectableIds.every((id) => selectedIds.has(id))) setSelectedIds(new Set())
                else setSelectedIds(new Set(selectableIds))
              }}
              className="rounded-md border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-600 hover:text-white"
            >
              {selectedIds.size > 0 && selectableIds.every((id) => selectedIds.has(id))
                ? 'Deselect All'
                : `Select All (${selectableIds.length})`}
            </button>
          )}
          {!loading && <span className="text-sm text-gray-400">{total === 1 ? t('catalog.modelOne') : t('catalog.modelMany', { count: total })}</span>}
          <ViewToggle value={view} onChange={chooseView} options={[['grid', GridIcon, t('library.viewGrid')], ['list', ListIcon, t('library.viewList')]]} />
        </div>
      </div>

      <AddModelsToSpaceBar
        selectedIds={selectedIdsList}
        totalSelectableCount={selectableIds.length}
        onSelectAll={() => setSelectedIds(new Set(selectableIds))}
        onClearSelection={() => setSelectedIds(new Set())}
      />

      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <SelectField value={categoryFilter} onChange={setCategoryFilter} label={t('catalog.category')}>
          <option value="">{t('catalog.allCategories')}</option>
          {categories.map((cat) => <option key={cat} value={cat}>{cat}</option>)}
        </SelectField>
        <SelectField value={styleFilter} onChange={setStyleFilter} label={t('catalog.style')}>
          <option value="">{t('catalog.allStyles')}</option>
          {CATALOG_STYLES.map((s) => <option key={s} value={s}>{s}</option>)}
        </SelectField>
        <SelectField value={venueFilter} onChange={setVenueFilter} label={t('catalog.venue')}>
          <option value="">{t('catalog.anyVenue')}</option>
          {CATALOG_VENUES.map((v) => <option key={v} value={v}>{v[0].toUpperCase() + v.slice(1)}</option>)}
        </SelectField>
        <SelectField value={budgetFilter} onChange={(v) => setBudgetFilter(v as BudgetPresetId)} label={t('catalog.budgetLabel')}>
          <option value="">{t('catalog.anyBudget')}</option>
          {BUDGET_PRESETS.map((b) => <option key={b.id} value={b.id}>{BUDGET_PRESET_KEYS[b.id] ? t(BUDGET_PRESET_KEYS[b.id]) : b.label}</option>)}
        </SelectField>
        {source === 'packs' && packs.length > 0 && (
          <SelectField value={pack} onChange={onPackChange} label={t('catalog.pack')}>
            <option value="">{t('catalog.allPacksSelect')}</option>
            {packs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </SelectField>
        )}
        <div className="flex gap-2">
          <input
            type="text"
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
            placeholder={t('catalog.filterTagPlaceholder')}
            aria-label={t('catalog.filterTagLabel')}
            className="w-full min-w-0 rounded-md border border-gray-800 bg-gray-900 px-3 py-2.5 text-sm outline-none placeholder:text-gray-500 focus:border-blue-400"
          />
          {filtering && (
            <button type="button" onClick={clearFilters} className="shrink-0 rounded-md border border-gray-800 px-3 text-sm text-gray-400 hover:bg-white/[0.05] hover:text-white">
              {t('catalog.clear')}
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
            <p className="text-sm text-gray-300">{t('catalog.noFilterMatches')}</p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
              <button type="button" onClick={clearFilters} className="rounded-md border border-gray-700 px-4 py-2 text-sm text-gray-200 hover:border-gray-600">
                {t('catalog.clearFilters')}
              </button>
              <Link href="/studio?kind=building" className="clip-corner inline-flex items-center gap-1.5 bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover">
                <SparkleIcon size={15} /> {t('catalog.buildInStudio')}
              </Link>
            </div>
          </div>
        ) : (
          <EmptyState
            icon={<LayersIcon size={40} />}
            title={source === 'community' ? t('catalog.emptyCommunityTitle') : t('catalog.emptyPacksTitle')}
            body={source === 'community'
              ? t('catalog.emptyCommunityBody')
              : t('catalog.emptyPacksBody')}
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
                const budgetKeys = budget ? BUDGET_BADGE_KEYS[budget.label] : undefined
                const openAdd = addingAssetId === asset.id
                const canSelect = asset.canUse !== false
                const selected = selectedIds.has(asset.id)
                return (
                  <article
                    key={asset.id}
                    className={`corner-notch group relative flex flex-col overflow-hidden rounded-lg border bg-gray-900 transition-all ${
                      selected ? 'border-blue-500 ring-2 ring-blue-500/40' : 'border-gray-800 hover:border-gray-700'
                    }`}
                  >
                    {canSelect && (
                      <button
                        type="button"
                        aria-label={selected ? `Deselect ${asset.name}` : `Select ${asset.name}`}
                        onClick={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          toggleSelect(asset.id)
                        }}
                        className={`absolute left-3 top-3 z-20 flex h-5 w-5 items-center justify-center rounded border text-xs font-bold transition-colors ${
                          selected
                            ? 'border-blue-400 bg-blue-600 text-white'
                            : 'border-gray-500 bg-gray-950/80 text-transparent opacity-80 group-hover:opacity-100 hover:border-gray-300'
                        }`}
                      >
                        &#10003;
                      </button>
                    )}
                    <Link
                      href={href}
                      onClick={(e) => {
                        if (selectedIds.size > 0 && canSelect) {
                          e.preventDefault()
                          toggleSelect(asset.id)
                        }
                      }}
                      className="relative flex h-44 w-full items-center justify-center bg-gray-800/60"
                    >
                      {typeof asset.priceCents === 'number' && asset.priceCents > 0 && (
                        <span className={`absolute right-2 top-2 z-10 rounded-full px-2 py-0.5 text-[11px] font-semibold ${asset.purchased || asset.mine ? 'bg-emerald-900/90 text-emerald-200' : 'bg-gray-950/90 text-emerald-300 border border-emerald-500/40'}`}>
                          {asset.purchased ? t('marketplace.ownedBadge') : `$${(asset.priceCents / 100).toFixed(2)}`}
                        </span>
                      )}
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
                          {[asset.triangleCount != null ? t('library.tris', { count: formatTriangles(asset.triangleCount) }) : null, asset.fileSizeBytes ? formatBytes(asset.fileSizeBytes) : null].filter(Boolean).join(' · ')}
                        </span>
                        {asset.ratingCount > 0 && asset.ratingAvg != null && (
                          <span className="text-amber-300 font-medium">★ {Number(asset.ratingAvg).toFixed(1)} ({asset.ratingCount})</span>
                        )}
                        {budget && <span title={budgetKeys ? t(budgetKeys.hint) : budget.hint}><Badge tone={budget.tone}>{budgetKeys ? t(budgetKeys.label) : budget.label}</Badge></span>}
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
                            {t('catalog.byAuthor', { author: asset.author })}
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
                        {openAdd ? t('catalog.close') : t('catalog.addToSpace')}
                      </button>
                      <button
                        type="button"
                        onClick={() => onToggleSave(asset.id)}
                        className={`rounded-md border px-2.5 py-1.5 text-xs transition-colors ${saved ? 'border-accent/50 bg-accent/15 text-accent' : 'border-gray-700 text-gray-300 hover:border-gray-600 hover:text-white'}`}
                      >
                        {saved ? t('library.saved') : t('catalog.save')}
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
                const canSelect = asset.canUse !== false
                const selected = selectedIds.has(asset.id)
                return (
                  <div key={asset.id} className={`flex flex-wrap items-center gap-4 px-4 py-3 ${i === 0 ? '' : 'border-t border-gray-800'} ${selected ? 'bg-blue-950/20' : ''}`}>
                    {canSelect && (
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={() => toggleSelect(asset.id)}
                        aria-label={selected ? `Deselect ${asset.name}` : `Select ${asset.name}`}
                        className="h-4 w-4 shrink-0 accent-blue-500"
                      />
                    )}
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
                        {[asset.pack ? creditLine(asset) : asset.author ? t('catalog.byAuthor', { author: asset.author }) : null, asset.triangleCount != null ? t('library.tris', { count: formatTriangles(asset.triangleCount) }) : null].filter(Boolean).join(' · ')}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Link href={href} className="rounded-md bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700">{t('catalog.addToSpace')}</Link>
                      <button
                        type="button"
                        onClick={() => onToggleSave(asset.id)}
                        className={`rounded-md border px-3 py-1.5 text-xs ${saved ? 'border-accent/50 bg-accent/15 text-accent' : 'border-gray-700 text-gray-300 hover:text-white'}`}
                      >
                        {saved ? t('library.saved') : t('catalog.save')}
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
                {loadingMore ? t('catalog.loading') : t('catalog.loadMore', { loaded: assets.length, total })}
              </button>
            </div>
          )}

          {showCatalogStudioCta(filtering, total) && (
            <div className="mt-8 flex flex-wrap items-center justify-between gap-4 rounded-lg border border-blue-700/60 bg-gradient-to-r from-blue-950/70 via-gray-900 to-gray-900 px-5 py-4">
              <div>
                <p className="text-sm font-medium text-white">{t('catalog.customTitle')}</p>
                <p className="mt-0.5 text-xs text-gray-300">{t('catalog.customBody')}</p>
              </div>
              <Link href="/studio?kind=building" className="clip-corner inline-flex items-center gap-1.5 bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover">
                <SparkleIcon size={15} /> {t('catalog.buildInStudio')}
              </Link>
            </div>
          )}
        </>
      )}
    </div>
  )
}
