import type { Virvi } from '@virvixr/core'
import type { VirviInitConfig } from '@virvixr/shared'
import type { DclAdapter } from './DclAdapter.js'

const API = 'https://api.virvi.io'
const CAST = 'https://comms-gatekeeper.decentraland.org/cast/generate-stream-link'
const POLL_MS = 60_000
const started = new WeakSet<Virvi>()
const slug = (id: string) => typeof id === 'string' && id.length <= 48 && /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(id)

type Adapter = Pick<DclAdapter, 'signedOnlyRequest' | 'getPlatformUser' | 'registerSystem' | 'unregisterSystem'>

async function currentWorld(): Promise<string | null> {
  const { getRealm } = await import('~system/Runtime' as any)
  const realm = (await getRealm({}))?.realmInfo
  if (realm?.isPreview !== false || typeof realm.realmName !== 'string' || typeof realm.baseUrl !== 'string') return null
  const name = realm.realmName.toLowerCase()
  if (!/^[a-z0-9.-]+\.eth$/.test(name)) return null
  const base = realm.baseUrl.toLowerCase().replace(/\/$/, '')
  const host = 'https://worlds-content-server.decentraland.org'
  const path = '/world/' + name
  return base === host || base === host + path || base === 'https://gateway.decentraland.org/worlds-content-server' + path
    ? name : null
}

// A reused link retains its original deadline. Never infer a fresh lifetime or
// send a Speaker URL, a wallet, or any of the other Gatekeeper response fields.
function grant(body: string) {
  const response = JSON.parse(body)
  const key = response?.streamingKey
  const iso = response?.expiresAt
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{8,512}$/.test(key) || typeof iso !== 'string') return
  const expiresAt = Date.parse(iso)
  if (!Number.isFinite(expiresAt) || new Date(expiresAt).toISOString() !== iso) return
  const remaining = expiresAt - Date.now()
  if (remaining <= 0 || remaining > 4 * 86_400_000 + POLL_MS) return
  return { key, expiresAt }
}

/**
 * The World owner opts in on Virvi. Each loaded part can then refresh its own
 * grant while its host is connected, even without a HUD or anyone on its parcels.
 * This uses the signed-only transport. Ordinary signedRequest retries unsigned.
 */
export function startDclCastRelay(
  virvi: Virvi, adapter: Adapter, config: Partial<VirviInitConfig> = {}, discoveredHostScene?: string,
): void {
  if (started.has(virvi) || (config.env && config.env !== 'prod') ||
      (config.apiUrl && config.apiUrl !== API) || (config.wssUrl && config.wssUrl !== 'wss://api.virvi.io')) return
  const scene = config.sceneId || discoveredHostScene
  if (!scene || !virvi.binding?.worldPart) return
  const http = virvi.httpClient
  const host = virvi.user?.id
  function isHost() {
    const editing = virvi.editingStatus
    // The automatic setup flow receives the role from setup/status instead of the scene sign-in.
    if (!editing) return discoveredHostScene === scene
    return editing.state === 'on' && editing.role === 'host' && !editing.preview && !editing.editAreas?.length
  }
  if (!isHost()) return

  function endpoint() {
    const binding = virvi.binding
    const part = binding?.worldPart
    const user = virvi.user as Virvi['user'] & { isTrial?: boolean }
    if (!part || virvi.connectionState !== 'connected' || virvi.sceneId !== scene || binding.sceneId !== scene ||
        !host || user?.id !== host || user.isTrial || user.role === 'trial' || host.startsWith('guest:') ||
        virvi.httpClient !== http || !isHost()) return
    if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(part.setupId) ||
        !slug(part.id) || !slug(part.source)) return
    return API + '/api/dcl/cast-relay/' + part.setupId + '/' + part.id
  }

  async function identity() {
    const [world, player] = await Promise.all([currentWorld(), adapter.getPlatformUser()])
    if (!world || player.isGuest || !player.walletAddress || !/^0x[a-f0-9]{40}$/i.test(player.walletAddress)) return
    return world + '/' + player.walletAddress.toLowerCase()
  }

  let generation = 0
  let busy = false
  let due = 0
  async function pair(url: string, pass: number) {
    const binding = virvi.binding
    const current = () => pass === generation && binding === virvi.binding && endpoint() === url
    const signer = await identity()
    if (!signer || !current()) return
    const check = await adapter.signedOnlyRequest(url, { method: 'GET', body: '' })
    if (check.status !== 200 || JSON.parse(check.body)?.pair !== true || !current()) return
    if (await identity() !== signer || !current()) return
    const reply = await adapter.signedOnlyRequest(CAST, { method: 'GET', body: '' })
    if (reply.status !== 200 || !current()) return
    if (await identity() !== signer || !current()) return
    const credentials = grant(reply.body)
    if (credentials) await adapter.signedOnlyRequest(url, { method: 'POST', body: JSON.stringify(credentials) })
  }

  function poll() {
    if (busy || Date.now() < due) return
    const url = endpoint()
    if (!url) return
    busy = true
    void pair(url, generation).catch(() => {
      // Signed responses may contain private credentials. Retry quietly on the next check.
    }).finally(() => {
      due = Date.now() + POLL_MS
      busy = false
    })
  }

  started.add(virvi)
  const unsubscribe = virvi.onStateChange(state => {
    if (state !== 'connected') generation++
    if (state === 'idle') {
      adapter.unregisterSystem(poll)
      unsubscribe()
      started.delete(virvi)
    }
  })
  adapter.registerSystem(poll)
}
