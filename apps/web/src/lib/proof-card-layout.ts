export interface IdentityCardLayoutPrefs {
  order: string[]
  collapsed: string[]
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const STORAGE_PREFIX = 'virvi.identity.cards.v1:'

export function identityCardPrefsKey(userId: string | null | undefined): string {
  const normalized = typeof userId === 'string' ? userId.trim() : ''
  return `${STORAGE_PREFIX}${normalized || 'anon'}`
}

function dedupeStrings(values: readonly unknown[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const v of values) {
    if (typeof v !== 'string') continue
    const s = v.trim()
    if (!s || seen.has(s)) continue
    seen.add(s)
    out.push(s)
  }
  return out
}

/**
 * Orders items according to a persisted ID order.
 * - IDs present in `orderIds` appear first in that relative order.
 * - Unknown/stale IDs in `orderIds` are ignored.
 * - New items not yet in `orderIds` are appended in their incoming order.
 */
export function applyIdentityOrder<T extends { id: string }>(
  items: readonly T[],
  orderIds: readonly string[],
): T[] {
  if (items.length <= 1 || orderIds.length === 0) return [...items]
  const byId = new Map<string, T>()
  for (const item of items) {
    byId.set(item.id, item)
  }

  const ordered: T[] = []
  const placed = new Set<string>()
  for (const id of orderIds) {
    if (placed.has(id)) continue
    const item = byId.get(id)
    if (item) {
      ordered.push(item)
      placed.add(id)
    }
  }
  for (const item of items) {
    if (!placed.has(item.id)) {
      ordered.push(item)
      placed.add(item.id)
    }
  }
  return ordered
}

/**
 * Moves `id` up (`delta = -1`) or down (`delta = 1`) by one position within `currentIds`.
 */
export function moveIdentity(currentIds: readonly string[], id: string, delta: -1 | 1): string[] {
  const next = [...currentIds]
  const index = next.indexOf(id)
  if (index === -1) return next
  const target = index + delta
  if (target < 0 || target >= next.length) return next
  const [item] = next.splice(index, 1)
  next.splice(target, 0, item)
  return next
}

/**
 * Moves `draggedId` to `targetId`'s index within `currentIds` (drag-and-drop reorder).
 */
export function reorderIdentity(
  currentIds: readonly string[],
  draggedId: string,
  targetId: string,
): string[] {
  const next = [...currentIds]
  if (draggedId === targetId) return next
  const fromIndex = next.indexOf(draggedId)
  const toIndex = next.indexOf(targetId)
  if (fromIndex === -1 || toIndex === -1) return next
  const [item] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, item)
  return next
}

export function toggleCollapsed(collapsedIds: readonly string[], id: string): string[] {
  const clean = dedupeStrings(collapsedIds)
  if (clean.includes(id)) {
    return clean.filter((entry) => entry !== id)
  }
  return [...clean, id]
}

export function setCollapsedState(
  collapsedIds: readonly string[],
  id: string,
  collapsed: boolean,
): string[] {
  const clean = dedupeStrings(collapsedIds)
  const has = clean.includes(id)
  if (collapsed && !has) return [...clean, id]
  if (!collapsed && has) return clean.filter((entry) => entry !== id)
  return clean
}

export function collapseAllIdentities(ids: readonly string[]): string[] {
  return dedupeStrings(ids)
}

export function expandAllIdentities(): string[] {
  return []
}

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export function readIdentityCardPrefs(
  userId: string | null | undefined,
  storage?: StorageLike | null,
): IdentityCardLayoutPrefs {
  const store = resolveStorage(storage)
  if (!store) return { order: [], collapsed: [] }
  try {
    const raw = store.getItem(identityCardPrefsKey(userId))
    if (!raw) return { order: [], collapsed: [] }
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return { order: [], collapsed: [] }
    const rec = parsed as Record<string, unknown>
    return {
      order: Array.isArray(rec.order) ? dedupeStrings(rec.order) : [],
      collapsed: Array.isArray(rec.collapsed) ? dedupeStrings(rec.collapsed) : [],
    }
  } catch {
    return { order: [], collapsed: [] }
  }
}

export function writeIdentityCardPrefs(
  userId: string | null | undefined,
  prefs: IdentityCardLayoutPrefs,
  storage?: StorageLike | null,
): void {
  const store = resolveStorage(storage)
  if (!store) return
  try {
    const payload: IdentityCardLayoutPrefs = {
      order: dedupeStrings(prefs.order),
      collapsed: dedupeStrings(prefs.collapsed),
    }
    store.setItem(identityCardPrefsKey(userId), JSON.stringify(payload))
  } catch {
    // Ignore quota or privacy-mode storage errors
  }
}
