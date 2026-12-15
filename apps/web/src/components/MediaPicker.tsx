'use client'
// Unified Library picker (My Library | Catalog for 3D models; My Library for images/video/audio), shared by Scene Editor and BEATs (LIV-261).

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import type { CatalogPack } from '@virvixr/shared'
import { fileToBase64, isGlbAsset, mediaContentType, uploadErrorMessage, type useApi } from '@/lib/api'
import { renderGlbPreviewFromFile } from '@/lib/glb-thumbnail'
import { useUploadQueue } from '@/lib/use-upload-queue'
import { UploadQueueBanner } from '@/components/UploadQueueBanner'
import { useAuth } from '@/lib/auth'
import { asPickerModel, modelPickerQuery } from '@/lib/libraries'
import { creditLine } from '@/lib/catalog'
import { formatTriangles, modelNameFromFile, type LibraryTab } from '@/lib/library'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'
import { SearchField, SelectField, Skeleton } from '@/components/ui'
import { askSceneSignUp } from '@/components/TrialLock'
import { sceneTabLocked, TRIAL_LOCK_LABELS } from '@/lib/trial-scene'
import { useI18n } from '@/lib/i18n/context'
import { useDialog } from '@/lib/use-dialog'

const useTrial = () => !!useAuth().user?.trial

/** A trial has no account Library (GET /api/media is account-only): opening a picker opens the sign-up sheet instead and
 *  closes, so pickers reached from other parts (a click action's sound) never fetch it either. */
export function MediaPicker(props: Parameters<typeof LibraryPicker>[0]) {
  const trial = useTrial()
  return sceneTabLocked('media-library', trial) ? <LockedPicker onClose={props.onClose} /> : <LibraryPicker {...props} />
}

function LockedPicker({ onClose }: { onClose: () => void }) {
  useEffect(() => { askSceneSignUp('media-library', TRIAL_LOCK_LABELS['media-library']); onClose() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return null
}

function LibraryPicker({ api, accept, onSelect, onClose }: {
  api: ReturnType<typeof useApi>
  accept?: string
  /** The picked file's URL, and the media item itself (its id, type and name). */
  onSelect: (url: string, asset: any) => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const [assets, setAssets] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const fileRef = useRef<HTMLInputElement>(null)
  const dialog = useDialog(true, onClose)
  const modelsOnly = !!accept && accept.split(',').every((t) => ['.glb', 'model/gltf-binary'].includes(t.trim().toLowerCase()))

  const uploadQueue = useUploadQueue<any>({
    uploader: async (file) => {
      if (modelsOnly) {
        const [base64, rendered] = await Promise.all([
          fileToBase64(file),
          renderGlbPreviewFromFile(file),
        ])
        const { asset } = await api.uploadAsset({
          name: modelNameFromFile(file.name),
          fileData: base64,
          contentType: 'model/gltf-binary',
          filename: file.name,
          triangleCount: rendered?.triangleCount,
          textureCount: rendered?.textureCount,
          materialCount: rendered?.materialCount,
          dimensions: rendered?.dimensions,
          thumbnailData: rendered?.thumbnailData,
          thumbnailContentType: rendered?.thumbnailContentType,
        })
        return {
          ...asPickerModel(asset),
          thumbnailUrl: asset.thumbnailUrl ?? null,
          triangleCount: asset.triangleCount ?? null,
          pack: asset.pack ?? null,
          author: asset.author ?? null,
        }
      }
      const base64 = await fileToBase64(file)
      const { asset } = await api.uploadMedia(file.name, mediaContentType(file), base64)
      return asset
    },
    onItemUploaded: (_item, asset) => {
      setAssets((prev) => [asset, ...prev])
      if (modelsOnly) setTotal((t) => t + 1)
    },
    formatError: uploadErrorMessage,
  })
  const uploading = uploadQueue.snapshot.active

  // Mirror the unified Library's My Library | Catalog tabs when picking 3D models
  const [tab, setTab] = useState<LibraryTab>('mine')
  const [packs, setPacks] = useState<CatalogPack[]>([])
  const [pack, setPack] = useState('')

  const matchesAccept = (a: any) => {
    if (!accept) return true
    return accept.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean).some((t) => {
      if (t === '.glb' || t === 'model/gltf-binary') return isGlbAsset(a)
      if (t.startsWith('.')) return !!a.filename?.toLowerCase().endsWith(t)
      if (t.endsWith('/*')) return !!a.contentType?.startsWith(t.slice(0, -1))
      return a.contentType === t
    })
  }

  const [search, setSearch] = useState('')
  const [total, setTotal] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)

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
      setTotal(data.total)
      return data.assets.map((a: any) => ({
        ...asPickerModel(a),
        thumbnailUrl: a.thumbnailUrl ?? null,
        triangleCount: a.triangleCount ?? null,
        pack: a.pack ?? null,
        author: a.author ?? null,
      }))
    })
  }

  useEffect(() => {
    if (!modelsOnly) return
    api.getCatalogPacks().then((d) => setPacks((d.packs ?? []).filter((p) => p.enabled)), () => {})
  }, [modelsOnly, api])

  useEffect(() => {
    if (modelsOnly) return
    api.getMedia().then((data) => {
      setAssets(data.assets.filter(matchesAccept))
      setLoading(false)
    }).catch(() => setLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!modelsOnly) return
    let live = true
    setLoading(true)
    const t = setTimeout(() => {
      loadModels(0)
        .then((list) => { if (live) { setAssets(list); setLoading(false) } })
        .catch(() => { if (live) setLoading(false) })
    }, search ? 250 : 0)
    return () => { live = false; clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelsOnly, tab, search, pack])

  const loadMore = () => {
    setLoadingMore(true)
    loadModels(assets.length)
      .then((list) => setAssets((prev) => [...prev, ...list]))
      .catch(() => {})
      .finally(() => setLoadingMore(false))
  }

  const handleUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (!files?.length) return
    void uploadQueue.enqueue(Array.from(files))
    if (fileRef.current) fileRef.current.value = ''
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={onClose}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="media-picker-title" className="flex max-h-[82vh] w-full max-w-2xl flex-col rounded-lg border border-gray-700 bg-gray-900 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-gray-800 px-4 py-3">
          <h3 id="media-picker-title" className="font-semibold">{modelsOnly ? t('mediaPicker.titleModels') : t('mediaPicker.titleMine')}</h3>
          <div className="flex items-center gap-2">
            {(!modelsOnly || tab === 'mine') && (
              <label className="cursor-pointer rounded bg-blue-600 px-3 py-1.5 text-sm text-white transition-colors hover:bg-blue-500">
                {uploading ? 'Add to Queue' : modelsOnly ? t('mediaPicker.uploadGlb') : t('mediaPicker.uploadNew')}
                <input ref={fileRef} type="file" multiple accept={modelsOnly ? '.glb' : accept} onChange={handleUpload} className="hidden" />
              </label>
            )}
            <button type="button" onClick={onClose} aria-label={t('catalog.close')} className="px-2 text-lg text-gray-400 hover:text-white">&times;</button>
          </div>
        </div>

        {modelsOnly && (
          <div className="flex flex-wrap items-center gap-2 border-b border-gray-800 px-4 py-2.5">
            <div role="tablist" aria-label={t('mediaPicker.modelSourceAria')} onKeyDown={rovingKeys} className="inline-flex rounded-md border border-gray-800 p-0.5 text-xs">
              {([['mine', t('mediaPicker.tabMine')], ['catalog', t('mediaPicker.tabCatalog')]] as const).map(([val, label], i) => {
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
            <div className="min-w-40 flex-1">
              <SearchField
                value={search}
                onChange={setSearch}
                placeholder={tab === 'mine' ? t('library.searchMinePlaceholder') : t('mediaPicker.searchCatalogPlaceholder')}
                label={tab === 'mine' ? t('library.searchMineLabel') : t('mediaPicker.searchCatalogLabel')}
              />
            </div>
            {tab === 'catalog' && packs.length > 0 && (
              <SelectField value={pack} onChange={setPack} label={t('catalog.pack')} className="w-40">
                <option value="">{t('catalog.allPacksSelect')}</option>
                {packs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </SelectField>
            )}
          </div>
        )}

        {uploadQueue.snapshot.totalCount > 0 && (
          <div className="px-4 pt-3">
            <UploadQueueBanner
              compact
              snapshot={uploadQueue.snapshot}
              retryInSeconds={uploadQueue.retryInSeconds}
              onCancel={uploadQueue.cancel}
              onRetryFailed={uploadQueue.retryFailed}
              onDismiss={uploadQueue.clear}
            />
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-4">
          {loading ? (
            <Skeleton rows={2} className="h-12" />
          ) : assets.length === 0 ? (
            <div className="py-8 text-center">
              <p className="text-sm text-gray-400">
                {modelsOnly
                  ? search.trim()
                    ? t('mediaPicker.emptySearch')
                    : tab === 'mine'
                      ? t('mediaPicker.emptyMineModels')
                      : t('mediaPicker.emptyCatalogModels')
                  : t('mediaPicker.emptyMedia')}
              </p>
              {modelsOnly && tab === 'catalog' && search.trim() && (
                <Link href="/studio?kind=building" onClick={onClose} className="mt-3 inline-block text-xs text-blue-300 underline underline-offset-2">
                  {t('mediaPicker.studioFallbackCta')}
                </Link>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-3">
              {assets.map((asset: any) => (
                <button
                  key={asset.id}
                  type="button"
                  onClick={() => { onSelect(asset.publicUrl, asset); onClose() }}
                  className="group overflow-hidden rounded-lg border border-gray-700 bg-gray-800 text-left transition-colors hover:border-blue-500"
                >
                  {asset.contentType?.startsWith('image/') ? (
                    <img src={asset.publicUrl} alt={asset.filename} className="h-24 w-full object-cover" />
                  ) : asset.thumbnailUrl ? (
                    <img src={asset.thumbnailUrl} alt={asset.filename} className="h-24 w-full object-cover" loading="lazy" />
                  ) : (
                    <div className="flex h-24 w-full items-center justify-center text-2xl text-gray-500">
                      {isGlbAsset(asset) ? 'GLB' : asset.contentType?.startsWith('video/') ? 'V' : asset.contentType?.startsWith('audio/') ? 'A' : 'F'}
                    </div>
                  )}
                  <div className="px-2 py-1.5">
                    <p className="truncate text-xs text-gray-200">{asset.filename}</p>
                    {modelsOnly && (asset.triangleCount != null || asset.pack) && (
                      <p className="truncate text-[11px] text-gray-500">
                        {[asset.triangleCount != null ? t('library.tris', { count: formatTriangles(asset.triangleCount) }) : null, asset.pack ? creditLine(asset) : null].filter(Boolean).join(' · ')}
                      </p>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
          {modelsOnly && !loading && assets.length < total && (
            <div className="mt-4 text-center">
              <button type="button" onClick={loadMore} disabled={loadingMore}
                className="rounded border border-gray-700 px-3 py-1.5 text-sm text-gray-300 hover:border-gray-500 disabled:opacity-50">
                {loadingMore ? t('catalog.loading') : t('catalog.loadMore', { loaded: assets.length, total })}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
