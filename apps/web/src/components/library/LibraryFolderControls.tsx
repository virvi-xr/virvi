'use client'
import { useEffect, useState, type DragEvent } from 'react'
import {
  buildFolderTree,
  flattenedFolderOptions,
  folderBreadcrumb,
  subtreeFolderIds,
  type FolderTreeNode,
  type LibraryFolder,
} from '@/lib/library-folders'
import { RowMenu } from '@/components/ui'
import { useDialog } from '@/lib/use-dialog'
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  FolderPlusIcon,
  LayersIcon,
  XSmallIcon,
} from '@/components/icons'

export const LIBRARY_DRAG_MIME = 'application/x-virvi-library-drag'

export interface LibraryDragPayload {
  mediaIds?: string[]
  assetIds?: string[]
  folderId?: string
}

export function setLibraryDragData(e: DragEvent, payload: LibraryDragPayload) {
  e.dataTransfer.setData(LIBRARY_DRAG_MIME, JSON.stringify(payload))
  e.dataTransfer.effectAllowed = 'move'
}

export function readLibraryDragData(e: DragEvent): LibraryDragPayload | null {
  try {
    const raw = e.dataTransfer.getData(LIBRARY_DRAG_MIME)
    if (!raw) return null
    const parsed = JSON.parse(raw) as LibraryDragPayload
    if (!parsed || typeof parsed !== 'object') return null
    return parsed
  } catch {
    return null
  }
}

export function isLibraryInternalDrag(e: DragEvent): boolean {
  return Array.from(e.dataTransfer.types ?? []).includes(LIBRARY_DRAG_MIME)
}

export type FolderScope = { mode: 'all' } | { mode: 'folder'; folderId: string | null }

interface FolderSidebarProps {
  folders: LibraryFolder[]
  scope: FolderScope
  totalItemCount: number
  rootItemCount: number
  recursiveCounts: Map<string, number>
  onSelectScope: (scope: FolderScope) => void
  onCreateFolder: (parentId: string | null) => void
  onRenameFolder: (folder: LibraryFolder) => void
  onMoveFolder: (folder: LibraryFolder) => void
  onDeleteFolder: (folder: LibraryFolder) => void
  onDropPayload: (targetFolderId: string | null, payload: LibraryDragPayload) => void
}

export function FolderSidebar({
  folders,
  scope,
  totalItemCount,
  rootItemCount,
  recursiveCounts,
  onSelectScope,
  onCreateFolder,
  onRenameFolder,
  onMoveFolder,
  onDeleteFolder,
  onDropPayload,
}: FolderSidebarProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [dragTarget, setDragTarget] = useState<string | '__root__' | null>(null)
  const tree = buildFolderTree(folders)

  // Auto-expand ancestors whenever a nested folder is selected
  useEffect(() => {
    if (scope.mode !== 'folder' || !scope.folderId) return
    const trail = folderBreadcrumb(folders, scope.folderId)
    if (trail.length <= 1) return
    setExpanded((prev) => {
      const next = new Set(prev)
      for (const f of trail.slice(0, -1)) next.add(f.id)
      return next
    })
  }, [folders, scope])

  const toggleExpand = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleDragOver = (targetKey: string | '__root__') => (e: DragEvent) => {
    if (!isLibraryInternalDrag(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setDragTarget(targetKey)
  }

  const handleDrop = (targetFolderId: string | null) => (e: DragEvent) => {
    setDragTarget(null)
    if (!isLibraryInternalDrag(e)) return
    e.preventDefault()
    const payload = readLibraryDragData(e)
    if (payload) onDropPayload(targetFolderId, payload)
  }

  const renderNode = (node: FolderTreeNode) => {
    const { folder, depth, children } = node
    const hasKids = children.length > 0
    const isOpen = expanded.has(folder.id)
    const isActive = scope.mode === 'folder' && scope.folderId === folder.id
    const isDrop = dragTarget === folder.id
    const count = recursiveCounts.get(folder.id) ?? 0

    return (
      <div key={folder.id}>
        <div
          draggable
          onDragStart={(e) => {
            e.stopPropagation()
            setLibraryDragData(e, { folderId: folder.id })
          }}
          onDragOver={handleDragOver(folder.id)}
          onDragLeave={() => { if (dragTarget === folder.id) setDragTarget(null) }}
          onDrop={handleDrop(folder.id)}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          className={`group flex items-center gap-1 rounded-md py-1 pr-1 text-xs transition-colors ${
            isDrop
              ? 'bg-accent/20 text-white ring-1 ring-accent'
              : isActive
                ? 'bg-accent/15 text-accent'
                : 'text-gray-300 hover:bg-white/[0.04] hover:text-white'
          }`}
        >
          <button
            type="button"
            aria-label={isOpen ? `Collapse ${folder.name}` : `Expand ${folder.name}`}
            onClick={(e) => {
              e.stopPropagation()
              if (hasKids) toggleExpand(folder.id)
            }}
            className={`flex h-5 w-4 shrink-0 items-center justify-center rounded text-gray-500 hover:text-gray-200 ${hasKids ? '' : 'invisible'}`}
          >
            {isOpen ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
          </button>
          <button
            type="button"
            onClick={() => onSelectScope({ mode: 'folder', folderId: folder.id })}
            className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 text-left"
          >
            <FolderIcon size={14} className={isActive ? 'shrink-0 text-accent' : 'shrink-0 text-gray-400'} />
            <span className="truncate font-medium" title={folder.name}>{folder.name}</span>
          </button>
          {count > 0 && (
            <span className="shrink-0 px-1 text-[11px] tabular-nums text-gray-500">{count}</span>
          )}
          <div className="shrink-0 opacity-70 transition-opacity group-hover:opacity-100">
            <RowMenu
              label={`Folder actions for ${folder.name}`}
              items={[
                { label: 'New subfolder', onSelect: () => onCreateFolder(folder.id) },
                { label: 'Rename', onSelect: () => onRenameFolder(folder) },
                { label: 'Move folder…', onSelect: () => onMoveFolder(folder) },
                {
                  label: 'Delete folder',
                  onSelect: () => onDeleteFolder(folder),
                  danger: true,
                  confirm: 'Items stay safe and move up one level. Click again to delete.',
                },
              ]}
            />
          </div>
        </div>
        {hasKids && isOpen && <div>{children.map(renderNode)}</div>}
      </div>
    )
  }

  return (
    <aside
      aria-label="Library folders"
      className="rounded-lg border border-gray-800 bg-gray-900/70 p-3"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-gray-400">Folders</span>
        <button
          type="button"
          onClick={() => onCreateFolder(scope.mode === 'folder' ? scope.folderId : null)}
          title={scope.mode === 'folder' && scope.folderId ? 'New subfolder here' : 'New folder'}
          className="inline-flex items-center gap-1 rounded border border-gray-700 px-2 py-1 text-[11px] font-medium text-gray-200 hover:border-gray-600 hover:bg-white/[0.04] hover:text-white"
        >
          <FolderPlusIcon size={13} /> New
        </button>
      </div>

      <nav className="space-y-0.5">
        <button
          type="button"
          onClick={() => onSelectScope({ mode: 'all' })}
          className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium transition-colors ${
            scope.mode === 'all'
              ? 'bg-accent/15 text-accent'
              : 'text-gray-300 hover:bg-white/[0.04] hover:text-white'
          }`}
        >
          <LayersIcon size={14} className="shrink-0" />
          <span className="flex-1 truncate">All Files</span>
          <span className="tabular-nums text-[11px] text-gray-500">{totalItemCount}</span>
        </button>

        <div
          onDragOver={handleDragOver('__root__')}
          onDragLeave={() => { if (dragTarget === '__root__') setDragTarget(null) }}
          onDrop={handleDrop(null)}
          className={`rounded-md transition-colors ${dragTarget === '__root__' ? 'bg-accent/20 ring-1 ring-accent' : ''}`}
        >
          <button
            type="button"
            onClick={() => onSelectScope({ mode: 'folder', folderId: null })}
            className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium transition-colors ${
              scope.mode === 'folder' && scope.folderId === null
                ? 'bg-accent/15 text-accent'
                : 'text-gray-300 hover:bg-white/[0.04] hover:text-white'
            }`}
          >
            <FolderIcon size={14} className="shrink-0" />
            <span className="flex-1 truncate">My Library (Root)</span>
            {rootItemCount > 0 && (
              <span className="tabular-nums text-[11px] text-gray-500">{rootItemCount}</span>
            )}
          </button>
        </div>

        {tree.length > 0 && (
          <div className="mt-1.5 border-t border-gray-800/80 pt-1.5">
            {tree.map(renderNode)}
          </div>
        )}
      </nav>
    </aside>
  )
}

export function FolderBreadcrumbBar({
  folders,
  currentFolderId,
  onNavigate,
  onCreateSubfolder,
  onDropPayload,
}: {
  folders: LibraryFolder[]
  currentFolderId: string | null
  onNavigate: (folderId: string | null) => void
  onCreateSubfolder: () => void
  onDropPayload: (targetFolderId: string | null, payload: LibraryDragPayload) => void
}) {
  const trail = folderBreadcrumb(folders, currentFolderId)
  const [dragTarget, setDragTarget] = useState<string | '__root__' | null>(null)

  const dropHandlers = (targetId: string | null, key: string | '__root__') => ({
    onDragOver: (e: DragEvent) => {
      if (!isLibraryInternalDrag(e)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      setDragTarget(key)
    },
    onDragLeave: () => {
      if (dragTarget === key) setDragTarget(null)
    },
    onDrop: (e: DragEvent) => {
      setDragTarget(null)
      if (!isLibraryInternalDrag(e)) return
      e.preventDefault()
      const payload = readLibraryDragData(e)
      if (payload) onDropPayload(targetId, payload)
    },
  })

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-800/90 bg-gray-900/50 px-3 py-2">
      <nav aria-label="Folder path" className="flex flex-wrap items-center gap-1 text-xs">
        <button
          type="button"
          onClick={() => onNavigate(null)}
          {...dropHandlers(null, '__root__')}
          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium transition-colors ${
            dragTarget === '__root__'
              ? 'bg-accent/25 text-white ring-1 ring-accent'
              : currentFolderId === null
                ? 'text-white'
                : 'text-gray-400 hover:bg-white/[0.05] hover:text-white'
          }`}
        >
          <FolderIcon size={13} /> My Library
        </button>
        {trail.map((f, idx) => {
          const isLast = idx === trail.length - 1
          const isDrop = dragTarget === f.id
          return (
            <span key={f.id} className="inline-flex items-center gap-1">
              <ChevronRightIcon size={12} className="text-gray-600" />
              <button
                type="button"
                onClick={() => onNavigate(f.id)}
                {...dropHandlers(f.id, f.id)}
                className={`max-w-[180px] truncate rounded px-1.5 py-0.5 font-medium transition-colors ${
                  isDrop
                    ? 'bg-accent/25 text-white ring-1 ring-accent'
                    : isLast
                      ? 'text-white'
                      : 'text-gray-400 hover:bg-white/[0.05] hover:text-white'
                }`}
                title={f.name}
              >
                {f.name}
              </button>
            </span>
          )
        })}
      </nav>
      <button
        type="button"
        onClick={onCreateSubfolder}
        className="inline-flex items-center gap-1.5 rounded-md border border-gray-700 bg-gray-900 px-2.5 py-1 text-xs font-medium text-gray-200 hover:border-gray-600 hover:text-white"
      >
        <FolderPlusIcon size={14} /> {currentFolderId ? 'New subfolder' : 'New folder'}
      </button>
    </div>
  )
}

export function FolderCard({
  folder,
  itemCount,
  subfolderCount,
  onOpen,
  onCreateSubfolder,
  onRename,
  onMove,
  onDelete,
  onDropPayload,
}: {
  folder: LibraryFolder
  itemCount: number
  subfolderCount: number
  onOpen: () => void
  onCreateSubfolder: () => void
  onRename: () => void
  onMove: () => void
  onDelete: () => void
  onDropPayload: (payload: LibraryDragPayload) => void
}) {
  const [dragOver, setDragOver] = useState(false)
  const metaParts: string[] = []
  if (subfolderCount > 0) metaParts.push(`${subfolderCount} ${subfolderCount === 1 ? 'subfolder' : 'subfolders'}`)
  metaParts.push(`${itemCount} ${itemCount === 1 ? 'item' : 'items'}`)

  return (
    <article
      draggable
      onDragStart={(e) => setLibraryDragData(e, { folderId: folder.id })}
      onDragOver={(e) => {
        if (!isLibraryInternalDrag(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        setDragOver(false)
        if (!isLibraryInternalDrag(e)) return
        e.preventDefault()
        const payload = readLibraryDragData(e)
        if (payload) onDropPayload(payload)
      }}
      className={`group flex items-center gap-3 rounded-lg border px-3.5 py-3 transition-colors ${
        dragOver
          ? 'border-accent bg-accent/15 ring-1 ring-accent'
          : 'border-gray-800 bg-gray-900/90 hover:border-gray-700 hover:bg-gray-900'
      }`}
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
      >
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-accent/10 text-accent">
          <FolderIcon size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-white group-hover:text-accent" title={folder.name}>
            {folder.name}
          </p>
          <p className="truncate text-xs text-gray-400">{metaParts.join(' · ')}</p>
        </div>
      </button>
      <RowMenu
        label={`Folder actions for ${folder.name}`}
        items={[
          { label: 'Open', onSelect: onOpen },
          { label: 'New subfolder', onSelect: onCreateSubfolder },
          { label: 'Rename', onSelect: onRename },
          { label: 'Move folder…', onSelect: onMove },
          {
            label: 'Delete folder',
            onSelect: onDelete,
            danger: true,
            confirm: 'Items stay safe and move up one level. Click again to delete.',
          },
        ]}
      />
    </article>
  )
}

export function FolderRow({
  folder,
  first,
  itemCount,
  subfolderCount,
  onOpen,
  onCreateSubfolder,
  onRename,
  onMove,
  onDelete,
  onDropPayload,
}: {
  folder: LibraryFolder
  first: boolean
  itemCount: number
  subfolderCount: number
  onOpen: () => void
  onCreateSubfolder: () => void
  onRename: () => void
  onMove: () => void
  onDelete: () => void
  onDropPayload: (payload: LibraryDragPayload) => void
}) {
  const [dragOver, setDragOver] = useState(false)
  const metaParts: string[] = []
  if (subfolderCount > 0) metaParts.push(`${subfolderCount} ${subfolderCount === 1 ? 'subfolder' : 'subfolders'}`)
  metaParts.push(`${itemCount} ${itemCount === 1 ? 'item' : 'items'}`)

  return (
    <div
      draggable
      onDragStart={(e) => setLibraryDragData(e, { folderId: folder.id })}
      onDragOver={(e) => {
        if (!isLibraryInternalDrag(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        setDragOver(false)
        if (!isLibraryInternalDrag(e)) return
        e.preventDefault()
        const payload = readLibraryDragData(e)
        if (payload) onDropPayload(payload)
      }}
      className={`flex items-center gap-4 px-4 py-3 transition-colors ${first ? '' : 'border-t border-gray-800'} ${
        dragOver ? 'bg-accent/15' : 'hover:bg-white/[0.02]'
      }`}
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-4 text-left"
      >
        <span className="flex h-10 w-16 shrink-0 items-center justify-center rounded bg-accent/10 text-accent">
          <FolderIcon size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-white hover:text-accent">{folder.name}</p>
          <p className="truncate text-xs text-gray-500">{metaParts.join(' · ')}</p>
        </div>
      </button>
      <span className="hidden rounded border border-gray-700 px-2 py-0.5 font-mono text-xs text-gray-300 sm:inline">FOLDER</span>
      <RowMenu
        label={`Folder actions for ${folder.name}`}
        items={[
          { label: 'Open', onSelect: onOpen },
          { label: 'New subfolder', onSelect: onCreateSubfolder },
          { label: 'Rename', onSelect: onRename },
          { label: 'Move folder…', onSelect: onMove },
          {
            label: 'Delete folder',
            onSelect: onDelete,
            danger: true,
            confirm: 'Items stay safe and move up one level. Click again to delete.',
          },
        ]}
      />
    </div>
  )
}

export function FolderNameModal({
  title,
  subtitle,
  initialName,
  submitLabel,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  title: string
  subtitle?: string
  initialName: string
  submitLabel: string
  busy: boolean
  error: string | null
  onCancel: () => void
  onSubmit: (name: string) => void
}) {
  const [name, setName] = useState(initialName)
  const dialogRef = useDialog(true, onCancel)
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={onCancel}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-md rounded-lg border border-gray-800 bg-gray-950 p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-white">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-gray-400">{subtitle}</p>}
          </div>
          <button type="button" onClick={onCancel} aria-label="Close" className="rounded p-1 text-gray-400 hover:bg-white/[0.06] hover:text-white">
            <XSmallIcon size={16} />
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!busy && name.trim()) onSubmit(name.trim())
          }}
        >
          <label className="block text-xs font-medium text-gray-300">
            Folder name
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              autoFocus
              placeholder="e.g. Buildings, Textures, Audio"
              className="mt-1.5 w-full rounded-md border border-gray-700 bg-gray-900 px-3 py-2 text-sm text-white placeholder:text-gray-500 focus:border-accent focus:outline-none"
            />
          </label>
          {error && <p role="alert" className="mt-2 text-xs text-red-400">{error}</p>}
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={busy}
              className="rounded-md border border-gray-700 px-3 py-1.5 text-xs font-medium text-gray-300 hover:border-gray-600 hover:text-white disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || !name.trim()}
              className="rounded-md bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50"
            >
              {busy ? 'Saving…' : submitLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

export function MoveToFolderModal({
  title,
  folders,
  currentFolderId,
  movingFolderId,
  busy,
  error,
  onCancel,
  onMove,
}: {
  title: string
  folders: LibraryFolder[]
  currentFolderId: string | null | undefined
  movingFolderId?: string
  busy: boolean
  error: string | null
  onCancel: () => void
  onMove: (targetFolderId: string | null) => void
}) {
  const excluded = movingFolderId ? subtreeFolderIds(folders, movingFolderId) : undefined
  const options = flattenedFolderOptions(folders, excluded)
  const [selected, setSelected] = useState<string | null>(currentFolderId ?? null)
  const dialogRef = useDialog(true, onCancel)

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={onCancel}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-md rounded-lg border border-gray-800 bg-gray-950 p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <h2 className="text-base font-semibold text-white">{title}</h2>
          <button type="button" onClick={onCancel} aria-label="Close" className="rounded p-1 text-gray-400 hover:bg-white/[0.06] hover:text-white">
            <XSmallIcon size={16} />
          </button>
        </div>
        <div className="max-h-72 space-y-1 overflow-y-auto rounded-md border border-gray-800 bg-gray-900/60 p-2">
          {options.map((opt) => {
            const active = selected === opt.id
            return (
              <button
                key={opt.id ?? '__root__'}
                type="button"
                onClick={() => setSelected(opt.id)}
                style={{ paddingLeft: `${10 + opt.depth * 14}px` }}
                className={`flex w-full items-center gap-2 rounded-md py-1.5 pr-2.5 text-left text-xs font-medium transition-colors ${
                  active
                    ? 'bg-accent/20 text-accent ring-1 ring-accent/50'
                    : 'text-gray-300 hover:bg-white/[0.05] hover:text-white'
                }`}
              >
                <FolderIcon size={14} className="shrink-0" />
                <span className="truncate">{opt.id === null ? opt.label : opt.label.split(' / ').pop()}</span>
                {opt.depth > 1 && (
                  <span className="ml-auto truncate text-[10px] text-gray-500">{opt.label}</span>
                )}
              </button>
            )
          })}
        </div>
        {error && <p role="alert" className="mt-2 text-xs text-red-400">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-md border border-gray-700 px-3 py-1.5 text-xs font-medium text-gray-300 hover:border-gray-600 hover:text-white disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onMove(selected)}
            className="rounded-md bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50"
          >
            {busy ? 'Moving…' : 'Move here'}
          </button>
        </div>
      </div>
    </div>
  )
}
