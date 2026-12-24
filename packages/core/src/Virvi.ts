import type { EntityHandle, PublicDraw, PublicRaffle, SceneLibraryChangeData, TransformData, TransformDraftData, VirviPlatformAdapter, VirviInitConfig, VirviStorage as VirviStorageType, HUDRenderer, BudgetLimits, Scene, EditingStatus } from '@virvixr/shared'
import { SceneState } from './state/SceneState.js'
import { WidgetManager, type WidgetState } from './managers/WidgetManager.js'
import { BEAT_CONSENT_VERSION, GIVEAWAY_CONSENT_VERSION, type AvailableBeat, type AvailableGiveaway, HUD_PROTOCOL_HEADER, HUD_VERSION_HEADER, RAFFLE_CONSENT_VERSION } from '@virvixr/shared'
import { VirviHttpClient, ColyseusManager, type RafflePatch } from '@virvixr/client'
import { SceneManager } from './SceneManager.js'
import { VirviStorageImpl } from './storage.js'
import type { Selected } from './transform/session.js'
import { EventBus } from './events/EventBus.js'
import { AdHost } from './ads/host.js'

import type { KioskClick } from './managers/KioskManager.js'
import type { DrawnType } from './CustomRendering.js'
import { setRuleClickSender } from './managers/click.js'

/** LIV-158: (type, element, instance?): `instance` is set when the event is about one placed copy. */
export type ElementListener = (type: DrawnType, element: Record<string, any>, instance?: Record<string, any>) => void

/** LIV-158: what changed in storage. `type` and `id` are null for a whole preset arriving. */
export interface StorageChange {
  action: 'init' | 'create' | 'update' | 'upsert' | 'delete'
  type: string | null
  id: string | null
  instance: boolean
}

/** Who sent a message (LIV-158), as the server saw them. */
export interface MessageSender {
  /** The sender's connection in the room: stable while they stay. */
  sessionId: string
  userId: string | null
  wallet: string | null
  /** Not signed in with a checked wallet or Virvi account. */
  guest: boolean
  /** A host, co-host or editor of the scene. */
  staff: boolean
}

// Default API URLs by environment
const API_URLS: Record<string, string> = {
  dev: 'http://localhost:3010',
  staging: 'https://api.staging.virvi.io',
  prod: 'https://api.virvi.io',
}
export function resolveApiUrl(config: Partial<VirviInitConfig> = {}): string {
  const env = config.env || 'prod'
  return config.apiUrl || API_URLS[env] || API_URLS.prod
}

const WSS_URLS: Record<string, string> = {
  dev: 'ws://localhost:3010',
  staging: 'wss://api.staging.virvi.io',
  prod: 'wss://api.virvi.io',
}

export type VirviConnectionState =
  | 'idle'
  | 'authenticating'
  | 'authenticated'
  | 'discovering_scene'
  | 'scene_ready'
  | 'connecting'
  | 'connected'
  | 'error'

export interface VirviStateListener {
  (state: VirviConnectionState, detail?: Record<string, unknown>): void
}

export class Virvi {
  private adapter: VirviPlatformAdapter
  private http: VirviHttpClient
  private colyseus: ColyseusManager
  private sceneManager: SceneManager
  /** Serves and measures the scene's ads; started once the scene has loaded. */
  private ads: AdHost
  /** Core event emitter (also carries transform_draft / transform_draft_end / transform_held). */
  public readonly events: EventBus
  private userMessageHandlers: Map<string, (data: unknown, from: MessageSender | null) => void> = new Map()
  private stateListeners: Set<VirviStateListener> = new Set()
  private handlersRegistered = false
  private _connectionState: VirviConnectionState = 'idle'
  private _sceneId: string | null = null
  private _user: { id: string; displayName?: string; email?: string; role: string } | null = null
  private _scenes: Scene[] = []
  private wssUrl: string = ''
  /** Saves waiting for the server's scene_preset_update_ack, by instance sk. */
  private pendingSaves = new Map<string, { resolve: () => void; reject: (err: Error) => void; deadline: number }>()
  /** Frame system timing pending saves out (platforms have no timers here); null when none are pending. */
  private saveTimeoutSystem: ((dt: number) => void) | null = null
  private static SAVE_TIMEOUT_MS = 5000
  public storage: VirviStorageType
  /** The scene's shared state (LIV-158): get, set, delete, on. */
  public readonly state: SceneState
  public hud: any | null = null // HUDManager — typed as any to avoid hard dep on @virvixr/hud

  constructor(adapter: VirviPlatformAdapter) {
    this.adapter = adapter
    this.http = new VirviHttpClient('')
    this.colyseus = new ColyseusManager()
    this.events = new EventBus()
    this.storage = VirviStorageImpl.create()
    // Reads this.http at call time: authenticate() replaces the client
    this.ads = new AdHost({
      adapter,
      getAds: (elementIds) => this.http.getAds(adapter, { elementIds }),
      postEvents: (batch) => this.http.sendAdEvents(adapter, batch),
    })
    this.sceneManager = new SceneManager(adapter, this.storage, this.events, this.ads)
    // Click rules (LIV-196): a click on an item a rule starts from goes to the room
    setRuleClickSender((elementId) => {
      if (!this.colyseus.isConnected()) return
      try { this.colyseus.send('rule_click', { elementId }) } catch { /* not in a room */ }
    })
    this.state = new SceneState({
      send: (type, message) => {
        if (!this.colyseus.isConnected()) return false
        try { this.colyseus.send(type, message); return true } catch { return false }
      },
      registerSystem: (fn) => adapter.registerSystem(fn),
      unregisterSystem: (fn) => adapter.unregisterSystem(fn),
    })
  }

  private _binding: { sceneId: string | null; locationId: string | null; worldPart?: import('@virvixr/shared').WorldPartBinding } | null = null
  private _editingStatus: EditingStatus | null = null
  /** What the last sign-in used, so `signInAgain()` repeats it and a changed binding reconnects the same way. */
  private signInConfig: VirviInitConfig | null = null
  private connectOpts: { source?: 'scene' | 'wearable'; hud?: boolean; renderContent?: boolean } | undefined
  private signInAgainInFlight: Promise<void> | null = null
  private analytics: import('./analytics/collector.js').Collector | null = null
  /** LIV-192: false for content-free remote clients (smart wearable) that manage a scene without rendering it. */
  private renderContent = true
  private roomMessageListeners = new Map<string, Set<(msg: unknown) => void>>()

  /** Subscribe to raw Colyseus room messages (used by content-free clients like the smart wearable). */
  onRoomMessage(type: string, cb: (msg: unknown) => void): () => void {
    let set = this.roomMessageListeners.get(type)
    if (!set) {
      set = new Set()
      this.roomMessageListeners.set(type, set)
    }
    set.add(cb)
    return () => {
      set!.delete(cb)
      if (set!.size === 0) this.roomMessageListeners.delete(type)
    }
  }

  private fanOutRoomMessage(type: string, msg: unknown): void {
    const set = this.roomMessageListeners.get(type)
    if (!set) return
    for (const cb of set) {
      try { cb(msg) } catch { /* listener error */ }
    }
  }

  get connectionState(): VirviConnectionState { return this._connectionState }
  get sceneId(): string | null { return this._sceneId }
  get user(): typeof this._user { return this._user }
  get scenes(): Scene[] { return this._scenes }
  get httpClient(): VirviHttpClient { return this.http }
  /** The scene the server bound this sign-in to (in-world scene pass), or null when unbound / not signed in. */
  get binding(): { sceneId: string | null; locationId: string | null; worldPart?: import('@virvixr/shared').WorldPartBinding } | null { return this._binding }
  /** The server's editing status from the last sign-in: null until signed in, or when the server sent none.
   * (`editing` is the transform-editing API.) */
  get editingStatus(): EditingStatus | null { return this._editingStatus }

  onStateChange(listener: VirviStateListener): () => void {
    this.stateListeners.add(listener)
    return () => this.stateListeners.delete(listener)
  }

  private setState(state: VirviConnectionState, detail?: Record<string, unknown>): void {
    this._connectionState = state
    for (const listener of this.stateListeners) {
      try { listener(state, detail) } catch { /* swallow */ }
    }
  }

  /**
   * Full initialization — authenticate, discover/create scene, connect Colyseus.
   * If sceneId is provided, connects directly. If not, discovers or creates one.
   */
  async init(config: VirviInitConfig): Promise<VirviStorageType> {
    // Phase 1: Authenticate (also sets up http client and wssUrl)
    await this.authenticate(config)

    // Phase 2: Discover or use provided sceneId
    if (config.sceneId) {
      this._sceneId = config.sceneId
      this.setState('scene_ready', { sceneId: config.sceneId })
    } else {
      await this.discoverOrCreateScene()
    }

    if (!this._sceneId) {
      throw new Error('No scene available — could not discover or create one')
    }

    // Phase 3: Connect to Colyseus and load scene
    return this.connectToScene(this._sceneId)
  }

  /** Renew the 15 min scene pass a little before it expires, while this sign-in is current; retry soon after a failure. */
  private static RENEW_MS = 10 * 60_000
  private static RENEW_RETRY_MS = 30_000
  /** Frame system checking the clock (platforms have no timers here); null when nothing is scheduled. */
  private renewSystem: ((dt: number) => void) | null = null
  /** The room couldn't check a renewed pass (`auth_unavailable`, a database error): send it again after these waits,
   * the last one repeating, until the room acks it (M-9). */
  static ROOM_RENEW_BACKOFF_MS = [2_000, 5_000, 15_000, 30_000, 60_000]
  private roomRenewSystem: ((dt: number) => void) | null = null
  private roomRenewAttempts = 0

  private retryRoomRenewal(): void {
    const waits = Virvi.ROOM_RENEW_BACKOFF_MS
    const due = Date.now() + waits[Math.min(this.roomRenewAttempts, waits.length - 1)]
    this.roomRenewAttempts++
    this.stopRoomRenewRetry()
    const system = (_dt: number) => {
      if (Date.now() < due) return
      this.stopRoomRenewRetry()
      const token = this.http?.auth.token
      try {
        if (token && this.colyseus.getRoom()) this.colyseus.send('auth_renew', { sessionToken: token })
      } catch {}
    }
    this.roomRenewSystem = system
    this.adapter.registerSystem(system)
  }

  private stopRoomRenewRetry(): void {
    if (this.roomRenewSystem) this.adapter.unregisterSystem(this.roomRenewSystem)
    this.roomRenewSystem = null
  }

  private async signInWithPlatform(http: VirviHttpClient, config: VirviInitConfig, renew = false, rebind = false): Promise<void> {
    const [platformUser, sceneInfo, environment] = await Promise.all([
      this.adapter.getPlatformUser(),
      this.adapter.getSceneInfo(),
      this.adapter.getEnvironment(),
    ])

    const authProof = await this.adapter.getAuthProof()
    const authResponse = await http.authenticateWithPlatform(authProof, {
      sceneId: config.sceneId || sceneInfo.sceneId || undefined,
      user: platformUser as unknown as Record<string, unknown>,
      world: this.adapter.capabilities.platformName,
      location: sceneInfo as unknown as Record<string, unknown>,
      environment: environment as unknown as Record<string, unknown>,
    }, this.adapter, rebind ? { signedOnly: true } : renew ? { signedOnly: true, keepSceneId: this._binding?.sceneId ?? undefined } : {})

    // A sign-in on a replaced client (authenticate() ran again) must not overwrite the newer one.
    if (http !== this.http) return
    const before = this._binding?.sceneId ?? null
    this._user = authResponse.user as any
    this._binding = authResponse.scene ?? null
    this._editingStatus = authResponse.editing ?? null
    if (!renew && !rebind) return
    // A rebind that isn't a pass for the same scene (the waiting poll's visitor pass, or a scene that changed, whose
    // room runSignInAgain leaves): the room would refuse it, so it isn't sent
    if (rebind && (before === null || this._binding?.sceneId !== before)) return
    // The room checks the pass's expiry too: hand it the new one.
    try {
      if (this.colyseus.getRoom()) this.colyseus.send('auth_renew', { sessionToken: http.auth.token })
    } catch {}
  }

  /** Re-sign the pass: signed request only, and only a pass for the same scene replaces it (see the HTTP client's keepSceneId). */
  private renewPass(http: VirviHttpClient, config: VirviInitConfig): Promise<void> {
    return this.signInWithPlatform(http, config, true)
  }

  /**
   * Sign in again with the same config (the HUD calls this after the owner approves a local preview).
   * Replaces `binding` and `editingStatus` with a fresh server answer; when the bound scene changed, the room is
   * left and, if a scene is still bound, re-established for it. An unchanged scene keeps its connection.
   * Overlapping calls share one sign-in. A failure rejects and leaves the previous state untouched.
   */
  signInAgain(): Promise<void> {
    this.signInAgainInFlight ??= this.runSignInAgain().finally(() => { this.signInAgainInFlight = null })
    return this.signInAgainInFlight
  }

  private async runSignInAgain(): Promise<void> {
    const http = this.http
    const config = this.signInConfig
    if (!http || !config) throw new Error('Not signed in')
    const before = this._binding?.sceneId ?? null
    await this.signInWithPlatform(http, config, true, true)
    if (http !== this.http) return
    const after = this._binding?.sceneId ?? null
    if (after === before) return
    this.leaveBoundRoom()
    if (after) {
      if (!before) this.scheduleRenewal(http, config)
      await this.connectToScene(after, this.connectOpts)
    } else {
      this.stopRenewal()
      this._sceneId = null
      this.setState('authenticated', { user: this._user as any })
    }
  }

  /** Leave the room for a scene that is no longer bound: what a dropped room and destroy() do for it. */
  private leaveBoundRoom(): void {
    this.ads.stop()
    this.stopRoomRenewRetry()
    this.roomRenewAttempts = 0
    this.failSaves('not_connected')
    this.state.failAll('not_connected')
    this.colyseus.leaveRoom()
  }

  private scheduleRenewal(http: VirviHttpClient, config: VirviInitConfig): void {
    this.stopRenewal()
    let due = Date.now() + Virvi.RENEW_MS
    let busy = false
    const system = (_dt: number) => {
      if (busy || Date.now() < due) return
      if (http !== this.http || !this.binding?.sceneId) return this.stopRenewal()
      busy = true
      // Shared with the 401 retry. A failure keeps the current pass and tries again shortly.
      void http.renewSession().then(
        () => { due = Date.now() + Virvi.RENEW_MS },
        () => { due = Date.now() + Virvi.RENEW_RETRY_MS },
      ).finally(() => { busy = false })
    }
    this.renewSystem = system
    this.adapter.registerSystem(system)
  }

  private stopRenewal(): void {
    if (this.renewSystem) this.adapter.unregisterSystem(this.renewSystem)
    this.renewSystem = null
  }

  /**
   * Phase 1: Authenticate with the Virvi server using platform credentials.
   * Can be called standalone before scene discovery.
   */
  async authenticate(config: VirviInitConfig): Promise<void> {
    // LIV-158: the scene code's widget handlers and defaults, and whether it draws everything itself, before anything arrives
    this.sceneManager.widgets.define(config.widgets)
    this.sceneManager.custom.setAll(config.customRendering === true)
    const env = config.env || 'prod'
    const apiUrl = resolveApiUrl(config)
    this.wssUrl = config.wssUrl || WSS_URLS[env] || WSS_URLS.prod
    this.http = new VirviHttpClient(apiUrl)
    if (this.adapter.hudProtocol !== undefined) this.http.defaultHeaders[HUD_PROTOCOL_HEADER] = String(this.adapter.hudProtocol)
    if (this.adapter.hudVersion !== undefined) this.http.defaultHeaders[HUD_VERSION_HEADER] = this.adapter.hudVersion
    // A previous sign-in's binding must never outlive a new attempt (failed or not).
    this._binding = null
    this._editingStatus = null
    this.signInConfig = config

    this.setState('authenticating')

    try {
      const http = this.http
      await this.signInWithPlatform(http, config)
      // The pass lasts 15 min with no refresh token: renew it every 10 min, and on a 401 sign a fresh request.
      http.reauthenticate = () => this.renewPass(http, config)
      if (this.binding?.sceneId) this.scheduleRenewal(http, config)
      this.setState('authenticated', { user: this._user as any })
    } catch (err) {
      this.setState('error', { error: String(err) })
      throw err
    }
  }

  /**
   * Phase 2: Discover existing scenes or auto-create one.
   * Must be called after authenticate().
   */
  async discoverOrCreateScene(): Promise<string> {
    this.setState('discovering_scene')

    try {
      const { scenes } = await this.http.getScenes()
      this._scenes = scenes

      if (scenes.length > 0) {
        // Use the most recently updated scene
        this._sceneId = scenes[0].id
        this.setState('scene_ready', { sceneId: this._sceneId, scenes, isNew: false })
        return this._sceneId
      }

      // No scenes — auto-create one
      const displayName = this._user?.displayName || 'My Scene'
      const { scene } = await this.http.createScene(`${displayName}'s Scene`)
      this._sceneId = scene.id
      this._scenes = [scene]
      this.setState('scene_ready', { sceneId: this._sceneId, scenes: [scene], isNew: true })
      return this._sceneId
    } catch (err) {
      this.setState('error', { error: String(err) })
      throw err
    }
  }

  /**
   * Phase 3: Connect to a specific scene via Colyseus.
   * Must be called after authenticate().
   */
  async connectToScene(
    sceneId: string,
    opts?: { source?: 'scene' | 'wearable'; hud?: boolean; renderContent?: boolean },
  ): Promise<VirviStorageType> {
    this._sceneId = sceneId
    this.connectOpts = opts
    this.renderContent = opts?.renderContent !== false
    this.setState('connecting', { sceneId })

    try {
      this.colyseus.connect(this.wssUrl)
      // Register message handlers BEFORE joining
      this.registerMessageHandlers()
    } catch (err) {
      // Without this the HUD would sit on "connecting" forever
      this.setState('error', { error: String(err) })
      throw err
    }

    return new Promise<VirviStorageType>(async (resolve, reject) => {
      let onInitialized: (() => void) | null = null
      try {
        // One-shot: a reconnect must not leave this attempt's listener behind for the next scene_initialized.
        onInitialized = () => {
          this.events.off('scene_initialized', onInitialized!)
          if (this.renderContent) void this.ads.start()
          this.setState('connected', { sceneId })
          resolve(this.storage)
        }
        this.events.on('scene_initialized', onInitialized)

        const platformUser = await this.adapter.getPlatformUser()

        const joinToken = this.http.auth.token
        await this.colyseus.joinSceneRoom(sceneId, {
          sessionToken: joinToken,
          clientType: 'analytics',
          source: opts?.source ?? 'scene',
          hud: opts?.hud === true,
          user: {
            id: this._user?.id || '',
            displayName: this._user?.displayName || platformUser.displayName,
            connectedWallet: platformUser.walletAddress,
          },
        })
        // A renewal that finished mid-join couldn't reach the room yet: hand it the newer pass now.
        if (this.http.auth.token && this.http.auth.token !== joinToken) {
          try { this.colyseus.send('auth_renew', { sessionToken: this.http.auth.token }) } catch {}
        }
      } catch (err) {
        if (onInitialized) this.events.off('scene_initialized', onInitialized)
        this.setState('error', { error: String(err) })
        reject(err)
      }
    })
  }

  /**
   * Select a scene from the user's existing scenes and connect to it.
   */
  async selectScene(sceneId: string): Promise<VirviStorageType> {
    return this.connectToScene(sceneId)
  }

  /**
   * Create a new scene and connect to it.
   */
  async createScene(name: string, description?: string): Promise<VirviStorageType> {
    const { scene } = await this.http.createScene(name, description)
    this._sceneId = scene.id
    this._scenes = [scene, ...this._scenes]
    this.setState('scene_ready', { sceneId: scene.id, isNew: true })
    return this.connectToScene(scene.id)
  }

  private registerMessageHandlers(): void {
    if (this.handlersRegistered) return
    this.handlersRegistered = true

    this.colyseus.onMessage('scene_preset_update', (message: unknown) => {
      if (this.renderContent) this.sceneManager.handlePresetUpdate(message as any)
      this.fanOutRoomMessage('scene_preset_update', message)
      if ((message as any).action === 'init') {
        this.events.emit('scene_initialized')
      }
    })

    this.colyseus.onMessage('transform_draft', (message: unknown) => {
      const d = message as TransformDraftData & { holderName: string; holderSessionId: string }
      if (!d?.sk) return
      // The server never echoes to the sender; ignore defensively if it ever does.
      if (d.holderSessionId && d.holderSessionId === this.colyseus.getRoom()?.sessionId) return
      if (this.renderContent) this.sceneManager.previewTransform(d.element, d.sk, { position: d.position, rotation: d.rotation, scale: d.scale })
      this.events.emit('transform_draft', d)
    })

    this.colyseus.onMessage('transform_draft_end', (message: unknown) => {
      const d = message as { sk: string; saved: boolean }
      if (!d?.sk) return
      if (!d.saved && this.renderContent) {
        for (const e of ['image', 'video', 'model', 'sound', 'ad_space'] as const) this.sceneManager.restoreTransform(e, d.sk)
      }
      this.events.emit('transform_draft_end', d)
    })

    this.colyseus.onMessage('scene_library_changed', (message: unknown) => {
      this.events.emit('library_changed', message)
    })

    this.colyseus.onMessage('transform_held', (message: unknown) => {
      this.events.emit('transform_held', message)
    })

    this.colyseus.onMessage('scene_preset_update_ack', (message: unknown) => {
      const sk = (message as { sk?: string } | null)?.sk
      if (sk) this.pendingSaves.get(sk)?.resolve()
    })

    this.colyseus.onMessage('virvi_error', (message: unknown) => {
      const e = message as { code?: string; messageType?: string } | null
      // Errors carry no sk: a refused scene_preset_update fails every save still waiting
      if (e?.messageType === 'scene_preset_update') this.failSaves(e.code || 'server_error')
      // M-9: the room couldn't check the renewed pass; it never lapses silently, so send it again with a backoff
      if (e?.messageType === 'auth_renew' && e.code === 'auth_unavailable') this.retryRoomRenewal()
      this.events.emit('virvi_error', message)
    })

    // LIV-196: a per-person rule I set off with a click; only I see what it shows or hides
    this.colyseus.onMessage('rule_local', (message: unknown) => {
      const actions = (message as { actions?: unknown } | null)?.actions
      if (Array.isArray(actions)) this.sceneManager.applyLocalActions(actions.filter((a): a is { type: string; elementId: string } => !!a && typeof (a as any).type === 'string' && typeof (a as any).elementId === 'string'))
    })

    // LIV-30: one of my notices that's shown in-world (a stream warning, a BEAT in my wallet), with its text
    this.colyseus.onMessage('virvi_notice', (message: unknown) => {
      const m = message as { kind?: unknown; text?: unknown } | null
      if (typeof m?.text === 'string' && m.text) this.events.emit('notice', { kind: typeof m.kind === 'string' ? m.kind : '', text: m.text.slice(0, 400) })
    })

    this.colyseus.onMessage('auth_renew_ack', () => {
      this.roomRenewAttempts = 0
      this.stopRoomRenewRetry()
    })

    this.colyseus.onLeave((code: number) => {
      this.stopRoomRenewRetry()
      this.roomRenewAttempts = 0
      this.failSaves('not_connected')
      this.state.failAll('not_connected')
      this.events.emit('connection_lost', { code })
    })

    this.colyseus.onMessage('scene_change_preset', (message: unknown) => {
      if (this.renderContent) {
        this.sceneManager.handlePresetChange(message as any)
        void this.ads.refresh()
      }
      this.fanOutRoomMessage('scene_change_preset', message)
      const presetId = (message as any)?.scenePreset?.sk
      if (presetId) this.events.emit('active_preset_changed', presetId)
    })

    // Editors only: a preset was created, renamed or deleted (LIV-84)
    this.colyseus.onMessage('scene_presets_changed', (message: unknown) => {
      this.events.emit('presets_changed', message)
    })

    this.colyseus.onMessage('screen_showings', (message: unknown) => {
      if (this.renderContent) this.sceneManager.handleScreenShowings(message as any)
    })

    // Scene state (LIV-158): the whole state on join, then each change, and the answer to this client's own writes
    this.colyseus.onMessage('scene_state_init', (message: unknown) => this.state.handleInit(message))
    this.colyseus.onMessage('scene_state', (message: unknown) => this.state.handleChange(message))
    this.colyseus.onMessage('scene_state_ack', (message: unknown) => this.state.handleAck(message))

    // Raffles (LIV-55): also sent once on join, so guests and late joiners see the running raffle
    this.colyseus.onMessage('raffle_changed', (message: unknown) => {
      this.events.emit('raffle_changed', (message as { raffle?: PublicRaffle | null } | null)?.raffle ?? null)
    })

    // Open Mic (LIV-288): sent on join and every session/slot/timer/cue change
    this.colyseus.onMessage('open_mic_changed', (message: unknown) => {
      this.events.emit('open_mic_changed', (message as { openMic?: import('@virvixr/shared').PublicOpenMicSnapshot | null } | null)?.openMic ?? null)
    })

    // Interactive Board Game Tables (LIV-304): live per-viewer match updates & snapshots
    this.colyseus.onMessage('boardgame_state', (message: unknown) => {
      this.events.emit('boardgame_state', message)
    })
    this.colyseus.onMessage('boardgame_snapshot', (message: unknown) => {
      this.events.emit('boardgame_snapshot', message)
    })

    // BEATs (LIV-11): sent once on join, so guests (no REST) learn the scene has a BEAT
    this.colyseus.onMessage('beat_available', (message: unknown) => {
      this.events.emit('beat_available', (message as { beat?: AvailableBeat | null } | null)?.beat ?? null)
    })

    // Automatic giveaways (LIV-194): sent once on join, so guests (no REST) learn the scene has an open giveaway
    this.colyseus.onMessage('giveaway_available', (message: unknown) => {
      this.events.emit('giveaway_available', (message as { giveaway?: AvailableGiveaway | null } | null)?.giveaway ?? null)
    })

    this.colyseus.onMessage('raffle_draw', (message: unknown) => {
      if ((message as PublicDraw | null)?.drawId) this.events.emit('raffle_draw', message)
    })

    this.colyseus.onMessage('scene_video_status', (message: unknown) => {
      if (this.renderContent) this.sceneManager.handleVideoStatus(message as any)
      this.fanOutRoomMessage('scene_video_status', message)
    })

    this.colyseus.onMessage('user_message', (message: unknown) => {
      const msg = message as any
      const handler = msg?.messageId ? this.userMessageHandlers.get(msg.messageId) : undefined
      if (!handler) return
      // LIV-158: the server stamps the sender; an older server sends none
      const from: MessageSender | null = msg.from && typeof msg.from === 'object' ? msg.from : null
      try { handler(msg.data, from) } catch { /* scene code */ }
    })
  }

  // Public API
  async destroy(): Promise<void> {
    if (this.hud) {
      this.hud.destroy()
      this.hud = null
    }
    // The collector is shared per scene runtime (other Virvi instances may use it): detach only.
    // Stop it explicitly with the adapter's stopVirviAnalytics().
    this.analytics = null
    this.ads.stop()
    this.stopRenewal()
    this.stopRoomRenewRetry()
    this.http.reauthenticate = null
    this.colyseus.leaveRoom()
    this.setState('idle')
  }

  /**
   * Initialize the in-world management HUD.
   * Can be called at any time — the HUD will reflect the current connection state.
   */
  async initHUD(renderer: HUDRenderer, budgetLimits?: BudgetLimits): Promise<void> {
    if (!this.adapter.capabilities.screenSpaceUI && !this.adapter.capabilities.spatialUI) {
      return
    }

    try {
      const { HUDManager } = await import('@virvixr/hud')
      const limits: BudgetLimits = budgetLimits || {
        maxFileSizeBytes: 50 * 1024 * 1024,
        maxTriangleCount: 100_000,
        maxTextureCount: 128,
        maxMaterialCount: 128,
        maxEntityCount: 500,
        platformName: this.adapter.capabilities.platformName,
      }

      this.hud = new HUDManager({
        renderer,
        http: this.http,
        colyseus: this.colyseus,
        storage: this.storage,
        budgetLimits: limits,
      })
      this.hud.init()
    } catch {
      // @virvixr/hud not installed — that's fine, it's optional
    }
  }

  /** In-world transform editing: scene helpers plus draft/save messaging. */
  get editing() {
    const scene = this.sceneManager
    return {
      scene: {
        findByEntity: (entity: Parameters<SceneManager['findByEntity']>[0]) => scene.findByEntity(entity),
        listEditable: () => scene.listEditable(),
        previewTransform: (element: Selected['element'], sk: string, t: TransformData) => scene.previewTransform(element, sk, t),
        restoreTransform: (element: Selected['element'], sk: string) => scene.restoreTransform(element, sk),
      },
      /** Dropped silently when not connected (drafts are previews; the next one or Save catches up). */
      sendDraft: (d: TransformDraftData): void => {
        if (this.colyseus.isConnected()) this.colyseus.send('transform_draft', d)
      },
      endDraft: (sk: string, saved: boolean): void => this.colyseus.send('transform_end', { sk, saved }),
      /**
       * Saves the instance's transform to the live preset. Resolves (and applies locally) only once the server acks
       * this instance; rejects with `not_connected`, the server's error code, or `save_timeout` after 5 s.
       */
      save: (element: Selected['element'], sk: string, t: TransformData): Promise<void> => {
        if (!this.colyseus.isConnected()) return Promise.reject(new Error('not_connected'))
        const instanceData = { sk, position: t.position, rotation: t.rotation, scale: t.scale }
        const update = { action: 'update', element, instance: true, instanceData }
        return new Promise<void>((resolve, reject) => {
          this.pendingSaves.get(sk)?.reject(new Error('save_superseded'))
          const entry = {
            resolve: () => {
              this.settleSave(sk, entry)
              scene.handlePresetUpdate(update)
              resolve()
            },
            reject: (err: Error) => {
              this.settleSave(sk, entry)
              reject(err)
            },
            deadline: Date.now() + Virvi.SAVE_TIMEOUT_MS,
          }
          this.pendingSaves.set(sk, entry)
          this.watchSaveTimeouts()
          try {
            this.colyseus.send('scene_preset_update', update)
          } catch {
            entry.reject(new Error('not_connected'))
          }
        })
      },
    }
  }

  private settleSave(sk: string, entry: unknown): void {
    if (this.pendingSaves.get(sk) === entry) this.pendingSaves.delete(sk)
    if (this.pendingSaves.size === 0 && this.saveTimeoutSystem) {
      this.adapter.unregisterSystem(this.saveTimeoutSystem)
      this.saveTimeoutSystem = null
    }
  }

  private failSaves(code: string): void {
    for (const entry of [...this.pendingSaves.values()]) entry.reject(new Error(code))
  }

  private watchSaveTimeouts(): void {
    if (this.saveTimeoutSystem) return
    const system = (_dt: number) => {
      const now = Date.now()
      for (const entry of [...this.pendingSaves.values()]) {
        if (now >= entry.deadline) entry.reject(new Error('save_timeout'))
      }
    }
    this.saveTimeoutSystem = system
    this.adapter.registerSystem(system)
  }

  /** Model elements whose files this platform can't load (see adapter.resolveModelSrc). */
  missingModels(): number {
    return this.storage.models.missing.size
  }

  /** The modelSrc of each placed model this platform can't load yet (needs `virvi-dcl sync` + redeploy). */
  missingModelSrcs(): string[] {
    return this.sceneManager.missingModelSrcs()
  }

  /** Called with each scene library change (editors only); returns an unsubscribe. */
  /** The scene's live preset changed (from the dashboard, the HUD, a schedule or a booking). */
  onActivePresetChanged(listener: (presetId: string) => void): () => void {
    const handler = (id: string) => {
      try { listener(id) } catch { /* swallow */ }
    }
    this.events.on('active_preset_changed', handler)
    return () => this.events.off('active_preset_changed', handler)
  }

  /** Editors only: a preset was created, renamed or deleted (`{ action: 'upsert', preset } | { action: 'delete', presetId }`). */
  onPresetsChanged(listener: (change: { action: 'upsert'; preset: { id: string; name: string } } | { action: 'delete'; presetId: string }) => void): () => void {
    const handler = (change: any) => {
      try { listener(change) } catch { /* swallow */ }
    }
    this.events.on('presets_changed', handler)
    return () => this.events.off('presets_changed', handler)
  }

  onLibraryChanged(listener: (change: SceneLibraryChangeData) => void): () => void {
    const handler = (change: SceneLibraryChangeData) => {
      try { listener(change) } catch { /* swallow */ }
    }
    this.events.on('library_changed', handler)
    return () => this.events.off('library_changed', handler)
  }

  /** The scene's running raffle changed (or ended: null). Also called once on join; returns an unsubscribe. */
  onRaffleChanged(listener: (raffle: PublicRaffle | null) => void): () => void {
    const handler = (r: PublicRaffle | null) => {
      try { listener(r) } catch { /* swallow */ }
    }
    this.events.on('raffle_changed', handler)
    return () => this.events.off('raffle_changed', handler)
  }

  /** The scene's active/upcoming Open Mic changed (or ended: null). Also sent on join; returns an unsubscribe. */
  onOpenMicChanged(listener: (openMic: import('@virvixr/shared').PublicOpenMicSnapshot | null) => void): () => void {
    const handler = (o: import('@virvixr/shared').PublicOpenMicSnapshot | null) => {
      try { listener(o) } catch { /* swallow */ }
    }
    this.events.on('open_mic_changed', handler)
    return () => this.events.off('open_mic_changed', handler)
  }

  /** Interactive scene packs installed on the active preset changed (LIV-304). */
  onInteractivePacksChanged(listener: (packs: unknown[]) => void): () => void {
    const handler = (packs: unknown[]) => {
      try { listener(packs) } catch { /* swallow */ }
    }
    this.events.on('interactive_packs_changed', handler)
    if (this.sceneManager.interactivePacks.length > 0) handler(this.sceneManager.interactivePacks)
    return () => this.events.off('interactive_packs_changed', handler)
  }

  /** Live boardgame table update from VirviSceneRoom (LIV-304). */
  onBoardgameState(listener: (msg: { elementId?: string; table?: unknown }) => void): () => void {
    const handler = (msg: { elementId?: string; table?: unknown }) => {
      try { listener(msg) } catch { /* swallow */ }
    }
    this.events.on('boardgame_state', handler)
    return () => this.events.off('boardgame_state', handler)
  }

  /** Live boardgame room snapshot from VirviSceneRoom (LIV-304). */
  onBoardgameSnapshot(listener: (msg: { tables?: unknown[] }) => void): () => void {
    const handler = (msg: { tables?: unknown[] }) => {
      try { listener(msg) } catch { /* swallow */ }
    }
    this.events.on('boardgame_snapshot', handler)
    return () => this.events.off('boardgame_snapshot', handler)
  }

  /** Sends a `boardgame_*` message to the live VirviSceneRoom (LIV-304). */
  sendBoardgameMessage(type: string, payload: Record<string, unknown>): void {
    this.colyseus.send(type, payload)
  }

  /** Current Colyseus room session id, or null when disconnected. */
  getRoomSessionId(): string | null {
    return this.colyseus.getRoom()?.sessionId ?? null
  }

  /** The scene's BEAT (name and test flag) or null, sent once on join when BEATs are on. Returns an unsubscribe. */
  onBeatAvailable(listener: (beat: AvailableBeat | null) => void): () => void {
    const handler = (b: AvailableBeat | null) => {
      try { listener(b) } catch { /* swallow */ }
    }
    this.events.on('beat_available', handler)
    return () => this.events.off('beat_available', handler)
  }

  /** The scene's open giveaway (name and test flag) or null, sent once on join when giveaways are on. Returns an unsubscribe. */
  onGiveawayAvailable(listener: (giveaway: AvailableGiveaway | null) => void): () => void {
    const handler = (g: AvailableGiveaway | null) => {
      try { listener(g) } catch { /* swallow */ }
    }
    this.events.on('giveaway_available', handler)
    return () => this.events.off('giveaway_available', handler)
  }

  // ── Custom rendering (LIV-158) ─────────────────────────────────────────

  private onCustom(event: string, listener: ElementListener): () => void {
    const handler = (type: DrawnType, element: Record<string, any>, instance?: Record<string, any>) => {
      try { listener(type, element, instance) } catch { /* swallow */ }
    }
    this.events.on(event, handler)
    return () => this.events.off(event, handler)
  }

  /**
   * An element (no `instance`) or one placed copy (`instance`) that scene code draws itself has appeared: an element
   * or copy whose customRendering is true, or everything with `createVirvi({ customRendering: true })`. Virvi doesn't
   * draw it. Returns an unsubscribe.
   */
  onElementCreate(listener: ElementListener): () => void { return this.onCustom('element_create', listener) }
  /** A custom-rendered element or copy changed (its full new data). Returns an unsubscribe. */
  onElementUpdate(listener: ElementListener): () => void { return this.onCustom('element_update', listener) }
  /** A custom-rendered element or copy is gone (deleted, hidden, or Virvi draws it again). Returns an unsubscribe. */
  onElementDelete(listener: ElementListener): () => void { return this.onCustom('element_delete', listener) }

  /**
   * Tells Virvi which entity draws a custom-rendered copy (`instance.sk` from onElementCreate), so hosts can select it
   * and move it with the in-world HUD like Virvi's own items; a drag previews on this entity. False when the copy isn't
   * one scene code draws. Call detachEntity when you remove the entity (a deleted copy is forgotten anyway).
   */
  attachEntity(instanceSk: string, entity: EntityHandle): boolean {
    return this.sceneManager.custom.attach(instanceSk, entity)
  }

  detachEntity(instanceSk: string): void {
    this.sceneManager.custom.detach(instanceSk)
  }

  /** Something in `storage` changed: any element, drawn by Virvi or not. Returns an unsubscribe. */
  onStorageChange(listener: (change: StorageChange) => void): () => void {
    const handler = (c: StorageChange) => {
      try { listener(c) } catch { /* swallow */ }
    }
    this.events.on('storage_change', handler)
    return () => this.events.off('storage_change', handler)
  }

  // ── Widgets (LIV-158) ──────────────────────────────────────────────────

  /**
   * Calls `listener(value, widget)` whenever widget `id` changes: its custom id, its name, or its element id ('*' for
   * every widget). It also
   * fires once the widget arrives with the scene (and with `undefined` when it's removed). Returns an unsubscribe.
   */
  onWidgetChange(id: string, listener: (value: unknown, widget: WidgetState) => void): () => void {
    const handler = (w: WidgetState, value: unknown) => {
      if (!WidgetManager.matches(w, id)) return
      try { listener(value, w) } catch { /* swallow */ }
    }
    this.events.on('widget_change', handler)
    return () => this.events.off('widget_change', handler)
  }

  /** Calls `listener(widget)` when Trigger widget `id` is pressed. Returns an unsubscribe. */
  onWidgetClick(id: string, listener: (widget: WidgetState) => void): () => void {
    const handler = (w: WidgetState) => {
      if (!WidgetManager.matches(w, id)) return
      try { listener(w) } catch { /* swallow */ }
    }
    this.events.on('widget_click', handler)
    return () => this.events.off('widget_click', handler)
  }

  /** Widget `id`'s current value, or its default from the `widgets` option while it isn't in the scene. */
  getWidgetValue(id: string): unknown {
    return this.sceneManager.widgets.value(id)
  }

  /** Every widget in the live preset. */
  listWidgets(): WidgetState[] {
    return this.sceneManager.widgets.list()
  }

  /** A giveaway kiosk was clicked (which one, and the giveaway it is for). Returns an unsubscribe. */
  onKioskClick(listener: (click: KioskClick) => void): () => void {
    const handler = (c: KioskClick) => {
      try { listener(c) } catch { /* swallow */ }
    }
    this.events.on('kiosk_click', handler)
    return () => this.events.off('kiosk_click', handler)
  }

  /** How many giveaway kiosk copies the scene shows now with something a visitor can click. */
  kioskCount(): number {
    return this.sceneManager.kioskCount()
  }

  /** Called with the scene's kiosk count whenever it changes (a preset load, a kiosk added or removed). Returns an unsubscribe. */
  onKiosksChanged(listener: (count: number) => void): () => void {
    const handler = (n: number) => {
      try { listener(n) } catch { /* swallow */ }
    }
    this.events.on('kiosks_changed', handler)
    return () => this.events.off('kiosks_changed', handler)
  }

  /** A raffle draw happened: spin the wheel. Returns an unsubscribe. */
  onRaffleDraw(listener: (draw: PublicDraw) => void): () => void {
    const handler = (d: PublicDraw) => {
      try { listener(d) } catch { /* swallow */ }
    }
    this.events.on('raffle_draw', handler)
    return () => this.events.off('raffle_draw', handler)
  }

  /** The current scene's running raffle, with the caller's entry and whether they can enter. */
  getCurrentRaffle() {
    return this.http.getCurrentRaffle(this.requireSceneId())
  }

  enterRaffle(raffleId: string) {
    return this.http.enterRaffle(raffleId, RAFFLE_CONSENT_VERSION)
  }

  withdrawRaffle(raffleId: string) {
    return this.http.withdrawRaffle(raffleId)
  }

  raffleCheckIn(raffleId: string) {
    return this.http.raffleCheckIn(raffleId)
  }

  // Host calls (need events.run)
  raffleList() { return this.http.listRaffles(this.requireSceneId()) }
  raffleDetail(raffleId: string) { return this.http.getRaffleDetail(raffleId) }
  updateRaffle(raffleId: string, patch: RafflePatch) { return this.http.updateRaffle(raffleId, patch) }
  raffleOpen(raffleId: string) { return this.http.raffleAction(raffleId, 'open') }
  raffleSnapshot(raffleId: string) { return this.http.raffleAction(raffleId, 'snapshot') }
  raffleDraw(raffleId: string) { return this.http.raffleAction(raffleId, 'draw') }
  raffleClose(raffleId: string) { return this.http.raffleAction(raffleId, 'close') }

  // BEATs (LIV-11), on the connected scene
  currentBeat() { return this.http.currentBeat(this.requireSceneId()) }
  trackBeat(beatId: string) { return this.http.trackBeat(this.requireSceneId(), beatId, BEAT_CONSENT_VERSION) }
  beatCheckIn(beatId: string) { return this.http.beatCheckIn(this.requireSceneId(), beatId) }
  claimBeat(beatId: string) { return this.http.claimBeat(this.requireSceneId(), beatId) }
  stopTrackingBeat(beatId: string) { return this.http.stopTrackingBeat(this.requireSceneId(), beatId) }

  // Automatic giveaways (LIV-194), on the connected scene
  currentGiveaway() { return this.http.currentGiveaway(this.requireSceneId()) }
  trackGiveaway(giveawayId: string) { return this.http.trackGiveaway(this.requireSceneId(), giveawayId, GIVEAWAY_CONSENT_VERSION) }
  giveawayCheckIn(giveawayId: string) { return this.http.giveawayCheckIn(this.requireSceneId(), giveawayId) }
  claimGiveaway(giveawayId: string) { return this.http.claimGiveaway(this.requireSceneId(), giveawayId) }
  stopGiveaway(giveawayId: string) { return this.http.stopGiveaway(this.requireSceneId(), giveawayId) }

  // Open Mic (LIV-288), on the connected scene
  getActiveOpenMic() { return this.http.getActiveOpenMic(this.requireSceneId()) }
  listOpenMic() { return this.http.listSceneOpenMic(this.requireSceneId()) }
  createOpenMicSeries(body: Record<string, unknown>) { return this.http.createOpenMicSeries(this.requireSceneId(), body) }
  getOpenMicConsole(sessionId: string) { return this.http.getOpenMicConsole(sessionId) }
  getOpenMicBackstage(sessionId: string) { return this.http.getOpenMicBackstage(sessionId) }
  signUpOpenMic(sessionId: string, body: { stageName: string; setTitle?: string; requestedMinutes?: number }) { return this.http.signUpOpenMic(sessionId, body) }
  cancelOpenMicSlot(sessionId: string) { return this.http.cancelOpenMicSlot(sessionId) }
  startOwnOpenMicSlot(sessionId: string) { return this.http.startOwnOpenMicSlot(sessionId) }
  endOwnOpenMicSlot(sessionId: string) { return this.http.endOwnOpenMicSlot(sessionId) }
  setOpenMicSessionStatus(sessionId: string, status: string) { return this.http.setOpenMicSessionStatus(sessionId, status) }
  openMicSoundcheck(sessionId: string, slotId: string, body: { passed?: boolean; moveOnDeck?: boolean }) { return this.http.openMicSoundcheck(sessionId, slotId, body) }
  openMicGoLive(sessionId: string, slotId: string) { return this.http.openMicGoLive(sessionId, slotId) }
  openMicSlotStatus(sessionId: string, slotId: string, body: { status?: string; approved?: boolean }) { return this.http.openMicSlotStatus(sessionId, slotId, body) }
  openMicReorder(sessionId: string, slotIds: string[]) { return this.http.openMicReorder(sessionId, slotIds) }
  openMicTimer(sessionId: string, action: 'extend' | 'pause' | 'resume' | 'end_set', minutes?: number) { return this.http.openMicTimer(sessionId, action, minutes) }
  openMicSendMessage(sessionId: string, body: { slotId?: string | null; kind?: 'chat' | 'cue'; cueCode?: string; body?: string }) { return this.http.openMicSendMessage(sessionId, body) }

  private requireSceneId(): string {
    const id = this._sceneId ?? this.binding?.sceneId
    if (!id) throw new Error('No scene')
    return id
  }

  /** Called with the current missingModels() count whenever it changes; returns an unsubscribe. */
  onModelsMissing(listener: (count: number) => void): () => void {
    const handler = () => {
      try { listener(this.missingModels()) } catch { /* swallow */ }
    }
    this.events.on('models_missing', handler)
    return () => this.events.off('models_missing', handler)
  }

  /**
   * Sends a platform message to the scene room (for adapters, such as the Decentraland stream state, LIV-245). False
   * when not connected.
   * @internal
   */
  sendToRoom(type: string, message: Record<string, unknown>): boolean {
    if (!this.colyseus.isConnected()) return false
    try { this.colyseus.send(type, message); return true } catch { return false }
  }

  /** Calls `listener` with each of the visitor's own notices shown in-world (LIV-30). Returns an unsubscribe. */
  onNotice(listener: (notice: { kind: string; text: string }) => void): () => void {
    const handler = (n: unknown) => { try { listener(n as { kind: string; text: string }) } catch { /* swallow */ } }
    this.events.on('notice', handler)
    return () => this.events.off('notice', handler)
  }

  sendMessage(id: string, data?: unknown): void {
    this.colyseus.send('user_message', { messageId: id, data, type: 'outbound' })
  }

  /**
   * Calls `callback(data, from)` when a message with that `id` arrives from another client. `from` is who sent it, as
   * the server saw them (null from servers older than LIV-158). One callback per `id`: a second call replaces the
   * first. Returns a function that removes it.
   */
  onMessage(id: string, callback: (data: unknown, from: MessageSender | null) => void): () => void {
    this.userMessageHandlers.set(id, callback)
    return () => this.offMessage(id, callback)
  }

  /** Stops listening for message `id` (only if `callback` is still the one listening, when given). */
  offMessage(id: string, callback?: (data: unknown, from: MessageSender | null) => void): void {
    if (callback && this.userMessageHandlers.get(id) !== callback) return
    this.userMessageHandlers.delete(id)
  }

  /** @deprecated use track() */
  recordAction(id: string, metadata?: Record<string, unknown>): void {
    this.track(id, metadata)
  }

  /** Analytics (and so the visitor notice) are starting: hold ad views until attachAnalytics, or noAnalytics. */
  holdAdViews(): void {
    this.ads.tracker.hold()
  }

  /** Analytics didn't start, so there is no notice to wait on: ad views count as before (the server still drops a decliner's). */
  noAnalytics(): void {
    this.ads.tracker.setConsent(null)
  }

  attachAnalytics(collector: import('./analytics/collector.js').Collector): void {
    this.analytics = collector
    // Ad views follow the same visitor decision (GDPR notice)
    this.ads.tracker.setConsent(collector.consent)
  }

  track(name: string, props?: Record<string, unknown>): void {
    this.analytics?.track(name, props)
  }
}
