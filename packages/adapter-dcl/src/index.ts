import { Virvi, resolveApiUrl, analyticsUrlFor, handoffUrlFor, dashboardOriginFor, dashboardUrlFor, hudStatus, applyLibraryChange, placedMessage } from '@virvixr/core'

/**
 * Decentraland's scene runtime provides only `console.log` and `console.error`, while bundled dependencies
 * (such as `@colyseus/schema` and `@dcl/sdk`) may invoke `console.warn` / `info` / `debug` / `trace`.
 * Shimming missing methods onto `console.log` prevents "console.warn is not a function" crashes in-world.
 */
function ensureDclConsole(): void {
  try {
    const c = (globalThis as unknown as { console?: Record<string, unknown> }).console
    if (!c || typeof c.log !== 'function') return
    const fallback = (...args: unknown[]) => (c.log as (...a: unknown[]) => void)(...args)
    for (const method of ['warn', 'info', 'debug', 'trace']) {
      if (typeof c[method] !== 'function') c[method] = fallback
    }
  } catch {
    // Read-only console object: Virvi's own code only calls console.log and console.error.
  }
}
ensureDclConsole()
import { sceneRuntime, shareOne } from './scene-runtime.js'
import { VirviHttpClient } from '@virvixr/client'
import type { SetupStatus, SceneLibraryItem } from '@virvixr/client'
import type { VirviConnectionState } from '@virvixr/core'
import { engine, Transform } from '@dcl/sdk/ecs'
import { DclAdapter } from './DclAdapter'
import { startVirviAnalytics, getAnalyticsSceneRef, sceneRefForApi } from './analytics.js'
import { DclHUDRenderer, setSceneActionHandler } from './DclHUDRenderer.js'
import { widgetRows, withWidgetValue } from './widgets.js'
import { DclEditMode } from './transform/edit-mode.js'
import { ZoneOverlay } from './transform/zone-overlay.js'
import {
  HUD_ZONE_DEFAULT_AUDIO,
  nextCityZone,
  normalizeHudCityBuilding,
  nudgeCityArea,
  setCornerFromPosition,
  type HUDCityBuilding,
  type HUDCityZoneDraft,
} from './city-zones.js'
import { friendlyEditError, friendlyRenameError, editBlockedMessage, createReconnector, DISCONNECTED } from './edit-errors.js'
import { applyPresetsChange, friendlyPresetError, nextSwitchFrom, presetsFromScene, type HUDPreset } from './presets.js'
import { DELAY_STEP_MINUTES, showControlError, showControlNote, showingsFromApi, type ShowControl } from './showings.js'
import { editFallbacks, offImageChoices, screensFromPreset, withFallbacks, withLiveSource, withOffImage, type HUDStream, sourceForChoice } from './streams.js'

/** A non-empty string from a HUD action's data, or undefined. */
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
import type { HUDMediaItem } from './DclHUDRenderer.js'
import { toLayoutItem, withCopies, clearedMessage, duplicatedMessage, nearestInstanceId, type HUDLayoutItem } from './layout.js'
import { withFrame } from './frames.js'
import { startSceneRaffles } from './raffle/connect.js'
import { startSceneOpenMic } from './open-mic/connect.js'
import { startSceneBoardgames } from './boardgames/connect.js'
import { startSceneBeats } from './beat/connect.js'
import { startSceneGiveaways } from './giveaway/connect.js'
import { startDclStreamWatch } from './dcl-stream-connect.js'
import { startDclCastRelay } from './dcl-cast-relay.js'
import { createDclStreamAccessClient } from './dcl-stream-access.js'
import { startSceneNotices } from './notice/NoticeCard.js'
import { pickHostRaffle, presentNow, raffleHostError, type HUDRaffle } from './raffle/host.js'
import {
  moveSlotInLineup,
  openMicHostError,
  pickActiveOpenMicSession,
  serverClockOffset,
  type OpenMicSessionSummary,
} from './open-mic/host.js'
import { locationKeyFor } from '@virvixr/shared'
import { hudUpdateNotice } from './hud/update-notice.js'
import { editingOffLine, hudPlan, passEnded, previewRefused, syncUrlFor, sceneIdSetup, type HudPlan } from './editing-off.js'
import { createEditingFlow, type EditingFlow } from './editing-off-flow.js'
import type { EditArea, OpenMicConsoleSnapshot, VirviInitConfig, VirviStorage } from '@virvixr/shared'

// Setup-status re-checks while Decentraland's directory is unavailable (~2.5 min).
const OWNER_CHECK_BACKOFF_MS = [10_000, 20_000, 40_000, 80_000]

// Same wording as the dashboard's Roles tab (apps/web SceneRoles.tsx).
const ROLE_ERRORS: Record<string, string> = {
  Forbidden: 'Only the host and co-hosts can manage roles.',
  is_host: 'That wallet is the host.',
  not_a_signed_in_cohost: 'They need to sign in to Virvi with that wallet before they can become host.',
  host_has_no_wallet: 'Link your wallet in Settings before transferring host.',
}

/** Map a @virvixr/client error (`HTTP 409: {"error":"is_host"}`) to text for the Roles panel. */
function friendlyRoleError(err: unknown): string {
  const m = /^HTTP \d+: ([\s\S]*)$/.exec(err instanceof Error ? err.message : String(err))
  if (m) {
    try {
      const code = (JSON.parse(m[1]) as { error?: unknown })?.error
      if (typeof code === 'string' && ROLE_ERRORS[code]) return ROLE_ERRORS[code]
    } catch {
      // not JSON
    }
  }
  return 'Something went wrong — try again'
}

const PLACEABLE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const PLACEABLE_AUDIO_TYPES = new Set(['audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/x-wav', 'audio/mp4', 'audio/aac', 'audio/webm'])
const LAYOUT_TYPES = new Set(['image', 'video', 'model', 'sound', 'ad_space'])

/** Images and sounds (rendered live) and GLBs (rendered after `npx @virvixr/dcl sync` + redeploy) can be placed from the HUD. */
function mediaKind(a: SceneLibraryItem): 'image' | 'model' | 'sound' | null {
  // In-flight and failed uploads have no url yet but still show (with their status)
  if (!a.url && a.status === 'ready') return null
  if (a.kind === 'model') return 'model'
  if (a.contentType && PLACEABLE_IMAGE_TYPES.has(a.contentType)) return 'image'
  if ((a.contentType && PLACEABLE_AUDIO_TYPES.has(a.contentType)) || /\.(mp3|ogg|wav|m4a|aac)$/i.test(a.name)) return 'sound'
  if (a.contentType === 'model/gltf-binary' || /\.glb$/i.test(a.name)) return 'model'
  return null
}

/** HUD rows for the library: placeable kinds only, each with its status (needs sync = placed but not deployed). */
function toHUDMedia(items: SceneLibraryItem[], missingSrcs: string[]): HUDMediaItem[] {
  const missing = new Set(missingSrcs)
  return items.flatMap((a): HUDMediaItem[] => {
    const kind = mediaKind(a)
    if (!kind) return []
    const status = hudStatus(a, kind === 'model', missing)
    return [{ id: a.id, name: a.name, kind, status, ...(status === 'failed' && a.error ? { error: a.error } : {}) }]
  })
}


/**
 * Where a placed item goes: 2 m in front of the player on the XZ plane, turned to face them (to the nearest 90°).
 * SDK7 Transforms of root scene entities and of the player are both relative to the scene's base
 * parcel (the analytics probe relies on the same), so this is already the scene-local space that
 * Virvi instance positions use (the adapter's setTransform applies them as-is).
 */
function placementInFrontOfPlayer(kind: 'image' | 'model' | 'sound') {
  const t = Transform.getOrNull(engine.PlayerEntity)
  const p = t?.position ?? { x: 8, y: 0.9, z: 8 }
  const q = t?.rotation ?? { x: 0, y: 0, z: 0, w: 1 }
  const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x))
  // Turned to face the player, squared up to the nearest 90° so placed items line up with the scene and each other
  const yawDeg = Math.round((yaw * 180) / Math.PI / 90) * 90
  const round = (n: number) => Math.round(n * 100) / 100
  // The player's Transform is about 0.9 m above their feet
  const feet = Math.max(0, p.y - 0.9)
  return {
    position: {
      x: round(p.x + Math.sin(yaw) * 2),
      y: round(kind === 'image' ? feet + 1.2 : kind === 'sound' ? feet + 1 : feet),
      z: round(p.z + Math.cos(yaw) * 2),
    },
    rotation: { x: 0, y: round((((yawDeg + 180) % 360) + 360) % 360), z: 0 },
    scale: kind === 'image' ? { x: 2, y: 2, z: 1 } : { x: 1, y: 1, z: 1 },
  }
}

/** Whether Virvi is running (or starting) in this scene, from code or from the Creator Hub item, in any copy. */
export function virviStarted(): boolean {
  return sceneRuntime().instance !== null
}

/**
 * Create a Virvi instance for Decentraland SDK 7.
 *
 * If sceneId is provided, authenticates and connects to that scene directly.
 * If not, asks the Virvi server what the signed-in wallet gets at this location:
 * - a member of this location's setup (host / co-host / editor / viewer) connects straight to its scene;
 * - an owner, operator or deployer of the land with no setup yet gets a one-press "Set up Virvi here" card;
 * - everyone else (visitors, guests, wallets without a role) gets no Virvi UI at all, but still
 *   connects content-only when the location is set up, so they see its images, video and models.
 */
export function createVirvi(config?: CreateVirviConfig): Promise<Virvi> {
  // One Virvi per scene: a scene's code and a Virvi Manager item (its own copy of this package) share the first one
  if (virviStarted()) console.log('[Virvi] Virvi is already running in this scene; using it. Call createVirvi once.')
  return shareOne(() => startVirvi(config))
}

export type CreateVirviConfig = Partial<VirviInitConfig> & {
  enableHud?: boolean
  /** The HUD launcher icon's scene-relative path, when the scene ships it somewhere other than HUD_ICON_SRC. */
  hudIconSrc?: string
  /** How this copy of Virvi got into the scene: npm (default) or the Creator Hub item. Only changes the update notice. */
  distribution?: 'npm' | 'item'
}

async function startVirvi(config?: CreateVirviConfig): Promise<Virvi> {
  const adapter = new DclAdapter()
  const virvi = new Virvi(adapter)
  if (config?.analytics !== false) {
    // Analytics start once per scene runtime; every createVirvi call (retries included) attaches the shared collector.
    // Ad views wait for the visitor's decision on the analytics notice; with no collector there is no notice to wait on
    virvi.holdAdViews()
    void startVirviAnalytics({ env: config?.env, apiUrl: config?.apiUrl, adapter, sceneId: config?.sceneId }).then((c) => {
      if (c) virvi.attachAnalytics(c)
      else virvi.noAnalytics()
    })
  }
  const enableHud = config?.enableHud !== false

  // The HUD is created lazily: visitors never get one (see the eligibility check below)
  let renderer = null as DclHUDRenderer | null
  const ensureRenderer = (): DclHUDRenderer | null => {
    if (renderer || !enableHud) return renderer
    try {
      const r = new DclHUDRenderer(config?.hudIconSrc)
      r.init()
      r.updateConnectionState('idle')
      virvi.onStateChange((state: VirviConnectionState, detail?: Record<string, unknown>) => {
        r.updateConnectionState(state, detail)
      })
      // Models not deployed with the scene yet; always the latest count (an upsert can emit 0 then 1)
      r.setMissingModels(virvi.missingModels())
      virvi.onModelsMissing((n) => r.setMissingModels(n))
      renderer = r
    } catch (err) {
      console.log('[Virvi] HUD initialization failed:', err)
    }
    return renderer
  }

  // initHUD runs once per virvi, after the first successful connect (which may be a Retry)
  // (shared promise, so a Retry racing an in-flight connect can't initialise it twice)
  let hudInit: Promise<void> | null = null
  const ensureHUD = async () => {
    if (!renderer) return
    if (!hudInit) {
      hudInit = virvi.initHUD(renderer).catch((err) => {
        hudInit = null
        throw err
      })
    }
    await hudInit
  }

  // Stats tab & Open Mic web link: signs the browser in as this wallet via a single-use hand-off code, created only on the press and never logged.
  // Any failure to create it (guest, unverified, rate limit, network) opens the plain dashboard link instead.
  // When the dashboard origin can't be derived from the API URL, no code is minted: it would go to the virvi.io fallback.
  const publicBaseUrl = dashboardOriginFor(resolveApiUrl(config ?? {})) ?? 'https://virvi.io'
  const openDashboardPath = (next: string, fallbackUrl: string): void => {
    const apiUrl = resolveApiUrl(config ?? {})
    const swallow = () => {}
    const openPlain = () => { void Promise.resolve(adapter.openUrl(fallbackUrl)).catch(swallow) }
    if (!dashboardOriginFor(apiUrl)) return openPlain()
    virvi.httpClient.createHandoff().then(
      ({ code }) => {
        const url = handoffUrlFor(apiUrl, code, next)
        if (!url) return openPlain()
        void Promise.resolve(adapter.openUrl(url)).catch(swallow)
      },
      openPlain,
    )
  }
  const openPlain = (url: string): void => { void Promise.resolve(adapter.openUrl(url)).catch(() => {}) }
  const openAnalytics = (sceneId: string): void => {
    const apiUrl = resolveApiUrl(config ?? {})
    openDashboardPath(`/analytics/?scene=${encodeURIComponent(sceneId)}`, analyticsUrlFor(apiUrl, sceneId))
  }

  // Shared by both paths: the scene's role, editing and HUD actions once connected (lookup path: a member of the
  // setup here; sceneId path: a wallet the server says may edit this scene).
  type SceneRole = 'host' | 'cohost' | 'editor' | 'viewer'
  const reconnect = async (sceneId: string) => {
    try {
      renderer?.updateConnectionState('connecting', { sceneId })
      await virvi.connectToScene(sceneId, { source: 'scene', hud: !!renderer })
      // A failed first connect never reached initHUD; do it now so the HUD isn't left dead after Retry
      await ensureHUD()
    } catch (err) {
      renderer?.updateConnectionState('error', { error: String(err) })
    }
  }

  // In-world transform tools: one edit mode per Virvi, only for members who can edit (HUD actions drive it)
  let editMode: DclEditMode | null = null
  // Admin-only opt-in 3D zone boundary overlay for Virvi City scenes (0 entities unless toggled ON)
  const zoneOverlay = new ZoneOverlay()
  // LIV-32: a tenant (an editor limited to an area) comes in as 'viewer' with the areas they may edit inside
  let editAreas: EditArea[] | null = null
  // Live library + missing-model subscriptions of the current connected handler (replaced on reinstall)
  let offLibrary: (() => void)[] = []
  let openMicTickInstalled = false
  const ensureOpenMicTick = () => {
    if (openMicTickInstalled) return
    openMicTickInstalled = true
    let elapsed = 0
    adapter.registerSystem((dt: number) => {
      elapsed += dt
      if (elapsed >= 0.5) {
        elapsed = 0
        if (renderer?.openMicTabOpen()) renderer.tickOpenMic(Date.now())
      }
    })
  }
  // The scene room is up: false from a drop until a (re)connect finishes. Edits wait for it.
  let roomUp = false
  virvi.onStateChange((state) => {
    if (state === 'connected') roomUp = true
    else if (state === 'connecting' || state === 'error' || state === 'idle') roomUp = false
  })
  virvi.events.on('connection_lost', () => { roomUp = false })

  // Scene actions once connected: 'retry' for everyone; roles management for host and co-hosts;
  // placing media and showing / hiding / deleting elements for host, co-hosts and editors
  // (the server enforces the same; the scene room's upsert/delete broadcast renders the result)
  // `lookupRole` asks the server for this wallet's role again (null: keep the current one). `previewPass`: an approved
  // local preview, whose pass opens only the Hyperfy HUD's routes: what those refuse is not offered (editing-off.ts).
  type RoleAnswer = { role: SceneRole; editAreas: EditArea[] | null }
  type ConnectedOptions = { lookupRole: (configuredSceneId: string, sceneId: string) => Promise<RoleAnswer | null>; previewPass?: boolean }
  const installConnectedHandler = (configuredSceneId: string, role: SceneRole, opts: ConnectedOptions) => {
    // A scene pass is only valid for the scene the server bound it to; prefer that over the configured id
    const sceneId = virvi.binding?.sceneId ?? configuredSceneId
    let currentRole: SceneRole = role
    const previewPass = opts.previewPass === true
    const managesRoles = () => (currentRole === 'host' || currentRole === 'cohost') && !previewPass
    const edits = () => currentRole !== 'viewer' || (!!editAreas && editAreas.length > 0)
    const ensureEditMode = () => {
      if (edits() && !editMode) editMode = new DclEditMode(virvi, adapter)
      if (editMode) {
        const em = editMode
        em.onChange = () => renderer?.setEditMode(em.state)
      }
    }
    ensureEditMode()
    let busy = false
    let media: SceneLibraryItem[] = []
    let layout: HUDLayoutItem[] = []
    let presets: HUDPreset[] = []
    let cityBuildings: HUDCityBuilding[] = []
    let zonesVisible = false
    let zoneSelectedId: string | null = null
    let zoneDraft: HUDCityZoneDraft | null = null
    const syncZoneOverlay = () => {
      if (!managesRoles() || !zonesVisible || cityBuildings.length === 0) {
        zoneOverlay.clear()
        return
      }
      zoneOverlay.update(true, cityBuildings, zoneSelectedId, zoneDraft)
    }
    const refreshCityBuildings = async () => {
      if (!managesRoles()) {
        cityBuildings = []
        zonesVisible = false
        zoneSelectedId = null
        zoneDraft = null
        zoneOverlay.clear()
        renderer?.setCityBuildings([])
        return
      }
      const res = await virvi.httpClient.listSceneCityBuildings(sceneId).catch(() => null)
      if (!res || !Array.isArray(res.buildings)) return
      cityBuildings = res.buildings
        .map(normalizeHudCityBuilding)
        .filter((b): b is HUDCityBuilding => b !== null)
      if (cityBuildings.length === 0) {
        zonesVisible = false
        zoneSelectedId = null
        zoneDraft = null
      } else if (!zoneSelectedId || !cityBuildings.some((b) => b.id === zoneSelectedId)) {
        zoneSelectedId = cityBuildings[0].id
      }
      renderer?.setCityBuildings(cityBuildings)
      syncZoneOverlay()
    }
    // The next scheduled switch (LIV-86). Best effort: without it the presets still work.
    const refreshNextSwitch = async () => {
      // A preview pass is refused the schedules (and sees no presets section)
      if (previewPass) return
      const res = await virvi.httpClient.getPresetSchedules(sceneId).catch(() => null)
      renderer?.setNextSwitch(nextSwitchFrom(res))
    }
    const refreshPresets = async () => {
      const { scene } = await virvi.httpClient.getScene(sceneId)
      const got = presetsFromScene(scene as any)
      presets = got.list
      renderer?.setPresets(presets, got.activeId)
      renderer?.setPresetsError(null)
      void refreshNextSwitch()
    }

    // Raffle tab (LIV-55): the running raffle, else the newest draft, with who checked in within the last minute
    let hostRaffle: HUDRaffle | null = null
    const toast = (message: string, type: 'info' | 'error') =>
      renderer?.showNotification({ id: `virvi-raffle-${Date.now()}`, type, title: 'Raffle', message, timestamp: Date.now() })
    const refreshRaffle = async () => {
      try {
        const r = pickHostRaffle((await virvi.raffleList()).raffles)
        const running = r?.status === 'open' || r?.status === 'drawn'
        const present = r && running ? presentNow((await virvi.raffleDetail(r.id)).entries, Date.now()) : 0
        hostRaffle = r ? { id: r.id, name: r.name, status: r.status, entryCount: r.entryCount, presentNow: present } : null
      } catch (err) {
        toast(raffleHostError(err, { connected: connected() }), 'error')
      }
      renderer?.setRaffle(hostRaffle)
    }

    // Open Mic tab (LIV-288): stage crew console for host, co-hosts and editors
    ensureOpenMicTick()
    let openMicSessions: OpenMicSessionSummary[] = []
    let openMicConsole: OpenMicConsoleSnapshot | null = null
    let selectedOpenMicSessionId: string | null = null
    const openMicToast = (message: string, type: 'info' | 'error') =>
      renderer?.showNotification({ id: `virvi-openmic-${Date.now()}`, type, title: 'Open Mic', message, timestamp: Date.now() })
    const refreshOpenMic = async (preferredSessionId?: string) => {
      try {
        const { sessions } = await virvi.listOpenMic()
        openMicSessions = (sessions ?? []).map((sess: any) => ({
          id: String(sess.id),
          title: String(sess.title ?? 'Open Mic'),
          status: String(sess.status ?? 'scheduled'),
          startsAt: String(sess.startsAt ?? ''),
          endsAt: String(sess.endsAt ?? ''),
          queuedCount: Number(sess.queuedCount ?? 0),
          waitlistCount: Number(sess.waitlistCount ?? 0),
        }))
        const targetId =
          (preferredSessionId && openMicSessions.some((s) => s.id === preferredSessionId) ? preferredSessionId : null) ??
          (selectedOpenMicSessionId && openMicSessions.some((s) => s.id === selectedOpenMicSessionId) ? selectedOpenMicSessionId : null) ??
          pickActiveOpenMicSession(openMicSessions)?.id ??
          null
        selectedOpenMicSessionId = targetId
        let offset = 0
        if (targetId) {
          openMicConsole = await virvi.getOpenMicConsole(targetId)
          offset = serverClockOffset(openMicConsole.serverNow, Date.now())
        } else {
          openMicConsole = null
        }
        renderer?.setOpenMicError(null)
        renderer?.setOpenMic(openMicSessions, openMicConsole, offset)
      } catch (err) {
        const msg = openMicHostError(err, { connected: connected() })
        renderer?.setOpenMicError(msg)
        renderer?.setOpenMic(openMicSessions, openMicConsole, 0)
      }
    }

    const refresh = async () => {
      try {
        const data = await virvi.httpClient.getSceneRoles(sceneId)
        renderer?.setRoles({ hostWallets: data.host.wallets, roles: data.roles })
        renderer?.setRolesError(null)
      } catch (err) {
        renderer?.setRolesError(friendlyRoleError(err))
      }
    }

    // Ask the server for this wallet's role here again (it may have changed since joining, e.g. promoted to
    // editor, or across a reconnect). No answer keeps the current role (the server still refuses what it must).
    const refreshRole = async () => {
      const got = await opts.lookupRole(configuredSceneId, sceneId)
      if (!got) return
      const areas = got.editAreas
      if (got.role === currentRole && JSON.stringify(areas) === JSON.stringify(editAreas)) return
      currentRole = got.role
      editAreas = areas
      renderer?.setSceneRole(currentRole)
      renderer?.setEditAreas(editAreas)
      ensureEditMode()
      if (managesRoles()) void refresh()
    }

    // A dropped room rejoins on its own (backoff); the role is fetched again once it's back
    const reconnector = createReconnector({
      connect: async () => {
        await virvi.connectToScene(sceneId, { source: 'scene', hud: !!renderer })
        await ensureHUD()
      },
      onReconnected: async () => {
        renderer?.setEditMessage(null)
        await refreshRole()
      },
      onFailed: () => renderer?.updateConnectionState('error', { error: DISCONNECTED }),
      schedule: (fn, ms) => {
        const t = setTimeout(fn, ms)
        return () => clearTimeout(t)
      },
    })
    const onConnectionLost = () => {
      renderer?.setEditMessage(DISCONNECTED, true)
      reconnector.lost()
    }
    const connected = () => roomUp
    const pushMedia = () => renderer?.setMedia(toHUDMedia(media, virvi.missingModelSrcs()))
    const refreshMedia = async () => {
      const { items } = await virvi.httpClient.getSceneLibrary(sceneId)
      media = items
      pushMedia()
    }
    // Uploads (from this computer, a phone, or another editor) arrive live; a model's sync state follows placing and redeploys
    for (const off of offLibrary) off()
    offLibrary = [
      virvi.onLibraryChanged((change) => {
        if (!edits()) return
        media = applyLibraryChange(media, change)
        pushMedia()
      }),
      virvi.onModelsMissing(() => { if (edits() && media.length) pushMedia() }),
      // Presets made, renamed or deleted elsewhere, and the live one switching (dashboard, schedule, booking)
      virvi.onPresetsChanged((change) => {
        if (!edits()) return
        presets = applyPresetsChange(presets, change)
        renderer?.setPresets(presets)
      }),
      virvi.onActivePresetChanged((id) => {
        renderer?.setActivePreset(id)
        if (edits() && !presets.some((p) => p.id === id)) void refreshPresets().catch(() => {})
        else if (edits()) void refreshNextSwitch()
      }),
      // Opens, closes and entry counts (debounced by the server) while the Raffle tab is open
      virvi.onRaffleChanged(() => { if (edits() && renderer?.raffleTabOpen()) void refreshRaffle() }),
      // Live Open Mic stage, lineup, cues & soundcheck changes while the Mic tab is open
      virvi.onOpenMicChanged(() => { if (edits() && renderer?.openMicTabOpen()) void refreshOpenMic() }),
      // Widgets panel (LIV-158): the live preset's widgets, kept current as they change anywhere
      virvi.onWidgetChange('*', () => renderer?.setWidgets(widgetRows(virvi.listWidgets()))),
      ((): () => void => { renderer?.setWidgets(widgetRows(virvi.listWidgets())); return () => {} })(),
      () => virvi.events.off('connection_lost', onConnectionLost),
      () => reconnector.stop(),
      () => {
        zonesVisible = false
        zoneDraft = null
        zoneOverlay.clear()
      },
    ]
    virvi.events.on('connection_lost', onConnectionLost)
    // Upload link: minted on the press, kept only while the Upload view is open
    let uploadUrl: string | null = null
    const mintUploadLink = async () => {
      uploadUrl = null
      renderer?.setUploadView({ open: true, loading: true, error: null, token: null })
      try {
        const { token } = await virvi.httpClient.createUploadToken(sceneId, { kinds: ['image', 'model', 'audio'] })
        uploadUrl = token.uploadUrl
        renderer?.setUploadView({ loading: false, token })
      } catch {
        renderer?.setUploadView({ loading: false, error: "Couldn't make an upload link — try again" })
      }
    }
    const activePreset = async () => {
      const { scene } = await virvi.httpClient.getScene(sceneId)
      return scene.presets?.find((p) => p.id === scene.activePresetId) ?? null
    }
    // Stream panel (LIV-53): the live preset's screens and the streams they can play
    let streams: HUDStream[] = []
    const refreshStreams = async () => {
      // The scene library's images are the off image choices (LIV-54); without them the stream controls still work
      // Community streams (LIV-163) too: without them the fallback lists just show nothing to add
      const [preset, got, library, community] = await Promise.all([
        activePreset(), virvi.httpClient.getSceneStreams(sceneId), virvi.httpClient.getSceneLibrary(sceneId).catch(() => ({ items: [] })),
        virvi.httpClient.listCommunityStreams().catch(() => ({ streams: [] })),
      ])
      streams = got.streams
      renderer?.setStreams(screensFromPreset(preset), streams, offImageChoices(library.items), community.streams.map((c) => ({ id: c.id, name: c.name, live: c.live })))
      return preset
    }
    const refreshLayout = async () => {
      const preset = await activePreset()
      layout = (preset?.elements ?? []).filter((el: any) => LAYOUT_TYPES.has(el.type)).map((el: any) => toLayoutItem(el))
      renderer?.setLayout(layout)
      if (managesRoles()) void refreshCityBuildings()
    }
    let publishUrl: string | null = null // the Publish action's target, set when a model is placed
    const place = async (assetId: string) => {
      let asset = media.find((a) => a.id === assetId)
      if (!asset) {
        await refreshMedia()
        asset = media.find((a) => a.id === assetId)
      }
      const kind = asset ? mediaKind(asset) : null
      if (!asset || !kind) {
        renderer?.setEditMessage('That file is no longer in the scene library', true)
        return
      }
      if (asset.status !== 'ready') {
        renderer?.setEditMessage("That file isn't ready yet", true)
        return
      }
      const scene = (await virvi.httpClient.getScene(sceneId)).scene
      if (!scene.activePresetId) {
        renderer?.setEditMessage('This scene has no active preset — pick one on the dashboard', true)
        return
      }
      const where = placementInFrontOfPlayer(kind)
      const { element } = await virvi.httpClient.createElement(scene.activePresetId, {
        type: kind,
        name: asset.name,
        enabled: true,
        properties:
          kind === 'image'
            ? { textureSrc: asset.url }
            : kind === 'sound'
              ? { audioSrc: asset.url, volume: 1, loop: true, sourceType: 1 }
              : { modelSrc: asset.url },
      })
      let createdInstance: any = null
      try {
        const res = await virvi.httpClient.createInstance(element.id, { ...where, enabled: true })
        createdInstance = res?.instance ?? null
      } catch (err) {
        // Don't leave an element with no instance behind (best effort)
        await virvi.httpClient.deleteElement(element.id).catch(() => {})
        throw err
      }
      const placedItem = toLayoutItem({ ...element, instances: createdInstance ? [createdInstance] : [] })
      layout = [...layout.filter((el) => el.id !== element.id), { ...placedItem, copies: Math.max(1, placedItem.copies) }]
      renderer?.setLayout(layout)
      if (kind === 'image' || kind === 'sound') {
        renderer?.setEditMessage(`Placed ${asset.name}`)
        return
      }
      // What happens next depends on the scene's World destination; a failed lookup reads as "none"
      // (a preview pass is refused the publish status: it reads as "none")
      const destination = previewPass ? null : await virvi.httpClient.getDclPublishStatus(sceneId).then((r) => r.destination, () => null)
      const next = placedMessage(asset.name, destination)
      publishUrl = next.publish && destination ? destination.publishUrl : null
      if (publishUrl) renderer?.setEditMessage(next.text, false, { label: 'Publish', action: 'open_publish' })
      else renderer?.setEditMessage(next.text)
    }

    setSceneActionHandler(async (action: string, data?: any) => {
      // A preview pass can't mint a hand-off code: Stats opens the plain dashboard link
      if (action === 'open_analytics') return previewPass ? openPlain(analyticsUrlFor(resolveApiUrl(config ?? {}), sceneId)) : openAnalytics(sceneId)
      // Not offered to a preview pass (their routes refuse it); ignored if one arrives anyway
      if (previewPass && previewRefused(action)) return
      if (action === 'open_publish') {
        if (publishUrl) void Promise.resolve(adapter.openUrl(publishUrl)).catch(() => {})
        return
      }

      if (action === 'retry') {
        // A manual Retry replaces any pending automatic one; the role is fetched again once connected
        reconnector.stop()
        await reconnect(sceneId)
        if (virvi.connectionState === 'connected') await refreshRole().catch(() => {})
        return
      }

      if (action.startsWith('edit_')) {
        if (!edits() || !editMode) return
        if (action === 'edit_enter') editMode.enter()
        if (action === 'edit_exit') editMode.exit() // dirty: shows the Save / Revert prompt instead
        if (action === 'edit_mode' && ['move', 'rotate', 'resize'].includes(data?.mode)) editMode.setMode(data.mode)
        // Answering the Done prompt completes, then leaves edit mode (DclEditMode.exitAfterPrompt)
        if (action === 'edit_save') editMode.save()
        if (action === 'edit_revert') editMode.revert()
        if (action === 'edit_duplicate') editMode.duplicate()
        if (action === 'edit_value' && ['x', 'y', 'z'].includes(data?.axis) && typeof data?.value === 'number') {
          editMode.setValue(data.axis, data.value)
        }
        return
      }

      // Admin-only opt-in Virvi City zone boundaries overlay & quick in-world reconfigure
      if (action.startsWith('zones_')) {
        if (!managesRoles()) return
        const ensureDraft = (buildingId: string): HUDCityZoneDraft | null => {
          const b = cityBuildings.find((x) => x.id === buildingId)
          if (!b) return null
          if (zoneDraft && zoneDraft.buildingId === b.id) return zoneDraft
          zoneDraft = { buildingId: b.id, zone: b.zone, area: { ...b.area }, allowAudio: b.zoneRules.allowAudio }
          return zoneDraft
        }
        if (action === 'zones_toggle') {
          zonesVisible = !zonesVisible
          if (zonesVisible && !zoneSelectedId && cityBuildings.length > 0) zoneSelectedId = cityBuildings[0].id
          if (!zonesVisible) zoneDraft = null
          renderer?.setZoneState({ visible: zonesVisible, selectedId: zoneSelectedId, draft: zoneDraft })
          syncZoneOverlay()
          return
        }
        if (action === 'zones_select' && cityBuildings.length > 0) {
          const curIdx = Math.max(0, cityBuildings.findIndex((b) => b.id === zoneSelectedId))
          const delta = data?.delta === -1 ? -1 : 1
          const nextIdx = (curIdx + delta + cityBuildings.length) % cityBuildings.length
          zoneSelectedId = cityBuildings[nextIdx].id
          zoneDraft = null
          renderer?.setZoneState({ selectedId: zoneSelectedId, draft: null })
          syncZoneOverlay()
          return
        }
        if (action === 'zones_reset') {
          zoneDraft = null
          renderer?.setZoneState({ draft: null })
          syncZoneOverlay()
          return
        }
        if (action === 'zones_nudge') {
          const d = ensureDraft(String(data?.buildingId || zoneSelectedId || ''))
          const edge = data?.edge
          const delta = typeof data?.delta === 'number' ? data.delta : 0
          if (!d || !['minX', 'maxX', 'minZ', 'maxZ', 'minY', 'maxY'].includes(edge) || !delta) return
          zoneDraft = { ...d, area: nudgeCityArea(d.area, edge, delta) }
          renderer?.setZoneState({ draft: zoneDraft })
          syncZoneOverlay()
          return
        }
        if (action === 'zones_set_corner') {
          const d = ensureDraft(String(data?.buildingId || zoneSelectedId || ''))
          const corner = data?.corner === 'max' ? 'max' : 'min'
          const pos = Transform.getOrNull(engine.PlayerEntity)?.position
          if (!d || !pos) {
            renderer?.setEditMessage("Couldn't read your current position", true)
            return
          }
          zoneDraft = { ...d, area: setCornerFromPosition(d.area, corner, { x: pos.x, z: pos.z }) }
          renderer?.setZoneState({ draft: zoneDraft })
          syncZoneOverlay()
          return
        }
        if (action === 'zones_cycle_zone') {
          const d = ensureDraft(String(data?.buildingId || zoneSelectedId || ''))
          if (!d) return
          const nextZ = nextCityZone(d.zone)
          zoneDraft = { ...d, zone: nextZ, allowAudio: HUD_ZONE_DEFAULT_AUDIO[nextZ] }
          renderer?.setZoneState({ draft: zoneDraft })
          syncZoneOverlay()
          return
        }
        if (action === 'zones_toggle_audio') {
          const d = ensureDraft(String(data?.buildingId || zoneSelectedId || ''))
          if (!d) return
          zoneDraft = { ...d, allowAudio: !d.allowAudio }
          renderer?.setZoneState({ draft: zoneDraft })
          return
        }
        if (action === 'zones_save') {
          const bId = String(data?.buildingId || zoneSelectedId || '')
          const b = cityBuildings.find((x) => x.id === bId)
          const d = zoneDraft && zoneDraft.buildingId === bId ? zoneDraft : null
          if (!b || !d || busy) return
          busy = true
          renderer?.setZoneState({ busy: true })
          try {
            const { building: updatedRaw } = await virvi.httpClient.updateCityBuilding(b.id, {
              zone: d.zone,
              area: d.area,
              zoneRules: { ...b.zoneRules, allowAudio: d.allowAudio },
            })
            const normalized = normalizeHudCityBuilding(updatedRaw)
            if (normalized) {
              cityBuildings = cityBuildings.map((x) => (x.id === normalized.id ? normalized : x))
            }
            zoneDraft = null
            renderer?.setCityBuildings(cityBuildings)
            renderer?.setZoneState({ draft: null })
            syncZoneOverlay()
            renderer?.setEditMessage(`Saved ${b.name} zone`)
          } catch (err) {
            renderer?.setEditMessage(friendlyEditError(err, { connected: connected() }), true)
          } finally {
            busy = false
            renderer?.setZoneState({ busy: false })
          }
          return
        }
        return
      }

      // Raffle tab (LIV-55): host, co-hosts and editors (events.run); the server refuses everyone else
      if (action.startsWith('raffle_')) {
        if (!edits()) return
        if (action === 'raffle_refresh') return refreshRaffle()
        const id = hostRaffle?.id
        if (!id || busy) return
        busy = true
        renderer?.setRaffleBusy(true)
        try {
          if (action === 'raffle_open') { await virvi.raffleOpen(id); toast('Raffle open', 'info') }
          if (action === 'raffle_snapshot') {
            const { snapshot } = await virvi.raffleSnapshot(id)
            const n = Array.isArray(snapshot?.entryIds) ? snapshot.entryIds.length : 0
            toast(`Snapshot taken: ${n} ${n === 1 ? 'entrant qualifies' : 'entrants qualify'}`, 'info')
          }
          if (action === 'raffle_draw') { await virvi.raffleDraw(id); toast('Spinning the wheel', 'info') }
          if (action === 'raffle_close') { await virvi.raffleClose(id); toast('Raffle closed', 'info') }
        } catch (err) {
          toast(raffleHostError(err, { connected: connected() }), 'error')
        } finally {
          busy = false
          renderer?.setRaffleBusy(false)
        }
        await refreshRaffle()
        return
      }

      // Open Mic tab (LIV-288): stage crew console for host, co-hosts and editors
      if (action.startsWith('open_mic_')) {
        if (!edits()) return
        if (action === 'open_mic_refresh') return refreshOpenMic(str(data?.sessionId))
        if (action === 'open_mic_select_session') {
          const nextId = str(data?.sessionId)
          if (nextId) await refreshOpenMic(nextId)
          return
        }
        if (action === 'open_mic_open_web') {
          const next = `/scenes/${encodeURIComponent(sceneId)}/open-mic/`
          if (previewPass) openPlain(`${publicBaseUrl}${next}`)
          else openDashboardPath(next, `${publicBaseUrl}${next}`)
          return
        }
        if (busy) return
        busy = true
        renderer?.setOpenMicBusy(true)
        renderer?.setOpenMicError(null)
        let refreshTarget = str(data?.sessionId) ?? selectedOpenMicSessionId ?? undefined
        try {
          if (action === 'open_mic_quick_create') {
            const title = (str(data?.title) ?? 'Open Mic Night').trim().slice(0, 80) || 'Open Mic Night'
            const maxSetMinutes = Math.min(60, Math.max(2, Number(data?.maxSlotMinutes) || 10))
            const created = await virvi.createOpenMicSeries({
              title,
              frequency: 'once',
              startsAt: new Date().toISOString(),
              durationMinutes: 120,
              maxSetMinutes,
              minSetMinutes: Math.min(5, maxSetMinutes),
              defaultSetMinutes: Math.min(10, maxSetMinutes),
              signupClosesAtStart: false,
              requireApproval: false,
              occurrenceCount: 1,
            })
            const firstId = created.sessions?.[0]?.id
            if (firstId) {
              await virvi.setOpenMicSessionStatus(firstId, 'soundcheck').catch(() => {})
              refreshTarget = firstId
            }
            openMicToast(`Started "${title}"`, 'info')
          } else {
            const sid = str(data?.sessionId) ?? selectedOpenMicSessionId
            if (!sid) return
            if (action === 'open_mic_session_status') {
              const status = str(data?.status) as 'scheduled' | 'soundcheck' | 'live' | 'ended' | 'cancelled'
              if (status) {
                await virvi.setOpenMicSessionStatus(sid, status)
                openMicToast(`Open Mic -> ${status}`, 'info')
              }
            } else if (action === 'open_mic_soundcheck') {
              const slotId = str(data?.slotId)
              if (slotId) await virvi.openMicSoundcheck(sid, slotId, { passed: !!data?.passed })
            } else if (action === 'open_mic_go_live') {
              const slotId = str(data?.slotId)
              if (slotId) {
                await virvi.openMicGoLive(sid, slotId)
                openMicToast('Performer cut live on stage', 'info')
              }
            } else if (action === 'open_mic_slot_status') {
              const slotId = str(data?.slotId)
              const status = str(data?.status)
              if (slotId && status) await virvi.openMicSlotStatus(sid, slotId, { status })
            } else if (action === 'open_mic_reorder') {
              const slotId = str(data?.slotId)
              const delta = data?.delta === -1 ? -1 : 1
              if (slotId && openMicConsole) {
                const ordered = moveSlotInLineup(openMicConsole.slots, slotId, delta)
                if (ordered) await virvi.openMicReorder(sid, ordered)
              }
            } else if (action === 'open_mic_timer') {
              const timerAction = str(data?.action)
              if (timerAction === 'extend_2m') await virvi.openMicTimer(sid, 'extend', 2)
              else if (timerAction === 'extend_5m') await virvi.openMicTimer(sid, 'extend', 5)
              else if (timerAction === 'pause') await virvi.openMicTimer(sid, 'pause')
              else if (timerAction === 'resume') await virvi.openMicTimer(sid, 'resume')
              else if (timerAction === 'end_now') await virvi.openMicTimer(sid, 'end_set')
            } else if (action === 'open_mic_cue') {
              const cueCode = str(data?.cueCode)
              if (cueCode) {
                await virvi.openMicSendMessage(sid, { kind: 'cue', cueCode, slotId: str(data?.slotId) ?? null })
                openMicToast('Cue sent', 'info')
              }
            } else if (action === 'open_mic_chat') {
              const body = (str(data?.body) ?? '').trim()
              if (body) {
                await virvi.openMicSendMessage(sid, { kind: 'chat', body, slotId: str(data?.slotId) ?? null })
                renderer?.clearOpenMicChatDraft()
              }
            }
          }
        } catch (err) {
          const msg = openMicHostError(err, { connected: connected() })
          renderer?.setOpenMicError(msg)
          openMicToast(msg, 'error')
        } finally {
          busy = false
          renderer?.setOpenMicBusy(false)
        }
        await refreshOpenMic(refreshTarget)
        return
      }

      if (action.startsWith('roles_')) {
        if (!managesRoles() || busy) return
        busy = true
        try {
          if (action === 'roles_refresh') await refresh()
          if (action === 'roles_add') {
            await virvi.httpClient.addSceneRole(sceneId, data.wallet, data.role)
            renderer?.clearRoleDraft()
            await refresh()
          }
          if (action === 'roles_remove') { await virvi.httpClient.removeSceneRole(sceneId, data.wallet); await refresh() }
          if (action === 'roles_transfer' && currentRole === 'host') {
            await virvi.httpClient.transferHost(sceneId, data.wallet)
            currentRole = 'cohost'
            renderer?.setSceneRole('cohost')
            await refresh()
          }
        } catch (err) {
          renderer?.setRolesError(friendlyRoleError(err))
        } finally {
          busy = false
        }
        return
      }

      if (action.startsWith('media_upload_')) {
        if (!edits()) return
        if (action === 'media_upload_open' || action === 'media_upload_new') return mintUploadLink()
        if (action === 'media_upload_back') {
          uploadUrl = null
          return renderer?.setUploadView({ open: false, loading: false, error: null, token: null })
        }
        if (action === 'media_upload_computer' && uploadUrl) {
          void Promise.resolve(adapter.openUrl(uploadUrl)).catch(() => {})
        }
        return
      }

      if (action === 'media_rename') {
        if (!edits() || busy) return
        busy = true
        try {
          const { item } = await virvi.httpClient.renameSceneLibraryItem(sceneId, String(data?.assetId), String(data?.name ?? ''))
          media = applyLibraryChange(media, { action: 'upsert', item })
          pushMedia()
          renderer?.setRenaming(null)
        } catch (err) {
          renderer?.setEditMessage(friendlyRenameError(err, { connected: connected() }), true)
        } finally {
          busy = false
        }
        return
      }

      if (action === 'media_dismiss') {
        if (!edits()) return
        try {
          await virvi.httpClient.removeFromSceneLibrary(sceneId, String(data?.assetId))
          media = media.filter((a) => a.id !== String(data?.assetId))
          pushMedia()
        } catch (err) {
          renderer?.setEditMessage(friendlyEditError(err, { connected: connected() }), true)
        }
        return
      }

      // Presets (LIV-84): host, co-hosts and editors; the server refuses everyone else (and booking crew)
      if (action.startsWith('presets_')) {
        if (!edits()) return
        if (action === 'presets_refresh') {
          try { await refreshPresets() } catch (err) { renderer?.setPresetsError(friendlyPresetError(err, { connected: connected() })) }
          return
        }
        if (busy) return
        busy = true
        renderer?.setPresetBusy(true)
        try {
          if (action === 'presets_activate') {
            const { activePresetId } = await virvi.httpClient.activatePreset(String(data?.presetId))
            renderer?.setActivePreset(activePresetId)
          }
          if (action === 'presets_create') {
            const { preset } = await virvi.httpClient.createPreset(sceneId, String(data?.name ?? ''), data?.copyOf ? String(data.copyOf) : undefined)
            presets = applyPresetsChange(presets, { action: 'upsert', preset })
            renderer?.setPresets(presets)
          }
          if (action === 'presets_skip' || action === 'presets_unskip') {
            const scheduleId = String(data?.scheduleId)
            const at = String(data?.at)
            if (action === 'presets_skip') await virvi.httpClient.skipPresetScheduleRun(scheduleId, at)
            else await virvi.httpClient.unskipPresetScheduleRun(scheduleId, at)
            renderer?.setSkipped(action === 'presets_skip' ? { scheduleId, at } : null)
            await refreshNextSwitch()
          }
          if (action === 'presets_rename') {
            const { preset } = await virvi.httpClient.renamePreset(String(data?.presetId), String(data?.name ?? ''))
            presets = applyPresetsChange(presets, { action: 'upsert', preset })
            renderer?.setPresets(presets)
          }
          renderer?.presetDone()
        } catch (err) {
          renderer?.setPresetsError(friendlyPresetError(err, { connected: connected() }))
        } finally {
          busy = false
          renderer?.setPresetBusy(false)
        }
        return
      }

      // Showings on a Schedule-mode screen (LIV-87): the list, and End now / Play now / Delay for the crew
      if (action === 'showings_open' || action === 'showings_control') {
        if (!edits()) return
        if (action === 'showings_open') {
          const elementId = String(data?.elementId)
          renderer?.setShowings(elementId, null)
          try {
            renderer?.setShowings(elementId, showingsFromApi(await virvi.httpClient.listShowings(elementId)))
          } catch (err) {
            renderer?.setShowings(elementId, [])
            renderer?.setShowingsNote(showControlError(err, { connected: connected() }), true)
          }
          return
        }
        if (busy) return
        busy = true
        renderer?.setStreamBusy(true)
        const control = String(data?.control) as ShowControl
        try {
          const blocked = await editBlockedMessage({ connected: connected(), canEdit: edits, refreshRole })
          if (blocked) return renderer?.setShowingsNote(blocked, true)
          await virvi.httpClient.controlShowing(String(data?.showingId), control, control === 'delay' ? DELAY_STEP_MINUTES : undefined)
          renderer?.setShowingsNote(showControlNote(control, String(data?.title ?? '')))
        } catch (err) {
          renderer?.setShowingsNote(showControlError(err, { connected: connected() }), true)
        } finally {
          busy = false
          renderer?.setStreamBusy(false)
        }
        // Show the new times; the screen itself picks the change up from the scene room
        const elementId = renderer?.showingsOpenFor()
        if (elementId) {
          try { renderer?.setShowings(elementId, showingsFromApi(await virvi.httpClient.listShowings(elementId))) } catch { /* keep the list */ }
        }
        return
      }

      // Stream panel (LIV-53): host, co-hosts and editors; the server refuses everyone else
      // Widgets panel (LIV-158): host, co-hosts and editors set a widget's value; the server refuses everyone else
      if (action === 'widget_set') {
        if (!edits() || busy) return
        busy = true
        renderer?.setWidgetBusy(true)
        const elementId = String(data?.elementId)
        try {
          const blocked = await editBlockedMessage({ connected: connected(), canEdit: edits, refreshRole })
          if (blocked) return renderer?.setWidgetsError(blocked)
          const preset = await activePreset()
          const element = preset?.elements?.find((el: any) => el.id === elementId)
          if (!element) throw new Error('HTTP 404: {"error":"Not found"}')
          await virvi.httpClient.updateElement(elementId, { properties: withWidgetValue(element.properties, data?.value) })
          renderer?.widgetSaved(elementId)
        } catch (err) {
          renderer?.setWidgetsError(friendlyEditError(err, { connected: connected() }))
        } finally {
          busy = false
          renderer?.setWidgetBusy(false)
        }
        return
      }

      if (action.startsWith('dcl_stream_')) {
        if (!edits()) return
        const getRealmBaseUrl = async (): Promise<string | undefined> => {
          try {
            const { getRealm } = await import('~system/Runtime' as any)
            const info = (await getRealm({}))?.realmInfo
            return info?.baseUrl
          } catch {
            return undefined
          }
        }
        const dclStream = createDclStreamAccessClient(adapter, getRealmBaseUrl)
        if (action === 'dcl_stream_copy') {
          const kind = str(data?.kind)
          const access = renderer?.getDclStreamAccess()
          const cast = renderer?.getDclStreamCast()
          const value =
            kind === 'url' ? access?.streamingUrl :
            kind === 'key' ? access?.streamingKey :
            kind === 'cast_stream' ? cast?.streamLink :
            kind === 'cast_watcher' ? cast?.watcherLink : ''
          if (!value) return
          const copied = await adapter.copyToClipboard(value)
          const label =
            kind === 'url' ? 'RTMP server URL' :
            kind === 'key' ? 'Stream key' :
            kind === 'cast_stream' ? 'Speaker Cast link' : 'Viewer Cast link'
          renderer?.setDclStreamNotice(
            copied ? `${label} copied to clipboard.` : 'Clipboard unavailable here — tap Show to read.',
            !copied,
          )
          return
        }
        renderer?.setDclStreamBusy(true)
        renderer?.setDclStreamNotice(null)
        try {
          if (action === 'dcl_stream_open') {
            const current = await dclStream.getAccess()
            renderer?.setDclStreamAccess(current)
            if (current) virvi.sendToRoom('dcl_stream_key', { createdAt: current.createdAt, endsAt: current.endsAt })
          }
          if (action === 'dcl_stream_generate') {
            const next = await dclStream.generateAccess()
            renderer?.setDclStreamAccess(next)
            virvi.sendToRoom('dcl_stream_key', { createdAt: next.createdAt, endsAt: next.endsAt })
            renderer?.setDclStreamNotice('Stream key ready. Copy URL + key into OBS.')
          }
          if (action === 'dcl_stream_reset') {
            const next = await dclStream.resetAccess()
            renderer?.setDclStreamAccess(next)
            virvi.sendToRoom('dcl_stream_key', { createdAt: next.createdAt, endsAt: next.endsAt })
            renderer?.setDclStreamNotice('Stream key reset. Update your key in OBS.')
          }
          if (action === 'dcl_stream_revoke') {
            await dclStream.revokeAccess()
            renderer?.setDclStreamAccess(null)
            renderer?.setDclStreamNotice('Stream key revoked.')
          }
          if (action === 'dcl_stream_cast') {
            const links = await dclStream.getCastLinks()
            renderer?.setDclStreamCast(links)
            renderer?.setDclStreamNotice('Browser Cast links ready.')
          }
        } catch (err) {
          renderer?.setDclStreamNotice(err instanceof Error ? err.message : String(err), true)
        } finally {
          renderer?.setDclStreamBusy(false)
        }
        return
      }

      if (action.startsWith('streams_')) {
        if (!edits()) return
        if (action === 'streams_refresh') {
          try { await refreshStreams() } catch (err) { renderer?.setStreamsError(friendlyEditError(err, { connected: connected() })) }
          return
        }
        if (busy) return
        busy = true
        renderer?.setStreamBusy(true)
        try {
          const blocked = await editBlockedMessage({ connected: connected(), canEdit: edits, refreshRole })
          if (blocked) return renderer?.setStreamsError(blocked)
          const elementId = String(data?.elementId)
          if (action === 'streams_choose') {
            const src = sourceForChoice(String(data?.streamId), streams)
            const preset = await activePreset()
            const element = preset?.elements?.find((el: any) => el.id === elementId)
            if (!src || !element) throw new Error('HTTP 404: {"error":"Not found"}')
            await virvi.httpClient.updateElement(elementId, { properties: withLiveSource(element.properties, src) })
            renderer?.streamChosen()
          }
          if (action === 'streams_off_image') {
            const url = typeof data?.url === 'string' ? data.url : ''
            const preset = await activePreset()
            const element = preset?.elements?.find((el: any) => el.id === elementId)
            if (!element) throw new Error('HTTP 404: {"error":"Not found"}')
            await virvi.httpClient.updateElement(elementId, { properties: withOffImage(element.properties, url) })
            renderer?.streamChosen()
          }
          if (action === 'streams_fallbacks') {
            const preset = await activePreset()
            const element = preset?.elements?.find((el: any) => el.id === elementId)
            if (!element) throw new Error('HTTP 404: {"error":"Not found"}')
            const current = Array.isArray(element.properties?.fallbackStreams) ? element.properties.fallbackStreams.filter((x: unknown): x is string => typeof x === 'string') : []
            const op = { add: str(data?.add), remove: str(data?.remove), up: str(data?.up), down: str(data?.down) }
            await virvi.httpClient.updateElement(elementId, { properties: withFallbacks(element.properties, editFallbacks(current, op)) })
          }
          if (action === 'streams_live') await virvi.httpClient.setElementLive(elementId, data?.enabled === true)
          await refreshStreams()
        } catch (err) {
          renderer?.setStreamsError(friendlyEditError(err, { connected: connected() }))
        } finally {
          busy = false
          renderer?.setStreamBusy(false)
        }
        return
      }

      // Read-only lists: everyone sees the layout; the scene's library (Scene Library panel) is only fetched for editors.
      // Refreshes don't take the busy lock, so opening a panel mid-edit still loads it.
      if (action === 'layout_refresh' || action === 'media_refresh') {
        if (action === 'media_refresh' && !edits()) return
        try {
          if (action === 'layout_refresh') await refreshLayout()
          else await refreshMedia()
        } catch (err) {
          renderer?.setLoadFailed(action === 'layout_refresh' ? 'layout' : 'media')
          renderer?.setEditMessage(friendlyEditError(err, { connected: connected() }), true)
        }
        return
      }

      if (action === 'layout_select') {
        if (!edits() || !editMode) return
        const elementId = str(data?.elementId)
        let targetSk = str(data?.instanceId)
        let item = elementId ? layout.find((el) => el.id === elementId) : undefined
        if (!targetSk && item) {
          let instances = item.instances ?? []
          if (instances.length === 0 && item.copies > 0) {
            const preset = await activePreset().catch(() => null)
            const fresh = preset?.elements?.find((el: any) => el.id === item!.id)
            if (fresh) {
              const updated = toLayoutItem(fresh, item)
              layout = layout.map((el) => (el.id === updated.id ? updated : el))
              renderer?.setLayout(layout)
              item = updated
              instances = updated.instances ?? []
            }
          }
          const playerPos = Transform.getOrNull(engine.PlayerEntity)?.position ?? null
          targetSk = nearestInstanceId(instances, playerPos) ?? instances[0]?.id
        }
        if (!targetSk) {
          renderer?.setEditMessage('No placed copies of this item to select', true)
          return
        }
        if (editMode.selectBySk(targetSk)) {
          renderer?.setEditMessage(null)
          renderer?.closePanel()
        } else if (item && !item.enabled) {
          renderer?.setEditMessage('Show this item first to select it in the scene', true)
        } else {
          renderer?.setEditMessage("Couldn't select this copy — it may be hidden or still loading", true)
        }
        return
      }

      if (action !== 'media_place' && action !== 'layout_toggle' && action !== 'layout_duplicate' && action !== 'layout_delete' && action !== 'layout_clear' && action !== 'layout_click' && action !== 'layout_frame') return
      if (busy) return
      busy = true
      try {
        // Disconnected, or a role that still says viewer after fetching it again (never a server answer)
        const blocked = await editBlockedMessage({ connected: connected(), canEdit: edits, refreshRole })
        if (blocked) {
          renderer?.setEditMessage(blocked, true)
          return
        }
        renderer?.setEditMessage(null)
        if (action === 'media_place') await place(String(data?.assetId))
        if (action === 'layout_toggle') {
          const { element } = await virvi.httpClient.updateElement(String(data?.elementId), { enabled: !!data?.enabled })
          layout = layout.map((el) => (el.id === element.id ? toLayoutItem(element, el) : el))
          renderer?.setLayout(layout)
        }
        if (action === 'layout_duplicate') {
          const id = String(data?.elementId)
          const item = layout.find((el) => el.id === id)
          const kind: 'image' | 'model' | 'sound' = item?.type === 'image' ? 'image' : item?.type === 'sound' ? 'sound' : 'model'
          const where = placementInFrontOfPlayer(kind)
          const dupRes = await virvi.httpClient.duplicateElement(id, {
            mode: 'instance',
            position: where.position,
            rotation: where.rotation,
          })
          const created = dupRes?.instance
          layout = withCopies(layout, id, (item?.copies ?? 0) + 1).map((el) => {
            if (el.id !== id || !created?.id) return el
            const extra = toLayoutItem({ id: el.id, name: el.name, type: el.type, enabled: el.enabled, instances: [created] }).instances ?? []
            return { ...el, instances: [...(el.instances ?? []), ...extra] }
          })
          renderer?.setLayout(layout)
          renderer?.setEditMessage(duplicatedMessage(item?.name ?? ''))
        }
        if (action === 'layout_delete') {
          const id = String(data?.elementId)
          await virvi.httpClient.deleteElement(id)
          layout = layout.filter((el) => el.id !== id)
          renderer?.setLayout(layout)
        }
        if (action === 'layout_click') {
          // The item's click action (LIV-126); the server checks it and says why it refuses one
          try {
            const { element } = await virvi.httpClient.updateElement(String(data?.elementId), { clickEvent: data?.clickEvent ?? null })
            layout = layout.map((el) => (el.id === element.id ? toLayoutItem(element, el) : el))
            renderer?.setLayout(layout)
            renderer?.clickSaved()
            renderer?.setEditMessage('Click action saved')
          } catch (err) {
            renderer?.clickSaved(showControlError(err, { connected: connected() }))
          }
        }
        if (action === 'layout_frame') {
          // The item's frame (LIV-129): properties are replaced whole, so the frame goes in with the live ones
          try {
            const elementId = String(data?.elementId)
            const preset = await activePreset()
            const current = preset?.elements?.find((el: any) => el.id === elementId)
            if (!current) throw new Error('HTTP 404: {"error":"Not found"}')
            const { element } = await virvi.httpClient.updateElement(elementId, { properties: withFrame(current.properties, data?.frame ?? null) })
            layout = layout.map((el) => (el.id === element.id ? toLayoutItem(element, el) : el))
            renderer?.setLayout(layout)
            renderer?.frameSaved()
            renderer?.setEditMessage('Frame saved')
          } catch (err) {
            renderer?.frameSaved(showControlError(err, { connected: connected() }))
          }
        }
        if (action === 'layout_clear') {
          // Every copy of one element goes; the element stays (the dashboard's Delete all, LIV-12)
          const id = String(data?.elementId)
          const { deleted } = await virvi.httpClient.deleteElementInstances(id)
          const name = layout.find((el) => el.id === id)?.name ?? ''
          layout = withCopies(layout, id, 0)
          renderer?.setLayout(layout)
          renderer?.setEditMessage(clearedMessage(name, deleted))
        }
      } catch (err) {
        renderer?.setEditMessage(friendlyEditError(err, { connected: connected() }), true)
      } finally {
        busy = false
      }
    })
    if (managesRoles()) void refresh()
  }

  // The sceneId path's full HUD or "Editing is off" panel (editing-off-flow.ts decides; these are its effects)
  const startEditingPlan = (configuredSceneId: string, first: HudPlan): EditingFlow => {
    const currentPlan = () => hudPlan(virvi.editingStatus, virvi.binding?.sceneId === configuredSceneId)
    // A sign-in that unbinds the scene leaves its room (core): rejoin it for the content, as a visitor
    const signInAgain = async () => {
      await virvi.signInAgain()
      if (!virvi.binding?.sceneId && virvi.connectionState === 'authenticated') {
        await virvi.connectToScene(configuredSceneId, { source: 'scene', hud: !!renderer })
          .catch((err) => { renderer?.updateConnectionState('error', { error: String(err) }) })
      }
    }
    const teardownConnected = () => {
      for (const off of offLibrary) off()
      offLibrary = []
      if (editMode?.active) {
        editMode.revert()
        editMode.exit()
      }
    }
    // The connected handler's role re-check: a fresh sign-in; editing no longer on re-plans (and answers no role)
    const roleFromSignIn = async (): Promise<RoleAnswer | null> => {
      try {
        await signInAgain()
      } catch {
        return null
      }
      const plan = currentPlan()
      const e = virvi.editingStatus
      if (plan.hud !== 'full' || e?.state !== 'on') {
        flow.apply(plan)
        return null
      }
      return { role: e.role, editAreas: (e.editAreas as EditArea[] | null) ?? null }
    }
    const flow = createEditingFlow({
      plan: currentPlan,
      signInAgain,
      requestApproval: () => virvi.httpClient.requestPreviewApproval(configuredSceneId, adapter),
      openUrl: openPlain,
      syncUrl: syncUrlFor(dashboardUrlFor(resolveApiUrl(config ?? {})), configuredSceneId),
      showFull: (plan) => {
        const e = virvi.editingStatus
        if (e?.state !== 'on') return
        editAreas = (e.editAreas as EditArea[] | null) ?? null
        renderer?.retire(false)
        renderer?.setEditingOff(null)
        renderer?.setRolesHidden(plan.hideRoles)
        renderer?.setSceneRole(e.role)
        renderer?.setEditAreas(editAreas)
        if (renderer) installConnectedHandler(configuredSceneId, e.role, { lookupRole: roleFromSignIn, previewPass: plan.hideRoles })
      },
      showPanel: (panel) => {
        teardownConnected()
        renderer?.retire(false)
        renderer?.setRolesHidden(false)
        renderer?.setEditingOff(panel)
        setSceneActionHandler((action: string) => {
          if (action === 'open_analytics') return openAnalytics(configuredSceneId)
          if (action === 'retry') return void reconnect(configuredSceneId)
          void flow.onAction(action)
        })
      },
      showNone: () => {
        teardownConnected()
        renderer?.setEditingOff(null)
        renderer?.retire(true)
        setSceneActionHandler(() => {})
      },
      warn: (panel) => {
        console.log(editingOffLine(panel))
        renderer?.showNotification({ id: `virvi-editing-off-${Date.now()}`, type: 'warning', title: panel.heading, message: panel.body, timestamp: Date.now() })
      },
      notify: (message) => {
        renderer?.showNotification({ id: `virvi-preview-${Date.now()}`, type: 'error', title: 'Allow editing', message, timestamp: Date.now() })
      },
      schedule: (fn, ms) => {
        const t = setTimeout(fn, ms)
        return () => clearTimeout(t)
      },
      now: () => Date.now(),
    })
    // An approval that ends (revoked, expired, approver lost access) fails the pass's re-sign, on a 401
    // `preview_approval_ended` retry or a timed renewal: sign in again once and re-plan (lands on the panel)
    const http = virvi.httpClient
    const renew = http.reauthenticate
    if (renew) {
      http.reauthenticate = async () => {
        try {
          await renew()
        } catch (err) {
          if (passEnded(err)) flow.passEnded()
          throw err
        }
      }
    }
    flow.apply(first)
    return flow
  }

  // If sceneId is provided: sign in, then show what the server says about editing this scene here (editing-off.ts).
  // An older server says nothing: today's behaviour ('legacy'). A wallet with no role at a deployed place gets no HUD.
  if (config?.sceneId) {
    const configuredSceneId = config.sceneId
    let planned = false
    try {
      const platformUser = await adapter.getPlatformUser()
      const isGuest = platformUser.isGuest
      await virvi.authenticate({ env: 'prod', ...config })
      const plan = hudPlan(virvi.editingStatus, virvi.binding?.sceneId === configuredSceneId)
      const setup = sceneIdSetup(plan.hud)
      planned = true
      if (setup.createHud) ensureRenderer()
      // Installed before connecting so the error screen's Retry works even if this first connect fails
      const flow = setup.handler === 'connected' || setup.handler === 'off-panel' ? startEditingPlan(configuredSceneId, plan) : null
      // Before connecting: the room sends the running raffle & open mic on join; each connect re-reads my entry
      startSceneRaffles(virvi, adapter, { guest: isGuest, hud: renderer })
      startSceneBoardgames(virvi)
      startSceneOpenMic(virvi, adapter, {
        guest: isGuest,
        defaultStageName: platformUser.displayName,
        publicBaseUrl,
        hud: renderer,
        openUrl: (url) => adapter.openUrl(url),
      })
      // The BEAT and giveaway cards read the scene's BEAT and giveaway on every connect
      startSceneBeats(virvi, adapter, { guest: isGuest, hud: renderer, openUrl: (url) => adapter.openUrl(url) })
      startSceneGiveaways(virvi, adapter, { guest: isGuest, wallet: platformUser.walletAddress, hud: renderer, openUrl: (url) => adapter.openUrl(url) })
      startDclStreamWatch(virvi, adapter, { isStaff: () => flow?.current === 'full' && virvi.editingStatus?.state === 'on' && virvi.editingStatus.role !== 'viewer' })
      if (!isGuest) startDclCastRelay(virvi, adapter, config)
      startSceneNotices(virvi, renderer)
      await virvi.connectToScene(configuredSceneId, setup.connectAsHud ? { source: 'scene', hud: !!renderer } : undefined)

      if (renderer) {
        renderer.setCurrentScene(configuredSceneId, 'Scene')
        await ensureHUD()
        if (setup.handler === 'stats-only') {
          // Only the Stats tab is wired on this path; other actions (roles, media, retry) were never available here
          setSceneActionHandler((action: string) => {
            if (action === 'open_analytics') openAnalytics(configuredSceneId)
          })
        }
      }

      console.log('[Virvi] Connected to scene:', configuredSceneId)
      // Edit rights come from the setup at this location, not from config.sceneId: say so instead of failing silently.
      if (plan.hud === 'legacy' && virvi.binding?.sceneId !== configuredSceneId) {
        console.log(`[Virvi] Scene ${configuredSceneId} is not set up at this location, so it shows content only. Set up Virvi at this location to edit it in-world.`)
        renderer?.showNotification({
          id: `virvi-binding-${Date.now()}`,
          type: 'warning',
          title: 'Set up Virvi at this location to edit',
          message: 'This scene is not set up here, so in-world editing is off.',
          timestamp: Date.now(),
        })
      }
      return virvi
    } catch (err) {
      // Failed before the server said who this is: show the error, as before
      if (!planned) ensureRenderer()
      if (renderer) {
        renderer.updateConnectionState('error', { error: String(err) })
      }
      throw err
    }
  }

  // No sceneId: ask the server what this wallet gets here (nothing / Set up / member of the setup).
  // Visitors, role-less wallets and wallets that can't set up here never get any Virvi UI.
  // createVirvi never blocks the creator's scene code: it resolves right after the first status probe,
  // and connecting, setup and directory retries all continue in the background.
  try {
    const sceneRef = sceneRefForApi(await getAnalyticsSceneRef())
    const user = await adapter.getPlatformUser()
    const probe = new VirviHttpClient(resolveApiUrl(config ?? {}))

    // Visitors (role-less wallets and guests) at a set-up location: join the scene room for its
    // content only — no renderer, no HUD; failures are only logged. Platform auth gives guests a
    // guest session, which the room accepts as an analytics/content client.
    let contentStarted = false
    // Everyone here also gets the raffle card (guests: the sign-in line, from the room's messages alone)
    const connectContentOnly = (sceneId: string) => {
      if (contentStarted) return
      contentStarted = true
      void (async () => {
        // Before connecting: the room sends the running raffle & open mic on join; each connect re-reads my entry
        startSceneRaffles(virvi, adapter, { guest: user.isGuest, hud: null })
        startSceneBoardgames(virvi)
        startSceneOpenMic(virvi, adapter, {
          guest: user.isGuest,
          defaultStageName: user.displayName,
          publicBaseUrl,
          hud: null,
          openUrl: (url) => adapter.openUrl(url),
        })
        startSceneBeats(virvi, adapter, { guest: user.isGuest, hud: null, openUrl: (url) => adapter.openUrl(url) })
        startSceneGiveaways(virvi, adapter, { guest: user.isGuest, wallet: user.walletAddress, hud: null, openUrl: (url) => adapter.openUrl(url) })
        startDclStreamWatch(virvi, adapter, { isStaff: () => false })
        startSceneNotices(virvi, null)
        await virvi.authenticate({ env: 'prod', ...config })
        await virvi.connectToScene(sceneId)
        console.log('[Virvi] Showing Virvi content for scene', sceneId)
      })().catch((err) => console.log('[Virvi] Virvi content unavailable:', String(err)))
    }

    if (user.isGuest) {
      // Guests can't sign requests, so look the scene up by location (previews are never set up publicly)
      if (!sceneRef.isPreview) {
        void probe
          .getSceneForLocation(locationKeyFor(sceneRef, null))
          .then((sceneId) => { if (sceneId) connectContentOnly(sceneId) })
          .catch((err) => console.log('[Virvi] Virvi content unavailable:', String(err)))
      }
      return virvi
    }

    // Only a member answer for this scene counts: getSetupStatus reads any failure as "none"
    const roleAtLocation = async (configuredSceneId: string, sceneId: string) => {
      const status = await probe.getSetupStatus(sceneRef, adapter)
      if (status.state !== 'member' || (status.sceneId !== configuredSceneId && status.sceneId !== sceneId)) return null
      return { role: status.role, editAreas: status.editAreas ?? null }
    }

    // LIV-13: set from the member's setup status, shown under the HUD's tabs once connected
    let updateNotice: string | null = null
    const connectAs = async (sceneId: string, role: SceneRole): Promise<void> => {
      await virvi.authenticate({ env: 'prod', ...config })
      ensureRenderer()
      renderer?.setSceneRole(role)
      renderer?.setEditAreas(editAreas)
      renderer?.setUpdateNotice(role === 'viewer' && !editAreas ? null : updateNotice)
      renderer?.updateConnectionState('connecting', { sceneId })
      renderer?.setCurrentScene(sceneId, sceneRef.title || 'Scene')
      // Installed before connecting so the error screen's Retry works even if this first connect fails
      if (renderer) installConnectedHandler(sceneId, role, { lookupRole: roleAtLocation })
      // Also before connecting: the room sends the running raffle & open mic on join
      startSceneRaffles(virvi, adapter, { guest: user.isGuest, hud: renderer })
      startSceneBoardgames(virvi)
      startSceneOpenMic(virvi, adapter, {
        guest: user.isGuest,
        defaultStageName: user.displayName,
        publicBaseUrl,
        hud: renderer,
        openUrl: (url) => adapter.openUrl(url),
      })
      startSceneBeats(virvi, adapter, { guest: user.isGuest, hud: renderer, openUrl: (url) => adapter.openUrl(url) })
      startSceneGiveaways(virvi, adapter, { guest: user.isGuest, wallet: user.walletAddress, hud: renderer, openUrl: (url) => adapter.openUrl(url) })
      // LIV-245: whether Decentraland's stream is on, and (for staff) its key's times
      startDclStreamWatch(virvi, adapter, { isStaff: () => role !== 'viewer' })
      if (role === 'host' && !editAreas?.length && !sceneRef.isPreview) startDclCastRelay(virvi, adapter, config, sceneId)
      // LIV-30: my own notices (stream warnings, a BEAT in my wallet) as a card in-world
      startSceneNotices(virvi, renderer)
      await virvi.connectToScene(sceneId, { source: 'scene', hud: !!renderer })
      await ensureHUD()
      console.log('[Virvi] Connected to scene as', role, sceneId)
    }

    const connectInBackground = (sceneId: string, role: SceneRole) => {
      void connectAs(sceneId, role).catch((err) => {
        if (renderer) renderer.updateConnectionState('error', { error: String(err) })
        else console.log('[Virvi] Setup unavailable:', String(err))
      })
    }

    const offerSetup = () => {
      ensureRenderer()
      if (!renderer) return
      renderer.showSetupOffer()
      let busy = false
      // Set once the server has created the setup, so a failed connect retries the connect, not the setup
      let createdSceneId: string | null = null
      const onSetupAction = async (action: string) => {
        if (action !== 'setup_here' || busy) return
        busy = true
        try {
          renderer?.updateConnectionState('connecting')
          if (!createdSceneId) {
            const res = await probe.setUpHere(sceneRef, adapter)
            if (!('sceneId' in res)) {
              const msg =
                res.error === 'already_set_up' ? `Already set up by ${res.host ?? 'someone else'}`
                : res.status === 503 ? "Decentraland's servers aren't answering — try again in a minute"
                : res.status === 403 ? "Only this land's owner, operators or deployer can set up Virvi here"
                : `Setup failed (${res.error})`
              renderer?.showSetupOffer(msg)
              return
            }
            createdSceneId = res.sceneId
          }
          await connectAs(createdSceneId, 'host')
        } catch (err) {
          // connectAs may already have swapped in the connected handler; the card needs setup_here back
          setSceneActionHandler(onSetupAction)
          renderer?.showSetupOffer(
            createdSceneId
              ? `Virvi is set up, but connecting failed (${String(err)}) — press again to retry`
              : 'Setup failed — try again',
          )
        } finally {
          busy = false
        }
      }
      setSceneActionHandler(onSetupAction)
    }

    // Act on a status answer; true when it was final (no directory retry needed)
    const act = (status: SetupStatus): boolean => {
      if (status.state === 'member') {
        updateNotice = hudUpdateNotice(status, undefined, config?.distribution)
        editAreas = status.editAreas ?? null
        connectInBackground(status.sceneId, status.role)
      }
      else if (status.state === 'eligible') offerSetup()
      else if (status.state === 'unavailable') return false
      else if (status.state === 'taken') console.log(`[Virvi] Analytics running; Virvi here is already set up by ${status.host}`)
      else console.log("[Virvi] Analytics running; Virvi setup is only offered to this land's owners, operators and deployer")
      // Not a member, but the location is set up: show its content (no HUD)
      if ((status.state === 'taken' || status.state === 'none') && status.sceneId) connectContentOnly(status.sceneId)
      return true
    }

    if (!act(await probe.getSetupStatus(sceneRef, adapter))) {
      console.log("[Virvi] Analytics running; Decentraland's servers aren't answering, will re-check Virvi setup in the background")
      void (async () => {
        for (const delay of OWNER_CHECK_BACKOFF_MS) {
          await new Promise((r) => setTimeout(r, delay))
          if (act(await probe.getSetupStatus(sceneRef, adapter))) return
        }
        console.log('[Virvi] Virvi setup check gave up; Decentraland is still unavailable')
      })().catch((err) => console.log('[Virvi] Setup unavailable:', String(err)))
    }
    return virvi
  } catch (err) {
    console.log('[Virvi] Setup unavailable:', String(err))
    return virvi
  }
}

// Backward-compatible default export
const VirviCompat = {
  init: async (config?: Partial<VirviInitConfig>): Promise<VirviStorage> => {
    const virvi = await createVirvi(config)
    return virvi.storage
  },
}
export default VirviCompat

export { DclAdapter }
export { DclHUDRenderer } from './DclHUDRenderer.js'
export { DclEditMode } from './transform/edit-mode.js'
export type { DclEditModeState } from './transform/edit-mode.js'
export { SHIFT_ACTION } from './transform/input.js'
export type { VirviInitConfig }
export { startVirviAnalytics, stopVirviAnalytics, DclAnalyticsProbe, getAnalyticsSceneRef } from './analytics.js'
export { HUD_ICON_SRC } from './hud/icon.js'
export { setHudVisible, isHudVisible } from './hud/visibility.js'
export { sceneRuntime } from './scene-runtime.js'
export { placeDeployedModels } from './placements.js'
export { BoardgameTablesManager, type BoardgamePackPlacement, type BoardgameTransport } from './boardgames/renderer.js'
export { startSceneBoardgames, extractBoardgamePlacements } from './boardgames/connect.js'
export {
  BOARDGAME_THEMES,
  resolveBoardgameTheme,
  board8x8SquarePosition,
  battleshipCellPosition,
  chessPieceScale,
  defaultBattleshipFleet,
  estimateBoardgameEntities,
  formatBoardgameBanner,
} from './boardgames/layout.js'
