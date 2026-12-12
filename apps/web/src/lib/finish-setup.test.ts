import { describe, it, expect } from 'vitest'
import { FINISH_SETUP_SNIPPET, needsFinishSetup } from './finish-setup'

describe('Finish setup card', () => {
  it('shows while the scene has no destination', () => {
    expect(needsFinishSetup([])).toBe(true)
    expect(needsFinishSetup([{}])).toBe(false)
    expect(needsFinishSetup([], [])).toBe(true)
  })
  it('stays away from a scene evidently for another platform', () => {
    for (const p of ['hyperfy', 'second_life', 'ar']) expect(needsFinishSetup([], [p]), p).toBe(false)
  })
  it('gives the one line to copy, with no scene id in it', () => {
    expect(FINISH_SETUP_SNIPPET).toBe("import { createVirvi } from '@virvixr/dcl'\n\nawait createVirvi()")
  })
})
