import { captionAt, captionLangs, checkCaptionTracks, nextCaptionLang, parseCaptions, type CaptionCue, type CaptionTrack } from '@virvixr/shared'
import type { EntityHandle, TransformData, VirviPlatformAdapter } from '@virvixr/shared'
import { add, eulerDegreesToQuat, rotateVector } from '../transform/math.js'

export { checkCaptionTracks }

/**
 * Captions on video screens (LIV-42). A screen playing videos that have caption tracks gets a CC button under its
 * bottom-right corner; each press moves the visitor's choice on (off, then each language, then off) for every screen in
 * the scene, and the line for the video's current time shows along the screen's bottom edge. Needs the adapter's
 * setText, getVideoPosition and fetchText; without any of them, screens show no captions.
 */
const CHECK_S = 0.25
/** A file that couldn't be read is tried again after this long. */
const RETRY_MS = 30_000
const BUTTON = { w: 0.9, h: 0.28 }

export interface CaptionScreen {
  /** The screen's entity now (an ad slot may swap it). */
  entity: () => EntityHandle
  place: TransformData
  tracks: () => CaptionTrack[]
  /** The video playing now, or null (an ad, or nothing). */
  video: () => string | null
  /** Seconds into it, when the screen knows (a scheduled showing's clock); else the player is asked. */
  seconds?: () => number | null
}

type Shown = CaptionScreen & { line: EntityHandle; plate: EntityHandle; label: EntityHandle; text: string }

/** Offset `local` (screen-local metres) from the screen's centre, turned with it. */
function at(place: TransformData, local: { x: number; y: number; z: number }): TransformData {
  return { position: add(place.position, rotateVector(eulerDegreesToQuat(place.rotation), local)), rotation: place.rotation, scale: { x: 1, y: 1, z: 1 } }
}

export function ccLabel(lang: string | null, tracks: readonly CaptionTrack[]): string {
  if (!lang) return 'CC off'
  return `CC ${tracks.find((t) => t.lang === lang)?.label ?? lang}`
}

export class ScreenCaptions {
  lang: string | null = null
  private readonly shown = new Map<string, Shown>()
  private readonly files = new Map<string, CaptionCue[]>()
  private readonly loading = new Set<string>()
  private readonly failedAt = new Map<string, number>()
  private since = 0
  private ticking = false

  constructor(private readonly adapter: VirviPlatformAdapter, private readonly now: () => number = Date.now) {}

  /** Whether this platform can show captions at all. */
  get supported(): boolean {
    const a = this.adapter
    return !!(a.setText && a.getVideoPosition && a.fetchText)
  }

  has(key: string): boolean {
    return this.shown.has(key)
  }

  attach(key: string, screen: CaptionScreen): void {
    this.detach(key)
    if (!this.supported || !screen.tracks().length) return
    const a = this.adapter
    const { x: w, y: h } = { x: Math.abs(screen.place.scale.x), y: Math.abs(screen.place.scale.y) }
    const line = a.createEntity()
    a.setTransform(line, at(screen.place, { x: 0, y: -h / 2 + h * 0.1, z: -0.02 }))
    const plate = a.createEntity()
    const plateAt = at(screen.place, { x: w / 2 - BUTTON.w / 2, y: -h / 2 - BUTTON.h / 2 - 0.03, z: -0.01 })
    a.setTransform(plate, { ...plateAt, scale: { x: BUTTON.w, y: BUTTON.h, z: 1 } })
    a.setSolidShape?.(plate, 'plane', { r: 0.06, g: 0.07, b: 0.1 })
    a.setCollider(plate, { type: 'box' })
    const label = a.createEntity()
    a.setTransform(label, at(screen.place, { x: w / 2 - BUTTON.w / 2, y: -h / 2 - BUTTON.h / 2 - 0.03, z: -0.02 }))
    a.setText!(label, ccLabel(this.lang, screen.tracks()), { fontSize: 1.2 })
    a.onPointerDown(plate, { hoverText: 'Captions' }, () => this.cycle(screen.tracks()))
    this.shown.set(key, { ...screen, line, plate, label, text: '' })
    // Start following the video's position now, so the first report after it starts is caught
    a.getVideoPosition!(screen.entity())
    this.watch()
  }

  detach(key: string): void {
    const s = this.shown.get(key)
    if (!s) return
    this.shown.delete(key)
    this.adapter.removePointerEvents(s.plate)
    for (const e of [s.line, s.plate, s.label]) this.adapter.destroyEntity(e)
  }

  private cycle(tracks: readonly CaptionTrack[]): void {
    this.lang = nextCaptionLang(captionLangs(tracks), this.lang)
    for (const s of this.shown.values()) this.adapter.setText!(s.label, ccLabel(this.lang, s.tracks()), { fontSize: 1.2 })
    this.refresh()
  }

  private watch(): void {
    if (this.ticking) return
    this.ticking = true
    const tick = (dt: number) => {
      this.since += dt
      if (this.since < CHECK_S) return
      this.since = 0
      if (!this.shown.size) {
        this.ticking = false
        this.adapter.unregisterSystem(tick)
        return
      }
      this.refresh()
    }
    this.adapter.registerSystem(tick)
  }

  /** The text each screen shows now. */
  refresh(): void {
    for (const s of this.shown.values()) {
      const text = this.lineFor(s)
      if (text === s.text) continue
      s.text = text
      // Fontsize in proportion to the screen, as the showings sign
      this.adapter.setText!(s.line, text, { fontSize: Math.min(4, Math.max(1, Math.abs(s.place.scale.y) * 0.8)) })
    }
  }

  private lineFor(s: Shown): string {
    if (!this.lang) return ''
    const video = s.video()
    const track = video ? s.tracks().find((t) => t.video === video && t.lang === this.lang) : undefined
    if (!track) return ''
    const cues = this.cuesOf(track.src)
    const seconds = s.seconds ? s.seconds() : this.adapter.getVideoPosition!(s.entity())
    return cues && seconds !== null ? captionAt(cues, seconds * 1000) : ''
  }

  private cuesOf(src: string): CaptionCue[] | null {
    const got = this.files.get(src)
    if (got) return got
    if (this.loading.has(src) || this.now() - (this.failedAt.get(src) ?? -Infinity) < RETRY_MS) return null
    this.loading.add(src)
    this.adapter.fetchText!(src)
      .then((text) => {
        const parsed = parseCaptions(text)
        this.files.set(src, parsed.ok ? parsed.cues : [])
      })
      .catch(() => this.failedAt.set(src, this.now()))
      .finally(() => this.loading.delete(src))
    return null
  }
}
