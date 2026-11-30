import { describe, it, expect } from 'vitest'
import { NoticeQueue, NOTICE_SHOW_MS } from '../src/notice/queue.js'

describe('in-world notices (LIV-30)', () => {
  it('shows one at a time, each for a while, oldest first; skips a repeat; can be closed', () => {
    const q = new NoticeQueue()
    expect(q.shown(0)).toBeNull()
    q.add({ kind: 'a', text: 'One' }, 0)
    q.add({ kind: 'a', text: 'One' }, 10) // the same, from a second room
    q.add({ kind: 'b', text: 'Two' }, 20)
    expect(q.shown(30)?.text).toBe('One')
    expect(q.shown(NOTICE_SHOW_MS - 1)?.text).toBe('One')
    expect(q.shown(NOTICE_SHOW_MS + 31)?.text).toBe('Two')
    q.dismiss()
    expect(q.shown(NOTICE_SHOW_MS + 32)).toBeNull()
    q.add({ kind: 'a', text: 'One' }, 120_000) // a minute on, it's news again
    expect(q.shown(120_001)?.text).toBe('One')
  })
  it('keeps only the latest few waiting', () => {
    const q = new NoticeQueue()
    for (const t of ['1', '2', '3', '4', '5']) q.add({ kind: 'x', text: t }, 0)
    expect(q.shown(0)?.text).toBe('3')
  })
})
