'use client'

import { useEffect, useRef, useState } from 'react'

export interface FloatingToastProps {
  error: string | null
  notice: string | null
  onDismissError?: () => void
  onDismissNotice?: () => void
  /** Auto-dismiss duration for success/status notices in ms (default 8000). */
  noticeDurationMs?: number
  /** Auto-dismiss duration for error alerts in ms (default 12000). */
  errorDurationMs?: number
}

function ToastItem({
  message,
  tone,
  durationMs,
  onDismiss,
}: {
  message: string
  tone: 'success' | 'error'
  durationMs: number
  onDismiss?: () => void
}) {
  const [paused, setPaused] = useState(false)
  const remainingRef = useRef(durationMs)
  const startedAtRef = useRef<number>(Date.now())

  useEffect(() => {
    remainingRef.current = durationMs
  }, [message, durationMs])

  useEffect(() => {
    if (!onDismiss || durationMs <= 0 || paused) return
    startedAtRef.current = Date.now()
    const timer = window.setTimeout(() => {
      onDismiss()
    }, remainingRef.current)
    return () => {
      window.clearTimeout(timer)
      const elapsed = Date.now() - startedAtRef.current
      remainingRef.current = Math.max(400, remainingRef.current - elapsed)
    }
  }, [message, durationMs, paused, onDismiss])

  const isError = tone === 'error'

  return (
    <div
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={`pointer-events-auto flex items-start gap-3 rounded-xl border px-4 py-3.5 text-sm shadow-2xl backdrop-blur-md transition-opacity motion-reduce:transition-none ${
        isError
          ? 'border-red-600/80 bg-red-950/95 text-red-100 shadow-red-950/50'
          : 'border-emerald-600/80 bg-emerald-950/95 text-emerald-100 shadow-emerald-950/50'
      }`}
    >
      <span
        aria-hidden="true"
        className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
          isError ? 'bg-red-500/25 text-red-200' : 'bg-emerald-500/25 text-emerald-200'
        }`}
      >
        {isError ? '!' : '✓'}
      </span>
      <p className="flex-1 leading-relaxed">{message}</p>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={isError ? 'Dismiss error alert' : 'Dismiss notification'}
          className={`-mr-1 -mt-0.5 shrink-0 rounded-md px-1.5 py-0.5 text-base leading-none transition-colors ${
            isError
              ? 'text-red-300 hover:bg-red-900/60 hover:text-white'
              : 'text-emerald-300 hover:bg-emerald-900/60 hover:text-white'
          }`}
        >
          ×
        </button>
      )}
    </div>
  )
}

/**
 * Persistent floating toast stack anchored to the bottom-right viewport corner so alerts and
 * confirmations remain immediately visible regardless of scroll position. Hovering pauses auto-dismiss.
 */
export default function FloatingToast({
  error,
  notice,
  onDismissError,
  onDismissNotice,
  noticeDurationMs = 8000,
  errorDurationMs = 12000,
}: FloatingToastProps) {
  if (!error && !notice) return null
  return (
    <div className="pointer-events-none fixed bottom-5 right-5 z-50 flex w-[min(92vw,28rem)] flex-col gap-2.5">
      {error && (
        <ToastItem
          key={`err:${error}`}
          message={error}
          tone="error"
          durationMs={errorDurationMs}
          onDismiss={onDismissError}
        />
      )}
      {notice && (
        <ToastItem
          key={`ok:${notice}`}
          message={notice}
          tone="success"
          durationMs={noticeDurationMs}
          onDismiss={onDismissNotice}
        />
      )}
    </div>
  )
}
