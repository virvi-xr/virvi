import { describe, expect, it } from 'vitest'
import {
  applyIdentityOrder,
  collapseAllIdentities,
  expandAllIdentities,
  identityCardPrefsKey,
  moveIdentity,
  readIdentityCardPrefs,
  reorderIdentity,
  setCollapsedState,
  toggleCollapsed,
  writeIdentityCardPrefs,
  type StorageLike,
} from './proof-card-layout'

function createMemoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
    },
  }
}

describe('proof-card-layout', () => {
  it('applies persisted order, ignores stale IDs, and appends newly created identities', () => {
    const items = [
      { id: 'a', name: 'Alpha' },
      { id: 'b', name: 'Beta' },
      { id: 'c', name: 'Gamma' },
      { id: 'd', name: 'Delta' },
    ]
    const ordered = applyIdentityOrder(items, ['c', 'missing', 'a', 'c'])
    expect(ordered.map((x) => x.id)).toEqual(['c', 'a', 'b', 'd'])
  })

  it('moves identities up and down within bounds', () => {
    expect(moveIdentity(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c'])
    expect(moveIdentity(['a', 'b', 'c'], 'b', 1)).toEqual(['a', 'c', 'b'])
    expect(moveIdentity(['a', 'b', 'c'], 'a', -1)).toEqual(['a', 'b', 'c'])
    expect(moveIdentity(['a', 'b', 'c'], 'c', 1)).toEqual(['a', 'b', 'c'])
    expect(moveIdentity(['a', 'b', 'c'], 'unknown', 1)).toEqual(['a', 'b', 'c'])
  })

  it('reorders identities via drag-and-drop in both directions', () => {
    expect(reorderIdentity(['a', 'b', 'c', 'd'], 'a', 'c')).toEqual(['b', 'c', 'a', 'd'])
    expect(reorderIdentity(['a', 'b', 'c', 'd'], 'd', 'b')).toEqual(['a', 'd', 'b', 'c'])
    expect(reorderIdentity(['a', 'b', 'c'], 'b', 'b')).toEqual(['a', 'b', 'c'])
    expect(reorderIdentity(['a', 'b', 'c'], 'missing', 'a')).toEqual(['a', 'b', 'c'])
  })

  it('toggles, sets, collapses all, and expands all cleanly', () => {
    expect(toggleCollapsed([], 'a')).toEqual(['a'])
    expect(toggleCollapsed(['a', 'b'], 'a')).toEqual(['b'])
    expect(setCollapsedState(['a'], 'b', true)).toEqual(['a', 'b'])
    expect(setCollapsedState(['a', 'b'], 'b', true)).toEqual(['a', 'b'])
    expect(setCollapsedState(['a', 'b'], 'a', false)).toEqual(['b'])
    expect(collapseAllIdentities(['a', 'b', 'a'])).toEqual(['a', 'b'])
    expect(expandAllIdentities()).toEqual([])
  })

  it('round-trips preferences per user and handles malformed or failing storage safely', () => {
    const store = createMemoryStorage()
    expect(readIdentityCardPrefs('user-1', store)).toEqual({ order: [], collapsed: [] })

    writeIdentityCardPrefs('user-1', { order: ['b', 'a', 'b'], collapsed: ['a'] }, store)
    expect(readIdentityCardPrefs('user-1', store)).toEqual({ order: ['b', 'a'], collapsed: ['a'] })
    expect(readIdentityCardPrefs('user-2', store)).toEqual({ order: [], collapsed: [] })

    store.data.set(identityCardPrefsKey('user-1'), '{not valid json')
    expect(readIdentityCardPrefs('user-1', store)).toEqual({ order: [], collapsed: [] })

    const brokenStore: StorageLike = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('quota')
      },
    }
    expect(readIdentityCardPrefs('user-1', brokenStore)).toEqual({ order: [], collapsed: [] })
    expect(() => writeIdentityCardPrefs('user-1', { order: ['a'], collapsed: [] }, brokenStore)).not.toThrow()
  })
})
