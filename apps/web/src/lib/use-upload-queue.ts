'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { uploadErrorMessage } from './api'
import { UploadQueue, type UploadQueueItem, type UploadQueueSnapshot } from './upload-queue'

export interface UseUploadQueueOptions<T> {
  uploader: (file: File) => Promise<T>
  onItemUploaded?: (item: UploadQueueItem<T>, result: T) => void
  formatError?: (err: unknown) => string
}

export function useUploadQueue<T = unknown>(opts: UseUploadQueueOptions<T>) {
  const uploaderRef = useRef(opts.uploader)
  const onItemUploadedRef = useRef(opts.onItemUploaded)
  const formatErrorRef = useRef(opts.formatError ?? uploadErrorMessage)

  uploaderRef.current = opts.uploader
  onItemUploadedRef.current = opts.onItemUploaded
  formatErrorRef.current = opts.formatError ?? uploadErrorMessage

  const queueRef = useRef<UploadQueue<T> | null>(null)
  if (!queueRef.current) {
    queueRef.current = new UploadQueue<T>((file) => uploaderRef.current(file), {
      onItemUploaded: (item, result) => onItemUploadedRef.current?.(item, result),
      formatError: (err) => formatErrorRef.current(err),
    })
  }

  const [snapshot, setSnapshot] = useState<UploadQueueSnapshot<T>>(() =>
    queueRef.current!.getSnapshot(),
  )
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const queue = queueRef.current!
    const unsub = queue.subscribe(setSnapshot)
    return () => {
      unsub()
      queue.cancel()
    }
  }, [])

  useEffect(() => {
    if (!snapshot.rateLimitedUntil) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [snapshot.rateLimitedUntil])

  const enqueue = useCallback((files: Iterable<File>) => queueRef.current!.enqueue(files), [])
  const cancel = useCallback(() => queueRef.current!.cancel(), [])
  const retryFailed = useCallback(() => queueRef.current!.retryFailed(), [])
  const clear = useCallback(() => queueRef.current!.clear(), [])

  const retryInSeconds = snapshot.rateLimitedUntil
    ? Math.max(1, Math.ceil((snapshot.rateLimitedUntil - now) / 1000))
    : null

  return { snapshot, retryInSeconds, enqueue, cancel, retryFailed, clear }
}
