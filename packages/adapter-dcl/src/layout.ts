import { storedFrame } from './frames.js'

/** One placed copy of a layout element, for selecting directly from the HUD Layout window. */
export type HUDLayoutInstance = {
  id: string
  customId?: string | null
  position?: { x: number; y: number; z: number }
}

/** One row of the HUD's Scene Layout panel. `copies` is how many instances the element has in the scene. */
export type HUDLayoutItem = {
  id: string
  name: string
  type: string
  enabled: boolean
  copies: number
  /** Placed instances of this element (in preset order), for selecting directly from Layout. */
  instances?: HUDLayoutInstance[]
  /** What clicking the item does (LIV-126); null for nothing. */
  click: import('@virvixr/shared').ClickEvent | null
  /** Its frame (LIV-129), kept while switched off; null for none. Images and video screens only. */
  frame: import('@virvixr/shared').FrameSettings | null
}

function parsePosition(raw: any): { x: number; y: number; z: number } | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const x = Number(raw.x)
  const y = Number(raw.y)
  const z = Number(raw.z)
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return undefined
  return { x, y, z }
}

function extractInstances(raw: any): HUDLayoutInstance[] {
  if (!Array.isArray(raw)) return []
  const out: HUDLayoutInstance[] = []
  for (const inst of raw) {
    if (!inst || typeof inst !== 'object' || typeof inst.id !== 'string' || !inst.id) continue
    const pos = parsePosition(inst.position)
    out.push({
      id: inst.id,
      ...(typeof inst.customId === 'string' && inst.customId.trim() ? { customId: inst.customId.trim() } : {}),
      ...(pos ? { position: pos } : {}),
    })
  }
  return out
}

/**
 * A layout row from a preset element. An element update returns the row without its instances,
 * so the count and instances fall back to the previous row's (LIV-12).
 */
export function toLayoutItem(el: any, previous?: HUDLayoutItem): HUDLayoutItem {
  const hasInstances = Array.isArray(el?.instances)
  const instances = hasInstances ? extractInstances(el.instances) : previous?.instances
  const copies = hasInstances ? el.instances.length : previous?.copies ?? 0
  const click = el?.clickEvent !== undefined ? (el.clickEvent && el.clickEvent.type ? el.clickEvent : null) : previous?.click ?? null
  const props = el?.properties && typeof el.properties === 'object' ? el.properties : undefined
  const frame = props ? storedFrame(props.frame) : previous?.frame ?? null
  return {
    id: el.id,
    name: el.name,
    type: el.type,
    enabled: el.enabled !== false,
    copies,
    ...(instances && instances.length > 0 ? { instances } : {}),
    click,
    frame,
  }
}

export function withCopies(list: HUDLayoutItem[], elementId: string, copies: number): HUDLayoutItem[] {
  return list.map((el) => (el.id === elementId ? { ...el, copies, ...(copies === 0 ? { instances: undefined } : {}) } : el))
}

export interface PageSlice<T> {
  items: T[]
  page: number
  totalPages: number
  /** 1-based start index of the current slice (0 when empty). */
  start: number
  /** 1-based end index of the current slice (0 when empty). */
  end: number
  total: number
}

/** Slices `items` into a clamped page of size `pageSize` so HUD lists stay responsive and within DCL's UI budget. */
export function paginate<T>(items: readonly T[], page: number, pageSize: number): PageSlice<T> {
  const total = items.length
  const size = Math.max(1, Math.floor(pageSize))
  if (total === 0) return { items: [], page: 0, totalPages: 1, start: 0, end: 0, total: 0 }
  const totalPages = Math.max(1, Math.ceil(total / size))
  const safePage = Math.max(0, Math.min(totalPages - 1, Math.floor(Number.isFinite(page) ? page : 0)))
  const offset = safePage * size
  const slice = items.slice(offset, offset + size)
  return {
    items: slice,
    page: safePage,
    totalPages,
    start: offset + 1,
    end: offset + slice.length,
    total,
  }
}

/** Returns the instance id closest to `playerPos` (or the first instance when positions are unknown). */
export function nearestInstanceId(
  instances: readonly HUDLayoutInstance[],
  playerPos: { x: number; y: number; z: number } | null | undefined,
): string | null {
  if (instances.length === 0) return null
  if (!playerPos) return instances[0].id
  let bestId = instances[0].id
  let bestDistSq = Infinity
  for (const inst of instances) {
    if (!inst.position) continue
    const dx = inst.position.x - playerPos.x
    const dy = inst.position.y - playerPos.y
    const dz = inst.position.z - playerPos.z
    const d2 = dx * dx + dy * dy + dz * dz
    if (d2 < bestDistSq) {
      bestDistSq = d2
      bestId = inst.id
    }
  }
  return bestId
}

/** Short label for one copy in the Layout copy picker, e.g. `#1 (24, 40)` or `Stage (80, 96)`. */
export function formatInstanceChoice(inst: HUDLayoutInstance, index: number): string {
  const tag = inst.customId ? inst.customId : `#${index + 1}`
  if (!inst.position) return tag
  return `${tag} (${Math.round(inst.position.x)}, ${Math.round(inst.position.z)})`
}

const nameOf = (name: string) => name || 'Unnamed'

/** The confirmation for "remove every copy, keep the element" (the dashboard's Delete all). */
export function clearCopiesPrompt(item: { name: string; copies: number }): string {
  const what = item.copies === 1 ? 'the only copy' : `all ${item.copies} copies`
  return `Remove ${what} of ${nameOf(item.name)}? The element stays. This can't be undone.`
}

export const DUPLICABLE_TYPES = new Set(['model', 'image', 'sound'])

export function clearedMessage(name: string, deleted: number): string {
  if (deleted === 0) return `${nameOf(name)} had no copies left`
  return `Removed ${deleted} ${deleted === 1 ? 'copy' : 'copies'} of ${nameOf(name)}`
}

export function duplicatedMessage(name: string): string {
  return `Placed a copy of ${nameOf(name)} in front of you`
}
