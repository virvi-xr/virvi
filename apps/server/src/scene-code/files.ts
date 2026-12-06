import { maskSource } from '../services/import/install-virvi.js'

/**
 * A scene's own code (LIV-256): the files a host (or the Assistant) writes, checked before anything is built. They sit
 * under `src/custom/` beside Virvi's runtime; `scene.ts` is the start and its default export runs once Virvi is up.
 * Only Decentraland's SDK, Virvi's package and the scene's own files may be imported; nothing else exists to the build.
 */
export const MAX_FILES = 20
export const MAX_FILE_BYTES = 100_000
export const MAX_TOTAL_BYTES = 500_000
const NAME = /^[a-z0-9][a-z0-9_-]{0,40}\.ts$/i
const ALLOWED = [/^@dcl\/sdk(\/[a-z0-9/_-]+)?$/i, /^@virvixr\/dcl$/, /^\.\/[a-z0-9][a-z0-9_-]{0,40}(\.ts)?$/i, /^~system\/[A-Za-z]+$/]

export type SceneFiles = Record<string, string>

export const STARTER_FILES: SceneFiles = {
  'scene.ts': `import { engine, Transform, MeshRenderer, Material } from '@dcl/sdk/ecs'
import { Color4, Vector3 } from '@dcl/sdk/math'
import type { Virvi } from '@virvixr/dcl'

/**
 * Your scene's own code. It runs once, after Virvi has started (virvi is null if Virvi couldn't connect).
 * Everything you place in the Virvi dashboard still appears; this is for anything more.
 */
export default function scene({ virvi }: { virvi: Virvi | null }) {
  // A cube that slowly changes colour, as a start
  const cube = engine.addEntity()
  Transform.create(cube, { position: Vector3.create(8, 1, 8) })
  MeshRenderer.setBox(cube)
  let t = 0
  engine.addSystem((dt) => {
    t += dt
    Material.setPbrMaterial(cube, { albedoColor: Color4.create((Math.sin(t) + 1) / 2, 0.3, 0.9, 1) })
  })
  void virvi
}
`,
}

/** Every module a file imports or requires (static forms only: dynamic import isn't allowed in scenes). */
export function importsOf(source: string): string[] {
  const out: string[] = []
  const re = /(?:^|[^\w$.])(?:import\s+(?:type\s+)?(?:[^'"`;]{0,500}?\s+from\s+)?|export\s+(?:type\s+)?[^'"`;]{0,500}?\s+from\s+|require\s*\(\s*|import\s*\(\s*)(['"`])([^'"`\n]+)\1/g
  for (const m of source.matchAll(re)) out.push(m[2])
  return out
}

export interface FileProblem { file: string | null; message: string }

/** What's wrong with a set of files before building, in plain words; [] when they may be built. */
export function checkFiles(files: unknown): FileProblem[] {
  if (!files || typeof files !== 'object' || Array.isArray(files)) return [{ file: null, message: 'Send the files as { "name.ts": "code" }.' }]
  const entries = Object.entries(files as Record<string, unknown>)
  const out: FileProblem[] = []
  if (!entries.length) return [{ file: null, message: 'There are no files.' }]
  if (entries.length > MAX_FILES) out.push({ file: null, message: `A scene can have up to ${MAX_FILES} files.` })
  if (!entries.some(([n]) => n === 'scene.ts')) out.push({ file: null, message: 'scene.ts is missing: it is where the scene starts.' })
  let total = 0
  for (const [name, body] of entries) {
    if (!NAME.test(name)) { out.push({ file: name, message: 'File names are letters, numbers, - and _, ending in .ts, with no folders.' }); continue }
    if (typeof body !== 'string') { out.push({ file: name, message: 'The file has no text.' }); continue }
    const bytes = Buffer.byteLength(body)
    total += bytes
    if (bytes > MAX_FILE_BYTES) out.push({ file: name, message: `The file is over ${MAX_FILE_BYTES / 1000} KB.` })
    for (const spec of importsOf(body)) {
      if (!ALLOWED.some((r) => r.test(spec))) out.push({ file: name, message: `"${spec}" can't be used: a scene can import @dcl/sdk, @virvixr/dcl and its own files.` })
      else if (spec.startsWith('./') && !entries.some(([n]) => n === spec.slice(2) || n === `${spec.slice(2)}.ts`)) out.push({ file: name, message: `"${spec}" isn't one of the scene's files.` })
    }
    if (/\bimport\s*\(/.test(body) || /\bimport\s*\(/.test(maskSource(body))) {
      out.push({ file: name, message: "Loading code later (import()) isn't allowed in Decentraland scenes." })
    }
  }
  if (total > MAX_TOTAL_BYTES) out.push({ file: null, message: `All the files together are over ${MAX_TOTAL_BYTES / 1000} KB.` })
  return out
}

/** Lines added and removed between two versions, per file, for a quick summary ("scene.ts: +12 −3"). */
export function changeSummary(before: SceneFiles, after: SceneFiles): Array<{ file: string; added: number; removed: number; status: 'added' | 'removed' | 'changed' }> {
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
  const out: Array<{ file: string; added: number; removed: number; status: 'added' | 'removed' | 'changed' }> = []
  for (const n of names) {
    const a = before[n]
    const b = after[n]
    if (a === b) continue
    if (a === undefined) { out.push({ file: n, added: b.split('\n').length, removed: 0, status: 'added' }); continue }
    if (b === undefined) { out.push({ file: n, added: 0, removed: a.split('\n').length, status: 'removed' }); continue }
    // Line multisets: good enough for a summary (the dashboard shows the real diff)
    const count = (s: string) => { const m = new Map<string, number>(); for (const l of s.split('\n')) m.set(l, (m.get(l) ?? 0) + 1); return m }
    const ca = count(a)
    const cb = count(b)
    let added = 0
    let removed = 0
    for (const [l, k] of cb) added += Math.max(0, k - (ca.get(l) ?? 0))
    for (const [l, k] of ca) removed += Math.max(0, k - (cb.get(l) ?? 0))
    out.push({ file: n, added, removed, status: 'changed' })
  }
  return out
}
