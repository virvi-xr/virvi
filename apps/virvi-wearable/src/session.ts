import { signedFetch } from '~system/SignedFetch'
import { VirviHttpClient } from '@virvixr/client'
import type { RemoteSceneRow } from '@virvixr/shared'

export const DEFAULT_API_URL = 'https://api.virvi.io'
export const DEFAULT_WSS_URL = 'wss://api.virvi.io'

export interface WearableSessionState {
  scenes: RemoteSceneRow[]
  loaded: boolean
  stale: boolean
  error: string | null
}

/**
 * SignedFetch-backed Virvi session for the Decentraland Smart Wearable (LIV-192):
 * - Authenticates via `POST /api/auth/platform` (location-free Decentraland signed fetch).
 * - Polls `GET /api/remote/overview` and retries once after refreshing/re-authenticating on 401.
 * - Keeps last-known rows marked `stale: true` if the server is temporarily unreachable.
 */
export class WearableSession {
  readonly http: VirviHttpClient
  readonly state: WearableSessionState = {
    scenes: [],
    loaded: false,
    stale: false,
    error: null,
  }
  private authenticated = false

  constructor(apiUrl = DEFAULT_API_URL) {
    this.http = new VirviHttpClient(apiUrl)
  }

  private signedAdapter = {
    signedRequest: async (url: string, init: { method: string; headers?: Record<string, string>; body?: string }) => {
      const res = await signedFetch({
        url,
        init: {
          method: init.method,
          headers: init.headers ?? {},
          body: init.body,
        },
      })
      return {
        status: res.status,
        ok: res.ok,
        text: async () => res.body ?? '',
        json: async () => JSON.parse(res.body || '{}'),
      }
    },
  }

  async ensureSignedIn(): Promise<void> {
    if (this.authenticated && this.http.auth.token) return
    await this.http.authenticateWithPlatform(
      {},
      { world: 'decentraland', location: { isPortableExperience: true } },
      this.signedAdapter as any,
      { signedOnly: true },
    )
    this.authenticated = true
  }

  async pollOverview(): Promise<RemoteSceneRow[]> {
    try {
      await this.ensureSignedIn()
      let data: { scenes: RemoteSceneRow[] }
      try {
        data = await this.http.getRemoteOverview()
      } catch (err: any) {
        if (err?.status === 401 || String(err).includes('401')) {
          this.authenticated = false
          await this.ensureSignedIn()
          data = await this.http.getRemoteOverview()
        } else {
          throw err
        }
      }
      this.state.scenes = data.scenes
      this.state.loaded = true
      this.state.stale = false
      this.state.error = null
      return data.scenes
    } catch (err) {
      this.state.stale = true
      this.state.error = err instanceof Error ? err.message : String(err)
      return this.state.scenes
    }
  }

  async saveLastPanel(sceneId: string, panel: string): Promise<void> {
    try {
      await this.ensureSignedIn()
      await this.http.setLastPanel(sceneId, panel)
    } catch {
      // Best-effort preference save
    }
  }
}
