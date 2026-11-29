/**
 * BEATs in Hyperfy (LIV-193). The server half asks Virvi for the world's scene's BEAT and its current code (the world
 * key stays there), and sends each visitor their own card: how long they still have to stay, then, once they've been
 * here for the BEAT's minimum time, the code to claim with on virvi.io (a QR code and a link). Plain classes and
 * functions; app.ts wires them to the sandbox.
 */
import type { HyperfyBeat } from '@virvixr/shared'
import type { ScriptFetch, ScriptSetTimeout } from './poller.js'

/** Server half to one visitor: their BEAT card, or null for none. */
export const BEAT_CARD = 'virvi:beat'
export type BeatCard =
  | { status: 'waiting'; beatId: string; name: string; minutesLeft: number }
  | { status: 'ready'; beatId: string; name: string; claimUrl: string; qrUrl: string }

/** How soon to ask again: with a BEAT, just after its code changes (5 to 30 s); with none, every minute; after a failure, 30 s. */
export const BEAT_POLL = { minMs: 5_000, maxMs: 30_000, idleMs: 60_000, failMs: 30_000 } as const

export interface BeatPollerOptions {
  feedUrl: string
  worldKey: string
  fetch: ScriptFetch
  setTimeout: ScriptSetTimeout
  onBeat: (beat: HyperfyBeat | null) => void
}

const isBeat = (v: unknown): v is HyperfyBeat => {
  const b = v as Partial<HyperfyBeat> | null
  return !!b && typeof b === 'object' && typeof b.id === 'string' && typeof b.name === 'string' && typeof b.claimUrl === 'string' &&
    typeof b.qrUrl === 'string' && typeof b.minPresentSeconds === 'number'
}

/**
 * Polls GET /api/hyperfy/beat. Every answer goes to onBeat (the code changes each time). A failed request keeps the
 * last BEAT (its code stays good for about a minute and a half); a refused key or a gone scene clears it.
 */
export class BeatPoller {
  private running = false
  constructor(private readonly opts: BeatPollerOptions) {}

  start(): void {
    if (this.running) return
    this.running = true
    void this.poll()
  }

  stop(): void {
    this.running = false
  }

  private async poll(): Promise<void> {
    if (!this.running) return
    const { feedUrl, worldKey, fetch, setTimeout, onBeat } = this.opts
    let res: Awaited<ReturnType<ScriptFetch>>
    let body: unknown
    try {
      res = await fetch(`${feedUrl}/api/hyperfy/beat`, { headers: { Authorization: `Bearer ${worldKey}` } })
      if (res?.ok) body = await res.json()
    } catch {
      res = undefined
    }
    if (!this.running) return
    let delay: number = BEAT_POLL.failMs
    if (res?.ok && body && typeof body === 'object' && 'beat' in body) {
      const beat = (body as { beat: unknown }).beat
      if (isBeat(beat)) {
        onBeat(beat)
        const r = typeof beat.refreshInMs === 'number' ? beat.refreshInMs + 500 : BEAT_POLL.maxMs
        delay = Math.min(BEAT_POLL.maxMs, Math.max(BEAT_POLL.minMs, r))
      } else {
        onBeat(null)
        delay = BEAT_POLL.idleMs
      }
    } else if (res && (res.status === 401 || res.status === 404)) {
      onBeat(null)
      delay = BEAT_POLL.idleMs
    }
    setTimeout(() => void this.poll(), delay)
  }
}

/** When each visitor arrived (server half). Visitors already here when the app starts count from then. */
export class BeatPresence {
  private readonly since = new Map<string, number>()

  enter(playerId: string, now: number): void {
    if (!this.since.has(playerId)) this.since.set(playerId, now)
  }

  leave(playerId: string): void {
    this.since.delete(playerId)
  }

  players(): string[] {
    return [...this.since.keys()]
  }

  /** The visitor's card for `beat` at `now`: waiting until they've been here for its minimum time, then ready. */
  cardFor(playerId: string, beat: HyperfyBeat | null, now: number): BeatCard | null {
    if (!beat) return null
    const since = this.since.get(playerId)
    if (since === undefined) return null
    const left = beat.minPresentSeconds * 1000 - (now - since)
    if (left > 0) return { status: 'waiting', beatId: beat.id, name: beat.name, minutesLeft: Math.max(1, Math.ceil(left / 60_000)) }
    return { status: 'ready', beatId: beat.id, name: beat.name, claimUrl: beat.claimUrl, qrUrl: beat.qrUrl }
  }
}

/** The card's words. */
export function beatCardText(card: BeatCard): { title: string; body: string } {
  const title = `Earn the ${card.name} BEAT`
  if (card.status === 'waiting') {
    const m = card.minutesLeft
    return { title, body: `Stay ${m === 1 ? 'about 1 more minute' : `about ${m} more minutes`} to earn it.` }
  }
  return { title, body: 'Scan the code with your phone, or claim it on virvi.io.' }
}

/** Whether the card has to be drawn again: anything but a ready card's QR and link changed (those are swapped in place). */
export function beatCardLayout(card: BeatCard | null): string {
  if (!card) return ''
  return card.status === 'waiting' ? `w:${card.beatId}:${card.minutesLeft}` : `r:${card.beatId}`
}
