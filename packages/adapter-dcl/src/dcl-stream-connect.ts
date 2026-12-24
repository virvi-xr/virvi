// Starts the Decentraland stream watch (LIV-245 part 2) for a connected scene: wires dcl-stream-watch.ts to the runtime.
import { engine } from '@dcl/sdk/ecs'
import type { Virvi } from '@virvixr/core'
import { isDclStream } from '@virvixr/shared'
import { DclStreamWatch, gatekeeperUrl, parseKeyTimes } from './dcl-stream-watch.js'

interface SignedRequester {
  signedRequest(url: string, init: { method: string; body: string; headers?: Record<string, string> }): Promise<{ status: number; body: string }>
}

const started = new WeakMap<object, DclStreamWatch>()

export function startDclStreamWatch(virvi: Virvi, adapter: SignedRequester, opts: { isStaff(): boolean }): void {
  if (started.has(virvi)) return
  const watch = new DclStreamWatch({
    hasDclScreen: () => {
      const part = virvi.binding?.worldPart
      if (part && part.id !== part.source) return false
      const configs = (virvi.storage as any)?.videos?.configs ?? {}
      return Object.values(configs).some((c: any) => c && c.enableLiveStream === true && isDclStream(c.liveSrc))
    },
    activeStreams: async () => {
      try {
        const { getActiveVideoStreams } = await import('~system/CommsApi' as any)
        if (typeof getActiveVideoStreams !== 'function') return null
        const res = await getActiveVideoStreams({})
        return Array.isArray(res?.streams) ? res.streams : []
      } catch {
        return null // an older runtime without it
      }
    },
    send: (type, message) => virvi.sendToRoom(type, message),
    isStaff: () => opts.isStaff(),
    fetchKeyTimes: async () => {
      let baseUrl: string | undefined
      try {
        const { getRealm } = await import('~system/Runtime' as any)
        const info = (await getRealm({}))?.realmInfo
        if (info?.isPreview) return null
        baseUrl = info?.baseUrl
      } catch { /* realm unknown: Genesis City's gatekeeper */ }
      const res = await adapter.signedRequest(gatekeeperUrl(baseUrl), { method: 'GET', body: '' })
      return res.status === 200 ? parseKeyTimes(res.body) : null
    },
  })
  started.set(virvi, watch)
  engine.addSystem((dt: number) => watch.tick(dt))
}
