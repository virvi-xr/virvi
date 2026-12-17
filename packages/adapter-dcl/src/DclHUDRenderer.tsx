/**
 * Decentraland HUD Renderer
 *
 * Implements the Virvi HUDRenderer interface using DCL SDK 7's ReactECS UI system.
 * Renders management panels as screen-space overlay UI.
 *
 * Supports a "setup" flow for first-time users:
 *   idle → authenticating → scene_setup → connected → management panels
 */

import { type HUDWidget, HUD_SELECTOR_BUTTONS, parseDatetime, sliderValue, TYPE_LABEL, widgetValueLabel, WIDGET_TEXT_MAX } from './widgets.js'
import ReactEcs, { ReactEcsRenderer, UiEntity, Label, Input } from '@dcl/sdk/react-ecs'
import { copyName, nextSwitchText, presetLabel, PRESET_NAME_MAX, type HUDNextSwitch, type HUDPreset } from './presets.js'
import { clearCopiesPrompt, DUPLICABLE_TYPES, formatInstanceChoice, paginate, type HUDLayoutItem } from './layout.js'
import { CLICK_KIND_LABELS, CLICKABLE_TYPES, clickDraftOf, clickFromDraft, clickLabel, type ClickDraft } from './clicks.js'
import { FRAMEABLE, FRAME_CHOICES, frameDraftOf, frameFromDraft, frameLabel, stepThickness, withDraftStyle } from './frames.js'
import { FRAME_STYLE_HINTS, FRAME_SWATCHES, frameColorRgb, type FrameSettings, DCL_STREAM_CHOICE, isDclStream } from '@virvixr/shared'
import { DELAY_STEP_MINUTES, NO_SHOWINGS, SHOWINGS_LOADING, showingRow, type HUDShowing, type ShowControl } from './showings.js'
import { DCL_STREAM_LABEL, fallbackLabel, offImageLabel, screenSourceLabel, streamOptionLabel, type HUDCommunityStream, type HUDImage, type HUDScreen, type HUDStream } from './streams.js'
import { formatKeyExpiry, type DclCastLinks, type DclStreamAccess } from './dcl-stream-access.js'
import { Color4 } from '@dcl/sdk/math'
import { engine } from '@dcl/sdk/ecs'
import type {
  HUDRenderer,
  HUDPanelState,
  HUDNotification,
  AssetThumbnail,
  BudgetUsage,
  BudgetLimits,
  Scene,
  OpenMicConsoleSnapshot,
} from '@virvixr/shared'
import { HUDPanelType, WidgetControlType } from '@virvixr/shared'
import type { EditArea, EntityHandle, WorldStatus } from '@virvixr/shared'
import { tenantAreaLine } from './tenant-area.js'
import {
  cityZoneLabel,
  formatHudAreaSummary,
  type HUDCityBuilding,
  type HUDCityZoneDraft,
} from './city-zones.js'
import type { OffPanel } from './editing-off.js'
import type { VirviConnectionState, HUDMediaStatus } from '@virvixr/core'
import type { UploadToken } from '@virvixr/client'
import { nearbyPlayers } from './players.js'
import { markHudPress } from './hud/press.js'
import { EditModeBar, NO_EDIT_MODE, type EditModeHUDState } from './hud/EditModeBar.js'
import { STATUS_LABEL, type HUDRaffle } from './raffle/host.js'
import { plainText } from './raffle/card.js'
import {
  consoleLiveCountdown,
  HUD_CUES,
  INGEST_LABEL,
  SESSION_STATUS_LABEL,
  SLOT_STATUS_LABEL,
  type OpenMicSessionSummary,
} from './open-mic/host.js'
import { isHudVisible, setHudVisible } from './hud/visibility.js'
import { HUD_ICON_MISSING_HINT, HUD_ICON_SRC, hudIconDot, hudIconInScene } from './hud/icon.js'
import {
  formatAxisValue,
  REMOTE_NUDGE_STEPS,
  type RemoteInstanceTransform,
  type TransformAxis,
  type TransformField,
} from './hud/remote-transform.js'

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

interface HUDState {
  // Connection state
  connectionState: VirviConnectionState
  statusMessage: string
  errorMessage: string | null
  userName: string | null
  userScenes: Scene[]
  currentSceneId: string | null
  currentSceneName: string | null
  isNewScene: boolean

  // Panel state (active once connected)
  activePanel: HUDPanelType | null
  panelStates: Map<HUDPanelType, HUDPanelState>
  notifications: HUDNotification[]
  assets: AssetThumbnail[]
  budgetUsage: BudgetUsage | null
  budgetLimits: BudgetLimits | null
  worlds: WorldStatus[]
  upgradePrompt: { feature: string; tier: string } | null
  /** The scene was deployed without images/virvi/hud-v.png: draw a text V, not the image (else a white square). */
  hudIconMissing: boolean
  /** Scene-relative path of the launcher's icon: HUD_ICON_SRC, or the Creator Hub item's own copy. */
  hudIconSrc: string

  // Scene creation
  newSceneName: string

  // In-world setup + roles
  setupOffer: boolean
  setupMessage: string | null
  /** LIV-13: a newer @virvixr/dcl is out; shown under the tabs to people who can redeploy */
  updateNotice: string | null
  sceneRole: SceneRole | null
  /** LIV-32: a tenant's areas (they come in as 'viewer'); null for everyone else. */
  editAreas: EditArea[] | null
  roles: RolesData
  rolesError: string | null
  roleDraftWallet: string
  roleDraftRole: 'cohost' | 'editor' | 'viewer'
  confirmTransfer: string | null
  /** The `sceneId` path's "Editing is off" panel: while set, only Alerts and Stats show beside it. */
  editingOff: OffPanel | null
  /** A preview pass: Roles and every other control whose route refuses a preview pass are not offered. */
  rolesHidden: boolean
  /** The `sceneId` path: this wallet no longer gets a HUD (its role went). Launcher and panels go; card overlays stay. */
  retired: boolean

  // The scene's library (the Scene Library panel) + layout editing (host, co-hosts, editors)
  media: HUDMediaItem[]
  mediaLoaded: boolean
  /** The last media/layout load failed (the error is in editMessage) — show that, not "Loading…". */
  mediaFailed: boolean
  mediaFilter: 'all' | 'model' | 'image' | 'sound'
  mediaPage: number
  layout: HUDLayoutItem[]
  layoutLoaded: boolean
  layoutFailed: boolean
  layoutPage: number
  /** Multi-copy layout element whose inline copy selector is expanded. */
  pickingCopiesFor: string | null
  copiesPage: number
  // Admin-only opt-in Virvi City zones overlay & inline reconfigure drawer (zero bloat for visitors/non-city scenes)
  cityBuildings: HUDCityBuilding[]
  zonesVisible: boolean
  zoneSelectedId: string | null
  zoneDraft: HUDCityZoneDraft | null
  zoneBusy: boolean
  editMessage: { text: string; error: boolean; action?: { label: string; action: string } } | null
  confirmDelete: string | null
  /** The layout row whose "remove every copy" is awaiting confirmation (LIV-12). */
  confirmClear: string | null
  /** The item whose click action is being edited (LIV-126), its draft, and why the last save didn't go through. */
  clicking: { elementId: string; draft: ClickDraft } | null
  clickError: string | null
  /** The image or screen whose frame is being edited (LIV-129), its draft, and why the last save didn't go through. */
  framing: { elementId: string; draft: FrameSettings } | null
  frameError: string | null
  missingModels: number
  /** The Scene Library panel's Upload view: an upload link (this computer) and its QR (phone), minted on open. */
  upload: UploadViewState
  /** The Scene Library panel row being renamed, with the draft name. */
  renaming: { id: string; draft: string } | null

  // In-world transform editing (editors); mirrored from DclEditMode.state
  editMode: EditModeHUDState

  // Presets (host, co-hosts, editors; LIV-84): in the Events panel
  presets: HUDPreset[]
  activePresetId: string | null
  presetsLoaded: boolean
  presetsError: string | null
  /** The preset waiting for "Make live?" to be confirmed. */
  presetConfirm: string | null
  /** New (a copy of the live preset, or blank) or Rename, with the draft name. */
  presetDraft: { mode: 'new' | 'rename'; name: string; copy: boolean; targetId: string | null } | null
  presetBusy: boolean
  /** The next scheduled switch (LIV-86), and the run just skipped here (for Undo). */
  nextSwitch: HUDNextSwitch | null
  presetSkipped: { scheduleId: string; at: string } | null

  // Stream panel (host, co-hosts, editors; LIV-53): which stream each video screen plays
  streamScreens: HUDScreen[]
  streams: HUDStream[]
  streamsLoaded: boolean
  streamsError: string | null
  /** The screen whose stream list is open. */
  streamPicking: string | null
  /** The screen whose off image list is open (LIV-54). */
  offImagePicking: string | null
  /** LIV-163: the community streams the scene may show, and the screen whose fallback list is open. */
  communityStreams: HUDCommunityStream[]
  fallbackEditing: string | null
  streamImages: HUDImage[]
  streamBusy: boolean
  // Decentraland low-latency stream credentials & DCL Cast links (kept strictly in-memory in HUD)
  dclStreamOpen: boolean
  dclStreamBusy: boolean
  dclStreamAccess: DclStreamAccess | null
  dclStreamRevealKey: boolean
  dclStreamRevealUntil: number
  dclStreamCast: DclCastLinks | null
  dclStreamConfirm: 'reset' | 'revoke' | null
  dclStreamNotice: { text: string; error?: boolean } | null
  // Widgets panel (LIV-158)
  widgets: HUDWidget[]
  widgetDrafts: Record<string, string>
  widgetsError: string | null
  widgetBusy: boolean
  /** The Schedule-mode screen whose showings list is open (LIV-87); its showings, null while loading. */
  showingsFor: string | null
  showings: HUDShowing[] | null
  /** What the last control did, or why it was refused. */
  showingsNote: { text: string; error: boolean } | null

  // Raffle tab (host, co-hosts, editors; LIV-55): the scene's running raffle, else its newest draft
  raffle: HUDRaffle | null
  raffleLoaded: boolean
  raffleBusy: boolean

  // Open Mic tab (host, co-hosts, editors; LIV-288): stage crew console + quick-start
  openMicSessions: OpenMicSessionSummary[]
  openMicConsole: OpenMicConsoleSnapshot | null
  openMicLoaded: boolean
  openMicBusy: boolean
  openMicClockOffsetMs: number
  openMicTickMs: number
  openMicCueTargetSlotId: string | null
  openMicChatDraft: string
  openMicCreating: boolean
  openMicCreateTitle: string
  openMicCreateMaxMin: number
  openMicError: string | null

  // Smart wearable / remote HUD mode (LIV-192)
  hudMode: 'scene' | 'remote'
  hudActive: boolean
  remoteEditing: { elementId: string; instances: RemoteInstanceTransform[]; loading: boolean } | null
}

type SceneRole = 'host' | 'cohost' | 'editor' | 'viewer'
export type HUDMediaItem = { id: string; name: string; kind: 'image' | 'model' | 'sound'; status: HUDMediaStatus; error?: string }
export type UploadViewState = { open: boolean; loading: boolean; error: string | null; token: UploadToken | null }
export type { HUDLayoutItem } from './layout.js'
/** Host, co-hosts and editors: the whole scene (presets, streams, raffles). */
const canEditAll = () => state.sceneRole === 'host' || state.sceneRole === 'cohost' || state.sceneRole === 'editor'
/** A tenant (LIV-32) edits items inside their area; the server refuses the rest and says so. */
const isTenant = () => !canEditAll() && !!state.editAreas && state.editAreas.length > 0
/** May place, move and remove items: everyone who edits, tenants included. */
const canEdit = () => canEditAll() || isTenant()
const canManageZones = () => (state.sceneRole === 'host' || state.sceneRole === 'cohost') && !state.rolesHidden
type RolesData = { hostWallets: string[]; roles: { wallet: string; role: string; area?: EditArea | null; displayName?: string | null }[] }

const state: HUDState = {
  connectionState: 'idle',
  statusMessage: 'Initializing...',
  errorMessage: null,
  userName: null,
  userScenes: [],
  currentSceneId: null,
  currentSceneName: null,
  isNewScene: false,

  activePanel: null,
  panelStates: new Map(),
  notifications: [],
  assets: [],
  budgetUsage: null,
  budgetLimits: null,
  worlds: [],
  upgradePrompt: null,
  hudIconMissing: false,
  hudIconSrc: HUD_ICON_SRC,

  newSceneName: '',

  setupOffer: false,
  setupMessage: null,
  updateNotice: null,
  sceneRole: null,
  editAreas: null,
  roles: { hostWallets: [], roles: [] },
  rolesError: null,
  roleDraftWallet: '',
  roleDraftRole: 'editor',
  confirmTransfer: null,
  editingOff: null,
  rolesHidden: false,
  retired: false,

  media: [],
  mediaLoaded: false,
  mediaFailed: false,
  mediaFilter: 'all',
  mediaPage: 0,
  layout: [],
  layoutLoaded: false,
  layoutFailed: false,
  layoutPage: 0,
  pickingCopiesFor: null,
  copiesPage: 0,
  cityBuildings: [],
  zonesVisible: false,
  zoneSelectedId: null,
  zoneDraft: null,
  zoneBusy: false,
  editMessage: null,
  confirmDelete: null,
  confirmClear: null,
  clicking: null,
  clickError: null,
  framing: null,
  frameError: null,
  missingModels: 0,
  upload: { open: false, loading: false, error: null, token: null },
  renaming: null,
  editMode: NO_EDIT_MODE,

  presets: [],
  activePresetId: null,
  presetsLoaded: false,
  presetsError: null,
  presetConfirm: null,
  nextSwitch: null,
  presetSkipped: null,
  presetDraft: null,
  presetBusy: false,

  streamScreens: [],
  streams: [],
  streamsLoaded: false,
  streamsError: null,
  streamPicking: null,
  offImagePicking: null,
  communityStreams: [],
  fallbackEditing: null,
  streamImages: [],
  streamBusy: false,
  dclStreamOpen: false,
  dclStreamBusy: false,
  dclStreamAccess: null,
  dclStreamRevealKey: false,
  dclStreamRevealUntil: 0,
  dclStreamCast: null,
  dclStreamConfirm: null,
  dclStreamNotice: null,
  widgets: [],
  widgetDrafts: {},
  widgetsError: null,
  widgetBusy: false,
  showingsFor: null,
  showings: null,
  showingsNote: null,

  raffle: null,
  raffleLoaded: false,
  raffleBusy: false,

  openMicSessions: [],
  openMicConsole: null,
  openMicLoaded: false,
  openMicBusy: false,
  openMicClockOffsetMs: 0,
  openMicTickMs: Date.now(),
  openMicCueTargetSlotId: null,
  openMicChatDraft: '',
  openMicCreating: false,
  openMicCreateTitle: 'Open Mic Night',
  openMicCreateMaxMin: 10,
  openMicError: null,

  hudMode: 'scene',
  hudActive: true,
  remoteEditing: null,
}

/** The raffle and BEAT overlays (raffle/RaffleOverlay.tsx, beat/BeatOverlay.tsx), drawn in this tree so the scene has one Virvi UI root. */
const overlays: (() => ReactEcs.JSX.Element | null)[] = []
/** Optional companion panel rendered beside the HUD (e.g. smart wearable My Scenes panel, LIV-192). */
let extraRenderer: (() => ReactEcs.JSX.Element | null) | null = null
let onPanelChanged: ((panel: HUDPanelType | null) => void) | null = null

// Callbacks
let onPanelAction: ((panel: HUDPanelType, action: string, data?: any) => void) | null = null
let onSceneAction: ((action: string, data?: any) => void) | null = null

export function setHUDActionHandler(handler: (panel: HUDPanelType, action: string, data?: any) => void) {
  onPanelAction = handler
}

export function setSceneActionHandler(handler: (action: string, data?: any) => void) {
  onSceneAction = handler
}

// ---------------------------------------------------------------------------
// Colors
// ---------------------------------------------------------------------------

const C = {
  bg: Color4.create(0.06, 0.06, 0.1, 0.96),
  bgLight: Color4.create(0.1, 0.1, 0.16, 1),
  bgHover: Color4.create(0.14, 0.14, 0.2, 1),
  bgCard: Color4.create(0.09, 0.09, 0.14, 1),
  border: Color4.create(0.18, 0.18, 0.26, 1),
  text: Color4.create(1, 1, 1, 1),
  // Text colours pass WCAG AA (4.5:1) on every panel background (LIV-42; test/hud-contrast.test.ts)
  textDim: Color4.create(0.66, 0.66, 0.72, 1),
  textMuted: Color4.create(0.58, 0.58, 0.63, 1),
  accent: Color4.create(0.35, 0.38, 0.92, 1),
  /** The accent as text on the dark panels (the accent itself is a fill under white text). */
  accentText: Color4.create(0.62, 0.66, 1, 1),
  accentHover: Color4.create(0.25, 0.28, 0.82, 1),
  accentSoft: Color4.create(0.35, 0.38, 0.92, 0.15),
  success: Color4.create(0.18, 0.75, 0.38, 1),
  successSoft: Color4.create(0.18, 0.75, 0.38, 0.15),
  warning: Color4.create(0.88, 0.68, 0.08, 1),
  /** A fill under white text; red text uses dangerText. */
  danger: Color4.create(0.78, 0.2, 0.2, 1),
  dangerText: Color4.create(1, 0.5, 0.5, 1),
  /** Virvi cyan #08DDEB, the launcher dot when connected */
  virvi: Color4.create(8 / 255, 221 / 255, 235 / 255, 1),
  transparent: Color4.create(0, 0, 0, 0),
  white08: Color4.create(1, 1, 1, 0.08),
  white15: Color4.create(1, 1, 1, 0.15),
}

// ---------------------------------------------------------------------------
// Shared Components
// ---------------------------------------------------------------------------

const LAUNCHER_SIZE = 44
const LAUNCHER_ICON = 34
const LAUNCHER_DOT = hudIconDot(LAUNCHER_ICON)

/** The launcher: the Virvi symbol on the dark square; its dot is the connection status. */
function HUDToggleButton() {
  const dotColor =
    state.connectionState === 'connected' ? C.virvi : state.connectionState === 'error' ? C.danger : C.warning

  return (
    <UiEntity
      uiTransform={{
        positionType: 'absolute',
        position: { right: 12, top: 12 },
        width: LAUNCHER_SIZE,
        height: LAUNCHER_SIZE,
        alignItems: 'center',
        justifyContent: 'center',
      }}
      uiBackground={{ color: C.bg }}
      onMouseDown={() => { markHudPress(); setHudVisible(!isHudVisible()) }}
    >
      <UiEntity
        uiTransform={{ width: LAUNCHER_ICON, height: LAUNCHER_ICON, alignItems: 'center', justifyContent: 'center' }}
        uiBackground={state.hudIconMissing ? undefined : { texture: { src: state.hudIconSrc }, textureMode: 'stretch', color: C.text }}
      >
        {state.hudIconMissing && <Label value="V" fontSize={26} color={C.text} textAlign="middle-center" />}
        {/* Status dot, where the symbol's dot is */}
        <UiEntity
          uiTransform={{
            positionType: 'absolute',
            position: { left: LAUNCHER_DOT.left, top: LAUNCHER_DOT.top },
            width: LAUNCHER_DOT.diameter,
            height: LAUNCHER_DOT.diameter,
            borderRadius: LAUNCHER_DOT.diameter / 2,
          }}
          uiBackground={{ color: dotColor }}
        />
      </UiEntity>
    </UiEntity>
  )
}

function PanelHeader({ title, onClose, subtitle }: { title: string; onClose: () => void; subtitle?: string }) {
  return (
    <UiEntity
      uiTransform={{
        width: '100%',
        height: subtitle ? 48 : 40,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: { left: 14, right: 10, top: 4, bottom: 4 },
      }}
      uiBackground={{ color: C.bgLight }}
    >
      <UiEntity uiTransform={{ flexDirection: 'column' }}>
        <Label value={title} fontSize={14} color={C.text} />
        {subtitle && <Label value={subtitle} fontSize={10} color={C.textDim} />}
      </UiEntity>
      <UiEntity
        uiTransform={{ width: 28, height: 28, alignItems: 'center', justifyContent: 'center' }}
        uiBackground={{ color: C.white08 }}
        onMouseDown={() => { markHudPress(); onClose() }}
      >
        <Label value="X" fontSize={12} color={C.textDim}
          uiTransform={{ width: 28, height: 28 }} />
      </UiEntity>
    </UiEntity>
  )
}

function Button({ label, color, textColor, onPress, width, height, fontSize }: {
  label: string; color?: ReturnType<typeof Color4.create>;
  textColor?: ReturnType<typeof Color4.create>;
  onPress: () => void; width?: number; height?: number; fontSize?: number; key?: string | number
}) {
  const w = width || ('100%' as any)
  const h = height || 36
  return (
    <UiEntity
      uiTransform={{
        width: w,
        height: h,
        alignItems: 'center',
        justifyContent: 'center',
      }}
      uiBackground={{ color: color || C.bgHover }}
      onMouseDown={() => { markHudPress(); onPress() }}
    >
      <Label value={label} fontSize={fontSize || 12} color={textColor || C.text}
        uiTransform={{ width: w, height: h }} />
    </UiEntity>
  )
}

function Divider() {
  return (
    <UiEntity
      uiTransform={{ width: '100%', height: 1, margin: { top: 4, bottom: 4 } }}
      uiBackground={{ color: C.white08 }}
    />
  )
}

// ---------------------------------------------------------------------------
// Setup Flow Screens
// ---------------------------------------------------------------------------

function ConnectingScreen() {
  const messages: Record<string, string> = {
    idle: 'Initializing Virvi...',
    authenticating: 'Authenticating with Decentraland...',
    authenticated: 'Signed in! Loading scenes...',
    discovering_scene: 'Looking for your scenes...',
    scene_ready: 'Scene found! Connecting...',
    connecting: 'Connecting to scene...',
    connected: 'Connected!',
    error: 'Connection failed',
  }

  const msg = state.statusMessage || messages[state.connectionState] || 'Working...'

  return (
    <UiEntity
      uiTransform={{
        positionType: 'absolute',
        position: { right: 12, top: 62 },
        width: 320,
        flexDirection: 'column',
        padding: 16,
      }}
      uiBackground={{ color: C.bg }}
    >
      {/* Virvi Header */}
      <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', alignItems: 'center', margin: { bottom: 12 } }}>
        <Label value="Virvi" fontSize={16} color={C.text} />
      </UiEntity>

      {/* Status */}
      <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', alignItems: 'center', padding: 16 }}>
        <Label value={msg} fontSize={12} color={C.textDim} />

        {/* Progress dots animation */}
        {state.connectionState !== 'error' && state.connectionState !== 'connected' && (
          <Label value="..." fontSize={18} color={C.accentText}
            uiTransform={{ margin: { top: 8 } }} />
        )}

        {/* Error display */}
        {state.connectionState === 'error' && state.errorMessage && (
          <UiEntity uiTransform={{ width: '100%', margin: { top: 8 }, padding: 8 }}
            uiBackground={{ color: Color4.create(0.88, 0.28, 0.28, 0.15) }}>
            <Label value={state.errorMessage} fontSize={10} color={C.dangerText} />
          </UiEntity>
        )}

        {/* Retry button on error */}
        {state.connectionState === 'error' && (
          <UiEntity uiTransform={{ margin: { top: 12 } }}>
            <Button label="Retry" color={C.accent}
              onPress={() => onSceneAction?.('retry')} width={100} />
          </UiEntity>
        )}
      </UiEntity>

      {/* User info if authenticated */}
      {state.userName && (
        <UiEntity uiTransform={{ width: '100%', margin: { top: 8 } }}>
          <Divider />
          <Label value={`Signed in as ${state.userName}`} fontSize={10} color={C.textMuted}
            uiTransform={{ margin: { top: 4 } }} />
        </UiEntity>
      )}
    </UiEntity>
  )
}

function SceneSetupScreen() {
  return (
    <UiEntity
      uiTransform={{
        positionType: 'absolute',
        position: { right: 12, top: 62 },
        width: 340,
        flexDirection: 'column',
      }}
      uiBackground={{ color: C.bg }}
    >
      {/* Header */}
      <UiEntity
        uiTransform={{
          width: '100%',
          height: 52,
          flexDirection: 'column',
          justifyContent: 'center',
          padding: { left: 14, right: 14 },
        }}
        uiBackground={{ color: C.bgLight }}
      >
        <Label value="Virvi" fontSize={15} color={C.text} />
        <Label value={state.userName ? `Welcome, ${state.userName}` : 'Scene Setup'} fontSize={10} color={C.textDim} />
      </UiEntity>

      <UiEntity uiTransform={{ padding: { left: 14, right: 14, top: 12, bottom: 14 }, flexDirection: 'column' }}>
        {/* Existing scenes */}
        {state.userScenes.length > 0 && (
          <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', margin: { bottom: 12 } }}>
            <Label value="Your Scenes" fontSize={12} color={C.text}
              uiTransform={{ margin: { bottom: 6 } }} />
            {state.userScenes.slice(0, 5).map((scene, i) => (
              <UiEntity
                key={scene.id || i}
                uiTransform={{
                  width: '100%',
                  height: 40,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: { left: 10, right: 10 },
                  margin: { bottom: 3 },
                }}
                uiBackground={{ color: C.bgCard }}
                onMouseDown={() => { markHudPress(); onSceneAction?.('select_scene', { sceneId: scene.id }) }}
              >
                <UiEntity uiTransform={{ flexDirection: 'column' }}>
                  <Label value={scene.name || 'Untitled'} fontSize={11} color={C.text} />
                  <Label value={scene.id.slice(0, 8) + '...'} fontSize={10} color={C.textMuted} />
                </UiEntity>
                <Label value="Connect >" fontSize={10} color={C.accentText} />
              </UiEntity>
            ))}
          </UiEntity>
        )}

        <Divider />

        {/* Create new scene */}
        <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', margin: { top: 8 } }}>
          <Label value={state.userScenes.length > 0 ? 'Or Create New' : 'Create Your First Scene'} fontSize={12} color={C.text}
            uiTransform={{ margin: { bottom: 6 } }} />

          <Label value="Scene Name" fontSize={10} color={C.textDim}
            uiTransform={{ margin: { bottom: 3 } }} />
          <Input
            uiTransform={{ width: '100%', height: 36 }}
            uiBackground={{ color: C.bgCard }}
            color={C.text}
            placeholderColor={C.textMuted}
            placeholder="My Awesome Scene"
            fontSize={12}
            value={state.newSceneName}
            onChange={(value) => { state.newSceneName = value }}
          />

          <UiEntity uiTransform={{ margin: { top: 10 } }}>
            <Button
              label="Create Scene"
              color={C.accent}
              onPress={() => {
                const name = state.newSceneName.trim() || `${state.userName || 'My'}'s Scene`
                onSceneAction?.('create_scene', { name })
              }}
            />
          </UiEntity>
        </UiEntity>

        {/* Info text */}
        <UiEntity uiTransform={{ margin: { top: 12 } }}>
          <Label
            value="Your Decentraland wallet is automatically linked to your Virvi account."
            fontSize={10}
            color={C.textMuted}
          />
        </UiEntity>
      </UiEntity>
    </UiEntity>
  )
}

function SetupOfferScreen() {
  return (
    <UiEntity
      uiTransform={{
        positionType: 'absolute',
        position: { right: 12, top: 62 },
        width: 340,
        flexDirection: 'column',
      }}
      uiBackground={{ color: C.bg }}
    >
      <PanelHeader title="Set up Virvi here" onClose={() => { setHudVisible(false) }} />
      <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', padding: 12 }}>
        <Label
          value="Manage this scene's screens, streams and events from here, see its visitor analytics, and invite your crew. You'll be the host."
          fontSize={12} color={C.text} textAlign="top-left"
          uiTransform={{ width: '100%', height: 64, margin: { bottom: 8 } }}
        />
        {state.setupMessage && (
          <Label value={state.setupMessage} fontSize={11} color={C.warning} textAlign="top-left"
            uiTransform={{ width: '100%', height: 32, margin: { bottom: 6 } }} />
        )}
        <Button
          label="Set up Virvi here"
          color={C.accent}
          onPress={() => {
            // Hide the card so the connecting spinner shows; showSetupOffer() brings it back on failure
            state.setupOffer = false
            onSceneAction?.('setup_here')
          }}
          width={316}
          height={40}
          fontSize={13}
        />
      </UiEntity>
    </UiEntity>
  )
}

const roleLabel = (role: string) => (role === 'cohost' ? 'Co-host' : role === 'editor' ? 'Editor' : role === 'viewer' ? 'Viewer' : role)
const shortWallet = (w: string) => `${w.slice(0, 6)}…${w.slice(-4)}`

function RolesPanel() {
  const isHost = state.sceneRole === 'host'
  const assigned = new Set([...state.roles.hostWallets, ...state.roles.roles.map((r) => r.wallet)].map((w) => w.toLowerCase()))
  const here = nearbyPlayers().filter((p) => !assigned.has(p.address))
  const add = (wallet: string) => onSceneAction?.('roles_add', { wallet, role: state.roleDraftRole })

  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column' }}>
      <PanelHeader title="Roles" subtitle={state.currentSceneName || undefined}
        onClose={() => { state.activePanel = null; state.confirmTransfer = null }} />
      <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', padding: 8 }}>
        {state.rolesError && (
          <Label value={state.rolesError} fontSize={10} color={C.dangerText} textAlign="top-left"
            uiTransform={{ width: '100%', height: 28 }} />
        )}

        {state.roles.hostWallets.slice(0, 1).map((w) => (
          <UiEntity key={w} uiTransform={{ width: '100%', height: 28, flexDirection: 'row', alignItems: 'center', padding: { left: 8 }, margin: { bottom: 2 } }}
            uiBackground={{ color: C.bgCard }}>
            <Label value={`${shortWallet(w)} — Host`} fontSize={12} color={C.text} />
          </UiEntity>
        ))}

        {state.roles.roles.map((r) => (
          <UiEntity key={r.wallet}
            uiTransform={{ width: '100%', height: 30, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: { left: 8, right: 4 }, margin: { bottom: 2 } }}
            uiBackground={{ color: C.bgCard }}>
            <Label value={`${r.displayName || shortWallet(r.wallet)} — ${roleLabel(r.role)}${r.role === 'editor' && r.area ? ' (area)' : ''}`} fontSize={12} color={C.text}
              textAlign="middle-left" uiTransform={{ width: 170 }} />
            <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
              {isHost && r.role === 'cohost' && (
                state.confirmTransfer === r.wallet
                  ? <Button label="Confirm" color={C.warning} textColor={C.bg}
                      onPress={() => { state.confirmTransfer = null; onSceneAction?.('roles_transfer', { wallet: r.wallet }) }}
                      width={70} height={24} fontSize={10} />
                  : <Button label="Make host" onPress={() => { state.confirmTransfer = r.wallet }} width={70} height={24} fontSize={10} />
              )}
              <UiEntity uiTransform={{ width: 4 }} />
              <Button label="Remove" color={C.danger} onPress={() => onSceneAction?.('roles_remove', { wallet: r.wallet })}
                width={60} height={24} fontSize={10} />
            </UiEntity>
          </UiEntity>
        ))}
        {state.confirmTransfer && (
          <Label value={`Make ${shortWallet(state.confirmTransfer)} the host? You'll become a co-host.`} fontSize={10} color={C.warning}
            textAlign="top-left" uiTransform={{ width: '100%', height: 22 }} />
        )}

        <Divider />
        <Label value="Add as" fontSize={11} color={C.textDim} uiTransform={{ height: 20 }} />
        <UiEntity uiTransform={{ width: '100%', height: 30, flexDirection: 'row', justifyContent: 'space-between' }}>
          {(['cohost', 'editor', 'viewer'] as const).map((role) => (
            <Button key={role} label={roleLabel(role)} color={state.roleDraftRole === role ? C.accent : undefined}
              onPress={() => { state.roleDraftRole = role }} width={102} height={26} fontSize={11} />
          ))}
        </UiEntity>

        <Label value="People here" fontSize={11} color={C.textDim} uiTransform={{ height: 22 }} />
        {here.length === 0 && <Label value="No one else here right now" fontSize={10} color={C.textMuted} uiTransform={{ height: 20 }} />}
        {here.slice(0, 6).map((p) => (
          <UiEntity key={p.address} uiTransform={{ width: '100%', height: 28, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Label value={p.name} fontSize={11} color={C.text} textAlign="middle-left" uiTransform={{ width: 240 }} />
            <Button label="Add" color={C.accent} onPress={() => add(p.address)} width={60} height={24} fontSize={10} />
          </UiEntity>
        ))}

        <Input
          uiTransform={{ width: '100%', height: 36, margin: { top: 6, bottom: 6 } }}
          uiBackground={{ color: C.bgCard }}
          color={C.text}
          placeholderColor={C.textMuted}
          placeholder="or paste a wallet address (0x…)"
          fontSize={11}
          value={state.roleDraftWallet}
          onChange={(v) => { state.roleDraftWallet = v }}
        />
        <Button
          label="Add address"
          color={C.accent}
          onPress={() => {
            const wallet = state.roleDraftWallet.trim()
            if (/^0x[0-9a-fA-F]{40}$/.test(wallet)) add(wallet.toLowerCase())
            else state.rolesError = 'That is not a wallet address'
          }}
          height={30}
        />
      </UiEntity>
    </UiEntity>
  )
}

function ConnectedBanner() {
  if (!state.isNewScene) return null

  return (
    <UiEntity
      uiTransform={{
        positionType: 'absolute',
        position: { right: 12, top: 62 },
        width: 320,
        flexDirection: 'column',
        padding: 14,
      }}
      uiBackground={{ color: C.bg }}
    >
      <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center', margin: { bottom: 8 } }}>
        <Label value="+" fontSize={14} color={C.success} uiTransform={{ margin: { right: 6 } }} />
        <Label value="Scene Created!" fontSize={14} color={C.text} />
      </UiEntity>
      <Label value={`"${state.currentSceneName || 'New Scene'}" is ready.`} fontSize={11} color={C.textDim} />
      <Label value="Use the Virvi button to manage your scene." fontSize={10} color={C.textMuted}
        uiTransform={{ margin: { top: 4 } }} />
      <UiEntity uiTransform={{ margin: { top: 10 } }}>
        <Button label="Got it" color={C.accent}
          onPress={() => { state.isNewScene = false }} />
      </UiEntity>
    </UiEntity>
  )
}

/** Editing is off (the `sceneId` path): what the server said, and the next step. In place of the edit tabs. */
function EditingOffPanel() {
  const p = state.editingOff
  if (!p) return null
  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column' }}>
      <PanelHeader title={p.heading} subtitle={state.currentSceneName || undefined} onClose={() => { setHudVisible(false) }} />
      <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', padding: 12 }}>
        <Label value={p.body} fontSize={12} color={C.text} textAlign="top-left"
          uiTransform={{ width: '100%', height: 60, margin: { bottom: 8 } }} />
        {p.button && (
          <Button label={p.button.label} color={C.accent} onPress={() => onSceneAction?.(p.button!.action)}
            width={316} height={36} fontSize={13} />
        )}
      </UiEntity>
    </UiEntity>
  )
}

// ---------------------------------------------------------------------------
// Nav Bar (connected state)
// ---------------------------------------------------------------------------

// Action tab: opens the scene's analytics dashboard in the browser instead of switching panel
const ACTION_STATS = '__stats'

function NavBar() {
  const panels: Array<{ type: HUDPanelType | typeof ACTION_STATS; label: string }> = [
    { type: HUDPanelType.SCENE_LAYOUT, label: 'Layout' },
    // The Scene Library panel (the scene's models and images): "Scene Library" doesn't fit a tab once there are eight
    { type: HUDPanelType.ASSET_BROWSER, label: 'Library' },
    { type: HUDPanelType.EVENT_CONTROL, label: 'Events' },
    { type: HUDPanelType.STREAM_CONTROL, label: 'Stream' },
    { type: HUDPanelType.WORLD_STATUS, label: 'Worlds' },
    { type: HUDPanelType.NOTIFICATIONS, label: 'Alerts' },
  ]
  // Host and co-hosts manage who else can work on this setup (not through a preview pass, nor raffles)
  const hasRoles = (state.sceneRole === 'host' || state.sceneRole === 'cohost') && !state.rolesHidden
  // Editing is off: the panel stands in for the edit tabs; Alerts and Stats stay
  const tabs: Array<{ type: HUDPanelType | typeof ACTION_STATS; label: string }> = state.editingOff ? [
    { type: HUDPanelType.NOTIFICATIONS, label: 'Alerts' },
    { type: ACTION_STATS, label: 'Stats' },
  ] : [
    ...panels,
    ...(hasRoles ? [{ type: HUDPanelType.ROLES, label: 'Roles' }] : []),
    ...(canEditAll() && !state.rolesHidden ? [{ type: HUDPanelType.RAFFLE, label: 'Raffle' }] : []),
    ...(canEditAll() ? [{ type: HUDPanelType.OPEN_MIC, label: 'Mic' }] : []),
    // Only in scenes that have widgets: most don't
    ...(canEditAll() && state.widgets.length > 0 ? [{ type: HUDPanelType.WIDGETS, label: 'Widgets' }] : []),
    // The HUD only renders the NavBar for connected role holders, so every role gets Stats
    { type: ACTION_STATS, label: 'Stats' },
  ]

  return (
    <UiEntity
      uiTransform={{
        width: '100%',
        height: 36,
        flexDirection: 'row',
        alignItems: 'center',
      }}
      uiBackground={{ color: C.bgLight }}
    >
      {tabs.map(p => (
        <UiEntity
          key={p.type}
          // Equal-width tabs so every label fits on one line, however many tabs there are
          uiTransform={{ width: `${100 / tabs.length}%`, height: 36, justifyContent: 'center', alignItems: 'center' }}
          uiBackground={{ color: state.activePanel === p.type ? C.accent : C.transparent }}
          onMouseDown={() => {
            markHudPress()
            if (p.type === ACTION_STATS) {
              onSceneAction?.('open_analytics')
              return
            }
            state.activePanel = state.activePanel === p.type ? null : p.type
            const opened = state.activePanel === p.type
            state.confirmDelete = null
            state.confirmClear = null
            state.pickingCopiesFor = null
            state.editMessage = null
            if (p.type === HUDPanelType.ROLES) {
              state.confirmTransfer = null
              if (opened) onSceneAction?.('roles_refresh')
            } else if (p.type === HUDPanelType.SCENE_LAYOUT) {
              if (opened) onSceneAction?.('layout_refresh')
            } else if (p.type === HUDPanelType.ASSET_BROWSER) {
              if (opened && canEdit()) onSceneAction?.('media_refresh')
            } else if (p.type === HUDPanelType.STREAM_CONTROL) {
              state.streamPicking = null
              state.showingsFor = null
              state.offImagePicking = null
              if (opened && canEditAll()) onSceneAction?.('streams_refresh')
            } else if (p.type === HUDPanelType.WIDGETS) {
              state.widgetsError = null
              state.widgetDrafts = {}
            } else if (p.type === HUDPanelType.RAFFLE) {
              if (opened) onSceneAction?.('raffle_refresh')
            } else if (p.type === HUDPanelType.OPEN_MIC) {
              state.openMicError = null
              if (opened) onSceneAction?.('open_mic_refresh')
            } else if (p.type === HUDPanelType.EVENT_CONTROL) {
              state.presetConfirm = null
              state.presetDraft = null
              if (opened && canEditAll() && !state.rolesHidden) onSceneAction?.('presets_refresh')
              onPanelAction?.(p.type, 'open')
            } else {
              onPanelAction?.(p.type, 'open')
            }
          }}
        >
          <Label value={p.label} fontSize={tabs.length > 7 ? 10 : 11} textWrap="nowrap" color={state.activePanel === p.type ? C.text : C.textDim}
            uiTransform={{ width: '100%', height: 36 }} />
        </UiEntity>
      ))}
    </UiEntity>
  )
}

// ---------------------------------------------------------------------------
// Panel: Scene Layout
// ---------------------------------------------------------------------------

function EditMessage() {
  if (!state.editMessage) return null
  const { action } = state.editMessage
  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column' }}>
      <Label value={state.editMessage.text} fontSize={10} color={state.editMessage.error ? C.dangerText : C.success}
        textAlign="top-left" uiTransform={{ width: '100%', height: 24 }} />
      {action && (
        <UiEntity uiTransform={{ width: '100%', margin: { bottom: 6 } }}>
          <Button label={action.label} color={C.accent} height={26} fontSize={11}
            onPress={() => onSceneAction?.(action.action)} />
        </UiEntity>
      )}
    </UiEntity>
  )
}

function PaginationBar({
  page,
  totalPages,
  start,
  end,
  total,
  onPage,
}: {
  page: number
  totalPages: number
  start: number
  end: number
  total: number
  onPage: (next: number) => void
}) {
  if (totalPages <= 1) return null
  const hasPrev = page > 0
  const hasNext = page + 1 < totalPages
  return (
    <UiEntity
      uiTransform={{
        width: '100%',
        height: 28,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        margin: { top: 6 },
      }}
    >
      <Button
        label="< Prev"
        color={hasPrev ? C.bgHover : C.bgCard}
        textColor={hasPrev ? C.text : C.textMuted}
        width={66}
        height={24}
        fontSize={10}
        onPress={() => { if (hasPrev) onPage(page - 1) }}
      />
      <Label
        value={`${start}–${end} of ${total}`}
        fontSize={10}
        color={C.textDim}
        textAlign="middle-center"
        uiTransform={{ height: 22 }}
      />
      <Button
        label="Next >"
        color={hasNext ? C.bgHover : C.bgCard}
        textColor={hasNext ? C.text : C.textMuted}
        width={66}
        height={24}
        fontSize={10}
        onPress={() => { if (hasNext) onPage(page + 1) }}
      />
    </UiEntity>
  )
}

function SceneLayoutPanel() {
  const editable = canEdit()
  const elements = state.layout
  const slice = paginate(elements, state.layoutPage, 12)
  if (slice.page !== state.layoutPage) state.layoutPage = slice.page
  const selectedSk = state.editMode.active ? state.editMode.selectedSk : null

  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column' }}>
      <PanelHeader
        title="Scene Layout"
        subtitle={state.currentSceneName || undefined}
        onClose={() => {
          state.activePanel = null
          state.confirmDelete = null
          state.confirmClear = null
          state.clicking = null
          state.framing = null
          state.pickingCopiesFor = null
        }}
      />
      <UiEntity uiTransform={{ width: '100%', padding: 8, flexDirection: 'column' }}>
        <EditMessage />
        {isTenant() && (
          <Label value={tenantAreaLine(state.editAreas!)} fontSize={10} color={C.textDim} textAlign="top-left" uiTransform={{ width: '100%', height: 28, margin: { bottom: 4 } }} />
        )}
        {editable && state.hudMode === 'scene' && (
          <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', alignItems: 'center', margin: { bottom: 6 } }}>
            <UiEntity uiTransform={{ flexGrow: 1 }}>
              <Button label="Edit layout" color={C.accent} height={30} fontSize={11}
                onPress={() => { state.activePanel = null; state.pickingCopiesFor = null; onPanelChanged?.(null); onSceneAction?.('edit_enter') }} />
            </UiEntity>
            {canManageZones() && state.cityBuildings.length > 0 && (
              <UiEntity uiTransform={{ margin: { left: 6 } }}>
                <Button
                  label={state.zonesVisible ? 'Hide zones' : 'Zones'}
                  color={state.zonesVisible ? C.accent : C.bgCard}
                  width={state.zonesVisible ? 84 : 66}
                  height={30}
                  fontSize={11}
                  onPress={() => onSceneAction?.('zones_toggle')}
                />
              </UiEntity>
            )}
          </UiEntity>
        )}
        {canManageZones() && state.zonesVisible && state.cityBuildings.length > 0 && <CityZonesCard />}
        {editable && state.hudMode === 'scene' && elements.length > 0 && (
          <Label
            value="Click an item name to select & move it"
            fontSize={10}
            color={C.textDim}
            textAlign="middle-left"
            uiTransform={{ width: '100%', height: 16, margin: { bottom: 4 } }}
          />
        )}
        {elements.length === 0 ? (
          <UiEntity uiTransform={{ width: '100%', padding: 16, flexDirection: 'column', alignItems: 'center' }}>
            <Label value={state.layoutFailed ? "Couldn't load the layout" : state.layoutLoaded ? 'No elements yet' : 'Loading…'} fontSize={12} color={C.textDim} />
            {state.layoutLoaded && !state.layoutFailed && editable && (
              <Label value="Place images and models from the Assets panel" fontSize={10} color={C.textMuted}
                uiTransform={{ margin: { top: 4 } }} />
            )}
          </UiEntity>
        ) : (
          <UiEntity uiTransform={{ width: '100%', maxHeight: 340, flexDirection: 'column', overflow: 'scroll' }}>
            {slice.items.map((el) => {
              const isSelected = !!selectedSk && !!el.instances?.some((inst) => inst.id === selectedSk)
              const selectable = editable && state.hudMode === 'scene' && el.copies > 0
              const picking = state.pickingCopiesFor === el.id
              return (
                <UiEntity key={el.id} uiTransform={{ width: '100%', flexDirection: 'column' }}>
                  <UiEntity
                    uiTransform={{
                      width: '100%',
                      height: 34,
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: { left: 10, right: 4 },
                      margin: { bottom: 2 },
                    }}
                    uiBackground={{ color: isSelected || picking ? C.bgHover : C.bgCard }}
                  >
                    <UiEntity
                      uiTransform={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        width: editable ? rowNameWidth(el.type) : 260,
                        height: 30,
                      }}
                      onMouseDown={selectable ? () => {
                        markHudPress()
                        state.confirmDelete = null
                        state.confirmClear = null
                        state.clicking = null
                        state.framing = null
                        if (el.copies > 1 && el.instances && el.instances.length > 1) {
                          if (state.pickingCopiesFor === el.id) {
                            state.pickingCopiesFor = null
                          } else {
                            state.pickingCopiesFor = el.id
                            state.copiesPage = 0
                          }
                        } else {
                          state.pickingCopiesFor = null
                          onSceneAction?.('layout_select', { elementId: el.id, instanceId: el.instances?.[0]?.id })
                        }
                      } : undefined}
                    >
                      <Label value={el.type.toUpperCase().slice(0, 3)} fontSize={10} color={isSelected ? C.accentText : C.textMuted}
                        uiTransform={{ margin: { right: 6 } }} />
                      <Label value={el.name || 'Unnamed'} fontSize={11} color={isSelected ? C.accentText : el.enabled ? C.text : C.textDim} textAlign="middle-left" />
                      {el.copies > 1 && (
                        <Label value={`×${el.copies}`} fontSize={10} color={picking ? C.accentText : C.textMuted} uiTransform={{ margin: { left: 4 } }} />
                      )}
                    </UiEntity>
                    {!editable ? (
                      <Label value={el.enabled ? 'ON' : 'OFF'} fontSize={10} color={el.enabled ? C.success : C.textDim} />
                    ) : state.confirmDelete === el.id ? (
                      <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
                        <Button label="Delete" color={C.danger}
                          onPress={() => { state.confirmDelete = null; onSceneAction?.('layout_delete', { elementId: el.id }) }}
                          width={56} height={24} fontSize={10} />
                        <UiEntity uiTransform={{ width: 4 }} />
                        <Button label="Cancel" onPress={() => { state.confirmDelete = null }} width={56} height={24} fontSize={10} />
                      </UiEntity>
                    ) : state.confirmClear === el.id ? (
                      <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
                        <Button label="Remove" color={C.danger}
                          onPress={() => { state.confirmClear = null; onSceneAction?.('layout_clear', { elementId: el.id }) }}
                          width={56} height={24} fontSize={10} />
                        <UiEntity uiTransform={{ width: 4 }} />
                        <Button label="Cancel" onPress={() => { state.confirmClear = null }} width={56} height={24} fontSize={10} />
                      </UiEntity>
                    ) : (
                      <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
                        <Button label={el.enabled ? 'Hide' : 'Show'} color={el.enabled ? undefined : C.accent}
                          onPress={() => onSceneAction?.('layout_toggle', { elementId: el.id, enabled: !el.enabled })}
                          width={ROW_BUTTON.toggle} height={24} fontSize={10} />
                        {DUPLICABLE_TYPES.has(el.type) && <UiEntity uiTransform={{ width: 3 }} />}
                        {DUPLICABLE_TYPES.has(el.type) && (
                          <Button label="Copy"
                            onPress={() => { state.confirmDelete = null; state.confirmClear = null; onSceneAction?.('layout_duplicate', { elementId: el.id }) }}
                            width={ROW_BUTTON.copy} height={24} fontSize={10} />
                        )}
                        <UiEntity uiTransform={{ width: 3 }} />
                        <Button label="Delete" color={C.danger} onPress={() => { state.confirmClear = null; state.confirmDelete = el.id }}
                          width={ROW_BUTTON.delete} height={24} fontSize={10} />
                        {el.copies > 0 && <UiEntity uiTransform={{ width: 3 }} />}
                        {el.copies > 0 && (
                          <Button label="Clear" onPress={() => { state.confirmDelete = null; state.confirmClear = el.id }}
                            width={ROW_BUTTON.clear} height={24} fontSize={10} />
                        )}
                        {CLICKABLE_TYPES.has(el.type) && <UiEntity uiTransform={{ width: 3 }} />}
                        {CLICKABLE_TYPES.has(el.type) && (
                          <Button label="Click" color={state.clicking?.elementId === el.id ? C.accent : undefined}
                            onPress={() => {
                              state.confirmDelete = null
                              state.confirmClear = null
                              state.clickError = null
                              state.framing = null
                              state.pickingCopiesFor = null
                              state.clicking = state.clicking?.elementId === el.id ? null : { elementId: el.id, draft: clickDraftOf(el.click) }
                            }}
                            width={ROW_BUTTON.click} height={24} fontSize={10} />
                        )}
                        {FRAMEABLE.has(el.type) && <UiEntity uiTransform={{ width: 3 }} />}
                        {FRAMEABLE.has(el.type) && (
                          <Button label="Frame" color={state.framing?.elementId === el.id ? C.accent : undefined}
                            onPress={() => {
                              state.confirmDelete = null
                              state.confirmClear = null
                              state.clicking = null
                              state.frameError = null
                              state.remoteEditing = null
                              state.pickingCopiesFor = null
                              state.framing = state.framing?.elementId === el.id ? null : { elementId: el.id, draft: frameDraftOf(el.frame) }
                            }}
                            width={ROW_BUTTON.frame} height={24} fontSize={10} />
                        )}
                        {state.hudMode === 'remote' && <UiEntity uiTransform={{ width: 3 }} />}
                        {state.hudMode === 'remote' && (
                          <Button label="Pos" color={state.remoteEditing?.elementId === el.id ? C.accent : undefined}
                            onPress={() => {
                              state.confirmDelete = null
                              state.confirmClear = null
                              state.clicking = null
                              state.framing = null
                              state.pickingCopiesFor = null
                              if (state.remoteEditing?.elementId === el.id) {
                                state.remoteEditing = null
                              } else {
                                state.remoteEditing = { elementId: el.id, instances: [], loading: true }
                                onSceneAction?.('layout_instances', { elementId: el.id })
                              }
                            }}
                            width={34} height={24} fontSize={10} />
                        )}
                      </UiEntity>
                    )}
                  </UiEntity>
                  {picking && selectable && el.instances && el.instances.length > 1 && (() => {
                    const copySlice = paginate(el.instances, state.copiesPage, 8)
                    if (copySlice.page !== state.copiesPage) state.copiesPage = copySlice.page
                    return (
                      <UiEntity
                        uiTransform={{
                          width: '100%',
                          flexDirection: 'column',
                          padding: { left: 10, right: 8, top: 6, bottom: 6 },
                          margin: { bottom: 4 },
                        }}
                        uiBackground={{ color: C.bgLight }}
                      >
                        <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', margin: { bottom: 4 } }}>
                          <Label value={`Select copy (${el.instances.length})`} fontSize={10} color={C.accentText} />
                          <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
                            <Button
                              label="Nearest"
                              color={C.accent}
                              width={62}
                              height={22}
                              fontSize={10}
                              onPress={() => {
                                state.pickingCopiesFor = null
                                onSceneAction?.('layout_select', { elementId: el.id })
                              }}
                            />
                            <UiEntity uiTransform={{ width: 4 }} />
                            <Button
                              label="Close"
                              width={48}
                              height={22}
                              fontSize={10}
                              onPress={() => { state.pickingCopiesFor = null }}
                            />
                          </UiEntity>
                        </UiEntity>
                        {copySlice.items.map((inst, i) => {
                          const globalIdx = (copySlice.start - 1) + i
                          const activeCopy = selectedSk === inst.id
                          return (
                            <UiEntity
                              key={inst.id}
                              uiTransform={{
                                width: '100%',
                                height: 26,
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                padding: { left: 8, right: 6 },
                                margin: { bottom: 2 },
                              }}
                              uiBackground={{ color: activeCopy ? C.bgHover : C.bgCard }}
                              onMouseDown={() => {
                                markHudPress()
                                state.pickingCopiesFor = null
                                onSceneAction?.('layout_select', { elementId: el.id, instanceId: inst.id })
                              }}
                            >
                              <Label
                                value={formatInstanceChoice(inst, globalIdx)}
                                fontSize={10}
                                color={activeCopy ? C.accentText : C.text}
                                textAlign="middle-left"
                              />
                              <Label
                                value={activeCopy ? 'Selected' : 'Select'}
                                fontSize={10}
                                color={C.accentText}
                                textAlign="middle-right"
                              />
                            </UiEntity>
                          )
                        })}
                        <PaginationBar
                          page={copySlice.page}
                          totalPages={copySlice.totalPages}
                          start={copySlice.start}
                          end={copySlice.end}
                          total={copySlice.total}
                          onPage={(p) => { state.copiesPage = p }}
                        />
                      </UiEntity>
                    )
                  })()}
                </UiEntity>
              )
            })}
          </UiEntity>
        )}
        <PaginationBar
          page={slice.page}
          totalPages={slice.totalPages}
          start={slice.start}
          end={slice.end}
          total={slice.total}
          onPage={(p) => { state.layoutPage = p; state.pickingCopiesFor = null }}
        />
        {state.confirmClear && (() => {
          const item = elements.find((el) => el.id === state.confirmClear)
          return item ? (
            <Label value={clearCopiesPrompt(item)} fontSize={10} color={C.warning}
              textAlign="top-left" uiTransform={{ width: '100%', height: 30 }} />
          ) : null
        })()}
        {state.confirmDelete && (
          <Label value="Delete this element and all its copies? This can't be undone." fontSize={10} color={C.warning}
            textAlign="top-left" uiTransform={{ width: '100%', height: 22 }} />
        )}
        {editable && state.clicking && <ClickEditor />}
        {editable && state.framing && <FrameEditor />}
        {editable && state.hudMode === 'remote' && state.remoteEditing && <RemoteTransformEditor />}
      </UiEntity>
    </UiEntity>
  )
}

/**
 * Compact admin-only Virvi City zones drawer (only mounted while a host/co-host has toggled "Zones" ON).
 * Paired with the local 3D perimeter overlay so admins can walk corners and adjust bounds/zoning in-world
 * without adding extra tabs or clutter for visitors or regular editing.
 */
function CityZonesCard() {
  const list = state.cityBuildings
  if (list.length === 0) return null
  const idx = Math.max(0, list.findIndex((b) => b.id === state.zoneSelectedId))
  const building = list[idx] ?? list[0]
  const draft = state.zoneDraft && state.zoneDraft.buildingId === building.id ? state.zoneDraft : null
  const area = draft ? draft.area : building.area
  const zone = draft ? draft.zone : building.zone
  const allowAudio = draft ? draft.allowAudio : building.zoneRules.allowAudio
  const dirty =
    !!draft &&
    (draft.zone !== building.zone ||
      draft.allowAudio !== building.zoneRules.allowAudio ||
      draft.area.minX !== building.area.minX ||
      draft.area.maxX !== building.area.maxX ||
      draft.area.minZ !== building.area.minZ ||
      draft.area.maxZ !== building.area.maxZ ||
      (draft.area.minY ?? null) !== (building.area.minY ?? null) ||
      (draft.area.maxY ?? null) !== (building.area.maxY ?? null))
  const busy = state.zoneBusy

  return (
    <UiEntity
      uiTransform={{ width: '100%', padding: 8, margin: { bottom: 6 }, flexDirection: 'column' }}
      uiBackground={{ color: C.bgCard }}
    >
      <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', margin: { bottom: 4 } }}>
        <Label value={`Zones (${idx + 1}/${list.length})`} fontSize={10} color={C.accentText} />
        <Label value={building.status === 'leased' ? 'Leased' : building.status === 'maintenance' ? 'Maint.' : 'Open'} fontSize={10} color={C.textDim} />
      </UiEntity>

      {/* Building selector */}
      <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', margin: { bottom: 4 } }}>
        {list.length > 1 && (
          <Button label="<" width={26} height={24} fontSize={10}
            onPress={() => { if (!busy) onSceneAction?.('zones_select', { delta: -1 }) }} />
        )}
        <Label
          value={building.name.length > 22 ? `${building.name.slice(0, 21)}…` : building.name}
          fontSize={11}
          color={C.text}
          uiTransform={{ flexGrow: 1, height: 22 }}
        />
        {list.length > 1 && (
          <Button label=">" width={26} height={24} fontSize={10}
            onPress={() => { if (!busy) onSceneAction?.('zones_select', { delta: 1 }) }} />
        )}
      </UiEntity>

      {/* Bounds summary */}
      <Label
        value={formatHudAreaSummary(area)}
        fontSize={10}
        color={C.textDim}
        textAlign="middle-left"
        uiTransform={{ width: '100%', height: 18, margin: { bottom: 4 } }}
      />

      {/* Stand-and-mark corner buttons */}
      <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', alignItems: 'center', margin: { bottom: 4 } }}>
        <UiEntity uiTransform={{ flexGrow: 1, margin: { right: 4 } }}>
          <Button label="Min here" height={24} fontSize={10}
            onPress={() => { if (!busy) onSceneAction?.('zones_set_corner', { buildingId: building.id, corner: 'min' }) }} />
        </UiEntity>
        <UiEntity uiTransform={{ flexGrow: 1 }}>
          <Button label="Max here" height={24} fontSize={10}
            onPress={() => { if (!busy) onSceneAction?.('zones_set_corner', { buildingId: building.id, corner: 'max' }) }} />
        </UiEntity>
      </UiEntity>

      {/* Edge nudge rows */}
      <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', margin: { bottom: 3 } }}>
        <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
          <Label value="X-" fontSize={10} color={C.textDim} uiTransform={{ width: 20 }} />
          <Button label="-" width={22} height={22} fontSize={10}
            onPress={() => { if (!busy) onSceneAction?.('zones_nudge', { buildingId: building.id, edge: 'minX', delta: -1 }) }} />
          <UiEntity uiTransform={{ width: 2 }} />
          <Button label="+" width={22} height={22} fontSize={10}
            onPress={() => { if (!busy) onSceneAction?.('zones_nudge', { buildingId: building.id, edge: 'minX', delta: 1 }) }} />
        </UiEntity>
        <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
          <Label value="X+" fontSize={10} color={C.textDim} uiTransform={{ width: 20 }} />
          <Button label="-" width={22} height={22} fontSize={10}
            onPress={() => { if (!busy) onSceneAction?.('zones_nudge', { buildingId: building.id, edge: 'maxX', delta: -1 }) }} />
          <UiEntity uiTransform={{ width: 2 }} />
          <Button label="+" width={22} height={22} fontSize={10}
            onPress={() => { if (!busy) onSceneAction?.('zones_nudge', { buildingId: building.id, edge: 'maxX', delta: 1 }) }} />
        </UiEntity>
      </UiEntity>
      <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', margin: { bottom: 3 } }}>
        <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
          <Label value="Z-" fontSize={10} color={C.textDim} uiTransform={{ width: 20 }} />
          <Button label="-" width={22} height={22} fontSize={10}
            onPress={() => { if (!busy) onSceneAction?.('zones_nudge', { buildingId: building.id, edge: 'minZ', delta: -1 }) }} />
          <UiEntity uiTransform={{ width: 2 }} />
          <Button label="+" width={22} height={22} fontSize={10}
            onPress={() => { if (!busy) onSceneAction?.('zones_nudge', { buildingId: building.id, edge: 'minZ', delta: 1 }) }} />
        </UiEntity>
        <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
          <Label value="Z+" fontSize={10} color={C.textDim} uiTransform={{ width: 20 }} />
          <Button label="-" width={22} height={22} fontSize={10}
            onPress={() => { if (!busy) onSceneAction?.('zones_nudge', { buildingId: building.id, edge: 'maxZ', delta: -1 }) }} />
          <UiEntity uiTransform={{ width: 2 }} />
          <Button label="+" width={22} height={22} fontSize={10}
            onPress={() => { if (!busy) onSceneAction?.('zones_nudge', { buildingId: building.id, edge: 'maxZ', delta: 1 }) }} />
        </UiEntity>
      </UiEntity>
      <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', margin: { bottom: 5 } }}>
        <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
          <Label value="Y-" fontSize={10} color={C.textDim} uiTransform={{ width: 20 }} />
          <Button label="-" width={22} height={22} fontSize={10}
            onPress={() => { if (!busy) onSceneAction?.('zones_nudge', { buildingId: building.id, edge: 'minY', delta: -1 }) }} />
          <UiEntity uiTransform={{ width: 2 }} />
          <Button label="+" width={22} height={22} fontSize={10}
            onPress={() => { if (!busy) onSceneAction?.('zones_nudge', { buildingId: building.id, edge: 'minY', delta: 1 }) }} />
        </UiEntity>
        <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
          <Label value="Y+" fontSize={10} color={C.textDim} uiTransform={{ width: 20 }} />
          <Button label="-" width={22} height={22} fontSize={10}
            onPress={() => { if (!busy) onSceneAction?.('zones_nudge', { buildingId: building.id, edge: 'maxY', delta: -1 }) }} />
          <UiEntity uiTransform={{ width: 2 }} />
          <Button label="+" width={22} height={22} fontSize={10}
            onPress={() => { if (!busy) onSceneAction?.('zones_nudge', { buildingId: building.id, edge: 'maxY', delta: 1 }) }} />
        </UiEntity>
      </UiEntity>

      {/* Zone + Audio row */}
      <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', alignItems: 'center', margin: { bottom: 5 } }}>
        <UiEntity uiTransform={{ flexGrow: 1, margin: { right: 4 } }}>
          <Button label={`Zone: ${cityZoneLabel(zone)}`} height={24} fontSize={10}
            onPress={() => { if (!busy) onSceneAction?.('zones_cycle_zone', { buildingId: building.id }) }} />
        </UiEntity>
        <Button label={allowAudio ? 'Audio: ON' : 'Audio: OFF'} width={76} height={24} fontSize={10}
          onPress={() => { if (!busy) onSceneAction?.('zones_toggle_audio', { buildingId: building.id }) }} />
      </UiEntity>

      {/* Save / Reset row */}
      <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', alignItems: 'center' }}>
        <UiEntity uiTransform={{ flexGrow: 1, margin: { right: dirty ? 4 : 0 } }}>
          <Button
            label={busy ? 'Saving…' : 'Save zone'}
            color={dirty ? C.accent : C.bgLight}
            textColor={dirty ? C.text : C.textDim}
            height={24}
            fontSize={10}
            onPress={() => { if (!busy && dirty) onSceneAction?.('zones_save', { buildingId: building.id }) }}
          />
        </UiEntity>
        {dirty && (
          <Button label="Reset" width={58} height={24} fontSize={10}
            onPress={() => { if (!busy) onSceneAction?.('zones_reset') }} />
        )}
      </UiEntity>
    </UiEntity>
  )
}

/** Remote-mode numeric transform editor for the smart wearable (LIV-192): Position (m), Rotation (°), Scale. */
function RemoteTransformEditor() {
  const ed = state.remoteEditing
  if (!ed) return null
  const fields: Array<{ key: TransformField; label: string }> = [
    { key: 'position', label: 'Pos (m)' },
    { key: 'rotation', label: 'Rot (°)' },
    { key: 'scale', label: 'Scale' },
  ]
  const axes: TransformAxis[] = ['x', 'y', 'z']
  return (
    <UiEntity uiTransform={{ width: '100%', padding: 8, margin: { top: 6 }, flexDirection: 'column' }} uiBackground={{ color: C.bgCard }}>
      <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', margin: { bottom: 4 } }}>
        <Label value="Remote Transform" fontSize={11} color={C.text} />
        <Button label="Close" onPress={() => { state.remoteEditing = null }} width={48} height={22} fontSize={10} />
      </UiEntity>
      {ed.loading ? (
        <Label value="Loading instances…" fontSize={10} color={C.textDim} uiTransform={{ height: 20 }} />
      ) : ed.instances.length === 0 ? (
        <Label value="No placed copies yet (place from inside the scene)." fontSize={10} color={C.textDim} uiTransform={{ height: 24 }} />
      ) : (
        ed.instances.slice(0, 4).map((inst, idx) => (
          <UiEntity key={inst.id} uiTransform={{ width: '100%', flexDirection: 'column', margin: { bottom: 6 } }}>
            <Label value={`Copy #${idx + 1}`} fontSize={10} color={C.textMuted} uiTransform={{ height: 16 }} />
            {fields.map((f) => (
              <UiEntity key={f.key} uiTransform={{ width: '100%', flexDirection: 'row', alignItems: 'center', margin: { top: 2 } }}>
                <Label value={f.label} fontSize={10} color={C.textDim} uiTransform={{ width: 46 }} textAlign="middle-left" />
                {axes.map((ax) => (
                  <UiEntity key={ax} uiTransform={{ flexDirection: 'row', alignItems: 'center', margin: { right: 4 } }}>
                    <Button
                      label="-"
                      width={18}
                      height={20}
                      fontSize={10}
                      onPress={() => onSceneAction?.('instance_nudge', { instanceId: inst.id, field: f.key, axis: ax, delta: -REMOTE_NUDGE_STEPS[f.key] })}
                    />
                    <Input
                      value={formatAxisValue(inst[f.key][ax])}
                      fontSize={10}
                      color={C.text}
                      uiTransform={{ width: 34, height: 20, margin: { left: 1, right: 1 } }}
                      uiBackground={{ color: C.bg }}
                      onSubmit={(v) => onSceneAction?.('instance_update', { instanceId: inst.id, field: f.key, axis: ax, value: v })}
                    />
                    <Button
                      label="+"
                      width={18}
                      height={20}
                      fontSize={10}
                      onPress={() => onSceneAction?.('instance_nudge', { instanceId: inst.id, field: f.key, axis: ax, delta: REMOTE_NUDGE_STEPS[f.key] })}
                    />
                  </UiEntity>
                ))}
              </UiEntity>
            ))}
          </UiEntity>
        ))
      )}
    </UiEntity>
  )
}

/** Layout row button widths: they and the name share the row (310 px inside the panel, 10 kept spare). */
const ROW_BUTTON = { toggle: 36, copy: 36, delete: 42, clear: 38, click: 34, frame: 38 }
const ROW_INNER = 300

/** The name's share of an editor's row: what the widest set of buttons this type can show leaves. */
function rowNameWidth(type: string): number {
  const gap = 3
  let used = ROW_BUTTON.toggle + gap + ROW_BUTTON.delete + gap + ROW_BUTTON.clear
  if (DUPLICABLE_TYPES.has(type)) used += gap + ROW_BUTTON.copy
  if (CLICKABLE_TYPES.has(type)) used += gap + ROW_BUTTON.click
  if (FRAMEABLE.has(type)) used += gap + ROW_BUTTON.frame
  return ROW_INNER - used
}

/** An image's or screen's frame (LIV-129): Off or a style, a colour, a thickness, like the dashboard's. */
function FrameEditor() {
  const f = state.framing!
  const item = state.layout.find((el) => el.id === f.elementId)
  if (!item) return null
  const d = f.draft
  const set = (draft: FrameSettings) => { if (state.framing) state.framing = { ...state.framing, draft } }
  const save = () => {
    const r = frameFromDraft(state.framing!.draft)
    if (!r.ok) { state.frameError = r.error; return }
    state.frameError = null
    onSceneAction?.('layout_frame', { elementId: f.elementId, frame: r.value })
  }
  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', padding: 6, margin: { top: 4 } }} uiBackground={{ color: C.bgCard }}>
      <Label value={`${item.name || 'Unnamed'}: ${frameLabel(item.frame)}`} fontSize={10} color={C.textDim} textAlign="middle-left" uiTransform={{ height: 18 }} />
      <UiEntity uiTransform={{ flexDirection: 'row', margin: { top: 2, bottom: 4 } }}>
        {FRAME_CHOICES.map(([choice, label]) => (
          <UiEntity key={choice} uiTransform={{ margin: { right: 3 } }}>
            <Button label={label} color={(choice === 'off' ? !d.enabled : d.enabled && d.style === choice) ? C.accent : undefined}
              onPress={() => set(withDraftStyle(state.framing!.draft, choice))} width={60} height={22} fontSize={10} />
          </UiEntity>
        ))}
      </UiEntity>
      {d.enabled && (
        <UiEntity uiTransform={{ width: '100%', flexDirection: 'column' }}>
          <Label value={FRAME_STYLE_HINTS[d.style]} fontSize={10} color={C.textMuted} textAlign="middle-left" uiTransform={{ height: 16 }} />
          <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center', margin: { top: 2, bottom: 4 } }}>
            <Label value="Colour" fontSize={10} color={C.textDim} uiTransform={{ width: 44 }} />
            {FRAME_SWATCHES.map((s) => {
              const c = frameColorRgb(s.color)
              const on = d.color === s.color
              return (
                <UiEntity key={s.color} uiTransform={{ margin: { right: 3 } }}>
                  <Button label={on ? '✓' : ''} color={Color4.create(c.r, c.g, c.b, 1)} textColor={c.r + c.g + c.b > 1.5 ? Color4.create(0, 0, 0, 1) : C.text}
                    onPress={() => set({ ...state.framing!.draft, color: s.color })} width={26} height={22} fontSize={10} />
                </UiEntity>
              )
            })}
          </UiEntity>
          {!FRAME_SWATCHES.some((s) => s.color === d.color) && (
            <Label value={`Colour ${d.color} (set on the dashboard)`} fontSize={10} color={C.textMuted} textAlign="middle-left" uiTransform={{ height: 16 }} />
          )}
          <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
            <Label value="Thickness" fontSize={10} color={C.textDim} uiTransform={{ width: 60 }} />
            <Button label="-" onPress={() => set(stepThickness(state.framing!.draft, -1))} width={26} height={22} fontSize={12} />
            <Label value={`${d.thickness}%`} fontSize={10} color={C.text} uiTransform={{ width: 40 }} />
            <Button label="+" onPress={() => set(stepThickness(state.framing!.draft, 1))} width={26} height={22} fontSize={12} />
          </UiEntity>
        </UiEntity>
      )}
      {state.frameError && <Label value={state.frameError} fontSize={10} color={C.dangerText} textAlign="top-left" uiTransform={{ width: '100%', height: 20 }} />}
      <UiEntity uiTransform={{ flexDirection: 'row', margin: { top: 4 } }}>
        <Button label="Save" color={C.accent} onPress={save} width={56} height={24} fontSize={10} />
        <UiEntity uiTransform={{ width: 4 }} />
        <Button label="Cancel" onPress={() => { state.framing = null; state.frameError = null }} width={56} height={24} fontSize={10} />
      </UiEntity>
    </UiEntity>
  )
}

/** One text field of the click editor; `set` writes the draft. */
function ClickInput({ value, placeholder, width, set }: { value: string; placeholder: string; width: number; set: (v: string) => void }) {
  return (
    <Input uiTransform={{ width, height: 28, margin: { right: 4 } }} uiBackground={{ color: C.bgLight }} color={C.text}
      placeholderColor={C.textMuted} placeholder={placeholder} fontSize={10} value={value} onChange={set} />
  )
}

/** What clicking the item does (LIV-126): the same actions as the dashboard's, checked before saving. */
function ClickEditor() {
  const c = state.clicking!
  const item = state.layout.find((el) => el.id === c.elementId)
  if (!item) return null
  const d = c.draft
  const set = (patch: Partial<ClickDraft>) => { if (state.clicking) state.clicking = { ...state.clicking, draft: { ...state.clicking.draft, ...patch } } }
  const save = () => {
    const r = clickFromDraft(state.clicking!.draft)
    if (!r.ok) { state.clickError = r.error; return }
    state.clickError = null
    onSceneAction?.('layout_click', { elementId: c.elementId, clickEvent: r.value })
  }
  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', padding: 6, margin: { top: 4 } }} uiBackground={{ color: C.bgCard }}>
      <Label value={`${item.name || 'Unnamed'}: ${clickLabel(item.click)}`} fontSize={10} color={C.textDim} textAlign="middle-left" uiTransform={{ height: 18 }} />
      <UiEntity uiTransform={{ flexDirection: 'row', margin: { top: 2, bottom: 4 } }}>
        {CLICK_KIND_LABELS.map(([kind, label]) => (
          <UiEntity key={kind} uiTransform={{ margin: { right: 3 } }}>
            <Button label={label} color={d.kind === kind ? C.accent : undefined} onPress={() => set({ kind })} width={54} height={22} fontSize={10} />
          </UiEntity>
        ))}
      </UiEntity>
      {d.kind === 'link' && <ClickInput value={d.link} placeholder="https://… (Decentraland asks first)" width={280} set={(v) => set({ link: v })} />}
      {d.kind === 'sound' && <ClickInput value={d.sound} placeholder="https://… an mp3 or ogg" width={280} set={(v) => set({ sound: v })} />}
      {d.kind === 'teleport' && <ClickInput value={d.teleport} placeholder="Parcel, like 52,-20" width={140} set={(v) => set({ teleport: v })} />}
      {d.kind === 'move' && (
        <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
          <Label value="To" fontSize={10} color={C.textDim} uiTransform={{ width: 20 }} />
          {(['x', 'y', 'z'] as const).map((a, i) => (
            <UiEntity key={a}>
              <ClickInput value={d.move[i]} placeholder={a} width={56}
                set={(v) => { const m = [...d.move] as ClickDraft['move']; m[i] = v; set({ move: m }) }} />
            </UiEntity>
          ))}
        </UiEntity>
      )}
      {d.kind !== 'none' && (
        <UiEntity uiTransform={{ margin: { top: 4 } }}>
          <ClickInput value={d.hoverText} placeholder="Hover text" width={200} set={(v) => set({ hoverText: v.slice(0, 60) })} />
        </UiEntity>
      )}
      {state.clickError && <Label value={state.clickError} fontSize={10} color={C.dangerText} textAlign="top-left" uiTransform={{ width: '100%', height: 20 }} />}
      <UiEntity uiTransform={{ flexDirection: 'row', margin: { top: 4 } }}>
        <Button label="Save" color={C.accent} onPress={save} width={56} height={24} fontSize={10} />
        <UiEntity uiTransform={{ width: 4 }} />
        <Button label="Cancel" onPress={() => { state.clicking = null; state.clickError = null }} width={56} height={24} fontSize={10} />
      </UiEntity>
    </UiEntity>
  )
}

// ---------------------------------------------------------------------------
// Panel: Asset Browser (the scene's library: its models and images, shown as the Scene Library panel, LIV-132)
// ---------------------------------------------------------------------------

// Badge per HUD status: a marker and a word (the marker carries the color)
const MEDIA_BADGE: Record<HUDMediaStatus, { text: string; color: ReturnType<typeof Color4.create> }> = {
  uploading: { text: '• Uploading', color: C.textMuted },
  processing: { text: '• Processing', color: C.textMuted },
  available: { text: '✓ Available', color: C.success },
  needs_sync: { text: '! Needs sync', color: C.warning },
  failed: { text: '× Failed', color: C.dangerText },
}

const closeUploadView = () => onSceneAction?.('media_upload_back')

function RenameRow({ asset }: { asset: HUDMediaItem }) {
  const draft = state.renaming?.draft ?? ''
  const save = () => onSceneAction?.('media_rename', { assetId: asset.id, name: draft })
  return (
    <UiEntity
      uiTransform={{ width: '100%', height: 42, flexDirection: 'row', alignItems: 'center', padding: { left: 6, right: 4 }, margin: { bottom: 2 } }}
      uiBackground={{ color: C.bgCard }}
    >
      <Input
        uiTransform={{ width: 196, height: 36 }}
        uiBackground={{ color: C.bgLight }}
        color={C.text}
        placeholderColor={C.textMuted}
        placeholder={asset.name}
        fontSize={11}
        value={draft}
        onChange={(v) => { if (state.renaming) state.renaming.draft = v }}
        onSubmit={save}
      />
      <UiEntity uiTransform={{ width: 4 }} />
      <Button label="Save" color={C.accent} onPress={save} width={48} height={24} fontSize={10} />
      <UiEntity uiTransform={{ width: 4 }} />
      <Button label="Cancel" onPress={() => { state.renaming = null }} width={52} height={24} fontSize={10} />
    </UiEntity>
  )
}

function MediaRow({ asset }: { asset: HUDMediaItem; key?: string }) {
  if (state.renaming?.id === asset.id) return <RenameRow asset={asset} />
  const badge = MEDIA_BADGE[asset.status]
  const placeable = asset.status === 'available' || asset.status === 'needs_sync'
  return (
    <UiEntity
      uiTransform={{
        width: '100%',
        height: asset.error ? 46 : 34,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: { left: 10, right: 4 },
        margin: { bottom: 2 },
      }}
      uiBackground={{ color: C.bgCard }}
    >
      <UiEntity uiTransform={{ flexDirection: 'column', width: 190 }}>
        <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center', width: 190 }}>
          <Label value={asset.kind === 'model' ? 'GLB' : asset.kind === 'sound' ? 'SND' : 'IMG'} fontSize={10}
            color={asset.kind === 'model' ? C.warning : asset.kind === 'sound' ? C.accentText : C.textMuted} uiTransform={{ margin: { right: 6 } }} />
          <Label value={asset.name} fontSize={11} color={C.text} textAlign="middle-left" uiTransform={{ maxWidth: 100 }} />
          <Label value={badge.text} fontSize={10} color={badge.color} textAlign="middle-left" uiTransform={{ margin: { left: 6 } }} />
        </UiEntity>
        {asset.error && (
          <Label value={asset.error} fontSize={10} color={C.dangerText} textAlign="middle-left" uiTransform={{ width: 190, height: 14 }} />
        )}
      </UiEntity>
      {placeable && (
        <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
          {!state.rolesHidden && <Button label="Rename" onPress={() => { state.renaming = { id: asset.id, draft: asset.name } }}
            width={52} height={24} fontSize={10} />}
          {!state.rolesHidden && <UiEntity uiTransform={{ width: 4 }} />}
          {state.hudMode === 'remote' ? (
            <Label value="Place in scene" fontSize={10} color={C.textDim} uiTransform={{ width: 68 }} textAlign="middle-right" />
          ) : (
            <Button label="Place" color={C.accent}
              onPress={() => onSceneAction?.('media_place', { assetId: asset.id })}
              width={56} height={24} fontSize={10} />
          )}
        </UiEntity>
      )}
      {asset.status === 'failed' && !state.rolesHidden && (
        <Button label="Dismiss"
          onPress={() => onSceneAction?.('media_dismiss', { assetId: asset.id })}
          width={56} height={24} fontSize={10} />
      )}
    </UiEntity>
  )
}

/** Upload link for this computer, the same link as a QR for a phone, and the code to type in by hand. */
function UploadView() {
  const { loading, error, token } = state.upload
  const expires = token ? new Date(token.expiresAt) : null
  const hhmm = expires ? `${String(expires.getHours()).padStart(2, '0')}:${String(expires.getMinutes()).padStart(2, '0')}` : ''
  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', alignItems: 'center', padding: 8 }}>
      <Label value="Upload models, images or sounds" fontSize={13} color={C.text} uiTransform={{ height: 22 }} />
      {loading && <Label value="Making a link…" fontSize={11} color={C.textDim} uiTransform={{ height: 24 }} />}
      {error && <Label value={error} fontSize={11} color={C.dangerText} uiTransform={{ height: 24 }} />}
      {token && (
        <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', alignItems: 'center' }}>
          <Button label="Open on this computer" color={C.accent}
            onPress={() => onSceneAction?.('media_upload_computer')} width={220} height={30} fontSize={11} />
          <UiEntity
            uiTransform={{ width: 168, height: 168, margin: { top: 10, bottom: 6 } }}
            uiBackground={{ texture: { src: token.qrUrl, filterMode: 'point' }, textureMode: 'stretch' }}
          />
          <Label value="Scan to upload from your phone" fontSize={11} color={C.text} uiTransform={{ height: 18 }} />
          <Label value={token.uploadUrl} fontSize={10} color={C.textDim} uiTransform={{ height: 16 }} />
          <Label value={`Code: ${token.code}`} fontSize={12} color={C.text} uiTransform={{ height: 20 }} />
          <Label value={`Link expires ${hhmm} · ${token.maxUploads} uploads`} fontSize={10} color={C.textMuted} uiTransform={{ height: 16 }} />
        </UiEntity>
      )}
      <UiEntity uiTransform={{ flexDirection: 'row', margin: { top: 8 } }}>
        <Button label="New link" onPress={() => onSceneAction?.('media_upload_new')} width={100} height={26} fontSize={10} />
        <UiEntity uiTransform={{ width: 8 }} />
        <Button label="Back" onPress={closeUploadView} width={100} height={26} fontSize={10} />
      </UiEntity>
    </UiEntity>
  )
}

function UploadButton() {
  // A preview pass can't make upload links (POST /api/upload-tokens)
  if (state.rolesHidden) return null
  return (
    <Button label="Upload" color={C.accent} onPress={() => onSceneAction?.('media_upload_open')}
      width={80} height={24} fontSize={10} />
  )
}

const MEDIA_FILTERS: Array<{ id: 'all' | 'model' | 'image' | 'sound'; label: string; width: number }> = [
  { id: 'all', label: 'All', width: 38 },
  { id: 'model', label: '3D', width: 36 },
  { id: 'image', label: 'Img', width: 40 },
  { id: 'sound', label: 'Snd', width: 40 },
]

function AssetBrowserPanel() {
  const editable = canEdit()
  const filtered = state.mediaFilter === 'all'
    ? state.media
    : state.media.filter((a) => a.kind === state.mediaFilter)
  const slice = paginate(filtered, state.mediaPage, 15)
  if (slice.page !== state.mediaPage) state.mediaPage = slice.page

  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column' }}>
      <PanelHeader title="Scene Library" subtitle="This scene's models, images and sounds"
        onClose={() => { if (state.upload.open) closeUploadView(); state.activePanel = null }} />
      <UiEntity uiTransform={{ width: '100%', padding: 8, flexDirection: 'column' }}>
        {!editable ? (
          <UiEntity uiTransform={{ width: '100%', padding: 16, flexDirection: 'column', alignItems: 'center' }}>
            <Label value="Only the host, co-hosts and editors can place models, images and sounds" fontSize={11} color={C.textDim} />
          </UiEntity>
        ) : state.upload.open ? (
          <UploadView />
        ) : (
          <UiEntity uiTransform={{ width: '100%', flexDirection: 'column' }}>
            <EditMessage />
            {state.media.length > 0 && (
              <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', margin: { bottom: 6 } }}>
                <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
                  {MEDIA_FILTERS.map((f, i) => (
                    <UiEntity key={f.id} uiTransform={{ margin: { left: i === 0 ? 0 : 3 } }}>
                      <Button
                        label={f.label}
                        color={state.mediaFilter === f.id ? C.accent : C.bgCard}
                        width={f.width}
                        height={24}
                        fontSize={10}
                        onPress={() => { state.mediaFilter = f.id; state.mediaPage = 0 }}
                      />
                    </UiEntity>
                  ))}
                </UiEntity>
                <UploadButton />
              </UiEntity>
            )}
            {state.media.length === 0 ? (
              <UiEntity uiTransform={{ width: '100%', padding: 16, flexDirection: 'column', alignItems: 'center' }}>
                <Label value={state.mediaFailed ? "Couldn't load this scene's library" : state.mediaLoaded ? 'No images, models or sounds yet' : 'Loading…'} fontSize={12} color={C.textDim} />
                {state.mediaLoaded && !state.mediaFailed && (
                  <UiEntity uiTransform={{ margin: { top: 8 } }}>
                    <UploadButton />
                  </UiEntity>
                )}
              </UiEntity>
            ) : filtered.length === 0 ? (
              <UiEntity uiTransform={{ width: '100%', padding: 14, flexDirection: 'column', alignItems: 'center' }}>
                <Label value="No items match this filter" fontSize={11} color={C.textDim} uiTransform={{ margin: { bottom: 6 } }} />
                <Button label="Show all" width={82} height={24} fontSize={10} onPress={() => { state.mediaFilter = 'all'; state.mediaPage = 0 }} />
              </UiEntity>
            ) : (
              <UiEntity uiTransform={{ width: '100%', maxHeight: 340, flexDirection: 'column', overflow: 'scroll' }}>
                {slice.items.map((asset) => <MediaRow key={asset.id} asset={asset} />)}
              </UiEntity>
            )}
            <PaginationBar
              page={slice.page}
              totalPages={slice.totalPages}
              start={slice.start}
              end={slice.end}
              total={slice.total}
              onPage={(p) => { state.mediaPage = p }}
            />
          </UiEntity>
        )}
        {state.budgetUsage && state.budgetLimits && (
          <BudgetMeter usage={state.budgetUsage} limits={state.budgetLimits} />
        )}
      </UiEntity>
    </UiEntity>
  )
}

/** Models placed or listed in this scene whose GLB file isn't deployed with it yet. */
function UpdateNotice() {
  if (!state.updateNotice) return null
  return (
    <UiEntity uiTransform={{ width: '100%', padding: { left: 10, right: 10, top: 4, bottom: 4 } }}
      uiBackground={{ color: C.bgCard }}>
      <Label value={state.updateNotice} fontSize={10} color={C.warning}
        textAlign="middle-left" uiTransform={{ width: '100%', height: 30 }} />
    </UiEntity>
  )
}

function SyncNotice() {
  const n = state.missingModels
  if (n <= 0) return null
  return (
    <UiEntity uiTransform={{ width: '100%', padding: { left: 10, right: 10, top: 4, bottom: 4 } }}
      uiBackground={{ color: C.bgCard }}>
      <Label value={`${n} model(s) need sync + redeploy — run npx @virvixr/dcl sync`} fontSize={10} color={C.warning}
        textAlign="middle-left" uiTransform={{ width: '100%', height: 20 }} />
    </UiEntity>
  )
}

function BudgetMeter({ usage, limits }: { usage: BudgetUsage; limits: BudgetLimits }) {
  const triPct = limits.maxTriangleCount > 0 ? Math.min(100, (usage.triangleCount / limits.maxTriangleCount) * 100) : 0
  const entPct = limits.maxEntityCount > 0 ? Math.min(100, (usage.entityCount / limits.maxEntityCount) * 100) : 0
  const barColor = (pct: number) => pct > 90 ? C.danger : pct > 70 ? C.warning : C.success

  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', margin: { top: 10 }, padding: { top: 8 } }}>
      <Label value="Scene Budget" fontSize={10} color={C.textDim} />
      <UiEntity uiTransform={{ width: '100%', height: 6, margin: { top: 4 } }} uiBackground={{ color: C.bgLight }}>
        <UiEntity uiTransform={{ width: `${triPct}%` as any, height: 6 }} uiBackground={{ color: barColor(triPct) }} />
      </UiEntity>
      <Label value={`Triangles: ${usage.triangleCount} / ${limits.maxTriangleCount}`} fontSize={10} color={C.textMuted} />
      <UiEntity uiTransform={{ width: '100%', height: 6, margin: { top: 4 } }} uiBackground={{ color: C.bgLight }}>
        <UiEntity uiTransform={{ width: `${entPct}%` as any, height: 6 }} uiBackground={{ color: barColor(entPct) }} />
      </UiEntity>
      <Label value={`Entities: ${usage.entityCount} / ${limits.maxEntityCount}`} fontSize={10} color={C.textMuted} />
    </UiEntity>
  )
}

// ---------------------------------------------------------------------------
// Panel: Event Control
// ---------------------------------------------------------------------------

function EventControlPanel() {
  const panelState = state.panelStates.get(HUDPanelType.EVENT_CONTROL) as any
  const events = panelState?.events || []

  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column' }}>
      <PanelHeader title="Event Control" onClose={() => { state.activePanel = null }} />
      <UiEntity uiTransform={{ padding: 8, flexDirection: 'column' }}>
        {events.length === 0 ? (
          <UiEntity uiTransform={{ padding: 16, alignItems: 'center' }}>
            <Label value="No active events" fontSize={12} color={C.textDim} />
          </UiEntity>
        ) : (
          events.slice(0, 10).map((evt: any, i: number) => (
            <UiEntity
              key={evt.id || i}
              uiTransform={{
                width: '100%',
                height: 42,
                flexDirection: 'column',
                padding: { left: 10, right: 10, top: 6 },
                margin: { bottom: 2 },
              }}
              uiBackground={{ color: C.bgCard }}
            >
              <Label value={evt.name} fontSize={11} color={C.text} />
              <Label value={`Visitors: ${evt.visitorCount || 0}`} fontSize={10} color={C.textDim} />
            </UiEntity>
          ))
        )}
        {canEditAll() && !state.rolesHidden && <PresetsSection />}
      </UiEntity>
    </UiEntity>
  )
}

/**
 * The scene's presets (LIV-84): the live one is marked; tapping another asks first, since everyone here sees the
 * change. New copies the live preset (or starts blank); Rename renames one. Deleting stays on the web dashboard.
 */
function PresetsSection() {
  const draft = state.presetDraft
  const confirm = state.presets.find((p) => p.id === state.presetConfirm)
  const live = state.presets.find((p) => p.id === state.activePresetId)
  const names = state.presets.map((p) => p.name)
  const startNew = () => {
    state.presetConfirm = null
    state.presetsError = null
    state.presetDraft = { mode: 'new', name: live ? copyName(live.name, names) : 'New preset', copy: !!live, targetId: null }
  }
  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', margin: { top: 10 } }}>
      <Divider />
      <Label value="Presets" fontSize={11} color={C.textDim} textAlign="middle-left" uiTransform={{ width: '100%', height: 20 }} />
      {state.presetsError && (
        <Label value={state.presetsError} fontSize={10} color={C.dangerText} textAlign="top-left" uiTransform={{ width: '100%', height: 28 }} />
      )}
      {!state.presetsLoaded && !state.presetsError && <Label value="Loading…" fontSize={10} color={C.textMuted} uiTransform={{ height: 20 }} />}
      {state.presets.slice(0, 8).map((p) => {
        const isLive = p.id === state.activePresetId
        return (
          <UiEntity key={p.id}
            uiTransform={{ width: '100%', height: 30, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: { left: 8, right: 4 }, margin: { bottom: 2 } }}
            uiBackground={{ color: isLive ? C.bgHover : C.bgCard }}>
            <Label value={`${isLive ? '● ' : ''}${presetLabel(p.name)}${isLive ? ' (live)' : ''}`} fontSize={12} color={isLive ? C.success : C.text}
              textAlign="middle-left" uiTransform={{ width: 170 }} />
            <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
              <Button label="Rename" onPress={() => { state.presetConfirm = null; state.presetsError = null; state.presetDraft = { mode: 'rename', name: p.name, copy: false, targetId: p.id } }}
                width={60} height={24} fontSize={10} />
              <UiEntity uiTransform={{ width: 4 }} />
              {!isLive && <Button label="Make live" color={C.accent} onPress={() => { state.presetDraft = null; state.presetConfirm = p.id }} width={70} height={24} fontSize={10} />}
            </UiEntity>
          </UiEntity>
        )
      })}

      {state.nextSwitch && (
        <UiEntity uiTransform={{ width: '100%', height: 28, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', margin: { top: 2 } }}>
          <Label value={nextSwitchText(state.nextSwitch, state.presets, Date.now())} fontSize={10} color={C.textDim} textAlign="middle-left" uiTransform={{ width: 230 }} />
          {state.nextSwitch.skippable && (
            <Button label="Skip" width={50} height={24} fontSize={10}
              onPress={() => { const n = state.nextSwitch; if (n && !state.presetBusy) onSceneAction?.('presets_skip', { scheduleId: n.scheduleId, at: n.at }) }} />
          )}
        </UiEntity>
      )}
      {state.presetSkipped && Date.parse(state.presetSkipped.at) > Date.now() && (
        <UiEntity uiTransform={{ width: '100%', height: 28, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Label value="Skipped that run. Change schedules on the dashboard." fontSize={10} color={C.textMuted} textAlign="middle-left" uiTransform={{ width: 230 }} />
          <Button label="Undo" width={50} height={24} fontSize={10}
            onPress={() => { const s = state.presetSkipped; if (s && !state.presetBusy) onSceneAction?.('presets_unskip', s) }} />
        </UiEntity>
      )}

      {confirm && (
        <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', margin: { top: 4 } }}>
          <Label value={`Make ${presetLabel(confirm.name)} live? Everyone in the scene sees the change.`} fontSize={10} color={C.warning}
            textAlign="top-left" uiTransform={{ width: '100%', height: 28 }} />
          <UiEntity uiTransform={{ width: '100%', height: 28, flexDirection: 'row' }}>
            <Button label={state.presetBusy ? 'Switching…' : 'Make live'} color={C.warning} textColor={C.bg} width={110} height={26} fontSize={11}
              onPress={() => { if (!state.presetBusy) onSceneAction?.('presets_activate', { presetId: confirm.id }) }} />
            <UiEntity uiTransform={{ width: 6 }} />
            <Button label="Cancel" width={80} height={26} fontSize={11} onPress={() => { state.presetConfirm = null }} />
          </UiEntity>
        </UiEntity>
      )}

      {draft ? (
        <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', margin: { top: 4 } }}>
          <Input
            uiTransform={{ width: '100%', height: 34, margin: { bottom: 4 } }}
            uiBackground={{ color: C.bgCard }}
            color={C.text}
            placeholderColor={C.textMuted}
            placeholder={draft.mode === 'new' ? 'New preset name' : 'Preset name'}
            fontSize={11}
            value={draft.name}
            onChange={(v) => { if (state.presetDraft) state.presetDraft = { ...state.presetDraft, name: v.slice(0, PRESET_NAME_MAX) } }}
          />
          {draft.mode === 'new' && live && (
            <UiEntity uiTransform={{ width: '100%', height: 28, flexDirection: 'row', margin: { bottom: 4 } }}>
              <Button label={`Copy of ${presetLabel(live.name)}`} color={draft.copy ? C.accent : undefined} width={170} height={26} fontSize={10}
                onPress={() => { if (state.presetDraft) state.presetDraft = { ...state.presetDraft, copy: true, name: copyName(live.name, names) } }} />
              <UiEntity uiTransform={{ width: 6 }} />
              <Button label="Blank" color={!draft.copy ? C.accent : undefined} width={80} height={26} fontSize={10}
                onPress={() => { if (state.presetDraft) state.presetDraft = { ...state.presetDraft, copy: false, name: 'New preset' } }} />
            </UiEntity>
          )}
          <UiEntity uiTransform={{ width: '100%', height: 28, flexDirection: 'row' }}>
            <Button label={state.presetBusy ? 'Saving…' : draft.mode === 'new' ? 'Create' : 'Save'} color={C.accent} width={110} height={26} fontSize={11}
              onPress={() => {
                const name = draft.name.trim()
                if (!name) { state.presetsError = 'Give the preset a name'; return }
                if (state.presetBusy) return
                if (draft.mode === 'new') onSceneAction?.('presets_create', { name, copyOf: draft.copy ? state.activePresetId : null })
                else onSceneAction?.('presets_rename', { presetId: draft.targetId, name })
              }} />
            <UiEntity uiTransform={{ width: 6 }} />
            <Button label="Cancel" width={80} height={26} fontSize={11} onPress={() => { state.presetDraft = null; state.presetsError = null }} />
          </UiEntity>
        </UiEntity>
      ) : (
        <UiEntity uiTransform={{ width: '100%', margin: { top: 4 } }}>
          <Button label="New preset" onPress={startNew} height={28} fontSize={11} />
        </UiEntity>
      )}
    </UiEntity>
  )
}

// ---------------------------------------------------------------------------
// Panel: Stream Control
// ============================================================================

/** The open screen's showings with End now / Play now / Delay (LIV-87). Times are relative, redrawn every frame. */
function ShowingsList() {
  const busy = state.streamBusy
  const now = Date.now()
  const press = (control: ShowControl, showingId: string, title: string) => {
    if (!busy) onSceneAction?.('showings_control', { showingId, control, title })
  }
  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', margin: { top: 4 } }}>
      {state.showingsNote && (
        <Label value={state.showingsNote.text} fontSize={10} color={state.showingsNote.error ? C.dangerText : C.success} textAlign="top-left" uiTransform={{ width: '100%', height: 28 }} />
      )}
      {state.showings === null && <Label value={SHOWINGS_LOADING} fontSize={10} color={C.textMuted} uiTransform={{ height: 20 }} />}
      {state.showings !== null && state.showings.length === 0 && <Label value={NO_SHOWINGS} fontSize={10} color={C.textDim} uiTransform={{ height: 20 }} />}
      {(state.showings ?? []).map((s) => {
        const row = showingRow(s, now)
        return (
          <UiEntity key={row.id} uiTransform={{ width: '100%', flexDirection: 'column', padding: 4, margin: { bottom: 2 } }} uiBackground={{ color: C.bg }}>
            <Label value={row.title} fontSize={11} color={C.text} textAlign="middle-left" uiTransform={{ height: 18 }} />
            <Label value={row.status} fontSize={10} color={row.canEnd ? C.success : C.textDim} textAlign="middle-left" uiTransform={{ height: 16 }} />
            {(row.canEnd || row.canPlay || row.canDelay) && (
              <UiEntity uiTransform={{ flexDirection: 'row', margin: { top: 2 } }}>
                {row.canEnd && <Button label="End now" color={C.danger} width={80} height={22} fontSize={10} onPress={() => press('end', row.id, row.title)} />}
                {row.canPlay && <Button label="Play now" color={C.success} width={80} height={22} fontSize={10} onPress={() => press('play-now', row.id, row.title)} />}
                {row.canDelay && <UiEntity uiTransform={{ width: 6 }} />}
                {row.canDelay && <Button label={`Delay ${DELAY_STEP_MINUTES} min`} width={90} height={22} fontSize={10} onPress={() => press('delay', row.id, row.title)} />}
              </UiEntity>
            )}
          </UiEntity>
        )
      })}
    </UiEntity>
  )
}

// ============================================================================
// ---------------------------------------------------------------------------

/** A screen's fallback list (LIV-163): reorder or remove what's listed, add from the scene's allowed community streams. */
function FallbackList({ screen, busy }: { screen: HUDScreen; busy: boolean }) {
  const listed = screen.fallbacks.map((id) => ({ id, stream: state.communityStreams.find((c) => c.id === id) }))
  const addable = state.communityStreams.filter((c) => !screen.fallbacks.includes(c.id)).slice(0, 6)
  const send = (op: Record<string, string>) => { if (!busy) onSceneAction?.('streams_fallbacks', { elementId: screen.id, ...op }) }
  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', margin: { top: 4 } }}>
      <Label value={screen.liveOn ? 'Played in order while this screen\'s own stream is off' : 'Turn live on for these to play'} fontSize={10} color={C.textMuted} uiTransform={{ height: 16 }} />
      {listed.map(({ id, stream }, i) => (
        <UiEntity key={id} uiTransform={{ flexDirection: 'row', alignItems: 'center', height: 26 }}>
          <Label value={`${i + 1}. ${stream ? `${stream.name}${stream.live ? ' (live)' : ''}` : 'Not shown here'}`} fontSize={10} color={stream ? C.text : C.textMuted} textAlign="middle-left" uiTransform={{ width: 150, height: 24 }} />
          <Button label="Up" width={30} height={22} fontSize={10} onPress={() => send({ up: id })} />
          <Button label="Dn" width={30} height={22} fontSize={10} onPress={() => send({ down: id })} />
          <Button label="X" color={C.danger} width={26} height={22} fontSize={10} onPress={() => send({ remove: id })} />
        </UiEntity>
      ))}
      {addable.map((c) => (
        <Button key={c.id} label={`+ ${c.name}${c.live ? ' (live)' : ''}`} width={240} height={24} fontSize={10} onPress={() => send({ add: c.id })} />
      ))}
      {state.communityStreams.length === 0 && (
        <Label value="No community streams this scene can show: browse them on the Streaming page at virvi.io" fontSize={10} color={C.textDim} textAlign="top-left" textWrap="wrap" uiTransform={{ width: 240, height: 30 }} />
      )}
    </UiEntity>
  )
}

const DCL_KEY_REVEAL_MS = 60_000

function DecentralandStreamCard() {
  if (state.dclStreamRevealKey && Date.now() >= state.dclStreamRevealUntil) {
    state.dclStreamRevealKey = false
  }
  const busy = state.dclStreamBusy
  const access = state.dclStreamAccess
  const cast = state.dclStreamCast
  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', padding: 8, margin: { bottom: 6 } }} uiBackground={{ color: C.bgCard }}>
      <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Label value="Decentraland Stream Key & Cast" fontSize={11} color={C.text} textAlign="middle-left" uiTransform={{ height: 22 }} />
        <Button
          label={state.dclStreamOpen ? 'Hide' : 'Manage'}
          width={68}
          height={22}
          fontSize={10}
          color={state.dclStreamOpen ? C.bgLight : C.accent}
          onPress={() => {
            const next = !state.dclStreamOpen
            state.dclStreamOpen = next
            state.dclStreamConfirm = null
            if (!next) {
              state.dclStreamRevealKey = false
            } else {
              onSceneAction?.('dcl_stream_open')
            }
          }}
        />
      </UiEntity>
      <Label
        value="Get your RTMP server URL, stream key, or browser Cast links right here — no separate Admin Tools needed."
        fontSize={10}
        color={C.textMuted}
        textAlign="top-left"
        uiTransform={{ width: '100%', height: 28, margin: { top: 2 } }}
      />
      {state.dclStreamOpen && (
        <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', margin: { top: 6 } }}>
          {state.dclStreamNotice && (
            <Label
              value={state.dclStreamNotice.text}
              fontSize={10}
              color={state.dclStreamNotice.error ? C.dangerText : C.success}
              textAlign="top-left"
              uiTransform={{ width: '100%', height: 26, margin: { bottom: 4 } }}
            />
          )}
          {!access ? (
            <UiEntity uiTransform={{ flexDirection: 'row', margin: { bottom: 4 } }}>
              <Button
                label={busy ? 'Working…' : 'Generate Stream Key'}
                color={C.accent}
                width={142}
                height={24}
                fontSize={10}
                onPress={() => { if (!busy) onSceneAction?.('dcl_stream_generate') }}
              />
              <UiEntity uiTransform={{ width: 6 }} />
              <Button
                label={busy ? '…' : 'Get Cast Links'}
                width={98}
                height={24}
                fontSize={10}
                onPress={() => { if (!busy) onSceneAction?.('dcl_stream_cast') }}
              />
            </UiEntity>
          ) : (
            <UiEntity uiTransform={{ width: '100%', flexDirection: 'column' }}>
              <Label value={`RTMP Server: ${access.streamingUrl}`} fontSize={10} color={C.textDim} textAlign="middle-left" uiTransform={{ width: '100%', height: 20 }} />
              <UiEntity uiTransform={{ flexDirection: 'row', margin: { top: 2, bottom: 4 } }}>
                <Button
                  label="Copy RTMP URL"
                  color={C.accent}
                  width={118}
                  height={22}
                  fontSize={10}
                  onPress={() => onSceneAction?.('dcl_stream_copy', { kind: 'url' })}
                />
                <UiEntity uiTransform={{ width: 6 }} />
                <Button
                  label="Copy Stream Key"
                  color={C.success}
                  width={122}
                  height={22}
                  fontSize={10}
                  onPress={() => onSceneAction?.('dcl_stream_copy', { kind: 'key' })}
                />
              </UiEntity>
              <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', margin: { bottom: 2 } }}>
                <Label
                  value={`Key: ${state.dclStreamRevealKey ? access.streamingKey : '••••••••••••'}`}
                  fontSize={10}
                  color={C.text}
                  textAlign="middle-left"
                  uiTransform={{ width: 180, height: 20 }}
                />
                <Button
                  label={state.dclStreamRevealKey ? 'Hide' : 'Show'}
                  width={56}
                  height={22}
                  fontSize={10}
                  onPress={() => {
                    state.dclStreamRevealKey = !state.dclStreamRevealKey
                    if (state.dclStreamRevealKey) state.dclStreamRevealUntil = Date.now() + DCL_KEY_REVEAL_MS
                  }}
                />
              </UiEntity>
              <Label
                value={`${formatKeyExpiry(access.endsAt)} · Keep key private · 4h max per broadcast`}
                fontSize={10}
                color={C.textMuted}
                textAlign="top-left"
                uiTransform={{ width: '100%', height: 26, margin: { bottom: 4 } }}
              />
              {state.dclStreamConfirm ? (
                <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center', margin: { bottom: 4 } }}>
                  <Button
                    label={state.dclStreamConfirm === 'reset' ? 'Confirm Reset' : 'Confirm Revoke'}
                    color={C.danger}
                    width={118}
                    height={22}
                    fontSize={10}
                    onPress={() => {
                      if (busy) return
                      const action = state.dclStreamConfirm === 'reset' ? 'dcl_stream_reset' : 'dcl_stream_revoke'
                      state.dclStreamConfirm = null
                      onSceneAction?.(action)
                    }}
                  />
                  <UiEntity uiTransform={{ width: 6 }} />
                  <Button
                    label="Cancel"
                    width={64}
                    height={22}
                    fontSize={10}
                    onPress={() => { state.dclStreamConfirm = null }}
                  />
                </UiEntity>
              ) : (
                <UiEntity uiTransform={{ flexDirection: 'row', margin: { bottom: 4 } }}>
                  <Button
                    label="Reset Key"
                    width={78}
                    height={22}
                    fontSize={10}
                    onPress={() => { if (!busy) state.dclStreamConfirm = 'reset' }}
                  />
                  <UiEntity uiTransform={{ width: 6 }} />
                  <Button
                    label="Revoke"
                    color={C.danger}
                    width={68}
                    height={22}
                    fontSize={10}
                    onPress={() => { if (!busy) state.dclStreamConfirm = 'revoke' }}
                  />
                  <UiEntity uiTransform={{ width: 6 }} />
                  <Button
                    label="Cast Links"
                    width={82}
                    height={22}
                    fontSize={10}
                    onPress={() => { if (!busy) onSceneAction?.('dcl_stream_cast') }}
                  />
                </UiEntity>
              )}
            </UiEntity>
          )}
          {cast && (
            <UiEntity uiTransform={{ flexDirection: 'row', margin: { top: 4 } }}>
              {cast.streamLink !== '' && (
                <Button
                  label="Copy Speaker Link"
                  color={C.accent}
                  width={120}
                  height={22}
                  fontSize={10}
                  onPress={() => onSceneAction?.('dcl_stream_copy', { kind: 'cast_stream' })}
                />
              )}
              {cast.streamLink !== '' && cast.watcherLink !== '' && <UiEntity uiTransform={{ width: 6 }} />}
              {cast.watcherLink !== '' && (
                <Button
                  label="Copy Viewer Link"
                  width={114}
                  height={22}
                  fontSize={10}
                  onPress={() => onSceneAction?.('dcl_stream_copy', { kind: 'cast_watcher' })}
                />
              )}
            </UiEntity>
          )}
        </UiEntity>
      )}
    </UiEntity>
  )
}

function StreamControlPanel() {
  const busy = state.streamBusy
  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column' }}>
      <PanelHeader title="Stream" subtitle="Each screen's live stream and off image" onClose={() => {
        state.activePanel = null
        state.dclStreamRevealKey = false
        state.dclStreamConfirm = null
      }} />
      <UiEntity uiTransform={{ padding: 8, flexDirection: 'column' }}>
        {!canEditAll() ? (
          <Label value="Only the host, co-hosts and editors can change streams" fontSize={11} color={C.textDim} uiTransform={{ height: 24 }} />
        ) : (
          <UiEntity uiTransform={{ width: '100%', flexDirection: 'column' }}>
            <DecentralandStreamCard />
            {state.streamsError && (
              <Label value={state.streamsError} fontSize={10} color={C.dangerText} textAlign="top-left" uiTransform={{ width: '100%', height: 28 }} />
            )}
            {!state.streamsLoaded && !state.streamsError && <Label value="Loading…" fontSize={10} color={C.textMuted} uiTransform={{ height: 20 }} />}
            {state.streamsLoaded && state.streamScreens.length === 0 && (
              <Label value="No video screens in this scene" fontSize={11} color={C.textDim} uiTransform={{ height: 24 }} />
            )}
            {state.streamScreens.map((screen) => (
              <UiEntity key={screen.id} uiTransform={{ width: '100%', flexDirection: 'column', padding: 8, margin: { bottom: 2 } }} uiBackground={{ color: C.bgCard }}>
                <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center', height: 20 }}>
                  <Label value={screen.liveOn ? '* LIVE ON' : '  LIVE OFF'} fontSize={10} color={screen.liveOn ? C.success : C.textDim} />
                  <Label value={screen.name} fontSize={11} color={C.text} uiTransform={{ margin: { left: 8 } }} />
                </UiEntity>
                <Label value={screenSourceLabel(screen, state.streams)} fontSize={10} color={C.textDim} textAlign="middle-left" uiTransform={{ height: 18 }} />
                <UiEntity uiTransform={{ flexDirection: 'row', margin: { top: 4 } }}>
                  <Button label={state.streamPicking === screen.id ? 'Close list' : 'Choose stream'} width={100} height={24} fontSize={10}
                    onPress={() => { state.offImagePicking = null; state.streamPicking = state.streamPicking === screen.id ? null : screen.id }} />
                  <UiEntity uiTransform={{ width: 6 }} />
                  <Button label={screen.liveOn ? 'Turn live off' : 'Turn live on'} color={screen.liveOn ? C.danger : C.success} width={100} height={24} fontSize={10}
                    onPress={() => { if (!busy) onSceneAction?.('streams_live', { elementId: screen.id, enabled: !screen.liveOn }) }} />
                </UiEntity>
                {state.streamPicking === screen.id && (
                  <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', margin: { top: 4 } }}>
                    {/* Decentraland's own stream (LIV-245): the admin tools' key, a couple of seconds behind */}
                    <Button label={DCL_STREAM_LABEL} width={240} height={24} fontSize={10}
                      color={isDclStream(screen.liveSrc) ? C.accent : undefined}
                      onPress={() => { if (!busy) onSceneAction?.('streams_choose', { elementId: screen.id, streamId: DCL_STREAM_CHOICE }) }} />
                    {state.streams.length === 0 ? (
                      <Label value="No Virvi streams yet: set one up on the Streaming page at virvi.io" fontSize={10} color={C.textDim} uiTransform={{ height: 20 }} />
                    ) : state.streams.map((st) => (
                      <Button key={st.id} label={streamOptionLabel(st)} width={240} height={24} fontSize={10}
                        color={st.hlsPlaylistUrl === screen.liveSrc ? C.accent : undefined}
                        onPress={() => { if (!busy) onSceneAction?.('streams_choose', { elementId: screen.id, streamId: st.id }) }} />
                    ))}
                  </UiEntity>
                )}
                <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', margin: { top: 4 } }}>
                  <Label value={offImageLabel(screen, state.streamImages)} fontSize={10} color={C.textDim} textAlign="middle-left" uiTransform={{ width: 160, height: 24 }} />
                  <Button label={state.offImagePicking === screen.id ? 'Close list' : 'Change'} width={70} height={24} fontSize={10}
                    onPress={() => { state.streamPicking = null; state.offImagePicking = state.offImagePicking === screen.id ? null : screen.id }} />
                </UiEntity>
                {state.offImagePicking === screen.id && (
                  <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', margin: { top: 4 } }}>
                    <Label value="Shown when the screen has nothing to play" fontSize={10} color={C.textMuted} uiTransform={{ height: 16 }} />
                    {state.streamImages.length === 0 && (
                      <Label value="No images yet: upload one from the Assets panel" fontSize={10} color={C.textDim} uiTransform={{ height: 20 }} />
                    )}
                    {state.streamImages.slice(0, 8).map((img) => (
                      <Button key={img.id} label={img.name} width={240} height={24} fontSize={10}
                        color={img.url === screen.offImageSrc ? C.accent : undefined}
                        onPress={() => { if (!busy) onSceneAction?.('streams_off_image', { elementId: screen.id, url: img.url }) }} />
                    ))}
                    {state.streamImages.length > 8 && (
                      <Label value={`+${state.streamImages.length - 8} more: choose them on the dashboard`} fontSize={10} color={C.textMuted} uiTransform={{ height: 16 }} />
                    )}
                    {screen.offImageSrc !== '' && (
                      <Button label="No off image" width={240} height={24} fontSize={10}
                        onPress={() => { if (!busy) onSceneAction?.('streams_off_image', { elementId: screen.id, url: '' }) }} />
                    )}
                  </UiEntity>
                )}
                {/* LIV-163: community streams to show, in order, while its own stream is off */}
                <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', margin: { top: 4 } }}>
                  <Label value={fallbackLabel(screen, state.communityStreams)} fontSize={10} color={C.textDim} textAlign="middle-left" uiTransform={{ width: 160, height: 24 }} />
                  <Button label={state.fallbackEditing === screen.id ? 'Close list' : 'Fallbacks'} width={70} height={24} fontSize={10}
                    onPress={() => { state.streamPicking = null; state.offImagePicking = null; state.fallbackEditing = state.fallbackEditing === screen.id ? null : screen.id }} />
                </UiEntity>
                {state.fallbackEditing === screen.id && <FallbackList screen={screen} busy={busy} />}
                {screen.scheduled && (
                  <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', margin: { top: 4 } }}>
                    <Label value="Schedule mode" fontSize={10} color={C.textDim} textAlign="middle-left" uiTransform={{ width: 160, height: 24 }} />
                    <Button label={state.showingsFor === screen.id ? 'Close showings' : 'Showings'} width={90} height={24} fontSize={10}
                      onPress={() => {
                        if (state.showingsFor === screen.id) { state.showingsFor = null; return }
                        state.streamPicking = null
                        state.offImagePicking = null
                        onSceneAction?.('showings_open', { elementId: screen.id })
                      }} />
                  </UiEntity>
                )}
                {screen.scheduled && state.showingsFor === screen.id && <ShowingsList />}
              </UiEntity>
            ))}
          </UiEntity>
        )}
      </UiEntity>
    </UiEntity>
  )
}

// ---------------------------------------------------------------------------
// Panel: Widgets (LIV-158)
// ---------------------------------------------------------------------------

function setWidget(w: HUDWidget, value: unknown) {
  if (!state.widgetBusy) onSceneAction?.('widget_set', { elementId: w.id, value })
}

function WidgetControl({ w }: { w: HUDWidget }) {
  const busy = state.widgetBusy
  switch (w.type) {
    case WidgetControlType.TOGGLE:
      return <Button label={w.value ? 'Turn off' : 'Turn on'} color={w.value ? C.danger : C.success} width={90} height={24} fontSize={10}
        onPress={() => setWidget(w, !w.value)} />
    case WidgetControlType.TRIGGER:
      // Each press stores its time, like the dashboard, so scene code hears every press
      return <Button label="Press" color={C.accent} width={90} height={24} fontSize={10} onPress={() => setWidget(w, Date.now())} />
    case WidgetControlType.SLIDER: {
      const v = sliderValue(w.value)
      return (
        <UiEntity uiTransform={{ flexDirection: 'row' }}>
          {[-10, -1, 1, 10].map((d) => (
            <Button key={d} label={d > 0 ? `+${d}` : String(d)} width={36} height={24} fontSize={10}
              onPress={() => { const n = Math.min(100, Math.max(0, v + d)); if (n !== v) setWidget(w, n) }} />
          ))}
        </UiEntity>
      )
    }
    case WidgetControlType.TEXT:
    case WidgetControlType.DATETIME: {
      const isDate = w.type === WidgetControlType.DATETIME
      return (
        <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
          <Input uiTransform={{ width: 150, height: 24, margin: { right: 4 } }} uiBackground={{ color: C.bgLight }} color={C.text}
            placeholderColor={C.textMuted} fontSize={10} placeholder={isDate ? 'YYYY-MM-DD HH:MM' : 'New value'}
            value={state.widgetDrafts[w.id] ?? ''}
            onChange={(value) => { state.widgetDrafts = { ...state.widgetDrafts, [w.id]: value.slice(0, WIDGET_TEXT_MAX) } }} />
          <Button label="Save" width={50} height={24} fontSize={10} onPress={() => {
            if (busy) return
            const text = state.widgetDrafts[w.id] ?? ''
            if (isDate) {
              const at = parseDatetime(text)
              if (!at) { state.widgetsError = 'Write the date and time as YYYY-MM-DD HH:MM, for example 2026-12-31 20:00'; return }
              setWidget(w, at)
            } else setWidget(w, text)
          }} />
        </UiEntity>
      )
    }
    case WidgetControlType.SELECTOR:
      if (!w.options.length) return <Label value="Add its options on the dashboard" fontSize={10} color={C.textMuted} uiTransform={{ height: 24 }} />
      return (
        <UiEntity uiTransform={{ flexDirection: 'column', width: '100%' }}>
          {w.options.slice(0, HUD_SELECTOR_BUTTONS).map((o) => (
            <Button key={o} label={o} width={240} height={24} fontSize={10} color={w.value === o ? C.accent : undefined}
              onPress={() => { if (w.value !== o) setWidget(w, o) }} />
          ))}
          {w.options.length > HUD_SELECTOR_BUTTONS && (
            <Label value={`+${w.options.length - HUD_SELECTOR_BUTTONS} more: choose them on the dashboard`} fontSize={10} color={C.textMuted} uiTransform={{ height: 16 }} />
          )}
        </UiEntity>
      )
    default:
      return <Label value="Change it on the dashboard" fontSize={10} color={C.textMuted} uiTransform={{ height: 24 }} />
  }
}

function WidgetsPanel() {
  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column' }}>
      <PanelHeader title="Widgets" subtitle="The scene's controls: changes reach everyone straight away" onClose={() => { state.activePanel = null }} />
      <UiEntity uiTransform={{ padding: 8, flexDirection: 'column' }}>
        {state.widgetsError && (
          <Label value={state.widgetsError} fontSize={10} color={C.dangerText} textAlign="top-left" uiTransform={{ width: '100%', height: 28 }} />
        )}
        {state.widgets.length === 0 && <Label value="No widgets in this scene" fontSize={11} color={C.textDim} uiTransform={{ height: 24 }} />}
        {state.widgets.map((w) => (
          <UiEntity key={w.id} uiTransform={{ width: '100%', flexDirection: 'column', padding: 8, margin: { bottom: 2 } }} uiBackground={{ color: C.bgCard }}>
            <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center', height: 20 }}>
              <Label value={w.name} fontSize={11} color={C.text} />
              <Label value={TYPE_LABEL[w.type]} fontSize={10} color={C.textMuted} uiTransform={{ margin: { left: 8 } }} />
            </UiEntity>
            <Label value={widgetValueLabel(w)} fontSize={10} color={C.textDim} textAlign="middle-left" uiTransform={{ width: '100%', height: 18 }} />
            <UiEntity uiTransform={{ flexDirection: 'row', margin: { top: 4 } }}>
              <WidgetControl w={w} />
            </UiEntity>
          </UiEntity>
        ))}
      </UiEntity>
    </UiEntity>
  )
}

// ---------------------------------------------------------------------------
// Panel: World Status
// ---------------------------------------------------------------------------

function WorldStatusPanel() {
  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column' }}>
      <PanelHeader title="World Status" onClose={() => { state.activePanel = null }} />
      <UiEntity uiTransform={{ padding: 8, flexDirection: 'column' }}>
        {state.worlds.length === 0 ? (
          <UiEntity uiTransform={{ padding: 16, alignItems: 'center' }}>
            <Label value="No connected worlds" fontSize={12} color={C.textDim} />
          </UiEntity>
        ) : (
          state.worlds.map((world, i) => (
            <UiEntity
              key={i}
              uiTransform={{
                width: '100%',
                height: 46,
                flexDirection: 'column',
                padding: 10,
                margin: { bottom: 2 },
              }}
              uiBackground={{ color: C.bgCard }}
            >
              <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <Label value={(world as any).sceneName || (world as any).platform || 'World'} fontSize={11} color={C.text} />
                <Label value={`${(world as any).visitorCount || 0} visitors`} fontSize={10} color={C.textDim} />
              </UiEntity>
              <Label value={(world as any).deploymentStatus || 'unknown'} fontSize={10}
                color={(world as any).deploymentStatus === 'deployed' ? C.success : C.textDim} />
            </UiEntity>
          ))
        )}
      </UiEntity>
    </UiEntity>
  )
}

// ---------------------------------------------------------------------------
// Panel: Raffle (LIV-55). Creating and editing raffles stay on the dashboard.
// ---------------------------------------------------------------------------

function RafflePanel() {
  const r = state.raffle
  const act = (a: string) => () => { if (!state.raffleBusy) onSceneAction?.(a) }
  const running = r?.status === 'open' || r?.status === 'drawn'
  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column' }}>
      <PanelHeader title="Raffle" subtitle={state.currentSceneName || undefined} onClose={() => { state.activePanel = null }} />
      <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', padding: 8 }}>
        {!state.raffleLoaded ? (
          <Label value="Loading…" fontSize={11} color={C.textDim} uiTransform={{ height: 24 }} />
        ) : !r ? (
          <Label value="No raffle to run. Create one on the dashboard." fontSize={11} color={C.textDim} textAlign="top-left"
            uiTransform={{ width: '100%', height: 24 }} />
        ) : (
          <UiEntity uiTransform={{ width: '100%', flexDirection: 'column' }}>
            <Label value={plainText(r.name)} fontSize={13} color={C.text} textAlign="top-left" uiTransform={{ width: '100%', height: 22 }} />
            <Label value={`${STATUS_LABEL[r.status] ?? r.status} · ${r.entryCount} ${r.entryCount === 1 ? 'entry' : 'entries'} · ${r.presentNow} present now`}
              fontSize={11} color={C.textDim} textAlign="top-left" uiTransform={{ width: '100%', height: 20 }} />
            <UiEntity uiTransform={{ width: '100%', height: 30, flexDirection: 'row', justifyContent: 'space-between', margin: { top: 6 } }}>
              {r.status === 'draft' && <Button label="Open" color={C.accent} onPress={act('raffle_open')} width={76} height={28} fontSize={11} />}
              {running && <Button label="Snapshot" onPress={act('raffle_snapshot')} width={76} height={28} fontSize={11} />}
              {running && <Button label="Spin" color={C.accent} onPress={act('raffle_draw')} width={76} height={28} fontSize={11} />}
              {running && <Button label="Close" color={C.danger} onPress={act('raffle_close')} width={76} height={28} fontSize={11} />}
              <Button label="Refresh" onPress={act('raffle_refresh')} width={76} height={28} fontSize={11} />
            </UiEntity>
            {state.raffleBusy && <Label value="One moment…" fontSize={10} color={C.textDim} uiTransform={{ height: 20 }} />}
          </UiEntity>
        )}
      </UiEntity>
    </UiEntity>
  )
}

// ---------------------------------------------------------------------------
// Panel: Open Mic Stage Crew Console (LIV-288)
// ---------------------------------------------------------------------------

function OpenMicPanel() {
  const c = state.openMicConsole
  const busy = state.openMicBusy
  const act = (action: string, data?: Record<string, unknown>) => () => {
    if (!busy) onSceneAction?.(action, data)
  }

  const showCreate = state.openMicCreating || (state.openMicLoaded && !c)
  const liveInfo = consoleLiveCountdown(c, state.openMicClockOffsetMs, state.openMicTickMs)
  const lineup = (c?.slots ?? []).filter(
    (s) => s.status === 'on_deck' || s.status === 'queued' || s.status === 'waitlist',
  )
  const cueTarget = lineup.find((s) => s.id === state.openMicCueTargetSlotId)
    ?? (liveInfo?.slot.id === state.openMicCueTargetSlotId ? liveInfo.slot : null)
  const messages = (c?.messages ?? []).slice(-6)
  const sessionIdx = c ? state.openMicSessions.findIndex((s) => s.id === c.session.id) : -1

  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column' }}>
      <PanelHeader title="Open Mic" subtitle={state.currentSceneName || undefined} onClose={() => { state.activePanel = null }} />
      <UiEntity uiTransform={{ width: '100%', maxHeight: 428, flexDirection: 'column', padding: 8, overflow: 'scroll' }}>
        {state.openMicError && (
          <UiEntity uiTransform={{ width: '100%', padding: 6, margin: { bottom: 6 } }} uiBackground={{ color: C.bgCard }}>
            <Label value={state.openMicError} fontSize={10} color={C.dangerText} textAlign="top-left" uiTransform={{ width: '100%' }} />
          </UiEntity>
        )}

        {!state.openMicLoaded ? (
          <Label value="Loading Open Mic…" fontSize={11} color={C.textDim} uiTransform={{ height: 24 }} />
        ) : showCreate ? (
          <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', padding: 8 }} uiBackground={{ color: C.bgCard }}>
            <Label value="Start an Open Mic Now" fontSize={12} color={C.text} textAlign="top-left" uiTransform={{ width: '100%', height: 20 }} />
            <Label value="Creates a series & opens a 2-hour session right away." fontSize={10} color={C.textDim} textAlign="top-left" uiTransform={{ width: '100%', height: 18, margin: { bottom: 6 } }} />
            <Input
              value={state.openMicCreateTitle}
              placeholder="Open Mic Night"
              fontSize={11}
              color={C.text}
              placeholderColor={C.textMuted}
              onChange={(v) => { state.openMicCreateTitle = v }}
              uiTransform={{ width: '100%', height: 28, margin: { bottom: 6 } }}
              uiBackground={{ color: C.bgLight }}
            />
            <Label value={`Max set length: ${state.openMicCreateMaxMin} min`} fontSize={10} color={C.textDim} textAlign="top-left" uiTransform={{ width: '100%', height: 16, margin: { bottom: 4 } }} />
            <UiEntity uiTransform={{ width: '100%', height: 26, flexDirection: 'row', justifyContent: 'space-between', margin: { bottom: 8 } }}>
              {[5, 10, 15, 20].map((m) => (
                <Button
                  key={m}
                  label={`${m}m`}
                  color={state.openMicCreateMaxMin === m ? C.accent : C.bgHover}
                  width={72}
                  height={24}
                  fontSize={10}
                  onPress={() => { state.openMicCreateMaxMin = m }}
                />
              ))}
            </UiEntity>
            <UiEntity uiTransform={{ width: '100%', height: 28, flexDirection: 'row', justifyContent: 'space-between' }}>
              <Button
                label={busy ? 'Starting…' : 'Start Open Mic'}
                color={C.accent}
                width={c ? 184 : 210}
                height={28}
                fontSize={11}
                onPress={act('open_mic_quick_create', { title: state.openMicCreateTitle, maxSlotMinutes: state.openMicCreateMaxMin })}
              />
              {c ? (
                <Button label="Back" width={116} height={28} fontSize={10} onPress={() => { state.openMicCreating = false }} />
              ) : (
                <Button label="Refresh" width={90} height={28} fontSize={10} onPress={act('open_mic_refresh')} />
              )}
            </UiEntity>
          </UiEntity>
        ) : c && (
          <UiEntity uiTransform={{ width: '100%', flexDirection: 'column' }}>
            {/* Session header + switcher */}
            <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Label value={plainText(c.session.title)} fontSize={13} color={C.text} textAlign="top-left" uiTransform={{ width: 210, height: 20 }} />
              <Label
                value={SESSION_STATUS_LABEL[c.session.status] ?? c.session.status}
                fontSize={10}
                color={c.session.status === 'live' ? C.dangerText : c.session.status === 'soundcheck' ? C.warning : C.accentText}
                textAlign="middle-right"
                uiTransform={{ width: 100, height: 20 }}
              />
            </UiEntity>

            {state.openMicSessions.length > 1 && (
              <UiEntity uiTransform={{ width: '100%', height: 24, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', margin: { top: 2, bottom: 4 } }}>
                <Button
                  label="< Prev"
                  width={68}
                  height={22}
                  fontSize={10}
                  onPress={() => {
                    if (busy || state.openMicSessions.length < 2) return
                    const nextIdx = (sessionIdx <= 0 ? state.openMicSessions.length - 1 : sessionIdx - 1)
                    onSceneAction?.('open_mic_select_session', { sessionId: state.openMicSessions[nextIdx].id })
                  }}
                />
                <Label value={`Session ${sessionIdx >= 0 ? sessionIdx + 1 : 1} of ${state.openMicSessions.length}`} fontSize={10} color={C.textDim} uiTransform={{ height: 20 }} />
                <Button
                  label="Next >"
                  width={68}
                  height={22}
                  fontSize={10}
                  onPress={() => {
                    if (busy || state.openMicSessions.length < 2) return
                    const nextIdx = (sessionIdx + 1) % state.openMicSessions.length
                    onSceneAction?.('open_mic_select_session', { sessionId: state.openMicSessions[nextIdx].id })
                  }}
                />
              </UiEntity>
            )}

            {/* Session phase & utility controls */}
            <UiEntity uiTransform={{ width: '100%', height: 28, flexDirection: 'row', justifyContent: 'space-between', margin: { top: 4, bottom: 6 } }}>
              {c.session.status === 'scheduled' && (
                <Button label="Soundcheck" color={C.warning} textColor={C.bg} width={86} height={26} fontSize={10}
                  onPress={act('open_mic_session_status', { sessionId: c.session.id, status: 'soundcheck' })} />
              )}
              {(c.session.status === 'scheduled' || c.session.status === 'soundcheck') && (
                <Button label="Go Live" color={C.accent} width={72} height={26} fontSize={10}
                  onPress={act('open_mic_session_status', { sessionId: c.session.id, status: 'live' })} />
              )}
              {(c.session.status === 'soundcheck' || c.session.status === 'live') && (
                <Button label="End Show" color={C.danger} width={76} height={26} fontSize={10}
                  onPress={act('open_mic_session_status', { sessionId: c.session.id, status: 'ended' })} />
              )}
              <Button label="Web" width={48} height={26} fontSize={10} onPress={act('open_mic_open_web', { sessionId: c.session.id })} />
              <Button label="Sync" width={48} height={26} fontSize={10} onPress={act('open_mic_refresh', { sessionId: c.session.id })} />
              {(c.session.status === 'ended' || c.session.status === 'cancelled') && (
                <Button label="+ New" color={C.accent} width={58} height={26} fontSize={10} onPress={() => { state.openMicCreating = true }} />
              )}
            </UiEntity>

            {/* Live Stage Banner + Crew Timer */}
            {liveInfo ? (
              <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', padding: 8, margin: { bottom: 6 } }} uiBackground={{ color: C.bgCard }}>
                <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Label value={`LIVE: ${plainText(liveInfo.slot.stageName)}`} fontSize={12} color={C.text} textAlign="top-left" uiTransform={{ width: 200, height: 20 }} />
                  <Label
                    value={liveInfo.countdown.label}
                    fontSize={13}
                    color={liveInfo.countdown.urgency === 'urgent' || liveInfo.countdown.urgency === 'overtime' ? C.dangerText : liveInfo.countdown.urgency === 'warning' ? C.warning : C.success}
                    textAlign="middle-right"
                    uiTransform={{ width: 100, height: 20 }}
                  />
                </UiEntity>
                {liveInfo.slot.setTitle && (
                  <Label value={plainText(liveInfo.slot.setTitle)} fontSize={10} color={C.textDim} textAlign="top-left" uiTransform={{ width: '100%', height: 16 }} />
                )}
                <UiEntity uiTransform={{ width: '100%', height: 26, flexDirection: 'row', justifyContent: 'space-between', margin: { top: 6 } }}>
                  <Button label="+2m" width={54} height={24} fontSize={10}
                    onPress={act('open_mic_timer', { sessionId: c.session.id, slotId: liveInfo.slot.id, action: 'extend_2m' })} />
                  <Button label="+5m" width={54} height={24} fontSize={10}
                    onPress={act('open_mic_timer', { sessionId: c.session.id, slotId: liveInfo.slot.id, action: 'extend_5m' })} />
                  <Button
                    label={liveInfo.countdown.paused ? 'Resume' : 'Pause'}
                    color={C.warning}
                    textColor={C.bg}
                    width={72}
                    height={24}
                    fontSize={10}
                    onPress={act('open_mic_timer', { sessionId: c.session.id, slotId: liveInfo.slot.id, action: liveInfo.countdown.paused ? 'resume' : 'pause' })}
                  />
                  <Button label="End Set" color={C.danger} width={72} height={24} fontSize={10}
                    onPress={act('open_mic_timer', { sessionId: c.session.id, slotId: liveInfo.slot.id, action: 'end_now' })} />
                </UiEntity>
              </UiEntity>
            ) : (
              <UiEntity uiTransform={{ width: '100%', padding: 6, margin: { bottom: 6 } }} uiBackground={{ color: C.bgCard }}>
                <Label value="Stage idle — click Cut Live on any queued performer below." fontSize={10} color={C.textDim} textAlign="top-left" uiTransform={{ width: '100%' }} />
              </UiEntity>
            )}

            {/* Lineup Queue */}
            <Label value={`Lineup (${lineup.length} waiting)`} fontSize={11} color={C.accentText} textAlign="top-left" uiTransform={{ width: '100%', height: 18, margin: { bottom: 2 } }} />
            {lineup.length === 0 ? (
              <Label value="No performers in queue yet. Visitors can sign up via the Open Mic card." fontSize={10} color={C.textDim} textAlign="top-left" uiTransform={{ width: '100%', height: 28, margin: { bottom: 6 } }} />
            ) : (
              lineup.map((slot, idx) => {
                const isTarget = state.openMicCueTargetSlotId === slot.id
                const ingest = INGEST_LABEL[slot.ingestStatus] ?? slot.ingestStatus
                const statusTxt = SLOT_STATUS_LABEL[slot.status] ?? slot.status
                return (
                  <UiEntity
                    key={slot.id}
                    uiTransform={{ width: '100%', flexDirection: 'column', padding: 6, margin: { bottom: 4 } }}
                    uiBackground={{ color: isTarget ? C.bgLight : C.bgCard }}
                  >
                    <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Label
                        value={`#${slot.position} ${plainText(slot.stageName)} (${slot.requestedMinutes}m)`}
                        fontSize={11}
                        color={C.text}
                        textAlign="top-left"
                        uiTransform={{ width: 200, height: 18 }}
                      />
                      <Label
                        value={`${statusTxt} · ${ingest}${slot.soundcheckPassed ? ' · SC OK' : ''}`}
                        fontSize={10}
                        color={slot.soundcheckPassed ? C.success : C.textDim}
                        textAlign="middle-right"
                        uiTransform={{ width: 108, height: 18 }}
                      />
                    </UiEntity>
                    <UiEntity uiTransform={{ width: '100%', height: 24, flexDirection: 'row', justifyContent: 'space-between', margin: { top: 4 } }}>
                      {slot.status === 'waitlist' ? (
                        <Button label="Approve" color={C.accent} width={64} height={22} fontSize={10}
                          onPress={act('open_mic_slot_status', { sessionId: c.session.id, slotId: slot.id, status: 'queued' })} />
                      ) : (
                        <Button
                          label={slot.soundcheckPassed ? 'SC OK' : 'Pass SC'}
                          color={slot.soundcheckPassed ? C.bgHover : C.warning}
                          textColor={slot.soundcheckPassed ? C.success : C.bg}
                          width={58}
                          height={22}
                          fontSize={10}
                          onPress={act('open_mic_soundcheck', { sessionId: c.session.id, slotId: slot.id, passed: !slot.soundcheckPassed })}
                        />
                      )}
                      <Button label="Cut Live" color={C.accent} width={60} height={22} fontSize={10}
                        onPress={act('open_mic_go_live', { sessionId: c.session.id, slotId: slot.id })} />
                      <Button label="Up" width={32} height={22} fontSize={10}
                        onPress={() => { if (!busy && idx > 0) onSceneAction?.('open_mic_reorder', { sessionId: c.session.id, slotId: slot.id, delta: -1 }) }} />
                      <Button label="Dn" width={32} height={22} fontSize={10}
                        onPress={() => { if (!busy && idx < lineup.length - 1) onSceneAction?.('open_mic_reorder', { sessionId: c.session.id, slotId: slot.id, delta: 1 }) }} />
                      <Button
                        label={isTarget ? 'Target' : 'Cue'}
                        color={isTarget ? C.accent : C.bgHover}
                        width={46}
                        height={22}
                        fontSize={10}
                        onPress={() => { state.openMicCueTargetSlotId = isTarget ? null : slot.id }}
                      />
                      <Button label="Skip" color={C.danger} width={40} height={22} fontSize={10}
                        onPress={act('open_mic_slot_status', { sessionId: c.session.id, slotId: slot.id, status: 'skipped' })} />
                    </UiEntity>
                  </UiEntity>
                )
              })
            )}

            <Divider />

            {/* Crew Cues + Backstage Chat */}
            <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', margin: { bottom: 4 } }}>
              <Label
                value={`Cues -> ${cueTarget ? plainText(cueTarget.stageName) : 'All Greenroom'}`}
                fontSize={11}
                color={C.accentText}
                textAlign="top-left"
                uiTransform={{ width: 220, height: 18 }}
              />
              {cueTarget && (
                <Button label="All" width={54} height={20} fontSize={10} onPress={() => { state.openMicCueTargetSlotId = null }} />
              )}
            </UiEntity>

            <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', justifyContent: 'space-between', margin: { bottom: 4 } }}>
              {HUD_CUES.slice(0, 3).map((cue) => (
                <Button
                  key={cue.code}
                  label={cue.label}
                  color={cue.severity === 'urgent' ? C.danger : cue.severity === 'warning' ? C.warning : C.bgHover}
                  textColor={cue.severity === 'warning' ? C.bg : cue.code === 'audio_good' ? C.success : C.text}
                  width={102}
                  height={24}
                  fontSize={10}
                  onPress={act('open_mic_cue', { sessionId: c.session.id, cueCode: cue.code, slotId: cueTarget?.id ?? null })}
                />
              ))}
            </UiEntity>
            <UiEntity uiTransform={{ width: '100%', flexDirection: 'row', justifyContent: 'space-between', margin: { bottom: 6 } }}>
              {HUD_CUES.slice(3, 6).map((cue) => (
                <Button
                  key={cue.code}
                  label={cue.label}
                  color={cue.severity === 'urgent' ? C.danger : cue.severity === 'warning' ? C.warning : C.bgHover}
                  textColor={cue.severity === 'warning' ? C.bg : C.text}
                  width={102}
                  height={24}
                  fontSize={10}
                  onPress={act('open_mic_cue', { sessionId: c.session.id, cueCode: cue.code, slotId: cueTarget?.id ?? null })}
                />
              ))}
            </UiEntity>

            <UiEntity uiTransform={{ width: '100%', height: 28, flexDirection: 'row', justifyContent: 'space-between', margin: { bottom: 6 } }}>
              <Input
                value={state.openMicChatDraft}
                placeholder="Backstage message…"
                fontSize={10}
                color={C.text}
                placeholderColor={C.textMuted}
                onChange={(v) => { state.openMicChatDraft = v }}
                uiTransform={{ width: 244, height: 26 }}
                uiBackground={{ color: C.bgLight }}
              />
              <Button
                label="Send"
                color={C.accent}
                width={66}
                height={26}
                fontSize={10}
                onPress={act('open_mic_chat', { sessionId: c.session.id, body: state.openMicChatDraft, slotId: cueTarget?.id ?? null })}
              />
            </UiEntity>

            {messages.length > 0 && (
              <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', padding: 6 }} uiBackground={{ color: C.bgCard }}>
                <Label value="Backstage Feed" fontSize={10} color={C.textDim} textAlign="top-left" uiTransform={{ width: '100%', height: 16 }} />
                {messages.map((m) => (
                  <Label
                    key={m.id}
                    value={`${plainText(m.senderName)}: ${plainText(m.body)}`}
                    fontSize={10}
                    color={m.kind === 'cue' ? C.warning : C.text}
                    textAlign="top-left"
                    uiTransform={{ width: '100%', margin: { top: 2 } }}
                  />
                ))}
              </UiEntity>
            )}

            {busy && <Label value="Working…" fontSize={10} color={C.textDim} uiTransform={{ height: 18, margin: { top: 4 } }} />}
          </UiEntity>
        )}
      </UiEntity>
    </UiEntity>
  )
}

// ---------------------------------------------------------------------------
// Panel: Notifications
// ---------------------------------------------------------------------------

function NotificationsPanel() {
  return (
    <UiEntity uiTransform={{ width: '100%', flexDirection: 'column' }}>
      <PanelHeader title="Notifications" onClose={() => { state.activePanel = null }} />
      <UiEntity uiTransform={{ padding: 8, flexDirection: 'column' }}>
        {state.notifications.length === 0 ? (
          <UiEntity uiTransform={{ padding: 16, alignItems: 'center' }}>
            <Label value="No notifications" fontSize={12} color={C.textDim} />
          </UiEntity>
        ) : (
          state.notifications.slice(0, 20).map((notif, i) => (
            <UiEntity
              key={i}
              uiTransform={{
                width: '100%',
                height: 32,
                flexDirection: 'row',
                alignItems: 'center',
                padding: { left: 10, right: 10 },
                margin: { bottom: 2 },
              }}
              uiBackground={{ color: C.bgCard }}
            >
              <Label value={notif.message || notif.title || ''} fontSize={10} color={C.text} />
            </UiEntity>
          ))
        )}
      </UiEntity>
    </UiEntity>
  )
}

// ---------------------------------------------------------------------------
// Upgrade Prompt
// ---------------------------------------------------------------------------

function UpgradePrompt() {
  if (!state.upgradePrompt) return null
  return (
    <UiEntity
      uiTransform={{
        positionType: 'absolute',
        position: { top: '30%', left: '25%' },
        width: '50%',
        flexDirection: 'column',
        padding: 16,
      }}
      uiBackground={{ color: C.bg }}
      onMouseDown={markHudPress}
    >
      <Label value="Upgrade Required" fontSize={16} color={C.warning} />
      <Label value={`The "${state.upgradePrompt.feature}" feature requires the ${state.upgradePrompt.tier} tier.`}
        fontSize={12} color={C.text} uiTransform={{ margin: { top: 8 } }} />
      <UiEntity uiTransform={{ margin: { top: 12 } }}>
        <Button label="OK" color={C.accent} width={100}
          onPress={() => { state.upgradePrompt = null }} />
      </UiEntity>
    </UiEntity>
  )
}

// ---------------------------------------------------------------------------
// Notification Toast (overlay)
// ---------------------------------------------------------------------------

function NotificationToast() {
  const recent = state.notifications.slice(0, 3)
  if (recent.length === 0) return null

  return (
    <UiEntity
      uiTransform={{
        positionType: 'absolute',
        position: { bottom: 60, right: 12 },
        width: 280,
        flexDirection: 'column',
      }}
      onMouseDown={markHudPress}
    >
      {recent.map((notif, i) => (
        <UiEntity
          key={i}
          uiTransform={{
            width: '100%',
            height: 30,
            alignItems: 'center',
            padding: { left: 10, right: 10 },
            margin: { bottom: 4 },
          }}
          uiBackground={{ color: C.bg }}
        >
          <Label value={notif.message || notif.title || ''} fontSize={10} color={C.text} />
        </UiEntity>
      ))}
    </UiEntity>
  )
}

// ---------------------------------------------------------------------------
// Main HUD Component
// ---------------------------------------------------------------------------

function VirviHUD() {
  const isSetup = state.connectionState !== 'connected' || state.isNewScene

  return (
    <UiEntity uiTransform={{ width: '100%', height: '100%', positionType: 'absolute' }}>
      {/* The raffle card and wheel and the BEAT card, under the HUD's own panels; shown with the HUD toggled off too */}
      {overlays.map((Overlay, i) => <Overlay key={i} />)}
      {!state.retired && <HUDToggleButton />}

      {isHudVisible() && !state.retired && (() => {
        // Land owner/operator/deployer, not set up yet: the one-press setup card
        if (state.setupOffer) {
          return <SetupOfferScreen />
        }

        // Pre-connection: show setup flow
        if (state.connectionState === 'idle' ||
            state.connectionState === 'authenticating' ||
            state.connectionState === 'connecting' ||
            state.connectionState === 'error') {
          return <ConnectingScreen />
        }

        // Authenticated but needs scene selection/creation
        if (state.connectionState === 'authenticated' ||
            state.connectionState === 'discovering_scene') {
          if (state.userScenes.length > 0 || state.connectionState === 'authenticated') {
            return <SceneSetupScreen />
          }
          return <ConnectingScreen />
        }

        // Scene ready but not yet connected to Colyseus
        if (state.connectionState === 'scene_ready') {
          return <ConnectingScreen />
        }

        // Connected — show new scene banner or management panels
        if (state.connectionState === 'connected') {
          if (state.isNewScene) {
            return <ConnectedBanner />
          }

          if (state.activePanel !== null) {
            return (
              <UiEntity
                uiTransform={{
                  positionType: 'absolute',
                  position: { right: 12, top: 62 },
                  width: 340,
                  maxHeight: 520,
                  flexDirection: 'column',
                }}
                uiBackground={{ color: C.bg }}
                onMouseDown={markHudPress}
              >
                <NavBar />
                <UpdateNotice />
                <SyncNotice />
                {!state.editingOff && state.activePanel === HUDPanelType.SCENE_LAYOUT && <SceneLayoutPanel />}
                {!state.editingOff && state.activePanel === HUDPanelType.ASSET_BROWSER && <AssetBrowserPanel />}
                {!state.editingOff && state.activePanel === HUDPanelType.EVENT_CONTROL && <EventControlPanel />}
                {!state.editingOff && state.activePanel === HUDPanelType.STREAM_CONTROL && <StreamControlPanel />}
                {!state.editingOff && state.activePanel === HUDPanelType.WORLD_STATUS && <WorldStatusPanel />}
                {state.activePanel === HUDPanelType.NOTIFICATIONS && <NotificationsPanel />}
                {state.editingOff && state.activePanel !== HUDPanelType.NOTIFICATIONS && <EditingOffPanel />}
                {!state.editingOff && state.activePanel === HUDPanelType.ROLES && <RolesPanel />}
                {!state.editingOff && state.activePanel === HUDPanelType.RAFFLE && canEditAll() && <RafflePanel />}
                {!state.editingOff && state.activePanel === HUDPanelType.OPEN_MIC && canEditAll() && <OpenMicPanel />}
                {!state.editingOff && state.activePanel === HUDPanelType.WIDGETS && canEditAll() && <WidgetsPanel />}
              </UiEntity>
            )
          }

          // No panel open yet: show the toolbar on its own so a panel can be picked
          // (otherwise the connected HUD renders nothing and the Virvi button appears dead)
          return (
            <UiEntity
              uiTransform={{
                positionType: 'absolute',
                position: { right: 12, top: 62 },
                width: 340,
                flexDirection: 'column',
              }}
              uiBackground={{ color: C.bg }}
              onMouseDown={markHudPress}
            >
              <NavBar />
              <UpdateNotice />
                <SyncNotice />
              {state.editingOff && <EditingOffPanel />}
            </UiEntity>
          )
        }

        return null
      })()}

      {isHudVisible() && !state.retired && state.connectionState === 'connected' && !state.isNewScene && <NotificationToast />}
      {/* Stays up when the HUD is toggled off, so Done is always reachable */}
      {state.connectionState === 'connected' && state.editMode.active && canEdit() && !state.editingOff && (
        <EditModeBar s={state.editMode} act={(a, d) => onSceneAction?.(a, d)} />
      )}
      <UpgradePrompt />
    </UiEntity>
  )
}

// ---------------------------------------------------------------------------
// DclHUDRenderer — implements HUDRenderer + setup state management
// ---------------------------------------------------------------------------

/** Switches the launcher to its text V when the scene's files don't include the icon (unknown: keep the image). */
async function checkHudIcon(): Promise<void> {
  try {
    const { getSceneInformation } = await import('~system/Runtime' as any)
    const info = await getSceneInformation({})
    if (hudIconInScene(info?.content, state.hudIconSrc) === false) {
      state.hudIconMissing = true
      // The default icon is copied by `virvi-dcl install`; an item's icon is in the item's folder
      console.log(state.hudIconSrc === HUD_ICON_SRC ? HUD_ICON_MISSING_HINT : `[Virvi] ${state.hudIconSrc} is not in this scene, so the HUD launcher shows a plain V. Add the Virvi Manager item again.`)
    }
  } catch {
    // Outside the DCL runtime: keep the image
  }
}

export interface DclHUDInitOptions {
  mode?: 'scene' | 'remote'
  extra?: () => ReactEcs.JSX.Element | null
  onPanelChange?: (panel: HUDPanelType | null) => void
}

function VirviHUDRoot() {
  return (
    <UiEntity uiTransform={{ width: '100%', height: '100%', positionType: 'absolute' }}>
      {state.hudActive ? VirviHUD() : null}
      {extraRenderer ? extraRenderer() : null}
    </UiEntity>
  )
}

export class DclHUDRenderer implements HUDRenderer {
  private initialized = false

  /** `iconSrc`: where the launcher's icon is, when not HUD_ICON_SRC. */
  constructor(iconSrc?: string) {
    if (iconSrc) state.hudIconSrc = iconSrc
  }

  init(opts?: DclHUDInitOptions) {
    if (opts?.mode) state.hudMode = opts.mode
    if (opts?.extra !== undefined) extraRenderer = opts.extra
    if (opts?.onPanelChange !== undefined) onPanelChanged = opts.onPanelChange
    if (this.initialized) return
    this.initialized = true
    // Added alongside the scene's own UI (setUiRenderer would replace it). Sizes are 1920x1080 design
    // pixels, scaled to the screen by the SDK's virtual canvas (so the HUD isn't tiny on high-DPI screens);
    // a virtual size set by the scene's main UI takes precedence. zIndex keeps the HUD above the scene's UI.
    const root = state.hudMode === 'remote' || extraRenderer ? VirviHUDRoot : VirviHUD
    ReactEcsRenderer.addUiRenderer(engine.addEntity(), root, { virtualWidth: 1920, virtualHeight: 1080, zIndex: 1000 })
    console.log('[Virvi HUD] DCL HUD renderer initialized')
    void checkHudIcon()
  }

  /** Toggle the management HUD on or off without disturbing companion overlays (smart wearable hand-off, LIV-192). */
  setActive(active: boolean): void {
    state.hudActive = active
  }

  /** Populate numeric transform instances for a layout element in remote mode (LIV-192). */
  setRemoteInstances(elementId: string, instances: RemoteInstanceTransform[]): void {
    if (state.remoteEditing?.elementId !== elementId) return
    state.remoteEditing = { elementId, instances, loading: false }
  }

  /** Open a specific HUD panel programmatically (e.g. restoring lastPanel during wearable hand-off). */
  openPanel(panel: HUDPanelType | null): void {
    state.activePanel = panel
    if (panel) setHudVisible(true)
    onPanelChanged?.(panel)
  }

  // --- Connection state updates (called by the createVirvi flow) ---

  updateConnectionState(connectionState: VirviConnectionState, detail?: Record<string, unknown>): void {
    state.connectionState = connectionState

    if (detail?.error) {
      state.errorMessage = String(detail.error)
    }
    if (detail?.user) {
      const user = detail.user as any
      state.userName = user.displayName || user.email || null
    }
    if (detail?.scenes) {
      state.userScenes = detail.scenes as Scene[]
    }
    if (detail?.sceneId) {
      state.currentSceneId = detail.sceneId as string
    }
    if (detail?.sceneName) {
      state.currentSceneName = detail.sceneName as string
    }
    if (detail?.isNew) {
      state.isNewScene = true
    }

    // Auto-set status messages
    const messages: Record<string, string> = {
      idle: 'Initializing...',
      authenticating: 'Signing in with your wallet...',
      authenticated: 'Authenticated!',
      discovering_scene: 'Finding your scenes...',
      scene_ready: 'Connecting to scene...',
      connecting: 'Joining scene room...',
      connected: 'Connected!',
      error: 'Something went wrong',
    }
    state.statusMessage = messages[connectionState] || ''
  }

  // --- In-world setup + roles (called by the createVirvi flow) ---

  showSetupOffer(message?: string): void {
    state.setupOffer = true
    state.setupMessage = message ?? null
    state.connectionState = 'idle'
    setHudVisible(true)
  }

  /** LIV-32: a tenant's areas, from the setup status; null for everyone else. */
  setEditAreas(areas: EditArea[] | null): void {
    state.editAreas = areas && areas.length ? areas : null
  }

  /** The `sceneId` path's "Editing is off" panel, or null once editing is on. Closes any edit panel that was open. */
  setEditingOff(panel: OffPanel | null): void {
    state.editingOff = panel
    if (panel && state.activePanel !== HUDPanelType.NOTIFICATIONS) state.activePanel = null
  }

  /** No HUD for this wallet (true), or back again (false). The raffle, BEAT and other card overlays stay either way. */
  retire(retired: boolean): void {
    state.retired = retired
  }

  /** A preview pass: hide Roles, Raffle, presets, upload links and library rename / dismiss (their routes refuse it). */
  setRolesHidden(hidden: boolean): void {
    state.rolesHidden = hidden
    if (hidden && (state.activePanel === HUDPanelType.ROLES || state.activePanel === HUDPanelType.RAFFLE)) state.activePanel = null
  }

  setSceneRole(role: SceneRole): void {
    state.sceneRole = role
    state.setupOffer = false
    if (role !== 'host') state.confirmTransfer = null
    if (role === 'viewer') state.updateNotice = null
    if (role !== 'host' && role !== 'cohost') {
      if (state.activePanel === HUDPanelType.ROLES) state.activePanel = null
      state.cityBuildings = []
      state.zonesVisible = false
      state.zoneSelectedId = null
      state.zoneDraft = null
    }
    if (role === 'viewer' && state.activePanel === HUDPanelType.RAFFLE) state.activePanel = null
    if (role === 'viewer' && state.activePanel === HUDPanelType.WIDGETS) state.activePanel = null
  }

  setCityBuildings(buildings: HUDCityBuilding[]): void {
    state.cityBuildings = buildings
    if (buildings.length === 0) {
      state.zonesVisible = false
      state.zoneSelectedId = null
      state.zoneDraft = null
    } else if (!state.zoneSelectedId || !buildings.some((b) => b.id === state.zoneSelectedId)) {
      state.zoneSelectedId = buildings[0].id
    }
  }

  setZoneState(patch: {
    visible?: boolean
    selectedId?: string | null
    draft?: HUDCityZoneDraft | null
    busy?: boolean
  }): void {
    if (patch.visible !== undefined) state.zonesVisible = patch.visible
    if (patch.selectedId !== undefined) state.zoneSelectedId = patch.selectedId
    if (patch.draft !== undefined) state.zoneDraft = patch.draft
    if (patch.busy !== undefined) state.zoneBusy = patch.busy
  }

  setUpdateNotice(notice: string | null): void {
    state.updateNotice = notice
  }

  setRoles(data: RolesData): void {
    state.roles = data
  }

  setRolesError(msg: string | null): void {
    state.rolesError = msg
  }

  /** Empty the paste-an-address field after a successful add. */
  clearRoleDraft(): void {
    state.roleDraftWallet = ''
  }

  // --- Presets (called by the createVirvi flow; LIV-84) ---

  setPresets(list: HUDPreset[], activeId?: string | null): void {
    state.presets = list
    if (activeId !== undefined) state.activePresetId = activeId
    state.presetsLoaded = true
    if (state.presetConfirm && !list.some((p) => p.id === state.presetConfirm)) state.presetConfirm = null
  }

  setNextSwitch(next: HUDNextSwitch | null): void {
    state.nextSwitch = next
  }

  /** The run just skipped from the HUD (null after Undo). */
  setSkipped(skipped: { scheduleId: string; at: string } | null): void {
    state.presetSkipped = skipped
  }

  setActivePreset(id: string): void {
    state.activePresetId = id
    if (state.presetConfirm === id) state.presetConfirm = null
  }

  // --- Stream panel (called by the createVirvi flow; LIV-53) ---

  setStreams(screens: HUDScreen[], streams: HUDStream[], images: HUDImage[] = [], community: HUDCommunityStream[] = []): void {
    state.streamScreens = screens
    state.streams = streams
    state.streamImages = images
    state.communityStreams = community
    if (state.fallbackEditing && !screens.some((x) => x.id === state.fallbackEditing)) state.fallbackEditing = null
    state.streamsLoaded = true
    state.streamsError = null
    if (state.streamPicking && !screens.some((x) => x.id === state.streamPicking)) state.streamPicking = null
    if (state.offImagePicking && !screens.some((x) => x.id === state.offImagePicking)) state.offImagePicking = null
    if (state.showingsFor && !screens.some((x) => x.id === state.showingsFor && x.scheduled)) state.showingsFor = null
  }

  setStreamsError(msg: string | null): void {
    state.streamsError = msg
  }

  setStreamBusy(busy: boolean): void {
    state.streamBusy = busy
  }

  setDclStreamBusy(busy: boolean): void {
    state.dclStreamBusy = busy
  }

  setDclStreamAccess(access: DclStreamAccess | null): void {
    state.dclStreamAccess = access
    if (!access) state.dclStreamRevealKey = false
  }

  getDclStreamAccess(): DclStreamAccess | null {
    return state.dclStreamAccess
  }

  setDclStreamCast(cast: DclCastLinks | null): void {
    state.dclStreamCast = cast
  }

  getDclStreamCast(): DclCastLinks | null {
    return state.dclStreamCast
  }

  setDclStreamNotice(text: string | null, error = false): void {
    state.dclStreamNotice = text ? { text, error } : null
  }

  // --- Widgets panel (LIV-158) ---

  setWidgets(widgets: HUDWidget[]): void {
    state.widgets = widgets
    if (widgets.length === 0 && state.activePanel === HUDPanelType.WIDGETS) state.activePanel = null
  }

  setWidgetsError(msg: string | null): void {
    state.widgetsError = msg
  }

  setWidgetBusy(busy: boolean): void {
    state.widgetBusy = busy
  }

  /** A text or date value was saved: clear its draft. */
  widgetSaved(elementId: string): void {
    const { [elementId]: _gone, ...rest } = state.widgetDrafts
    state.widgetDrafts = rest
    state.widgetsError = null
  }

  /** Open a screen's showings list (null shows "Loading…"), or fill it in. */
  setShowings(elementId: string, showings: HUDShowing[] | null): void {
    if (state.showingsFor !== elementId) state.showingsNote = null
    state.showingsFor = elementId
    state.showings = showings
  }

  showingsOpenFor(): string | null {
    return state.showingsFor
  }

  setShowingsNote(text: string | null, error = false): void {
    state.showingsNote = text ? { text, error } : null
  }

  /** A stream or off image was chosen: close the list. */
  streamChosen(): void {
    state.streamPicking = null
    state.offImagePicking = null
  }

  setPresetsError(msg: string | null): void {
    state.presetsError = msg
  }

  setPresetBusy(busy: boolean): void {
    state.presetBusy = busy
  }

  /** A create or rename went through, or a switch was made: close the draft / confirmation. */
  presetDone(): void {
    state.presetDraft = null
    state.presetConfirm = null
    state.presetsError = null
  }

  // --- The scene's library (Scene Library panel) + layout editing (called by the createVirvi flow) ---

  setMedia(list: HUDMediaItem[]): void {
    state.media = list
    state.mediaLoaded = true
    state.mediaFailed = false
  }

  setLayout(list: HUDLayoutItem[]): void {
    state.layout = list
    state.layoutLoaded = true
    state.layoutFailed = false
    if (state.confirmDelete && !list.some((el) => el.id === state.confirmDelete)) state.confirmDelete = null
    if (state.confirmClear && !list.some((el) => el.id === state.confirmClear && el.copies > 0)) state.confirmClear = null
    if (state.clicking && !list.some((el) => el.id === state.clicking!.elementId)) state.clicking = null
    if (state.framing && !list.some((el) => el.id === state.framing!.elementId)) state.framing = null
    if (state.pickingCopiesFor && !list.some((el) => el.id === state.pickingCopiesFor && el.copies > 0)) state.pickingCopiesFor = null
  }

  closePanel(): void {
    state.activePanel = null
    state.confirmDelete = null
    state.confirmClear = null
    state.clicking = null
    state.framing = null
    state.pickingCopiesFor = null
    onPanelChanged?.(null)
  }

  /** A frame was saved (LIV-129): close the editor; or it was refused: say why there. */
  frameSaved(error: string | null = null): void {
    if (error) state.frameError = error
    else {
      state.framing = null
      state.frameError = null
    }
  }

  /** A click action was saved (LIV-126): close the editor; or it was refused: say why there. */
  clickSaved(error: string | null = null): void {
    if (error) state.clickError = error
    else {
      state.clicking = null
      state.clickError = null
    }
  }

  /** A media / layout refresh failed: stop showing "Loading…" (the error goes to setEditMessage). */
  setLoadFailed(list: 'media' | 'layout'): void {
    if (list === 'media') {
      state.mediaLoaded = true
      state.mediaFailed = true
    } else {
      state.layoutLoaded = true
      state.layoutFailed = true
    }
  }

  /** Mirrors DclEditMode.state (the bar shows while active). */
  setEditMode(s: EditModeHUDState): void {
    state.editMode = s
  }

  setRenaming(r: { id: string; draft: string } | null): void {
    state.renaming = r
  }

  setUploadView(v: Partial<UploadViewState>): void {
    state.upload = { ...state.upload, ...v }
  }

  setMissingModels(n: number): void {
    state.missingModels = n
  }

  /** A one-line result for the Assets / Layout panels (null clears it). */
  setEditMessage(text: string | null, error = false, action?: { label: string; action: string }): void {
    state.editMessage = text === null ? null : { text, error, action }
  }

  setScenes(scenes: Scene[]): void {
    state.userScenes = scenes
  }

  setCurrentScene(sceneId: string, sceneName: string): void {
    state.currentSceneId = sceneId
    state.currentSceneName = sceneName
  }

  // --- HUDRenderer interface ---

  showPanel(panel: HUDPanelType, panelState: HUDPanelState): void {
    state.activePanel = panel
    state.panelStates.set(panel, panelState)
  }

  hidePanel(panel: HUDPanelType): void {
    if (state.activePanel === panel) {
      state.activePanel = null
    }
  }

  renderAssetGrid(assets: AssetThumbnail[]): void {
    state.assets = assets
  }

  showTransformGizmo(_entity: EntityHandle, _mode: 'move' | 'rotate' | 'scale'): void {
    // DCL doesn't support custom transform gizmos in screen-space UI
  }

  hideTransformGizmo(): void {}

  showNotification(notification: HUDNotification): void {
    state.notifications = [notification, ...state.notifications].slice(0, 50)
    setTimeout(() => {
      state.notifications = state.notifications.filter(n => n !== notification)
    }, 5000)
  }

  renderBudgetMeter(usage: BudgetUsage, limits: BudgetLimits): void {
    state.budgetUsage = usage
    state.budgetLimits = limits
  }

  showUpgradePrompt(feature: string, tier: string): void {
    state.upgradePrompt = { feature, tier }
  }

  renderWorldStatusGrid(worlds: WorldStatus[]): void {
    state.worlds = worlds
  }

  // --- Raffle tab (LIV-55) ---

  setRaffle(raffle: HUDRaffle | null): void {
    state.raffle = raffle
    state.raffleLoaded = true
  }

  setRaffleBusy(busy: boolean): void {
    state.raffleBusy = busy
  }

  raffleTabOpen(): boolean {
    return state.activePanel === HUDPanelType.RAFFLE
  }

  // --- Open Mic tab (LIV-288) ---

  setOpenMic(sessions: OpenMicSessionSummary[], consoleData: OpenMicConsoleSnapshot | null, clockOffsetMs: number): void {
    state.openMicSessions = sessions
    state.openMicConsole = consoleData
    state.openMicClockOffsetMs = clockOffsetMs
    state.openMicTickMs = Date.now()
    state.openMicLoaded = true
    if (consoleData) state.openMicCreating = false
    if (state.openMicCueTargetSlotId && !consoleData?.slots.some((s) => s.id === state.openMicCueTargetSlotId)) {
      state.openMicCueTargetSlotId = null
    }
  }

  setOpenMicBusy(busy: boolean): void {
    state.openMicBusy = busy
  }

  setOpenMicError(error: string | null): void {
    state.openMicError = error
  }

  tickOpenMic(nowMs: number): void {
    state.openMicTickMs = nowMs
  }

  openMicTabOpen(): boolean {
    return state.activePanel === HUDPanelType.OPEN_MIC
  }

  clearOpenMicChatDraft(): void {
    state.openMicChatDraft = ''
  }

  /** Draw an overlay (the raffle's, the BEAT card) inside this HUD's tree (one UI root). Adding one twice is a no-op. */
  addOverlay(component: () => ReactEcs.JSX.Element | null): void {
    if (!overlays.includes(component)) overlays.push(component)
  }

  supportsPanel(panel: HUDPanelType): boolean {
    return true
  }
}
