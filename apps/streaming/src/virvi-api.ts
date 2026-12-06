type FetchFn = (url: string, init?: RequestInit) => Promise<Response>
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

export function createApiClient(opts: { apiUrl: string; webhookKey: string; fetch?: FetchFn; timeoutMs?: number }) {
  if (typeof opts.apiUrl !== 'string' || CONTROL_CHAR_RE.test(opts.apiUrl)) {
    throw new Error('apiUrl must be a valid http(s) URL')
  }
  let parsed: URL
  try {
    parsed = new URL(opts.apiUrl)
  } catch {
    throw new Error('apiUrl must be a valid http(s) URL')
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
    throw new Error('apiUrl must be an http(s) URL without embedded credentials')
  }
  const base = opts.apiUrl.replace(/\/+$/, '')
  const fetchFn: FetchFn = opts.fetch ?? ((u, i) => globalThis.fetch(u, i))
  const timeoutMs = typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 5000
  const headers = { 'Content-Type': 'application/json', ...(opts.webhookKey ? { 'X-Webhook-Key': opts.webhookKey } : {}) }
  const call = (path: string, init: RequestInit = {}) =>
    fetchFn(`${base}${path}`, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) })

  return {
    /** The playback id for 200 { ok: true, playbackId }, else null. Throws on timeout/network errors (callers treat that as "no"). */
    async authorize(streamKey: string): Promise<string | null> {
      const res = await call('/api/streaming/authorize', { method: 'POST', body: JSON.stringify({ streamKey }) })
      if (res.status !== 200) return null
      const body = (await res.json().catch(() => null)) as { ok?: unknown; playbackId?: unknown } | null
      const id = body?.playbackId
      // Used as a folder name: accept only a plain id
      return body?.ok === true && typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : null
    },
    async notify(streamKey: string, status: 'live' | 'offline'): Promise<void> {
      try {
        const res = await call('/api/streaming/webhook', { method: 'POST', body: JSON.stringify({ streamKey, status, timestamp: Date.now() }) })
        if (!res.ok) console.error(`[webhook] Virvi API returned ${res.status}`)
      } catch (err) {
        console.error('[webhook] Failed to notify Virvi API:', err)
      }
    },
    async liveKeys(): Promise<string[]> {
      const res = await call('/api/streaming/live-keys')
      if (!res.ok) throw new Error(`live-keys HTTP ${res.status}`)
      const body = (await res.json()) as { streamKeys?: unknown }
      return Array.isArray(body.streamKeys) ? body.streamKeys.filter((k): k is string => typeof k === 'string') : []
    },
  }
}
