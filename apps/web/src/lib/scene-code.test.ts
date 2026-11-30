import { describe, expect, it } from 'vitest'
import { buildLine, lineDiff, newFileName, problemText } from './scene-code'

describe('scene code (LIV-256)', () => {
  it('diffs lines', () => {
    expect(lineDiff('a\nb\nc', 'a\nB\nc\nd')).toEqual([
      { kind: 'same', text: 'a' }, { kind: 'remove', text: 'b' }, { kind: 'add', text: 'B' }, { kind: 'same', text: 'c' }, { kind: 'add', text: 'd' },
    ])
    expect(lineDiff('', 'x')).toEqual([{ kind: 'add', text: 'x' }])
  })
  it('says how the build went', () => {
    expect(buildLine({ status: 'ok', problems: [], bytes: 933_888, builtAt: null })).toBe('Built (912 KB)')
    expect(buildLine({ status: 'failed', problems: [{ file: 'scene.ts', line: 4, column: 1, message: 'x' }], bytes: null, builtAt: null })).toBe('1 problem')
    expect(buildLine(undefined)).toBe('Not saved yet')
    expect(problemText({ file: 'scene.ts', line: 4, column: 25, message: "Type 'number' is wrong." })).toBe("scene.ts, line 4: Type 'number' is wrong.")
    expect(newFileName({ 'scene.ts': '', 'util.ts': '' })).toBe('util-2.ts')
  })
})
