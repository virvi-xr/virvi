/**
 * The HUD's view model, free of Hyperfy nodes: what the edit bar, panels and alert stack show for the current
 * pairing, edit and scene state, plus the HUD's small pure helpers (alerts, typing, placement). view.ts draws it.
 */
import {
  checkClickEvent,
  describeClick,
  formatOpenMicCountdown,
  formatPairingCode,
  OPEN_MIC_CUES,
  type ClickEvent,
  type OpenMicConsoleSlot,
  type OpenMicConsoleSnapshot,
  type OpenMicControlMode,
  type OpenMicCountdown,
  type SerializedScene,
  type SerializedSceneElement,
  type Vec3,
} from '@virvixr/shared'
import type { MoveLock, TransformMode } from '@virvixr/core/transform/session'
import {
  ALERT_LOST,
  ALERT_NO_ACCESS,
  ALERT_RECONNECTED,
  alertCouldntSave,
  type EditState,
  type HudAlert,
} from '../edit/controller.js'
import type { PairingState } from '../pairing.js'
import type { RenderItem } from '../plan.js'
import { toVirviPosition, worldToLocal } from '../transform.js'
import type { ApiFailure, ApiResult, VirviTransform } from '../virvi-api.js'

export const alertLinked = (name: string) => `Linked to Virvi as ${name}`
export const ALERT_LINK_EXPIRED = 'Link expired. Pair again.'
export const ALERT_STREAM_LIVE = 'Stream is live'
export const ALERT_STREAM_OFFLINE = 'Stream went offline'
export const ALERT_PLACED = 'Added here. Decentraland needs a redeploy to show it.'
export const alertCouldntLoad = (reason: string) => `Couldn't load: ${reason}`
export const PLACE_LABEL = 'Place in front of me'
/** Shift is Hyperfy's run key, so L cycles the axis lock. */
export const KEY_HINT = 'L: axis lock · ` or Esc: use the HUD · click the world: aim'
/**
 * Hyperfy's chat opens on '/' and Enter ahead of any app, so links (every one has a '/') come in through chat instead:
 * a message starting with '/' is a command, kept off the chat log and handed to apps. Chat is a real text box, so
 * pasting works there.
 */
export const CHAT_COMMAND = 'virvi'
export const LINK_HINT = 'In chat, type /virvi and paste the link'
export const SEARCH_PLACEHOLDER = 'Search the catalog'

/** How far in front of the camera "Place in front of me" puts a model, in metres. */
export const PLACE_DISTANCE = 2
const MAX_ALERTS = 3
export const PAGE_SIZE = 8
/** VideoSourceType.SCHEDULED (LIV-87). */
const SCHEDULED = 6

export type Panel = 'layout' | 'streams' | 'assets' | 'open_mic' | null

// ── Open Mic stage crew panel (LIV-288) ─────────────────────────────────

export interface HudOpenMicSession {
  id: string
  title: string
  status: string
  startsAt: string
  endsAt: string
  queuedCount: number
  waitlistCount: number
}

const OPEN_MIC_STATUS_LABEL: Record<string, string> = {
  scheduled: 'Scheduled',
  soundcheck: 'Soundcheck',
  live: 'Live',
  ended: 'Ended',
  cancelled: 'Cancelled',
}

const OPEN_MIC_SLOT_LABEL: Record<string, string> = {
  queued: 'Queued',
  waitlist: 'Waitlist',
  on_deck: 'On Deck',
  live: 'LIVE',
  completed: 'Done',
  skipped: 'Skipped',
  cancelled: 'Cancelled',
}

const OPEN_MIC_INGEST_LABEL: Record<string, string> = {
  offline: 'OFF',
  testing: 'TEST',
  live: 'LIVE',
}

const COMPACT_CUE_LABEL: Record<string, string> = {
  audio_good: 'Audio OK',
  mic_hot: 'Mic Hot',
  audio_low: 'Audio Low',
  up_next: 'Up Next',
  two_min_left: '2m Left',
  wrap_up: 'Wrap Up',
}

export const HUD_OPEN_MIC_CUES = OPEN_MIC_CUES.map((c) => ({
  code: c.code,
  label: COMPACT_CUE_LABEL[c.code] ?? c.label,
  severity: c.severity,
}))

export const OPEN_MIC_CHAT_HINT = 'In chat, type /virvi <message> to message backstage'

/** Picks the best Open Mic session to display: live -> soundcheck -> scheduled -> first. */
export function pickOpenMicSession(sessions: readonly HudOpenMicSession[]): HudOpenMicSession | null {
  if (!sessions.length) return null
  return (
    sessions.find((s) => s.status === 'live') ??
    sessions.find((s) => s.status === 'soundcheck') ??
    sessions.find((s) => s.status === 'scheduled') ??
    sessions[0] ??
    null
  )
}

/** Moves a slot one position up (-1) or down (+1) in the active lineup queue. */
export function moveOpenMicSlot(slots: readonly OpenMicConsoleSlot[], slotId: string, delta: -1 | 1): string[] | null {
  const movable = slots.filter((s) => s.status === 'on_deck' || s.status === 'queued' || s.status === 'waitlist')
  const idx = movable.findIndex((s) => s.id === slotId)
  if (idx < 0) return null
  const next = idx + delta
  if (next < 0 || next >= movable.length) return null
  const ids = movable.map((s) => s.id)
  const tmp = ids[idx]
  ids[idx] = ids[next]
  ids[next] = tmp
  return ids
}
export type AssetTab = 'library' | 'catalog' | 'link'
export type Axis = 'x' | 'y' | 'z'
export type TypingTarget = Axis | 'search'

/** A stream as GET /api/scenes/:id/streams lists it (never the stream key). */
export interface HudStream { id: string; name: string; hlsPlaylistUrl: string; live: boolean; mine: boolean }

/** "Main Stage (live)", "Editor Cam (offline, yours)": as the dashboard and the Decentraland HUD say it. */
export const streamOptionLabel = (s: HudStream) => `${s.name} (${s.live ? 'live' : 'offline'}${s.mine ? ', yours' : ''})`

/** What a screen's live source is: one of the scene's streams, a link pasted elsewhere, or nothing. */
export function streamSourceLabel(liveSrc: string, streams: HudStream[] | null): string {
  if (!liveSrc) return 'No stream'
  const s = (streams ?? []).find((x) => x.hlsPlaylistUrl === liveSrc)
  return s ? streamOptionLabel(s) : 'Custom link'
}

/** An image from the scene library that can be a screen's off image (LIV-54). */
export interface HudImage { id: string; name: string; url: string }

/** Image types a screen can show (as the Decentraland HUD offers). */
const OFF_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

/** The scene library's ready images, for the off image list. */
export function offImageChoices(entries: ReadonlyArray<{ id: string; kind: string; name: string; url: string; status: string; contentType?: unknown }>): HudImage[] {
  return entries
    .filter((a) => a.status === 'ready' && !!a.url && a.kind === 'media' && typeof a.contentType === 'string' && OFF_IMAGE_TYPES.has(a.contentType))
    .map((a) => ({ id: a.id, name: a.name, url: a.url }))
}

/** "Off image: Poster", by its library name as the dashboard and the Decentraland HUD show it. */
export function offImageLabel(src: string, images: HudImage[] | null): string {
  if (!src) return 'No off image'
  const img = (images ?? []).find((i) => i.url === src)
  return `Off image: ${img ? img.name : 'from a link'}`
}

export const IMAGES_LOADING = 'Loading images…'
export const NO_IMAGES = 'No images in the scene library yet: add one from Images & Video on virvi.io'

/** A screen's showing as the Streams panel uses it (LIV-87): its shows on now or coming up, start in UTC ms. */
export interface HudShowing {
  id: string
  title: string
  enabled: boolean
  upcoming: Array<{ startsAt: number; lengthSeconds: number }>
}
export type ShowControl = 'delay' | 'end' | 'play-now'
/** "Delay 5 min" moves the next show this far; pressing again adds more (Virvi caps it at 3 hours). */
export const DELAY_STEP_MINUTES = 5
export const SHOWINGS_LOADING = 'Loading showings…'
export const NO_SHOWINGS = 'No showings yet: add them on virvi.io'

/** How long until something, rounded up: "23 min", "1 h 05 min", "2 days". Relative: the sandbox can't format a clock. */
export function timeLeft(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / 60_000))
  if (min < 60) return `${min} min`
  if (min < 1440) return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`
  const d = Math.floor(min / 1440)
  return `${d} ${d === 1 ? 'day' : 'days'}`
}

/** One showing's line and which controls apply: End while a show is on, Play now between shows, Delay with one coming up. */
export function showingRow(s: HudShowing, now: number): { id: string; title: string; status: string; canEnd: boolean; canPlay: boolean; canDelay: boolean } {
  const title = s.title || 'Untitled showing'
  if (!s.enabled) return { id: s.id, title, status: 'Paused on virvi.io', canEnd: false, canPlay: false, canDelay: false }
  const on = s.upcoming.find((u) => u.startsAt <= now && now < u.startsAt + u.lengthSeconds * 1000)
  const next = s.upcoming.find((u) => u.startsAt > now)
  const status = on
    ? `On now, ${timeLeft(on.startsAt + on.lengthSeconds * 1000 - now)} left`
    : next
      ? `Next in ${timeLeft(next.startsAt - now)}`
      : 'Nothing coming up'
  return { id: s.id, title, status, canEnd: !!on, canPlay: !on, canDelay: !!next }
}

export function showControlAlert(control: ShowControl, title: string): HudAlert {
  const name = title || 'Untitled showing'
  const text =
    control === 'delay' ? `${name}: the next show starts ${DELAY_STEP_MINUTES} min later` : control === 'end' ? `${name}: ended` : `${name}: playing now for everyone`
  return { kind: 'info', text }
}

// ── click actions (LIV-126) ─────────────────────────────────────────────

/** ClickEventType's values: the bundle's slice of @virvixr/shared carries no enums. */
const ClickEventType = { EXTERNAL: 1, SOUND: 2, MOVE: 4, TELEPORT: 5 } as const

/** What a click does, as the HUD edits it. Teleport goes to a Decentraland parcel: shown and kept, not set here. */
export type ClickKind = 'none' | 'link' | 'sound' | 'move' | 'teleport'
export interface ClickDraft {
  kind: ClickKind
  url: string
  sound: string
  /** Where Move sends the visitor, in Virvi coordinates; null until set. */
  position: Vec3 | null
  teleportTo: string
  /** Kept as the dashboard set them: the HUD has no text box for hover text. */
  hoverText: string
  showFeedback: boolean
}
/** The kinds the Hyperfy HUD offers (Teleport only means something in Decentraland). */
export const CLICK_KINDS: Array<[Exclude<ClickKind, 'teleport'>, string]> = [
  ['none', 'Nothing'],
  ['link', 'Link'],
  ['sound', 'Sound'],
  ['move', 'Move'],
]
export const CLICK_LINK_HINT = 'In chat, type /virvi and paste the link'
export const CLICK_SOUND_HINT = 'In chat, type /virvi and paste the sound file link (https://…mp3)'
export const CLICK_MOVE_HINT = 'Stand where visitors should go, then press Use my spot'
export const CLICK_TELEPORT_NOTE = 'Teleports to a Decentraland parcel. Change it on virvi.io, or pick another action here.'
export const alertClickSaved = (name: string, c: ClickEvent | null) => ({ kind: 'info' as const, text: `${name}: on click, ${describeClick(c).replace(/^./, (x) => x.toLowerCase())}` })

/** Where the player stands, in Virvi coordinates: Move's destination for "Use my spot". */
export function standingSpot(position: { x: number; y: number; z: number }, rootInverse: { elements: ArrayLike<number> }): Vec3 {
  return toVirviPosition(worldToLocal(position, rootInverse))
}

/** The edit for an element's current click action. */
export function clickDraftOf(raw: unknown): ClickDraft {
  const c = checkClickEvent(raw ?? null)
  const v = c.ok ? c.value : null
  const base: ClickDraft = { kind: 'none', url: '', sound: '', position: null, teleportTo: '', hoverText: v?.hoverText ?? '', showFeedback: v?.showFeedback ?? false }
  switch (v?.type) {
    case ClickEventType.EXTERNAL: return { ...base, kind: 'link', url: v.externalLink ?? '' }
    case ClickEventType.SOUND: return { ...base, kind: 'sound', sound: v.sound ?? '' }
    case ClickEventType.MOVE: return { ...base, kind: 'move', position: v.moveTo?.position ?? null }
    case ClickEventType.TELEPORT: return { ...base, kind: 'teleport', teleportTo: v.teleportTo ?? '' }
    default: return base
  }
}

/** The click action to save, checked as the server checks it. Moving keeps no camera target: Hyperfy has none. */
export function clickFromDraft(d: ClickDraft): { ok: true; value: ClickEvent | null } | { ok: false; error: string } {
  const base = { hoverText: d.hoverText, showFeedback: d.showFeedback }
  switch (d.kind) {
    case 'none': return { ok: true, value: null }
    case 'link': return checkClickEvent({ type: ClickEventType.EXTERNAL, externalLink: d.url, ...base })
    case 'sound': return checkClickEvent({ type: ClickEventType.SOUND, sound: d.sound, ...base })
    case 'move': return checkClickEvent({ type: ClickEventType.MOVE, moveTo: d.position ? { position: d.position } : undefined, ...base })
    case 'teleport': return checkClickEvent({ type: ClickEventType.TELEPORT, teleportTo: d.teleportTo, ...base })
  }
}

const r2 = (n: number) => String(Math.round(n * 100) / 100)

/** The editor's detail line: what the chosen kind will do, or how to fill it in. */
export function clickDetail(d: ClickDraft): string {
  switch (d.kind) {
    case 'none': return 'Clicking does nothing'
    case 'link': return d.url ? `Opens ${d.url}` : CLICK_LINK_HINT
    case 'sound': return d.sound ? `Plays ${d.sound.split(/[?#]/)[0].split('/').pop() || 'the sound'}` : CLICK_SOUND_HINT
    case 'move': return d.position ? `Moves the visitor to ${r2(d.position.x)}, ${r2(d.position.y)}, ${r2(d.position.z)}` : CLICK_MOVE_HINT
    case 'teleport': return CLICK_TELEPORT_NOTE
  }
}

/** A `/virvi <link>` while a click editor is open fills it in: the sound for Sound, otherwise the link. */
export function clickDraftWithLink(d: ClickDraft, url: string): ClickDraft {
  return d.kind === 'sound' ? { ...d, sound: url } : { ...d, kind: 'link', url }
}

export const STREAMS_LOADING = 'Loading streams…'
export const COMMUNITY_LOADING = 'Loading community streams…'
export const NO_COMMUNITY = 'No community streams this scene can show: browse them on the Streaming page at virvi.io'

/** A community stream the scene may show (LIV-163). */
export interface HudCommunityStream { id: string; name: string; live: boolean }

/** A screen's fallback list, from the snapshot. */
export const fallbacksOf = (v: Record<string, unknown>): string[] =>
  Array.isArray(v.fallbackStreams) ? v.fallbackStreams.filter((x): x is string => typeof x === 'string') : []

/** "When off: Late Show, Morning Show"; streams no longer offered (withdrawn, or above the scene's rating) are left out. */
export function fallbackLabel(ids: string[], community: HudCommunityStream[] | null): string {
  const names = ids.map((id) => community?.find((c) => c.id === id)?.name).filter((n): n is string => !!n)
  if (names.length) return `When off: ${names.join(', ')}`
  return ids.length ? `When off: ${ids.length === 1 ? '1 stream' : `${ids.length} streams`}` : 'When off: no community streams'
}

/** "Community: Late Show" when the server swapped a community stream in (LIV-163), else null. */
export function communitySourceLabel(v: Record<string, unknown>): string | null {
  const s = v.streamSource as { kind?: unknown; name?: unknown } | undefined
  return s && s.kind === 'community' && typeof s.name === 'string' ? `Community: ${s.name}` : null
}

/** The fallback list after an edit: add an id at the end, remove one, or move one up or down. */
export function editFallbacks(ids: string[], op: { add?: string; remove?: string; up?: string; down?: string }): string[] {
  if (op.add) return ids.includes(op.add) ? ids : [...ids, op.add]
  if (op.remove) return ids.filter((x) => x !== op.remove)
  const id = op.up ?? op.down
  const i = id ? ids.indexOf(id) : -1
  const j = op.up ? i - 1 : i + 1
  if (i < 0 || j < 0 || j >= ids.length) return ids
  const next = [...ids]
  ;[next[i], next[j]] = [next[j], next[i]]
  return next
}
export const NO_STREAMS = 'No streams yet: set one up on the Streaming page at virvi.io'

export interface AssetEntry {
  id: string
  name: string
  /** The model or audio file to place. */
  src: string
  source: AssetTab
  kind?: 'model' | 'audio'
}

/** The HUD's own state (what panel is open, what was loaded or typed). */
export interface HudUi {
  /** Edit mode is on: clicks select. */
  editing: boolean
  panel: Panel
  tab: AssetTab
  /** null while loading (or not loaded yet). */
  library: AssetEntry[] | null
  catalog: AssetEntry[] | null
  query: string
  linkUrl: string
  /** The chosen asset's id. */
  chosen: string | null
  presets: Array<{ id: string; name: string }> | null
  /** The scene's streams for the Streams panel; null while loading (or not loaded yet). */
  streamList: HudStream[] | null
  /** The screen whose stream list is open. */
  streamPicking: string | null
  /** The scene library's images for off images; null while loading (or not loaded yet). */
  imageList: HudImage[] | null
  /** The screen whose off image list is open. */
  imagePicking: string | null
  /** LIV-163: the community streams the scene may show (null while loading), and the screen whose fallback list is open. */
  communityList: HudCommunityStream[] | null
  fallbackFor: string | null
  /** The Schedule-mode screen whose showings are open, and its showings (null while loading). */
  showingsFor: string | null
  showingList: HudShowing[] | null
  /** The object whose "remove every copy" is waiting to be confirmed (LIV-12). */
  clearing: string | null
  /** The object whose click action is being edited (LIV-126), and the edit; null when none is open. */
  clickFor: string | null
  clickDraft: ClickDraft | null
  /** Why the last save of the click action was refused, in the server's words. */
  clickError: string | null
  typing: { target: TypingTarget; text: string } | null
  /** A link request is on its way (hosted worlds ask their server half). */
  linking: boolean
  /** A placement is on its way. */
  placing: boolean
  /** Open Mic panel state (LIV-288): null until loaded. */
  openMicSessions: HudOpenMicSession[] | null
  openMicConsole: OpenMicConsoleSnapshot | null
  openMicClockOffsetMs: number
  openMicCueTargetSlotId: string | null
  openMicBusy: boolean
}

export const initialUi = (): HudUi => ({
  editing: false,
  panel: null,
  tab: 'library',
  library: null,
  catalog: null,
  query: '',
  linkUrl: '',
  chosen: null,
  presets: null,
  streamList: null,
  streamPicking: null,
  imageList: null,
  imagePicking: null,
  communityList: null,
  fallbackFor: null,
  showingsFor: null,
  showingList: null,
  clearing: null,
  clickFor: null,
  clickDraft: null,
  clickError: null,
  typing: null,
  linking: false,
  placing: false,
  openMicSessions: null,
  openMicConsole: null,
  openMicClockOffsetMs: 0,
  openMicCueTargetSlotId: null,
  openMicBusy: false,
})

export interface HudState {
  pairing: PairingState
  edit: EditState
  plan: RenderItem[]
  scene: SerializedScene | null
  alerts: HudAlert[]
  ui?: Partial<HudUi>
  /** Date.now() for the showings' "on now" and "next in" lines. */
  now?: number
}

export interface HudViewModel {
  link: {
    status: PairingState['status']
    label: string
    /** XXX-XXX while waiting. */
    code?: string
    approveUrl?: string
    qrUrl?: string
    canLink: boolean
  }
  linked: boolean
  /** The edit bar; null until linked (kept while editing if the link lapses). */
  bar: null | {
    editing: boolean
    mode: TransformMode
    lock: MoveLock
    lockLabel: string
    snap: boolean
    dirty: boolean
    saving: boolean
    /** Unsaved changes blocked a selection or Done: Save or Revert. */
    prompt: boolean
    selectedName: string | null
    /** True when the selected object is a model or image and can be duplicated. */
    canDuplicate: boolean
    values: Array<{ axis: Axis; text: string; typing: boolean }> | null
    /** On-screen keys while typing an axis value (there's no text input): each types like the key `prop`/`char`. */
    keypad: KeypadKey[] | null
    hint: string
  }
  panel: Panel
  layout: {
    items: Array<{
      elementId: string
      kind: 'video' | 'image' | 'model' | 'audio'
      name: string
      enabled: boolean
      /** How many copies (instances) it has in the scene. */
      copies: number
      /** The confirmation to show while it is being cleared, else null. */
      clearPrompt: string | null
      /** "Opens tickets.example"; null for sounds, which can't be clicked. */
      click: string | null
      clickOpen: boolean
    }>
    /** The open click editor (LIV-126), under its object's row. */
    clickEditor: {
      elementId: string
      kinds: Array<{ kind: Exclude<ClickKind, 'teleport'>; label: string; on: boolean }>
      detail: string
      /** Move: offer "Use my spot". */
      canUseSpot: boolean
      canSave: boolean
      error: string | null
    } | null
    presets: Array<{ id: string; name: string; active: boolean }>
  }
  streams: Array<{
    elementId: string
    name: string
    enableLiveStream: boolean
    isLive: boolean
    source: string
    picking: boolean
    /** "Off image: Poster" or "No off image". */
    offImage: string
    imagePicking: boolean
    /** In Schedule mode: has a Showings list (LIV-87). */
    scheduled: boolean
    showingsOpen: boolean
    /** LIV-163: "When off: Late Show" and whether its fallback list is open. */
    fallbacks: string
    fallbackOpen: boolean
  }>
  /** The open fallback list's streams in order, and what can be added; or a note while loading. */
  fallbackRows: Array<{ id: string; label: string }>
  fallbackAdd: Array<{ id: string; label: string }>
  fallbackNote: string | null
  /** The open screen's showings, each with its line and controls. */
  showingRows: Array<ReturnType<typeof showingRow>>
  /** Shown in place of the rows: still loading, or none. */
  showingsNote: string | null
  /** The streams to choose from for the screen being picked for; `current` is the one it plays. */
  streamOptions: Array<{ id: string; label: string; current: boolean }>
  /** Shown in place of the options: still loading, or none set up. */
  streamsNote: string | null
  /** The off images to choose from for the screen being picked for, None ('') first; `current` is the one it shows. */
  imageOptions: Array<{ id: string; label: string; current: boolean }>
  /** Shown above the options: still loading, or no images in the library. */
  imagesNote: string | null
  assets: {
    tabs: AssetTab[]
    tab: AssetTab
    entries: Array<AssetEntry & { chosen: boolean }>
    loading: boolean
    query: string
    /** The search field: what is being typed (with a cursor), else the query or a placeholder. */
    searchText: string
    linkUrl: string
    /** The Link tab: the link, or how to send one from chat. */
    linkText: string
    typing: TypingTarget | null
    canPlace: boolean
    placeLabel: string
  }
  openMic: {
    loading: boolean
    busy: boolean
    sessionCount: number
    sessionIndex: number
    session: {
      id: string
      seriesId: string
      title: string
      status: string
      statusLabel: string
      controlMode: OpenMicControlMode
      controlModeLabel: string
    } | null
    live: { slotId: string; stageName: string; setTitle: string | null; countdown: OpenMicCountdown } | null
    lineup: Array<{
      id: string
      position: number
      stageName: string
      requestedMinutes: number
      status: string
      statusLabel: string
      ingestLabel: string
      soundcheckPassed: boolean
      isTarget: boolean
      canUp: boolean
      canDown: boolean
    }>
    cueTargetSlotId: string | null
    cueTargetLabel: string
    cues: Array<{ code: string; label: string; severity: string }>
    messages: Array<{ id: string; senderName: string; body: string; isCue: boolean }>
    chatHint: string
  }
  alerts: HudAlert[]
}

const KINDS: Array<
  [
    keyof SerializedScene & ('videos' | 'images' | 'models' | 'sounds'),
    'video' | 'image' | 'model' | 'audio',
    string,
  ]
> = [
  ['videos', 'video', 'Screen'],
  ['images', 'image', 'Image'],
  ['models', 'model', 'Model'],
  ['sounds', 'audio', 'Sound'],
]
/** One on-screen key of the exact-value panel: pressing it is the same as the keyboard key `prop` with text `char`. */
export interface KeypadKey {
  label: string
  prop: string
  char: string
}
const digit = (d: string): KeypadKey => ({ label: d, prop: `digit${d}`, char: d })
/** Rows of three: 7 8 9 / 4 5 6 / 1 2 3 / - 0 . / ⌫ Enter Esc. */
export const KEYPAD: KeypadKey[] = [
  ...['7', '8', '9', '4', '5', '6', '1', '2', '3'].map(digit),
  { label: '-', prop: 'minus', char: '-' },
  digit('0'),
  { label: '.', prop: 'period', char: '.' },
  { label: '⌫', prop: 'backspace', char: 'Backspace' },
  { label: 'Enter', prop: 'enter', char: 'Enter' },
  { label: 'Esc', prop: 'escape', char: 'Escape' },
]
const LOCK_LABEL: Record<MoveLock, string> = { free: 'Free', x: 'X', y: 'Y', z: 'Z' }
const AXES: Axis[] = ['x', 'y', 'z']

const nameOf = (el: SerializedSceneElement, fallback: string) =>
  typeof el.name === 'string' && el.name.trim() ? el.name : fallback
/** A model link the HUD will place: an http(s) URL. */
export const isModelUrl = (s: string) => /^https?:\/\/\S+$/i.test(s.trim())

function linkCard(p: PairingState, linking: boolean): HudViewModel['link'] {
  switch (p.status) {
    case 'idle':
      return { status: p.status, label: linking ? 'Linking…' : 'Link to Virvi', canLink: !linking }
    case 'waiting':
      return {
        status: p.status,
        label: 'Approve this code on virvi.io',
        code: formatPairingCode(p.code),
        approveUrl: p.approveUrl,
        qrUrl: p.qrUrl,
        canLink: false,
      }
    case 'linked':
      return { status: p.status, label: alertLinked(p.displayName), canLink: false }
    case 'expired':
      return { status: p.status, label: ALERT_LINK_EXPIRED, canLink: !linking }
    case 'lost':
      return { status: p.status, label: ALERT_LOST, canLink: false }
    case 'error':
      return { status: p.status, label: "This app's Virvi world key isn't valid", canLink: false }
  }
}

export function hudModel(state: HudState): HudViewModel {
  const ui = { ...initialUi(), ...state.ui }
  const linked = state.pairing.status === 'linked'
  const e = state.edit
  const typingAxis = ui.typing && AXES.includes(ui.typing.target as Axis) ? ui.typing : null
  const values =
    e.selectedKey && e.values
      ? AXES.map((axis) =>
          typingAxis?.target === axis
            ? { axis, text: `${typingAxis.text}_`, typing: true }
            : { axis, text: e.values![axis].toFixed(2), typing: false },
        )
      : null
  const scene = state.scene
  const activePreset = typeof scene?.sk === 'string' ? scene.sk : null

  const items: HudViewModel['layout']['items'] = []
  for (const [list, kind, fallback] of KINDS) {
    for (const el of scene?.[list] ?? []) {
      if (typeof el.sk !== 'string') continue
      const name = nameOf(el, fallback)
      const copies = Array.isArray(el.instances) ? el.instances.length : 0
      items.push({
        elementId: el.sk,
        kind,
        name,
        enabled: el.enabled !== false,
        copies,
        clearPrompt: ui.clearing === el.sk && copies > 0 ? clearCopiesPrompt({ name, copies }) : null,
        click: kind === 'audio' ? null : `On click: ${describeClick(checkedClick(el.clickEvent))}`,
        clickOpen: ui.clickFor === el.sk,
      })
    }
  }
  const presets = (
    ui.presets ??
    (activePreset
      ? [{ id: activePreset, name: typeof scene?.name === 'string' ? scene.name : 'Preset' }]
      : [])
  ).map((p) => ({
    ...p,
    active: p.id === activePreset,
  }))
  const streams = (scene?.videos ?? [])
    .filter((v) => typeof v.sk === 'string')
    .map((v) => ({
      elementId: v.sk as string,
      name: nameOf(v, 'Screen'),
      enableLiveStream: !!v.enableLiveStream,
      isLive: !!v.isLive,
      // A screen playing a community stream (LIV-163) says so, rather than "Custom link"
      source: communitySourceLabel(v) ?? streamSourceLabel(liveSrcOf(v), ui.streamList),
      picking: ui.streamPicking === v.sk,
      offImage: offImageLabel(offImageOf(v), ui.imageList),
      imagePicking: ui.imagePicking === v.sk,
      scheduled: v.offType === SCHEDULED,
      showingsOpen: v.offType === SCHEDULED && ui.showingsFor === v.sk,
      fallbacks: fallbackLabel(fallbacksOf(v), ui.communityList),
      fallbackOpen: ui.fallbackFor === v.sk,
    }))
  const fbVideo = (scene?.videos ?? []).find((v) => typeof v.sk === 'string' && v.sk === ui.fallbackFor)
  const fbIds = fbVideo ? fallbacksOf(fbVideo) : []
  const fallbackRows = fbVideo ? fbIds.map((id, i) => {
    const c = (ui.communityList ?? []).find((x) => x.id === id)
    return { id, label: `${i + 1}. ${c ? `${c.name}${c.live ? ' (live)' : ''}` : 'Not shown here'}` }
  }) : []
  const fallbackAdd = fbVideo ? (ui.communityList ?? []).filter((c) => !fbIds.includes(c.id)).slice(0, 6).map((c) => ({ id: c.id, label: `+ ${c.name}${c.live ? ' (live)' : ''}` })) : []
  const fallbackNote = !fbVideo ? null : ui.communityList === null ? COMMUNITY_LOADING : ui.communityList.length === 0 && !fbIds.length ? NO_COMMUNITY : null
  const showingsOpen = streams.some((s) => s.showingsOpen)
  const showingRows = showingsOpen ? (ui.showingList ?? []).map((sh) => showingRow(sh, state.now ?? 0)) : []
  const showingsNote = !showingsOpen ? null : ui.showingList === null ? SHOWINGS_LOADING : ui.showingList.length === 0 ? NO_SHOWINGS : null
  const picked = streams.find((s) => s.picking)
  const pickedSrc = picked ? liveSrcOf((scene?.videos ?? []).find((v) => v.sk === picked.elementId) ?? {}) : ''
  const streamOptions = picked
    ? (ui.streamList ?? []).map((s) => ({ id: s.id, label: streamOptionLabel(s), current: s.hlsPlaylistUrl === pickedSrc }))
    : []
  const imagePicked = (scene?.videos ?? []).find((v) => typeof v.sk === 'string' && v.sk === ui.imagePicking)
  const imageSrc = imagePicked ? offImageOf(imagePicked) : ''
  const imageOptions = imagePicked
    ? [{ id: '', label: 'None', current: !imageSrc }, ...(ui.imageList ?? []).map((i) => ({ id: i.id, label: i.name, current: i.url === imageSrc }))]
    : []
  const imagesNote = !imagePicked ? null : ui.imageList === null ? IMAGES_LOADING : ui.imageList.length === 0 ? NO_IMAGES : null
  const streamsNote = !picked ? null : ui.streamList === null ? STREAMS_LOADING : ui.streamList.length === 0 ? NO_STREAMS : null

  const list = ui.tab === 'library' ? ui.library : ui.tab === 'catalog' ? ui.catalog : []
  const entries = (list ?? [])
    .slice(0, PAGE_SIZE)
    .map((a) => ({ ...a, chosen: a.id === ui.chosen }))
  const chosen = ui.tab === 'link' ? isModelUrl(ui.linkUrl) : entries.some((a) => a.chosen)

  const omConsole = ui.openMicConsole
  const omSessions = ui.openMicSessions
  const omLiveSlot = omConsole?.slots.find((s) => s.status === 'live') ?? null
  const omCountdown = omLiveSlot
    ? formatOpenMicCountdown(omLiveSlot.liveEndsAt, omLiveSlot.pausedRemainingSeconds, (state.now ?? Date.now()) + ui.openMicClockOffsetMs)
    : null
  const omMovable = (omConsole?.slots ?? []).filter(
    (s) => s.status === 'on_deck' || s.status === 'queued' || s.status === 'waitlist',
  )
  const omTargetSlot = omConsole?.slots.find((s) => s.id === ui.openMicCueTargetSlotId) ?? null
  const omSessionIdx = omConsole && omSessions ? omSessions.findIndex((s) => s.id === omConsole.session.id) : -1

  const selectedPlanItem = e.selectedKey ? state.plan.find((p) => p.key === e.selectedKey) : undefined
  const canDuplicate = selectedPlanItem?.kind === 'model' || selectedPlanItem?.kind === 'image' || selectedPlanItem?.kind === 'audio'

  return {
    link: linkCard(state.pairing, ui.linking),
    linked,
    // While editing the bar stays even if the link lapses, so a draft survives re-linking.
    bar:
      linked || ui.editing
        ? {
            editing: ui.editing,
            mode: e.mode,
            lock: e.lock,
            lockLabel: LOCK_LABEL[e.lock],
            snap: e.snap,
            dirty: e.dirty,
            saving: e.saving,
            prompt: e.prompt,
            selectedName: e.selectedName,
            canDuplicate,
            values,
            keypad: values && typingAxis ? KEYPAD : null,
            hint: KEY_HINT,
          }
        : null,
    panel: linked ? ui.panel : null,
    layout: { items, presets, clickEditor: clickEditorOf(ui) },
    streams,
    streamOptions,
    streamsNote,
    fallbackRows,
    fallbackAdd,
    fallbackNote,
    imageOptions,
    imagesNote,
    showingRows,
    showingsNote,
    assets: {
      tabs: ['library', 'catalog', 'link'],
      tab: ui.tab,
      entries,
      loading: ui.tab !== 'link' && list === null,
      query: ui.query,
      searchText:
        ui.typing?.target === 'search' ? `${ui.typing.text}_` : ui.query || SEARCH_PLACEHOLDER,
      linkUrl: ui.linkUrl,
      linkText: ui.linkUrl || LINK_HINT,
      typing: ui.typing && !typingAxis ? ui.typing.target : null,
      canPlace: chosen && !!activePreset && !ui.placing,
      placeLabel: PLACE_LABEL,
    },
    openMic: {
      loading: omSessions === null,
      busy: ui.openMicBusy,
      sessionCount: omSessions?.length ?? 0,
      sessionIndex: omSessionIdx,
      session: omConsole
        ? {
            id: omConsole.session.id,
            seriesId: omConsole.session.seriesId,
            title: omConsole.session.title,
            status: omConsole.session.status,
            statusLabel: OPEN_MIC_STATUS_LABEL[omConsole.session.status] ?? omConsole.session.status,
            controlMode: omConsole.session.controlMode === 'self_service' ? 'self_service' : 'host_marshalled',
            controlModeLabel: omConsole.session.controlMode === 'self_service' ? 'Self-Service' : 'Host Mode',
          }
        : null,
      live:
        omLiveSlot && omCountdown
          ? {
              slotId: omLiveSlot.id,
              stageName: omLiveSlot.stageName,
              setTitle: omLiveSlot.setTitle,
              countdown: omCountdown,
            }
          : null,
      lineup: omMovable.map((slot, idx) => ({
        id: slot.id,
        position: slot.position,
        stageName: slot.stageName,
        requestedMinutes: slot.requestedMinutes,
        status: slot.status,
        statusLabel: OPEN_MIC_SLOT_LABEL[slot.status] ?? slot.status,
        ingestLabel: OPEN_MIC_INGEST_LABEL[slot.ingestStatus] ?? slot.ingestStatus,
        soundcheckPassed: slot.soundcheckPassed,
        isTarget: ui.openMicCueTargetSlotId === slot.id,
        canUp: idx > 0,
        canDown: idx < omMovable.length - 1,
      })),
      cueTargetSlotId: omTargetSlot?.id ?? null,
      cueTargetLabel: omTargetSlot ? omTargetSlot.stageName : 'All Greenroom',
      cues: HUD_OPEN_MIC_CUES,
      messages: (omConsole?.messages ?? []).slice(-4).map((m) => ({
        id: m.id,
        senderName: m.senderName,
        body: m.body,
        isCue: m.kind === 'cue',
      })),
      chatHint: OPEN_MIC_CHAT_HINT,
    },
    alerts: state.alerts.slice(-MAX_ALERTS),
  }
}

const unnamed = (name: string) => name || 'Unnamed'

/** The confirmation for "remove every copy, keep the object" (as the dashboard and the Decentraland HUD ask it). */
export function clearCopiesPrompt(item: { name: string; copies: number }): string {
  const what = item.copies === 1 ? 'the only copy' : `all ${item.copies} copies`
  return `Remove ${what} of ${unnamed(item.name)}? The object stays. This can't be undone.`
}

/** What clearing did: how many copies went. */
export function clearedAlert(name: string, deleted: number): HudAlert {
  if (deleted === 0) return { kind: 'info', text: `${unnamed(name)} had no copies left` }
  return { kind: 'info', text: `Removed ${deleted} ${deleted === 1 ? 'copy' : 'copies'} of ${unnamed(name)}` }
}

export function duplicatedAlert(name: string): HudAlert {
  return { kind: 'info', text: `Duplicated ${unnamed(name)}` }
}

const liveSrcOf = (v: Record<string, unknown>) => (typeof v.liveSrc === 'string' ? v.liveSrc.trim() : '')
const offImageOf = (v: Record<string, unknown>) => (typeof v.offImageSrc === 'string' ? v.offImageSrc.trim() : '')

/** "Stream is live" / "Stream went offline" for each screen whose isLive changed between two snapshots. */
export function alertsFromSnapshot(
  prev: SerializedScene | null,
  next: SerializedScene | null,
): HudAlert[] {
  if (!prev || !next) return []
  const before = new Map((prev.videos ?? []).map((v) => [v.sk, !!v.isLive]))
  const out: HudAlert[] = []
  for (const v of next.videos ?? []) {
    const was = before.get(v.sk)
    if (was === undefined || was === !!v.isLive) continue
    out.push({ kind: 'info', text: v.isLive ? ALERT_STREAM_LIVE : ALERT_STREAM_OFFLINE })
  }
  return out
}

/** The alert for a change of link state, or null. */
export function pairingAlert(prev: PairingState, next: PairingState): HudAlert | null {
  if (prev.status === next.status) return null
  switch (next.status) {
    case 'linked':
      return prev.status === 'lost'
        ? { kind: 'info', text: ALERT_RECONNECTED }
        : { kind: 'info', text: alertLinked(next.displayName) }
    case 'expired':
      return { kind: 'error', text: ALERT_LINK_EXPIRED }
    case 'lost':
      return { kind: 'error', text: ALERT_LOST }
    default:
      return null
  }
}

/** The alert for a failed HUD request. 'auth' has none: the link state shows "Link expired". */
function checkedClick(raw: unknown): ClickEvent | null {
  const c = checkClickEvent(raw ?? null)
  return c.ok ? c.value : null
}

function clickEditorOf(ui: HudUi): HudViewModel['layout']['clickEditor'] {
  const d = ui.clickDraft
  if (!ui.clickFor || !d) return null
  return {
    elementId: ui.clickFor,
    kinds: CLICK_KINDS.map(([kind, label]) => ({ kind, label, on: d.kind === kind })),
    detail: clickDetail(d),
    canUseSpot: d.kind === 'move',
    canSave: clickFromDraft(d).ok,
    error: ui.clickError,
  }
}

export function failureAlert(reason: ApiFailure): HudAlert | null {
  switch (reason) {
    case 'auth':
      return null
    case 'no_access':
      return { kind: 'error', text: ALERT_NO_ACCESS }
    case 'lost':
      return { kind: 'error', text: ALERT_LOST }
    default:
      return { kind: 'error', text: alertCouldntSave(reason) }
  }
}

/** The alert for a failed library or catalog load. 'auth' has none: the link state shows "Link expired". */
export function loadFailureAlert(reason: ApiFailure): HudAlert | null {
  if (reason === 'auth' || reason === 'no_access' || reason === 'lost') return failureAlert(reason)
  return { kind: 'error', text: alertCouldntLoad(reason) }
}

/**
 * One key while typing into a HUD field (Hyperfy has no text input; `app.control()` gives the key and its text).
 * Numbers take digits, '-' and '.'; text takes any printable character. Enter commits, Escape cancels.
 */
export function typeKey(
  text: string,
  prop: string,
  char: string,
  kind: 'number' | 'text',
): { text: string; action: 'none' | 'commit' | 'cancel' } {
  if (prop === 'enter') return { text, action: 'commit' }
  if (prop === 'escape') return { text, action: 'cancel' }
  if (prop === 'backspace') return { text: text.slice(0, -1), action: 'none' }
  if (typeof char !== 'string' || char.length !== 1) return { text, action: 'none' }
  if (kind === 'number' && !/[0-9.\-]/.test(char)) return { text, action: 'none' }
  return { text: text + char, action: 'none' }
}

/** What `/virvi <text>` in chat fills: a web link goes to the Link tab, anything else searches the catalog. */
export function chatEntry(
  text: string,
): { tab: 'link'; linkUrl: string } | { tab: 'catalog'; query: string } | null {
  const t = text.trim()
  if (!t) return null
  return /^https?:\/\//i.test(t) ? { tab: 'link', linkUrl: t } : { tab: 'catalog', query: t }
}

/**
 * The text after `/virvi` from Hyperfy's 'command' event, or null for any other command. The client's event carries
 * `cmd` and `value` (the rest of the line as typed); the server's carries only `args`. Pressing '/' opens chat with a
 * '/' already typed, so typing `/virvi` there sends `//virvi` (cmd '/virvi'): both count.
 */
export function chatCommandText(e: unknown): string | null {
  if (!e || typeof e !== 'object') return null
  const { cmd, value, args } = e as { cmd?: unknown; value?: unknown; args?: unknown }
  const list = Array.isArray(args) ? args : []
  const name = typeof cmd === 'string' ? cmd : list[0]
  if (typeof name !== 'string' || name.replace(/^\/+/, '') !== CHAT_COMMAND) return null
  if (typeof value === 'string') return value
  return list.slice(1).filter((a): a is string => typeof a === 'string').join(' ')
}

type XYZ = { x: number; y: number; z: number }
type Quat = XYZ & { w: number }

/** q * v (unit quaternion). */
function rotate(q: Quat, v: XYZ): XYZ {
  const tx = 2 * (q.y * v.z - q.z * v.y)
  const ty = 2 * (q.z * v.x - q.x * v.z)
  const tz = 2 * (q.x * v.y - q.y * v.x)
  return {
    x: v.x + q.w * tx + (q.y * tz - q.z * ty),
    y: v.y + q.w * ty + (q.z * tx - q.x * tz),
    z: v.z + q.w * tz + (q.x * ty - q.y * tx),
  }
}

/**
 * Where "Place in front of me" puts a model: PLACE_DISTANCE in front of the camera rig, along its heading (pitch
 * ignored), at the player's feet height; then app-local (inverse of the app root's world matrix) and Virvi coordinates.
 */
export function inFrontOf(
  camera: { position: XYZ; quaternion: Quat },
  floorY: number,
  rootInverse: { elements: ArrayLike<number> },
): VirviTransform {
  const f = rotate(camera.quaternion, { x: 0, y: 0, z: -1 })
  let len = Math.hypot(f.x, f.z)
  // Looking straight up or down: use the camera's up vector, which then points along the heading.
  const h = len > 1e-6 ? f : rotate(camera.quaternion, { x: 0, y: f.y > 0 ? -1 : 1, z: 0 })
  len = Math.hypot(h.x, h.z) || 1
  const world = {
    x: camera.position.x + (h.x / len) * PLACE_DISTANCE,
    y: floorY,
    z: camera.position.z + (h.z / len) * PLACE_DISTANCE,
  }
  const position: Vec3 = toVirviPosition(worldToLocal(world, rootInverse))
  return { position, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }
}

export interface PlaceApi {
  addFromCatalog(sceneId: string, item: { id: string }): Promise<ApiResult<unknown>>
  placeModel(
    presetId: string,
    src: string,
    t: VirviTransform,
    /** The new element's name; the URL's file name when absent. */
    name?: string,
  ): Promise<ApiResult<{ elementId: string; instanceId: string }>>
  placeAudio?(
    presetId: string,
    src: string,
    t: VirviTransform,
    name?: string,
  ): Promise<ApiResult<{ elementId: string; instanceId: string }>>
}

/**
 * Places a model or sound from the asset browser in the active preset: a catalog model is added to the scene library first.
 * Alerts "Added here…" on success (Decentraland shows models after a redeploy), or the failure.
 */
export async function placeAsset(opts: {
  api: PlaceApi
  sceneId: string
  presetId: string
  entry: AssetEntry
  transform: VirviTransform
  alert: (a: HudAlert) => void
}): Promise<boolean> {
  const fail = (reason: ApiFailure) => {
    const a = failureAlert(reason)
    if (a) opts.alert(a)
    return false
  }
  if (opts.entry.kind === 'audio' && opts.api.placeAudio) {
    const placed = await opts.api.placeAudio(opts.presetId, opts.entry.src, opts.transform, opts.entry.name)
    if (!placed.ok) return fail(placed.reason)
    opts.alert({ kind: 'info', text: 'Added sound here.' })
    return true
  }
  if (opts.entry.source === 'catalog') {
    const added = await opts.api.addFromCatalog(opts.sceneId, { id: opts.entry.id })
    if (!added.ok) return fail(added.reason)
  }
  // Library and catalog models are named as the library names them (an upload's URL is only its storage id)
  const name = opts.entry.source === 'link' ? undefined : opts.entry.name
  const placed = await opts.api.placeModel(opts.presetId, opts.entry.src, opts.transform, name)
  if (!placed.ok) return fail(placed.reason)
  opts.alert({ kind: 'info', text: ALERT_PLACED })
  return true
}
