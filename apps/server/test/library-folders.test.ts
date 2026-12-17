import { describe, it, expect } from 'vitest'
import {
  computeFolderPath,
  depthUnderParent,
  hasSiblingNameCollision,
  MAX_FOLDER_DEPTH,
  subtreeHeight,
  validateFolderName,
  wouldCreateCycle,
} from '../src/library/folders.js'

describe('library folders helpers', () => {
  it('validates folder names and rejects empty, slashes, dots, control chars, and overly long names', () => {
    expect(validateFolderName('  Architecture  ')).toEqual({ ok: true, value: 'Architecture' })
    expect(validateFolderName('Props - Season 2')).toEqual({ ok: true, value: 'Props - Season 2' })
    expect(validateFolderName('')).toMatchObject({ ok: false })
    expect(validateFolderName('   ')).toMatchObject({ ok: false })
    expect(validateFolderName(123)).toMatchObject({ ok: false })
    expect(validateFolderName('a/b')).toMatchObject({ ok: false })
    expect(validateFolderName('a\\b')).toMatchObject({ ok: false })
    expect(validateFolderName('.')).toMatchObject({ ok: false })
    expect(validateFolderName('..')).toMatchObject({ ok: false })
    expect(validateFolderName('bad\x00name')).toMatchObject({ ok: false })
    expect(validateFolderName('x'.repeat(81))).toMatchObject({ ok: false })
    expect(validateFolderName('x'.repeat(80))).toMatchObject({ ok: true })
  })

  it('computes nesting depth, subtree height, and detects cycles', () => {
    const folders = [
      { id: 'f1', parentId: null, name: 'World' },
      { id: 'f2', parentId: 'f1', name: 'Buildings' },
      { id: 'f3', parentId: 'f2', name: 'Roofs' },
      { id: 'f4', parentId: null, name: 'Textures' },
    ]
    const byId = new Map(folders.map((f) => [f.id, f]))

    expect(depthUnderParent(null, byId)).toBe(1)
    expect(depthUnderParent('f1', byId)).toBe(2)
    expect(depthUnderParent('f3', byId)).toBe(4)

    expect(subtreeHeight('f1', folders)).toBe(2)
    expect(subtreeHeight('f2', folders)).toBe(1)
    expect(subtreeHeight('f3', folders)).toBe(0)
    expect(subtreeHeight('f4', folders)).toBe(0)

    expect(wouldCreateCycle('f1', null, byId)).toBe(false)
    expect(wouldCreateCycle('f1', 'f4', byId)).toBe(false)
    expect(wouldCreateCycle('f1', 'f1', byId)).toBe(true)
    expect(wouldCreateCycle('f1', 'f2', byId)).toBe(true)
    expect(wouldCreateCycle('f1', 'f3', byId)).toBe(true)
    expect(wouldCreateCycle('f3', 'f1', byId)).toBe(false)

    // Respects max nesting depth
    expect(MAX_FOLDER_DEPTH).toBe(10)
  })

  it('computes folder paths cleanly for root and nested folders', () => {
    const folders = [
      { id: 'f1', parentId: null, name: 'City' },
      { id: 'f2', parentId: 'f1', name: 'Buildings' },
      { id: 'f3', parentId: 'f2', name: 'Neon Signs' },
    ]
    const byId = new Map(folders.map((f) => [f.id, f]))

    expect(computeFolderPath(null, byId)).toBe('/')
    expect(computeFolderPath('missing', byId)).toBe('/')
    expect(computeFolderPath('f1', byId)).toBe('/City')
    expect(computeFolderPath('f3', byId)).toBe('/City/Buildings/Neon Signs')
  })

  it('checks case-insensitive sibling collisions within the same parent only', () => {
    const folders = [
      { id: 'f1', parentId: null, name: 'Buildings' },
      { id: 'f2', parentId: 'f1', name: 'Props' },
      { id: 'f3', parentId: null, name: 'Audio' },
    ]
    expect(hasSiblingNameCollision(folders, null, 'buildings')).toBe(true)
    expect(hasSiblingNameCollision(folders, null, 'Buildings', 'f1')).toBe(false)
    expect(hasSiblingNameCollision(folders, 'f1', 'buildings')).toBe(false)
    expect(hasSiblingNameCollision(folders, 'f1', 'PROPS')).toBe(true)
    expect(hasSiblingNameCollision(folders, null, 'Props')).toBe(false)
  })
})
