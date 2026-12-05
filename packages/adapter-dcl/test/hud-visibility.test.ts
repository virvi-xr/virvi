import { describe, it, expect } from 'vitest'
import { setHudVisible, isHudVisible } from '../src/hud/visibility.js'

describe('setHudVisible', () => {
  it('shows and hides the HUD panel', () => {
    setHudVisible(false)
    expect(isHudVisible()).toBe(false)
    setHudVisible(true)
    expect(isHudVisible()).toBe(true)
  })
})
