import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runWorker, type WorkerInput, type RelayEvent } from '../src/streaming/cast-worker.js'

describe('Hosted worker private pipe', () => {
  let input: WorkerInput
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'virvi-cast-worker-'))
    input = { file: join(root, 'worker'), duration: 65_100, waitClear: true,
      config: { version: 1, world: 'snow.dcl.eth', source: 'stage', scenes: [
        { id: 'stage', base: '0,0', name: 'Stage', sceneId: 'bafystage' },
        { id: 'park', base: '1,1', name: 'Park', sceneId: 'bafypark' },
      ] }, keys: { stage: 'mock-stage-secret', park: 'mock-park-secret' } }
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  async function capture(script?: string) {
    if (script) writeFileSync(input.file, '#!' + process.execPath + '\n' + script, { mode: 0o700 })
    return new Promise<RelayEvent[]>(resolve => {
      const events: RelayEvent[] = []
      runWorker(input, event => {
        events.push(event)
        if (['ended','failed'].includes(event.state)) resolve(events)
      })
    })
  }

  it('uses only the pipe for grants, strips the server environment, and accepts only known status values', async () => {
    const events = await capture(`
      const {keys, config} = JSON.parse(require('fs').readFileSync(0, 'utf8'))
      if (config.scenes[1].sceneId !== 'bafypark' || keys.park !== 'mock-park-secret') process.exit(1)
      if (process.argv.slice(2).join(' ') !== '-server -duration 65s -wait-clear') process.exit(1)
      if (process.env.DATABASE_URL || process.env.JWT_SECRET || process.env.VIRVI_CAST_RELAY_KEY) process.exit(1)
      console.log(JSON.stringify({state:'waiting'}))
      console.log(JSON.stringify({part:'park',state:'live', private:keys.park}))
      console.log(JSON.stringify({state:'live'}))
      console.log(JSON.stringify({state:'ended'}))
    `)
    expect(events.map(e => e.state)).toEqual(['waiting','waiting','live','ended'])
    expect(events[2].parts).toEqual({ park: 'live' })
    expect(JSON.stringify(events)).not.toContain('secret')
  })

  it('fails closed for a missing binary and rejects a message for a foreign room', async () => {
    expect(await capture()).toEqual([{ state: 'failed', parts: {} }])
    expect(await capture("console.log(JSON.stringify({part:'other',state:'live'}))")).toEqual([{ state: 'failed', parts: {} }])
  })
})
