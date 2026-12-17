'use client'
import { useEffect, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { shareLicense } from '@virvixr/shared'
import { fileToBase64, useApi } from '@/lib/api'
import {
  DEFAULT_THUMBNAIL_YAW_DEG,
  normalizePreviewYawDeg,
  renderGlbPreviewFromArrayBuffer,
  renderGlbPreviewFromFile,
} from '@/lib/glb-thumbnail'
import { uploadWithRateLimitRetry } from '@/lib/upload-queue'
import { useAuth } from '@/lib/auth'
import { creditLine, licenseLabel } from '@/lib/catalog'
import { assetBudgetBadge, evaluateAssetBudgets } from '@/lib/asset-budgets'
import { isLargePreviewModel, isPreviewableModelUrl } from '@/lib/asset-preview'
import { formatBytes } from '@/lib/format'

const Asset3DPreview = dynamic(() => import('./Asset3DPreview'), { ssr: false })
import { canManage, canReport, sharedNote } from '@/lib/asset-sharing'
import { formatTriangles, libraryHref, type LibraryTab } from '@/lib/library'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { Badge, ConfirmAction, PageHeader, Skeleton } from '@/components/ui'
import { TakedownNotice } from '@/components/TakedownNotice'
import { ReportDialog, ShareDialog } from '@/app/(dashboard)/assets/ShareDialogs'
import { AssetReviewsSection } from './AssetReviewsSection'

const BUDGET_SHORT_KEYS: Record<string, MessageKey> = {
  mobile: 'catalog.budgetShortMobile',
  parcel1: 'catalog.budgetShortParcel1',
  parcel4: 'catalog.budgetShortParcel4',
}

const BUDGET_BADGE_KEYS: Record<string, MessageKey> = {
  Lightweight: 'catalog.budgetBadgeLightweight',
  '1-Parcel Ready': 'catalog.budgetBadgeParcel1',
  'Multi-Parcel': 'catalog.budgetBadgeMulti',
  Heavy: 'catalog.budgetBadgeHeavy',
}

function VisibilityBadge({ asset }: { asset: any }) {
  const { t } = useI18n()
  return <Badge tone={asset.isPublic ? 'neutral' : 'violet'}>{asset.isPublic ? t('library.public') : t('library.private')}</Badge>
}

/** Detail page for any 3D model (user upload, Design Studio piece, or Catalog/Community pack item). */
export function AssetDetail({
  assetId,
  backTab = 'catalog',
  saved = false,
  onToggleSave,
  onDeleted,
}: {
  assetId: string
  backTab?: LibraryTab
  saved?: boolean
  onToggleSave?: (id: string) => void
  onDeleted: (id: string) => void
}) {
  const { t } = useI18n()
  const api = useApi()
  const { token } = useAuth()
  const [asset, setAsset] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [dialog, setDialog] = useState<'share' | 'report' | null>(null)
  const [unsharing, setUnsharing] = useState(false)
  const [buying, setBuying] = useState(false)
  const [purchasedBanner, setPurchasedBanner] = useState(false)
  const [viewMode, setViewMode] = useState<'thumbnail' | '3d'>('thumbnail')
  const [updatingPreview, setUpdatingPreview] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewAngle, setPreviewAngle] = useState<number>(DEFAULT_THUMBNAIL_YAW_DEG)
  const [replacingGlb, setReplacingGlb] = useState(false)
  const [replaceNotice, setReplaceNotice] = useState<string | null>(null)
  const previewInputRef = useRef<HTMLInputElement>(null)
  const replaceGlbInputRef = useRef<HTMLInputElement>(null)

  const [editName, setEditName] = useState('')
  const [editDescription, setEditDescription] = useState('')
  const [editCategory, setEditCategory] = useState('')
  const [editTags, setEditTags] = useState('')

  useEffect(() => {
    setViewMode('thumbnail')
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('purchased') === '1') {
      setPurchasedBanner(true)
    }
  }, [assetId])

  useEffect(() => {
    if (!token) return
    setLoading(true)
    api.getAsset(assetId)
      .then((data) => { setAsset(data.asset); setLoading(false) })
      .catch(() => setLoading(false))
  }, [token, assetId, api])

  const startEditing = () => {
    if (!asset) return
    setEditName(asset.name)
    setEditDescription(asset.description || '')
    setEditCategory(asset.category || '')
    setEditTags((asset.tags || []).join(', '))
    setEditing(true)
  }

  const handleSave = async () => {
    setSaving(true)
    setError(null)
    try {
      const tags = editTags.split(',').map((t) => t.trim()).filter(Boolean)
      const { asset: updated } = await api.updateAsset(assetId, {
        name: editName,
        description: editDescription || null,
        category: editCategory || null,
        tags: tags.length > 0 ? tags : null,
      })
      setAsset(updated)
      setEditing(false)
    } catch (err: any) {
      setError(t('assetDetail.saveFailed', { message: err.message || t('library.unknownError') }))
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    try {
      await api.deleteAsset(assetId)
      onDeleted(assetId)
    } catch (err: any) {
      setError(t('library.deleteFailed', { message: err.message || t('library.unknownError') }))
    }
  }

  const handleUnshare = async () => {
    setUnsharing(true)
    setError(null)
    try {
      setAsset((await api.unshareAsset(assetId)).asset)
    } catch (err: any) {
      setError(t('assetDetail.unshareFailed', { message: err.message || t('library.unknownError') }))
    } finally {
      setUnsharing(false)
    }
  }

  const handleBuy = async () => {
    setBuying(true)
    setError(null)
    try {
      const res = await api.checkoutMarketplaceAsset(assetId)
      window.location.assign(res.url)
    } catch (err: any) {
      setError(t('marketplace.checkoutErr', { message: err.message || t('library.unknownError') }))
      setBuying(false)
    }
  }

  const copyUrl = () => {
    if (asset?.cdnUrl) {
      navigator.clipboard.writeText(asset.cdnUrl).catch(() => {})
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    }
  }

  const handleAutoGeneratePreview = async (angleOverride?: number) => {
    if (!asset) return
    const yawDeg = normalizePreviewYawDeg(angleOverride ?? previewAngle)
    setUpdatingPreview(true)
    setPreviewError(null)
    try {
      const buffer = await api.fetchAssetFileBuffer(asset.id)
      const rendered = await renderGlbPreviewFromArrayBuffer(buffer, { yawDeg })
      if (!rendered) throw new Error('Could not render 3D preview in this browser.')
      const { asset: updated } = await uploadWithRateLimitRetry(() =>
        api.updateAssetThumbnail(asset.id, {
          thumbnailData: rendered.thumbnailData,
          thumbnailContentType: rendered.thumbnailContentType,
        }),
      )
      setAsset((prev: any) => (prev ? { ...prev, ...updated } : updated))
      setViewMode('thumbnail')
    } catch (err: any) {
      setPreviewError(err?.message || 'Failed to generate preview.')
    } finally {
      setUpdatingPreview(false)
    }
  }

  const handleCapture3DPreview = async (img: { thumbnailData: string; thumbnailContentType: string }) => {
    if (!asset) return
    setUpdatingPreview(true)
    setPreviewError(null)
    try {
      const { asset: updated } = await uploadWithRateLimitRetry(() =>
        api.updateAssetThumbnail(asset.id, img),
      )
      setAsset((prev: any) => (prev ? { ...prev, ...updated } : updated))
      setViewMode('thumbnail')
    } catch (err: any) {
      setPreviewError(err?.message || 'Failed to save preview.')
    } finally {
      setUpdatingPreview(false)
    }
  }

  const handleReplaceGlb = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || !asset) return
    setReplacingGlb(true)
    setError(null)
    setReplaceNotice(null)
    try {
      const [fileData, rendered] = await Promise.all([
        fileToBase64(file),
        renderGlbPreviewFromFile(file, { yawDeg: previewAngle }),
      ])
      const res = await uploadWithRateLimitRetry(() =>
        api.replaceAssetFile(asset.id, {
          fileData,
          contentType: 'model/gltf-binary',
          filename: file.name,
          triangleCount: rendered?.triangleCount,
          textureCount: rendered?.textureCount,
          materialCount: rendered?.materialCount,
          dimensions: rendered?.dimensions,
          thumbnailData: rendered?.thumbnailData,
          thumbnailContentType: rendered?.thumbnailContentType,
        }),
      )
      setAsset((prev: any) => (prev ? { ...prev, ...res.asset } : res.asset))
      setReplaceNotice(
        res.updatedElements > 0
          ? t('assetDetail.replaceGlbSuccessPropagated', {
              elements: String(res.updatedElements),
              scenes: String(res.updatedScenes),
            })
          : t('assetDetail.replaceGlbSuccess'),
      )
    } catch (err: any) {
      setError(t('assetDetail.replaceGlbFailed', { message: err?.message || t('library.unknownError') }))
    } finally {
      setReplacingGlb(false)
      if (replaceGlbInputRef.current) replaceGlbInputRef.current.value = ''
    }
  }

  const handleUploadCustomPreview = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || !asset) return
    setUpdatingPreview(true)
    setPreviewError(null)
    try {
      const thumbnailData = await fileToBase64(file)
      const { asset: updated } = await uploadWithRateLimitRetry(() =>
        api.updateAssetThumbnail(asset.id, {
          thumbnailData,
          thumbnailContentType: file.type || 'image/png',
        }),
      )
      setAsset((prev: any) => (prev ? { ...prev, ...updated } : updated))
      setViewMode('thumbnail')
    } catch (err: any) {
      setPreviewError(err?.message || 'Failed to upload preview image.')
    } finally {
      setUpdatingPreview(false)
      if (previewInputRef.current) previewInputRef.current.value = ''
    }
  }

  if (loading) return <Skeleton />
  if (!asset) return <p className="text-gray-500">{t('assetDetail.notFound')}</p>

  const raw = asset.dimensions as { width?: number; height?: number; depth?: number; x?: number; y?: number; z?: number } | null
  const dims = raw ? { width: raw.width ?? raw.x, height: raw.height ?? raw.y, depth: raw.depth ?? raw.z } : null
  const backLabel = backTab === 'catalog' ? t('assetDetail.backCatalog') : t('assetDetail.backMine')

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        crumbs={[t('library.crumbWorkspace'), { label: t('library.title'), href: '/library' }, { label: backLabel, href: libraryHref({ tab: backTab }) }, asset.name]}
        title={asset.name}
        subtitle={asset.description || undefined}
        actions={!editing && (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {typeof asset.priceCents === 'number' && asset.priceCents > 0 && (
              <Badge tone={asset.purchased || asset.mine ? 'success' : 'info'}>
                {asset.purchased
                  ? t('marketplace.ownedBadge')
                  : `$${(asset.priceCents / 100).toFixed(2)}`}
              </Badge>
            )}
            {typeof asset.priceCents === 'number' && asset.priceCents > 0 && asset.canUse === false && !asset.mine ? (
              <button
                type="button"
                onClick={handleBuy}
                disabled={buying}
                className="rounded-md bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {buying
                  ? t('marketplace.buying')
                  : t('marketplace.buyBtn', { price: `$${(asset.priceCents / 100).toFixed(2)}` })}
              </button>
            ) : onToggleSave && !asset.mine ? (
              <button
                type="button"
                onClick={() => onToggleSave(asset.id)}
                className={`rounded-md border px-3 py-1.5 text-xs transition-colors ${saved ? 'border-accent/50 bg-accent/15 text-accent' : 'border-gray-700 bg-gray-900 text-gray-200 hover:border-gray-600'}`}
              >
                {saved ? t('assetDetail.savedInLibrary') : t('assetDetail.saveToLibrary')}
              </button>
            ) : null}
            {canManage(asset) ? (
              <>
                {!asset.pack && (
                  <label
                    className={`cursor-pointer rounded-md border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-100 hover:bg-gray-700 ${
                      replacingGlb ? 'pointer-events-none opacity-50' : ''
                    }`}
                  >
                    {replacingGlb ? t('assetDetail.replacingGlb') : t('assetDetail.replaceGlb')}
                    <input
                      ref={replaceGlbInputRef}
                      type="file"
                      accept=".glb,model/gltf-binary"
                      aria-label={t('assetDetail.replaceGlbInputAria')}
                      onChange={handleReplaceGlb}
                      className="hidden"
                    />
                  </label>
                )}
                <button type="button" onClick={startEditing} className="rounded-md bg-gray-800 px-3 py-1.5 text-xs hover:bg-gray-700">{t('assetDetail.edit')}</button>
                {asset.isPublic ? (
                  <>
                    <button type="button" onClick={() => setDialog('share')} className="rounded-md bg-gray-800 px-3 py-1.5 text-xs hover:bg-gray-700">{t('assetDetail.changeLicense')}</button>
                    <ConfirmAction prompt={t('assetDetail.makePrivatePrompt')} confirmLabel={t('assetDetail.makePrivate')} onConfirm={handleUnshare}
                      className="rounded-md bg-gray-800 px-3 py-1.5 text-xs hover:bg-gray-700">
                      {unsharing ? t('assetDetail.makingPrivate') : t('assetDetail.makePrivate')}
                    </ConfirmAction>
                  </>
                ) : !asset.takenDownAt && asset.category !== 'room' && (
                  <button type="button" onClick={() => setDialog('share')} className="rounded-md bg-blue-600 px-3 py-1.5 text-xs text-white hover:bg-blue-700">{t('assetDetail.shareToCatalog')}</button>
                )}
                <ConfirmAction prompt={asset.isPublic ? t('assetDetail.deletePublicPrompt') : t('assetDetail.deletePrivatePrompt')} confirmLabel={t('library.delete')} onConfirm={handleDelete}
                  className="rounded-md bg-red-900/30 px-3 py-1.5 text-xs text-red-400 hover:bg-red-900/50">
                  {t('library.delete')}
                </ConfirmAction>
              </>
            ) : canReport(asset) ? (
              <button type="button" onClick={() => setDialog('report')} className="rounded-md bg-gray-800 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-700">{t('assetDetail.report')}</button>
            ) : null}
          </div>
        )}
      />
      {dialog === 'share' && <ShareDialog asset={asset} onClose={() => setDialog(null)} onShared={(a) => { setAsset(a); setDialog(null) }} />}
      {dialog === 'report' && <ReportDialog asset={asset} onClose={() => setDialog(null)} />}
      {purchasedBanner && (
        <p className="mb-4 rounded-md border border-emerald-700/60 bg-emerald-950/40 px-4 py-2.5 text-sm text-emerald-200" role="status">
          {t('marketplace.purchasedNotice')}
        </p>
      )}
      {replaceNotice && (
        <p className="mb-4 rounded-md border border-emerald-700/60 bg-emerald-950/40 px-4 py-2.5 text-sm text-emerald-200" role="status">
          {replaceNotice}
        </p>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-2.5 lg:col-span-1">
          {isPreviewableModelUrl(asset.cdnUrl) && (
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex rounded-md border border-gray-800 bg-gray-900 p-0.5 text-xs" role="group" aria-label={t('assetDetail.previewModeAria')}>
                <button
                  type="button"
                  onClick={() => setViewMode('thumbnail')}
                  aria-pressed={viewMode === 'thumbnail'}
                  className={`rounded px-2.5 py-1 transition-colors ${viewMode === 'thumbnail' ? 'bg-gray-800 text-white' : 'text-gray-400 hover:text-gray-200'}`}
                >
                  {t('assetDetail.previewThumbnail')}
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('3d')}
                  aria-pressed={viewMode === '3d'}
                  className={`rounded px-2.5 py-1 transition-colors ${viewMode === '3d' ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-gray-200'}`}
                >
                  {t('assetDetail.preview3d')}
                </button>
              </div>
              {isLargePreviewModel(asset.fileSizeBytes) && viewMode === 'thumbnail' && (
                <span className="text-[11px] text-amber-400/90">
                  {t('assetDetail.previewLargeFile', { size: formatBytes(asset.fileSizeBytes) })}
                </span>
              )}
            </div>
          )}

          {viewMode === '3d' && isPreviewableModelUrl(asset.cdnUrl) ? (
            <Asset3DPreview
              url={asset.cdnUrl}
              name={asset.name}
              onClose={() => setViewMode('thumbnail')}
              onCapturePreview={canManage(asset) && !asset.pack ? handleCapture3DPreview : undefined}
              capturingPreview={updatingPreview}
            />
          ) : (
            <div className="flex aspect-square items-center justify-center overflow-hidden rounded-lg border border-gray-800 bg-gray-900">
              {asset.thumbnailUrl ? (
                <img src={asset.thumbnailUrl} alt={asset.name} className="h-full w-full object-cover" />
              ) : (
                <div className="flex flex-col items-center gap-3 p-4 text-center text-gray-500">
                  <div>
                    <div className="mb-2 text-5xl">&#9651;</div>
                    <div className="text-xs">{t('assetDetail.model3d')}</div>
                  </div>
                  {isPreviewableModelUrl(asset.cdnUrl) && (
                    <button
                      type="button"
                      onClick={() => setViewMode('3d')}
                      className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
                    >
                      {t('assetDetail.launch3dPreview')}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {canManage(asset) && !asset.pack && (
            <div className="space-y-2">
              {isPreviewableModelUrl(asset.cdnUrl) && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-gray-400">
                    <span>{t('assetDetail.previewAngleLabel')}</span>
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min={0}
                        max={359}
                        step={15}
                        aria-label={t('assetDetail.customAngleAria')}
                        value={previewAngle}
                        onChange={(e) => {
                          const v = Number(e.target.value)
                          if (Number.isFinite(v)) setPreviewAngle(normalizePreviewYawDeg(v))
                        }}
                        className="w-16 rounded border border-gray-800 bg-gray-950 px-1.5 py-0.5 text-right text-[11px] text-gray-200 outline-none focus:border-blue-500"
                      />
                      <span>°</span>
                    </div>
                  </div>
                  <div className="grid grid-cols-4 gap-1">
                    {([
                      { deg: 180, key: 'assetDetail.angleFront' },
                      { deg: 270, key: 'assetDetail.angleRight' },
                      { deg: 0, key: 'assetDetail.angleBack' },
                      { deg: 90, key: 'assetDetail.angleLeft' },
                    ] as const).map((preset) => (
                      <button
                        key={preset.deg}
                        type="button"
                        disabled={updatingPreview}
                        onClick={() => {
                          setPreviewAngle(preset.deg)
                          void handleAutoGeneratePreview(preset.deg)
                        }}
                        className={`rounded border px-1.5 py-1 text-[11px] transition-colors disabled:opacity-50 ${
                          previewAngle === preset.deg
                            ? 'border-blue-500/70 bg-blue-600/20 text-blue-200'
                            : 'border-gray-800 bg-gray-900 text-gray-400 hover:border-gray-700 hover:text-gray-200'
                        }`}
                      >
                        {t(preset.key)}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                {isPreviewableModelUrl(asset.cdnUrl) && (
                  <button
                    type="button"
                    onClick={() => void handleAutoGeneratePreview()}
                    disabled={updatingPreview}
                    className="flex-1 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {updatingPreview
                      ? t('assetDetail.renderingPreview')
                      : asset.thumbnailUrl
                        ? t('assetDetail.regeneratePreview')
                        : t('assetDetail.generatePreview')}
                  </button>
                )}
                <label
                  className={`cursor-pointer rounded-md border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs text-gray-200 hover:border-gray-600 hover:text-white ${
                    updatingPreview ? 'pointer-events-none opacity-50' : ''
                  }`}
                >
                  {t('assetDetail.uploadPreviewImage')}
                  <input
                    ref={previewInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    aria-label={t('assetDetail.uploadPreviewImage')}
                    onChange={handleUploadCustomPreview}
                    className="hidden"
                  />
                </label>
              </div>
              {previewError && <p className="text-xs text-red-400" role="alert">{previewError}</p>}
            </div>
          )}
        </div>

        <div className="space-y-4 lg:col-span-2">
          {error && <p className="text-sm text-red-400" role="alert">{error}</p>}
          {editing ? (
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs text-gray-400">{t('assetDetail.name')}</label>
                <input aria-label={t('assetDetail.name')} type="text" value={editName} onChange={(e) => setEditName(e.target.value)}
                  className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm outline-none focus:border-blue-400" />
              </div>
              <div>
                <label className="mb-1 block text-xs text-gray-400">{t('assetDetail.description')}</label>
                <textarea aria-label={t('assetDetail.description')} value={editDescription} onChange={(e) => setEditDescription(e.target.value)} rows={3}
                  className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm outline-none focus:border-blue-400" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs text-gray-400">{t('assetDetail.category')}</label>
                  <input aria-label={t('assetDetail.category')} type="text" value={editCategory} onChange={(e) => setEditCategory(e.target.value)}
                    className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm outline-none focus:border-blue-400" />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-gray-400">{t('assetDetail.tagsLabel')}</label>
                  <input aria-label={t('assetDetail.tagsLabel')} type="text" value={editTags} onChange={(e) => setEditTags(e.target.value)}
                    className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm outline-none focus:border-blue-400" />
                </div>
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={handleSave} disabled={saving} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
                  {saving ? t('assetDetail.saving') : t('assetDetail.save')}
                </button>
                <button type="button" onClick={() => setEditing(false)} className="rounded-md bg-gray-800 px-4 py-2 text-sm hover:bg-gray-700">
                  {t('assetDetail.cancel')}
                </button>
              </div>
            </div>
          ) : (
            <>
              {asset.pack && <p className="text-xs text-gray-500">{creditLine(asset)}</p>}

              <AddToSpace assetId={asset.id} />

              <div className="flex flex-wrap items-center gap-2">
                {asset.category && <Badge tone="info">{asset.category}</Badge>}
                <VisibilityBadge asset={asset} />
                {asset.tags?.map((tag: string) => <Badge key={tag}>{tag}</Badge>)}
                {asset.license && <span className="text-xs text-gray-400 first-letter:uppercase">{licenseLabel(asset.license)}</span>}
              </div>
              {sharedNote(asset) && (
                <p className="text-sm text-gray-400">
                  {asset.author ? (
                    <>
                      {t('assetDetail.sharedBy')}{' '}
                      <Link
                        href={libraryHref({ tab: 'catalog', source: 'community', author: asset.author })}
                        className="text-blue-300 underline underline-offset-2 hover:text-blue-200"
                      >
                        {asset.author}
                      </Link>
                      .{' '}
                    </>
                  ) : null}
                  {sharedNote(asset)}
                  {shareLicense(asset.license)?.url && <> <a href={shareLicense(asset.license)!.url!} target="_blank" rel="noopener noreferrer" className="text-blue-300 underline underline-offset-2">{t('assetDetail.fullLicense')}</a></>}
                </p>
              )}
              {asset.mine && asset.takenDownAt && <TakedownNotice assetId={asset.id} reason={asset.takedownReason ?? null} />}

              {assetBudgetBadge(asset) && (
                <div className="rounded-lg border border-gray-800 bg-gray-900 p-3.5">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-gray-300">{t('assetDetail.performanceBudgets')}</span>
                    {(() => {
                      const b = assetBudgetBadge(asset)!
                      return <Badge tone={b.tone}>{BUDGET_BADGE_KEYS[b.label] ? t(BUDGET_BADGE_KEYS[b.label]) : b.label}</Badge>
                    })()}
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {evaluateAssetBudgets(asset).map((check) => (
                      <div key={check.id} className="rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-gray-200">{BUDGET_SHORT_KEYS[check.id] ? t(BUDGET_SHORT_KEYS[check.id]) : check.label}</span>
                          <Badge tone={check.fits ? 'success' : 'warning'}>{check.fits ? t('assetDetail.fits') : t('assetDetail.over')}</Badge>
                        </div>
                        <p className="mt-1 text-gray-400">
                          {[
                            check.trianglePct !== null ? t('assetDetail.pctTris', { pct: check.trianglePct }) : null,
                            check.fileSizePct !== null ? t('assetDetail.pctSize', { pct: check.fileSizePct }) : null,
                          ].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-gray-800 bg-gray-900 p-3">
                  <p className="text-xs text-gray-500">{t('assetDetail.fileSize')}</p>
                  <p className="mt-0.5 text-sm font-medium">{formatBytes(asset.fileSizeBytes)}</p>
                </div>
                {asset.triangleCount != null && (
                  <div className="rounded-lg border border-gray-800 bg-gray-900 p-3">
                    <p className="text-xs text-gray-500">{t('assetDetail.triangles')}</p>
                    <p className="mt-0.5 text-sm font-medium">{formatTriangles(asset.triangleCount)}</p>
                  </div>
                )}
                {asset.textureCount != null && (
                  <div className="rounded-lg border border-gray-800 bg-gray-900 p-3">
                    <p className="text-xs text-gray-500">{t('assetDetail.textures')}</p>
                    <p className="mt-0.5 text-sm font-medium">{asset.textureCount}</p>
                  </div>
                )}
                {asset.materialCount != null && (
                  <div className="rounded-lg border border-gray-800 bg-gray-900 p-3">
                    <p className="text-xs text-gray-500">{t('assetDetail.materials')}</p>
                    <p className="mt-0.5 text-sm font-medium">{asset.materialCount}</p>
                  </div>
                )}
                {dims && (
                  <div className="rounded-lg border border-gray-800 bg-gray-900 p-3">
                    <p className="text-xs text-gray-500">{t('assetDetail.dimensions')}</p>
                    <p className="mt-0.5 text-sm font-medium">
                      {dims.width?.toFixed(1)} x {dims.height?.toFixed(1)} x {dims.depth?.toFixed(1)}
                    </p>
                  </div>
                )}
                {asset.author && (
                  <div className="rounded-lg border border-gray-800 bg-gray-900 p-3">
                    <p className="text-xs text-gray-500">{t('assetDetail.credit')}</p>
                    <p className="mt-0.5 text-sm font-medium">{asset.author}</p>
                  </div>
                )}
              </div>

              {asset.cdnUrl && (
                <div>
                  <p className="mb-1 text-xs text-gray-500">{t('assetDetail.cdnUrl')}</p>
                  <div className="flex items-center gap-2">
                    <code className="block flex-1 truncate rounded-md bg-gray-800 px-3 py-2 text-xs text-gray-300">{asset.cdnUrl}</code>
                    <button type="button" onClick={copyUrl} className="whitespace-nowrap rounded-md bg-gray-800 px-3 py-2 text-xs hover:bg-gray-700">
                      {copied ? t('assetDetail.copiedBang') : t('assetDetail.copy')}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <AssetReviewsSection
        assetId={asset.id}
        isMine={Boolean(asset.mine)}
        isPublic={Boolean(asset.isPublic)}
        isPaid={typeof asset.priceCents === 'number' && asset.priceCents > 0}
        purchased={Boolean(asset.purchased)}
      />
    </div>
  )
}

/** Links any model into one of your spaces' library, ready to place (Catalog models use zero storage). */
export function AddToSpace({ assetId, compact = false }: { assetId: string; compact?: boolean }) {
  const { t } = useI18n()
  const api = useApi()
  const [scenes, setScenes] = useState<any[] | null>(null)
  const [sceneId, setSceneId] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)

  useEffect(() => {
    let alive = true
    api.getScenes().then((d) => {
      if (!alive) return
      setScenes(d.scenes)
      if (d.scenes[0]) setSceneId(d.scenes[0].id)
    }, () => { if (alive) setScenes([]) })
    return () => { alive = false }
  }, [api])

  const add = async () => {
    if (!sceneId) return
    setBusy(true)
    setMessage(null)
    try {
      await api.addModelToSceneLibrary(sceneId, assetId)
      const name = scenes?.find((s) => s.id === sceneId)?.name ?? t('assetDetail.theSpace')
      setMessage({ text: t('assetDetail.addedToSpace', { name }), error: false })
    } catch (err: any) {
      setMessage({
        text: err.message === 'pack_disabled' ? t('assetDetail.errPackDisabled') : err.message === 'forbidden' ? t('assetDetail.errForbidden') : t('assetDetail.errGeneric'),
        error: true,
      })
    } finally {
      setBusy(false)
    }
  }

  if (scenes === null) return null
  if (scenes.length === 0) return <p className="text-xs text-gray-500">{t('assetDetail.addToSpaceEmpty')}</p>
  return (
    <div className={compact ? 'space-y-1.5' : 'rounded-lg border border-gray-800 bg-gray-900 p-3'}>
      {!compact && <p className="mb-2 text-xs text-gray-500">{t('assetDetail.addToSpaceHint')}</p>}
      <div className="flex gap-2">
        <select aria-label={t('assetDetail.spaceLabel')} value={sceneId} onChange={(e) => setSceneId(e.target.value)}
          className="min-w-0 flex-1 rounded-md border border-gray-800 bg-gray-950 px-2.5 py-1.5 text-sm outline-none focus:border-blue-400">
          {scenes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <button type="button" onClick={add} disabled={busy} className="shrink-0 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50">
          {busy ? t('assetDetail.adding') : t('catalog.addToSpace')}
        </button>
      </div>
      {message && <p className={`mt-1.5 text-xs ${message.error ? 'text-red-400' : 'text-emerald-400'}`}>{message.text}</p>}
    </div>
  )
}
