/**
 * In-world notices (LIV-30): the visitor's own notices, one at a time, each for a while, oldest first. Pure, so it's
 * unit-tested. The same text twice within a minute (two rooms, a resend) shows once; at most a few wait.
 */
export const NOTICE_SHOW_MS = 12_000
const REPEAT_MS = 60_000
const MAX_WAITING = 3

export interface Notice { kind: string; text: string }

export class NoticeQueue {
  private waiting: Notice[] = []
  private current: { notice: Notice; until: number } | null = null
  private seen = new Map<string, number>()

  add(n: Notice, now: number): void {
    const last = this.seen.get(n.text)
    if (last !== undefined && now - last < REPEAT_MS) return
    this.seen.set(n.text, now)
    for (const [t, at] of this.seen) if (now - at >= REPEAT_MS) this.seen.delete(t)
    this.waiting.push(n)
    if (this.waiting.length > MAX_WAITING) this.waiting.shift()
  }

  /** The notice to show now, moving on when its time is up. */
  shown(now: number): Notice | null {
    if (this.current && now >= this.current.until) this.current = null
    if (!this.current && this.waiting.length) this.current = { notice: this.waiting.shift()!, until: now + NOTICE_SHOW_MS }
    return this.current?.notice ?? null
  }

  /** The visitor closed it. */
  dismiss(): void {
    this.current = null
  }
}
