export type UploadItemStatus = 'queued' | 'uploading' | 'done' | 'failed' | 'cancelled'

export interface UploadQueueItem<T = unknown> {
  id: string
  file: File
  status: UploadItemStatus
  error?: string
  result?: T
}

export interface UploadQueueSnapshot<T = unknown> {
  items: UploadQueueItem<T>[]
  active: boolean
  currentItemId: string | null
  rateLimitedUntil: number | null
  completedCount: number
  failedCount: number
  queuedCount: number
  cancelledCount: number
  totalCount: number
  fatalError: string | null
}

interface ErrorLike {
  status?: number
  retryAfter?: number
  code?: string
  body?: { error?: string; retryAfter?: number }
  message?: string
  name?: string
}

export function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as ErrorLike).name === 'AbortError'
}

export function isRateLimitError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false
  const e = err as ErrorLike
  if (e.status === 429) return true
  if (typeof e.message === 'string' && /too many requests|rate.?limit/i.test(e.message)) return true
  return false
}

export function isFatalBatchError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false
  const e = err as ErrorLike
  const code = e.code ?? e.body?.error ?? e.message
  return e.status === 401 || code === 'storage_limit_reached'
}

export function getRetryAfterSeconds(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined
  const e = err as ErrorLike
  const val = e.retryAfter ?? e.body?.retryAfter
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : undefined
}

export function parseRetryAfterHeader(headerValue: string | null, bodyRetryAfter?: unknown): number | undefined {
  if (typeof bodyRetryAfter === 'number' && Number.isFinite(bodyRetryAfter) && bodyRetryAfter > 0) {
    return Math.ceil(bodyRetryAfter)
  }
  if (headerValue) {
    const trimmed = headerValue.trim()
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const secs = parseFloat(trimmed)
      if (Number.isFinite(secs) && secs > 0) return Math.ceil(secs)
    }
    const ts = Date.parse(trimmed)
    if (!Number.isNaN(ts)) {
      const secs = Math.ceil((ts - Date.now()) / 1000)
      if (secs > 0) return secs
    }
  }
  return undefined
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'))
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export interface RateLimitRetryOptions {
  maxRetries?: number
  retryBufferMs?: number
  baseBackoffMs?: number
  maxBackoffMs?: number
  signal?: AbortSignal
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  onRateLimited?: (waitMs: number, attempt: number) => void
  onResumed?: () => void
}

/**
 * Runs an upload task and automatically waits & retries when the server responds with 429.
 * Non-rate-limit errors are re-thrown immediately.
 */
export async function uploadWithRateLimitRetry<T>(
  task: () => Promise<T>,
  opts: RateLimitRetryOptions = {},
): Promise<T> {
  const maxRetries = opts.maxRetries ?? 8
  const retryBufferMs = opts.retryBufferMs ?? 500
  const baseBackoffMs = opts.baseBackoffMs ?? 2000
  const maxBackoffMs = opts.maxBackoffMs ?? 60_000
  const sleep = opts.sleep ?? abortableSleep

  for (let attempt = 0; ; attempt++) {
    if (opts.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    try {
      return await task()
    } catch (err) {
      if (!isRateLimitError(err) || attempt >= maxRetries) {
        throw err
      }
      const retryAfterSec = getRetryAfterSeconds(err)
      const waitMs =
        retryAfterSec !== undefined
          ? retryAfterSec * 1000 + retryBufferMs
          : Math.min(maxBackoffMs, baseBackoffMs * 2 ** attempt)
      opts.onRateLimited?.(waitMs, attempt + 1)
      await sleep(waitMs, opts.signal)
      opts.onResumed?.()
    }
  }
}

export interface UploadQueueOptions<T> {
  onItemUploaded?: (item: UploadQueueItem<T>, result: T) => void
  formatError?: (err: unknown) => string
  retryOptions?: Omit<RateLimitRetryOptions, 'signal' | 'onRateLimited' | 'onResumed'>
  now?: () => number
}

let nextUploadId = 1

/**
 * Sequential upload queue with automatic 429 rate-limit backoff, per-file error
 * isolation, cancellation, and retry of failed/cancelled items.
 */
export class UploadQueue<T = unknown> {
  private items: UploadQueueItem<T>[] = []
  private active = false
  private currentItemId: string | null = null
  private rateLimitedUntil: number | null = null
  private fatalError: string | null = null
  private abortController: AbortController | null = null
  private drainPromise: Promise<void> | null = null
  private listeners = new Set<(snapshot: UploadQueueSnapshot<T>) => void>()
  private uploader: (file: File) => Promise<T>
  private opts: UploadQueueOptions<T>

  constructor(uploader: (file: File) => Promise<T>, opts: UploadQueueOptions<T> = {}) {
    this.uploader = uploader
    this.opts = opts
  }

  subscribe(listener: (snapshot: UploadQueueSnapshot<T>) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot(): UploadQueueSnapshot<T> {
    let completedCount = 0
    let failedCount = 0
    let queuedCount = 0
    let cancelledCount = 0
    for (const item of this.items) {
      if (item.status === 'done') completedCount++
      else if (item.status === 'failed') failedCount++
      else if (item.status === 'queued') queuedCount++
      else if (item.status === 'cancelled') cancelledCount++
    }
    return {
      items: this.items.map((item) => ({ ...item })),
      active: this.active,
      currentItemId: this.currentItemId,
      rateLimitedUntil: this.rateLimitedUntil,
      completedCount,
      failedCount,
      queuedCount,
      cancelledCount,
      totalCount: this.items.length,
      fatalError: this.fatalError,
    }
  }

  enqueue(files: Iterable<File>): Promise<void> {
    const incoming = Array.from(files)
    if (incoming.length === 0) return Promise.resolve()

    if (!this.active && this.items.every((i) => i.status === 'done')) {
      this.items = []
    }
    this.fatalError = null

    for (const file of incoming) {
      this.items.push({
        id: `upload-${nextUploadId++}`,
        file,
        status: 'queued',
      })
    }
    this.emit()
    return this.startIfIdle()
  }

  retryFailed(): Promise<void> {
    let requeued = 0
    for (const item of this.items) {
      if (item.status === 'failed' || item.status === 'cancelled') {
        item.status = 'queued'
        item.error = undefined
        requeued++
      }
    }
    if (requeued === 0) return Promise.resolve()
    this.fatalError = null
    this.emit()
    return this.startIfIdle()
  }

  cancel(): void {
    if (!this.active) return
    this.abortController?.abort()
    for (const item of this.items) {
      if (item.status === 'queued') {
        item.status = 'cancelled'
      }
    }
    this.rateLimitedUntil = null
    this.emit()
  }

  clear(): void {
    if (this.active) return
    this.items = []
    this.fatalError = null
    this.rateLimitedUntil = null
    this.emit()
  }

  private emit(): void {
    const snap = this.getSnapshot()
    for (const listener of this.listeners) {
      listener(snap)
    }
  }

  private startIfIdle(): Promise<void> {
    if (this.drainPromise) return this.drainPromise
    this.drainPromise = this.drain().finally(() => {
      this.drainPromise = null
    })
    return this.drainPromise
  }

  private async drain(): Promise<void> {
    this.active = true
    this.abortController = new AbortController()
    const signal = this.abortController.signal
    const now = this.opts.now ?? Date.now
    const formatError =
      this.opts.formatError ?? ((err: unknown) => (err instanceof Error ? err.message : 'Upload failed'))
    this.emit()

    try {
      while (!signal.aborted) {
        const next = this.items.find((i) => i.status === 'queued')
        if (!next) break

        next.status = 'uploading'
        next.error = undefined
        this.currentItemId = next.id
        this.emit()

        try {
          const result = await uploadWithRateLimitRetry(() => this.uploader(next.file), {
            ...this.opts.retryOptions,
            signal,
            onRateLimited: (waitMs) => {
              this.rateLimitedUntil = now() + waitMs
              this.emit()
            },
            onResumed: () => {
              this.rateLimitedUntil = null
              this.emit()
            },
          })

          next.status = 'done'
          next.result = result
          this.rateLimitedUntil = null
          this.opts.onItemUploaded?.({ ...next }, result)
          this.emit()
        } catch (err) {
          this.rateLimitedUntil = null
          if (isAbortError(err) || signal.aborted) {
            next.status = 'cancelled'
            for (const item of this.items) {
              if (item.status === 'queued') item.status = 'cancelled'
            }
            this.emit()
            break
          }

          const message = formatError(err)
          next.status = 'failed'
          next.error = message

          if (isFatalBatchError(err)) {
            this.fatalError = message
            for (const item of this.items) {
              if (item.status === 'queued') item.status = 'cancelled'
            }
            this.emit()
            break
          }

          this.emit()
        }
      }
    } finally {
      this.active = false
      this.currentItemId = null
      this.rateLimitedUntil = null
      this.abortController = null
      this.emit()
    }
  }
}
