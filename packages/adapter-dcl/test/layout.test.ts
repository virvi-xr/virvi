import { describe, it, expect } from 'vitest'
import {
  toLayoutItem, clearCopiesPrompt, clearedMessage, duplicatedMessage, DUPLICABLE_TYPES,
  withCopies, paginate, nearestInstanceId, formatInstanceChoice,
} from '../src/layout.js'

describe('toLayoutItem', () => {
  it('counts the element’s copies and preserves instance metadata', () => {
    const el = {
      id: 'e1', name: 'Poster', type: 'image', enabled: true,
      instances: [{ id: 'a', position: { x: 10, y: 2, z: 20 } }, { id: 'b', customId: 'east' }, { id: 'c' }],
    }
    expect(toLayoutItem(el)).toEqual({
      id: 'e1', name: 'Poster', type: 'image', enabled: true, copies: 3,
      instances: [{ id: 'a', position: { x: 10, y: 2, z: 20 } }, { id: 'b', customId: 'east' }, { id: 'c' }],
      click: null, frame: null,
    })
  })

  it('keeps the previous count and instances when the response has no instances (an element update returns the row only)', () => {
    const before = toLayoutItem({ id: 'e1', name: 'Poster', type: 'image', instances: [{ id: 'a' }, { id: 'b' }] })
    expect(toLayoutItem({ id: 'e1', name: 'Poster', type: 'image', enabled: false }, before)).toMatchObject({
      enabled: false, copies: 2, instances: [{ id: 'a' }, { id: 'b' }],
    })
    expect(toLayoutItem({ id: 'e2', name: 'New', type: 'model' })).toMatchObject({ enabled: true, copies: 0 })
  })
})

describe('paginate', () => {
  it('slices items into clamped pages with 1-based range info', () => {
    const nums = Array.from({ length: 25 }, (_, i) => i + 1)
    expect(paginate(nums, 0, 10)).toEqual({ items: nums.slice(0, 10), page: 0, totalPages: 3, start: 1, end: 10, total: 25 })
    expect(paginate(nums, 2, 10)).toEqual({ items: nums.slice(20, 25), page: 2, totalPages: 3, start: 21, end: 25, total: 25 })
    expect(paginate(nums, 99, 10).page).toBe(2)
    expect(paginate(nums, -3, 10).page).toBe(0)
    expect(paginate([], 0, 10)).toEqual({ items: [], page: 0, totalPages: 1, start: 0, end: 0, total: 0 })
  })
})

describe('nearestInstanceId & formatInstanceChoice', () => {
  it('picks the closest instance to the player position', () => {
    const list = [
      { id: 'far', position: { x: 100, y: 0, z: 100 } },
      { id: 'near', position: { x: 22, y: 0, z: 38 } },
      { id: 'mid', position: { x: 60, y: 0, z: 60 } },
    ]
    expect(nearestInstanceId(list, { x: 24, y: 1, z: 40 })).toBe('near')
    expect(nearestInstanceId(list, null)).toBe('far')
    expect(nearestInstanceId([], { x: 0, y: 0, z: 0 })).toBeNull()
  })

  it('formats copy labels with optional customId and rounded X/Z coordinates', () => {
    expect(formatInstanceChoice({ id: 'i1', position: { x: 24.4, y: 0, z: 39.8 } }, 0)).toBe('#1 (24, 40)')
    expect(formatInstanceChoice({ id: 'i2', customId: 'plaza', position: { x: 80, y: 0, z: 96 } }, 1)).toBe('plaza (80, 96)')
    expect(formatInstanceChoice({ id: 'i3' }, 2)).toBe('#3')
  })
})

describe('withCopies', () => {
  it('sets one element’s count and leaves the others', () => {
    const list = [toLayoutItem({ id: 'e1', name: 'A', type: 'image', instances: [{}, {}] }), toLayoutItem({ id: 'e2', name: 'B', type: 'model', instances: [{}] })]
    expect(withCopies(list, 'e1', 0).map((el) => el.copies)).toEqual([0, 1])
  })
})

describe('messages', () => {
  it('ask before removing every copy, and say the element stays', () => {
    expect(clearCopiesPrompt({ name: 'Poster', copies: 3 })).toBe("Remove all 3 copies of Poster? The element stays. This can't be undone.")
    expect(clearCopiesPrompt({ name: '', copies: 1 })).toBe("Remove the only copy of Unnamed? The element stays. This can't be undone.")
  })

  it('report how many went', () => {
    expect(clearedMessage('Poster', 3)).toBe('Removed 3 copies of Poster')
    expect(clearedMessage('Poster', 1)).toBe('Removed 1 copy of Poster')
    expect(clearedMessage('Poster', 0)).toBe('Poster had no copies left')
  })

  it('report duplication and mark models, images & sounds as duplicable', () => {
    expect(duplicatedMessage('Poster')).toBe('Placed a copy of Poster in front of you')
    expect(duplicatedMessage('')).toBe('Placed a copy of Unnamed in front of you')
    expect(DUPLICABLE_TYPES.has('model')).toBe(true)
    expect(DUPLICABLE_TYPES.has('image')).toBe(true)
    expect(DUPLICABLE_TYPES.has('sound')).toBe(true)
    expect(DUPLICABLE_TYPES.has('video')).toBe(false)
  })
})
