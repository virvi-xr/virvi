import { describe, it, expect } from 'vitest'
import { importSummary } from './account-import'

describe('importSummary (LIV-249)', () => {
  it('counts what came in and names what stayed behind', () => {
    expect(importSummary({ scenes: 1, events: 2, elements: 1, skipped: ['BEATs: they stay on the blockchain'] })).toEqual([
      'Imported 1 scene (1 item) and 2 events.',
      'Not imported: BEATs: they stay on the blockchain.',
    ])
  })
})
