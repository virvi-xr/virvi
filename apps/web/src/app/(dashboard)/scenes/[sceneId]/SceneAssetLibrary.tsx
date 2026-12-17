'use client'
// Scene-level 3D Asset Storage & Library view: shows every 3D model (and media file) linked to this
// scene's library or placed in its presets, with total storage size, thumbnails, placed/deployed status,
// multi-select batch add from Library/Catalog, one-click Place in Scene, and bulk remove.
import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { localModelFile, type SceneLibraryItemData } from '@virvixr/shared'
import { useApi, type DclDestination } from '@/lib/api'
import { formatTriangles, libraryHref } from '@/lib/library'
import { LibraryModelPicker } from '@/components/library/LibraryModelPicker'
import { Badge, ConfirmAction, SearchField, Skeleton } from '@/components/ui'
import { useI18n } from '@/lib/i18n/context'
import { uploadWithRateLimitRetry } from '@/lib/upload-queue'

interface SceneElementLike {
  id: string
  type: string
  name: string
  properties: Record<string, any>
  instances: Array<{ id: string; enabled: boolean }>
}

interface ScenePresetLike {
  id: string
  name: string
  elements: SceneElementLike[]
}

type FilterMode = 'models' | 'placed' | 'unplaced' | 'media'
type SortMode = 'newest' | 'largest' | 'smallest' | 'name' | 'triangles'

interface UnifiedAssetRow {
  /** Stable key (library link id or placed URL). */
  key: string
  /** scene_library link id when linked in the scene's library; null if placed-only. */
  linkId: string | null
  kind: 'model' | 'media'
  name: string
  contentType: string | null
  url: string
  sizeBytes: number
  createdAt: string
  status: SceneLibraryItemData['status']
  error: string | null
  assetItemId: string | null
  thumbnailUrl: string | null
  triangleCount: number | null
  isCatalog: boolean
  /** Number of placed instances in the currently active preset. */
  activeInstances: number
  /** Number of placed instances across all presets of this scene. */
  totalInstances: number
  /** Decentraland deployment state (null when scene has no DCL destination or non-Virvi URL). */
  deployState: 'deployed' | 'pending' | null
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(bytes >= 10 * 1_048_576 ? 1 : 2)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${bytes} B`
}

const CHUNK_SIZE = 50

export function SceneAssetLibrary({
  sceneId,
  presets,
  activePresetId,
  canEdit = true,
  onPlaceModel,
}: {
  sceneId: string
  presets: ScenePresetLike[]
  activePresetId: string | null | undefined
  canEdit?: boolean
  onPlaceModel?: (model: { name: string; modelSrc: string }) => Promise<void>
}) {
  const { t } = useI18n()
  const api = useApi()
  const [libraryItems, setLibraryItems] = useState<SceneLibraryItemData[] | null>(null)
  const [destinations, setDestinations] = useState<DclDestination[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [filter, setFilter] = useState<FilterMode>('models')
  const [sort, setSort] = useState<SortMode>('newest')
  const [search, setSearch] = useState('')
  const [showPicker, setShowPicker] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [bulkBusy, setBulkBusy] = useState(false)

  const load = useCallback(async () => {
    setError(null)
    try {
      const [libRes, destRes] = await Promise.all([
        api.getSceneLibrary(sceneId),
        api.getSceneDclDestinations(sceneId).catch(() => ({ destinations: [] as DclDestination[] })),
      ])
      setLibraryItems(libRes.items ?? [])
      setDestinations(destRes.destinations ?? [])
    } catch (err: any) {
      setError(String(err?.body?.message || err?.message || 'Could not load scene asset storage.'))
      setLibraryItems([])
    } finally {
      setLoading(false)
    }
  }, [api, sceneId])

  useEffect(() => {
    setLoading(true)
    setSelectedIds(new Set())
    void load()
  }, [load])

  // Compute placed instance counts per modelSrc across active preset and all presets
  const placementStats = useMemo(() => {
    const activeByUrl = new Map<string, { instances: number; name: string }>()
    const allByUrl = new Map<string, { instances: number; name: string }>()
    for (const preset of presets) {
      const isActive = preset.id === activePresetId
      for (const el of preset.elements) {
        if (el.type !== 'model') continue
        const url = typeof el.properties?.modelSrc === 'string' ? el.properties.modelSrc.trim() : ''
        if (!url) continue
        const count = el.instances.length
        const prevAll = allByUrl.get(url)
        allByUrl.set(url, { instances: (prevAll?.instances ?? 0) + count, name: prevAll?.name || el.name })
        if (isActive) {
          const prevAct = activeByUrl.get(url)
          activeByUrl.set(url, { instances: (prevAct?.instances ?? 0) + count, name: prevAct?.name || el.name })
        }
      }
    }
    return { activeByUrl, allByUrl }
  }, [presets, activePresetId])

  const deployedFileSet = useMemo(() => {
    const set = new Set<string>()
    for (const d of destinations) {
      for (const f of d.deployedFiles ?? []) set.add(f.toLowerCase())
    }
    return set
  }, [destinations])

  const hasDclDest = destinations.length > 0

  const rows = useMemo<UnifiedAssetRow[]>(() => {
    const out: UnifiedAssetRow[] = []
    const seenUrls = new Set<string>()
    const deployStateFor = (url: string, activeInstances: number): 'deployed' | 'pending' | null => {
      if (!hasDclDest || !url) return null
      const file = localModelFile(url)
      if (!file) return null
      if (deployedFileSet.has(file.toLowerCase())) return 'deployed'
      return activeInstances > 0 ? 'pending' : null
    }

    for (const item of libraryItems ?? []) {
      const url = item.url || ''
      if (url) seenUrls.add(url)
      const activeInstances = item.kind === 'model' ? (placementStats.activeByUrl.get(url)?.instances ?? 0) : 0
      const totalInstances = item.kind === 'model' ? (placementStats.allByUrl.get(url)?.instances ?? 0) : 0
      out.push({
        key: item.id,
        linkId: item.id,
        kind: item.kind,
        name: item.name,
        contentType: item.contentType ?? null,
        url,
        sizeBytes: item.sizeBytes ?? 0,
        createdAt: item.createdAt,
        status: item.status,
        error: item.error,
        assetItemId: item.assetItemId ?? null,
        thumbnailUrl: item.thumbnailUrl ?? null,
        triangleCount: item.triangleCount ?? null,
        isCatalog: Boolean(item.isCatalog),
        activeInstances,
        totalInstances,
        deployState: item.kind === 'model' ? deployStateFor(url, activeInstances) : null,
      })
    }

    // Include any placed 3D models that aren't explicitly linked in scene_library so storage view is 100% complete
    for (const [url, info] of placementStats.allByUrl.entries()) {
      if (seenUrls.has(url)) continue
      const activeInstances = placementStats.activeByUrl.get(url)?.instances ?? 0
      out.push({
        key: `placed:${url}`,
        linkId: null,
        kind: 'model',
        name: info.name || 'Placed model',
        contentType: 'model/gltf-binary',
        url,
        sizeBytes: 0,
        createdAt: '',
        status: 'ready',
        error: null,
        assetItemId: null,
        thumbnailUrl: null,
        triangleCount: null,
        isCatalog: false,
        activeInstances,
        totalInstances: info.instances,
        deployState: deployStateFor(url, activeInstances),
      })
    }

    return out
  }, [libraryItems, placementStats, hasDclDest, deployedFileSet])

  const summary = useMemo(() => {
    const models = rows.filter((r) => r.kind === 'model')
    const media = rows.filter((r) => r.kind === 'media')
    const placedModels = models.filter((r) => r.totalInstances > 0)
    const unplacedModels = models.filter((r) => r.totalInstances === 0)
    const totalModelBytes = models.reduce((sum, r) => sum + r.sizeBytes, 0)
    const placedModelBytes = placedModels.reduce((sum, r) => sum + r.sizeBytes, 0)
    const totalMediaBytes = media.reduce((sum, r) => sum + r.sizeBytes, 0)
    const totalActiveCopies = models.reduce((sum, r) => sum + r.activeInstances, 0)
    const placedTriangles = models.reduce((sum, r) => sum + (r.triangleCount ?? 0) * r.activeInstances, 0)
    const deployedCount = models.filter((r) => r.deployState === 'deployed').length
    const pendingCount = models.filter((r) => r.deployState === 'pending').length
    return {
      modelCount: models.length,
      mediaCount: media.length,
      placedCount: placedModels.length,
      unplacedCount: unplacedModels.length,
      totalModelBytes,
      placedModelBytes,
      totalMediaBytes,
      totalActiveCopies,
      placedTriangles,
      deployedCount,
      pendingCount,
    }
  }, [rows])

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    const filtered = rows.filter((r) => {
      if (filter === 'models' && r.kind !== 'model') return false
      if (filter === 'placed' && (r.kind !== 'model' || r.totalInstances === 0)) return false
      if (filter === 'unplaced' && (r.kind !== 'model' || r.totalInstances > 0)) return false
      if (filter === 'media' && r.kind !== 'media') return false
      if (q && !r.name.toLowerCase().includes(q)) return false
      return true
    })
    return [...filtered].sort((a, b) => {
      if (sort === 'largest') return b.sizeBytes - a.sizeBytes
      if (sort === 'smallest') return a.sizeBytes - b.sizeBytes
      if (sort === 'name') return a.name.localeCompare(b.name)
      if (sort === 'triangles') return (b.triangleCount ?? 0) - (a.triangleCount ?? 0)
      return (b.createdAt || '').localeCompare(a.createdAt || '')
    })
  }, [rows, filter, search, sort])

  const handleAddModels = async (models: Array<{ id: string; name: string; modelSrc: string }>) => {
    const ids = models.map((m) => m.id).filter(Boolean)
    if (ids.length === 0) return
    setNotice(null)
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      const chunk = ids.slice(i, i + CHUNK_SIZE)
      await uploadWithRateLimitRetry(() => api.addModelsToSceneLibrary(sceneId, chunk))
    }
    setNotice(t('sceneLib.addedNotice', { count: ids.length }))
    await load()
  }

  const handleRemoveOne = async (row: UnifiedAssetRow) => {
    if (!row.linkId) return
    setBusyKey(row.key)
    setError(null)
    setNotice(null)
    try {
      await api.removeFromSceneLibrary(sceneId, row.linkId)
      setLibraryItems((prev) => (prev ? prev.filter((i) => i.id !== row.linkId) : prev))
      setSelectedIds((prev) => {
        if (!prev.has(row.linkId!)) return prev
        const next = new Set(prev)
        next.delete(row.linkId!)
        return next
      })
      setNotice(t('sceneLib.removedOneNotice', { name: row.name }))
    } catch (err: any) {
      setError(String(err?.body?.message || err?.message || 'Could not remove item from scene library.'))
    } finally {
      setBusyKey(null)
    }
  }

  const handleBulkRemove = async () => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    setBulkBusy(true)
    setError(null)
    setNotice(null)
    let removed = 0
    for (const id of ids) {
      try {
        await api.removeFromSceneLibrary(sceneId, id)
        removed++
      } catch {
        // continue removing the rest
      }
    }
    setSelectedIds(new Set())
    setBulkBusy(false)
    setNotice(t('sceneLib.removedManyNotice', { count: removed }))
    await load()
  }

  const handlePlace = async (row: UnifiedAssetRow) => {
    if (!onPlaceModel || !row.url) return
    setBusyKey(row.key)
    setError(null)
    setNotice(null)
    try {
      await onPlaceModel({ name: row.name, modelSrc: row.url })
      setNotice(t('sceneLib.placedNotice', { name: row.name }))
    } catch (err: any) {
      setError(String(err?.body?.message || err?.message || 'Could not place model into scene.'))
    } finally {
      setBusyKey(null)
    }
  }

  const toggleSelect = (linkId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(linkId)) next.delete(linkId)
      else next.add(linkId)
      return next
    })
  }

  const selectableVisible = visibleRows.filter((r) => r.linkId !== null)
  const allVisibleSelected = selectableVisible.length > 0 && selectableVisible.every((r) => selectedIds.has(r.linkId!))
  const toggleSelectAll = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (allVisibleSelected) {
        for (const r of selectableVisible) next.delete(r.linkId!)
      } else {
        for (const r of selectableVisible) next.add(r.linkId!)
      }
      return next
    })
  }

  if (loading) return <Skeleton rows={3} className="h-24" />

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">{t('sceneLib.title')}</h2>
          <p className="mt-0.5 text-xs text-gray-400">{t('sceneLib.subtitle')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canEdit && (
            <button
              type="button"
              onClick={() => setShowPicker(true)}
              className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-blue-500"
            >
              {t('sceneLib.addFromLibrary')}
            </button>
          )}
          <Link
            href="/library?tab=mine"
            className="rounded-md border border-gray-700 bg-gray-800 px-3 py-1.5 text-sm text-gray-200 transition-colors hover:bg-gray-700"
          >
            {t('sceneLib.openAccountLibrary')}
          </Link>
        </div>
      </div>

      {/* Storage summary metrics */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-gray-800 bg-gray-900 p-3.5">
          <p className="text-xs text-gray-400">{t('sceneLib.statModels')}</p>
          <p className="mt-1 text-lg font-semibold text-white">{summary.modelCount}</p>
          <p className="mt-0.5 text-xs text-gray-400">{formatBytes(summary.totalModelBytes)}</p>
        </div>
        <div className="rounded-lg border border-gray-800 bg-gray-900 p-3.5">
          <p className="text-xs text-gray-400">{t('sceneLib.statPlaced')}</p>
          <p className="mt-1 text-lg font-semibold text-white">
            {summary.placedCount} <span className="text-xs font-normal text-gray-400">({summary.totalActiveCopies} {summary.totalActiveCopies === 1 ? 'copy' : 'copies'})</span>
          </p>
          <p className="mt-0.5 text-xs text-gray-400">
            {formatBytes(summary.placedModelBytes)}
            {summary.placedTriangles > 0 ? ` · ${formatTriangles(summary.placedTriangles)} tris` : ''}
          </p>
        </div>
        <div className="rounded-lg border border-gray-800 bg-gray-900 p-3.5">
          <p className="text-xs text-gray-400">{t('sceneLib.statLibraryOnly')}</p>
          <p className="mt-1 text-lg font-semibold text-white">{summary.unplacedCount}</p>
          <p className="mt-0.5 text-xs text-gray-400">{t('sceneLib.statReadyInHud')}</p>
        </div>
        <div className="rounded-lg border border-gray-800 bg-gray-900 p-3.5">
          <p className="text-xs text-gray-400">{hasDclDest ? t('sceneLib.statDeploy') : t('sceneLib.statMedia')}</p>
          {hasDclDest ? (
            <>
              <p className="mt-1 text-lg font-semibold text-white">
                {summary.deployedCount} <span className="text-xs font-normal text-gray-400">{t('sceneLib.deployedLabel')}</span>
              </p>
              <p className="mt-0.5 text-xs text-gray-400">
                {summary.pendingCount > 0 ? (
                  <Link href={`/sync?scene=${sceneId}`} className="text-yellow-300 hover:underline">
                    {t('sceneLib.pendingDeployCount', { count: summary.pendingCount })}
                  </Link>
                ) : (
                  t('sceneLib.allPlacedDeployed')
                )}
              </p>
            </>
          ) : (
            <>
              <p className="mt-1 text-lg font-semibold text-white">{summary.mediaCount}</p>
              <p className="mt-0.5 text-xs text-gray-400">{formatBytes(summary.totalMediaBytes)}</p>
            </>
          )}
        </div>
      </div>

      {error && (
        <p className="rounded-md border border-red-900/60 bg-red-950/40 px-3.5 py-2.5 text-sm text-red-300" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="rounded-md border border-blue-900/60 bg-blue-950/40 px-3.5 py-2.5 text-sm text-blue-200" role="status">
          {notice}
        </p>
      )}

      {/* Filter, search & sort controls */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap items-center gap-1 rounded-md border border-gray-800 bg-gray-900 p-1">
          {([
            ['models', t('sceneLib.filterModels', { count: summary.modelCount })],
            ['placed', t('sceneLib.filterPlaced', { count: summary.placedCount })],
            ['unplaced', t('sceneLib.filterUnplaced', { count: summary.unplacedCount })],
            ['media', t('sceneLib.filterMedia', { count: summary.mediaCount })],
          ] as Array<[FilterMode, string]>).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                filter === key ? 'bg-blue-600 text-white' : 'text-gray-400 hover:bg-gray-800 hover:text-gray-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="min-w-[180px] flex-1">
          <SearchField
            value={search}
            onChange={setSearch}
            placeholder={t('sceneLib.searchPlaceholder')}
            label={t('sceneLib.searchPlaceholder')}
          />
        </div>

        <select
          aria-label={t('sceneLib.sortAria')}
          value={sort}
          onChange={(e) => setSort(e.target.value as SortMode)}
          className="rounded-md border border-gray-800 bg-gray-900 px-3 py-1.5 text-xs text-gray-200 outline-none focus:border-blue-500"
        >
          <option value="newest">{t('sceneLib.sortNewest')}</option>
          <option value="largest">{t('sceneLib.sortLargest')}</option>
          <option value="smallest">{t('sceneLib.sortSmallest')}</option>
          <option value="name">{t('sceneLib.sortName')}</option>
          <option value="triangles">{t('sceneLib.sortTriangles')}</option>
        </select>

        {canEdit && selectableVisible.length > 0 && (
          <button
            type="button"
            onClick={toggleSelectAll}
            className="rounded-md border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-xs text-gray-300 hover:bg-gray-800"
          >
            {allVisibleSelected ? t('sceneLib.deselectAll') : t('sceneLib.selectAll')}
          </button>
        )}

        {canEdit && selectedIds.size > 0 && (
          <ConfirmAction
            disabled={bulkBusy}
            confirmLabel={t('sceneLib.confirmRemove')}
            prompt={t('sceneLib.removeManyPrompt', { count: selectedIds.size })}
            onConfirm={handleBulkRemove}
            className="rounded-md bg-red-600/90 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-600 disabled:opacity-50"
          >
            {bulkBusy ? t('sceneLib.removing') : t('sceneLib.removeSelected', { count: selectedIds.size })}
          </ConfirmAction>
        )}
      </div>

      {/* Asset grid */}
      {visibleRows.length === 0 ? (
        <div className="rounded-lg border border-gray-800 bg-gray-900/60 px-6 py-10 text-center text-sm text-gray-400">
          <p className="font-medium text-gray-200">{t('sceneLib.emptyTitle')}</p>
          <p className="mt-1 text-xs text-gray-500">{t('sceneLib.emptySub')}</p>
          {canEdit && filter !== 'media' && (
            <button
              type="button"
              onClick={() => setShowPicker(true)}
              className="mt-4 rounded-md bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
            >
              {t('sceneLib.addFromLibrary')}
            </button>
          )}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {visibleRows.map((row) => {
            const isSelected = row.linkId ? selectedIds.has(row.linkId) : false
            const rowBusy = busyKey === row.key
            const detailHref = row.assetItemId
              ? libraryHref({ id: row.assetItemId, tab: row.isCatalog ? 'catalog' : 'mine' })
              : null

            return (
              <div
                key={row.key}
                className={`flex flex-col overflow-hidden rounded-lg border transition-colors ${
                  isSelected ? 'border-blue-500 bg-blue-950/20' : 'border-gray-800 bg-gray-900'
                }`}
              >
                <div className="relative flex h-36 items-center justify-center bg-gray-950">
                  {row.thumbnailUrl ? (
                    <img
                      src={row.thumbnailUrl}
                      alt={row.name}
                      className="h-full w-full object-contain p-1"
                      loading="lazy"
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-1 text-gray-600">
                      <span className="text-xs font-mono uppercase">{row.kind === 'model' ? 'GLB' : row.contentType?.split('/')[0] || 'FILE'}</span>
                    </div>
                  )}

                  {canEdit && row.linkId && (
                    <label className="absolute left-2 top-2 flex cursor-pointer items-center rounded bg-gray-950/80 p-1">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelect(row.linkId!)}
                        aria-label={`Select ${row.name}`}
                        className="h-3.5 w-3.5 rounded border-gray-600 bg-gray-900 text-blue-500"
                      />
                    </label>
                  )}

                  <div className="absolute right-2 top-2 flex flex-wrap justify-end gap-1">
                    {row.kind === 'model' && row.activeInstances > 0 && (
                      <Badge tone="success">{t('sceneLib.badgePlaced', { count: row.activeInstances })}</Badge>
                    )}
                    {row.kind === 'model' && row.activeInstances === 0 && row.totalInstances > 0 && (
                      <Badge tone="neutral">{t('sceneLib.badgeOtherPreset')}</Badge>
                    )}
                    {row.kind === 'model' && row.totalInstances === 0 && (
                      <Badge tone="info">{t('sceneLib.badgeLibraryOnly')}</Badge>
                    )}
                    {row.linkId === null && (
                      <Badge tone="warning">{t('sceneLib.badgePlacedOnly')}</Badge>
                    )}
                    {row.deployState === 'deployed' && (
                      <Badge tone="success">{t('sceneLib.badgeDeployed')}</Badge>
                    )}
                    {row.deployState === 'pending' && (
                      <Badge tone="warning">{t('sceneLib.badgePending')}</Badge>
                    )}
                  </div>
                </div>

                <div className="flex flex-1 flex-col justify-between gap-2.5 p-3.5">
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <p className="truncate text-sm font-medium text-white" title={row.name}>
                        {row.name}
                      </p>
                      {row.isCatalog && (
                        <span className="shrink-0 rounded bg-gray-800 px-1.5 py-0.5 text-[10px] text-gray-400">
                          {t('sceneLib.catalogTag')}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-gray-400">
                      {row.sizeBytes > 0 ? formatBytes(row.sizeBytes) : t('sceneLib.sizeUnknown')}
                      {row.triangleCount != null ? ` · ${formatTriangles(row.triangleCount)} tris` : ''}
                    </p>
                    {row.status !== 'ready' && (
                      <p className={`mt-1 text-xs ${row.status === 'failed' ? 'text-red-300' : 'text-yellow-300'}`}>
                        {row.status === 'failed' ? (row.error || 'Upload failed') : `${row.status}…`}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {canEdit && row.kind === 'model' && row.status === 'ready' && onPlaceModel && (
                      <button
                        type="button"
                        disabled={rowBusy}
                        onClick={() => handlePlace(row)}
                        className="rounded bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                      >
                        {rowBusy ? t('sceneLib.placing') : row.activeInstances > 0 ? t('sceneLib.placeAnother') : t('sceneLib.placeInScene')}
                      </button>
                    )}
                    {detailHref && (
                      <Link
                        href={detailHref}
                        className="rounded bg-gray-800 px-2.5 py-1 text-xs text-gray-200 hover:bg-gray-700"
                      >
                        {t('sceneLib.inspectBtn')}
                      </Link>
                    )}
                    {canEdit && row.linkId && (
                      <ConfirmAction
                        disabled={rowBusy}
                        confirmLabel={t('sceneLib.confirmRemove')}
                        prompt={t('sceneLib.removeOnePrompt', { name: row.name })}
                        onConfirm={() => handleRemoveOne(row)}
                        className="ml-auto rounded bg-gray-800 px-2.5 py-1 text-xs text-gray-300 hover:bg-red-900/60 hover:text-red-200 disabled:opacity-50"
                      >
                        {t('sceneLib.removeBtn')}
                      </ConfirmAction>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {showPicker && (
        <LibraryModelPicker
          api={api}
          title={t('sceneLib.pickerTitle')}
          subtitle={t('sceneLib.pickerSub')}
          confirmLabel={t('sceneLib.pickerConfirm')}
          onAddModels={handleAddModels}
          onClose={() => setShowPicker(false)}
        />
      )}
    </div>
  )
}
