import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SceneFiles } from './files.js'

/**
 * Development only. Builds a scene's own code with Virvi's runtime (LIV-256), with Decentraland's own build (sdk-commands build
 * --production): bundled, and type-checked against the SDK. It runs in a throwaway project beside the prepared build
 * environment (SCENE_BUILD_DIR: Virvi's runtime project with its packages installed, dcl-runtime/ in the repo), with no
 * secrets in its environment, one build at a time, and a time limit. Bundling never runs the scene's code.
 */
export const BUILD_TIMEOUT_MS = 90_000
const OUTPUT_MAX = 1_000_000

/** The entry Virvi writes: start Virvi as the runtime does, then hand it to the scene's own code. */
export const ENTRY = `import { createVirvi, placeDeployedModels } from '@virvixr/dcl'
// @ts-ignore provided by the Decentraland runtime
import { getSceneInformation } from '~system/Runtime'
import customScene from './custom/scene'

async function main() {
  await placeDeployedModels()
  let virvi: Awaited<ReturnType<typeof createVirvi>> | null = null
  try {
    const info = await getSceneInformation({})
    const { apiUrl, wssUrl } = JSON.parse(info.metadataJson || '{}').virvi ?? {}
    if (apiUrl && wssUrl) virvi = await createVirvi({ apiUrl, wssUrl })
  } catch (err) {
    console.error('Virvi runtime failed to initialize:', err)
  }
  try {
    await customScene({ virvi })
  } catch (err) {
    console.error('Scene code failed:', err)
  }
}

main()
`

export interface BuildProblem { file: string | null; line: number | null; column: number | null; message: string }
export type BuildResult =
  | { ok: true; bundle: Buffer; problems: [] }
  | { ok: false; problems: BuildProblem[]; unavailable?: boolean }

/** Where builds run from; null when this server has no build environment. */
export function buildDir(env: NodeJS.ProcessEnv = process.env): string | null {
  // Someone else's code is never built on Virvi's own servers: in cloud mode builds go to the scene-builder box
  if (env.VIRVI_MODE === 'cloud') return null
  const dir = env.SCENE_BUILD_DIR?.trim()
  return dir && existsSync(join(dir, 'node_modules', '.bin', 'sdk-commands')) ? dir : null
}

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '')
const fileOf = (p: string) => (p.startsWith('src/custom/') ? p.slice('src/custom/'.length) : p === 'src/index.ts' ? null : p)

/** Decentraland's build output as problems: type errors (tsc) and bundling errors (esbuild). */
export function parseBuildOutput(raw: string): BuildProblem[] {
  const text = strip(raw)
  const out: BuildProblem[] = []
  const seen = new Set<string>()
  const add = (p: BuildProblem) => {
    const k = `${p.file}:${p.line}:${p.column}:${p.message}`
    if (seen.has(k)) return
    seen.add(k)
    out.push(p)
  }
  // tsc: src/custom/scene.ts:4:25 - error TS2322: Type ...
  for (const m of text.matchAll(/^(?:Error: )?(src\/[^\s:]+\.ts):(\d+):(\d+) - error TS\d+: (.+)$/gm)) {
    add({ file: fileOf(m[1]), line: Number(m[2]), column: Number(m[3]), message: m[4].trim() })
  }
  // esbuild: ✘ [ERROR] Could not resolve "fs"\n\n    src/custom/scene.ts:2:15:
  for (const m of text.matchAll(/\[ERROR\] ([^\n]+)\n\s*\n\s*(src\/[^\s:]+\.ts):(\d+):(\d+):/g)) {
    add({ file: fileOf(m[2]), line: Number(m[3]), column: Number(m[4]), message: m[1].trim() })
  }
  if (!out.length && /error/i.test(text)) add({ file: null, line: null, column: null, message: 'The build failed without saying where. Check the code and try again.' })
  return out
}

let queue: Promise<unknown> = Promise.resolve()
type Run = (dir: string, cwd: string) => Promise<{ code: number | null; output: string; timedOut: boolean }>

const realRun: Run = (dir, cwd) => new Promise((resolve) => {
  const child = spawn(join(dir, 'node_modules', '.bin', 'sdk-commands'), ['build', '--production', '--skip-install'], {
    cwd,
    env: { PATH: process.env.PATH ?? '', HOME: cwd, NODE_ENV: 'production', CI: 'true' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  const take = (b: Buffer) => { if (output.length < OUTPUT_MAX) output += b.toString('utf8') }
  child.stdout.on('data', take)
  child.stderr.on('data', take)
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, BUILD_TIMEOUT_MS)
  child.on('close', (code) => { clearTimeout(timer); resolve({ code, output, timedOut }) })
  child.on('error', (err) => { clearTimeout(timer); resolve({ code: 1, output: String(err), timedOut: false }) })
})
let run: Run = realRun
/** Test hook. */
export function setBuildRunner(r: Run | null): void {
  run = r ?? realRun
}

/** Builds the files with Virvi's runtime. One at a time; the throwaway project is always removed. */
export function buildScene(files: SceneFiles): Promise<BuildResult> {
  const next = queue.then(() => buildNow(files))
  queue = next.catch(() => {})
  return next
}

const SAFE_SCENE_FILE_NAME = /^[a-z0-9][a-z0-9_-]{0,40}\.ts$/i

async function buildNow(files: SceneFiles): Promise<BuildResult> {
  const dir = buildDir()
  if (!dir) return { ok: false, unavailable: true, problems: [{ file: null, line: null, column: null, message: "Scene builds aren't set up on this server yet." }] }
  for (const name of Object.keys(files)) {
    if (!SAFE_SCENE_FILE_NAME.test(name)) {
      return { ok: false, problems: [{ file: name, line: null, column: null, message: 'File names are letters, numbers, - and _, ending in .ts, with no folders.' }] }
    }
  }
  const cwd = await mkdtemp(join(tmpdir(), 'virvi-scene-'))
  try {
    for (const f of ['package.json', 'scene.json', 'tsconfig.json']) await copyFile(join(dir, f), join(cwd, f))
    await symlink(join(dir, 'node_modules'), join(cwd, 'node_modules'), 'dir')
    await mkdir(join(cwd, 'src', 'custom'), { recursive: true })
    await writeFile(join(cwd, 'src', 'index.ts'), ENTRY)
    for (const [name, body] of Object.entries(files)) await writeFile(join(cwd, 'src', 'custom', name), body)
    const r = await run(dir, cwd)
    if (r.timedOut) return { ok: false, problems: [{ file: null, line: null, column: null, message: `The build took longer than ${BUILD_TIMEOUT_MS / 1000} seconds and was stopped.` }] }
    const bundlePath = join(cwd, 'bin', 'index.js')
    if (r.code === 0 && existsSync(bundlePath)) return { ok: true, bundle: await readFile(bundlePath), problems: [] }
    const problems = parseBuildOutput(r.output)
    return { ok: false, problems: problems.length ? problems : [{ file: null, line: null, column: null, message: 'The build failed.' }] }
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => {})
  }
}
