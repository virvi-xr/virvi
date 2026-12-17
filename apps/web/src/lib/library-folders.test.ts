import { describe, it, expect } from 'vitest'
import {
  buildFolderTree,
  directSubfolders,
  flattenedFolderOptions,
  folderBreadcrumb,
  folderItemCounts,
  folderPathLabel,
  subtreeFolderIds,
  type LibraryFolder,
} from './library-folders'

const SAMPLE: LibraryFolder[] = [
  { id: 'f-b', parentId: null, name: 'Props' },
  { id: 'f-a', parentId: null, name: 'Architecture' },
  { id: 'f-a2', parentId: 'f-a', name: 'Interior' },
  { id: 'f-a1', parentId: 'f-a', name: 'Exterior' },
  { id: 'f-a1a', parentId: 'f-a1', name: 'Roofs' },
]

describe('library-folders web helpers', () => {
  it('builds a sorted nested folder tree', () => {
    const tree = buildFolderTree(SAMPLE)
    expect(tree.map((n) => n.folder.name)).toEqual(['Architecture', 'Props'])
    expect(tree[0].children.map((n) => n.folder.name)).toEqual(['Exterior', 'Interior'])
    expect(tree[0].children[0].children.map((n) => n.folder.name)).toEqual(['Roofs'])
    expect(tree[0].children[0].children[0].depth).toBe(2)
  })

  it('computes breadcrumbs, path labels, and direct subfolders', () => {
    expect(folderBreadcrumb(SAMPLE, 'f-a1a').map((f) => f.name)).toEqual(['Architecture', 'Exterior', 'Roofs'])
    expect(folderPathLabel(SAMPLE, 'f-a1a')).toBe('Architecture / Exterior / Roofs')
    expect(folderPathLabel(SAMPLE, null)).toBe('')
    expect(directSubfolders(SAMPLE, null).map((f) => f.name)).toEqual(['Architecture', 'Props'])
    expect(directSubfolders(SAMPLE, 'f-a').map((f) => f.name)).toEqual(['Exterior', 'Interior'])
  })

  it('collects subtree folder ids and rolls up direct and recursive item counts', () => {
    expect([...subtreeFolderIds(SAMPLE, 'f-a')].sort()).toEqual(['f-a', 'f-a1', 'f-a1a', 'f-a2'])

    const items = [
      { folderId: null },
      { folderId: 'f-a' },
      { folderId: 'f-a1a' },
      { folderId: 'f-a1a' },
      { folderId: 'f-b' },
      { folderId: 'deleted-or-unknown' },
    ]
    const { direct, recursive } = folderItemCounts(SAMPLE, items)
    expect(direct.get(null)).toBe(2) // null + unknown treated as root
    expect(direct.get('f-a')).toBe(1)
    expect(direct.get('f-a1')).toBeUndefined()
    expect(direct.get('f-a1a')).toBe(2)
    expect(recursive.get('f-a')).toBe(3)
    expect(recursive.get('f-a1')).toBe(2)
    expect(recursive.get('f-a1a')).toBe(2)
    expect(recursive.get('f-b')).toBe(1)
  })

  it('builds flattened destination options excluding forbidden subtrees', () => {
    const exclude = subtreeFolderIds(SAMPLE, 'f-a1')
    const opts = flattenedFolderOptions(SAMPLE, exclude)
    expect(opts.map((o) => o.label)).toEqual([
      'My Library (Root)',
      'Architecture',
      'Architecture / Interior',
      'Props',
    ])
  })
})
