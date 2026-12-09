'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { shareLicense } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { creditLine, licenseLabel } from '@/lib/catalog'
import { assetBudgetBadge, evaluateAssetBudgets } from '@/lib/asset-budgets'
import { formatBytes } from '@/lib/format'
import { canManage, canReport, sharedNote } from '@/lib/asset-sharing'
import { visibilityLabel } from '@/lib/asset-views'
import { formatTriangles, libraryHref, type LibraryTab } from '@/lib/library'
import { Badge, ConfirmAction, PageHeader, Skeleton } from '@/components/ui'
import { TakedownNotice } from '@/components/TakedownNotice'
import { ReportDialog, ShareDialog } from '@/app/(dashboard)/assets/ShareDialogs'

function VisibilityBadge({ asset }: { asset: any }) {
  return <Badge tone={asset.isPublic ? 'neutral' : 'violet'}>{visibilityLabel(asset)}</Badge>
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

  const [editName, setEditName] = useState('')
  const [editDescription, setEditDescription] = useState('')
  const [editCategory, setEditCategory] = useState('')
  const [editTags, setEditTags] = useState('')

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
      setError('Save failed: ' + (err.message || 'Unknown error'))
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    try {
      await api.deleteAsset(assetId)
      onDeleted(assetId)
    } catch (err: any) {
      setError('Delete failed: ' + (err.message || 'Unknown error'))
    }
  }

  const handleUnshare = async () => {
    setUnsharing(true)
    setError(null)
    try {
      setAsset((await api.unshareAsset(assetId)).asset)
    } catch (err: any) {
      setError('Couldn’t make it private: ' + (err.message || 'Unknown error'))
    } finally {
      setUnsharing(false)
    }
  }

  const copyUrl = () => {
    if (asset?.cdnUrl) {
      navigator.clipboard.writeText(asset.cdnUrl).catch(() => {})
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    }
  }

  if (loading) return <Skeleton />
  if (!asset) return <p className="text-gray-500">Model not found.</p>

  const raw = asset.dimensions as { width?: number; height?: number; depth?: number; x?: number; y?: number; z?: number } | null
  const dims = raw ? { width: raw.width ?? raw.x, height: raw.height ?? raw.y, depth: raw.depth ?? raw.z } : null
  const backLabel = backTab === 'catalog' ? 'Catalog' : 'My Library'

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        crumbs={['Workspace', { label: 'Library', href: '/library' }, { label: backLabel, href: libraryHref({ tab: backTab }) }, asset.name]}
        title={asset.name}
        subtitle={asset.description || undefined}
        actions={!editing && (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {onToggleSave && !asset.mine && (
              <button
                type="button"
                onClick={() => onToggleSave(asset.id)}
                className={`rounded-md border px-3 py-1.5 text-xs transition-colors ${saved ? 'border-accent/50 bg-accent/15 text-accent' : 'border-gray-700 bg-gray-900 text-gray-200 hover:border-gray-600'}`}
              >
                {saved ? 'Saved in My Library' : 'Save to My Library'}
              </button>
            )}
            {canManage(asset) ? (
              <>
                <button type="button" onClick={startEditing} className="rounded-md bg-gray-800 px-3 py-1.5 text-xs hover:bg-gray-700">Edit</button>
                {asset.isPublic ? (
                  <>
                    <button type="button" onClick={() => setDialog('share')} className="rounded-md bg-gray-800 px-3 py-1.5 text-xs hover:bg-gray-700">Change license</button>
                    <ConfirmAction prompt="Make it private? Spaces that already have it keep it." confirmLabel="Make private" onConfirm={handleUnshare}
                      className="rounded-md bg-gray-800 px-3 py-1.5 text-xs hover:bg-gray-700">
                      {unsharing ? 'Making private…' : 'Make private'}
                    </ConfirmAction>
                  </>
                ) : !asset.takenDownAt && asset.category !== 'room' && (
                  <button type="button" onClick={() => setDialog('share')} className="rounded-md bg-blue-600 px-3 py-1.5 text-xs text-white hover:bg-blue-700">Share to Catalog</button>
                )}
                <ConfirmAction prompt={asset.isPublic ? 'Delete this model? Spaces that already have it keep it.' : 'Delete this model?'} confirmLabel="Delete" onConfirm={handleDelete}
                  className="rounded-md bg-red-900/30 px-3 py-1.5 text-xs text-red-400 hover:bg-red-900/50">
                  Delete
                </ConfirmAction>
              </>
            ) : canReport(asset) ? (
              <button type="button" onClick={() => setDialog('report')} className="rounded-md bg-gray-800 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-700">Report</button>
            ) : null}
          </div>
        )}
      />
      {dialog === 'share' && <ShareDialog asset={asset} onClose={() => setDialog(null)} onShared={(a) => { setAsset(a); setDialog(null) }} />}
      {dialog === 'report' && <ReportDialog asset={asset} onClose={() => setDialog(null)} />}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="lg:col-span-1">
          <div className="flex aspect-square items-center justify-center overflow-hidden rounded-lg border border-gray-800 bg-gray-900">
            {asset.thumbnailUrl ? (
              <img src={asset.thumbnailUrl} alt={asset.name} className="h-full w-full object-cover" />
            ) : (
              <div className="text-center text-gray-500">
                <div className="mb-2 text-5xl">&#9651;</div>
                <div className="text-xs">3D model</div>
              </div>
            )}
          </div>
        </div>

        <div className="space-y-4 lg:col-span-2">
          {error && <p className="text-sm text-red-400" role="alert">{error}</p>}
          {editing ? (
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs text-gray-400">Name</label>
                <input aria-label="Name" type="text" value={editName} onChange={(e) => setEditName(e.target.value)}
                  className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm outline-none focus:border-blue-400" />
              </div>
              <div>
                <label className="mb-1 block text-xs text-gray-400">Description</label>
                <textarea aria-label="Description" value={editDescription} onChange={(e) => setEditDescription(e.target.value)} rows={3}
                  className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm outline-none focus:border-blue-400" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs text-gray-400">Category</label>
                  <input aria-label="Category" type="text" value={editCategory} onChange={(e) => setEditCategory(e.target.value)}
                    className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm outline-none focus:border-blue-400" />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-gray-400">Tags (comma separated)</label>
                  <input aria-label="Tags (comma separated)" type="text" value={editTags} onChange={(e) => setEditTags(e.target.value)}
                    className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm outline-none focus:border-blue-400" />
                </div>
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={handleSave} disabled={saving} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
                  {saving ? 'Saving...' : 'Save'}
                </button>
                <button type="button" onClick={() => setEditing(false)} className="rounded-md bg-gray-800 px-4 py-2 text-sm hover:bg-gray-700">
                  Cancel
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
                      Shared by{' '}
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
                  {shareLicense(asset.license)?.url && <> <a href={shareLicense(asset.license)!.url!} target="_blank" rel="noopener noreferrer" className="text-blue-300 underline underline-offset-2">Full license</a></>}
                </p>
              )}
              {asset.mine && asset.takenDownAt && <TakedownNotice assetId={asset.id} reason={asset.takedownReason ?? null} />}

              {assetBudgetBadge(asset) && (
                <div className="rounded-lg border border-gray-800 bg-gray-900 p-3.5">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-gray-300">Platform Performance Budgets</span>
                    {(() => {
                      const b = assetBudgetBadge(asset)!
                      return <Badge tone={b.tone}>{b.label}</Badge>
                    })()}
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {evaluateAssetBudgets(asset).map((check) => (
                      <div key={check.id} className="rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-gray-200">{check.label}</span>
                          <Badge tone={check.fits ? 'success' : 'warning'}>{check.fits ? 'Fits' : 'Over'}</Badge>
                        </div>
                        <p className="mt-1 text-gray-400">
                          {[
                            check.trianglePct !== null ? `${check.trianglePct}% tris` : null,
                            check.fileSizePct !== null ? `${check.fileSizePct}% size` : null,
                          ].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-gray-800 bg-gray-900 p-3">
                  <p className="text-xs text-gray-500">File Size</p>
                  <p className="mt-0.5 text-sm font-medium">{formatBytes(asset.fileSizeBytes)}</p>
                </div>
                {asset.triangleCount != null && (
                  <div className="rounded-lg border border-gray-800 bg-gray-900 p-3">
                    <p className="text-xs text-gray-500">Triangles</p>
                    <p className="mt-0.5 text-sm font-medium">{formatTriangles(asset.triangleCount)}</p>
                  </div>
                )}
                {asset.textureCount != null && (
                  <div className="rounded-lg border border-gray-800 bg-gray-900 p-3">
                    <p className="text-xs text-gray-500">Textures</p>
                    <p className="mt-0.5 text-sm font-medium">{asset.textureCount}</p>
                  </div>
                )}
                {asset.materialCount != null && (
                  <div className="rounded-lg border border-gray-800 bg-gray-900 p-3">
                    <p className="text-xs text-gray-500">Materials</p>
                    <p className="mt-0.5 text-sm font-medium">{asset.materialCount}</p>
                  </div>
                )}
                {dims && (
                  <div className="rounded-lg border border-gray-800 bg-gray-900 p-3">
                    <p className="text-xs text-gray-500">Dimensions</p>
                    <p className="mt-0.5 text-sm font-medium">
                      {dims.width?.toFixed(1)} x {dims.height?.toFixed(1)} x {dims.depth?.toFixed(1)}
                    </p>
                  </div>
                )}
                {asset.author && (
                  <div className="rounded-lg border border-gray-800 bg-gray-900 p-3">
                    <p className="text-xs text-gray-500">Credit</p>
                    <p className="mt-0.5 text-sm font-medium">{asset.author}</p>
                  </div>
                )}
              </div>

              {asset.cdnUrl && (
                <div>
                  <p className="mb-1 text-xs text-gray-500">CDN URL</p>
                  <div className="flex items-center gap-2">
                    <code className="block flex-1 truncate rounded-md bg-gray-800 px-3 py-2 text-xs text-gray-300">{asset.cdnUrl}</code>
                    <button type="button" onClick={copyUrl} className="whitespace-nowrap rounded-md bg-gray-800 px-3 py-2 text-xs hover:bg-gray-700">
                      {copied ? 'Copied!' : 'Copy'}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/** Links any model into one of your spaces' library, ready to place (Catalog models use zero storage). */
export function AddToSpace({ assetId, compact = false }: { assetId: string; compact?: boolean }) {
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
      const name = scenes?.find((s) => s.id === sceneId)?.name ?? 'the space'
      setMessage({ text: `Added to ${name}`, error: false })
    } catch (err: any) {
      setMessage({
        text: err.message === 'pack_disabled' ? 'This pack is no longer available' : err.message === 'forbidden' ? "You can't add models to that space" : 'Could not add the model',
        error: true,
      })
    } finally {
      setBusy(false)
    }
  }

  if (scenes === null) return null
  if (scenes.length === 0) return <p className="text-xs text-gray-500">Create a space to add this model to it.</p>
  return (
    <div className={compact ? 'space-y-1.5' : 'rounded-lg border border-gray-800 bg-gray-900 p-3'}>
      {!compact && <p className="mb-2 text-xs text-gray-500">Add to a space, ready to place (Catalog models use no storage)</p>}
      <div className="flex gap-2">
        <select aria-label="Space" value={sceneId} onChange={(e) => setSceneId(e.target.value)}
          className="min-w-0 flex-1 rounded-md border border-gray-800 bg-gray-950 px-2.5 py-1.5 text-sm outline-none focus:border-blue-400">
          {scenes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <button type="button" onClick={add} disabled={busy} className="shrink-0 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50">
          {busy ? 'Adding…' : 'Add to space'}
        </button>
      </div>
      {message && <p className={`mt-1.5 text-xs ${message.error ? 'text-red-400' : 'text-emerald-400'}`}>{message.text}</p>}
    </div>
  )
}
