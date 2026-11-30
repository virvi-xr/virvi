import type { FastifyInstance } from 'fastify'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { setBuildRunner } from '../../src/services/import/build-runner.js'

/**
 * A stand-in for the scene-builder box (apps/scene-builder): it fetches the source with its one-build token, then posts
 * a result or a failure the way the real box does. `answer` sees the source's files.
 */
export type BoxAnswer = { ok: true; bundle: string } | { ok: false; log: string } | { silent: true }
export function fakeBox(app: FastifyInstance, answer: (files: Record<string, string>) => BoxAnswer) {
  const runs: Array<{ env: Record<string, string>; files?: Record<string, string> }> = []
  setBuildRunner({
    async start(_id, env) {
      const run: { env: Record<string, string>; files?: Record<string, string> } = { env }
      runs.push(run)
      setTimeout(async () => {
        const path = (u: string) => new URL(u).pathname
        const auth = { authorization: `Bearer ${env.BUILD_TOKEN}` }
        const src = await app.inject({ method: 'GET', url: path(env.BUILD_SOURCE_URL), headers: auth })
        const files = Object.fromEntries(Object.entries(unzipSync(new Uint8Array(src.rawPayload))).map(([k, v]) => [k, new TextDecoder().decode(v)]))
        run.files = files
        const a = answer(files)
        if ('silent' in a) return
        if (a.ok) await app.inject({ method: 'POST', url: path(env.BUILD_RESULT_URL), headers: { ...auth, 'content-type': 'application/zip' }, payload: Buffer.from(zipSync({ 'bin/index.js': strToU8(a.bundle), 'scene.json': strToU8('{}') })) })
        else await app.inject({ method: 'POST', url: path(env.BUILD_FAILED_URL), headers: { ...auth, 'content-type': 'text/plain' }, payload: a.log })
      }, 10)
      return { machineId: `m-${runs.length}` }
    },
    async stop() {},
  })
  return runs
}
export const stopFakeBox = () => setBuildRunner(null)
