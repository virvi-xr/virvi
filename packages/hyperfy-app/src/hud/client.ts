import type { SerializedScene } from '@virvixr/shared'
import { TransformSession } from '@virvixr/core/transform/session'
import { EditController, instanceIdOf, type HudAlert } from '../edit/controller.js'
import { Gizmo, type GizmoNode } from '../edit/gizmo.js'
import { pointerRay } from '../edit/rays.js'
import { Pairing, type PairingState, type PassRenewer } from '../pairing.js'
import type { RenderItem } from '../plan.js'
import {
  LINK,
  type AppProps,
  type ClientEditHooks,
  type HApp,
  type HControl,
  type HWorld,
  type LinkReply,
  type LinkRequest,
  type Matrix4Ctor,
  type ScriptFetch,
  type ScriptSetTimeout,
} from '../sandbox.js'
import { toHyperfyTransform } from '../transform.js'
import { formatIsoTime, parseIsoTime } from '../iso-time.js'
import { VirviApi, type ApiResult } from '../virvi-api.js'
import {
  DELAY_STEP_MINUTES,
  editFallbacks,
  fallbacksOf,
  showControlAlert,
  type ShowControl,
  alertsFromSnapshot,
  chatCommandText,
  chatEntry,
  failureAlert,
  loadFailureAlert,
  hudModel,
  inFrontOf,
  initialUi,
  clearedAlert,
  duplicatedAlert,
  alertClickSaved,
  clickDraftOf,
  clickDraftWithLink,
  clickFromDraft,
  standingSpot,
  offImageChoices,
  pairingAlert,
  pickOpenMicSession,
  moveOpenMicSlot,
  placeAsset,
  typeKey,
  type AssetEntry,
  type Axis,
  type HudUi,
} from './model.js'
import { HudView, type UiNode } from './view.js'

/** How often an open showings list redraws, so its "on now" and "next in" times keep counting. */
const SHOWINGS_REDRAW_MS = 15_000
/** How often the Open Mic panel redraws live countdowns (1s) and refreshes server console state (5s). */
const OPEN_MIC_TICK_MS = 1_000
const OPEN_MIC_REFRESH_TICKS = 5

const LINK_REPLY_MS = 10_000
const ALERT_MS = 6_000

/** The sandbox globals the HUD uses. */
export interface HudSandbox {
  app: HApp
  world: HWorld
  fetch: ScriptFetch
  setTimeout: ScriptSetTimeout
  props: AppProps
  Matrix4: Matrix4Ctor
  uuid: () => string
}

/**
 * The HUD, for players who are admin or builder in this world (visitors get nothing: no nodes, no controls).
 *
 * Input (Hyperfy fires node pointer events only for the reticle while the pointer is locked, and for screen UI while
 * it is unlocked):
 * - Aim (pointer locked, Hyperfy's normal play): with edit mode on, clicking a Virvi object selects it; clicking the
 *   selected object again starts a body drag, and gizmo handles start handle drags. A drag follows the camera's
 *   forward ray until the mouse button is released.
 * - Panels (pointer unlocked with ` or Esc, Hyperfy's own toggles): the bar and panels are clickable; clicking the
 *   world locks the pointer again.
 * - Keys: L cycles the axis lock (Shift is Hyperfy's run key). While a field is being typed into, every key goes to
 *   it: digits, '-' and '.' for values, any character for searches, Enter commits, Escape cancels.
 * - Chat: Hyperfy's chat takes '/' and Enter ahead of apps, so a link can't be typed into the HUD. `/virvi <link>` in
 *   chat opens the Link tab with it (and `/virvi <words>` searches the catalog).
 */
export function runHud(hooks: ClientEditHooks, sandbox: HudSandbox): void {
  const { app, world, fetch, setTimeout, props, Matrix4, uuid } = sandbox
  const feedUrl = (props.feedUrl || 'https://api.virvi.io').trim().replace(/\/+$/, '')
  const worldKey = (props.worldKey || '').trim()
  let ui: HudUi = initialUi()
  let link: PairingState = { status: 'idle' }
  let scene: SerializedScene | null = null
  let plan: RenderItem[] = []
  const alerts: Array<HudAlert & { id: number }> = []
  let alertIds = 0
  let visible = false
  let control: HControl | null = null
  let gizmo: Gizmo | null = null
  let pairing: Pairing | null = null
  /**
   * Every LINK request carries a new attempt number and the server half echoes it. Answers are taken only for the
   * current link attempt or the pending renewal; anything older (or after falling back to browser pairing) is dropped.
   */
  let attempts = 0
  let linkAttempt = 0
  let renewAttempt = 0
  /** A hosted renewal waiting for the server half's answer. */
  let renewWaiter: ((r: Awaited<ReturnType<PassRenewer>>) => void) | null = null
  const ask = (): number => {
    const attempt = ++attempts
    const req: LinkRequest = { attempt }
    app.send(LINK, req)
    return attempt
  }
  let lastDrawn = ''

  const sceneId = () => (link.status === 'linked' ? link.sceneId : '')
  const rootInverse = () => new Matrix4().copy(app.matrixWorld).invert()

  const api = new VirviApi({
    feedUrl,
    fetch,
    getPass: () => pairing?.pass() ?? null,
    onAuthFailure: () => pairing?.renewOrExpire() ?? Promise.resolve(false),
  })
  const session = new TransformSession({ now: () => Date.now(), onDraft: () => {} })
  const controller = new EditController({
    session,
    api,
    items: () => hooks.items(),
    preview: (key, t) => hooks.preview(key, t),
    restore: (key) => hooks.restore(key),
    alert: (a) => pushAlert(a),
    rootInverse,
    onChange: () => redraw(),
    setTimeout,
  })

  // Built on first show, so a visitor's browser never gets HUD nodes.
  let view: HudView | null = null
  const makeView = () =>
    new HudView(
      {
        create: (type, data) => app.create(type, data) as unknown as UiNode,
        add: (n) => app.add(n),
        remove: (n) => app.remove(n),
      },
      {
        link: () => startLink(),
        openUrl: (url) => world.open(url, true),
        toggleEditing: () => setEditing(!ui.editing),
        setMode: (m) => controller.setMode(m),
        cycleLock: () => controller.cycleLock(),
        toggleSnap: () => controller.setSnap(!controller.state.snap),
        save: () => void controller.save(),
        revert: () => controller.revert(),
        done: () => controller.done(),
        duplicateSelected: () => void duplicateSelected(),
        typeAxis: (axis) =>
          controller.state.values && setUi({ typing: { target: axis, text: '' } }),
        typeKey: (prop, char) => void typeInto(prop, char),
        openPanel: (p) => {
          setUi({ panel: ui.panel === p ? null : p, typing: null, clearing: null, clickFor: null, clickDraft: null, clickError: null })
          if (ui.panel === 'layout') void loadPresets()
          if (ui.panel === 'assets') void loadTab(ui.tab)
          if (ui.panel === 'open_mic') {
            void loadOpenMic()
            tickOpenMic()
          }
        },
        toggleEnabled: (id, on) => void request(api.setEnabled(id, on)),
        duplicateElement: (id) => void duplicateElement(id),
        askClear: (id) => setUi({ clearing: id }),
        clearCopies: (id) => void clearCopies(id),
        openClick: (id) => openClick(id),
        setClickKind: (kind) => ui.clickDraft && setUi({ clickDraft: { ...ui.clickDraft, kind }, clickError: null }),
        useMySpot: () => useMySpot(),
        saveClick: () => void saveClick(),
        setPreset: (id) => void request(api.setPreset(sceneId(), id)),
        toggleLive: (id, on) => void request(api.setLive(id, on)),
        pickStream: (id) => {
          const open = ui.streamPicking !== id
          setUi({ streamPicking: open ? id : null, imagePicking: null, showingsFor: null })
          if (open) void loadStreams()
        },
        pickImage: (id) => {
          const open = ui.imagePicking !== id
          setUi({ imagePicking: open ? id : null, streamPicking: null, showingsFor: null })
          if (open) void loadImages()
        },
        openShowings: (id) => {
          const open = ui.showingsFor !== id
          setUi({ showingsFor: open ? id : null, showingList: null, streamPicking: null, imagePicking: null })
          if (open) {
            void loadShowings(id)
            tickShowings()
          }
        },
        controlShowing: (showingId, c) => void controlShowing(showingId, c),
        openFallbacks: (id) => {
          const open = ui.fallbackFor !== id
          setUi({ fallbackFor: open ? id : null, streamPicking: null, imagePicking: null, showingsFor: null })
          if (open) void loadCommunity()
        },
        editFallbacks: (id, op) => void saveFallbacks(id, op),
        chooseImage: (id, imageId) => void chooseImage(id, imageId),
        chooseStream: (id, streamId) => void chooseStream(id, streamId),
        setTab: (tab) => {
          setUi({ tab, chosen: null, typing: null })
          void loadTab(tab)
        },
        choose: (id) => setUi({ chosen: id }),
        typeField: (field) => setUi({ typing: { target: field, text: ui.query } }),
        place: () => void place(),
        openMicRefresh: () => void loadOpenMic(ui.openMicConsole?.session.id),
        openMicQuickStart: () => void quickStartOpenMic(),
        openMicSelectSession: (delta) => void selectOpenMicSession(delta),
        openMicSessionStatus: (status) => void runOpenMicAction(() => api.setOpenMicSessionStatus(ui.openMicConsole!.session.id, status), `Open Mic -> ${status}`),
        openMicControlMode: (mode) =>
          void runOpenMicAction(
            () => api.setOpenMicControlMode(ui.openMicConsole!.session.seriesId, mode),
            mode === 'self_service' ? 'Self-service mode enabled' : 'Host-marshalled mode enabled',
          ),
        openMicSoundcheck: (slotId, passed) => void runOpenMicAction(() => api.openMicSoundcheck(ui.openMicConsole!.session.id, slotId, { passed })),
        openMicGoLive: (slotId) => void runOpenMicAction(() => api.openMicGoLive(ui.openMicConsole!.session.id, slotId), 'Performer cut live on stage'),
        openMicSlotStatus: (slotId, status) => void runOpenMicAction(() => api.openMicSlotStatus(ui.openMicConsole!.session.id, slotId, { status })),
        openMicReorder: (slotId, delta) => {
          const slots = ui.openMicConsole?.slots
          if (!slots) return
          const ordered = moveOpenMicSlot(slots, slotId, delta)
          if (ordered) void runOpenMicAction(() => api.openMicReorder(ui.openMicConsole!.session.id, ordered))
        },
        openMicTimer: (action, minutes) => void runOpenMicAction(() => api.openMicTimer(ui.openMicConsole!.session.id, action, minutes)),
        openMicTargetCue: (slotId) => setUi({ openMicCueTargetSlotId: slotId }),
        openMicSendCue: (cueCode) =>
          void runOpenMicAction(
            () => api.openMicSendMessage(ui.openMicConsole!.session.id, { kind: 'cue', cueCode, slotId: ui.openMicCueTargetSlotId }),
            'Cue sent',
          ),
        openMicOpenWeb: () => {
          const id = sceneId()
          if (!id) return
          const base = feedUrl.replace(/^(https?:\/\/)api\./i, '$1')
          world.open(`${base}/scenes/${encodeURIComponent(id)}/open-mic/`, true)
        },
      },
      { iconSrc: typeof props.hudIcon?.url === 'string' ? props.hudIcon.url : null },
    )

  // ── alerts and drawing ───────────────────────────────────────────────

  function pushAlert(a: HudAlert | null): void {
    if (!a || !visible) return
    const id = ++alertIds
    alerts.push({ kind: a.kind, text: a.text, id })
    if (alerts.length > 10) alerts.shift()
    setTimeout(() => {
      const i = alerts.findIndex((x) => x.id === id)
      if (i >= 0) alerts.splice(i, 1)
      redraw()
    }, ALERT_MS)
    redraw()
  }

  function setUi(patch: Partial<HudUi>): void {
    ui = { ...ui, ...patch }
    redraw()
  }

  function redraw(): void {
    const vm = visible
      ? hudModel({
          pairing: link,
          edit: controller.state,
          plan,
          scene,
          alerts: alerts.map(({ kind, text }) => ({ kind, text })),
          ui,
          now: Date.now(),
        })
      : null
    const drawn = JSON.stringify(vm)
    if (drawn !== lastDrawn) {
      lastDrawn = drawn
      if (vm) view ??= makeView()
      view?.render(vm)
    }
    // The gizmo sits on the selected item (its draft while editing), in the app root's frame.
    const key = controller.state.selectedKey
    const t = session.draft ?? (key ? hooks.items().get(key)?.transform : undefined)
    if (gizmo)
      gizmo.show(
        controller.state.mode,
        ui.editing && key && t ? toHyperfyTransform(t).position : null,
      )
  }

  // ── linking ──────────────────────────────────────────────────────────

  function setLink(s: PairingState): void {
    const before = link
    link = s
    if (s.status !== 'idle' && ui.linking) ui = { ...ui, linking: false }
    pushAlert(pairingAlert(before, s))
    if (s.status === 'linked' && before.status !== 'linked') void loadPresets()
    // Edit mode stays on if the link lapses: the draft is kept, and Save works again once re-linked.
    redraw()
  }

  /** Hosted renewals ask the server half to vouch again; it answers with a fresh pass. */
  const hostedRenewer: PassRenewer = () =>
    new Promise((resolve) => {
      renewWaiter?.(null)
      renewWaiter = resolve
      renewAttempt = ask()
      setTimeout(() => {
        if (renewWaiter === resolve) {
          renewWaiter = null
          resolve(null)
        }
      }, LINK_REPLY_MS)
    })

  const newPairing = (renewer?: PassRenewer) => {
    pairing?.stop()
    pairing = new Pairing({
      feedUrl,
      worldKey,
      fetch,
      setTimeout,
      uuid,
      onState: setLink,
      ...(renewer ? { renewer } : {}),
    })
    return pairing
  }

  /** Asks the server half first: a hosted world vouches; anything else (or no answer) pairs from the browser. */
  function startLink(): void {
    setUi({ linking: true })
    const attempt = (linkAttempt = ask())
    setTimeout(() => {
      if (attempt === linkAttempt && ui.linking) pairSelf()
    }, LINK_REPLY_MS)
  }

  /** Pairs from the browser (self-run worlds, or no answer): drops any hosted attempt and its code card. */
  function pairSelf(): void {
    linkAttempt = 0
    setUi({ linking: true })
    setLink({ status: 'idle' })
    newPairing().start(world.getPlayer()?.name ?? '')
  }

  app.on(LINK, (data) => {
    const r = data as (LinkReply & { attempt?: unknown }) | null
    if (!r || typeof r !== 'object' || typeof r.attempt !== 'number' || r.attempt === 0) return
    let waiter: typeof renewWaiter = null
    if (renewWaiter && r.attempt === renewAttempt) {
      waiter = renewWaiter
      renewWaiter = null
    } else if (r.attempt !== linkAttempt) return // an answer to an older attempt
    switch (r.status) {
      case 'self':
        if (waiter) return waiter(null)
        pairSelf()
        return
      case 'linked':
        if (waiter)
          return waiter({ pass: r.pass, passExpiresAt: r.passExpiresAt, sceneId: r.sceneId })
        linkAttempt = 0
        setUi({ linking: false })
        newPairing(hostedRenewer).adopt({
          pass: r.pass,
          passExpiresAt: r.passExpiresAt,
          pairingId: r.pairingId,
          sceneId: r.sceneId,
          displayName: r.displayName,
        })
        return
      case 'unlinked':
        // A renewal that found no live pairing (revoked) gets a new code: show it, and take that attempt's answers.
        if (waiter) {
          pairing?.stop()
          waiter(null)
          linkAttempt = r.attempt
        }
        setUi({ linking: false })
        setLink({
          status: 'waiting',
          code: r.code,
          approveUrl: r.approveUrl,
          qrUrl: r.qrUrl,
          expiresAt: r.expiresAt,
        })
        return
      case 'expired':
        if (waiter) return waiter('revoked')
        linkAttempt = 0
        setUi({ linking: false })
        setLink({ status: 'expired' })
        return
      case 'lost':
        if (waiter) return waiter(null)
        linkAttempt = 0
        setUi({ linking: false })
        pushAlert(failureAlert('lost'))
        return
    }
  })

  // ── panels ───────────────────────────────────────────────────────────

  async function request(p: Promise<ApiResult<unknown>>): Promise<boolean> {
    const r = await p
    if (!r.ok) pushAlert(failureAlert(r.reason))
    return r.ok
  }

  /** The scene's streams for the Streams panel (LIV-53). */
  async function loadStreams(): Promise<void> {
    const id = sceneId()
    if (!id) return
    setUi({ streamList: null })
    const r = await api.listStreams(id)
    if (r.ok) setUi({ streamList: r.value })
    else {
      setUi({ streamList: [], streamPicking: null })
      pushAlert(failureAlert(r.reason))
    }
  }

  /** The screen plays the chosen stream; the new liveSrc arrives with the next feed snapshot. */
  async function chooseStream(elementId: string, streamId: string): Promise<void> {
    const stream = (ui.streamList ?? []).find((s) => s.id === streamId)
    const id = sceneId()
    if (!stream || !id) return
    if (await request(api.setLiveSource(id, elementId, stream.hlsPlaylistUrl))) setUi({ streamPicking: null })
  }

  /** Removes every copy of an object (LIV-12); the scene's next feed snapshot drops them from the world. */
  async function clearCopies(elementId: string): Promise<void> {
    const item = hudModel({ pairing: link, edit: controller.state, plan, scene, alerts: [], ui }).layout.items.find((i) => i.elementId === elementId)
    setUi({ clearing: null })
    const r = await api.deleteInstances(elementId)
    if (r.ok) pushAlert(clearedAlert(item?.name ?? '', r.value.deleted))
    else pushAlert(failureAlert(r.reason))
  }

  /** Duplicates the currently selected model, image or sound instance (+1m X offset on the server). */
  async function duplicateSelected(): Promise<void> {
    const key = controller.state.selectedKey
    const item = key ? hooks.items().get(key) : undefined
    if (!key || !item || (item.kind !== 'model' && item.kind !== 'image' && item.kind !== 'audio')) return
    const t = session.draft ?? item.transform
    const r = await api.duplicateInstance(instanceIdOf(key), {
      position: t.position,
      rotation: t.rotation,
      scale: t.scale,
    })
    if (r.ok) pushAlert(duplicatedAlert(item.name))
    else pushAlert(r.message ? { kind: 'error', text: r.message } : failureAlert(r.reason))
  }

  /** Adds a duplicated copy to a model, image or sound element right in front of the player. */
  async function duplicateElement(elementId: string): Promise<void> {
    const item = hudModel({ pairing: link, edit: controller.state, plan, scene, alerts: [], ui }).layout.items.find((i) => i.elementId === elementId)
    if (item && item.kind !== 'model' && item.kind !== 'image' && item.kind !== 'audio') return
    const me = world.getPlayer()
    const where = me && control ? inFrontOf(control.camera, me.position.y, rootInverse()) : null
    const lift = item?.kind === 'image' ? 1.2 : item?.kind === 'audio' ? 1 : 0
    const position = where
      ? {
          x: where.position.x,
          y: lift ? Math.round((where.position.y + lift) * 100) / 100 : where.position.y,
          z: where.position.z,
        }
      : undefined
    const r = await api.duplicateElement(elementId, position ? { mode: 'instance', position } : { mode: 'instance' })
    if (r.ok) pushAlert(duplicatedAlert(item?.name ?? ''))
    else pushAlert(r.message ? { kind: 'error', text: r.message } : failureAlert(r.reason))
  }

  /** The element in the current snapshot, by id. */
  function elementOf(elementId: string): Record<string, unknown> | undefined {
    const lists = [scene?.images, scene?.models, scene?.videos] as Array<Array<Record<string, unknown>> | undefined>
    return lists.flatMap((l) => l ?? []).find((e) => e.sk === elementId)
  }

  /** Opens (or closes) an object's click editor, starting from the action it has (LIV-126). */
  function openClick(elementId: string): void {
    if (ui.clickFor === elementId) return setUi({ clickFor: null, clickDraft: null, clickError: null })
    const el = elementOf(elementId)
    if (!el) return
    setUi({ clickFor: elementId, clickDraft: clickDraftOf(el.clickEvent), clickError: null, clearing: null, typing: null })
  }

  /** Move sends visitors to where this player stands now. */
  function useMySpot(): void {
    const me = world.getPlayer()
    if (!me || !ui.clickDraft) return
    setUi({ clickDraft: { ...ui.clickDraft, kind: 'move', position: standingSpot(me.position, rootInverse()) }, clickError: null })
  }

  /** Saves the click action; the world runs it once the feed brings the element back. */
  async function saveClick(): Promise<void> {
    const elementId = ui.clickFor
    const draft = ui.clickDraft
    if (!elementId || !draft) return
    const c = clickFromDraft(draft)
    if (!c.ok) return setUi({ clickError: c.error })
    const name = hudModel({ pairing: link, edit: controller.state, plan, scene, alerts: [], ui }).layout.items.find((i) => i.elementId === elementId)?.name ?? ''
    const r = await api.setClick(elementId, c.value)
    if (r.ok) {
      setUi({ clickFor: null, clickDraft: null, clickError: null })
      pushAlert(alertClickSaved(name, c.value))
    } else if (r.reason === 'invalid' && r.message) setUi({ clickError: r.message })
    else pushAlert(failureAlert(r.reason))
  }

  /** The scene library's images, for a screen's off image (LIV-54). */
  async function loadImages(): Promise<void> {
    const id = sceneId()
    if (!id) return
    setUi({ imageList: null })
    const r = await api.listLibrary(id)
    if (r.ok) setUi({ imageList: offImageChoices(r.value) })
    else {
      setUi({ imageList: [], imagePicking: null })
      pushAlert(loadFailureAlert(r.reason))
    }
  }

  /** The community streams this scene may show, for the fallback lists (LIV-163). */
  async function loadCommunity(): Promise<void> {
    setUi({ communityList: null })
    const r = await api.listCommunityStreams()
    if (r.ok) setUi({ communityList: r.value })
    else {
      setUi({ communityList: [] })
      pushAlert(loadFailureAlert(r.reason))
    }
  }

  /** Saves a screen's fallback list after one edit; the new list arrives with the next snapshot. */
  async function saveFallbacks(elementId: string, op: { add?: string; remove?: string; up?: string; down?: string }): Promise<void> {
    const id = sceneId()
    const v = (scene?.videos ?? []).find((x) => x.sk === elementId)
    if (!id || !v) return
    await request(api.setFallbacks(id, elementId, editFallbacks(fallbacksOf(v as Record<string, unknown>), op)))
  }

  /** The screen shows the chosen image when nothing plays ('' clears it); the change arrives with the next snapshot. */
  async function chooseImage(elementId: string, imageId: string): Promise<void> {
    const id = sceneId()
    const url = imageId ? (ui.imageList ?? []).find((i) => i.id === imageId)?.url : ''
    if (!id || url === undefined) return
    if (await request(api.setOffImage(id, elementId, url))) setUi({ imagePicking: null })
  }

  /** A Schedule-mode screen's showings for the Streams panel (LIV-87). */
  async function loadShowings(elementId: string): Promise<void> {
    const r = await api.listShowings(elementId)
    if (ui.showingsFor !== elementId) return // closed or switched while loading
    if (r.ok) setUi({ showingList: r.value })
    else {
      setUi({ showingList: [], showingsFor: null })
      pushAlert(loadFailureAlert(r.reason))
    }
  }

  /** Delay, end or play a showing; players get the change with the next showings Virvi sends. */
  async function controlShowing(showingId: string, c: ShowControl): Promise<void> {
    const title = (ui.showingList ?? []).find((s) => s.id === showingId)?.title ?? ''
    const r = await api.controlShowing(showingId, c, DELAY_STEP_MINUTES)
    if (r.ok) pushAlert(showControlAlert(c, title))
    else pushAlert(r.message ? { kind: 'error', text: r.message } : failureAlert(r.reason))
    if (ui.showingsFor) void loadShowings(ui.showingsFor)
  }

  /** While a showings list is open, redraw now and then so "On now, 9 min left" keeps counting. */
  let showingsTicking = false
  function tickShowings(): void {
    if (showingsTicking) return
    showingsTicking = true
    setTimeout(function tick() {
      if (!ui.showingsFor) {
        showingsTicking = false
        return
      }
      redraw()
      setTimeout(tick, SHOWINGS_REDRAW_MS)
    }, SHOWINGS_REDRAW_MS)
  }

  // ── Open Mic stage crew panel (LIV-288) ──────────────────────────────

  let openMicSelectedId: string | null = null
  let openMicTicking = false

  async function loadOpenMic(preferredSessionId?: string): Promise<void> {
    const id = sceneId()
    if (!id) return
    const listRes = await api.listOpenMic(id)
    if (!listRes.ok) {
      setUi({ openMicSessions: ui.openMicSessions ?? [] })
      pushAlert(loadFailureAlert(listRes.reason))
      return
    }
    const sessions = listRes.value.sessions
    const chosenId =
      (preferredSessionId && sessions.some((s) => s.id === preferredSessionId) ? preferredSessionId : null) ??
      (openMicSelectedId && sessions.some((s) => s.id === openMicSelectedId) ? openMicSelectedId : null) ??
      pickOpenMicSession(sessions)?.id ??
      null
    openMicSelectedId = chosenId
    if (!chosenId) {
      setUi({ openMicSessions: sessions, openMicConsole: null, openMicClockOffsetMs: 0, openMicCueTargetSlotId: null })
      return
    }
    const consoleRes = await api.getOpenMicConsole(chosenId)
    if (!consoleRes.ok) {
      setUi({ openMicSessions: sessions })
      pushAlert(loadFailureAlert(consoleRes.reason))
      return
    }
    const parsedServer = parseIsoTime(consoleRes.value.serverNow)
    const clockOffsetMs = Number.isNaN(parsedServer) ? 0 : parsedServer - Date.now()
    const targetStillExists = ui.openMicCueTargetSlotId && consoleRes.value.slots.some((s) => s.id === ui.openMicCueTargetSlotId)
    setUi({
      openMicSessions: sessions,
      openMicConsole: consoleRes.value,
      openMicClockOffsetMs: clockOffsetMs,
      openMicCueTargetSlotId: targetStillExists ? ui.openMicCueTargetSlotId : null,
    })
  }

  function tickOpenMic(): void {
    if (openMicTicking) return
    openMicTicking = true
    let ticks = 0
    setTimeout(function tick() {
      if (ui.panel !== 'open_mic' || link.status !== 'linked') {
        openMicTicking = false
        return
      }
      ticks += 1
      if (ui.openMicConsole?.slots.some((s) => s.status === 'live')) redraw()
      if (ticks % OPEN_MIC_REFRESH_TICKS === 0 && !ui.openMicBusy) void loadOpenMic(openMicSelectedId ?? undefined)
      setTimeout(tick, OPEN_MIC_TICK_MS)
    }, OPEN_MIC_TICK_MS)
  }

  async function selectOpenMicSession(delta: -1 | 1): Promise<void> {
    const sessions = ui.openMicSessions ?? []
    if (sessions.length < 2 || ui.openMicBusy) return
    const cur = sessions.findIndex((s) => s.id === (openMicSelectedId ?? ui.openMicConsole?.session.id))
    const nextIdx = cur < 0 ? 0 : (cur + delta + sessions.length) % sessions.length
    await loadOpenMic(sessions[nextIdx].id)
  }

  async function quickStartOpenMic(): Promise<void> {
    const id = sceneId()
    if (!id || ui.openMicBusy) return
    setUi({ openMicBusy: true })
    try {
      const r = await api.createOpenMicSeries(id, {
        title: 'Open Mic Night',
        frequency: 'once',
        startsAt: formatIsoTime(Date.now()),
        durationMinutes: 120,
        maxSetMinutes: 10,
        minSetMinutes: 5,
        defaultSetMinutes: 10,
        signupClosesAtStart: false,
        requireApproval: false,
        occurrenceCount: 1,
      })
      if (!r.ok) {
        pushAlert(r.message ? { kind: 'error', text: r.message } : failureAlert(r.reason))
        return
      }
      const firstId = r.value.sessions?.[0]?.id
      if (firstId) await api.setOpenMicSessionStatus(firstId, 'soundcheck')
      pushAlert({ kind: 'info', text: 'Started Open Mic Night' })
      await loadOpenMic(firstId)
    } finally {
      setUi({ openMicBusy: false })
    }
  }

  async function runOpenMicAction(call: () => Promise<ApiResult<unknown>>, successText?: string): Promise<void> {
    if (!ui.openMicConsole || ui.openMicBusy) return
    setUi({ openMicBusy: true })
    try {
      const r = await call()
      if (r.ok) {
        if (successText) pushAlert({ kind: 'info', text: successText })
      } else {
        pushAlert(r.message ? { kind: 'error', text: r.message } : failureAlert(r.reason))
      }
    } finally {
      setUi({ openMicBusy: false })
    }
    await loadOpenMic(ui.openMicConsole?.session.id)
  }

  async function loadPresets(): Promise<void> {
    const id = sceneId()
    if (!id) return
    const r = await api.getScene(id)
    if (r.ok) setUi({ presets: r.value.presets })
  }

  async function loadTab(tab: HudUi['tab']): Promise<void> {
    const id = sceneId()
    if (!id || tab === 'link') return
    if (tab === 'library') {
      setUi({ library: null })
      const r = await api.listLibrary(id)
      if (!r.ok) pushAlert(loadFailureAlert(r.reason))
      const isAudioEntry = (e: { kind: string; contentType?: unknown; name?: string }) =>
        e.kind === 'media' && ((typeof e.contentType === 'string' && e.contentType.startsWith('audio/')) || /\.(mp3|ogg|wav|m4a|aac)$/i.test(e.name ?? ''))
      const entries: AssetEntry[] = r.ok
        ? r.value
            .filter((e) => e.url && (e.kind === 'model' || isAudioEntry(e)))
            .map((e) =>
              isAudioEntry(e)
                ? { id: e.id, name: `♪ ${e.name || 'Sound'}`, src: e.url, source: 'library', kind: 'audio' }
                : { id: e.id, name: e.name || 'Model', src: e.url, source: 'library', kind: 'model' },
            )
        : []
      setUi({ library: entries })
    } else {
      setUi({ catalog: null })
      const r = await api.listCatalog(ui.query)
      if (!r.ok) pushAlert(loadFailureAlert(r.reason))
      const entries: AssetEntry[] = r.ok
        ? r.value.assets
            .filter((a) => a.cdnUrl)
            .map((a) => ({ id: a.id, name: a.name || 'Model', src: a.cdnUrl!, source: 'catalog' }))
        : []
      setUi({ catalog: entries })
    }
  }

  async function place(): Promise<void> {
    const me = world.getPlayer()
    const presetId = typeof scene?.sk === 'string' ? scene.sk : ''
    const list = ui.tab === 'library' ? ui.library : ui.tab === 'catalog' ? ui.catalog : null
    const entry: AssetEntry | undefined =
      ui.tab === 'link'
        ? { id: 'link', name: 'Model', src: ui.linkUrl.trim(), source: 'link' }
        : list?.find((e) => e.id === ui.chosen)
    if (!me || !control || !entry || !presetId || ui.placing) return
    setUi({ placing: true })
    await placeAsset({
      api,
      sceneId: sceneId(),
      presetId,
      entry,
      transform: inFrontOf(control.camera, me.position.y, rootInverse()),
      alert: pushAlert,
    })
    setUi({ placing: false })
  }

  // ── edit mode and input ──────────────────────────────────────────────

  const ray = () => {
    const c = control!
    const pointer = c.pointer.locked
      ? null
      : {
          x: c.pointer.coords.x,
          y: c.pointer.coords.y,
          aspect: c.screen.width / (c.screen.height || 1),
        }
    return pointerRay(c.camera, pointer)
  }

  /** A click on a Virvi node while editing: select it, or (already selected) grab it. */
  const onNodeClick = (key: string) => {
    if (!control) return
    if (controller.state.selectedKey === key) controller.pointerDown(null, ray())
    else controller.select(key)
  }

  function setEditing(on: boolean): void {
    if (!on && controller.done() === 'dirty') return // the bar asks Save or Revert first
    if (on && !gizmo) {
      gizmo = new Gizmo(
        {
          create: (type, data) => app.create(type as 'prim', data) as unknown as GizmoNode,
          add: (n) => app.add(n),
          remove: (n) => app.remove(n),
        },
        {
          down: (h) => control && controller.pointerDown(h, ray()),
          enter: (h) => gizmo?.highlight(h),
          leave: () => gizmo?.highlight(null),
        },
      )
    }
    hooks.setEditing(on, onNodeClick)
    setUi({ editing: on, typing: null })
  }

  /** One key into the field being typed (the keyboard, or the exact-value panel's on-screen keys). */
  function typeInto(prop: string, text: string): boolean {
    const typing = ui.typing
    if (!typing) return false
    const isAxis = typing.target === 'x' || typing.target === 'y' || typing.target === 'z'
    const r = typeKey(typing.text, prop, text, isAxis ? 'number' : 'text')
    if (r.action === 'cancel') setUi({ typing: null })
    else if (r.action === 'commit') {
      setUi({ typing: null })
      if (isAxis) {
        const v = Number(r.text)
        if (r.text.trim() && Number.isFinite(v)) controller.setValue(typing.target as Axis, v)
      } else {
        setUi({ query: r.text })
        void loadTab('catalog')
      }
    } else setUi({ typing: { target: typing.target, text: r.text } })
    return true
  }

  function bindControl(): HControl {
    const c = app.control()
    c.keyL.onPress = () => {
      if (!ui.editing || ui.typing) return
      controller.cycleLock()
      return true
    }
    c.onButtonPress = (prop, text) => typeInto(prop, text)
    return c
  }

  world.on('command', (e) => {
    const me = world.getPlayer()
    if (!visible || link.status !== 'linked' || !me || e.playerId !== me.id) return
    const text = chatCommandText(e)
    const trimmed = text?.trim() ?? ''
    if (!trimmed) return
    // Open Mic backstage chat from Hyperfy chat: `/virvi <message>` while Open Mic panel is open
    if (ui.panel === 'open_mic' && ui.openMicConsole) {
      void runOpenMicAction(
        () => api.openMicSendMessage(ui.openMicConsole!.session.id, { kind: 'chat', body: trimmed, slotId: ui.openMicCueTargetSlotId }),
        'Backstage message sent',
      )
      return
    }
    const entry = chatEntry(trimmed)
    if (!entry) return
    // A link while a click editor is open fills that in (LIV-126)
    if (entry.tab === 'link' && ui.clickFor && ui.clickDraft) {
      setUi({ panel: 'layout', clickDraft: clickDraftWithLink(ui.clickDraft, entry.linkUrl), clickError: null })
      return
    }
    if (entry.tab === 'link')
      setUi({ panel: 'assets', tab: 'link', linkUrl: entry.linkUrl, chosen: null, typing: null })
    else {
      setUi({ panel: 'assets', tab: 'catalog', query: entry.query, chosen: null, typing: null })
      void loadTab('catalog')
    }
  })

  hooks.onPlan((prev, next, sc) => {
    if (link.status === 'linked') for (const a of alertsFromSnapshot(scene, sc)) pushAlert(a)
    scene = sc
    plan = next
    controller.onSnapshot(prev, next)
    redraw()
  })

  app.on('update', () => {
    const me = world.getPlayer()
    const allowed = !!me && (!!me.admin || !!me.builder)
    if (allowed !== visible) {
      if (!allowed && ui.editing) {
        controller.revert()
        controller.done()
        hooks.setEditing(false, onNodeClick)
        ui = { ...ui, editing: false, typing: null }
      }
      if (!allowed) {
        // Demoted: drop the link, so this browser stops renewing a pass it may no longer use.
        pairing?.stop()
        pairing = null
        renewWaiter?.(null)
        renewWaiter = null
        linkAttempt = 0
        link = { status: 'idle' }
        ui = { ...ui, linking: false, panel: null }
      }
      visible = allowed
      if (visible && !control) control = bindControl()
      redraw()
    }
    if (!visible || !control) return
    if (controller.state.dragging) {
      if (!control.mouseLeft.down || control.mouseLeft.released) controller.pointerUp()
      else controller.pointerMove(ray())
    }
  })
}
