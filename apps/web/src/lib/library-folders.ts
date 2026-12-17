export interface LibraryFolder {
  id: string
  parentId: string | null
  name: string
  createdAt?: string
  updatedAt?: string
}

export interface FolderTreeNode {
  folder: LibraryFolder
  depth: number
  children: FolderTreeNode[]
}

export interface FolderOption {
  id: string | null
  label: string
  path: string
  depth: number
}

const byNameAsc = (a: LibraryFolder, b: LibraryFolder) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })

/** Builds a sorted tree of root folders and nested subfolders. */
export function buildFolderTree(folders: readonly LibraryFolder[]): FolderTreeNode[] {
  const byId = new Map<string, LibraryFolder>()
  const childrenMap = new Map<string | null, LibraryFolder[]>()
  for (const f of folders) byId.set(f.id, f)
  for (const f of folders) {
    const parent = f.parentId && byId.has(f.parentId) ? f.parentId : null
    const list = childrenMap.get(parent)
    if (list) list.push(f)
    else childrenMap.set(parent, [f])
  }
  const visited = new Set<string>()
  const build = (parentId: string | null, depth: number): FolderTreeNode[] => {
    const kids = [...(childrenMap.get(parentId) ?? [])].sort(byNameAsc)
    const out: FolderTreeNode[] = []
    for (const folder of kids) {
      if (visited.has(folder.id)) continue
      visited.add(folder.id)
      out.push({ folder, depth, children: build(folder.id, depth + 1) })
    }
    return out
  }
  return build(null, 0)
}

/** Direct child folders of `parentId` (`null` for top-level folders), sorted alphabetically. */
export function directSubfolders(folders: readonly LibraryFolder[], parentId: string | null): LibraryFolder[] {
  const known = new Set(folders.map((f) => f.id))
  return folders
    .filter((f) => {
      const normalizedParent = f.parentId && known.has(f.parentId) ? f.parentId : null
      return normalizedParent === (parentId ?? null)
    })
    .sort(byNameAsc)
}

/** Ordered breadcrumb trail from top-level folder down to `folderId`. */
export function folderBreadcrumb(folders: readonly LibraryFolder[], folderId: string | null): LibraryFolder[] {
  if (!folderId) return []
  const byId = new Map(folders.map((f) => [f.id, f]))
  const trail: LibraryFolder[] = []
  const seen = new Set<string>()
  let cur: string | null = folderId
  while (cur) {
    if (seen.has(cur)) break
    seen.add(cur)
    const f = byId.get(cur)
    if (!f) break
    trail.push(f)
    cur = f.parentId
  }
  trail.reverse()
  return trail
}

/** Human-readable path like `Buildings / Exterior` (empty string for root). */
export function folderPathLabel(folders: readonly LibraryFolder[], folderId: string | null): string {
  return folderBreadcrumb(folders, folderId)
    .map((f) => f.name)
    .join(' / ')
}

/** Set containing `folderId` and every nested descendant folder ID. */
export function subtreeFolderIds(folders: readonly LibraryFolder[], folderId: string): Set<string> {
  const children = new Map<string, string[]>()
  for (const f of folders) {
    if (!f.parentId) continue
    const list = children.get(f.parentId)
    if (list) list.push(f.id)
    else children.set(f.parentId, [f.id])
  }
  const out = new Set<string>()
  const stack = [folderId]
  while (stack.length > 0) {
    const id = stack.pop()!
    if (out.has(id)) continue
    out.add(id)
    for (const kid of children.get(id) ?? []) stack.push(kid)
  }
  return out
}

/** Computes direct and recursive (including subfolders) item counts per folder ID (and `root` for unfiled). */
export function folderItemCounts(
  folders: readonly LibraryFolder[],
  items: readonly { folderId?: string | null }[],
): { direct: Map<string | null, number>; recursive: Map<string, number> } {
  const known = new Set(folders.map((f) => f.id))
  const direct = new Map<string | null, number>()
  for (const item of items) {
    const key = item.folderId && known.has(item.folderId) ? item.folderId : null
    direct.set(key, (direct.get(key) ?? 0) + 1)
  }
  const tree = buildFolderTree(folders)
  const recursive = new Map<string, number>()
  const walk = (node: FolderTreeNode): number => {
    let total = direct.get(node.folder.id) ?? 0
    for (const child of node.children) total += walk(child)
    recursive.set(node.folder.id, total)
    return total
  }
  for (const root of tree) walk(root)
  return { direct, recursive }
}

/** Flattened list of destination folder options for pickers (root + indented subfolders). */
export function flattenedFolderOptions(
  folders: readonly LibraryFolder[],
  excludeIds?: ReadonlySet<string>,
): FolderOption[] {
  const out: FolderOption[] = [{ id: null, label: 'My Library (Root)', path: '/', depth: 0 }]
  const tree = buildFolderTree(folders)
  const walk = (nodes: FolderTreeNode[], prefix: string[]) => {
    for (const node of nodes) {
      if (excludeIds?.has(node.folder.id)) continue
      const nextPrefix = [...prefix, node.folder.name]
      out.push({
        id: node.folder.id,
        label: nextPrefix.join(' / '),
        path: `/${nextPrefix.join('/')}`,
        depth: node.depth + 1,
      })
      walk(node.children, nextPrefix)
    }
  }
  walk(tree, [])
  return out
}
