import { normaliseEnv, smartItemConfig } from './connect-config.js'

/** The parts of a Virvi instance the manager uses. */
export interface ManagedVirvi {
  sceneId: string | null
  storage: Record<'videos' | 'images' | 'models' | 'sounds' | 'widgets', { configs: Record<string, unknown> }>
  recordAction(name: string): void
  sendMessage(id: string, data?: unknown): void
  claimGiveaway(giveawayId: string): Promise<unknown>
  httpClient: { activatePreset(presetId: string): Promise<unknown> }
  destroy(): Promise<void>
}

/** Everything the manager touches outside itself; index.ts passes the real ones, tests pass fakes. */
export interface ManagerDeps<E> {
  /** One per scene runtime, shared by every copy of Virvi in the scene: the manager that owns the Virvi Manager items. */
  registry: { active: unknown }
  createVirvi(config: Record<string, unknown>): Promise<ManagedVirvi>
  placeDeployedModels(): Promise<number>
  setHudVisible(visible: boolean): void
  isHudVisible(): boolean
  /** Shows or hides the item's beacon: a child of `host` (never `host` itself), using `src` when the item ships one. */
  beacon(host: E, o: { src?: string; visible: boolean }): void
  log(message: string): void
}

export interface ManagerOptions {
  sceneId?: string
  /** Free text from Creator Hub: dev, staging or prod (anything else runs against prod, with a warning). */
  env?: string
  /** Blank, or https://virvi.io, means the env's default server. */
  serverUrl?: string
  /** Only for a self-hosted server whose WebSocket is on another host. */
  wssUrl?: string
  enableHud?: boolean
  enableAnalytics?: boolean
  showBeacon?: boolean
  debug?: boolean
  /** The HUD icon and beacon in the Creator Hub item's own folder. */
  hudIconSrc?: string
  beaconSrc?: string
  distribution?: 'npm' | 'item'
  /** False: wait for connect(). */
  autoConnect?: boolean
}

/**
 * The Creator Hub smart item's behaviour: one Virvi per scene, the beacon, Genesis map models, and the actions
 * Creator Hub can call (connect, disconnect, toggleHud, switchPreset, claimGiveaway, sendMessage, recordAction).
 */
export class VirviManagerCore<E> {
  private virvi: ManagedVirvi | null = null
  private connecting = false
  private readonly opts: ManagerOptions
  private readonly deps: ManagerDeps<E>

  constructor(opts: ManagerOptions, deps: ManagerDeps<E>) {
    this.opts = opts
    this.deps = deps
  }

  /** Connects to Virvi (a no-op while connecting or connected). Places Virvi's deployed models first, for the map. */
  async connect(): Promise<void> {
    if (this.connecting || this.virvi) return
    this.connecting = true
    const o = this.opts
    const { env, warning } = normaliseEnv(o.env ?? '')
    if (warning) this.deps.log(warning)
    try {
      try {
        await this.deps.placeDeployedModels()
      } catch (err) {
        this.deps.log(`[Virvi Manager] Couldn't place deployed models: ${err instanceof Error ? err.message : String(err)}`)
      }
      const config = {
        ...smartItemConfig({
          sceneId: o.sceneId ?? '', serverUrl: o.serverUrl ?? '', wssUrl: o.wssUrl, env,
          enableHud: o.enableHud ?? true, enableAnalytics: o.enableAnalytics ?? true, debug: o.debug,
        }),
        ...(o.hudIconSrc ? { hudIconSrc: o.hudIconSrc } : {}),
        ...(o.distribution ? { distribution: o.distribution } : {}),
      }
      this.virvi = await this.deps.createVirvi(config)
      const counts = Object.fromEntries(Object.entries(this.virvi.storage).map(([k, v]) => [k, Object.keys(v.configs).length]))
      this.deps.log(`[Virvi Manager] Connected. Scene: ${this.virvi.sceneId}, elements: ${JSON.stringify(counts)}`)
      if (o.enableAnalytics ?? true) this.virvi.recordAction('virvi:smart_item:connected')
    } catch (err) {
      this.deps.log(`[Virvi Manager] Failed to connect: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      this.connecting = false
    }
  }

  /** Disconnects from Virvi and removes what it placed. connect() starts it again. */
  async disconnect(): Promise<void> {
    const v = this.virvi
    if (!v) return
    this.virvi = null
    try {
      await v.destroy()
    } catch (err) {
      this.deps.log(`[Virvi Manager] Error while disconnecting: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /** Shows or hides the HUD panel; with no argument, flips it. */
  toggleHud(visible?: boolean): void {
    this.deps.setHudVisible(visible ?? !this.deps.isHudVisible())
  }

  /** Makes a preset live for everyone. Works for a signed-in host, co-host or editor; anyone else is refused (logged). */
  async switchPreset(presetId: string): Promise<void> {
    if (!this.virvi || !presetId) return
    try {
      await this.virvi.httpClient.activatePreset(String(presetId))
    } catch (err) {
      this.deps.log(`[Virvi Manager] switchPreset failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /** Enters the visitor who triggered it into a giveaway, as the giveaway card's button does. */
  async claimGiveaway(giveawayId: string): Promise<void> {
    if (!this.virvi || !giveawayId) return
    try {
      await this.virvi.claimGiveaway(String(giveawayId))
    } catch (err) {
      this.deps.log(`[Virvi Manager] claimGiveaway failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /** Sends a multiplayer message to everyone in the scene (scene code hears it with onMessage). */
  sendMessage(id: string, data?: unknown): void {
    if (this.virvi && id) this.virvi.sendMessage(id, data)
  }

  /** Records a named interaction in the scene's analytics. */
  recordAction(name: string): void {
    if (this.virvi && name) this.virvi.recordAction(name)
  }

  getVirvi(): ManagedVirvi | null {
    return this.virvi
  }

  isConnected(): boolean {
    return this.virvi !== null
  }
}

/** Path text as Creator Hub or a scene might write it: forward slashes, no leading ./, any case. */
const normPath = (p: string) => p.replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase()

/**
 * Whether a model path is this item's own beacon: the same file as `beaconSrc`, however the path is written, or the
 * same item folder and file name under another assets root (assets/asset-packs or assets/custom).
 */
export function isOwnBeacon(hostSrc: string | undefined, beaconSrc: string): boolean {
  if (!hostSrc) return false
  const host = normPath(hostSrc)
  const own = normPath(beaconSrc)
  if (host === own) return true
  const tail = own.split('/').slice(-2).join('/')
  return tail.includes('/') && host.endsWith(`/${tail}`)
}

/**
 * Starts the smart item on `host`. A scene runs one Virvi: a second item gets the existing manager (and says so in the
 * console), and an item in a scene whose code already called createVirvi uses that Virvi, which createVirvi hands back.
 */
export function startManager<E>(host: E, opts: ManagerOptions, deps: ManagerDeps<E>): VirviManagerCore<E> {
  deps.beacon(host, { src: opts.beaconSrc, visible: opts.showBeacon ?? false })
  const active = deps.registry.active as VirviManagerCore<E> | null
  if (active) {
    deps.log('[Virvi Manager] Virvi is already running in this scene; this Virvi Manager uses it. One per scene is enough.')
    return active
  }
  const core = new VirviManagerCore<E>(opts, deps)
  deps.registry.active = core
  if (opts.autoConnect ?? true) void core.connect()
  return core
}
