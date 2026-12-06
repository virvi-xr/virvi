import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { Transcoder } from '../src/transcoder.js'

function fakeSpawn() {
  const procs: any[] = []
  const calls: Array<{ bin: string; args: string[] }> = []
  const spawn = (bin: string, args: string[]) => {
    calls.push({ bin, args })
    const p: any = new EventEmitter()
    p.stderr = new EventEmitter()
    p.kill = () => {}
    procs.push(p)
    return p
  }
  return { spawn, procs, calls }
}

test("an old FFmpeg's late exit doesn't untrack the new process for the same key", () => {
  const { spawn, procs, calls } = fakeSpawn()
  const t = new Transcoder('ffmpeg', spawn as any)
  const opts = { streamKey: 'secret_stream_key_123', rtmpUrl: 'rtmp://127.0.0.1:1935/live/secret_stream_key_123', outputDir: path.join(os.tmpdir(), 'tx-k1') }
  t.start(opts)
  assert.equal(calls[0].args[0], '-protocol_whitelist')
  assert.equal(calls[0].args[1], 'rtmp,tcp')
  t.stop(opts.streamKey)
  t.start(opts)
  procs[0].emit('exit', 255) // the first process finally exits
  assert.equal(t.isActive(opts.streamKey), true)
  procs[1].emit('exit', 0)
  assert.equal(t.isActive(opts.streamKey), false)
})
