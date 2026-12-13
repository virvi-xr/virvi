import { describe, it, expect } from 'vitest'
import { FINISH_SETUP_SNIPPET, needsFinishSetup } from './finish-setup'

describe('Finish setup card', () => {
  it('shows while the scene has no destination', () => {
    expect(needsFinishSetup([])).toBe(true)
    expect(needsFinishSetup([{}])).toBe(false)
    expect(needsFinishSetup([], [])).toBe(true)
    expect(needsFinishSetup([], [], [{}])).toBe(false)
  })
  it('stays away from a scene evidently for another platform', () => {
    for (const p of ['hyperfy', 'second_life']) expect(needsFinishSetup([], [p]), p).toBe(false)
  })
  it('still shows for a scene whose only other link is an AR space (the server leaves AR out of otherPlatforms)', () => {
    expect(needsFinishSetup([], [])).toBe(true)
    expect(needsFinishSetup([], [], [{}])).toBe(false)
  })
  it('gives the one line to copy, with no scene id in it', () => {
    expect(FINISH_SETUP_SNIPPET).toBe("import { createVirvi } from '@virvixr/dcl'\n\nawait createVirvi()")
  })
})
