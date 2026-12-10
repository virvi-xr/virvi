import { describe, it, expect } from 'vitest'
import {
  applyInstanceTransformInput,
  formatAxisValue,
  MIN_REMOTE_SCALE,
  nudgeInstanceTransform,
  REMOTE_NUDGE_STEPS,
} from '../src/hud/remote-transform.js'

const base = {
  position: { x: 1, y: 2, z: 3 },
  rotation: { x: 0, y: 350, z: 15 },
  scale: { x: 1, y: 0.05, z: 2 },
}

describe('Remote HUD numeric transform helpers (LIV-192)', () => {
  it('nudges position by 0.5m and preserves other axes', () => {
    expect(nudgeInstanceTransform(base, 'position', 'x', REMOTE_NUDGE_STEPS.position)).toEqual({
      position: { x: 1.5, y: 2, z: 3 },
    })
  })

  it('nudges rotation in degrees with clean 0..360 wrap', () => {
    expect(nudgeInstanceTransform(base, 'rotation', 'y', REMOTE_NUDGE_STEPS.rotation)).toEqual({
      rotation: { x: 0, y: 5, z: 15 },
    })
    expect(nudgeInstanceTransform(base, 'rotation', 'x', -REMOTE_NUDGE_STEPS.rotation)).toEqual({
      rotation: { x: 345, y: 350, z: 15 },
    })
  })

  it('clamps scale nudges so scale never drops below 0.01', () => {
    expect(nudgeInstanceTransform(base, 'scale', 'y', -REMOTE_NUDGE_STEPS.scale)).toEqual({
      scale: { x: 1, y: MIN_REMOTE_SCALE, z: 2 },
    })
  })

  it('parses typed numeric inputs and rejects blank or NaN strings', () => {
    expect(applyInstanceTransformInput(base, 'position', 'z', '8.25')).toEqual({
      position: { x: 1, y: 2, z: 8.25 },
    })
    expect(applyInstanceTransformInput(base, 'scale', 'x', '-5')).toEqual({
      scale: { x: MIN_REMOTE_SCALE, y: 0.05, z: 2 },
    })
    expect(applyInstanceTransformInput(base, 'position', 'x', '')).toBeNull()
    expect(applyInstanceTransformInput(base, 'position', 'x', 'abc')).toBeNull()
    expect(formatAxisValue(-0)).toBe('0')
    expect(formatAxisValue(1.5000001)).toBe('1.5')
  })
})
