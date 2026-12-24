import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { MultiSceneWorld } from '@virvixr/shared'

export interface WorkerInput {
  file: string
  config: MultiSceneWorld
  keys: Record<string, string>
  duration: number
  waitClear: boolean
}

export type RelayEvent = { state: 'starting' | 'paused' | 'waiting' | 'live' | 'failed' | 'ended'; parts: Record<string, string> }
export type Worker = (input: WorkerInput, report: (event: RelayEvent) => void) => () => void

// A child gets no Virvi environment, storage key, network address supplied
// by the user, or credentials on its command line. No raw output is logged.
export const runWorker: Worker = ({ file, config, keys, duration, waitClear }, report) => {
  const args = ['-server', '-duration', Math.max(1, Math.floor(duration / 1000)) + 's']
  if (waitClear) args.push('-wait-clear')
  const child = spawn(file, args, { env: {}, stdio: ['pipe', 'pipe', 'ignore'] })
  const parts: Record<string, string> = {}
  const ids = new Set(config.scenes.map(s => s.id))
  let state: RelayEvent['state'] = 'starting'
  let stopped = false
  const close = () => {
    if (stopped) return
    stopped = true
    if (child.exitCode === null && !child.signalCode) {
      child.kill('SIGTERM')
      setTimeout(() => {
        if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
      }, 2500).unref()
    }
  }
  const done = (result: 'failed' | 'ended') => {
    if (!stopped) {
      close()
      report({ state: result, parts: { ...parts } })
    }
  }
  child.on('error', () => done('failed'))
  child.stdin.on('error', () => done('failed'))
  child.stdout.on('error', () => done('failed'))
  child.once('close', code => done(code === 0 ? 'ended' : 'failed'))
  const events = createInterface({ input: child.stdout })
  events.on('error', () => done('failed'))
  events.on('line', line => {
    if (stopped) return
    try {
      if (line.length > 180) return done('failed')
      const event = JSON.parse(line)
      if (event.part !== undefined) {
        if (!ids.has(event.part) || !['connected', 'live', 'busy', 'failed'].includes(event.state)) return done('failed')
        parts[event.part] = event.state
      } else {
        if (event.state === 'ended' || event.state === 'failed') return done(event.state)
        if (!['paused', 'waiting', 'live'].includes(event.state)) return done('failed')
        state = event.state
      }
      report({ state, parts: { ...parts } })
    } catch { done('failed') }
  })
  child.stdin.end(JSON.stringify({ config, keys }))
  return close
}
