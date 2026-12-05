import { Entity } from '@dcl/sdk/ecs'
import { startVirviManager, VirviSmartItem } from '@virvixr/dcl'

/**
 * Connects this scene to Virvi. One per scene is enough: a second Virvi Manager uses the first one's connection.
 * Leave Scene ID blank to set the scene up from the in-world HUD.
 *
 * @param sceneId - Virvi scene ID. Blank: set the scene up from the in-world HUD.
 * @param env - prod, staging or dev.
 * @param serverUrl - Only for self-hosted Virvi: your server's address.
 * @param wssUrl - Only for self-hosted Virvi whose WebSocket is on another host.
 * @param enableHud - The in-world management HUD for the scene's team.
 * @param enableAnalytics - Visitor analytics.
 * @param showBeacon - Show the Virvi Manager's marker in the scene.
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
