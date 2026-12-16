import type { Scene, AuthProof, EditArea, VirviPlatformAdapter, AnalyticsSceneRef, SceneLibraryItemData, AdServeRequest, AdServeResponse, AdEventBatch, PublicRaffle, RaffleMode, RaffleStatus, VisitorBeat, VisitorGiveaway } from '@virvixr/shared'
import type { AuthResponse, MediaAsset } from './types.js'
import { VirviAuth } from './auth.js'

export type SetupStatus =
  | { state: 'eligible' }
  /** `hudLatest`: the newest published @virvixr/dcl; `virviDeploys`: whether a Virvi redeploy can update it (LIV-13). */
  /** `editAreas`: a tenant (LIV-32), 'viewer' to older HUDs, who may edit inside these areas. */
  | { state: 'member'; sceneId: string; role: 'host' | 'cohost' | 'editor' | 'viewer'; editAreas?: EditArea[]; hudLatest?: string; virviDeploys?: boolean }
  | { state: 'taken'; host: string; sceneId?: string }
  /** `sceneId` is present when the location is set up — visitors connect content-only. */
  | { state: 'none'; sceneId?: string }
  | { state: 'unavailable' }

export interface SceneRoleEntry {
  wallet: string
  role: 'cohost' | 'editor' | 'viewer'
  /** An editor limited to an area (LIV-32), or null. */
  area?: EditArea | null
  userId: string | null
  displayName?: string | null
  createdAt?: string
}

/** One file in the signed-in user's Images & Video (`GET /api/media`). */
export interface MediaLibraryAsset {
  id: string
  filename: string
  contentType: string
  publicUrl: string | null
  sizeBytes: number
}

/** One file in a scene's library (`GET /api/scenes/:sceneId/library`). */
export type SceneLibraryItem = SceneLibraryItemData

/** A companion upload code: the page link (for this computer or a phone) and a QR image of it. */
export type UploadToken = { code: string; uploadUrl: string; qrUrl: string; expiresAt: string; maxUploads: number }

/** The fields of a host's raffle row the in-world Raffle tab reads (the server sends more). */
export interface HostRaffleSummary {
  id: string
  name: string
  prize: string
  status: RaffleStatus
  entryCount: number
}

/** The fields PATCH /api/raffles/:raffleId takes; leave a field out to keep it. */
export interface RafflePatch {
  name?: string
  prize?: string
  rules?: string | null
  winnersCount?: number
  mode?: RaffleMode
  minPresentMinutes?: number | null
  autoSnapshotMinutes?: number | null
}

export class VirviHttpClient {
  private baseUrl: string
  public auth: VirviAuth

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl
    this.auth = new VirviAuth()
  }

  /**
   * Retrying after a 401 is safe only because every 401 the server sends comes before the route writes
   * anything (auth preHandler or an early check). Keep it that way.
   *
   * Signs in again when a request gets a 401 (an in-world scene pass lasts 15 min and has no refresh token).
   * Set by Virvi after platform sign-in; called at most once per request, shared by concurrent requests.
   */
  reauthenticate: (() => Promise<void>) | null = null

  /** Sent with every request, under the caller's own headers (the HUD's edit protocol, x-virvi-hud-protocol). */
  defaultHeaders: Record<string, string> = {}
  private reauthInFlight: Promise<void> | null = null

  private async _fetch<T>(path: string, options: RequestInit = {}, retried = false): Promise<T> {
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.startsWith('/\\') || /[\x00-\x1f\x7f]/.test(path)) {
      throw new Error(`Invalid API path: ${path}`)
    }
    const sentToken = this.auth.token
    const url = `${this.baseUrl}${path}`
    const headers: Record<string, string> = {
      // Only with a body: the server refuses an empty body labelled as JSON (bodyless DELETEs)
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...this.defaultHeaders,
      ...this.auth.getAuthHeader(),
      ...(options.headers as Record<string, string> || {}),
    }
    const res = await fetch(url, { ...options, headers })
    if (res.status === 401 && !retried && this.reauthenticate && path !== '/api/auth/platform') {
      if (await this.signInAgain(sentToken)) return this._fetch<T>(path, options, true)
    }
    if (!res.ok) {
      const body = await res.text()
      throw new Error(`HTTP ${res.status}: ${body}`)
    }
    if (res.status === 204) return undefined as T
    return res.json() as Promise<T>
  }

  /** Run the re-auth hook, shared by every caller while one is in flight (the 401 retry and timed renewals). */
  renewSession(): Promise<void> {
    if (!this.reauthenticate) return Promise.reject(new Error('No re-auth hook'))
    this.reauthInFlight ??= this.reauthenticate().finally(() => { this.reauthInFlight = null })
    return this.reauthInFlight
  }

  /** True when there is a new token to retry with. A token already replaced by another request counts. */
  private async signInAgain(sentToken: string | null): Promise<boolean> {
    if (this.auth.token !== sentToken) return true
    try {
      await this.renewSession()
    } catch {
      return false
    }
    return this.auth.token !== sentToken
  }

  // Auth
  async register(email: string, password: string, displayName: string): Promise<AuthResponse> {
    const data = await this._fetch<AuthResponse>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, displayName }),
    })
    this.auth.setTokens(data.accessToken, data.refreshToken)
    return data
  }

  async login(email: string, password: string): Promise<AuthResponse> {
    const data = await this._fetch<AuthResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    })
    this.auth.setTokens(data.accessToken, data.refreshToken)
    return data
  }

  async refreshToken(): Promise<{ accessToken: string }> {
    if (!this.auth.refreshToken) throw new Error('No refresh token')
    const data = await this._fetch<{ accessToken: string }>('/api/auth/refresh', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.auth.refreshToken}` },
    })
    this.auth.token = data.accessToken
    return data
  }

  /**
   * Authenticate with the Virvi server using platform credentials.
   *
   * If the adapter supports signedRequest (e.g., DCL's signedFetch), the request
   * is made through the adapter so cryptographic auth headers are included.
   * The server then verifies the AuthChain to prove the wallet identity.
   *
   * Falls back to regular fetch with proof in body for other platforms.
   */
  async authenticateWithPlatform(
    proof: AuthProof,
    platformData: Record<string, unknown>,
    adapter?: VirviPlatformAdapter,
    /**
     * Re-signing an existing pass: signed request only, and an answer that isn't a pass for `keepSceneId`
     * (guest, visitor, another scene) never replaces the current tokens.
     */
    opts: { signedOnly?: boolean; keepSceneId?: string } = {},
  ): Promise<AuthResponse> {
    const path = '/api/auth/platform'
    const body = JSON.stringify({ ...platformData })

    // If the adapter can make signed requests, use that path
    // This sends the DCL AuthChain headers which the server verifies
    if (adapter?.signedRequest) {
      try {
        const response = await adapter.signedRequest(`${this.baseUrl}${path}`, {
          method: 'POST',
          body,
        })

        if (response.status < 200 || response.status >= 300) {
          throw new Error(`HTTP ${response.status}: ${response.body}`)
        }

        const data = JSON.parse(response.body) as AuthResponse
        if (opts.signedOnly && (data as { guest?: boolean }).guest) throw new Error('Re-sign returned a guest session')
        if (opts.keepSceneId && data.scene?.sceneId !== opts.keepSceneId) throw new Error('Re-sign did not bind the same scene')
        this.auth.setTokens(data.accessToken, data.refreshToken)
        return data
      } catch (err) {
        if (opts.signedOnly) throw err
        // If signedRequest fails, fall through to regular fetch
        console.log('[VirviHttpClient] signedRequest failed, falling back to regular fetch:', err)
      }
    }

    if (opts.signedOnly) throw new Error('Re-sign needs a signed request')
    // Fallback: regular fetch with proof in body (unverified)
    const data = await this._fetch<AuthResponse>(path, {
      method: 'POST',
      body: JSON.stringify({ proof, ...platformData }),
    })
    this.auth.setTokens(data.accessToken, data.refreshToken)
    return data
  }

  // Scenes
  /**
   * Ask whether the signed-in wallet may set up this location, without creating an account.
   * Any failure counts as "not eligible, not known".
   */
  /** `unavailable`: Decentraland could not answer; worth retrying (unlike a plain "not eligible"). */
  async checkAnalyticsClaimSigned(
    locationKey: string,
    adapter: VirviPlatformAdapter,
  ): Promise<{ eligible: boolean; known: boolean; unavailable?: boolean }> {
    if (!adapter.signedRequest) return { eligible: false, known: false }
    try {
      const res = await adapter.signedRequest(`${this.baseUrl}/api/analytics/claims/check-signed`, {
        method: 'POST',
        body: JSON.stringify({ locationKey }),
      })
      if (res.status < 200 || res.status >= 300) return { eligible: false, known: false }
      const data = JSON.parse(res.body)
      return data.unavailable
        ? { eligible: !!data.eligible, known: !!data.known, unavailable: true }
        : { eligible: !!data.eligible, known: !!data.known }
    } catch {
      return { eligible: false, known: false }
    }
  }

  /** Ads to show in this scene's ad spaces. Any failure is `null` (spaces fall back or hide). */
  async getAds(adapter: VirviPlatformAdapter, req: AdServeRequest): Promise<AdServeResponse | null> {
    if (!adapter.signedRequest) return null
    try {
      const res = await adapter.signedRequest(`${this.baseUrl}/api/ads/serve`, { method: 'POST', body: JSON.stringify(req) })
      if (res.status !== 200) return null
      return JSON.parse(res.body) as AdServeResponse
    } catch {
      return null
    }
  }

  /** Report ad view events. `ok` only when the server accepted the batch; `status` 0 when there was no response. */
  async sendAdEvents(adapter: VirviPlatformAdapter, batch: AdEventBatch): Promise<{ ok: boolean; status: number }> {
    if (!adapter.signedRequest) return { ok: false, status: 0 }
    try {
      const res = await adapter.signedRequest(`${this.baseUrl}/api/ads/events`, { method: 'POST', body: JSON.stringify(batch) })
      return { ok: res.status >= 200 && res.status < 300, status: res.status }
    } catch {
      return { ok: false, status: 0 }
    }
  }

  /** What the in-world HUD should offer this signed-in wallet at this location. Failures count as "none". */
  async getSetupStatus(scene: AnalyticsSceneRef, adapter: VirviPlatformAdapter): Promise<SetupStatus> {
    if (!adapter.signedRequest) return { state: 'none' }
    try {
      const res = await adapter.signedRequest(`${this.baseUrl}/api/setup/status`, { method: 'POST', body: JSON.stringify({ scene }) })
      if (res.status < 200 || res.status >= 300) return { state: 'none' }
      return JSON.parse(res.body) as SetupStatus
    } catch {
      return { state: 'none' }
    }
  }

  /** Public: the Virvi scene set up at a location key (`gc:x,y` / `world:name.eth`), or null. Used for guests (no signed fetch). */
  async getSceneForLocation(locationKey: string): Promise<string | null> {
    try {
      const res = await fetch(`${this.baseUrl}/api/setup/scene?location=${encodeURIComponent(locationKey)}`)
      if (!res.ok) return null
      const data = (await res.json()) as { sceneId?: unknown }
      return typeof data?.sceneId === 'string' && data.sceneId ? data.sceneId : null
    } catch {
      return null
    }
  }

  /** One-press setup: the signed-in wallet becomes host of a new Virvi scene for this location. */
  async setUpHere(scene: AnalyticsSceneRef, adapter: VirviPlatformAdapter): Promise<{ sceneId: string } | { error: string; host?: string; status: number }> {
    if (!adapter.signedRequest) return { error: 'signed_request_unavailable', status: 0 }
    try {
      const res = await adapter.signedRequest(`${this.baseUrl}/api/setup`, { method: 'POST', body: JSON.stringify({ scene }) })
      const data = res.body ? JSON.parse(res.body) : {}
      if (res.status >= 200 && res.status < 300) return { sceneId: data.sceneId }
      return { error: data.error || 'setup_failed', host: data.host, status: res.status }
    } catch (err) {
      return { error: String(err), status: 0 }
    }
  }

  /**
   * A local preview asks its owner to allow editing here (Decentraland signed fetch). Answers the dashboard page that
   * approves it. Throws `HTTP <status>: <body>` on a refusal (403 preview_only / guest, 404 scene_not_found, 429).
   */
  async requestPreviewApproval(sceneId: string, adapter: VirviPlatformAdapter): Promise<{ approveUrl: string; expiresAt: string }> {
    if (!adapter.signedRequest) throw new Error('signed_request_unavailable')
    const res = await adapter.signedRequest(`${this.baseUrl}/api/preview/requests`, { method: 'POST', body: JSON.stringify({ sceneId }) })
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}: ${res.body}`)
    const data = JSON.parse(res.body) as { approveUrl?: unknown; expiresAt?: unknown }
    if (typeof data?.approveUrl !== 'string' || !data.approveUrl) throw new Error('No approve link in the answer')
    return { approveUrl: data.approveUrl, expiresAt: String(data.expiresAt ?? '') }
  }

  async getSceneRoles(sceneId: string): Promise<{ host: { userId: string; displayName: string | null; wallets: string[] }; roles: SceneRoleEntry[] }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/roles`)
  }

  async getDclPublishStatus(sceneId: string): Promise<{ destination: null | { id: string; world: string; mode: 'virvi' | 'sign'; status: string; granted: boolean; pending: number; publishUrl: string } }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/dcl/publish-status`)
  }

  async addSceneRole(sceneId: string, wallet: string, role: 'cohost' | 'editor' | 'viewer'): Promise<{ role: SceneRoleEntry }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/roles`, { method: 'POST', body: JSON.stringify({ wallet, role }) })
  }

  async removeSceneRole(sceneId: string, wallet: string): Promise<void> {
    await this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/roles/${encodeURIComponent(wallet)}`, { method: 'DELETE' })
  }

  async transferHost(sceneId: string, wallet: string): Promise<{ host: string }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/transfer-host`, { method: 'POST', body: JSON.stringify({ wallet }) })
  }

  async createHandoff(): Promise<{ code: string; expiresAt: string }> {
    return this._fetch('/api/auth/handoff', { method: 'POST', body: '{}' })
  }

  // Raffles (LIV-55)
  /** The scene's running raffle, and the caller's entry. */
  async getCurrentRaffle(sceneId: string): Promise<{ raffle: PublicRaffle | null; myEntry: { entered: true; won: boolean } | null; canEnter: boolean; reason?: 'guest' | 'closed' }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/raffle/current`)
  }

  async enterRaffle(raffleId: string, consentVersion: number): Promise<{ entry: { entered: true; won: boolean } }> {
    return this._fetch(`/api/raffles/${encodeURIComponent(raffleId)}/entry`, { method: 'POST', body: JSON.stringify({ consentVersion }) })
  }

  async withdrawRaffle(raffleId: string): Promise<void> {
    await this._fetch(`/api/raffles/${encodeURIComponent(raffleId)}/entry`, { method: 'DELETE' })
  }

  /** Counts the entrant as present; the server accepts one every few seconds at most. */
  async raffleCheckIn(raffleId: string): Promise<void> {
    await this._fetch(`/api/raffles/${encodeURIComponent(raffleId)}/presence`, { method: 'POST', body: '{}' })
  }

  /** Host: the scene's raffles, newest first, with their entry counts. */
  async listRaffles(sceneId: string): Promise<{ raffles: HostRaffleSummary[] }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/raffles`)
  }

  /** Host: one raffle with its entries (names, wallets, time present), snapshots and draws. */
  async getRaffleDetail(raffleId: string): Promise<{ raffle: HostRaffleSummary; entries: { id: string; lastSeenAt: string | null; secondsPresent: number }[] }> {
    return this._fetch(`/api/raffles/${encodeURIComponent(raffleId)}`)
  }

  /** Host: edit a draft or open raffle (any of the create fields; the mode can't change after a snapshot). */
  async updateRaffle(raffleId: string, patch: RafflePatch): Promise<{ raffle: HostRaffleSummary }> {
    return this._fetch(`/api/raffles/${encodeURIComponent(raffleId)}`, { method: 'PATCH', body: JSON.stringify(patch) })
  }

  /** Host actions: `open`, `snapshot`, `draw` and `close` each POST to /api/raffles/:id/<action>. */
  async raffleAction(raffleId: string, action: 'open' | 'snapshot' | 'draw' | 'close'): Promise<any> {
    return this._fetch(`/api/raffles/${encodeURIComponent(raffleId)}/${encodeURIComponent(action)}`, { method: 'POST', body: '{}' })
  }

  // BEATs (LIV-11). Errors carry the server's code in the message, like every other call.
  /** The scene's BEAT for the card (null when there is none), with the caller's claim. */
  async currentBeat(sceneId: string): Promise<{ beat: VisitorBeat | null }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/beat/current`)
  }

  /** Opt in to having attendance tracked for the BEAT. */
  async trackBeat(sceneId: string, beatId: string, consentVersion: number): Promise<{ beat: VisitorBeat }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/beat/${encodeURIComponent(beatId)}/track`, { method: 'POST', body: JSON.stringify({ consentVersion }) })
  }

  /** Counts the visitor as present; the server accepts one every few seconds at most. */
  async beatCheckIn(sceneId: string, beatId: string): Promise<{ beat: VisitorBeat }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/beat/${encodeURIComponent(beatId)}/checkin`, { method: 'POST', body: '{}' })
  }

  async claimBeat(sceneId: string, beatId: string): Promise<{ beat: VisitorBeat }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/beat/${encodeURIComponent(beatId)}/claim`, { method: 'POST', body: '{}' })
  }

  async stopTrackingBeat(sceneId: string, beatId: string): Promise<void> {
    await this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/beat/${encodeURIComponent(beatId)}/track`, { method: 'DELETE' })
  }

  // Automatic giveaways (LIV-194), the visitor side. Errors carry the server's code in the message, like the BEAT calls.
  /** The scene's giveaway for the card (null when there is none), with the caller's claim. */
  async currentGiveaway(sceneId: string): Promise<{ giveaway: VisitorGiveaway | null }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/giveaway/current`)
  }

  /** Consent to the giveaway: from then on time in the scene counts toward claiming. */
  async trackGiveaway(sceneId: string, giveawayId: string, consentVersion: number): Promise<{ giveaway: VisitorGiveaway }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/giveaway/${encodeURIComponent(giveawayId)}/track`, { method: 'POST', body: JSON.stringify({ consentVersion }) })
  }

  async giveawayCheckIn(sceneId: string, giveawayId: string): Promise<{ giveaway: VisitorGiveaway }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/giveaway/${encodeURIComponent(giveawayId)}/checkin`, { method: 'POST', body: '{}' })
  }

  async claimGiveaway(sceneId: string, giveawayId: string): Promise<{ giveaway: VisitorGiveaway }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/giveaway/${encodeURIComponent(giveawayId)}/claim`, { method: 'POST', body: '{}' })
  }

  /** Withdraw consent before claiming (409 claimed once claimed). */
  async stopGiveaway(sceneId: string, giveawayId: string): Promise<void> {
    await this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/giveaway/${encodeURIComponent(giveawayId)}/track`, { method: 'DELETE' })
  }

  async getScenes(): Promise<{ scenes: Scene[] }> {
    return this._fetch('/api/scenes')
  }

  /** Scene presets (LIV-84): blank, or a copy of `fromPresetId`. */
  async createPreset(sceneId: string, name: string, fromPresetId?: string): Promise<{ preset: { id: string; name: string } }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/presets`, {
      method: 'POST',
      body: JSON.stringify(fromPresetId ? { name, fromPresetId } : { name }),
    })
  }

  async renamePreset(presetId: string, name: string): Promise<{ preset: { id: string; name: string } }> {
    return this._fetch(`/api/presets/${encodeURIComponent(presetId)}`, { method: 'PATCH', body: JSON.stringify({ name }) })
  }

  /** The scene's preset schedules, recent runs and live status, with the next switch (LIV-86). */
  async getPresetSchedules(sceneId: string): Promise<{
    schedules: { id: string; presetId: string; nextRuns: string[]; skippedRuns?: string[] }[]
    status: { nextSwitch: { at: string; presetId: string | null; scheduleId: string } | null }
  }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/preset-schedules`)
  }

  /** Skip one upcoming run of a schedule (the next one when `occurrenceStart` is left out). */
  async skipPresetScheduleRun(scheduleId: string, occurrenceStart?: string): Promise<{ skipped: string }> {
    return this._fetch(`/api/preset-schedules/${encodeURIComponent(scheduleId)}/skip`, { method: 'POST', body: JSON.stringify(occurrenceStart ? { occurrenceStart } : {}) })
  }

  async unskipPresetScheduleRun(scheduleId: string, occurrenceStart: string): Promise<void> {
    await this._fetch(`/api/preset-schedules/${encodeURIComponent(scheduleId)}/skip?occurrenceStart=${encodeURIComponent(occurrenceStart)}`, { method: 'DELETE' })
  }

  /** Make a preset live: everyone in the scene switches to it. */
  async activatePreset(presetId: string): Promise<{ activePresetId: string }> {
    return this._fetch(`/api/presets/${encodeURIComponent(presetId)}/activate`, { method: 'POST', body: '{}' })
  }

  async getScene(sceneId: string): Promise<{ scene: Scene }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}`)
  }

  async createScene(name: string, description?: string): Promise<{ scene: Scene; preset: any }> {
    return this._fetch('/api/scenes', {
      method: 'POST',
      body: JSON.stringify({ name, description }),
    })
  }

  // Images & Video
  async getMedia(): Promise<{ assets: MediaLibraryAsset[] }> {
    return this._fetch('/api/media')
  }

  // Scene library (works with an in-world scene pass, unlike /api/media)
  async getSceneLibrary(sceneId: string): Promise<{ items: SceneLibraryItem[] }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/library`)
  }

  async uploadToSceneLibrary(
    sceneId: string,
    file: { filename: string; contentType: string; data: string },
  ): Promise<{ item: SceneLibraryItem }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/library/upload`, {
      method: 'POST',
      body: JSON.stringify(file),
    })
  }

  async renameSceneLibraryItem(sceneId: string, id: string, name: string): Promise<{ item: SceneLibraryItem }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/library/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    })
  }

  async removeFromSceneLibrary(sceneId: string, id: string): Promise<void> {
    await this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/library/${encodeURIComponent(id)}`, { method: 'DELETE' })
  }

  /** Companion upload token; the server requires `sceneId` (and scene.edit) for scene passes. */
  async createUploadToken(
    sceneId: string,
    opts: { maxUploads?: number; expiresInMinutes?: number; kinds?: ('image' | 'model' | 'video' | 'audio')[] } = {},
  ): Promise<{ token: UploadToken }> {
    return this._fetch('/api/upload-tokens', {
      method: 'POST',
      body: JSON.stringify({ sceneId, maxUploads: 10, expiresInMinutes: 30, ...opts }),
    })
  }

  // Elements
  async createElement(presetId: string, data: Record<string, unknown>): Promise<{ element: any }> {
    return this._fetch(`/api/presets/${encodeURIComponent(presetId)}/elements`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  async updateElement(elementId: string, data: Record<string, unknown>): Promise<{ element: any }> {
    return this._fetch(`/api/elements/${encodeURIComponent(elementId)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
  }

  /** The streams a screen in this scene can play: the scene owner's and your own (never a stream key). */
  async getSceneStreams(sceneId: string): Promise<{ streams: { id: string; name: string; hlsPlaylistUrl: string; live: boolean; mine: boolean }[] }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/streams`)
  }

  /** Community streams a screen can fall back to (LIV-163), up to this scene's rating limit. */
  async listCommunityStreams(): Promise<{ streams: { id: string; name: string; rating: string; live: boolean }[] }> {
    return this._fetch('/api/community-streams')
  }

  /** Turn a video screen's live stream on or off. */
  async setElementLive(elementId: string, enabled: boolean): Promise<{ element: any }> {
    return this._fetch(`/api/elements/${encodeURIComponent(elementId)}/live`, { method: 'POST', body: JSON.stringify({ enabled }) })
  }

  /** A Schedule-mode screen's showings, with their next shows (`upcoming`, ISO times; LIV-87). */
  async listShowings(elementId: string): Promise<{ showings: any[] }> {
    return this._fetch(`/api/elements/${encodeURIComponent(elementId)}/showings`)
  }

  /** Host controls (LIV-87): delay the next show by `minutes`, end the one on now, or play it now. */
  async controlShowing(showingId: string, control: 'delay' | 'end' | 'play-now', minutes?: number): Promise<unknown> {
    return this._fetch(`/api/showings/${encodeURIComponent(showingId)}/${encodeURIComponent(control)}`, { method: 'POST', body: JSON.stringify(control === 'delay' ? { minutes } : {}) })
  }

  async deleteElement(elementId: string): Promise<void> {
    await this._fetch(`/api/elements/${encodeURIComponent(elementId)}`, { method: 'DELETE' })
  }

  /** Duplicate an element (new element + offset instances) or add a duplicated instance to the same element. */
  async duplicateElement(
    elementId: string,
    opts?: {
      mode?: 'element' | 'instance'
      offset?: { x: number; y: number; z: number }
      position?: { x: number; y: number; z: number }
      rotation?: { x: number; y: number; z: number }
      scale?: { x: number; y: number; z: number }
    },
  ): Promise<{ element?: any; instance?: any }> {
    return this._fetch(`/api/elements/${encodeURIComponent(elementId)}/duplicate`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    })
  }

  // Instances
  async createInstance(elementId: string, data: Record<string, unknown>): Promise<{ instance: any }> {
    return this._fetch(`/api/elements/${encodeURIComponent(elementId)}/instances`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  /** Delete every instance of an element; the element stays (LIV-12). */
  async deleteElementInstances(elementId: string): Promise<{ deleted: number }> {
    return this._fetch(`/api/elements/${encodeURIComponent(elementId)}/instances`, { method: 'DELETE' })
  }

  async updateInstance(instanceId: string, data: Record<string, unknown>): Promise<{ instance: any }> {
    return this._fetch(`/api/instances/${encodeURIComponent(instanceId)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
  }

  /** Duplicate a specific placed instance on its parent element, optionally from an unsaved transform draft. */
  async duplicateInstance(
    instanceId: string,
    data?: {
      position?: { x: number; y: number; z: number }
      rotation?: { x: number; y: number; z: number }
      scale?: { x: number; y: number; z: number }
      offset?: { x: number; y: number; z: number }
    },
  ): Promise<{ instance: any }> {
    return this._fetch(`/api/instances/${encodeURIComponent(instanceId)}/duplicate`, {
      method: 'POST',
      body: JSON.stringify(data ?? {}),
    })
  }

  // ── Open Mic (LIV-288 HUD integration) ──────────────────────────────────

  /** Active or upcoming public Open Mic snapshot for a scene (no auth required). */
  async getActiveOpenMic(sceneId: string): Promise<{ openMic: import('@virvixr/shared').PublicOpenMicSnapshot | null }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/open-mic/active`)
  }

  /** Crew list of series, sessions and video screens for a scene. */
  async listSceneOpenMic(sceneId: string): Promise<{ series: any[]; sessions: any[]; videoScreens: Array<{ id: string; name: string }> }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/open-mic`)
  }

  /** Create a one-off or recurring Open Mic series from the HUD. */
  async createOpenMicSeries(sceneId: string, body: Record<string, unknown>): Promise<{ series: any; sessions: any[] }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/open-mic/series`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }

  /** Full crew console (all slots, preview URLs, ingest status, messages). */
  async getOpenMicConsole(sessionId: string): Promise<import('@virvixr/shared').OpenMicConsoleSnapshot> {
    return this._fetch(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/console`)
  }

  /** Performer backstage pass (own slot, stream key, countdown, scoped messages). */
  async getOpenMicBackstage(sessionId: string): Promise<import('@virvixr/shared').OpenMicBackstageSnapshot> {
    return this._fetch(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/backstage`)
  }

  /** Self-service performer sign-up for an Open Mic session. */
  async signUpOpenMic(sessionId: string, body: { stageName: string; setTitle?: string; requestedMinutes?: number }): Promise<{ slot: any }> {
    return this._fetch(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/signup`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }

  /** Drop caller's own slot (auto-promotes next waitlist performer). */
  async cancelOpenMicSlot(sessionId: string): Promise<{ cancelled: boolean; promotedSlotId: string | null }> {
    return this._fetch(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/my-slot`, { method: 'DELETE' })
  }

  /** Self-service mode (LIV-305): start caller's own slot when next in line. */
  async startOwnOpenMicSlot(sessionId: string): Promise<{ slot: any; serverNow: string }> {
    return this._fetch(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/my-slot/start`, {
      method: 'POST',
      body: JSON.stringify({}),
    })
  }

  /** Self-service mode (LIV-305): end caller's own live set and advance next performer on deck. */
  async endOwnOpenMicSlot(sessionId: string): Promise<{ slot: any; nextUpSlotId: string | null; serverNow: string }> {
    return this._fetch(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/my-slot/end`, {
      method: 'POST',
      body: JSON.stringify({}),
    })
  }

  /** Crew: change session phase (scheduled -> soundcheck -> live -> ended). */
  async setOpenMicSessionStatus(sessionId: string, status: string): Promise<{ session: any }> {
    return this._fetch(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    })
  }

  /** Crew: toggle soundcheck passed and/or move performer on deck (mints RTMP key). */
  async openMicSoundcheck(sessionId: string, slotId: string, body: { passed?: boolean; moveOnDeck?: boolean }): Promise<{ slot: any }> {
    return this._fetch(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/slots/${encodeURIComponent(slotId)}/soundcheck`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }

  /** Crew: cut performer live to stage & start server-synced countdown. */
  async openMicGoLive(sessionId: string, slotId: string): Promise<{ slot: any; serverNow: string }> {
    return this._fetch(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/slots/${encodeURIComponent(slotId)}/go-live`, {
      method: 'POST',
      body: '{}',
    })
  }

  /** Crew: update slot status (skip / completed / queued / waitlist / on_deck) or approval. */
  async openMicSlotStatus(sessionId: string, slotId: string, body: { status?: string; approved?: boolean }): Promise<{ slot: any }> {
    return this._fetch(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/slots/${encodeURIComponent(slotId)}/status`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }

  /** Crew: reorder lineup slot positions. */
  async openMicReorder(sessionId: string, slotIds: string[]): Promise<{ ok: boolean }> {
    return this._fetch(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/reorder`, {
      method: 'POST',
      body: JSON.stringify({ slotIds }),
    })
  }

  /** Crew: control live countdown timer (extend, pause, resume, end_set). */
  async openMicTimer(sessionId: string, action: 'extend' | 'pause' | 'resume' | 'end_set', minutes?: number): Promise<any> {
    return this._fetch(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/timer`, {
      method: 'POST',
      body: JSON.stringify(action === 'extend' ? { action, minutes: minutes ?? 2 } : { action }),
    })
  }

  /** Crew or performer: send backstage chat or 1-click crew cue. */
  async openMicSendMessage(
    sessionId: string,
    body: { slotId?: string | null; kind?: 'chat' | 'cue'; cueCode?: string; body?: string },
  ): Promise<{ message: any }> {
    return this._fetch(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/messages`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }

  /** Smart wearable / remote HUD: list scenes where the caller has a role with live presence & stats (LIV-192). */
  async getRemoteOverview(): Promise<{ scenes: import('@virvixr/shared').RemoteSceneRow[] }> {
    return this._fetch('/api/remote/overview')
  }

  /** Smart wearable / remote HUD: remember the last open HUD panel per scene for seamless hand-off (LIV-192). */
  async setLastPanel(sceneId: string, panel: string): Promise<void> {
    await this._fetch('/api/remote/last-panel', {
      method: 'PUT',
      body: JSON.stringify({ sceneId, panel }),
    })
  }

  // ── Virvi City Zoned Buildings (admin-only in-world visual overlay & reconfigure) ──

  async listSceneCityBuildings(sceneId: string): Promise<{ buildings: any[] }> {
    return this._fetch(`/api/scenes/${encodeURIComponent(sceneId)}/city-buildings`)
  }

  async updateCityBuilding(
    buildingId: string,
    body: {
      zone?: string
      area?: { minX: number; maxX: number; minZ: number; maxZ: number; minY?: number; maxY?: number }
      zoneRules?: { allowAudio?: boolean; allowVideo?: boolean; allowModels?: boolean; allowImages?: boolean; maxItems?: number }
    },
  ): Promise<{ building: any }> {
    return this._fetch(`/api/city/buildings/${encodeURIComponent(buildingId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    })
  }
}
