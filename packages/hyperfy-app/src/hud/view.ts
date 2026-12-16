/**
 * Draws the HUD view model as Hyperfy screen UI (`ui`, `uiview`, `uitext`, `uiimage`). No logic: every button
 * calls one HudActions method. Three screen canvases: the bar (top centre), the open panel (right) and the alert
 * stack (bottom centre, click-through). Screen UI takes clicks only while the pointer is unlocked.
 */
import type { OpenMicControlMode } from '@virvixr/shared'
import type { TransformMode } from '@virvixr/core/transform/session'
import { DELAY_STEP_MINUTES, type AssetTab, type Axis, type ClickKind, type HudViewModel, type Panel, type ShowControl } from './model.js'

export interface UiNode {
  add(child: UiNode): void
  remove(child: UiNode): void
  children?: UiNode[]
  height?: number
  onPointerDown?: () => void
  [prop: string]: unknown
}

export interface UiHost {
  create(type: 'ui' | 'uiview' | 'uitext' | 'uiimage', data?: Record<string, unknown>): UiNode
  add(node: UiNode): void
  remove(node: UiNode): void
}

export interface HudActions {
  link(): void
  openUrl(url: string): void
  toggleEditing(): void
  setMode(mode: TransformMode): void
  cycleLock(): void
  toggleSnap(): void
  save(): void
  revert(): void
  done(): void
  duplicateSelected(): void
  typeAxis(axis: Axis): void
  /** An on-screen key of the exact-value panel, as the keyboard key `prop` with text `char`. */
  typeKey(prop: string, char: string): void
  openPanel(panel: Exclude<Panel, null>): void
  toggleEnabled(elementId: string, enabled: boolean): void
  duplicateElement(elementId: string): void
  /** Ask to remove every copy of an object (null cancels the question). */
  askClear(elementId: string | null): void
  clearCopies(elementId: string): void
  /** Open (or close) an object's click editor (LIV-126). */
  openClick(elementId: string): void
  setClickKind(kind: Exclude<ClickKind, 'teleport'>): void
  useMySpot(): void
  saveClick(): void
  setPreset(presetId: string): void
  toggleLive(elementId: string, on: boolean): void
  /** Open (or close) a screen's stream list. */
  pickStream(elementId: string): void
  chooseStream(elementId: string, streamId: string): void
  /** Open (or close) a screen's off image list (LIV-54). */
  pickImage(elementId: string): void
  /** '' clears the off image. */
  chooseImage(elementId: string, imageId: string): void
  /** Open (or close) a Schedule-mode screen's showings (LIV-87). */
  openShowings(elementId: string): void
  /** Open (or close) a screen's fallback list (LIV-163), and edit it. */
  openFallbacks(elementId: string): void
  editFallbacks(elementId: string, op: { add?: string; remove?: string; up?: string; down?: string }): void
  controlShowing(showingId: string, control: ShowControl): void
  setTab(tab: AssetTab): void
  choose(id: string): void
  typeField(field: 'search'): void
  place(): void
  // Open Mic stage crew panel (LIV-288)
  openMicRefresh?(): void
  openMicQuickStart?(): void
  openMicSelectSession?(delta: -1 | 1): void
  openMicSessionStatus?(status: string): void
  openMicControlMode?(mode: OpenMicControlMode): void
  openMicSoundcheck?(slotId: string, passed: boolean): void
  openMicGoLive?(slotId: string): void
  openMicSlotStatus?(slotId: string, status: string): void
  openMicReorder?(slotId: string, delta: -1 | 1): void
  openMicTimer?(action: 'extend' | 'pause' | 'resume' | 'end_set', minutes?: number): void
  openMicTargetCue?(slotId: string | null): void
  openMicSendCue?(cueCode: string): void
  openMicOpenWeb?(): void
}

const C = {
  bg: 'rgba(15, 17, 26, 0.88)',
  button: 'rgba(255, 255, 255, 0.12)',
  on: '#6e56cf',
  text: '#ffffff',
  dim: 'rgba(255, 255, 255, 0.6)',
  error: '#e5484d',
  info: '#46a758',
  /** The launcher dot: Virvi cyan when linked, amber while linking, red when the link failed or lapsed */
  virvi: '#08ddeb',
  warning: '#e0ad14',
}
/** The Virvi symbol's frame (viewBox 0 0 1254 1254) and dot; the icon PNG is the whole frame without the dot. */
const SYMBOL = { frame: 1254, cx: 627, cy: 373, r: 132 }
const ICON = 28

/** The launcher dot's colour for a pairing status. */
export function linkDotColor(status: HudViewModel['link']['status']): string {
  if (status === 'linked') return C.virvi
  if (status === 'idle' || status === 'waiting') return C.warning
  return C.error
}
const ROW = 34
const MODES: Array<[TransformMode, string]> = [
  ['move', 'Move'],
  ['rotate', 'Rotate'],
  ['resize', 'Resize'],
]
const PANELS: Array<[Exclude<Panel, null>, string]> = [
  ['layout', 'Scene layout'],
  ['streams', 'Streams'],
  ['assets', '3D Models'],
  ['open_mic', 'Open Mic'],
]
const TAB_LABEL: Record<AssetTab, string> = { library: 'Library', catalog: 'Catalog', link: 'Link' }

export class HudView {
  private readonly bar: UiNode
  private readonly panel: UiNode
  private readonly alerts: UiNode
  private shown = false
  /** The last full render's layout (see `valuesless`) and its value labels, in axis order. */
  private layout = ''
  private valueLabels: UiNode[] = []
  private lastLabel: UiNode | null = null

  constructor(
    private readonly host: UiHost,
    private readonly act: HudActions,
    /** The V image (the .hyp's hudIcon asset); without it only the status dot is drawn. */
    private readonly opts: { iconSrc?: string | null } = {},
  ) {
    const base = {
      space: 'screen',
      backgroundColor: C.bg,
      borderRadius: 10,
      padding: 10,
      gap: 6,
      flexDirection: 'column',
    }
    this.bar = host.create('ui', {
      ...base,
      pivot: 'top-center',
      position: [0.5, 0, 0],
      offset: [0, 16, 0],
      width: 720,
      height: 100,
    })
    this.panel = host.create('ui', {
      ...base,
      pivot: 'top-right',
      position: [1, 0, 0],
      offset: [-16, 16, 0],
      width: 340,
      height: 100,
    })
    this.alerts = host.create('ui', {
      ...base,
      backgroundColor: null,
      pointerEvents: false,
      pivot: 'bottom-center',
      position: [0.5, 1, 0],
      offset: [0, -80, 0],
      width: 520,
      height: 3 * ROW + 20,
      justifyContent: 'flex-end',
    })
  }

  /** Draws the model, or removes the HUD for null (a visitor who is neither admin nor builder). */
  render(vm: HudViewModel | null): void {
    if (!vm) return this.hide()
    // A drag changes only the values: retext those labels instead of rebuilding every node each frame.
    const layout = valuesless(vm)
    const values = vm.bar?.values
    if (
      this.shown &&
      layout === this.layout &&
      values &&
      values.length === this.valueLabels.length
    ) {
      values.forEach((v, i) => (this.valueLabels[i].value = valueText(v)))
      return
    }
    this.layout = layout
    this.valueLabels = []
    this.fill(this.bar, this.barRows(vm))
    const panelRows = this.panelRows(vm)
    this.fill(this.panel, panelRows)
    this.fill(
      this.alerts,
      vm.alerts.map((a) => {
        // Each alert on its own dark backing, as the panels: the stack has none, and the world behind it could be any colour
        const r = this.row([this.label(a.text, a.kind === 'error' ? C.error : C.info, 15, true)])
        r.backgroundColor = C.bg
        r.borderRadius = 6
        r.padding = [0, 10, 0, 10]
        return r
      }),
    )
    this.attach(this.bar, true)
    this.attach(this.panel, panelRows.length > 0)
    this.attach(this.alerts, vm.alerts.length > 0)
    this.shown = true
  }

  hide(): void {
    if (!this.shown) return
    for (const n of [this.bar, this.panel, this.alerts]) this.attach(n, false)
    this.shown = false
  }

  private readonly attached = new Set<UiNode>()
  private attach(n: UiNode, on: boolean): void {
    if (on && !this.attached.has(n)) {
      this.host.add(n)
      this.attached.add(n)
    } else if (!on && this.attached.has(n)) {
      this.host.remove(n)
      this.attached.delete(n)
    }
  }

  private fill(root: UiNode, rows: UiNode[]): void {
    for (const c of [...(root.children ?? [])]) root.remove(c)
    for (const r of rows) root.add(r)
    root.height = 20 + rows.reduce((h, r) => h + (this.heights.get(r) ?? ROW) + 6, 0)
    this.heights.clear()
  }

  /** Row heights of the rows being built (for sizing the canvas; Hyperfy screen UI has a fixed size). */
  private readonly heights = new Map<UiNode, number>()

  // ── rows ─────────────────────────────────────────────────────────────

  private barRows(vm: HudViewModel): UiNode[] {
    const a = this.act
    const l = vm.link
    if (!vm.bar) {
      const rows = [
        this.row([
          this.brand(l.status),
          l.canLink ? this.button(l.label, () => a.link()) : this.label(l.label),
        ]),
      ]
      if (l.code) {
        rows.push(this.row([this.label(l.code, C.text, 28, true)], 40))
        if (l.qrUrl) rows.push(this.row([this.image(l.qrUrl, 140)], 140))
        if (l.approveUrl)
          rows.push(
            this.row([this.button('Open the approve page', () => a.openUrl(l.approveUrl!))]),
          )
      }
      return rows
    }
    const b = vm.bar
    const relink = vm.linked
      ? []
      : [
          this.row([
            this.label(l.label, C.error),
            ...(l.canLink ? [this.button('Link to Virvi', () => a.link())] : []),
          ]),
        ]
    const rows: UiNode[] = [
      ...relink,
      this.row([
        this.brand(l.status),
        this.button(b.editing ? 'Editing' : 'Edit', () => a.toggleEditing(), b.editing),
        ...PANELS.map(([p, text]) => this.button(text, () => a.openPanel(p), vm.panel === p)),
      ]),
    ]
    if (!b.editing) return rows
    rows.push(
      this.row([
        ...MODES.map(([m, text]) => this.button(text, () => a.setMode(m), b.mode === m)),
        this.button(`Lock: ${b.lockLabel}`, () => a.cycleLock(), b.lock !== 'free'),
        this.button('Snap', () => a.toggleSnap(), b.snap),
        ...(b.canDuplicate ? [this.button('Duplicate', () => a.duplicateSelected())] : []),
        this.button(b.saving ? 'Saving…' : 'Save', () => a.save(), b.dirty),
        this.button('Revert', () => a.revert()),
        this.button('Done', () => a.done()),
      ]),
    )
    const sel =
      b.selectedName === null
        ? 'Click a Virvi object to select it'
        : `${b.selectedName || 'Untitled'}${b.dirty ? ' •' : ''}`
    rows.push(
      this.row([
        this.label(sel),
        ...(b.values ?? []).map((v) => {
          const n = this.button(valueText(v), () => a.typeAxis(v.axis), v.typing)
          this.valueLabels.push(this.lastLabel!)
          return n
        }),
      ]),
    )
    const pad = b.keypad ?? []
    for (let i = 0; i < pad.length; i += 3) {
      rows.push(this.row(pad.slice(i, i + 3).map((k) => this.button(k.label, () => a.typeKey(k.prop, k.char)))))
    }
    if (b.prompt) rows.push(this.row([this.label('Unsaved changes: Save or Revert', C.error)]))
    rows.push(this.row([this.label(b.hint, C.dim, 12)], 20))
    return rows
  }

  private panelRows(vm: HudViewModel): UiNode[] {
    const a = this.act
    switch (vm.panel) {
      case 'layout':
        return [
          this.row([this.label('Presets', C.dim)]),
          ...vm.layout.presets.map((p) =>
            this.row([this.button(p.name, () => a.setPreset(p.id), p.active)]),
          ),
          this.row([this.label('Objects', C.dim)]),
          ...vm.layout.items.flatMap((i) => [
            this.row([
              this.label(i.name),
              ...(i.copies > 0 ? [this.label(`×${i.copies}`, C.dim, 12)] : []),
              this.button(
                i.enabled ? 'Shown' : 'Hidden',
                () => a.toggleEnabled(i.elementId, !i.enabled),
                i.enabled,
              ),
              ...((i.kind === 'model' || i.kind === 'image' || i.kind === 'audio') && !i.clearPrompt
                ? [this.button('Copy', () => a.duplicateElement(i.elementId))]
                : []),
              ...(i.copies > 0 && !i.clearPrompt ? [this.button('Clear', () => a.askClear(i.elementId))] : []),
            ]),
            ...(i.clearPrompt
              ? [
                  this.row([this.label(i.clearPrompt, C.error, 12)]),
                  this.row([this.button('Remove', () => a.clearCopies(i.elementId), true), this.button('Cancel', () => a.askClear(null))]),
                ]
              : []),
            ...(i.click !== null
              ? [this.row([this.label(i.click, C.dim, 12), this.button(i.clickOpen ? 'Close' : 'Click', () => a.openClick(i.elementId), i.clickOpen)])]
              : []),
            ...(i.clickOpen && vm.layout.clickEditor ? this.clickEditorRows(vm.layout.clickEditor) : []),
          ]),
        ]
      case 'streams':
        return vm.streams.length
          ? vm.streams.flatMap((s) => [
              this.row([
                this.label(`${s.name}${s.isLive ? ' (live)' : ''}`),
                this.button(
                  s.enableLiveStream ? 'Go offline' : 'Go live',
                  () => a.toggleLive(s.elementId, !s.enableLiveStream),
                  s.enableLiveStream,
                ),
              ]),
              this.row([
                this.label(s.source, C.dim, 12),
                this.button(s.picking ? 'Close list' : 'Choose stream', () => a.pickStream(s.elementId), s.picking),
              ]),
              ...(s.picking
                ? vm.streamsNote
                  ? [this.row([this.label(vm.streamsNote, C.dim, 12)])]
                  : vm.streamOptions.map((o) => this.row([this.button(o.label, () => a.chooseStream(s.elementId, o.id), o.current)]))
                : []),
              this.row([
                this.label(s.offImage, C.dim, 12),
                this.button(s.imagePicking ? 'Close images' : 'Choose image', () => a.pickImage(s.elementId), s.imagePicking),
              ]),
              ...(s.imagePicking
                ? [
                    ...(vm.imagesNote ? [this.row([this.label(vm.imagesNote, C.dim, 12)])] : []),
                    ...vm.imageOptions.map((o) => this.row([this.button(o.label, () => a.chooseImage(s.elementId, o.id), o.current)])),
                  ]
                : []),
              this.row([
                this.label(s.fallbacks, C.dim, 12),
                this.button(s.fallbackOpen ? 'Close list' : 'Fallbacks', () => a.openFallbacks(s.elementId), s.fallbackOpen),
              ]),
              ...(s.fallbackOpen
                ? [
                    ...(vm.fallbackNote ? [this.row([this.label(vm.fallbackNote, C.dim, 12)])] : []),
                    ...vm.fallbackRows.map((r) => this.row([
                      this.label(r.label, C.text, 12),
                      this.button('Up', () => a.editFallbacks(s.elementId, { up: r.id })),
                      this.button('Down', () => a.editFallbacks(s.elementId, { down: r.id })),
                      this.button('Remove', () => a.editFallbacks(s.elementId, { remove: r.id })),
                    ])),
                    ...vm.fallbackAdd.map((o) => this.row([this.button(o.label, () => a.editFallbacks(s.elementId, { add: o.id }))])),
                  ]
                : []),
              ...(s.scheduled
                ? [this.row([this.label('Scheduled showings', C.dim, 12), this.button(s.showingsOpen ? 'Close showings' : 'Showings', () => a.openShowings(s.elementId), s.showingsOpen)])]
                : []),
              ...(s.showingsOpen
                ? vm.showingsNote
                  ? [this.row([this.label(vm.showingsNote, C.dim, 12)])]
                  : vm.showingRows.flatMap((r) => [
                      this.row([this.label(`${r.title}: ${r.status}`, C.text, 12)]),
                      this.row([
                        ...(r.canEnd ? [this.button('End now', () => a.controlShowing(r.id, 'end'))] : []),
                        ...(r.canPlay ? [this.button('Play now', () => a.controlShowing(r.id, 'play-now'))] : []),
                        ...(r.canDelay ? [this.button(`Delay ${DELAY_STEP_MINUTES} min`, () => a.controlShowing(r.id, 'delay'))] : []),
                      ]),
                    ])
                : []),
            ])
          : [this.row([this.label('No screens in this preset', C.dim)])]
      case 'assets': {
        const s = vm.assets
        const rows = [
          this.row(s.tabs.map((t) => this.button(TAB_LABEL[t], () => a.setTab(t), s.tab === t))),
        ]
        if (s.tab === 'link') {
          rows.push(
            this.row([this.label(s.linkText, s.linkUrl ? C.text : C.dim)]),
          )
        } else {
          if (s.tab === 'catalog')
            rows.push(
              this.row([
                this.button(
                  s.searchText,
                  () => a.typeField('search'),
                  s.typing === 'search',
                ),
              ]),
            )
          if (s.loading) rows.push(this.row([this.label('Loading…', C.dim)]))
          else if (!s.entries.length) rows.push(this.row([this.label('Nothing here yet', C.dim)]))
          for (const e of s.entries)
            rows.push(this.row([this.button(e.name, () => a.choose(e.id), e.chosen)]))
        }
        if (s.canPlace) rows.push(this.row([this.button(s.placeLabel, () => a.place(), true)]))
        return rows
      }
      case 'open_mic': {
        const om = vm.openMic
        if (om.loading) return [this.row([this.label('Loading Open Mic…', C.dim)])]
        if (!om.session) {
          return [
            this.row([this.label('No active Open Mic yet', C.text, 14, true)]),
            this.row([this.label('Starts a 2-hour open mic session right away.', C.dim, 12)]),
            this.row([
              this.button(om.busy ? 'Starting…' : 'Start Open Mic Now', () => a.openMicQuickStart?.(), true),
              this.button('Refresh', () => a.openMicRefresh?.()),
            ]),
          ]
        }
        const sess = om.session
        const isSelfService = sess.controlMode === 'self_service'
        const rows: UiNode[] = [
          this.row([
            this.label(`${sess.title}`, C.text, 14, true),
            this.label(
              sess.statusLabel,
              sess.status === 'live' ? C.error : sess.status === 'soundcheck' ? C.warning : C.virvi,
              12,
              true,
            ),
            this.label(sess.controlModeLabel, isSelfService ? C.virvi : C.dim, 11, isSelfService),
          ]),
        ]
        if (om.sessionCount > 1) {
          rows.push(
            this.row([
              this.button('< Prev', () => a.openMicSelectSession?.(-1)),
              this.label(`${om.sessionIndex >= 0 ? om.sessionIndex + 1 : 1} / ${om.sessionCount}`, C.dim, 12),
              this.button('Next >', () => a.openMicSelectSession?.(1)),
            ]),
          )
        }
        rows.push(
          this.row([
            ...(sess.status === 'scheduled'
              ? [this.button('Soundcheck', () => a.openMicSessionStatus?.('soundcheck'))]
              : []),
            ...(sess.status === 'scheduled' || sess.status === 'soundcheck'
              ? [this.button('Go Live', () => a.openMicSessionStatus?.('live'), true)]
              : []),
            ...(sess.status === 'soundcheck' || sess.status === 'live'
              ? [this.button('End Show', () => a.openMicSessionStatus?.('ended'))]
              : []),
            ...(sess.status === 'ended' || sess.status === 'cancelled'
              ? [this.button('+ New', () => a.openMicQuickStart?.(), true)]
              : []),
            ...(sess.status !== 'ended' && sess.status !== 'cancelled'
              ? [
                  this.button(
                    isSelfService ? 'Switch: Host' : 'Switch: Self-Service',
                    () => a.openMicControlMode?.(isSelfService ? 'host_marshalled' : 'self_service'),
                    isSelfService,
                  ),
                ]
              : []),
            this.button('Web', () => a.openMicOpenWeb?.()),
            this.button('Sync', () => a.openMicRefresh?.()),
          ]),
        )
        if (om.live) {
          const cd = om.live.countdown
          const cdColor =
            cd.urgency === 'urgent' || cd.urgency === 'overtime'
              ? C.error
              : cd.urgency === 'warning'
                ? C.warning
                : C.info
          rows.push(
            this.row([
              this.label(`LIVE: ${om.live.stageName}`, C.text, 13, true),
              this.label(cd.label, cdColor, 14, true),
            ]),
            this.row([
              this.button('+2m', () => a.openMicTimer?.('extend', 2)),
              this.button('+5m', () => a.openMicTimer?.('extend', 5)),
              this.button(cd.paused ? 'Resume' : 'Pause', () => a.openMicTimer?.(cd.paused ? 'resume' : 'pause')),
              this.button('End Set', () => a.openMicTimer?.('end_set')),
            ]),
          )
        } else {
          rows.push(
            this.row([
              this.label(
                isSelfService
                  ? 'Self-service mode — performers can start their own sets (Cut Live works anytime).'
                  : 'Stage idle — click Cut Live on a performer below.',
                C.dim,
                12,
              ),
            ]),
          )
        }
        rows.push(this.row([this.label(`Lineup (${om.lineup.length} waiting)`, C.dim, 12)]))
        if (!om.lineup.length) {
          rows.push(this.row([this.label('No performers in queue yet.', C.dim, 12)]))
        } else {
          for (const slot of om.lineup.slice(0, 5)) {
            rows.push(
              this.row([
                this.label(
                  `#${slot.position} ${slot.stageName} (${slot.requestedMinutes}m)`,
                  C.text,
                  12,
                  slot.isTarget,
                ),
                this.label(
                  `${slot.statusLabel} · ${slot.ingestLabel}${slot.soundcheckPassed ? ' · SC OK' : ''}`,
                  slot.soundcheckPassed ? C.info : C.dim,
                  11,
                ),
              ]),
              this.row([
                ...(slot.status === 'waitlist'
                  ? [this.button('Approve', () => a.openMicSlotStatus?.(slot.id, 'queued'), true)]
                  : [
                      this.button(
                        slot.soundcheckPassed ? 'SC OK' : 'Pass SC',
                        () => a.openMicSoundcheck?.(slot.id, !slot.soundcheckPassed),
                        slot.soundcheckPassed,
                      ),
                    ]),
                this.button('Cut Live', () => a.openMicGoLive?.(slot.id), true),
                ...(slot.canUp ? [this.button('Up', () => a.openMicReorder?.(slot.id, -1))] : []),
                ...(slot.canDown ? [this.button('Dn', () => a.openMicReorder?.(slot.id, 1))] : []),
                this.button(slot.isTarget ? 'Target' : 'Cue', () => a.openMicTargetCue?.(slot.isTarget ? null : slot.id), slot.isTarget),
                this.button('Skip', () => a.openMicSlotStatus?.(slot.id, 'skipped')),
              ]),
            )
          }
        }
        rows.push(
          this.row([
            this.label(`Cues -> ${om.cueTargetLabel}`, C.dim, 12),
            ...(om.cueTargetSlotId ? [this.button('All', () => a.openMicTargetCue?.(null))] : []),
          ]),
          this.row(om.cues.slice(0, 3).map((c) => this.button(c.label, () => a.openMicSendCue?.(c.code)))),
          this.row(om.cues.slice(3, 6).map((c) => this.button(c.label, () => a.openMicSendCue?.(c.code)))),
          this.row([this.label(om.chatHint, C.dim, 11)], 22),
        )
        for (const m of om.messages) {
          rows.push(
            this.row([this.label(`${m.senderName}: ${m.body}`, m.isCue ? C.warning : C.text, 11)], 22),
          )
        }
        return rows
      }
      default:
        return []
    }
  }

  // ── nodes ────────────────────────────────────────────────────────────

  /** The click editor under its object's row (LIV-126): the kind, what it will do, and Save. */
  private clickEditorRows(ed: NonNullable<HudViewModel['layout']['clickEditor']>): UiNode[] {
    const a = this.act
    return [
      this.row(ed.kinds.map((k) => this.button(k.label, () => a.setClickKind(k.kind), k.on))),
      this.row([this.label(ed.detail, C.dim, 12)]),
      ...(ed.error ? [this.row([this.label(ed.error, C.error, 12)])] : []),
      this.row([
        ...(ed.canUseSpot ? [this.button('Use my spot', () => a.useMySpot())] : []),
        ...(ed.canSave ? [this.button('Save', () => a.saveClick(), true)] : []),
        this.button('Cancel', () => a.openClick(ed.elementId)),
      ]),
    ]
  }

  private row(children: UiNode[], height = ROW): UiNode {
    const n = this.host.create('uiview', {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      height,
    })
    this.heights.set(n, height)
    for (const c of children) n.add(c)
    return n
  }

  /** The Virvi symbol: the white V with its dot as the link status. */
  private brand(status: HudViewModel['link']['status']): UiNode {
    const box = this.host.create('uiview', { width: ICON, height: ICON })
    if (this.opts.iconSrc) {
      box.add(this.host.create('uiimage', { src: this.opts.iconSrc, width: ICON, height: ICON, objectFit: 'contain' }))
    }
    const k = ICON / SYMBOL.frame
    const d = SYMBOL.r * 2 * k
    box.add(
      this.host.create('uiview', {
        absolute: true,
        left: (SYMBOL.cx - SYMBOL.r) * k,
        top: (SYMBOL.cy - SYMBOL.r) * k,
        width: d,
        height: d,
        borderRadius: d / 2,
        backgroundColor: linkDotColor(status),
      }),
    )
    return box
  }

  private label(value: string, color = C.text, fontSize = 14, bold = false): UiNode {
    return this.host.create('uitext', {
      value,
      color,
      fontSize,
      fontWeight: bold ? 'bold' : 'normal',
    })
  }

  private image(src: string, size: number): UiNode {
    return this.host.create('uiimage', {
      src,
      width: size,
      height: size,
      objectFit: 'contain',
      backgroundColor: '#ffffff',
    })
  }

  private button(text: string, onPress: () => void, on = false): UiNode {
    const n = this.host.create('uiview', {
      backgroundColor: on ? C.on : C.button,
      borderRadius: 6,
      padding: 6,
      cursor: 'pointer',
    })
    n.onPointerDown = onPress
    this.lastLabel = this.label(text)
    n.add(this.lastLabel)
    return n
  }
}

type Value = NonNullable<NonNullable<HudViewModel['bar']>['values']>[number]
const valueText = (v: Value) => `${v.axis.toUpperCase()} ${v.text}`
/** The view model without the value texts: equal when only a drag's values changed. */
const valuesless = (vm: HudViewModel) =>
  JSON.stringify({
    ...vm,
    bar: vm.bar && { ...vm.bar, values: vm.bar.values?.map((v) => [v.axis, v.typing]) ?? null },
  })
