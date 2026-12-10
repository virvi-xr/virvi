/**
 * The Virvi app for Hyperfy 0.16. Hyperfy runs this script once on the world's server and once in each
 * visitor's browser, with only its sandbox globals (world, app, fetch, props, setTimeout, Matrix4).
 * - Server: long-polls Virvi's scene feed with the world key, passes each new snapshot to every client, and
 *   records visits. Visitors' browsers never talk to Virvi.
 * - Client: renders the snapshot's plan as nodes under the app root. Each node's local transform is the Virvi
 *   transform, so the app's own placement and scale in the world carry the whole scene; the root is never moved.
 * - HUD (client, admins and builders only): links the player to Virvi, then edits the scene with Virvi's REST API.
 *   Hosted worlds link through the server half, which asks the image to vouch for its players (`app.virviVouch`,
 *   server only; the world secret stays in Node); self-run worlds pair from the browser with a code.
 */
import type { CaptionTrack, HyperfyFeedResponse, SerializedScene, ShowingInstance } from '@virvixr/shared'
import { widgetEvents, WIDGET_CLICK_EVENT, WIDGET_EVENT, type WidgetEvent } from './widget-events.js'
import { LocalShown, RuleClickLimiter } from './rule-clicks.js'
import { clickHandler, renderedItem } from './edit/controller.js'
import { runHud } from './hud/client.js'
import { runLinkRelay } from './link-relay.js'
import { diffPlans, planScene, type RenderItem } from './plan.js'
import { FeedPoller } from './poller.js'
import { newSeekState, scheduledSign, scheduledView, seekAction, signLayout, virviClockOffset, type ScheduledView, type SeekState } from './showings.js'
import type { AppProps, ClientEditHooks, HApp, HNode, HWorld, Matrix4Ctor, ScriptFetch, ScriptSetTimeout } from './sandbox.js'
import { MODEL_TURN, toHyperfyTransform, toVirviPosition, worldToLocal, type HyperfyTransform } from './transform.js'
import type { VirviTransform } from './virvi-api.js'
import { VisitRecorder } from './visits.js'
import { CaptionChoice, CaptionFiles, captionLayout, captionLine, captionTracksOf, ccLayout, ccText } from './captions.js'
import { stripColliders } from './colliders.js'
import { BEAT_CARD, BeatPoller, BeatPresence, type BeatCard } from './beats.js'
import { BeatCardView } from './beat-card-view.js'
import type { UiNode } from './hud/view.js'
import type { HyperfyBeat } from '@virvixr/shared'

declare const world: HWorld
declare const app: HApp
declare const fetch: ScriptFetch
declare const setTimeout: ScriptSetTimeout
declare const props: AppProps
declare const Matrix4: Matrix4Ctor
declare const Vector3: new (x: number, y: number, z: number) => { toArray(): number[] }
declare const uuid: () => string

const SCENE = 'virvi:scene'
/** A feed answer as the server half passes it on: plus Virvi's clock minus the world's shared clock (ms), if known. */
type SceneMessage = HyperfyFeedResponse & { clockOffsetMs?: number }

type V3 = { x: number; y: number; z: number }
const closeV = (a: V3, b: V3) => Math.abs(a.x - b.x) < 1e-4 && Math.abs(a.y - b.y) < 1e-4 && Math.abs(a.z - b.z) < 1e-4
const sameTransform = (a: VirviTransform, b: VirviTransform) =>
  closeV(a.position, b.position) && closeV(a.rotation, b.rotation) && closeV(a.scale, b.scale)
const HELLO = 'virvi:hello'
/** A visitor clicked an item a click rule starts from (LIV-196): client to the server half, which tells Virvi. */
const RULE_CLICK = 'virvi:rule-click'
/** Per-person rules' answer (LIV-196), sent to the visitor who clicked. */
const RULE_LOCAL = 'virvi:rule-local'
/** How often playlist and scheduled screens are checked (Hyperfy's video node has no "ended" event). */
const PLAYLIST_CHECK_MS = 500
/** A video stopped within this many seconds of its end has ended. */
const END_SLACK_S = 0.5

/** Stopped at its end: not paused partway, nor not started yet (still loading, or autoplay blocked). */
const videoEnded = (node: HNode) =>
  node.playing === false &&
  typeof node.duration === 'number' &&
  node.duration > 0 &&
  typeof node.time === 'number' &&
  node.time >= node.duration - END_SLACK_S
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((s, i) => s === b[i])

app.configure([
  { key: 'feedUrl', type: 'text', label: 'Virvi feed URL', initial: 'https://api.virvi.io' },
  { key: 'worldKey', type: 'text', label: 'Virvi world key', initial: '' },
])

if (world.isServer) runServer()
else runHud(runClient(), { app, world, fetch, setTimeout, props, Matrix4, uuid })

function runServer(): void {
  const feedUrl = (props.feedUrl || 'https://api.virvi.io').trim().replace(/\/+$/, '')
  const worldKey = (props.worldKey || '').trim()
  runLinkRelay({ app, world, setTimeout, vouch: app.virviVouch })
  if (!worldKey) {
    console.log('[virvi] set this app\'s world key (from Virvi: Connect your own Hyperfy world)')
    return
  }
  let latest: SceneMessage | null = null
  let serverWidgets: Map<string, WidgetEvent> | null = null

  new FeedPoller({
    feedUrl,
    worldKey,
    fetch,
    setTimeout,
    onSnapshot: (r) => {
      // Pinned to the world's shared clock here, so visitors' own clocks don't matter (scheduled showings).
      latest = typeof r.serverTime === 'number' ? { ...r, clockOffsetMs: virviClockOffset(r.serverTime, world.getTime()) } : r
      app.send(SCENE, latest)
      serverWidgets = announceWidgets(serverWidgets, r.scene)
    },
  }).start()

  // BEATs in Hyperfy (LIV-193): each visitor gets their own card, with the code once they've stayed long enough
  const presence = new BeatPresence()
  for (const p of world.getPlayers()) presence.enter(p.id, Date.now())
  let beat: HyperfyBeat | null = null
  const sendCard = (playerId: string) => app.sendTo(playerId, BEAT_CARD, presence.cardFor(playerId, beat, Date.now()))
  new BeatPoller({
    feedUrl,
    worldKey,
    fetch,
    setTimeout,
    onBeat: (b) => {
      beat = b
      for (const id of presence.players()) sendCard(id)
    },
  }).start()
  world.on('enter', (e) => presence.enter(e.playerId, Date.now()))
  world.on('leave', (e) => presence.leave(e.playerId))

  app.on(HELLO, (_data, playerId) => {
    if (!playerId) return
    if (latest) app.sendTo(playerId, SCENE, latest)
    presence.enter(playerId, Date.now())
    sendCard(playerId)
  })

  // Click rules (LIV-196): the world key stays here; each visitor may send a few clicks a second
  const clicks = new RuleClickLimiter()
  app.on(RULE_CLICK, (data, playerId) => {
    const elementId = data && typeof data === 'object' ? (data as { elementId?: unknown }).elementId : undefined
    if (typeof elementId !== 'string' || !elementId || !clicks.take(String(playerId ?? ''), Date.now())) return
    void fetch(`${feedUrl}/api/hyperfy/rule-click`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${worldKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ elementId }),
    })
      .then((r) => (r?.ok ? r.json() : null))
      // Per-person rules' show and hide go to the clicker alone
      .then((body: unknown) => {
        const local = (body as { local?: unknown } | null)?.local
        if (playerId && Array.isArray(local) && local.length) app.sendTo(playerId, RULE_LOCAL, local)
      })
      .catch(() => {})
  })

  const visits = new VisitRecorder({
    feedUrl,
    worldKey,
    fetch,
    setTimeout,
    now: () => Date.now(),
    // Positions go to Virvi in its own frame: world -> app-local (wherever the owner placed the app) -> z mirrored.
    getPlayers: () => {
      const inverse = new Matrix4().copy(app.matrixWorld).invert()
      return world.getPlayers().map((p) => ({ id: p.id, position: toVirviPosition(worldToLocal(p.position, inverse)) }))
    },
  })
  world.on('enter', (e) => visits.enter(e.playerId))
  world.on('leave', (e) => visits.leave(e.playerId))
  visits.start()
}

/** Widgets to the world's other apps (LIV-158): every widget on the first snapshot, then changes and Trigger presses. */
function announceWidgets(prev: Map<string, WidgetEvent> | null, scene: unknown): Map<string, WidgetEvent> {
  const { changes, clicks, next } = widgetEvents(prev, scene as { widgets?: unknown[] } | null)
  if (world.emit) {
    for (const e of changes) world.emit(WIDGET_EVENT, e)
    for (const e of clicks) world.emit(WIDGET_CLICK_EVENT, { id: e.id, customId: e.customId, name: e.name })
  }
  return next
}

export type { ClientEditHooks } from './sandbox.js'

function runClient(): ClientEditHooks {
  /**
   * `track`: for a playlist screen, the index of the playlist video it is showing. `view`/`seek`: for a scheduled
   * screen, what it is showing and its video's seeks.
   */
  type Shown = {
    item: RenderItem
    node: HNode | null
    track: number
    view?: ScheduledView
    seek?: SeekState
    /** Schedule mode: the countdown / now-showing sign over the screen, and what it says. */
    sign?: { node: HNode; label: HNode; value: string }
    /** Captions (LIV-42): the caption box and CC button over the screen, and the line showing. */
    cc?: { node: HNode; line: HNode; button: HNode; value: string }
  }
  let plan: RenderItem[] = []
  const shown = new Map<string, Shown>()
  /** Scheduled screens' showings by element id, and Virvi's clock minus the world's (from the latest snapshot). */
  let showings = new Map<string, ShowingInstance[]>()
  /** Scheduled screens' films' caption tracks (LIV-42), by element id. */
  let showingCaptions = new Map<string, CaptionTrack[]>()
  let clockOffsetMs: number | null = null
  const virviNow = () => (clockOffsetMs === null ? Date.now() : world.getTime() * 1000 + clockOffsetMs)
  const elementOf = (key: string) => key.slice(0, key.indexOf(':'))
  const viewOf = (item: RenderItem) => scheduledView(showings.get(elementOf(item.key)) ?? [], virviNow(), item.schedule?.holdingImage ?? '')
  /** Edit mode's drafts shown in place of the feed transform, by key, until restored. */
  const previews = new Map<string, VirviTransform>()
  let editing = false
  let select: (key: string) => void = () => {}
  const planListeners: Array<(prev: RenderItem[], next: RenderItem[], scene: SerializedScene | null) => void> = []

  /** Click sounds (LIV-126), one node per item, played where the item is. */
  const clickSounds = new Map<string, HNode>()
  const playClickSound = (item: RenderItem, src: string) => {
    let n = clickSounds.get(item.key)
    if (!n) {
      n = app.create('audio')
      n.position.fromArray(shownTransform(item).position)
      app.add(n)
      clickSounds.set(item.key, n)
    }
    n.src = src
    n.loop = false
    n.volume = 1
    n.play?.()
  }
  /** Moves the visitor to a spot in the scene: app-local, so through the app's own placement in the world. */
  const moveTo = (p: [number, number, number]) => {
    const e = app.matrixWorld.elements
    const w = [0, 1, 2].map((r) => e[r] * p[0] + e[4 + r] * p[1] + e[8 + r] * p[2] + e[12 + r])
    world.getPlayer()?.teleport?.(new Vector3(w[0], w[1], w[2]))
  }
  const setClick = (node: HNode, item: RenderItem) => {
    node.onPointerDown = clickHandler(item, editing, {
      select: (key) => select(key),
      open: (url) => world.open(url, true),
      sound: (src) => playClickSound(item, src),
      move: moveTo,
      rule: (elementId) => app.send(RULE_CLICK, { elementId }),
    })
  }

  /** Sets the Virvi transform as the node's local transform. Planes and sounds take no scale: a plane's Virvi
   * scale is its width and height (see `plane`), so scaling the node as well would size it twice. */
  const place = (node: HNode, item: RenderItem, t: HyperfyTransform = item.transform) => {
    const { position: p, rotation: r, scale: s } = t
    node.position.fromArray(p)
    node.rotation.set(r[0], r[1], r[2], 'YXZ')
    node.scale.fromArray(item.kind === 'model' ? s : [1, 1, 1])
    if (item.kind === 'video' || item.kind === 'image') {
      node.width = s[0]
      node.height = s[1]
    }
  }

  /** The transform to show: edit mode's draft if there is one, else the feed's. */
  const shownTransform = (item: RenderItem): HyperfyTransform => {
    const draft = previews.get(item.key)
    return draft ? toHyperfyTransform(draft) : item.transform
  }

  const plane = (type: 'video' | 'image', item: RenderItem, src = item.src): HNode => {
    const node = app.create(type)
    node.src = src
    // A Virvi plane is 1 m times its scale, so its scale is the plane's size
    node.width = item.width
    node.height = item.height
    node.fit = 'none'
    node.doubleside = true
    if (type === 'image') node.color = 'transparent'
    else {
      node.loop = item.loop
      node.volume = item.volume
    }
    return node
  }

  const add = (item: RenderItem, track = 0) => {
    const entry: Shown = { item, node: null, track }
    shown.set(item.key, entry)
    if (item.kind === 'model') {
      world
        .load('model', item.src)
        .then((model) => {
          if (shown.get(item.key) !== entry) return // removed or replaced while loading
          // The group carries the Virvi transform; the model turns inside it to face the way Decentraland shows it.
          stripColliders(model)
          const group = app.create('group')
          place(group, item, shownTransform(item))
          setClick(group, item)
          model.rotation.set(MODEL_TURN[0], MODEL_TURN[1], MODEL_TURN[2], 'YXZ')
          group.add(model)
          entry.node = group
          app.add(group)
        })
        .catch((err: unknown) => console.warn(`[virvi] model ${item.src} failed to load`, err))
      return
    }
    let node: HNode
    if (item.schedule) {
      const view = viewOf(item)
      entry.view = view
      watchScreens()
      updateSign(entry)
      if (view.type === 'none') return
      node = plane(view.type, item, view.src)
      if (view.type === 'video') {
        node.loop = false
        entry.seek = newSeekState()
      }
    } else if (item.kind === 'audio') {
      node = app.create('audio')
      node.src = item.src
      node.loop = item.loop
      node.volume = item.volume
    } else {
      node = plane(item.kind, item, item.playlist[track] ?? item.src)
    }
    place(node, item, shownTransform(item))
    setClick(node, item)
    entry.node = node
    app.add(node)
    node.play?.()
    if (item.playlist.length > 1) watchScreens()
    if (item.kind === 'video' && tracksOf(entry).length) addCaptions(entry)
  }

  const remove = (key: string) => {
    const entry = shown.get(key)
    if (!entry) return
    shown.delete(key)
    if (entry.node) app.remove(entry.node)
    if (entry.sign) app.remove(entry.sign.node)
    if (entry.cc) app.remove(entry.cc.node)
  }

  /** Captions (LIV-42): one choice for every screen, files read once, the line kept to the video's time. */
  const captionFiles = new CaptionFiles(fetch, () => Date.now())
  const captionChoice = new CaptionChoice()
  captionChoice.onChange(() => {
    for (const e of shown.values()) if (e.cc) e.cc.button.value = ccText(captionChoice.lang, tracksOf(e))
    showCaptions()
  })
  /** A screen's caption tracks: its playlist's, or for a scheduled screen, its showings' films'. */
  const tracksOf = (e: Shown): CaptionTrack[] => (e.item.schedule ? showingCaptions.get(elementOf(e.item.key)) ?? [] : e.item.captions)
  const addCaptions = (entry: Shown) => {
    const t = shownTransform(entry.item)
    const lay = captionLayout(t.scale[0], t.scale[1])
    const cc = ccLayout(t.scale[0], t.scale[1])
    const group = app.create('group')
    place(group, entry.item, t)
    const box = app.create('ui', {
      space: 'world', width: lay.width, height: lay.height, pivot: 'bottom-center', backgroundColor: null,
      padding: 8, justifyContent: 'flex-end', alignItems: 'center', pointerEvents: false,
    })
    box.position.fromArray(lay.position)
    const line = app.create('uitext', { value: '', color: '#ffffff', fontSize: lay.fontSize, textAlign: 'center', backgroundColor: null, padding: 6, borderRadius: 4 })
    box.add(line)
    const btn = app.create('ui', {
      space: 'world', width: cc.width, height: cc.height, pivot: 'top-right', backgroundColor: 'rgba(15, 17, 26, 0.85)',
      borderRadius: 6, justifyContent: 'center', alignItems: 'center',
    })
    btn.position.fromArray(cc.position)
    const label = app.create('uitext', { value: ccText(captionChoice.lang, tracksOf(entry)), color: '#ffffff', fontSize: cc.fontSize, fontWeight: 'bold' })
    btn.add(label)
    btn.onPointerDown = () => captionChoice.cycle(tracksOf(entry))
    group.add(box)
    group.add(btn)
    app.add(group)
    entry.cc = { node: group, line, button: label, value: '' }
    watchCaptions()
  }
  let captionsWatched = false
  const showCaptions = () => {
    let any = false
    for (const e of shown.values()) {
      if (!e.cc) continue
      any = true
      let video = e.item.playlist[e.track] ?? e.item.src
      let seconds = typeof e.node?.time === 'number' ? e.node.time : 0
      if (e.item.schedule) {
        // The film on the show's clock; nothing during an ad or while the sign (where the line goes) is up
        const view = viewOf(e.item)
        video = view.type === 'video' && !e.sign ? view.src : ''
        seconds = view.type === 'video' ? view.offset : 0
      }
      const text = captionLine(captionFiles, tracksOf(e), video, captionChoice.lang, seconds)
      if (text === e.cc.value) continue
      e.cc.value = text
      e.cc.line.value = text
      // No box behind an empty line
      e.cc.line.backgroundColor = text ? 'rgba(0, 0, 0, 0.75)' : null
    }
    return any
  }
  const watchCaptions = () => {
    if (captionsWatched) return
    captionsWatched = true
    const tick = () => {
      captionsWatched = showCaptions()
      if (captionsWatched) setTimeout(tick, 250)
    }
    setTimeout(tick, 250)
  }

  /** Writes a scheduled screen's sign (as Decentraland's), making it on first use and taking it down when it has nothing to say. */
  const updateSign = (entry: Shown) => {
    const text = scheduledSign(showings.get(elementOf(entry.item.key)) ?? [], virviNow()) ?? ''
    if (entry.sign?.value === text) return
    if (!text) {
      if (entry.sign) app.remove(entry.sign.node)
      entry.sign = undefined
      return
    }
    if (!entry.sign) {
      const t = shownTransform(entry.item)
      const lay = signLayout(t.scale[0], t.scale[1])
      // The group carries the screen's place and turn; the sign sits inside it near the screen's bottom edge
      const group = app.create('group')
      place(group, entry.item, t)
      const ui = app.create('ui', {
        space: 'world',
        width: lay.width,
        height: lay.height,
        pivot: 'bottom-center',
        backgroundColor: 'rgba(0, 0, 0, 0.6)',
        borderRadius: 8,
        padding: 8,
        justifyContent: 'center',
        alignItems: 'center',
        pointerEvents: false,
      })
      ui.position.fromArray(lay.position)
      const label = app.create('uitext', { value: text, color: '#ffffff', fontSize: lay.fontSize, fontWeight: 'bold', textAlign: 'center' })
      ui.add(label)
      group.add(ui)
      app.add(group)
      entry.sign = { node: group, label, value: text }
      return
    }
    entry.sign.label.value = text
    entry.sign.value = text
  }

  /** A scheduled screen changes picture when the show moves on, and keeps its video where the shared show is. */
  const checkScheduled = (entry: Shown) => {
    const view = viewOf(entry.item)
    if (view.key !== entry.view?.key) {
      remove(entry.item.key)
      add(entry.item)
      return
    }
    updateSign(entry)
    const { node, seek } = entry
    if (view.type !== 'video' || !node || !seek) return
    if (seekAction(seek, Date.now(), view.offset, view.duration, node)) node.time = view.offset
  }

  /**
   * Each playlist screen whose video has ended gets a fresh node for the next video (the last is followed by the
   * first); scheduled screens follow the clock.
   */
  let watching = false
  const checkScreens = () => {
    let any = false
    for (const entry of [...shown.values()]) {
      if (entry.item.schedule) {
        any = true
        checkScheduled(entry)
        continue
      }
      const { item, node, track } = entry
      if (item.playlist.length < 2 || !node) continue
      any = true
      if (!videoEnded(node)) continue
      remove(item.key)
      add(item, (track + 1) % item.playlist.length)
    }
    watching = any
    if (any) setTimeout(checkScreens, PLAYLIST_CHECK_MS)
  }
  const watchScreens = () => {
    if (watching) return
    watching = true
    setTimeout(checkScreens, PLAYLIST_CHECK_MS)
  }

  let clientWidgets: Map<string, WidgetEvent> | null = null
  /** This visitor's per-person rule overrides (LIV-196), and the last snapshot they apply to. */
  const localShown = new LocalShown()
  let lastSnapshot: SceneMessage | null = null
  app.on(RULE_LOCAL, (data) => {
    if (lastSnapshot && localShown.apply(data, lastSnapshot.scene as never)) render(lastSnapshot)
  })
  app.on(SCENE, (data) => {
    const r = data as SceneMessage
    localShown.sync((lastSnapshot?.scene ?? null) as never, (r?.scene ?? null) as never)
    lastSnapshot = r
    render(r)
  })
  function render(r: SceneMessage) {
    clientWidgets = announceWidgets(clientWidgets, r?.scene as { widgets?: unknown[] } | null)
    showings = new Map((r?.showings ?? []).map((s) => [s.elementId, s.showings]))
    showingCaptions = new Map((r?.showings ?? []).map((s) => [s.elementId, captionTracksOf(s.captions)]))
    if (typeof r?.clockOffsetMs === 'number') clockOffsetMs = r.clockOffsetMs
    let next: RenderItem[]
    try {
      next = planScene(localShown.view((r?.scene ?? null) as never))
    } catch (err) {
      return console.warn('[virvi] could not read the scene', err)
    }
    const d = diffPlans(plan, next)
    for (const key of d.remove) remove(key)
    for (const item of d.update) {
      // A screen that kept its playlist (moved, renamed, volume) stays on the video it was showing.
      const old = shown.get(item.key)
      const track = old && sameList(old.item.playlist, item.playlist) ? old.track : 0
      remove(item.key)
      add(item, track)
    }
    for (const item of d.add) add(item)
    // Scheduled screens whose films gained or lost captions (the picture itself didn't change)
    for (const e of shown.values()) {
      if (!e.item.schedule || !e.node) continue
      const has = tracksOf(e).length > 0
      if (has && !e.cc) addCaptions(e)
      else if (!has && e.cc) {
        app.remove(e.cc.node)
        e.cc = undefined
      }
    }
    // A preview ends with its item, or once the feed carries it (a save came back).
    for (const [key, t] of [...previews]) {
      const entry = shown.get(key)
      if (!entry || sameTransform(entry.item.virvi, t)) previews.delete(key)
    }
    const prev = plan
    plan = next
    for (const cb of planListeners) cb(prev, next, r?.scene ?? null)
  }

  const beatCard = new BeatCardView(
    { create: (type, data) => app.create(type, data) as unknown as UiNode, add: (n) => app.add(n), remove: (n) => app.remove(n) },
    (url) => world.open(url, true),
  )
  app.on(BEAT_CARD, (data) => beatCard.render((data as BeatCard | null) ?? null))

  app.send(HELLO, null)

  return {
    setEditing(on, onSelect) {
      editing = on
      select = onSelect
      for (const { item, node } of shown.values()) if (node) setClick(node, item)
    },
    items: () => new Map([...shown.values()].map(({ item }) => [item.key, renderedItem(item)])),
    preview(key, t) {
      const entry = shown.get(key)
      if (!entry) return
      previews.set(key, t)
      if (entry.node) place(entry.node, entry.item, toHyperfyTransform(t))
    },
    restore(key) {
      previews.delete(key)
      const entry = shown.get(key)
      if (entry?.node) place(entry.node, entry.item)
    },
    onPlan(cb) {
      planListeners.push(cb)
    },
  }
}
