/**
 * Click rules in Hyperfy (LIV-196): how many clicks the server half passes on to Virvi per visitor. A short burst,
 * then a few a second, like Virvi's own limit for Decentraland's room.
 */
export const RULE_CLICK_BURST = 5
export const RULE_CLICK_PER_SECOND = 3

export class RuleClickLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>()

  /** True when this visitor's click may go to Virvi now. */
  take(playerId: string, now: number): boolean {
    const b = this.buckets.get(playerId) ?? { tokens: RULE_CLICK_BURST, at: now }
    b.tokens = Math.min(RULE_CLICK_BURST, b.tokens + ((now - b.at) / 1000) * RULE_CLICK_PER_SECOND)
    b.at = now
    const ok = b.tokens >= 1
    if (ok) b.tokens -= 1
    this.buckets.set(playerId, b)
    if (this.buckets.size > 500) for (const k of [...this.buckets.keys()].slice(0, 250)) this.buckets.delete(k)
    return ok
  }
}

/** A per-person rule's change (LIV-196 `for: 'clicker'`): Virvi answers the click with these for that visitor alone. */
export interface LocalRuleAction { type: string; elementId: string }

/** The scene's lists of elements, the ones a rule can show or hide. */
const LISTS = ['videos', 'images', 'models', 'sounds'] as const
type Scene = Partial<Record<(typeof LISTS)[number], Array<{ sk?: unknown; enabled?: unknown }>>> & Record<string, unknown>

function elementsOf(scene: Scene | null): Map<string, { sk?: unknown; enabled?: unknown }> {
  const out = new Map<string, { sk?: unknown; enabled?: unknown }>()
  for (const k of LISTS) for (const el of scene?.[k] ?? []) if (typeof el?.sk === 'string') out.set(el.sk, el)
  return out
}

/**
 * What one visitor's per-person rules showed or hid, as in Decentraland's core: nothing is saved, and the next snapshot
 * that changes an element (or drops it, as a preset switch does) ends that visitor's override of it.
 */
export class LocalShown {
  private shown = new Map<string, boolean>()

  /** Applies show, hide and toggle; returns whether anything changed. Unknown elements and other actions are skipped. */
  apply(actions: unknown, scene: Scene | null): boolean {
    if (!Array.isArray(actions)) return false
    const els = elementsOf(scene)
    let changed = false
    for (const a of actions as LocalRuleAction[]) {
      const el = a && typeof a.elementId === 'string' ? els.get(a.elementId) : undefined
      if (!el || (a.type !== 'show' && a.type !== 'hide' && a.type !== 'toggle')) continue
      const now = this.shown.get(a.elementId) ?? el.enabled !== false
      const next = a.type === 'show' ? true : a.type === 'hide' ? false : !now
      if (next !== now) changed = true
      // Back to what the server says: no override left to keep
      if (next === (el.enabled !== false)) this.shown.delete(a.elementId)
      else this.shown.set(a.elementId, next)
    }
    return changed
  }

  /** A new snapshot: the server's word wins again for every element it changed or dropped. */
  sync(prev: Scene | null, next: Scene | null): void {
    if (this.shown.size === 0) return
    const before = elementsOf(prev)
    const after = elementsOf(next)
    for (const sk of [...this.shown.keys()]) {
      const a = after.get(sk)
      if (!a || JSON.stringify(a) !== JSON.stringify(before.get(sk))) this.shown.delete(sk)
    }
  }

  /** The scene as this visitor sees it. */
  view<S extends Scene | null>(scene: S): S {
    if (!scene || this.shown.size === 0) return scene
    const out: Scene = { ...scene }
    for (const k of LISTS) {
      const list = scene[k]
      if (list) out[k] = list.map((el) => (typeof el?.sk === 'string' && this.shown.has(el.sk) ? { ...el, enabled: this.shown.get(el.sk) } : el))
    }
    return out as S
  }
}
