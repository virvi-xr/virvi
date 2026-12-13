/**
 * Minimal network polyfills for sandboxed runtimes (notably Decentraland's scene runtime),
 * which provide `fetch` and `WebSocket` (sometimes only in lexical scope or with a frozen
 * `globalThis` / shadowed `XMLHttpRequest`) but neither `URL` nor `XMLHttpRequest`.
 * Installed only when missing; native implementations are left alone.
 */

type AnyGlobal = Record<string, any>
export type FetchLike = (url: string, init?: Record<string, unknown>) => Promise<any>

/**
 * Resolves `fetch` from either lexical scope (e.g. Decentraland's WebWorker scene sandbox)
 * or `globalThis`. Returns `null` when unavailable.
 */
export function resolveFetch(): FetchLike | null {
  try {
    if (typeof fetch === 'function') return fetch as unknown as FetchLike
  } catch {
    // ignore
  }
  const g = globalThis as AnyGlobal
  return typeof g.fetch === 'function' ? (g.fetch as FetchLike) : null
}

export class MinimalURL {
  href: string
  protocol: string
  hostname: string
  port: string
  pathname: string
  search: string
  host: string
  origin: string

  constructor(url: string, base?: string) {
    if (base && url.startsWith('/')) url = base.replace(/\/$/, '') + url
    this.href = url
    const m = url.match(/^(https?|wss?):\/\/([^/:?#]+)(:(\d+))?([^?#]*)(\?[^#]*)?/)
    this.protocol = m ? m[1] + ':' : 'https:'
    this.hostname = m ? m[2] : 'localhost'
    this.port = m ? m[4] || '' : ''
    this.pathname = m ? m[5] || '/' : url
    this.search = m ? m[6] || '' : ''
    this.host = this.hostname + (this.port ? ':' + this.port : '')
    this.origin = this.protocol + '//' + this.host
  }

  toString(): string {
    return this.href
  }
}

/** Just enough of XMLHttpRequest for httpie's xhr transport, backed by fetch. */
class FetchXMLHttpRequest {
  status = 0
  statusText = ''
  response: string | null = null
  responseText = ''
  timeout = 0
  withCredentials = false
  onload: (() => void) | null = null
  onerror: ((e: { type: string; message?: string }) => void) | null = null
  ontimeout: ((e: { type: string }) => void) | null = null
  private method = 'GET'
  private url = ''
  private headers: Record<string, string> = {}
  private responseHeaders = ''

  open(method: string, url: string): void {
    this.method = method
    this.url = url
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value
  }

  getAllResponseHeaders(): string {
    return this.responseHeaders
  }

  send(body?: string | null): void {
    const doFetch = resolveFetch()
    if (!doFetch) {
      this.onerror?.({ type: 'error', message: 'fetch is not available' })
      return
    }
    doFetch(this.url, { method: this.method, headers: this.headers, body: body ?? undefined })
      .then(async (res: any) => {
        this.status = res.status
        this.statusText = res.statusText || ''
        const lines: string[] = []
        res.headers?.forEach?.((value: string, key: string) => lines.push(`${key}: ${value}`))
        this.responseHeaders = lines.join('\r\n')
        this.responseText = await res.text()
        this.response = this.responseText
        this.onload?.()
      })
      .catch((err: unknown) => this.onerror?.({ type: 'error', message: String(err) }))
  }
}

export function ensureNetworkPolyfills(): void {
  const g = globalThis as AnyGlobal
  try {
    if (typeof g.URL === 'undefined') g.URL = MinimalURL
  } catch {
    // Frozen/proxied globalThis in sandboxed runtimes
  }
  try {
    if (typeof g.XMLHttpRequest === 'undefined' && resolveFetch()) g.XMLHttpRequest = FetchXMLHttpRequest
  } catch {
    // Frozen/proxied globalThis in sandboxed runtimes (ColyseusManager uses fetch directly)
  }
}
