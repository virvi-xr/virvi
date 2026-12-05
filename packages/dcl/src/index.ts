/**
 * Virvi for Decentraland SDK 7: createVirvi for scene code, and the Creator Hub smart item.
 *
 * Creator Hub: drag the Virvi Manager item into the scene (it carries its own copy of this package; see
 * creator-hub-item/), or install this package and attach creator-hub/VirviManager.ts with a Script component. With no
 * scene ID, the in-world HUD offers to set the scene up for the land's owners.
 *
 * From code:
 *   import { createVirvi } from '@virvixr/dcl'
 *   export async function main() { await createVirvi() }
 */

import { engine, GltfContainer, MeshRenderer, Transform, VisibilityComponent } from '@dcl/sdk/ecs'
import { createVirvi, isHudVisible, placeDeployedModels, setHudVisible, virviStarted } from '@virvixr/adapter-dcl'
import type { Virvi } from '@virvixr/core'
import { startManager, VirviManagerCore, type ManagedVirvi, type ManagerDeps, type ManagerOptions } from './manager.js'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface VirviSmartItemProps {
  sceneId: string
  serverUrl: string
  /** A self-hosted server's WebSocket address, when it isn't the server address with https→wss. */
  wssUrl?: string
  showBeacon: boolean
  enableHud: boolean
  enableAnalytics: boolean
  autoConnect: boolean
  env: 'dev' | 'staging' | 'prod'
  debug?: boolean
}

interface IInventory {
  [key: string]: any
}

interface IChannel {
  id: string
  handleAction: (id: string, handler: (opts: { sender: string; [key: string]: any }) => void) => void
  sendActions: (actions: any) => void
  request: <T>(id: string, body?: any) => Promise<T>
  reply: <T>(id: string, handler: (requester: string) => T) => void
}

type Entity = any

// ---------------------------------------------------------------------------
// The scene's one manager, and what it touches
// ---------------------------------------------------------------------------

/** One per scene runtime, shared by every Virvi Manager in the scene. */
const registry: ManagerDeps<Entity>['registry'] = { active: null }

/**
 * The item's beacon. The Virvi Manager item's root carries `beacon.glb` (so it shows in the editor): that mesh shows
 * only when showBeacon is on. A script attached to any other entity never hides it; with showBeacon on, it gets a
 * small marker as a child.
 */
function beacon(host: Entity, o: { src?: string; visible: boolean }): void {
  if (o.src && GltfContainer.getOrNull(host)?.src === o.src) {
    VisibilityComponent.createOrReplace(host, { visible: o.visible })
    return
  }
  if (!o.visible) return
  const child = engine.addEntity()
  Transform.create(child, { parent: host, scale: { x: 0.3, y: 0.3, z: 0.3 } })
  MeshRenderer.setBox(child)
}

const deps: ManagerDeps<Entity> = {
  registry,
  createVirvi: (config) => createVirvi(config) as unknown as Promise<ManagedVirvi>,
  placeDeployedModels,
  virviStarted,
  setHudVisible,
  isHudVisible,
  beacon,
  log: (m) => console.log(m),
}

// ---------------------------------------------------------------------------
// Virvi Smart Item
// ---------------------------------------------------------------------------

/**
 * The smart item. Creator Hub's Virvi Manager script (and startVirviManager) create one per placed item; every item
 * in a scene shares one connection. Its methods are what Creator Hub actions can call.
 */
export class VirviSmartItem {
  private core: VirviManagerCore<Entity> | null = null

  /** Called once when the scene starts, before any instances spawn (smart item loader). */
  init(_args: { inventory: IInventory }) {}

  /** Starts the item on `host` with Creator Hub's settings. */
  start(host: Entity, options: ManagerOptions): this {
    this.core = startManager(host, options, deps)
    return this
  }

  /** Smart item loader entry: start, plus the loader's channel actions. */
  spawn(host: Entity, props: VirviSmartItemProps, channel: IChannel) {
    this.start(host, props)
    const value = (opts: any, key: string) => opts?.[key] ?? opts?.values?.[key]
    channel.handleAction('connect', () => { void this.connect() })
    channel.handleAction('disconnect', () => { void this.disconnect() })
    channel.handleAction('toggleHud', () => this.toggleHud())
    channel.handleAction('switchPreset', (opts: any) => { void this.switchPreset(String(value(opts, 'presetId') ?? '')) })
    channel.handleAction('claimGiveaway', (opts: any) => { void this.claimGiveaway(String(value(opts, 'giveawayId') ?? '')) })
    channel.handleAction('sendMessage', (opts: any) => {
      const data = value(opts, 'data')
      let parsed = data
      if (typeof data === 'string') {
        try { parsed = JSON.parse(data) } catch { /* use raw string */ }
      }
      this.sendMessage(String(value(opts, 'messageId') ?? ''), parsed)
    })
    channel.handleAction('recordAction', (opts: any) => this.recordAction(String(value(opts, 'actionName') ?? '')))
    channel.reply<{ connected: boolean; sceneId: string }>('getState', () => ({
      connected: this.isConnected(),
      sceneId: props.sceneId || this.getVirvi()?.sceneId || '',
    }))
  }

  /** Connects to Virvi (automatic unless autoConnect is false). */
  connect(): Promise<void> { return this.core?.connect() ?? Promise.resolve() }
  /** Disconnects from Virvi; connect() starts it again. */
  disconnect(): Promise<void> { return this.core?.disconnect() ?? Promise.resolve() }
  /** Shows or hides the HUD panel; with no argument, flips it. */
  toggleHud(visible?: boolean): void { this.core?.toggleHud(visible) }
  /** Makes a preset live (a signed-in host, co-host or editor only). */
  switchPreset(presetId: string): Promise<void> { return this.core?.switchPreset(presetId) ?? Promise.resolve() }
  /** Enters the visitor who triggered it into a giveaway. */
  claimGiveaway(giveawayId: string): Promise<void> { return this.core?.claimGiveaway(giveawayId) ?? Promise.resolve() }
  /** Sends a multiplayer message to everyone in the scene. */
  sendMessage(id: string, data?: unknown): void { this.core?.sendMessage(id, data) }
  /** Records a named interaction in analytics. */
  recordAction(name: string): void { this.core?.recordAction(name) }
  /** The Virvi instance once connected, for scene code. */
  getVirvi(): Virvi | null { return (this.core?.getVirvi() as unknown as Virvi | null) ?? null }
  isConnected(): boolean { return this.core?.isConnected() ?? false }
}

// ---------------------------------------------------------------------------
// Creator Hub (SDK7 Script component)
// ---------------------------------------------------------------------------

export type VirviManagerOptions = Partial<Omit<VirviSmartItemProps, 'env'>> & Pick<ManagerOptions, 'hudIconSrc' | 'beaconSrc' | 'distribution'> & {
  /** Free text from Creator Hub; dev, staging or prod. */
  env?: string
}

/**
 * Entry point for Creator Hub's Script component (creator-hub/VirviManager.ts, and the Virvi Manager item). Blank
 * serverUrl means "use the env's default server".
 */
export function startVirviManager(entity: Entity, options: VirviManagerOptions = {}): VirviSmartItem {
  return new VirviSmartItem().start(entity, options)
}

// Default export for Creator Hub's smart item loader
export default new VirviSmartItem()

export { createVirvi, startVirviAnalytics, stopVirviAnalytics, placeDeployedModels } from '@virvixr/adapter-dcl'
export type { Virvi } from '@virvixr/core'
export type { VirviInitConfig, VirviStorage } from '@virvixr/shared'
