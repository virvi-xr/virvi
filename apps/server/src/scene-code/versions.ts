import { and, desc, eq } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { sceneCodeVersions, scenes } from '../db/schema.js'
import { getImportStore } from '../storage/private-store.js'
import { buildScene } from './build.js'
import { remoteBuildsAvailable, startRemoteBuild } from './remote-build.js'
import { changeSummary, checkFiles, STARTER_FILES, type SceneFiles } from './files.js'

/**
 * A scene's code versions (LIV-256): saving one checks the files, numbers it, and builds it in the background. A build
 * that passes keeps its bundle in the private store, for previews and deploys.
 */
export class SceneCodeError extends Error {
  constructor(public status: number, public code: string, message: string, public problems: unknown[] = []) { super(message) }
}

type Row = typeof sceneCodeVersions.$inferSelect
export const versionView = (r: Row, withFiles = true) => ({
  version: r.version, message: r.message, authorKind: r.authorKind, authorId: r.authorId, createdAt: r.createdAt,
  build: { status: r.buildStatus, problems: r.buildProblems, bytes: r.bundleBytes, builtAt: r.builtAt },
  ...(withFiles ? { files: r.files } : {}),
})

export async function latestVersion(sceneId: string): Promise<Row | null> {
  const [r] = await db.select().from(sceneCodeVersions).where(eq(sceneCodeVersions.sceneId, sceneId)).orderBy(desc(sceneCodeVersions.version)).limit(1)
  return r ?? null
}

export async function getVersion(sceneId: string, version: number): Promise<Row | null> {
  const [r] = await db.select().from(sceneCodeVersions).where(and(eq(sceneCodeVersions.sceneId, sceneId), eq(sceneCodeVersions.version, version)))
  return r ?? null
}

export async function listVersions(sceneId: string, limit = 50): Promise<Row[]> {
  return db.select().from(sceneCodeVersions).where(eq(sceneCodeVersions.sceneId, sceneId)).orderBy(desc(sceneCodeVersions.version)).limit(limit)
}

/** The scene's code now: its latest version, or the starter when it has none. */
export async function currentCode(sceneId: string) {
  const r = await latestVersion(sceneId)
  // `live`: the version that deploys to Decentraland (LIV-256), or null
  const [s] = await db.select({ live: scenes.codeVersion }).from(scenes).where(eq(scenes.id, sceneId))
  const live = s?.live ?? null
  return r ? { started: true, live, ...versionView(r) } : { started: false, live, version: 0, files: STARTER_FILES }
}

/** Saves a new version (the build follows in the background, unless `waitForBuild`). Unchanged files aren't a version. */
export async function saveVersion(sceneId: string, input: { files: unknown; message?: unknown; authorId: string | null; authorKind: 'person' | 'assistant' }, opts: { waitForBuild?: boolean } = {}) {
  const problems = checkFiles(input.files)
  if (problems.length) throw new SceneCodeError(400, 'bad_files', problems[0].message, problems)
  const files = input.files as SceneFiles
  const prev = await latestVersion(sceneId)
  const before = prev?.files ?? STARTER_FILES
  const changes = changeSummary(before, files)
  if (prev && !changes.length) throw new SceneCodeError(409, 'unchanged', 'Nothing changed since the last version.')
  const message = typeof input.message === 'string' && input.message.trim() ? input.message.trim().slice(0, 300) : 'Saved'
  let row: Row | undefined
  for (let attempt = 0; attempt < 3 && !row; attempt++) {
    const n = ((await latestVersion(sceneId))?.version ?? 0) + 1
    ;[row] = await db.insert(sceneCodeVersions).values({ sceneId, version: n, files, message, authorId: input.authorId, authorKind: input.authorKind })
      .onConflictDoNothing().returning()
  }
  if (!row) throw new SceneCodeError(409, 'busy', 'Someone else saved at the same moment. Try again.')
  const build = buildVersion(row)
  if (opts.waitForBuild) return { version: versionView((await build) ?? row), changes }
  void build.catch((err) => console.error('[scene-code] build failed:', err))
  return { version: versionView(row), changes }
}

/** How long a save that waits for its build waits, checking every 2 s, before answering with the build still running. */
export const WAIT_FOR_BUILD_MS = 4 * 60_000
let waitMs = WAIT_FOR_BUILD_MS
/** Test hook. */
export function setBuildWait(ms: number | null): void {
  waitMs = ms ?? WAIT_FOR_BUILD_MS
}

/**
 * Builds a saved version. In the scene-builder box wherever this server has one (always in production), else the quick
 * local build (development only), else it's marked unavailable. The bundle goes to the private store.
 */
export async function buildVersion(row: Row): Promise<Row | null> {
  if (remoteBuildsAvailable() || process.env.VIRVI_MODE === 'cloud') {
    await startRemoteBuild(row)
    const until = Date.now() + waitMs
    for (;;) {
      const [now] = await db.select().from(sceneCodeVersions).where(eq(sceneCodeVersions.id, row.id))
      if (!now || now.buildStatus !== 'pending' || Date.now() >= until) return now ?? null
      await new Promise((r) => setTimeout(r, 2000))
    }
  }
  const r = await buildScene(row.files)
  let set: Partial<typeof sceneCodeVersions.$inferInsert>
  if (r.ok) {
    const key = `scene-code/${row.sceneId}/${row.version}.js`
    await getImportStore().put(key, r.bundle, 'application/javascript')
    set = { buildStatus: 'ok', buildProblems: [], bundleKey: key, bundleBytes: r.bundle.length, builtAt: new Date() }
  } else {
    set = { buildStatus: r.unavailable ? 'unavailable' : 'failed', buildProblems: r.problems, builtAt: new Date() }
  }
  const [updated] = await db.update(sceneCodeVersions).set(set).where(eq(sceneCodeVersions.id, row.id)).returning()
  return updated ?? null
}
