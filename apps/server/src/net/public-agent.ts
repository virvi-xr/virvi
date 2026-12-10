/**
 * An undici Agent whose connect step resolves the host itself and refuses private addresses, so the address it
 * connects to is the one it checked (no DNS rebinding between assertPublicHttpUrl and the connection).
 */
import { Agent } from 'undici'
import { defaultLookup, isPrivateAddress, isPrivateHostname } from './public-url.js'

export type Lookup = (host: string) => Promise<string[]>

export function guardedAgent(lookup: Lookup = defaultLookup, opts: { allowPrivate?: () => boolean } = {}): Agent {
  return new Agent({
    connect: {
      lookup: (host: string, options: any, cb: any) => {
        if (!opts.allowPrivate?.() && isPrivateHostname(host)) {
          return cb(new Error(`Refusing non-public host ${host}`))
        }
        lookup(host).then(
          (addresses) => {
            if (!opts.allowPrivate?.() && (addresses.length === 0 || addresses.some(isPrivateAddress))) {
              return cb(new Error(`Refusing non-public address for ${host}`))
            }
            const family = (a: string) => (a.includes(':') ? 6 : 4)
            if (options?.all) cb(null, addresses.map((address) => ({ address, family: family(address) })))
            else cb(null, addresses[0], family(addresses[0]))
          },
          (err) => cb(err),
        )
      },
    },
  })
}

export interface BoundedReadableResponse {
  headers: { get(name: string): string | null }
  body: {
    getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(reason?: unknown): Promise<unknown>; releaseLock(): void }
    cancel(reason?: unknown): Promise<unknown>
  } | null
}

/**
 * Streams a fetch/undici response body up to `maxBytes`, aborting early if either the declared
 * `Content-Length` or the streamed byte count exceeds `maxBytes` (preventing chunked-response OOM).
 * Returns `null` if the body is missing, empty, or exceeds `maxBytes`.
 */
export async function readBoundedResponseBytes(res: BoundedReadableResponse, maxBytes: number): Promise<Buffer | null> {
  if (!res.body || maxBytes <= 0) {
    await res.body?.cancel().catch(() => {})
    return null
  }
  const lenHeader = res.headers.get('content-length')
  if (lenHeader !== null) {
    const trimmed = lenHeader.trim()
    const declared = Number(trimmed)
    if (!/^\d+$/.test(trimmed) || !Number.isFinite(declared) || declared === 0 || declared > maxBytes) {
      await res.body.cancel().catch(() => {})
      return null
    }
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (total === 0) return null
  return Buffer.concat(chunks, total)
}
