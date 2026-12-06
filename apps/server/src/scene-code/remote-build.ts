import { randomBytes } from 'node:crypto'
import { and, eq, isNotNull, lt } from 'drizzle-orm'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { config } from '../config.js'
import { db } from '../db/connection.js'
import { sceneCodeVersions } from '../db/schema.js'
import { getImportStore } from '../storage/private-store.js'
import { isUuid } from '../auth/scene-from.js'
import { getBuildRunner, hashBuildToken } from '../services/import/build-runner.js'
import { VIRVI_DCL_RANGE } from '../services/import/install-virvi.js'
import { ENTRY, parseBuildOutput, type BuildProblem } from './build.js'
import type { SceneFiles } from './files.js'

/**
 * Scene code builds in the scene-builder box (LIV-256), the same box and wire contract as Scene Import
 * (apps/scene-builder/README.md): one machine per build, holding a one-build token and nothing else of Virvi's, that can
 * reach only the npm registry and these three endpoints. Someone else's code is never built or run on Virvi's servers.
 * The project the box builds: Virvi's entry and the scene's files, with @virvixr/dcl and @dcl/sdk from npm.
 */
export const REMOTE_BUILD_TIMEOUT_MS = 15 * 60_000
export const SDK_VERSION = '7.30.1'
export const MAX_BUNDLE_BYTES = 20 * 1024 * 1024
const MAX_RESULT_ZIP_ENTRIES = 50_000
const SAFE_SCENE_FILE_NAME = /^[a-z0-9][a-z0-9_-]{0,40}\.ts$/i

const SCENE_JSON = { display: { title: 'Virvi scene', description: 'Built and deployed by Virvi' }, scene: { parcels: ['0,0'], base: '0,0' }, main: 'bin/index.js', ecs7: true, runtimeVersion: '7' }
const TSCONFIG = {
  compilerOptions: { allowJs: true, strict: true, skipLibCheck: true, lib: ['ESNext', 'DOM'], moduleResolution: 'node', esModuleInterop: true, declaration: true, outDir: 'bin', rootDir: 'src', module: 'esnext', target: 'esnext' },
  include: ['src/**/*.ts'],
  extends: '@dcl/sdk/types/tsconfig.ecs7.json',
}

/** The source zip the box downloads. */
export function sourceZip(files: SceneFiles): Buffer {
  const entries: Record<string, Uint8Array> = {
    'package.json': strToU8(JSON.stringify({
      name: 'virvi-scene-code', version: '1.0.0', private: true,
      dependencies: { '@virvixr/dcl': VIRVI_DCL_RANGE },
      devDependencies: { '@dcl/sdk': SDK_VERSION, '@dcl/js-runtime': SDK_VERSION },
    }, null, 2)),
    'scene.json': strToU8(JSON.stringify(SCENE_JSON, null, 2)),
    'tsconfig.json': strToU8(JSON.stringify(TSCONFIG, null, 2)),
    'src/index.ts': strToU8(ENTRY),
  }
  for (const [name, body] of Object.entries(files)) {
    if (!SAFE_SCENE_FILE_NAME.test(name)) throw new Error(`Invalid scene code filename: ${name}`)
    entries[`src/custom/${name}`] = strToU8(body)
  }
  return Buffer.from(zipSync(entries))
}

type Row = typeof sceneCodeVersions.$inferSelect

/** Whether builds go to the box here (cloud, or a server configured with a runner). */
export const remoteBuildsAvailable = () => getBuildRunner() !== null

/** Starts a version's build in the box; a machine that won't start fails the build. */
export async function startRemoteBuild(row: Row): Promise<void> {
  const runner = getBuildRunner()
  if (!runner) {
    await db.update(sceneCodeVersions).set({ buildStatus: 'unavailable', buildProblems: [{ file: null, line: null, column: null, message: "Scene builds aren't set up on this server yet." }], builtAt: new Date() }).where(eq(sceneCodeVersions.id, row.id))
    return
  }
  const token = randomBytes(32).toString('base64url')
  const hash = hashBuildToken(token)
  await db.update(sceneCodeVersions).set({ buildStatus: 'pending', buildTokenHash: hash, buildMachineId: null, buildStartedAt: new Date() }).where(eq(sceneCodeVersions.id, row.id))
  const base = `${config.publicUrl.replace(/\/+$/, '')}/api/scene-code/build/${row.id}`
  try {
    const { machineId } = await runner.start(`code-${row.id}`, {
      BUILD_SOURCE_URL: `${base}/source`, BUILD_RESULT_URL: `${base}/result`, BUILD_FAILED_URL: `${base}/failed`,
      BUILD_TOKEN: token, VIRVI_API_HOST: new URL(config.publicUrl).hostname,
    })
    await db.update(sceneCodeVersions).set({ buildMachineId: machineId }).where(and(eq(sceneCodeVersions.id, row.id), eq(sceneCodeVersions.buildTokenHash, hash)))
  } catch (err) {
    console.error(`[scene-code] the build machine for version ${row.id} could not start:`, (err instanceof Error ? err.message : String(err)).split(token).join('[redacted]'))
    await finishFailed(row.id, hash, [{ file: null, line: null, column: null, message: 'The build machine could not start. Save again in a few minutes.' }])
  }
}

/** The box's built files: bin/index.js is the version's bundle. False when the token no longer holds (answered once). */
export async function finishOk(id: string, hash: string, zip: Buffer): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!isUuid(id)) return { ok: false, reason: 'this build was already answered.' }
  let bundle: Uint8Array | undefined
  let tooBig = false
  let tooMany = false
  let totalEntries = 0
  try {
    bundle = unzipSync(zip, {
      filter: (f) => {
        totalEntries++
        if (totalEntries > MAX_RESULT_ZIP_ENTRIES) {
          tooMany = true
          throw new Error('too many zip entries')
        }
        if (f.name !== 'bin/index.js') return false
        if (!Number.isFinite(f.originalSize) || !Number.isFinite(f.size) || f.originalSize < 0 || f.size < 0) {
          throw new Error('bad zip size')
        }
        const entryBytes = f.compression === 0 ? Math.max(f.originalSize, f.size) : f.originalSize
        if (entryBytes > MAX_BUNDLE_BYTES) {
          tooBig = true
          throw new Error('bundle too big')
        }
        return true
      },
    })['bin/index.js']
  } catch {
    if (tooMany) return { ok: false, reason: 'the result zip has too many entries.' }
    if (tooBig) return { ok: false, reason: 'bin/index.js exceeds the maximum bundle size.' }
    return { ok: false, reason: 'the result is not a readable zip.' }
  }
  if (!bundle?.length) return { ok: false, reason: 'the result has no bin/index.js.' }
  if (bundle.byteLength > MAX_BUNDLE_BYTES) return { ok: false, reason: 'bin/index.js exceeds the maximum bundle size.' }
  const [claimed] = await db
    .update(sceneCodeVersions)
    .set({ buildTokenHash: null })
    .where(and(eq(sceneCodeVersions.id, id), eq(sceneCodeVersions.buildTokenHash, hash)))
    .returning()
  if (!claimed) return { ok: false, reason: 'this build was already answered.' }
  const key = `scene-code/${claimed.sceneId}/${claimed.version}.js`
  try {
    await getImportStore().put(key, Buffer.from(bundle), 'application/javascript')
  } catch (err) {
    await db.update(sceneCodeVersions).set({
      buildStatus: 'failed',
      buildProblems: [{ file: null, line: null, column: null, message: 'The built bundle could not be stored. Save again in a few minutes.' }],
      builtAt: new Date(),
    }).where(eq(sceneCodeVersions.id, id))
    throw err
  }
  await db.update(sceneCodeVersions).set({ buildStatus: 'ok', buildProblems: [], bundleKey: key, bundleBytes: bundle.length, builtAt: new Date() })
    .where(eq(sceneCodeVersions.id, id))
  return { ok: true }
}

/** The box's failure report: problems from its log. False when the token no longer holds. */
export async function finishFailed(id: string, hash: string, problems: BuildProblem[]): Promise<boolean> {
  if (!isUuid(id)) return false
  const done = await db.update(sceneCodeVersions).set({ buildStatus: 'failed', buildProblems: problems, builtAt: new Date(), buildTokenHash: null })
    .where(and(eq(sceneCodeVersions.id, id), eq(sceneCodeVersions.buildTokenHash, hash))).returning({ id: sceneCodeVersions.id })
  return done.length > 0
}

/** Problems from the box's log tail, or a plain line when it names none. */
export function problemsFromLog(log: string): BuildProblem[] {
  const found = parseBuildOutput(log)
  if (found.length && !(found.length === 1 && found[0].file === null)) return found
  if (/npm (ERR|error)/i.test(log)) return [{ file: null, line: null, column: null, message: "Installing the scene's packages failed. Save again in a few minutes." }]
  return found.length ? found : [{ file: null, line: null, column: null, message: 'The build failed.' }]
}

/** Fails builds that never reported back, and removes their machines. */
export async function sweepCodeBuilds(now = new Date()): Promise<number> {
  const stale = await db.update(sceneCodeVersions).set({
    buildStatus: 'failed', buildTokenHash: null, builtAt: now,
    buildProblems: [{ file: null, line: null, column: null, message: 'The build took longer than 15 minutes and was stopped.' }],
  }).where(and(isNotNull(sceneCodeVersions.buildTokenHash), lt(sceneCodeVersions.buildStartedAt, new Date(now.getTime() - REMOTE_BUILD_TIMEOUT_MS))))
    .returning({ id: sceneCodeVersions.id, machineId: sceneCodeVersions.buildMachineId })
  const runner = getBuildRunner()
  for (const s of stale) if (s.machineId && runner) await runner.stop(s.machineId).catch(() => {})
  return stale.length
}
