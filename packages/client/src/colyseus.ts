import { Client, Room } from 'colyseus.js'
import { ensureNetworkPolyfills, MinimalURL, resolveFetch } from './polyfills.js'

class ColyseusHttpError extends Error {
  constructor(public code: number, message: string) {
    super(message)
    this.name = 'ServerError'
  }
}

/**
 * Replaces colyseus.js's internal `httpie` (XMLHttpRequest) transport with a direct `fetch`
 * transport so matchmaking works in Decentraland's browser WebWorker and QuickJS sandboxes
 * where `XMLHttpRequest` is undefined, shadowed, or blocked on `globalThis`.
 */
function installFetchHttpTransport(client: Client): void {
  const http = (client as any).http
  if (!http) return

  http.request = async function fetchRequest(
    method: 'get' | 'post' | 'put' | 'del',
    path: string,
    options: { headers?: Record<string, string>; body?: string } = {},
  ) {
    const fetchFn = resolveFetch()
    if (!fetchFn) {
      throw new ColyseusHttpError(0, 'fetch is not available in this runtime')
    }

    const url = (client as any).getHttpEndpoint(path)
    const opts = typeof http.getOptions === 'function' ? http.getOptions({ ...options }) : { ...options }
    const verb = method === 'del' ? 'DELETE' : method.toUpperCase()

    let res: any
    try {
      res = await fetchFn(url, {
        method: verb,
        headers: opts.headers ?? {},
        body: opts.body,
      })
    } catch (e: any) {
      throw new ColyseusHttpError(0, e?.message || String(e))
    }

    const text = typeof res.text === 'function' ? await res.text() : ''
    let data: unknown = text
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        // Non-JSON response body
      }
    }

    const headers: Record<string, string> = {}
    res.headers?.forEach?.((value: string, key: string) => {
      headers[key.toLowerCase()] = value
    })

    if (res.status < 200 || res.status >= 300) {
      const msg =
        (data && typeof data === 'object' && 'error' in data && typeof (data as { error?: unknown }).error === 'string'
          ? (data as { error: string }).error
          : null) ||
        res.statusText ||
        text ||
        `HTTP ${res.status}`
      throw new ColyseusHttpError(res.status, msg)
    }

    return {
      statusCode: res.status,
      statusMessage: res.statusText || '',
      headers,
      data,
    }
  }
}

function parseEndpointSettings(wssUrl: string): { hostname: string; pathname: string; port: number; secure: boolean } {
  const u = new MinimalURL(wssUrl)
  const secure = u.protocol === 'https:' || u.protocol === 'wss:'
  const port = Number(u.port || (secure ? 443 : 80))
  return {
    hostname: u.hostname,
    pathname: u.pathname === '/' ? '' : u.pathname,
    port,
    secure,
  }
}

export class ColyseusManager {
  private client: Client | null = null
  private room: Room | null = null
  private messageHandlers: Map<string, Set<(message: unknown) => void>> = new Map()
  private leaveHandlers: Set<(code: number) => void> = new Set()

  connect(wssUrl: string): void {
    // Keep polyfills for any callers that expect URL/XMLHttpRequest, and pass pre-parsed
    // endpoint settings + replace Client.http.request with native fetch so colyseus.js never
    // relies on global `URL` or `XMLHttpRequest` in sandboxed Decentraland browser workers.
    ensureNetworkPolyfills()
    const client = new Client(parseEndpointSettings(wssUrl))
    installFetchHttpTransport(client)
    this.client = client
  }

  async joinSceneRoom(sceneId: string, joinOptions: Record<string, unknown> = {}): Promise<Room> {
    if (!this.client) throw new Error('Not connected — call connect() first')

    const room = await this.client.joinOrCreate('virvi_scene', {
      sceneId,
      ...joinOptions,
    })
    this.room = room

    // A dropped connection forgets the room, so getRoom()/isConnected() see it as gone. An intentional
    // leaveRoom() has already cleared it, so it doesn't count as a drop.
    room.onLeave((code: number) => {
      if (this.room !== room) return
      this.room = null
      for (const handler of this.leaveHandlers) {
        try { handler(code) } catch { /* swallow */ }
      }
    })

    // Re-register any handlers that were set before joining
    for (const [type, handlers] of this.messageHandlers) {
      for (const handler of handlers) {
        this.room.onMessage(type, handler)
      }
    }

    return this.room
  }

  leaveRoom(): void {
    if (this.room) {
      this.room.leave()
      this.room = null
    }
  }

  getRoom(): Room | null {
    return this.room
  }

  /** In a room whose connection is open (colyseus.js 0.15 `room.connection.isOpen`). */
  isConnected(): boolean {
    return !!this.room && !!this.room.connection?.isOpen
  }

  send(type: string, data: unknown): void {
    if (!this.room) throw new Error('Not in a room')
    this.room.send(type, data)
  }

  onMessage(type: string, handler: (message: unknown) => void): void {
    // Store handler so it can be re-registered on reconnect
    if (!this.messageHandlers.has(type)) {
      this.messageHandlers.set(type, new Set())
    }
    this.messageHandlers.get(type)!.add(handler)

    // If already in a room, register immediately
    if (this.room) {
      this.room.onMessage(type, handler)
    }
  }

  /** Called when the room's connection drops (not after leaveRoom()); kept across rejoins. */
  onLeave(handler: (code: number) => void): void {
    this.leaveHandlers.add(handler)
  }
}
