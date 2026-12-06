import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { Transcoder } from '../src/transcoder.js'

function fakeSpawn() {
  const procs: any[] = []
  const calls: Array<{ bin: string; args: string[]; opts: any }> = []
  const spawn = (bin: string, args: string[], opts?: any) => {
    calls.push({ bin, args, opts })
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
  assert.deepEqual(calls[0].opts.stdio, ['ignore', 'ignore', 'pipe'])
  t.stop(opts.streamKey)
  t.start(opts)
  procs[0].emit('exit', 255) // the first process finally exits
  assert.equal(t.isActive(opts.streamKey), true)
  procs[1].emit('exit', 0)
  assert.equal(t.isActive(opts.streamKey), false)
})

test('Transcoder rejects non-rtmp URLs / option-like outputDirs and handles spawn error events without crashing', () => {
  const { spawn, procs } = fakeSpawn()
  const t = new Transcoder('ffmpeg', spawn as any)
  assert.throws(() => t.start({ streamKey: 'k1', rtmpUrl: 'http://169.254.169.254/latest', outputDir: path.join(os.tmpdir(), 'tx-bad') }), /rtmp:\/\//)
  assert.throws(() => t.start({ streamKey: 'k1', rtmpUrl: 'rtmp://127.0.0.1/live/k1', outputDir: '-evil-flag' }), /outputDir/)

  const opts = { streamKey: 'secret_spawn_err_key', rtmpUrl: 'rtmp://127.0.0.1:1935/live/secret_spawn_err_key', outputDir: path.join(os.tmpdir(), 'tx-err') }
  t.start(opts)
  assert.equal(t.isActive(opts.streamKey), true)
  procs[0].emit('error', new Error('spawn ffmpeg ENOENT'))
  assert.equal(t.isActive(opts.streamKey), false)
})
