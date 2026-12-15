'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useApi } from '@/lib/api'
import { uploadWithRateLimitRetry } from '@/lib/upload-queue'

interface EditableSpace {
  id: string
  name: string
  relationship?: string
}

const BATCH_SIZE = 200

export function AddModelsToSpaceBar({
  selectedIds,
  totalSelectableCount,
  onSelectAll,
  onClearSelection,
}: {
  selectedIds: string[]
  totalSelectableCount: number
  onSelectAll: () => void
  onClearSelection: () => void
}) {
  const api = useApi()
  const [spaces, setSpaces] = useState<EditableSpace[]>([])
  const [loadingSpaces, setLoadingSpaces] = useState(false)
  const [loadedSpaces, setLoadedSpaces] = useState(false)
  const [targetSpaceId, setTargetSpaceId] = useState('')
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [addedNotice, setAddedNotice] = useState<{ count: number; spaceId: string; spaceName: string } | null>(null)

  const count = selectedIds.length

  useEffect(() => {
    if (count === 0 || loadedSpaces) return
    let alive = true
    setLoadingSpaces(true)
    api
      .getScenes()
      .then((data) => {
        if (!alive) return
        const editable = (data.scenes || []).filter((s: EditableSpace) => s.relationship !== 'viewer')
        setSpaces(editable)
        if (editable.length > 0 && !targetSpaceId) {
          setTargetSpaceId(editable[0].id)
        }
        setLoadedSpaces(true)
      })
      .catch((err: any) => {
        if (alive) setError(err?.message || 'Could not load spaces')
      })
      .finally(() => {
        if (alive) setLoadingSpaces(false)
      })
    return () => {
      alive = false
    }
  }, [count, loadedSpaces, api, targetSpaceId])

  const handleAdd = async () => {
    if (count === 0 || !targetSpaceId) return
    const targetSpace = spaces.find((s) => s.id === targetSpaceId)
    if (!targetSpace) return

    setAdding(true)
    setError(null)
    setAddedNotice(null)
    try {
      for (let i = 0; i < selectedIds.length; i += BATCH_SIZE) {
        const chunk = selectedIds.slice(i, i + BATCH_SIZE)
        await uploadWithRateLimitRetry(() => api.addModelsToSceneLibrary(targetSpace.id, chunk))
      }
      setAddedNotice({ count: selectedIds.length, spaceId: targetSpace.id, spaceName: targetSpace.name })
      onClearSelection()
    } catch (err: any) {
      setError(
        err?.message === 'pack_disabled'
          ? 'One of the selected catalog packs is disabled.'
          : err?.message === 'payment_required'
            ? 'Purchase paid marketplace models before adding them to a space.'
            : err?.message || 'Could not add models to space.',
      )
    } finally {
      setAdding(false)
    }
  }

  if (count === 0 && !addedNotice) return null

  return (
    <div className="mb-5 space-y-2">
      {addedNotice && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-800/70 bg-emerald-950/30 px-4 py-3 text-sm text-emerald-200"
        >
          <span>
            Added {addedNotice.count} model{addedNotice.count === 1 ? '' : 's'} to{' '}
            <strong className="text-white">{addedNotice.spaceName}</strong>.
          </span>
          <div className="flex items-center gap-3">
            <Link
              href={`/scenes/${addedNotice.spaceId}`}
              className="rounded-md bg-emerald-700/70 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-600"
            >
              Open Space &rarr;
            </Link>
            <button
              type="button"
              onClick={() => setAddedNotice(null)}
              className="text-xs text-emerald-300 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {count > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-700/60 bg-blue-950/30 px-4 py-3">
          <div className="flex items-center gap-3 text-sm">
            <span className="font-medium text-blue-200">
              {count} model{count === 1 ? '' : 's'} selected
            </span>
            {count < totalSelectableCount && (
              <button
                type="button"
                onClick={onSelectAll}
                className="text-xs text-blue-400 hover:text-blue-200"
              >
                Select all ({totalSelectableCount})
              </button>
            )}
            <button
              type="button"
              onClick={onClearSelection}
              className="text-xs text-gray-400 hover:text-white"
            >
              Clear
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {loadingSpaces ? (
              <span className="text-xs text-gray-400">Loading spaces...</span>
            ) : spaces.length === 0 ? (
              <span className="text-xs text-gray-400">Create a space to add these models to it.</span>
            ) : (
              <>
                <select
                  value={targetSpaceId}
                  onChange={(e) => setTargetSpaceId(e.target.value)}
                  disabled={adding}
                  aria-label="Target space"
                  className="rounded-md border border-gray-700 bg-gray-900 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400"
                >
                  {spaces.map((space) => (
                    <option key={space.id} value={space.id}>
                      {space.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handleAdd}
                  disabled={adding || !targetSpaceId}
                  className="rounded-md bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {adding ? 'Adding...' : `Add ${count} to Space`}
                </button>
              </>
            )}
          </div>

          {error && <p className="w-full text-xs text-red-400">{error}</p>}
        </div>
      )}
    </div>
  )
}
