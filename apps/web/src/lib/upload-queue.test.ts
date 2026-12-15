import { describe, expect, it } from 'vitest'
import { UploadQueue, parseRetryAfterHeader, uploadWithRateLimitRetry } from './upload-queue'

function makeFile(name: string): File {
  return new File(['glb-bytes'], name, { type: 'model/gltf-binary' })
}

function make429(retryAfter?: number) {
  return Object.assign(new Error('Too Many Requests'), {
    status: 429,
    ...(retryAfter !== undefined ? { retryAfter } : {}),
  })
}

describe('parseRetryAfterHeader', () => {
  it('prefers numeric body retryAfter over header', () => {
    expect(parseRetryAfterHeader('30', 12)).toBe(12)
  })
  it('parses integer Retry-After header seconds', () => {
    expect(parseRetryAfterHeader('15')).toBe(15)
    expect(parseRetryAfterHeader(null)).toBeUndefined()
  })
})

describe('uploadWithRateLimitRetry', () => {
  it('waits Retry-After + buffer on 429 and retries until success', async () => {
    const waits: number[] = []
    let attempts = 0

    const result = await uploadWithRateLimitRetry(
      async () => {
        attempts++
        if (attempts < 3) throw make429(attempts === 1 ? 5 : 2)
        return 'ok'
      },
      { retryBufferMs: 500, sleep: async (ms) => { waits.push(ms) } },
    )

    expect(result).toBe('ok')
    expect(attempts).toBe(3)
    expect(waits).toEqual([5500, 2500])
  })

  it('uses exponential backoff when Retry-After is absent', async () => {
    const waits: number[] = []
    let attempts = 0

    await uploadWithRateLimitRetry(
      async () => {
        attempts++
        if (attempts <= 3) throw make429()
        return 'ok'
      },
      { baseBackoffMs: 1000, maxBackoffMs: 10_000, sleep: async (ms) => { waits.push(ms) } },
    )

    expect(waits).toEqual([1000, 2000, 4000])
  })

  it('re-throws non-429 errors immediately without retrying', async () => {
    let attempts = 0
    await expect(
      uploadWithRateLimitRetry(
        async () => {
          attempts++
          throw Object.assign(new Error('too_large'), { status: 413 })
        },
        { sleep: async () => {} },
      ),
    ).rejects.toThrow('too_large')
    expect(attempts).toBe(1)
  })
})

describe('UploadQueue', () => {
  it('uploads sequentially, pauses on 429, and finishes every file', async () => {
    const uploaded: string[] = []
    const waits: number[] = []
    let sawRateLimitedSnapshot = false
    let calls = 0

    const queue = new UploadQueue<string>(
      async (file) => {
        calls++
        if (calls === 3) throw make429(10)
        return `url/${file.name}`
      },
      {
        onItemUploaded: (_item, url) => uploaded.push(url),
        retryOptions: { retryBufferMs: 500, sleep: async (ms) => { waits.push(ms) } },
        now: () => 1_000_000,
      },
    )

    queue.subscribe((snap) => {
      if (snap.rateLimitedUntil === 1_010_500) sawRateLimitedSnapshot = true
    })

    await queue.enqueue([makeFile('a.glb'), makeFile('b.glb'), makeFile('c.glb'), makeFile('d.glb')])

    const snap = queue.getSnapshot()
    expect(uploaded).toEqual(['url/a.glb', 'url/b.glb', 'url/c.glb', 'url/d.glb'])
    expect(waits).toEqual([10_500])
    expect(sawRateLimitedSnapshot).toBe(true)
    expect(snap.active).toBe(false)
    expect(snap.completedCount).toBe(4)
    expect(snap.failedCount).toBe(0)
  })

  it('isolates per-file failures and retries failed items', async () => {
    let failSecond = true
    const uploaded: string[] = []

    const queue = new UploadQueue<string>(
      async (file) => {
        if (file.name === 'bad.glb' && failSecond) {
          throw Object.assign(new Error('transient error'), { status: 500 })
        }
        return file.name
      },
      { onItemUploaded: (_item, name) => uploaded.push(name) },
    )

    await queue.enqueue([makeFile('one.glb'), makeFile('bad.glb'), makeFile('two.glb')])
    expect(uploaded).toEqual(['one.glb', 'two.glb'])
    expect(queue.getSnapshot().failedCount).toBe(1)

    failSecond = false
    await queue.retryFailed()
    expect(uploaded).toEqual(['one.glb', 'two.glb', 'bad.glb'])
    expect(queue.getSnapshot().failedCount).toBe(0)
  })

  it('halts remaining queued files on storage_limit_reached', async () => {
    let attempts = 0
    const queue = new UploadQueue<string>(async () => {
      attempts++
      throw Object.assign(new Error('Storage quota exceeded'), { status: 403, body: { error: 'storage_limit_reached' } })
    })

    await queue.enqueue([makeFile('1.glb'), makeFile('2.glb'), makeFile('3.glb')])
    const snap = queue.getSnapshot()
    expect(attempts).toBe(1)
    expect(snap.failedCount).toBe(1)
    expect(snap.cancelledCount).toBe(2)
    expect(snap.fatalError).toBe('Storage quota exceeded')
  })

  it('cancels an active rate-limit wait immediately', async () => {
    let releaseSleep!: () => void
    const sleepStarted = new Promise<void>((resolve) => { releaseSleep = resolve })

    const queue = new UploadQueue<string>(
      async (file) => {
        if (file.name === '1.glb') return 'ok'
        throw make429(60)
      },
      {
        retryOptions: {
          sleep: (_ms, signal) =>
            new Promise((_resolve, reject) => {
              releaseSleep()
              signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
            }),
        },
      },
    )

    const done = queue.enqueue([makeFile('1.glb'), makeFile('2.glb'), makeFile('3.glb')])
    await sleepStarted
    queue.cancel()
    await done

    const snap = queue.getSnapshot()
    expect(snap.active).toBe(false)
    expect(snap.completedCount).toBe(1)
    expect(snap.cancelledCount).toBe(2)
  })
})
