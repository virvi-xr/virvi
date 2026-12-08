/**
 * HUDManager — Main entry point for the in-world management HUD.
 *
 * Orchestrates all HUD panels, handles access control, and bridges
 * Colyseus messages to the notification feed and panel updates.
 *
 * Created by @virvixr/core after session start — only for authorized operators
 * (scene admin+ with a platform that supports screen-space UI).
 */

import type {
  HUDRenderer,
  BudgetLimits,
  VirviStorage,
  WorldStatus,
  VirviLocale,
} from '@virvixr/shared'
import { HUDPanelType, normalizeLocale } from '@virvixr/shared'
import type { VirviHttpClient, ColyseusManager } from '@virvixr/client'
import { PanelRegistry } from './PanelRegistry.js'
import { AssetBrowserPanel } from './panels/AssetBrowserPanel.js'
import { SceneLayoutPanel } from './panels/SceneLayoutPanel.js'
import { EventControlPanel } from './panels/EventControlPanel.js'
import { StreamControlPanel } from './panels/StreamControlPanel.js'
import { WorldStatusPanel } from './panels/WorldStatusPanel.js'
import { NotificationPanel } from './panels/NotificationPanel.js'
import { tHud, type HudMessageKey } from './i18n.js'

export interface HUDManagerOptions {
  renderer: HUDRenderer
  http: VirviHttpClient
  colyseus: ColyseusManager
  storage: VirviStorage
  budgetLimits: BudgetLimits
  /** Preferred in-world HUD language (LIV-28); normalized to one of the 9 supported locales. */
  locale?: string | null
}

export class HUDManager {
  private renderer: HUDRenderer
  private registry: PanelRegistry
  private colyseus: ColyseusManager
  private locale: VirviLocale

  // Panel controllers
  readonly assetBrowser: AssetBrowserPanel
  readonly sceneLayout: SceneLayoutPanel
  readonly eventControl: EventControlPanel
  readonly streamControl: StreamControlPanel
  readonly worldStatus: WorldStatusPanel
  readonly notifications: NotificationPanel

  private initialized = false

  constructor(options: HUDManagerOptions) {
    this.renderer = options.renderer
    this.colyseus = options.colyseus
    this.registry = new PanelRegistry()
    this.locale = normalizeLocale(options.locale) ?? 'en'

    // Create panel controllers
    this.assetBrowser = new AssetBrowserPanel(
      options.renderer,
      options.http,
      options.budgetLimits,
    )
    this.sceneLayout = new SceneLayoutPanel(
      options.renderer,
      options.storage,
      options.colyseus,
    )
    this.eventControl = new EventControlPanel(
      options.renderer,
      options.colyseus,
    )
    this.streamControl = new StreamControlPanel(
      options.renderer,
      options.colyseus,
    )
    this.worldStatus = new WorldStatusPanel(
      options.renderer,
      options.colyseus,
    )
    this.notifications = new NotificationPanel(options.renderer)
  }

  /**
   * Initialize the HUD — register Colyseus message handlers for live updates.
   */
  init(): void {
    if (this.initialized) return
    this.initialized = true

    const validPanels = new Set<string>(Object.values(HUDPanelType))
    const asRecord = (v: unknown): Record<string, unknown> | null =>
      v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null

    // Listen for command center status updates → world status panel
    this.colyseus.onMessage('command_center_status', (message: unknown) => {
      const msg = asRecord(message)
      if (msg && Array.isArray(msg.worlds)) {
        this.worldStatus.update(msg.worlds as WorldStatus[])
      }
    })

    // Listen for video status → stream control + notification
    this.colyseus.onMessage('scene_video_status', (message: unknown) => {
      const msg = asRecord(message)
      if (msg && typeof msg.sk === 'string' && msg.sk) {
        const isLive = msg.isLive === true
        this.streamControl.updateStreamInfo(msg.sk, { isLive })
        this.notifications.push({
          type: isLive ? 'stream_live' : 'stream_offline',
          title: isLive ? 'Stream is live' : 'Stream went offline',
        })
      }
    })

    // Listen for host join/leave → notifications
    this.colyseus.onMessage('host_joined', (message: unknown) => {
      const msg = asRecord(message)
      const name = typeof msg?.displayName === 'string' ? msg.displayName.trim().slice(0, 80) : ''
      this.notifications.push({
        type: 'visitor_enter',
        title: `${name || 'Someone'} joined as host`,
      })
    })

    this.colyseus.onMessage('host_left', (message: unknown) => {
      const msg = asRecord(message)
      const name = typeof msg?.displayName === 'string' ? msg.displayName.trim().slice(0, 80) : ''
      this.notifications.push({
        type: 'visitor_leave',
        title: `${name || 'Someone'} left`,
      })
    })

    // Listen for HUD state updates from other clients
    this.colyseus.onMessage('hud_state_update', (message: unknown) => {
      const msg = asRecord(message)
      if (!msg || typeof msg.panel !== 'string' || !validPanels.has(msg.panel) || typeof msg.visible !== 'boolean') {
        return
      }
      const panel = msg.panel as HUDPanelType
      const state = asRecord(msg.state) ?? undefined
      if (msg.visible) {
        this.registry.show(panel, state)
        this.renderer.showPanel(panel, {
          visible: true,
          data: state,
        })
      } else {
        this.registry.hide(panel)
        this.renderer.hidePanel(panel)
      }
    })

    console.log('[HUD] Initialized — 6 panels ready')
  }

  /**
   * Toggle a panel by type. Returns true if panel is now visible.
   */
  togglePanel(panel: HUDPanelType): boolean {
    if (!this.renderer.supportsPanel(panel)) {
      console.log(`[HUD] Panel ${panel} not supported on this platform`)
      return false
    }

    const nowVisible = this.registry.toggle(panel)
    const state = this.registry.getState(panel)

    if (nowVisible) {
      this.renderer.showPanel(panel, state)
      // Trigger panel-specific open logic
      switch (panel) {
        case HUDPanelType.ASSET_BROWSER:
          this.assetBrowser.open()
          break
        case HUDPanelType.SCENE_LAYOUT:
          this.sceneLayout.open()
          break
        case HUDPanelType.NOTIFICATIONS:
          this.notifications.open()
          break
      }
    } else {
      this.renderer.hidePanel(panel)
    }

    // Also hide any panels that were closed by the registry's modal behavior
    this.syncRendererWithRegistry()

    return nowVisible
  }

  /** Close all panels. */
  closeAll(): void {
    this.registry.hideAll()
    for (const panel of Object.values(HUDPanelType)) {
      this.renderer.hidePanel(panel as HUDPanelType)
    }
    this.sceneLayout.deselectEntity()
  }

  /** Check if a panel is currently visible. */
  isPanelVisible(panel: HUDPanelType): boolean {
    return this.registry.isVisible(panel)
  }

  /** Show an upgrade prompt for a gated feature. */
  showUpgrade(feature: string, tier: string): void {
    this.renderer.showUpgradePrompt(feature, tier)
  }

  /** Active in-world HUD locale (one of the 9 supported metaverse languages). */
  getLocale(): VirviLocale {
    return this.locale
  }

  /** Switch the active HUD locale; unsupported values fall back to 'en'. */
  setLocale(locale: string | null | undefined): VirviLocale {
    this.locale = normalizeLocale(locale) ?? 'en'
    return this.locale
  }

  /** Translate a HUD UI string in the active locale. */
  t(key: HudMessageKey, vars?: Record<string, string | number>): string {
    return tHud(this.locale, key, vars)
  }

  /** Tear down — clean up resources. */
  destroy(): void {
    this.closeAll()
    this.notifications.clear()
    this.initialized = false
  }

  /**
   * Sync the renderer with the registry — hide panels the registry closed.
   */
  private syncRendererWithRegistry(): void {
    for (const panel of Object.values(HUDPanelType)) {
      const p = panel as HUDPanelType
      if (!this.registry.isVisible(p)) {
        this.renderer.hidePanel(p)
      }
    }
  }
}
