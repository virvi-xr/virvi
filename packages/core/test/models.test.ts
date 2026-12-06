import { describe, it, expect } from 'vitest'
import { localModelFile } from '@virvixr/shared'

describe('localModelFile', () => {
  it('maps https glb urls to models/virvi/<basename>', () => {
    expect(localModelFile('https://cdn.virvi.io/u1/ab12.glb')).toBe('models/virvi/ab12.glb')
    expect(localModelFile('http://cdn.virvi.io/u1/ab12.glb')).toBe('models/virvi/ab12.glb')
  })
  it('strips the query string and fragment', () => {
    expect(localModelFile('https://cdn.virvi.io/u1/ab12.glb?v=2')).toBe('models/virvi/ab12.glb')
  })
  it('accepts uppercase .GLB', () => {
    expect(localModelFile('https://cdn.virvi.io/u1/AB.GLB')).toBe('models/virvi/AB.GLB')
  })
  it('returns null for non-glb, relative, credentialed, traversal, and control-char paths', () => {
    expect(localModelFile('https://cdn.virvi.io/u1/ab12.gltf')).toBeNull()
    expect(localModelFile('models/local.glb')).toBeNull()
    expect(localModelFile('')).toBeNull()
    expect(localModelFile('https://user:pass@cdn.virvi.io/u1/ab12.glb')).toBeNull()
    expect(localModelFile('https://cdn.virvi.io/u1/..evil.glb')).toBeNull()
    expect(localModelFile('https://cdn.virvi.io/u1/a\\b.glb')).toBeNull()
    expect(localModelFile('https://cdn.virvi.io/u1/a\nb.glb')).toBeNull()
  })
})
