import { describe, expect, it } from 'vitest'
import { communityStatusLine, pendingFields, ratingLabel } from './community-streams'

describe('community streams wording (LIV-163)', () => {
  it('says where a stream stands', () => {
    expect(communityStatusLine({ status: 'pending', pendingChanges: null, reviewNote: null })).toBe('Waiting for Virvi to review it.')
    expect(communityStatusLine({ status: 'approved', pendingChanges: { name: 'x' }, reviewNote: null })).toMatch(/edit is waiting/)
    expect(communityStatusLine({ status: 'changes_requested', pendingChanges: null, reviewNote: 'Add a thumbnail' })).toBe('Virvi asked for changes: Add a thumbnail Edit it to send it back.')
    expect(communityStatusLine({ status: 'rejected', pendingChanges: null, reviewNote: null })).toBe('Not approved.')
    expect(pendingFields({ name: 'a', thumbnailUrl: 'b' })).toBe('name, thumbnail')
    expect(ratingLabel('mature')).toBe('Mature (18+)')
  })
})

describe('fallback list (LIV-163)', () => {
  it('rows, missing streams and moving', async () => {
    const { fallbackRows, moveItem } = await import('./community-streams')
    const all = [{ id: 'a', name: 'A', live: true }, { id: 'b', name: 'B', live: false }]
    expect(fallbackRows(['b', 'a', 'gone'], all)).toEqual([
      { id: 'b', name: 'B', live: false, note: null },
      { id: 'a', name: 'A', live: true, note: 'live now' },
      { id: 'gone', name: 'Not shown here', live: false, note: "no longer shared, or rated above this scene's limit: skipped" },
    ])
    expect(moveItem(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c'])
    expect(moveItem(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'b', 'c'])
  })
})

describe('where a creator\'s stream is listed (LIV-163)', () => {
  it('names the scenes', async () => {
    const { shownInLine } = await import('./community-streams')
    expect(shownInLine({ status: 'pending', shownIn: [] })).toBeNull()
    expect(shownInLine({ status: 'approved', shownIn: [] })).toBe('No venue lists it yet.')
    expect(shownInLine({ status: 'approved', shownIn: ['A', 'B'] })).toBe('Listed by screens in A and B.')
    expect(shownInLine({ status: 'approved', shownIn: ['A', 'B', 'C', 'D'] })).toBe('Listed by screens in A, B, C and 1 more.')
  })
})

describe('who is watching (LIV-163)', () => {
  it('says how many, roughly, while it plays somewhere', async () => {
    const { watchingLine } = await import('./community-streams')
    expect(watchingLine({ watching: { venues: 0, people: 0 } })).toBeNull()
    expect(watchingLine({})).toBeNull()
    expect(watchingLine({ watching: { venues: 2, people: 12 } })).toMatch(/^About 12 people watching now, in 2 venues\./)
    expect(watchingLine({ watching: { venues: 1, people: 1 } })).toMatch(/^About 1 person watching now, in 1 venue\./)
  })
})
