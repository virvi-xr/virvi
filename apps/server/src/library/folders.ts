/**
 * Pure validation and tree helpers for user-owned My Library folders and subfolders.
 */

export const FOLDER_NAME_MAX = 80
export const MAX_FOLDER_DEPTH = 10
export const MAX_MOVE_BATCH = 500

export interface FolderRef {
  id: string
  parentId: string | null
  name?: string
}

const CONTROL_CHARS = /[\x00-\x1f\x7f]/
const SLASH_CHARS = /[/\\]/

export function validateFolderName(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'Folder name is required' }
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, error: 'Folder name cannot be empty' }
  if (trimmed.length > FOLDER_NAME_MAX) {
    return { ok: false, error: `Folder name must be ${FOLDER_NAME_MAX} characters or fewer` }
  }
  if (CONTROL_CHARS.test(trimmed)) {
    return { ok: false, error: 'Folder name cannot contain control characters' }
  }
  if (SLASH_CHARS.test(trimmed)) {
    return { ok: false, error: 'Folder name cannot contain slashes (/ or \\)' }
  }
  if (trimmed === '.' || trimmed === '..') {
    return { ok: false, error: 'Folder name cannot be "." or ".."' }
  }
  return { ok: true, value: trimmed }
}

/**
 * Returns the 1-based depth of a folder placed directly under `parentId`
 * (`parentId === null` => depth 1; child of a depth-1 folder => depth 2).
 */
export function depthUnderParent(parentId: string | null, byId: ReadonlyMap<string, FolderRef>): number {
  let depth = 1
  let cur = parentId
  const seen = new Set<string>()
  while (cur) {
    if (seen.has(cur)) return Infinity
    seen.add(cur)
    const node = byId.get(cur)
    if (!node) break
    depth++
    cur = node.parentId
  }
  return depth
}

/** True when reparenting `folderId` under `targetParentId` would introduce a cycle. */
export function wouldCreateCycle(
  folderId: string,
  targetParentId: string | null,
  byId: ReadonlyMap<string, FolderRef>,
): boolean {
  if (!targetParentId) return false
  if (targetParentId === folderId) return true
  let cur: string | null = targetParentId
  const seen = new Set<string>()
  while (cur) {
    if (cur === folderId) return true
    if (seen.has(cur)) return true
    seen.add(cur)
    cur = byId.get(cur)?.parentId ?? null
  }
  return false
}

/** Maximum depth of the subtree rooted at `folderId` (0 if leaf, 1 if direct children only, etc.). */
export function subtreeHeight(folderId: string, folders: readonly FolderRef[]): number {
  const children = new Map<string, string[]>()
  for (const f of folders) {
    if (!f.parentId) continue
    const list = children.get(f.parentId)
    if (list) list.push(f.id)
    else children.set(f.parentId, [f.id])
  }
  const visited = new Set<string>()
  const walk = (id: string): number => {
    if (visited.has(id)) return 0
    visited.add(id)
    const kids = children.get(id)
    if (!kids || kids.length === 0) return 0
    let best = 0
    for (const kid of kids) best = Math.max(best, 1 + walk(kid))
    return best
  }
  return walk(folderId)
}

/** Computes a human-readable POSIX-style folder path (`/` for root, `/Buildings/Exterior` for nested). */
export function computeFolderPath(
  folderId: string | null,
  byId: ReadonlyMap<string, { id: string; parentId: string | null; name: string }>,
): string {
  if (!folderId) return '/'
  const parts: string[] = []
  let cur: string | null = folderId
  const seen = new Set<string>()
  while (cur) {
    if (seen.has(cur)) break
    seen.add(cur)
    const node = byId.get(cur)
    if (!node) break
    parts.push(node.name)
    cur = node.parentId
  }
  if (parts.length === 0) return '/'
  parts.reverse()
  return `/${parts.join('/')}`
}

/** Case-insensitive sibling name collision check within the same parent folder. */
export function hasSiblingNameCollision(
  folders: readonly { id: string; parentId: string | null; name: string }[],
  parentId: string | null,
  name: string,
  excludeFolderId?: string,
): boolean {
  const needle = name.trim().toLowerCase()
  return folders.some(
    (f) =>
      f.id !== excludeFolderId
      && (f.parentId ?? null) === (parentId ?? null)
      && f.name.trim().toLowerCase() === needle,
  )
}
