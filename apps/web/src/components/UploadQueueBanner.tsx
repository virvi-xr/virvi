'use client'
import type { UploadQueueSnapshot } from '@/lib/upload-queue'

export function UploadQueueBanner<T>({
  snapshot,
  retryInSeconds,
  onCancel,
  onRetryFailed,
  onDismiss,
  compact = false,
}: {
  snapshot: UploadQueueSnapshot<T>
  retryInSeconds: number | null
  onCancel: () => void
  onRetryFailed: () => void
  onDismiss: () => void
  compact?: boolean
}) {
  if (snapshot.totalCount === 0) return null

  const {
    items,
    active,
    currentItemId,
    completedCount,
    failedCount,
    cancelledCount,
    totalCount,
    fatalError,
  } = snapshot

  const currentItem = currentItemId ? items.find((i) => i.id === currentItemId) : null
  const failedItems = items.filter((i) => i.status === 'failed')
  const finishedCount = completedCount + failedCount
  const progressPct = totalCount > 0 ? Math.round((finishedCount / totalCount) * 100) : 0
  const hasRetryable = !active && (failedCount > 0 || cancelledCount > 0)

  let headline: string
  if (active && retryInSeconds !== null) {
    headline = `Rate limit reached — resuming in ${retryInSeconds}s (${completedCount} of ${totalCount} uploaded)`
  } else if (active && currentItem) {
    headline = `Uploading ${Math.min(finishedCount + 1, totalCount)} of ${totalCount}: ${currentItem.file.name}`
  } else if (active) {
    headline = `Uploading ${completedCount} of ${totalCount}...`
  } else if (failedCount > 0 || cancelledCount > 0) {
    const parts: string[] = []
    if (failedCount > 0) parts.push(`${failedCount} failed`)
    if (cancelledCount > 0) parts.push(`${cancelledCount} cancelled`)
    headline = `Uploaded ${completedCount} of ${totalCount} (${parts.join(', ')})`
  } else {
    headline = `Uploaded ${completedCount} file${completedCount === 1 ? '' : 's'}`
  }

  const borderTone =
    active && retryInSeconds !== null
      ? 'border-amber-700/70 bg-amber-950/30'
      : !active && (failedCount > 0 || cancelledCount > 0)
        ? 'border-red-800/70 bg-red-950/20'
        : !active
          ? 'border-emerald-800/60 bg-emerald-950/20'
          : 'border-blue-800/60 bg-gray-900'

  return (
    <div role="status" className={`rounded-lg border ${borderTone} ${compact ? 'p-3 text-xs' : 'mb-5 p-4 text-sm'}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="truncate font-medium text-gray-100">{headline}</p>
        <div className="flex shrink-0 items-center gap-2">
          {active && (
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md bg-gray-800 px-2.5 py-1 text-xs text-gray-300 hover:bg-gray-700 hover:text-white"
            >
              Cancel
            </button>
          )}
          {hasRetryable && (
            <button
              type="button"
              onClick={onRetryFailed}
              className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-500"
            >
              Retry {failedCount + cancelledCount}
            </button>
          )}
          {!active && (
            <button
              type="button"
              onClick={onDismiss}
              className="rounded-md bg-gray-800 px-2.5 py-1 text-xs text-gray-400 hover:bg-gray-700 hover:text-white"
            >
              Dismiss
            </button>
          )}
        </div>
      </div>

      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-gray-800">
        <div
          className={`h-full transition-all duration-200 ${
            retryInSeconds !== null
              ? 'bg-amber-500'
              : !active && failedCount > 0
                ? 'bg-red-500'
                : !active
                  ? 'bg-emerald-500'
                  : 'bg-blue-500'
          }`}
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {fatalError && <p className="mt-2 text-xs text-red-400">{fatalError}</p>}

      {failedItems.length > 0 && (
        <ul className="mt-2 max-h-32 space-y-1 overflow-y-auto text-xs text-red-300">
          {failedItems.map((item) => (
            <li key={item.id} className="truncate" title={`${item.file.name}: ${item.error}`}>
              <span className="font-medium text-red-200">{item.file.name}</span>
              {item.error ? `: ${item.error}` : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
