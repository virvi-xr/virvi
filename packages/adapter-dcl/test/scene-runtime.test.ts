import { describe, it, expect, beforeEach } from 'vitest'
import { SCENE_RUNTIME_KEY, sceneRuntime, shareOne } from '../src/scene-runtime.js'

/** What another copy of the package (the Creator Hub item's bundle) sees: only globalThis is shared. */
const otherCopy = () => (globalThis as any)[SCENE_RUNTIME_KEY]

describe('one Virvi per scene, across copies of the package', () => {
  beforeEach(() => { delete (globalThis as any)[SCENE_RUNTIME_KEY] })

  it('keeps the state on globalThis, where every copy finds it', () => {
    const rt = sceneRuntime()
    expect(otherCopy()).toBe(rt)
    expect(sceneRuntime()).toBe(rt)
  })

  it('a second start gets the first Virvi, wherever it was started', async () => {
    let starts = 0
    const v = { destroy: async () => {} }
    const start = async () => { starts++; return v }
    const a = shareOne(start)
    const b = shareOne(start)
    expect(await a).toBe(v)
    expect(await b).toBe(v)
    expect(starts).toBe(1)
  })

  it('a failed start lets the next one try again', async () => {
    let n = 0
    const start = async () => { if (++n === 1) throw new Error('down'); return { destroy: async () => {} } }
    await expect(shareOne(start)).rejects.toThrow('down')
    await expect(shareOne(start)).resolves.toBeTruthy()
    expect(n).toBe(2)
  })

  it('after destroy, the next start makes a new Virvi', async () => {
    let n = 0
    const start = async () => { n++; return { destroy: async () => {} } }
    const first = await shareOne(start)
    await first.destroy()
    const second = await shareOne(start)
    expect(second).not.toBe(first)
    expect(n).toBe(2)
  })
})
