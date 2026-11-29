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
