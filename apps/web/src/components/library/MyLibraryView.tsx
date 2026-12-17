'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { fileToBase64, isGlbAsset, mediaContentType, uploadErrorMessage, useApi } from '@/lib/api'
import { renderGlbPreviewFromArrayBuffer, renderGlbPreviewFromFile } from '@/lib/glb-thumbnail'
import { isModelFile } from '@/lib/libraries'
import { uploadWithRateLimitRetry } from '@/lib/upload-queue'
import { useUploadQueue } from '@/lib/use-upload-queue'
import { UploadQueueBanner } from '@/components/UploadQueueBanner'
import { AddModelsToSpaceBar } from '@/components/library/AddModelsToSpaceBar'
import { useAuth } from '@/lib/auth'
import { creditLine, licenseLabel } from '@/lib/catalog'
import { formatBytes, formatDuration } from '@/lib/format'
import {
  formatTriangles,
  libraryHref,
  modelNameFromFile,
  routeUploadFiles,
  storageQuotaInfo,
  UNIVERSAL_UPLOAD_ACCEPT,
  type MyLibraryFilter,
} from '@/lib/library'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { Badge, EmptyState, PrimaryButton, RowMenu, SearchField, Skeleton, useStoredView, ViewToggle } from '@/components/ui'
import { CheckIcon, CopyIcon, CubeIcon, FolderIcon, FolderPlusIcon, GridIcon, LayersIcon, ListIcon, MediaIcon, PencilIcon, PlusIcon, SparkleIcon, TrashIcon, UploadIcon } from '@/components/icons'
import {
  directSubfolders,
  folderItemCounts,
  folderPathLabel,
  subtreeFolderIds,
  type LibraryFolder,
} from '@/lib/library-folders'
import {
  FolderBreadcrumbBar,
  FolderCard,
  FolderNameModal,
  FolderRow,
  FolderSidebar,
  isLibraryInternalDrag,
  MoveToFolderModal,
  setLibraryDragData,
  type FolderScope,
  type LibraryDragPayload,
} from '@/components/library/LibraryFolderControls'
import { CaptionsPanel } from '@/components/media/CaptionsPanel'
import { AiMediaGenerateDialog } from '@/components/media/AiMediaGenerateDialog'
import { MediaImageEditDialog } from '@/components/media/MediaImageEditDialog'
import { MediaVideoEditDialog } from '@/components/media/MediaVideoEditDialog'
import { RoomAssetDialog } from '@/app/(dashboard)/assets/RoomAssetDialog'

const VIEW_KEY = 'virvi.library.mine.view'

type MediaKind = 'image' | 'video' | 'audio' | 'other'
function mediaKind(asset: { contentType: string }): MediaKind {
  if (asset.contentType?.startsWith('image/')) return 'image'
  if (asset.contentType?.startsWith('video/')) return 'video'
  if (asset.contentType?.startsWith('audio/')) return 'audio'
  return 'other'
}

function typeBadge(asset: { contentType?: string; filename?: string }): string {
  const ext = asset.filename?.includes('.') ? asset.filename.split('.').pop() : asset.contentType?.split('/')[1]
  return (ext ?? 'file').toUpperCase()
}

type UnifiedItem =
  | { kind: 'media'; id: string; sortKey: string; name: string; folderId: string | null; media: any }
  | { kind: 'model'; id: string; sortKey: string; name: string; folderId: string | null; model: any; savedOnly?: boolean }

function useCopyUrl(url?: string) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    if (!url) return
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {}
  }
  return [copied, copy] as const
}

function useArmed(action: () => void) {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 3000)
    return () => clearTimeout(t)
  }, [armed])
  return [armed, () => (armed ? action() : setArmed(true))] as const
}

const FILTER_TABS: { value: MyLibraryFilter; labelKey: MessageKey }[] = [
  { value: 'all', labelKey: 'library.filterAll' },
  { value: 'media', labelKey: 'library.filterMedia' },
  { value: 'models', labelKey: 'library.filterModels' },
  { value: 'studio', labelKey: 'library.filterStudio' },
  { value: 'saved', labelKey: 'library.filterSaved' },
]

export function MyLibraryView({
  filter,
  onFilterChange,
  savedIds,
  onToggleSave,
  onBrowseCatalog,
}: {
  filter: MyLibraryFilter
  onFilterChange: (f: MyLibraryFilter) => void
  savedIds: string[]
  onToggleSave: (id: string) => void
  onBrowseCatalog: () => void
}) {
  const { t } = useI18n()
  const { token } = useAuth()
  const api = useApi()
  const [media, setMedia] = useState<any[]>([])
  const [myModels, setMyModels] = useState<any[]>([])
  const [studioModels, setStudioModels] = useState<any[]>([])
  const [savedModels, setSavedModels] = useState<any[]>([])
  const [folders, setFolders] = useState<LibraryFolder[]>([])
  const [folderScope, setFolderScope] = useState<FolderScope>({ mode: 'folder', folderId: null })
  const [folderDialog, setFolderDialog] = useState<
    | { mode: 'create'; parentId: string | null }
    | { mode: 'rename'; folder: LibraryFolder }
    | null
  >(null)
  const [moveDialog, setMoveDialog] = useState<{
    title: string
    mediaIds?: string[]
    assetIds?: string[]
    movingFolder?: LibraryFolder
    currentFolderId?: string | null
  } | null>(null)
  const [folderBusy, setFolderBusy] = useState(false)
  const [folderModalError, setFolderModalError] = useState<string | null>(null)
  const [usage, setUsage] = useState<{ usedBytes: number; limitBytes: number | null } | null>(null)
  const [loading, setLoading] = useState(true)
  const [uploadStatus, setUploadStatus] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [showRoomAsset, setShowRoomAsset] = useState(false)
  const [showAiGenerate, setShowAiGenerate] = useState(false)
  const [editingImage, setEditingImage] = useState<any | null>(null)
  const [editingVideo, setEditingVideo] = useState<any | null>(null)
  const [selectedModelIds, setSelectedModelIds] = useState<Set<string>>(() => new Set())
  const [selectedMediaIds, setSelectedMediaIds] = useState<Set<string>>(() => new Set())
  const [previewProgress, setPreviewProgress] = useState<{ done: number; total: number } | null>(null)
  const cancelPreviewsRef = useRef(false)
  const activeUploadFolderIdRef = useRef<string | null>(null)
  activeUploadFolderIdRef.current = folderScope.mode === 'folder' ? folderScope.folderId : null
  const [view, chooseView] = useStoredView(VIEW_KEY, ['grid', 'list'], 'grid')
  const fileInputRef = useRef<HTMLInputElement>(null)

  const refreshUsage = () => {
    api.getBillingUsage()
      .then((d) => setUsage({ usedBytes: Number(d.usage?.storageBytes ?? 0), limitBytes: d.limits?.storageBytes ?? null }))
      .catch(() => {})
  }

  const uploadQueue = useUploadQueue<{ kind: 'media' | 'model'; asset: any }>({
    uploader: async (file) => {
      const targetFolderId = activeUploadFolderIdRef.current
      if (isModelFile(file)) {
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
          folderId: targetFolderId,
        })
        return { kind: 'model', asset }
      }
      const base64 = await fileToBase64(file)
      const { asset } = await api.uploadMedia(file.name, mediaContentType(file), base64, undefined, targetFolderId)
      return { kind: 'media', asset }
    },
    onItemUploaded: (_item, result) => {
      if (result.kind === 'model') {
        setMyModels((prev) => [result.asset, ...prev])
      } else {
        setMedia((prev) => [result.asset, ...prev])
      }
    },
  })

  const uploading = uploadQueue.snapshot.active
  const prevUploadingRef = useRef(false)
  useEffect(() => {
    if (prevUploadingRef.current && !uploading && uploadQueue.snapshot.completedCount > 0) {
      refreshUsage()
    }
    prevUploadingRef.current = uploading
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uploading, uploadQueue.snapshot.completedCount])

  useEffect(() => {
    if (!token) return
    let alive = true
    setLoading(true)
    Promise.all([
      api.getMedia().then((d) => d.assets ?? [], () => []),
      api.getAssets({ mine: 'uploads', limit: '100', offset: '0' }).then((d) => d.assets ?? [], () => []),
      api.getAssets({ mine: 'studio', limit: '100', offset: '0' }).then((d) => d.assets ?? [], () => []),
      api.getAssets({ mine: 'purchased', limit: '100', offset: '0' }).then((d) => d.assets ?? [], () => []),
      api.getLibraryFolders().then((d) => d.folders ?? [], () => []),
    ]).then(([m, u, s, p, f]) => {
      if (!alive) return
      const seen = new Set(u.map((x: any) => x.id))
      const mergedModels = [...u, ...p.filter((x: any) => !seen.has(x.id))]
      setMedia(m)
      setMyModels(mergedModels)
      setStudioModels(s)
      setFolders(f)
      setLoading(false)
    })
    refreshUsage()
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  // Load saved Catalog items (only when user has bookmarks)
  useEffect(() => {
    if (!token || savedIds.length === 0) {
      setSavedModels([])
      return
    }
    let alive = true
    Promise.all(savedIds.slice(0, 48).map((id) => api.getAsset(id).then((d) => d.asset, () => null)))
      .then((list) => { if (alive) setSavedModels(list.filter(Boolean)) })
    return () => { alive = false }
  }, [token, savedIds, api])

  const uploadFiles = (fileList: File[]) => {
    if (fileList.length === 0) return
    const { media: mediaFiles, models: modelFiles } = routeUploadFiles(fileList)
    const ordered = [...mediaFiles, ...modelFiles]
    if (ordered.length === 0) return
    setError(null)
    setUploadStatus(null)
    void uploadQueue.enqueue(ordered)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handleDeleteMedia = async (assetId: string) => {
    setError(null)
    try {
      await api.deleteMedia(assetId)
      setMedia((prev) => prev.filter((a) => a.id !== assetId))
      setSelectedMediaIds((prev) => {
        const next = new Set(prev)
        next.delete(assetId)
        return next
      })
      refreshUsage()
    } catch (err: any) {
      setError(err?.body?.error === 'in_use_by_beat'
        ? t('library.deleteBeatInUse')
        : t('library.deleteFailed', { message: err.message || t('library.unknownError') }))
    }
  }

  const handleDeleteModel = async (assetId: string) => {
    setError(null)
    try {
      await api.deleteAsset(assetId)
      setMyModels((prev) => prev.filter((a) => a.id !== assetId))
      setStudioModels((prev) => prev.filter((a) => a.id !== assetId))
      setSelectedModelIds((prev) => {
        const next = new Set(prev)
        next.delete(assetId)
        return next
      })
      refreshUsage()
    } catch (err: any) {
      setError(t('library.deleteFailed', { message: err.message || t('library.unknownError') }))
    }
  }

  const toggleModelSelect = (assetId: string) => {
    setSelectedModelIds((prev) => {
      const next = new Set(prev)
      if (next.has(assetId)) next.delete(assetId)
      else next.add(assetId)
      return next
    })
  }

  const toggleMediaSelect = (mediaId: string) => {
    setSelectedMediaIds((prev) => {
      const next = new Set(prev)
      if (next.has(mediaId)) next.delete(mediaId)
      else next.add(mediaId)
      return next
    })
  }

  const handleSubmitFolderName = async (name: string) => {
    if (!folderDialog) return
    setFolderBusy(true)
    setFolderModalError(null)
    try {
      if (folderDialog.mode === 'create') {
        const { folder } = await api.createLibraryFolder(name, folderDialog.parentId)
        setFolders((prev) => [...prev, folder])
        setUploadStatus(`Created folder "${folder.name}"`)
      } else {
        const { folder } = await api.updateLibraryFolder(folderDialog.folder.id, { name })
        setFolders((prev) => prev.map((f) => (f.id === folder.id ? folder : f)))
        setUploadStatus(`Renamed folder to "${folder.name}"`)
      }
      setFolderDialog(null)
    } catch (err: any) {
      setFolderModalError(err?.body?.message || err?.message || 'Could not save folder')
    } finally {
      setFolderBusy(false)
    }
  }

  const handleDeleteFolder = async (folder: LibraryFolder) => {
    setError(null)
    try {
      const { deletedId, movedToParentId } = await api.deleteLibraryFolder(folder.id)
      setFolders((prev) =>
        prev
          .filter((f) => f.id !== deletedId)
          .map((f) => (f.parentId === deletedId ? { ...f, parentId: movedToParentId } : f)),
      )
      setMedia((prev) => prev.map((a) => (a.folderId === deletedId ? { ...a, folderId: movedToParentId } : a)))
      setMyModels((prev) => prev.map((m) => (m.folderId === deletedId ? { ...m, folderId: movedToParentId } : m)))
      setStudioModels((prev) => prev.map((m) => (m.folderId === deletedId ? { ...m, folderId: movedToParentId } : m)))
      if (folderScope.mode === 'folder' && folderScope.folderId === deletedId) {
        setFolderScope({ mode: 'folder', folderId: movedToParentId })
      }
      setUploadStatus(`Deleted folder "${folder.name}". Items inside were kept safe.`)
    } catch (err: any) {
      setError(err?.body?.message || err?.message || 'Could not delete folder')
    }
  }

  const moveItemsToFolder = async (
    targetFolderId: string | null,
    payload: { mediaIds?: string[]; assetIds?: string[] },
    clearSelection = false,
  ) => {
    const mediaIds = payload.mediaIds ?? []
    const assetIds = payload.assetIds ?? []
    if (mediaIds.length === 0 && assetIds.length === 0) return
    const res = await api.moveLibraryItems({ mediaIds, assetIds, folderId: targetFolderId })
    const mediaSet = new Set(mediaIds)
    const assetSet = new Set(assetIds)
    if (mediaSet.size > 0) {
      setMedia((prev) => prev.map((a) => (mediaSet.has(a.id) ? { ...a, folderId: res.folderId, folder: res.folderPath } : a)))
    }
    if (assetSet.size > 0) {
      setMyModels((prev) => prev.map((m) => (assetSet.has(m.id) ? { ...m, folderId: res.folderId } : m)))
      setStudioModels((prev) => prev.map((m) => (assetSet.has(m.id) ? { ...m, folderId: res.folderId } : m)))
    }
    if (clearSelection) {
      setSelectedMediaIds(new Set())
      setSelectedModelIds(new Set())
    }
    const totalMoved = res.movedMedia + res.movedAssets
    const destLabel = targetFolderId ? folderPathLabel(folders, targetFolderId) || 'folder' : 'My Library (Root)'
    setUploadStatus(`Moved ${totalMoved} ${totalMoved === 1 ? 'item' : 'items'} to ${destLabel}`)
  }

  const moveFolderToParent = async (folder: LibraryFolder, targetParentId: string | null) => {
    if ((folder.parentId ?? null) === (targetParentId ?? null)) return
    const { folder: updated } = await api.updateLibraryFolder(folder.id, { parentId: targetParentId })
    setFolders((prev) => prev.map((f) => (f.id === updated.id ? updated : f)))
    const destLabel = targetParentId ? folderPathLabel(folders, targetParentId) || 'folder' : 'My Library (Root)'
    setUploadStatus(`Moved folder "${updated.name}" to ${destLabel}`)
  }

  const handleConfirmMoveModal = async (targetFolderId: string | null) => {
    if (!moveDialog) return
    setFolderBusy(true)
    setFolderModalError(null)
    try {
      if (moveDialog.movingFolder) {
        await moveFolderToParent(moveDialog.movingFolder, targetFolderId)
      } else {
        const isBatch = (moveDialog.mediaIds?.length ?? 0) + (moveDialog.assetIds?.length ?? 0) > 1
        await moveItemsToFolder(
          targetFolderId,
          { mediaIds: moveDialog.mediaIds, assetIds: moveDialog.assetIds },
          isBatch,
        )
      }
      setMoveDialog(null)
    } catch (err: any) {
      setFolderModalError(err?.body?.message || err?.message || 'Could not move to folder')
    } finally {
      setFolderBusy(false)
    }
  }

  const handleDropOnFolder = async (targetFolderId: string | null, payload: LibraryDragPayload) => {
    setError(null)
    try {
      if (payload.folderId) {
        const source = folders.find((f) => f.id === payload.folderId)
        if (!source) return
        if (targetFolderId && subtreeFolderIds(folders, source.id).has(targetFolderId)) return
        await moveFolderToParent(source, targetFolderId)
        return
      }
      await moveItemsToFolder(targetFolderId, { mediaIds: payload.mediaIds, assetIds: payload.assetIds }, true)
    } catch (err: any) {
      setError(err?.body?.message || err?.message || 'Could not move item')
    }
  }

  const missingPreviewModels = useMemo(
    () =>
      [...myModels, ...studioModels].filter(
        (m, idx, arr) =>
          m.mine && !m.pack && !m.thumbnailUrl && arr.findIndex((x) => x.id === m.id) === idx,
      ),
    [myModels, studioModels],
  )

  const selectedOwnedModels = useMemo(
    () =>
      [...myModels, ...studioModels].filter(
        (m, idx, arr) =>
          m.mine && !m.pack && selectedModelIds.has(m.id) && arr.findIndex((x) => x.id === m.id) === idx,
      ),
    [myModels, studioModels, selectedModelIds],
  )

  const handleGeneratePreviewsFor = async (targets: any[]) => {
    if (previewProgress || targets.length === 0) return
    cancelPreviewsRef.current = false
    setPreviewProgress({ done: 0, total: targets.length })
    let done = 0
    for (const model of targets) {
      if (cancelPreviewsRef.current) break
      try {
        const buffer = await api.fetchAssetFileBuffer(model.id)
        const rendered = await renderGlbPreviewFromArrayBuffer(buffer)
        if (rendered) {
          const { asset: updated } = await uploadWithRateLimitRetry(() =>
            api.updateAssetThumbnail(model.id, {
              thumbnailData: rendered.thumbnailData,
              thumbnailContentType: rendered.thumbnailContentType,
            }),
          )
          setMyModels((prev) => prev.map((m) => (m.id === updated.id ? { ...m, ...updated } : m)))
          setStudioModels((prev) => prev.map((m) => (m.id === updated.id ? { ...m, ...updated } : m)))
        }
      } catch (err) {
        console.warn('Preview generation skipped for', model.name, err)
      } finally {
        done++
        setPreviewProgress({ done, total: targets.length })
      }
    }
    setPreviewProgress(null)
  }

  const setCaptions = (assetId: string, captions: any[]) =>
    setMedia((prev) => prev.map((a) => (a.id === assetId ? { ...a, captions } : a)))

  const allModelsById = new Map<string, any>()
  for (const m of [...myModels, ...studioModels]) allModelsById.set(m.id, m)

  const itemsForFilter = (): UnifiedItem[] => {
    const mediaItems: UnifiedItem[] = media.map((a) => ({
      kind: 'media', id: `media:${a.id}`, sortKey: a.createdAt ?? '', name: a.filename ?? '', folderId: a.folderId ?? null, media: a,
    }))
    const uploadModelItems: UnifiedItem[] = myModels.map((m) => ({
      kind: 'model', id: `model:${m.id}`, sortKey: m.createdAt ?? '', name: m.name ?? '', folderId: m.folderId ?? null, model: m,
    }))
    const studioItems: UnifiedItem[] = studioModels.map((m) => ({
      kind: 'model', id: `model:${m.id}`, sortKey: m.createdAt ?? '', name: m.name ?? '', folderId: m.folderId ?? null, model: m,
    }))
    const savedItems: UnifiedItem[] = savedModels.map((m) => ({
      kind: 'model', id: `saved:${m.id}`, sortKey: m.createdAt ?? '', name: m.name ?? '', folderId: null, model: m, savedOnly: true,
    }))

    if (filter === 'media') return mediaItems
    if (filter === 'models') return uploadModelItems
    if (filter === 'studio') return studioItems
    if (filter === 'saved') return savedItems

    const seenModelIds = new Set<string>()
    const combined: UnifiedItem[] = [...mediaItems]
    for (const m of [...allModelsById.values()]) {
      seenModelIds.add(m.id)
      combined.push({ kind: 'model', id: `model:${m.id}`, sortKey: m.createdAt ?? '', name: m.name ?? '', folderId: m.folderId ?? null, model: m })
    }
    for (const m of savedModels) {
      if (!seenModelIds.has(m.id)) {
        combined.push({ kind: 'model', id: `saved:${m.id}`, sortKey: m.createdAt ?? '', name: m.name ?? '', folderId: null, model: m, savedOnly: true })
      }
    }
    return combined.sort((a, b) => b.sortKey.localeCompare(a.sortKey))
  }

  const allItems = itemsForFilter()
  const knownFolderIds = useMemo(() => new Set(folders.map((f) => f.id)), [folders])
  const normalizeFolder = (fid: string | null | undefined) => (fid && knownFolderIds.has(fid) ? fid : null)
  const { direct: directCounts, recursive: recursiveCounts } = useMemo(
    () => folderItemCounts(folders, allItems),
    [folders, allItems],
  )
  const q = query.trim().toLowerCase()
  const currentFolderId = folderScope.mode === 'folder' ? folderScope.folderId : null
  const currentFolderPath = currentFolderId ? folderPathLabel(folders, currentFolderId) : ''

  const visibleSubfolders = useMemo(() => {
    if (folderScope.mode !== 'folder') return []
    const subs = directSubfolders(folders, folderScope.folderId)
    return q ? subs.filter((f) => f.name.toLowerCase().includes(q)) : subs
  }, [folders, folderScope, q])

  const shown = useMemo(() => {
    if (q) {
      if (folderScope.mode === 'folder' && folderScope.folderId !== null) {
        const allowed = subtreeFolderIds(folders, folderScope.folderId)
        return allItems.filter((item) => {
          const fid = normalizeFolder(item.folderId)
          return fid !== null && allowed.has(fid) && item.name.toLowerCase().includes(q)
        })
      }
      return allItems.filter((item) => item.name.toLowerCase().includes(q))
    }
    if (folderScope.mode === 'all') return allItems
    return allItems.filter((item) => normalizeFolder(item.folderId) === folderScope.folderId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allItems, folderScope, folders, q, knownFolderIds])

  const showFolderBadges = folderScope.mode === 'all' || Boolean(q)
  const selectableVisibleModelIds = shown
    .filter((item): item is Extract<UnifiedItem, { kind: 'model' }> => item.kind === 'model' && item.model.canUse !== false)
    .map((item) => item.model.id)
  const selectedIdsList = Array.from(selectedModelIds)
  const selectedMovableCount = selectedMediaIds.size + selectedOwnedModels.length
  const buildDragPayloadForMedia = (mediaId: string): LibraryDragPayload =>
    selectedMediaIds.has(mediaId)
      ? { mediaIds: Array.from(selectedMediaIds), assetIds: selectedOwnedModels.map((m) => m.id) }
      : { mediaIds: [mediaId] }
  const buildDragPayloadForModel = (modelId: string): LibraryDragPayload =>
    selectedModelIds.has(modelId)
      ? { mediaIds: Array.from(selectedMediaIds), assetIds: selectedOwnedModels.map((m) => m.id) }
      : { assetIds: [modelId] }
  const counts: Record<MyLibraryFilter, number> = {
    all: media.length + allModelsById.size + savedModels.filter((m) => !allModelsById.has(m.id)).length,
    media: media.length,
    models: myModels.length,
    studio: studioModels.length,
    saved: savedModels.length,
  }
  const quota = usage ? storageQuotaInfo(usage.usedBytes, usage.limitBytes) : null

  return (
    <div>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={UNIVERSAL_UPLOAD_ACCEPT}
        className="hidden"
        onChange={(e) => { if (e.target.files) void uploadFiles(Array.from(e.target.files)) }}
      />

      {/* Universal drag-and-drop uploader + unified storage meter */}
      <div
        onDragOver={(e) => {
          if (isLibraryInternalDrag(e)) return
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false) }}
        onDrop={(e) => {
          if (isLibraryInternalDrag(e)) return
          e.preventDefault()
          setDragging(false)
          if (e.dataTransfer.files?.length) void uploadFiles(Array.from(e.dataTransfer.files))
        }}
        className={`mb-6 rounded-lg border border-dashed p-4 transition-colors ${dragging ? 'border-accent bg-accent/10' : 'border-gray-800 bg-gray-900/70'}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-gray-800 text-accent">
              <UploadIcon size={18} />
            </span>
            <div>
              <p className="text-sm font-medium text-white">{t('library.dropTitle')}</p>
              <p className="mt-0.5 text-xs text-gray-400">
                {t('library.dropRules')}
                {currentFolderPath && (
                  <span className="ml-2 inline-flex items-center gap-1 rounded bg-accent/15 px-1.5 py-0.5 text-[11px] font-medium text-accent">
                    <FolderIcon size={11} /> Uploading into {currentFolderPath}
                  </span>
                )}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAiGenerate(true)}
              className="inline-flex items-center gap-1.5 rounded-md border border-accent/40 bg-accent/10 px-3 py-2 text-sm font-medium text-accent hover:bg-accent/20"
            >
              <SparkleIcon size={15} /> {t('aiMedia.openBtn')}
            </button>
            <button
              type="button"
              onClick={() => setShowRoomAsset(true)}
              className="rounded-md border border-gray-700 px-3 py-2 text-sm text-gray-200 hover:border-gray-600 hover:bg-white/[0.04]"
            >
              {t('library.fromRoomScan')}
            </button>
            <PrimaryButton onClick={() => fileInputRef.current?.click()}>
              <PlusIcon size={16} /> {uploading ? 'Add to Queue' : t('library.uploadFiles')}
            </PrimaryButton>
          </div>
        </div>

        {quota && (
          <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-gray-800/80 pt-3 text-xs text-gray-400">
            <span>
              {t('library.storageUsedPrefix')} <strong className="font-medium text-gray-200">{quota.usedLabel}</strong> {t('library.storageUsedOf', { limit: quota.pct === null ? t('library.storageUnlimited') : quota.limitLabel })}
              {quota.pct !== null ? ` (${quota.pct}%)` : ''}
            </span>
            {quota.pct !== null && (
              <div className="h-1.5 w-36 overflow-hidden rounded-full bg-gray-800" aria-hidden="true">
                <div
                  className={`h-full rounded-full ${quota.tone === 'full' ? 'bg-red-500' : quota.tone === 'warn' ? 'bg-amber-400' : 'bg-accent'}`}
                  style={{ width: `${quota.pct}%` }}
                />
              </div>
            )}
            <span className="text-gray-500">{t('library.storageCatalogZero')}</span>
          </div>
        )}
      </div>

      {showAiGenerate && (
        <AiMediaGenerateDialog
          onClose={() => setShowAiGenerate(false)}
          referenceImages={media
            .filter((a) => typeof a.contentType === 'string' && a.contentType.startsWith('image/'))
            .slice(0, 40)
            .map((a) => ({ id: a.id, filename: a.filename, publicUrl: a.publicUrl }))}
          onSaved={(savedAssets) => {
            if (savedAssets.length > 0) {
              setMedia((prev) => [...savedAssets, ...prev])
              setUploadStatus(t('aiMedia.savedNotice'))
              refreshUsage()
            }
          }}
        />
      )}

      {editingImage && (
        <MediaImageEditDialog
          asset={editingImage}
          onClose={() => setEditingImage(null)}
          onEdited={(newAsset) => {
            setMedia((prev) => [newAsset, ...prev])
            setUploadStatus(t('aiMedia.editSavedNotice'))
            refreshUsage()
          }}
        />
      )}

      {editingVideo && (
        <MediaVideoEditDialog
          asset={editingVideo}
          logoImages={media
            .filter((a) => typeof a.contentType === 'string' && a.contentType.startsWith('image/'))
            .slice(0, 40)
            .map((a) => ({ id: a.id, filename: a.filename }))}
          onClose={() => setEditingVideo(null)}
          onCompleted={({ asset: outAsset, mode, syncedScenes }) => {
            if (mode === 'replace') {
              setMedia((prev) => prev.map((a) => (a.id === outAsset.id ? { ...a, ...outAsset } : a)))
              setUploadStatus(t('videoEdit.replacedNotice', { count: String(syncedScenes) }))
            } else {
              setMedia((prev) => [outAsset, ...prev])
              setUploadStatus(t('videoEdit.savedNewNotice'))
            }
            refreshUsage()
          }}
        />
      )}

      {showRoomAsset && (
        <RoomAssetDialog
          onClose={() => setShowRoomAsset(false)}
          onCreated={(asset) => {
            setMyModels((prev) => [asset, ...prev])
            setShowRoomAsset(false)
            refreshUsage()
          }}
        />
      )}

      {folderDialog && (
        <FolderNameModal
          title={folderDialog.mode === 'create' ? (folderDialog.parentId ? 'New subfolder' : 'New folder') : 'Rename folder'}
          subtitle={
            folderDialog.mode === 'create' && folderDialog.parentId
              ? `Inside ${folderPathLabel(folders, folderDialog.parentId)}`
              : undefined
          }
          initialName={folderDialog.mode === 'rename' ? folderDialog.folder.name : ''}
          submitLabel={folderDialog.mode === 'create' ? 'Create folder' : 'Save name'}
          busy={folderBusy}
          error={folderModalError}
          onCancel={() => { setFolderDialog(null); setFolderModalError(null) }}
          onSubmit={(name) => void handleSubmitFolderName(name)}
        />
      )}

      {moveDialog && (
        <MoveToFolderModal
          title={moveDialog.title}
          folders={folders}
          currentFolderId={moveDialog.currentFolderId}
          movingFolderId={moveDialog.movingFolder?.id}
          busy={folderBusy}
          error={folderModalError}
          onCancel={() => { setMoveDialog(null); setFolderModalError(null) }}
          onMove={(targetId) => void handleConfirmMoveModal(targetId)}
        />
      )}

      <UploadQueueBanner
        snapshot={uploadQueue.snapshot}
        retryInSeconds={uploadQueue.retryInSeconds}
        onCancel={uploadQueue.cancel}
        onRetryFailed={uploadQueue.retryFailed}
        onDismiss={uploadQueue.clear}
      />

      <AddModelsToSpaceBar
        selectedIds={selectedIdsList}
        totalSelectableCount={selectableVisibleModelIds.length}
        onSelectAll={() => setSelectedModelIds(new Set(selectableVisibleModelIds))}
        onClearSelection={() => setSelectedModelIds(new Set())}
      />

      {selectedMovableCount > 0 && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-accent/40 bg-accent/10 px-4 py-2.5 text-xs text-gray-100">
          <span className="font-medium">
            {selectedMovableCount} {selectedMovableCount === 1 ? 'item' : 'items'} selected for organizing
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setFolderModalError(null)
                setMoveDialog({
                  title: `Move ${selectedMovableCount} ${selectedMovableCount === 1 ? 'item' : 'items'} to folder`,
                  mediaIds: Array.from(selectedMediaIds),
                  assetIds: selectedOwnedModels.map((m) => m.id),
                  currentFolderId: currentFolderId,
                })
              }}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover"
            >
              <FolderIcon size={13} /> Move to folder…
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedMediaIds(new Set())
                setSelectedModelIds(new Set())
              }}
              className="rounded-md border border-gray-700 px-2.5 py-1.5 text-xs text-gray-300 hover:border-gray-600 hover:text-white"
            >
              Clear selection
            </button>
          </div>
        </div>
      )}

      {uploadStatus && <p role="status" className="mb-4 text-sm text-emerald-300">{uploadStatus}</p>}
      {error && <p role="alert" className="mb-4 text-sm text-red-400">{error}</p>}

      {/* Filter pills + search + view toggle */}
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('library.filterAria')}>
          {FILTER_TABS.map(({ value, labelKey }) => {
            const on = filter === value
            return (
              <button
                key={value}
                type="button"
                aria-pressed={on}
                onClick={() => onFilterChange(value)}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${on ? 'border-accent bg-accent/15 text-accent' : 'border-gray-800 bg-gray-900 text-gray-300 hover:border-gray-700 hover:text-white'}`}
              >
                {t(labelKey)} <span className="ml-1 tabular-nums opacity-70">{counts[value]}</span>
              </button>
            )
          })}
        </div>
        <SearchField value={query} onChange={setQuery} placeholder={t('library.searchMinePlaceholder')} label={t('library.searchMineLabel')} />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {previewProgress ? (
            <div className="flex items-center gap-2 rounded-md border border-blue-800/60 bg-gray-900 px-2.5 py-1.5 text-xs text-blue-200">
              <span>Generating previews ({previewProgress.done}/{previewProgress.total})...</span>
              <button type="button" onClick={() => { cancelPreviewsRef.current = true }} className="text-gray-400 hover:text-white">
                Stop
              </button>
            </div>
          ) : selectedOwnedModels.length > 0 ? (
            <button
              type="button"
              onClick={() => void handleGeneratePreviewsFor(selectedOwnedModels)}
              className="rounded-md border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-600 hover:text-white"
            >
              Regenerate Previews ({selectedOwnedModels.length})
            </button>
          ) : (
            missingPreviewModels.length > 0 && (
              <button
                type="button"
                onClick={() => void handleGeneratePreviewsFor(missingPreviewModels)}
                className="rounded-md border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-600 hover:text-white"
              >
                Generate Previews ({missingPreviewModels.length})
              </button>
            )
          )}
          {selectableVisibleModelIds.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (selectedModelIds.size === selectableVisibleModelIds.length && selectableVisibleModelIds.every((id) => selectedModelIds.has(id))) {
                  setSelectedModelIds(new Set())
                } else {
                  setSelectedModelIds(new Set(selectableVisibleModelIds))
                }
              }}
              className="rounded-md border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-600 hover:text-white"
            >
              {selectedModelIds.size > 0 && selectableVisibleModelIds.every((id) => selectedModelIds.has(id))
                ? 'Deselect Models'
                : `Select Models (${selectableVisibleModelIds.length})`}
            </button>
          )}
          {!loading && <span className="text-sm text-gray-400">{shown.length === 1 ? t('library.itemOne') : t('library.itemMany', { count: shown.length })}</span>}
          <ViewToggle value={view} onChange={chooseView} options={[['grid', GridIcon, t('library.viewGrid')], ['list', ListIcon, t('library.viewList')]]} />
        </div>
      </div>

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[240px_minmax(0,1fr)]">
        <FolderSidebar
          folders={folders}
          scope={folderScope}
          totalItemCount={allItems.length}
          rootItemCount={directCounts.get(null) ?? 0}
          recursiveCounts={recursiveCounts}
          onSelectScope={(next) => setFolderScope(next)}
          onCreateFolder={(parentId) => {
            setFolderModalError(null)
            setFolderDialog({ mode: 'create', parentId })
          }}
          onRenameFolder={(folder) => {
            setFolderModalError(null)
            setFolderDialog({ mode: 'rename', folder })
          }}
          onMoveFolder={(folder) => {
            setFolderModalError(null)
            setMoveDialog({
              title: `Move folder "${folder.name}"`,
              movingFolder: folder,
              currentFolderId: folder.parentId,
            })
          }}
          onDeleteFolder={(folder) => void handleDeleteFolder(folder)}
          onDropPayload={(targetId, payload) => void handleDropOnFolder(targetId, payload)}
        />

        <div className="min-w-0">
          {folderScope.mode === 'folder' && (
            <FolderBreadcrumbBar
              folders={folders}
              currentFolderId={folderScope.folderId}
              onNavigate={(fid) => setFolderScope({ mode: 'folder', folderId: fid })}
              onCreateSubfolder={() => {
                setFolderModalError(null)
                setFolderDialog({ mode: 'create', parentId: folderScope.folderId })
              }}
              onDropPayload={(targetId, payload) => void handleDropOnFolder(targetId, payload)}
            />
          )}

          {loading ? (
            <Skeleton rows={4} className="h-24" />
          ) : shown.length === 0 && visibleSubfolders.length === 0 ? (
            q ? (
              <div className="py-12 text-center">
                <p className="text-gray-500">{t('library.noSearchMatch', { query })}</p>
                {folderScope.mode === 'folder' && folderScope.folderId !== null && (
                  <button
                    type="button"
                    onClick={() => setFolderScope({ mode: 'all' })}
                    className="mt-3 rounded-md border border-gray-700 px-3 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-600 hover:text-white"
                  >
                    Search across all folders
                  </button>
                )}
              </div>
            ) : folderScope.mode === 'folder' && folderScope.folderId !== null ? (
              <EmptyState
                icon={<FolderIcon size={40} />}
                title="This folder is empty"
                body="Upload files directly into this folder, create a subfolder, or drag items from another folder here."
                action={
                  <div className="flex flex-wrap justify-center gap-2">
                    <PrimaryButton onClick={() => fileInputRef.current?.click()} disabled={uploading}>
                      <PlusIcon size={16} /> Upload here
                    </PrimaryButton>
                    <button
                      type="button"
                      onClick={() => {
                        setFolderModalError(null)
                        setFolderDialog({ mode: 'create', parentId: folderScope.folderId })
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border border-gray-700 px-3.5 py-2 text-sm text-gray-200 hover:border-gray-600 hover:text-white"
                    >
                      <FolderPlusIcon size={15} /> New subfolder
                    </button>
                  </div>
                }
              />
            ) : filter === 'saved' ? (
              <EmptyState
                icon={<LayersIcon size={40} />}
                title={t('library.emptySavedTitle')}
                body={t('library.emptySavedBody')}
                action={<PrimaryButton onClick={onBrowseCatalog}>{t('library.browseCatalog')}</PrimaryButton>}
              />
            ) : filter === 'studio' ? (
              <EmptyState
                icon={<CubeIcon size={40} />}
                title={t('library.emptyStudioTitle')}
                body={t('library.emptyStudioBody')}
                action={<Link href="/studio" className="clip-corner inline-flex items-center gap-1.5 bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover">{t('library.openStudio')}</Link>}
              />
            ) : (
              <EmptyState
                icon={<MediaIcon size={40} />}
                title={t('library.emptyAllTitle')}
                body={t('library.emptyAllBody')}
                action={
                  <div className="flex flex-wrap justify-center gap-2">
                    <PrimaryButton onClick={() => fileInputRef.current?.click()} disabled={uploading}><PlusIcon size={16} /> {t('library.uploadFiles')}</PrimaryButton>
                    <button
                      type="button"
                      onClick={() => setShowAiGenerate(true)}
                      className="inline-flex items-center gap-1.5 rounded-md border border-accent/40 bg-accent/10 px-4 py-2 text-sm font-medium text-accent hover:bg-accent/20"
                    >
                      <SparkleIcon size={15} /> {t('aiMedia.openBtn')}
                    </button>
                    <button type="button" onClick={onBrowseCatalog} className="rounded-md border border-gray-700 px-4 py-2 text-sm text-gray-200 hover:border-gray-600">
                      {t('library.browseCatalog')}
                    </button>
                  </div>
                }
              />
            )
          ) : view === 'grid' ? (
            <div className="space-y-5">
              {visibleSubfolders.length > 0 && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {visibleSubfolders.map((folder) => (
                    <FolderCard
                      key={folder.id}
                      folder={folder}
                      itemCount={recursiveCounts.get(folder.id) ?? 0}
                      subfolderCount={directSubfolders(folders, folder.id).length}
                      onOpen={() => setFolderScope({ mode: 'folder', folderId: folder.id })}
                      onCreateSubfolder={() => {
                        setFolderModalError(null)
                        setFolderDialog({ mode: 'create', parentId: folder.id })
                      }}
                      onRename={() => {
                        setFolderModalError(null)
                        setFolderDialog({ mode: 'rename', folder })
                      }}
                      onMove={() => {
                        setFolderModalError(null)
                        setMoveDialog({
                          title: `Move folder "${folder.name}"`,
                          movingFolder: folder,
                          currentFolderId: folder.parentId,
                        })
                      }}
                      onDelete={() => void handleDeleteFolder(folder)}
                      onDropPayload={(payload) => void handleDropOnFolder(folder.id, payload)}
                    />
                  ))}
                </div>
              )}
              {shown.length > 0 && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {shown.map((item) => {
                    const normalizedFid = normalizeFolder(item.folderId)
                    const folderBadge = showFolderBadges && normalizedFid ? folderPathLabel(folders, normalizedFid) : ''
                    return item.kind === 'media' ? (
                      <MediaCard
                        key={item.id}
                        asset={item.media}
                        selected={selectedMediaIds.has(item.media.id)}
                        folderBadge={folderBadge}
                        onOpenFolder={normalizedFid ? () => setFolderScope({ mode: 'folder', folderId: normalizedFid }) : undefined}
                        onToggleSelect={() => toggleMediaSelect(item.media.id)}
                        onMove={() => {
                          setFolderModalError(null)
                          setMoveDialog({
                            title: `Move "${item.media.filename}"`,
                            mediaIds: [item.media.id],
                            currentFolderId: normalizedFid,
                          })
                        }}
                        dragPayload={() => buildDragPayloadForMedia(item.media.id)}
                        onDelete={() => handleDeleteMedia(item.media.id)}
                        onCaptions={(c) => setCaptions(item.media.id, c)}
                        onEdit={
                          mediaKind(item.media) === 'image'
                            ? () => setEditingImage(item.media)
                            : mediaKind(item.media) === 'video'
                              ? () => setEditingVideo(item.media)
                              : undefined
                        }
                      />
                    ) : (
                      <ModelCard
                        key={item.id}
                        asset={item.model}
                        savedOnly={item.savedOnly}
                        selected={selectedModelIds.has(item.model.id)}
                        selectionMode={selectedModelIds.size > 0}
                        folderBadge={folderBadge}
                        onOpenFolder={normalizedFid ? () => setFolderScope({ mode: 'folder', folderId: normalizedFid }) : undefined}
                        onMove={
                          !item.savedOnly && !(item.model.purchased && !item.model.mine)
                            ? () => {
                                setFolderModalError(null)
                                setMoveDialog({
                                  title: `Move "${item.model.name}"`,
                                  assetIds: [item.model.id],
                                  currentFolderId: normalizedFid,
                                })
                              }
                            : undefined
                        }
                        dragPayload={
                          !item.savedOnly && !(item.model.purchased && !item.model.mine)
                            ? () => buildDragPayloadForModel(item.model.id)
                            : undefined
                        }
                        onToggleSelect={() => toggleModelSelect(item.model.id)}
                        onUnsave={() => onToggleSave(item.model.id)}
                        onDelete={() => handleDeleteModel(item.model.id)}
                      />
                    )
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-lg border border-gray-800 bg-gray-900">
              {visibleSubfolders.map((folder, idx) => (
                <FolderRow
                  key={folder.id}
                  folder={folder}
                  first={idx === 0}
                  itemCount={recursiveCounts.get(folder.id) ?? 0}
                  subfolderCount={directSubfolders(folders, folder.id).length}
                  onOpen={() => setFolderScope({ mode: 'folder', folderId: folder.id })}
                  onCreateSubfolder={() => {
                    setFolderModalError(null)
                    setFolderDialog({ mode: 'create', parentId: folder.id })
                  }}
                  onRename={() => {
                    setFolderModalError(null)
                    setFolderDialog({ mode: 'rename', folder })
                  }}
                  onMove={() => {
                    setFolderModalError(null)
                    setMoveDialog({
                      title: `Move folder "${folder.name}"`,
                      movingFolder: folder,
                      currentFolderId: folder.parentId,
                    })
                  }}
                  onDelete={() => void handleDeleteFolder(folder)}
                  onDropPayload={(payload) => void handleDropOnFolder(folder.id, payload)}
                />
              ))}
              {shown.map((item, i) => {
                const isFirst = visibleSubfolders.length === 0 && i === 0
                const normalizedFid = normalizeFolder(item.folderId)
                const folderBadge = showFolderBadges && normalizedFid ? folderPathLabel(folders, normalizedFid) : ''
                return item.kind === 'media' ? (
                  <MediaRow
                    key={item.id}
                    asset={item.media}
                    first={isFirst}
                    selected={selectedMediaIds.has(item.media.id)}
                    folderBadge={folderBadge}
                    onOpenFolder={normalizedFid ? () => setFolderScope({ mode: 'folder', folderId: normalizedFid }) : undefined}
                    onToggleSelect={() => toggleMediaSelect(item.media.id)}
                    onMove={() => {
                      setFolderModalError(null)
                      setMoveDialog({
                        title: `Move "${item.media.filename}"`,
                        mediaIds: [item.media.id],
                        currentFolderId: normalizedFid,
                      })
                    }}
                    dragPayload={() => buildDragPayloadForMedia(item.media.id)}
                    onDelete={() => handleDeleteMedia(item.media.id)}
                    onCaptions={(c) => setCaptions(item.media.id, c)}
                    onEdit={
                      mediaKind(item.media) === 'image'
                        ? () => setEditingImage(item.media)
                        : mediaKind(item.media) === 'video'
                          ? () => setEditingVideo(item.media)
                          : undefined
                    }
                  />
                ) : (
                  <ModelRow
                    key={item.id}
                    asset={item.model}
                    first={isFirst}
                    savedOnly={item.savedOnly}
                    selected={selectedModelIds.has(item.model.id)}
                    folderBadge={folderBadge}
                    onOpenFolder={normalizedFid ? () => setFolderScope({ mode: 'folder', folderId: normalizedFid }) : undefined}
                    onMove={
                      !item.savedOnly && !(item.model.purchased && !item.model.mine)
                        ? () => {
                            setFolderModalError(null)
                            setMoveDialog({
                              title: `Move "${item.model.name}"`,
                              assetIds: [item.model.id],
                              currentFolderId: normalizedFid,
                            })
                          }
                        : undefined
                    }
                    dragPayload={
                      !item.savedOnly && !(item.model.purchased && !item.model.mine)
                        ? () => buildDragPayloadForModel(item.model.id)
                        : undefined
                    }
                    onToggleSelect={() => toggleModelSelect(item.model.id)}
                    onUnsave={() => onToggleSave(item.model.id)}
                    onDelete={() => handleDeleteModel(item.model.id)}
                  />
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function MediaCard({
  asset,
  selected,
  folderBadge,
  onOpenFolder,
  onToggleSelect,
  onMove,
  dragPayload,
  onDelete,
  onCaptions,
  onEdit,
}: {
  asset: any
  selected: boolean
  folderBadge?: string
  onOpenFolder?: () => void
  onToggleSelect: () => void
  onMove: () => void
  dragPayload: () => LibraryDragPayload
  onDelete: () => void
  onCaptions: (c: any[]) => void
  onEdit?: () => void
}) {
  const { t } = useI18n()
  const [copied, copy] = useCopyUrl(asset.publicUrl)
  const [armed, del] = useArmed(onDelete)
  const [captionsOpen, setCaptionsOpen] = useState(false)
  const kind = mediaKind(asset)
  const video = kind === 'video'
  const length = formatDuration(asset.metadata?.duration)
  const details = [formatBytes(asset.sizeBytes), length].filter(Boolean).join(' · ')
  const isAi = asset.metadata?.aiGenerated === true
  const aiModel = typeof asset.metadata?.model === 'string' ? asset.metadata.model : ''
  const aiPrompt = typeof asset.metadata?.prompt === 'string' ? asset.metadata.prompt : ''
  return (
    <article
      draggable
      onDragStart={(e) => setLibraryDragData(e, dragPayload())}
      className={`corner-notch group relative flex flex-col overflow-hidden rounded-lg border bg-gray-900 transition-all ${
        selected ? 'border-accent ring-2 ring-accent/40' : 'border-gray-800 hover:border-gray-700'
      }`}
    >
      <button
        type="button"
        aria-label={selected ? `Deselect ${asset.filename}` : `Select ${asset.filename}`}
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onToggleSelect()
        }}
        className={`absolute right-3 top-3 z-10 flex h-5 w-5 items-center justify-center rounded border text-xs font-bold transition-colors ${
          selected
            ? 'border-accent bg-accent text-accent-ink'
            : 'border-gray-500 bg-gray-950/80 text-transparent opacity-80 group-hover:opacity-100 hover:border-gray-300'
        }`}
      >
        &#10003;
      </button>
      <div className="relative flex h-44 w-full items-center justify-center bg-gray-800/60">
        {kind === 'image' && asset.publicUrl ? (
          <img src={asset.publicUrl} alt={asset.metadata?.altText || ''} className="h-full w-full object-cover" />
        ) : kind === 'audio' && asset.publicUrl ? (
          <div className="flex w-full flex-col items-center gap-3 px-4 text-gray-400">
            <span className="text-3xl leading-none text-accent/80" aria-hidden="true">♪</span>
            <audio controls preload="none" src={asset.publicUrl} className="h-8 w-full" />
          </div>
        ) : (
          <div className="flex flex-col items-center text-gray-500">
            {isGlbAsset(asset) ? <CubeIcon size={40} strokeWidth={1.2} /> : <MediaIcon size={40} strokeWidth={1.2} />}
            <span className="mt-2 text-xs uppercase tracking-wider text-gray-400">{typeBadge(asset)}</span>
          </div>
        )}
        <span className="absolute left-3 top-3 rounded border border-gray-600 bg-gray-950/75 px-2 py-0.5 font-mono text-[11px] text-gray-200">{typeBadge(asset)}</span>
        {isAi && (
          <span
            title={aiPrompt ? `${t('aiMedia.provenanceTitle', { model: aiModel || 'AI' })}\n${aiPrompt}` : t('aiMedia.provenanceTitle', { model: aiModel || 'AI' })}
            className="absolute right-10 top-3 inline-flex items-center gap-1 rounded border border-violet-400/50 bg-violet-950/85 px-2 py-0.5 font-mono text-[10px] font-semibold text-violet-200"
          >
            <SparkleIcon size={10} /> {t('aiMedia.badge')}
          </span>
        )}
      </div>
      <div className="flex-1 p-3.5">
        <p className="truncate text-sm font-semibold text-white" title={asset.filename}>{asset.filename}</p>
        <p className="mt-0.5 text-xs text-gray-400">{details}</p>
        {folderBadge && onOpenFolder && (
          <button
            type="button"
            onClick={onOpenFolder}
            className="mt-1 inline-flex max-w-full items-center gap-1 rounded bg-gray-800/80 px-1.5 py-0.5 text-[11px] text-gray-300 hover:bg-gray-800 hover:text-accent"
            title={folderBadge}
          >
            <FolderIcon size={11} className="shrink-0" /> <span className="truncate">{folderBadge}</span>
          </button>
        )}
        {isAi && aiModel && (
          <p className="mt-1 truncate text-[11px] text-violet-300/90" title={aiPrompt || aiModel}>
            {t('aiMedia.provenanceLine', { model: aiModel })}
          </p>
        )}
        {video && (
          <button type="button" onClick={() => setCaptionsOpen((o) => !o)} aria-expanded={captionsOpen}
            className="mt-2 text-xs text-blue-300 underline underline-offset-2">
            {(asset.captions ?? []).length ? t('library.captionsCount', { count: asset.captions.length }) : t('library.captions')}
          </button>
        )}
      </div>
      {video && captionsOpen && <CaptionsPanel assetId={asset.id} filename={asset.filename} tracks={asset.captions ?? []} onChange={onCaptions} />}
      <footer className="flex items-center gap-1.5 border-t border-gray-800 p-2.5">
        <button type="button" onClick={copy} disabled={!asset.publicUrl}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-gray-800/70 px-2 py-1.5 text-xs text-gray-200 hover:bg-gray-800 disabled:opacity-50">
          {copied ? <CheckIcon size={14} className="text-blue-300" /> : <CopyIcon size={14} />} {copied ? t('library.copied') : t('library.copyUrl')}
        </button>
        <button type="button" onClick={onMove} title="Move to folder"
          className="flex items-center gap-1 rounded-md border border-gray-700 px-2 py-1.5 text-xs text-gray-200 hover:border-gray-500">
          <FolderIcon size={13} />
        </button>
        {onEdit && (
          <button type="button" onClick={onEdit} className="flex items-center gap-1 rounded-md border border-gray-700 px-2 py-1.5 text-xs text-gray-200 hover:border-gray-500">
            <PencilIcon size={13} /> {t('aiMedia.editBtn')}
          </button>
        )}
        <button type="button" onClick={del} className="flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-red-400 hover:bg-red-500/10">
          <TrashIcon size={14} /> {armed ? t('library.confirm') : t('library.delete')}
        </button>
      </footer>
    </article>
  )
}

function MediaRow({
  asset,
  first,
  selected,
  folderBadge,
  onOpenFolder,
  onToggleSelect,
  onMove,
  dragPayload,
  onDelete,
  onCaptions,
  onEdit,
}: {
  asset: any
  first: boolean
  selected: boolean
  folderBadge?: string
  onOpenFolder?: () => void
  onToggleSelect: () => void
  onMove: () => void
  dragPayload: () => LibraryDragPayload
  onDelete: () => void
  onCaptions: (c: any[]) => void
  onEdit?: () => void
}) {
  const { t } = useI18n()
  const [copied, copy] = useCopyUrl(asset.publicUrl)
  const [captionsOpen, setCaptionsOpen] = useState(false)
  const kind = mediaKind(asset)
  const video = kind === 'video'
  const length = formatDuration(asset.metadata?.duration)
  const isAi = asset.metadata?.aiGenerated === true
  const aiModel = typeof asset.metadata?.model === 'string' ? asset.metadata.model : ''
  const aiPrompt = typeof asset.metadata?.prompt === 'string' ? asset.metadata.prompt : ''
  return (
    <div
      draggable
      onDragStart={(e) => setLibraryDragData(e, dragPayload())}
      className={`${first ? '' : 'border-t border-gray-800'} ${selected ? 'bg-accent/10' : ''}`}
    >
      <div className="flex items-center gap-4 px-4 py-3">
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggleSelect}
          aria-label={selected ? `Deselect ${asset.filename}` : `Select ${asset.filename}`}
          className="h-4 w-4 shrink-0 accent-blue-500"
        />
        <div className="flex h-12 w-16 shrink-0 items-center justify-center overflow-hidden rounded bg-gray-800/60 text-gray-500">
          {kind === 'image' && asset.publicUrl ? (
            <img src={asset.publicUrl} alt={asset.metadata?.altText || ''} className="h-full w-full object-cover" />
          ) : kind === 'audio' ? (
            <span className="text-lg text-accent/80" aria-hidden="true">♪</span>
          ) : (
            <MediaIcon size={20} />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2">
            <span className="truncate font-medium text-white" title={asset.filename}>{asset.filename}</span>
            {folderBadge && onOpenFolder && (
              <button
                type="button"
                onClick={onOpenFolder}
                className="inline-flex max-w-[160px] items-center gap-1 rounded bg-gray-800 px-1.5 py-0.5 text-[11px] text-gray-300 hover:text-accent"
                title={folderBadge}
              >
                <FolderIcon size={11} className="shrink-0" /> <span className="truncate">{folderBadge}</span>
              </button>
            )}
            {isAi && (
              <span title={aiPrompt || aiModel}>
                <Badge tone="violet">{t('aiMedia.badge')}</Badge>
              </span>
            )}
          </p>
          <p className="truncate text-xs text-gray-500">
            {[formatBytes(asset.sizeBytes), asset.contentType, length, isAi && aiModel ? t('aiMedia.provenanceLine', { model: aiModel }) : null].filter(Boolean).join(' · ')}
          </p>
        </div>
        {kind === 'audio' && asset.publicUrl && (
          <audio controls preload="none" src={asset.publicUrl} className="hidden h-8 w-44 shrink-0 md:block" />
        )}
        <span className="hidden rounded border border-gray-700 px-2 py-0.5 font-mono text-xs text-gray-300 sm:inline">{typeBadge(asset)}</span>
        <RowMenu label={t('library.actionsFor', { name: asset.filename })} items={[
          { label: copied ? t('library.copied') : t('library.copyUrl'), onSelect: copy },
          { label: 'Move to folder…', onSelect: onMove },
          ...(onEdit ? [{ label: t('aiMedia.editBtn'), onSelect: onEdit }] : []),
          ...(video ? [{ label: captionsOpen ? t('library.hideCaptions') : t('library.captions'), onSelect: () => setCaptionsOpen((o) => !o) }] : []),
          { label: t('library.deleteFile'), onSelect: onDelete, danger: true, confirm: t('library.clickAgainToDelete') },
        ]} />
      </div>
      {video && captionsOpen && <CaptionsPanel assetId={asset.id} filename={asset.filename} tracks={asset.captions ?? []} onChange={onCaptions} />}
    </div>
  )
}

function ModelCard({
  asset,
  savedOnly,
  selected,
  selectionMode,
  folderBadge,
  onOpenFolder,
  onMove,
  dragPayload,
  onToggleSelect,
  onUnsave,
  onDelete,
}: {
  asset: any
  savedOnly?: boolean
  selected: boolean
  selectionMode: boolean
  folderBadge?: string
  onOpenFolder?: () => void
  onMove?: () => void
  dragPayload?: () => LibraryDragPayload
  onToggleSelect: () => void
  onUnsave: () => void
  onDelete: () => void
}) {
  const { t } = useI18n()
  const href = libraryHref({ id: asset.id, tab: savedOnly ? 'catalog' : 'mine' })
  const [armed, del] = useArmed(onDelete)
  const license = licenseLabel(asset.license)
  const canSelect = asset.canUse !== false
  return (
    <article
      draggable={Boolean(dragPayload)}
      onDragStart={dragPayload ? (e) => setLibraryDragData(e, dragPayload()) : undefined}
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
            onToggleSelect()
          }}
          className={`absolute right-3 top-3 z-10 flex h-5 w-5 items-center justify-center rounded border text-xs font-bold transition-colors ${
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
          if (selectionMode && canSelect) {
            e.preventDefault()
            onToggleSelect()
          }
        }}
        className="relative flex h-44 w-full items-center justify-center bg-gray-800/60"
      >
        {asset.thumbnailUrl ? (
          <img src={asset.thumbnailUrl} alt={asset.name} className="h-full w-full object-cover" />
        ) : (
          <div className="flex flex-col items-center text-gray-500">
            <CubeIcon size={40} strokeWidth={1.2} />
            <span className="mt-2 text-xs uppercase tracking-wider text-gray-400">GLB</span>
          </div>
        )}
        <span className="absolute left-3 top-3 rounded border border-gray-600 bg-gray-950/75 px-2 py-0.5 font-mono text-[11px] text-gray-200">3D</span>
      </Link>
      <div className="flex-1 p-3.5">
        <div className="flex items-start justify-between gap-2">
          <Link href={href} className="truncate text-sm font-semibold text-white hover:text-blue-300" title={asset.name}>{asset.name}</Link>
          {savedOnly ? (
            <Badge tone="info">{t('library.saved')}</Badge>
          ) : asset.purchased && !asset.mine ? (
            <Badge tone="success">{t('marketplace.ownedBadge')}</Badge>
          ) : (
            <Badge tone={asset.isPublic ? 'neutral' : 'violet'}>{asset.isPublic ? t('library.public') : t('library.private')}</Badge>
          )}
        </div>
        <p className="mt-1 text-xs text-gray-400">
          {[asset.fileSizeBytes ? formatBytes(asset.fileSizeBytes) : null, asset.triangleCount != null ? t('library.tris', { count: formatTriangles(asset.triangleCount) }) : null, license].filter(Boolean).join(' · ')}
        </p>
        {folderBadge && onOpenFolder && (
          <button
            type="button"
            onClick={onOpenFolder}
            className="mt-1 inline-flex max-w-full items-center gap-1 rounded bg-gray-800/80 px-1.5 py-0.5 text-[11px] text-gray-300 hover:bg-gray-800 hover:text-accent"
            title={folderBadge}
          >
            <FolderIcon size={11} className="shrink-0" /> <span className="truncate">{folderBadge}</span>
          </button>
        )}
        {asset.pack && <p className="mt-0.5 truncate text-xs text-gray-500">{creditLine(asset)}</p>}
      </div>
      <footer className="flex items-center gap-1.5 border-t border-gray-800 p-2.5">
        <Link href={href} className="flex flex-1 items-center justify-center rounded-md bg-gray-800/70 px-2.5 py-1.5 text-xs text-gray-200 hover:bg-gray-800">
          {t('library.openAndAddToSpace')}
        </Link>
        {onMove && (
          <button type="button" onClick={onMove} title="Move to folder"
            className="flex items-center gap-1 rounded-md border border-gray-700 px-2 py-1.5 text-xs text-gray-200 hover:border-gray-500">
            <FolderIcon size={13} />
          </button>
        )}
        {savedOnly ? (
          <button type="button" onClick={onUnsave} className="rounded-md px-2.5 py-1.5 text-xs text-gray-400 hover:bg-white/[0.05] hover:text-white">
            {t('library.unsave')}
          </button>
        ) : asset.purchased && !asset.mine ? null : (
          <button type="button" onClick={del} className="flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs text-red-400 hover:bg-red-500/10">
            <TrashIcon size={14} /> {armed ? t('library.confirm') : t('library.delete')}
          </button>
        )}
      </footer>
    </article>
  )
}

function ModelRow({
  asset,
  first,
  savedOnly,
  selected,
  folderBadge,
  onOpenFolder,
  onMove,
  dragPayload,
  onToggleSelect,
  onUnsave,
  onDelete,
}: {
  asset: any
  first: boolean
  savedOnly?: boolean
  selected: boolean
  folderBadge?: string
  onOpenFolder?: () => void
  onMove?: () => void
  dragPayload?: () => LibraryDragPayload
  onToggleSelect: () => void
  onUnsave: () => void
  onDelete: () => void
}) {
  const { t } = useI18n()
  const href = libraryHref({ id: asset.id, tab: savedOnly ? 'catalog' : 'mine' })
  const canSelect = asset.canUse !== false
  return (
    <div
      draggable={Boolean(dragPayload)}
      onDragStart={dragPayload ? (e) => setLibraryDragData(e, dragPayload()) : undefined}
      className={`flex items-center gap-4 px-4 py-3 ${first ? '' : 'border-t border-gray-800'} ${selected ? 'bg-blue-950/20' : ''}`}
    >
      {canSelect && (
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggleSelect}
          aria-label={selected ? `Deselect ${asset.name}` : `Select ${asset.name}`}
          className="h-4 w-4 shrink-0 accent-blue-500"
        />
      )}
      <Link href={href} tabIndex={-1} aria-hidden="true" className="flex h-12 w-16 shrink-0 items-center justify-center overflow-hidden rounded bg-gray-800/60 text-gray-500">
        {asset.thumbnailUrl ? <img src={asset.thumbnailUrl} alt="" className="h-full w-full object-cover" /> : <CubeIcon size={20} />}
      </Link>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2">
          <Link href={href} className="truncate font-medium text-white hover:text-blue-300">{asset.name}</Link>
          {folderBadge && onOpenFolder && (
            <button
              type="button"
              onClick={onOpenFolder}
              className="inline-flex max-w-[160px] items-center gap-1 rounded bg-gray-800 px-1.5 py-0.5 text-[11px] text-gray-300 hover:text-accent"
              title={folderBadge}
            >
              <FolderIcon size={11} className="shrink-0" /> <span className="truncate">{folderBadge}</span>
            </button>
          )}
          {savedOnly ? (
            <Badge tone="info">{t('library.saved')}</Badge>
          ) : asset.purchased && !asset.mine ? (
            <Badge tone="success">{t('marketplace.ownedBadge')}</Badge>
          ) : (
            <Badge tone={asset.isPublic ? 'neutral' : 'violet'}>{asset.isPublic ? t('library.public') : t('library.private')}</Badge>
          )}
        </p>
        <p className="truncate text-xs text-gray-500">
          {[asset.fileSizeBytes ? formatBytes(asset.fileSizeBytes) : null, asset.triangleCount != null ? t('library.tris', { count: formatTriangles(asset.triangleCount) }) : null, asset.pack ? creditLine(asset) : null].filter(Boolean).join(' · ')}
        </p>
      </div>
      <RowMenu label={t('library.actionsFor', { name: asset.name })} items={[
        { label: t('library.openDetails'), onSelect: () => { window.location.assign(href) } },
        ...(onMove ? [{ label: 'Move to folder…', onSelect: onMove }] : []),
        ...(savedOnly
          ? [{ label: t('library.removeFromSaved'), onSelect: onUnsave }]
          : asset.purchased && !asset.mine
            ? []
            : [{ label: t('library.deleteModel'), onSelect: onDelete, danger: true, confirm: t('library.clickAgainToDelete') }]),
      ]} />
    </div>
  )
}
