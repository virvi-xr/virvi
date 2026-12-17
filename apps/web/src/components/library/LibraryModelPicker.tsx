'use client'
import { useEffect, useMemo, useState } from 'react'
import type { CatalogPack } from '@virvixr/shared'
import type { useApi } from '@/lib/api'
import { creditLine } from '@/lib/catalog'
import { formatTriangles, type LibraryTab } from '@/lib/library'
import { modelPickerQuery } from '@/lib/libraries'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'
import { SearchField, SelectField, Skeleton } from '@/components/ui'
import { flattenedFolderOptions, subtreeFolderIds, type LibraryFolder } from '@/lib/library-folders'
import { useDialog } from '@/lib/use-dialog'

export interface SelectedLibraryModel {
  id: string
  name: string
  modelSrc: string
  thumbnailUrl: string | null
  triangleCount: number | null
  pack: any | null
  folderId?: string | null
}

export function LibraryModelPicker({
  api,
  onAddModels,
  onClose,
  title = 'Add Models from Library',
  subtitle = 'Select one or more 3D models to place into this space together.',
  confirmLabel,
}: {
  api: ReturnType<typeof useApi>
  onAddModels: (models: Array<{ id: string; name: string; modelSrc: string }>) => Promise<void>
  onClose: () => void
  title?: string
  subtitle?: string
  confirmLabel?: string
}) {
  const [tab, setTab] = useState<LibraryTab>('mine')
  const [search, setSearch] = useState('')
  const [packs, setPacks] = useState<CatalogPack[]>([])
  const [pack, setPack] = useState('')
  const [folders, setFolders] = useState<LibraryFolder[]>([])
  const [folderFilter, setFolderFilter] = useState('')
  const [items, setItems] = useState<SelectedLibraryModel[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [selectedMap, setSelectedMap] = useState<Map<string, SelectedLibraryModel>>(() => new Map())
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dialog = useDialog(true, onClose)

  const loadModels = (offset: number) => {
    const query =
      tab === 'mine'
        ? modelPickerQuery(search, offset)
        : {
            scope: 'public',
            limit: '48',
            offset: String(offset),
            ...(search.trim() ? { q: search.trim() } : {}),
            ...(pack ? { pack } : {}),
          }
    return api.getAssets(query).then((data) => {
      setTotal(data.total ?? 0)
      return (data.assets || [])
        .filter((a: any) => a.cdnUrl && a.canUse !== false)
        .map((a: any) => ({
          id: a.id,
          name: a.name || 'Model',
          modelSrc: a.cdnUrl,
          thumbnailUrl: a.thumbnailUrl ?? null,
          triangleCount: a.triangleCount ?? null,
          pack: a.pack ?? null,
          folderId: a.folderId ?? null,
        }))
    })
  }

  useEffect(() => {
    api.getCatalogPacks().then((d) => setPacks((d.packs ?? []).filter((p) => p.enabled)), () => {})
    api.getLibraryFolders().then((d) => setFolders(d.folders ?? []), () => {})
  }, [api])

  useEffect(() => {
    let live = true
    setLoading(true)
    const timer = setTimeout(() => {
      loadModels(0)
        .then((list) => {
          if (live) {
            setItems(list)
            setLoading(false)
          }
        })
        .catch(() => {
          if (live) setLoading(false)
        })
    }, search ? 250 : 0)
    return () => {
      live = false
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, search, pack])

  const loadMore = () => {
    setLoadingMore(true)
    loadModels(items.length)
      .then((list) => setItems((prev) => [...prev, ...list]))
      .catch(() => {})
      .finally(() => setLoadingMore(false))
  }

  const toggle = (item: SelectedLibraryModel) => {
    setSelectedMap((prev) => {
      const next = new Map(prev)
      if (next.has(item.id)) next.delete(item.id)
      else next.set(item.id, item)
      return next
    })
  }

  const visibleItems = useMemo(() => {
    if (tab !== 'mine' || !folderFilter) return items
    if (folderFilter === '__root__') {
      const known = new Set(folders.map((f) => f.id))
      return items.filter((it) => !it.folderId || !known.has(it.folderId))
    }
    const allowed = subtreeFolderIds(folders, folderFilter)
    return items.filter((it) => !!it.folderId && allowed.has(it.folderId))
  }, [tab, folderFilter, items, folders])

  const folderOptions = useMemo(() => flattenedFolderOptions(folders), [folders])

  const selectAllVisible = () => {
    setSelectedMap((prev) => {
      const next = new Map(prev)
      for (const item of visibleItems) next.set(item.id, item)
      return next
    })
  }

  const selectedList = useMemo(() => Array.from(selectedMap.values()), [selectedMap])

  const handleConfirm = async () => {
    if (selectedList.length === 0) return
    setSubmitting(true)
    setError(null)
    try {
      await onAddModels(selectedList.map((m) => ({ id: m.id, name: m.name, modelSrc: m.modelSrc })))
      onClose()
    } catch (err: any) {
      setError(err?.message || 'Failed to add models')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4" onClick={onClose}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="library-model-picker-title"
        className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-lg border border-gray-700 bg-gray-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-gray-800 px-5 py-3.5">
          <div>
            <h3 id="library-model-picker-title" className="font-semibold text-white">
              {title}
            </h3>
            <p className="text-xs text-gray-400">
              {subtitle}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="px-2 text-lg text-gray-400 hover:text-white">
            &times;
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-gray-800 px-5 py-3">
          <div role="tablist" aria-label="Model source" onKeyDown={rovingKeys} className="inline-flex rounded-md border border-gray-800 p-0.5 text-xs">
            {([['mine', 'My Library'], ['catalog', 'Catalog']] as const).map(([val, label], i) => {
              const on = tab === val
              return (
                <button
                  key={val}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  tabIndex={rovingTabIndex(on, i, true)}
                  onClick={() => setTab(val)}
                  className={`rounded px-3 py-1 font-medium transition-colors ${on ? 'bg-white/[0.08] text-white' : 'text-gray-400 hover:text-white'}`}
                >
                  {label}
                </button>
              )
            })}
          </div>
          <div className="min-w-44 flex-1">
            <SearchField
              value={search}
              onChange={setSearch}
              placeholder={tab === 'mine' ? 'Search your models...' : 'Search catalog...'}
              label="Search models"
            />
          </div>
          {tab === 'mine' && folders.length > 0 && (
            <SelectField value={folderFilter} onChange={setFolderFilter} label="Folder" className="w-44">
              <option value="">All folders</option>
              <option value="__root__">Root (unfiled)</option>
              {folderOptions
                .filter((o) => o.id !== null)
                .map((o) => (
                  <option key={o.id!} value={o.id!}>
                    {o.label}
                  </option>
                ))}
            </SelectField>
          )}
          {tab === 'catalog' && packs.length > 0 && (
            <SelectField value={pack} onChange={setPack} label="Pack" className="w-40">
              <option value="">All packs</option>
              {packs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </SelectField>
          )}
          {visibleItems.length > 0 && (
            <button type="button" onClick={selectAllVisible} className="text-xs text-blue-400 hover:text-blue-200 whitespace-nowrap">
              Select all
            </button>
          )}
          {selectedList.length > 0 && (
            <button type="button" onClick={() => setSelectedMap(new Map())} className="text-xs text-gray-400 hover:text-white whitespace-nowrap">
              Clear
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {loading ? (
            <Skeleton rows={3} className="h-24" />
          ) : visibleItems.length === 0 ? (
            <p className="py-12 text-center text-sm text-gray-400">
              {search.trim() || folderFilter ? 'No models match your filter.' : 'No 3D models available here yet.'}
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
              {visibleItems.map((item) => {
                const selected = selectedMap.has(item.id)
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => toggle(item)}
                    className={`group relative overflow-hidden rounded-lg border text-left transition-all ${
                      selected
                        ? 'border-blue-500 bg-blue-950/30 ring-2 ring-blue-500/50'
                        : 'border-gray-700 bg-gray-800/80 hover:border-gray-500'
                    }`}
                  >
                    <span
                      className={`absolute right-2 top-2 z-10 flex h-5 w-5 items-center justify-center rounded border text-xs font-bold ${
                        selected
                          ? 'border-blue-400 bg-blue-600 text-white'
                          : 'border-gray-500 bg-gray-950/80 text-transparent group-hover:border-gray-300'
                      }`}
                    >
                      &#10003;
                    </span>
                    <div className="flex h-28 w-full items-center justify-center overflow-hidden bg-gray-900">
                      {item.thumbnailUrl ? (
                        <img src={item.thumbnailUrl} alt={item.name} className="h-full w-full object-cover" loading="lazy" />
                      ) : (
                        <div className="text-center text-gray-500">
                          <div className="text-xl font-semibold">GLB</div>
                          <div className="text-[10px]">No preview</div>
                        </div>
                      )}
                    </div>
                    <div className="p-2">
                      <p className="truncate text-xs font-medium text-gray-100" title={item.name}>{item.name}</p>
                      {(item.triangleCount != null || item.pack) && (
                        <p className="mt-0.5 truncate text-[10px] text-gray-400">
                          {[item.triangleCount != null ? `${formatTriangles(item.triangleCount)} tris` : null, item.pack ? creditLine(item) : null].filter(Boolean).join(' · ')}
                        </p>
                      )}
                    </div>
                  </button>
                )
              })}
            </div>
          )}

          {!loading && items.length < total && (
            <div className="mt-4 text-center">
              <button
                type="button"
                onClick={loadMore}
                disabled={loadingMore}
                className="rounded border border-gray-700 px-3 py-1.5 text-xs text-gray-300 hover:border-gray-500 disabled:opacity-50"
              >
                {loadingMore ? 'Loading...' : `Load more (${items.length} of ${total})`}
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-800 px-5 py-3">
          <div className="text-xs text-gray-400">
            {error ? (
              <span className="text-red-400">{error}</span>
            ) : (
              <span>
                {selectedList.length} model{selectedList.length === 1 ? '' : 's'} selected
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="rounded-md bg-gray-800 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-700">
              Cancel
            </button>
            <button
              type="button"
              disabled={submitting || selectedList.length === 0}
              onClick={handleConfirm}
              className="rounded-md bg-blue-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {submitting ? 'Adding...' : confirmLabel ? `${confirmLabel} (${selectedList.length})` : `Add ${selectedList.length} Model${selectedList.length === 1 ? '' : 's'}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
