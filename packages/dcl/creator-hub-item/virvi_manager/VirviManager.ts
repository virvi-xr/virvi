// Copyright Livication LLC. Licensed under the Apache License, Version 2.0 (see LICENSE in this folder).
import { Entity } from '@dcl/sdk/ecs'
import { startVirviManager, type VirviSmartItem } from './virvi.bundle'

/**
 * Virvi Manager: connects this scene to Virvi (virvi.io), which runs its videos, streams, events, giveaways and
 * analytics from the Virvi dashboard or the in-world HUD. One per scene is enough.
 *
 * Leave Scene ID blank: the scene's owner then sets it up from the in-world HUD.
 *
 * @param sceneId - Virvi scene ID. Blank: set the scene up from the in-world HUD (needed for in-world editing).
 * @param env - prod, staging or dev.
 * @param serverUrl - Only for self-hosted Virvi: your server's address.
 * @param wssUrl - Only for self-hosted Virvi whose WebSocket is on another host.
 * @param enableHud - The in-world management HUD for the scene's team.
 * @param enableAnalytics - Visitor analytics (visitors are asked first).
 * @param showBeacon - Show this marker in the scene (it always shows in the editor).
 * @param debug - Extra Virvi logging in the console.
 */
export class VirviManager {
  private item: VirviSmartItem | null = null

  constructor(
    public src: string,
    public entity: Entity,
    public sceneId: string = '',
    public env: string = 'prod',
    public serverUrl: string = '',
    public wssUrl: string = '',
    public enableHud: boolean = true,
    public enableAnalytics: boolean = true,
    public showBeacon: boolean = false,
    public debug: boolean = false,
  ) {}

  start() {
    this.item = startVirviManager(this.entity, {
      sceneId: this.sceneId,
      env: this.env,
      serverUrl: this.serverUrl,
      wssUrl: this.wssUrl,
      enableHud: this.enableHud,
      enableAnalytics: this.enableAnalytics,
      showBeacon: this.showBeacon,
      debug: this.debug,
      // This item carries its own copy of Virvi and its files
      hudIconSrc: `${this.src}/hud-v.png`,
      beaconSrc: `${this.src}/beacon.glb`,
      distribution: 'item',
    })
  }

  /** Connects to Virvi (it connects on its own when the scene starts). */
  connect() { void this.item?.connect() }
  /** Disconnects from Virvi until connect is called. */
  disconnect() { void this.item?.disconnect() }
  /** Shows or hides the Virvi HUD panel. */
  toggleHud() { this.item?.toggleHud() }
  /** Makes a preset live for everyone (hosts, co-hosts and editors only). */
  switchPreset(presetId: string) { void this.item?.switchPreset(presetId) }
  /** Enters the visitor who triggered it into a giveaway. */
  claimGiveaway(giveawayId: string) { void this.item?.claimGiveaway(giveawayId) }
  /** Sends a multiplayer message to everyone in the scene. */
  sendMessage(messageId: string, data: string) { this.item?.sendMessage(messageId, data) }
  /** Records a named interaction in the scene's analytics. */
  recordAction(actionName: string) { this.item?.recordAction(actionName) }
}
