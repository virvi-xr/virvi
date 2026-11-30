/** A scene's own code (LIV-256), as /api/scenes/:id/code returns it. */
export interface CodeProblem { file: string | null; line: number | null; column: number | null; message: string }
export interface CodeBuild { status: 'pending' | 'ok' | 'failed' | 'unavailable'; problems: CodeProblem[]; bytes: number | null; builtAt: string | null }
export interface CodeVersion {
  version: number
  message: string
  authorKind: 'person' | 'assistant'
  createdAt: string
  build: CodeBuild
  files?: Record<string, string>
}
export interface SceneCode extends Partial<CodeVersion> { started: boolean; version: number; files: Record<string, string>; /** The version that deploys to Decentraland, or null. */ live?: number | null }

export type DiffLine = { kind: 'same' | 'add' | 'remove'; text: string }

/** A line diff (longest common subsequence); very large files fall back to "all removed, all added". */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before === '' ? [] : before.split('\n')
  const b = after === '' ? [] : after.split('\n')
  if (a.length * b.length > 4_000_000) return [...a.map((text) => ({ kind: 'remove' as const, text })), ...b.map((text) => ({ kind: 'add' as const, text }))]
  const m = a.length
  const n = b.length
  const lcs: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (a[i] === b[j]) { out.push({ kind: 'same', text: a[i] }); i++; j++ }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) { out.push({ kind: 'remove', text: a[i] }); i++ }
    else { out.push({ kind: 'add', text: b[j] }); j++ }
  }
  while (i < m) out.push({ kind: 'remove', text: a[i++] })
  while (j < n) out.push({ kind: 'add', text: b[j++] })
  return out
}

/** "Built (912 KB)", "Building…", "2 problems", "Builds aren't set up yet". */
export function buildLine(b: CodeBuild | undefined): string {
  if (!b) return 'Not saved yet'
  if (b.status === 'pending') return 'Building… (usually a minute or two)'
  if (b.status === 'ok') return `Built${b.bytes ? ` (${Math.round(b.bytes / 1024)} KB)` : ''}`
  if (b.status === 'unavailable') return "Builds aren't set up on this server yet"
  return `${b.problems.length} ${b.problems.length === 1 ? 'problem' : 'problems'}`
}

/** "scene.ts, line 4: Type 'number' …" */
export const problemText = (p: CodeProblem) => `${p.file ?? 'Build'}${p.line ? `, line ${p.line}` : ''}: ${p.message}`

/** A preview of a version (LIV-256): its own short-lived server, opened in Decentraland's browser explorer. */
export interface CodePreview { id: string; version: number; status: 'starting' | 'ready' | 'failed' | 'ended'; url: string; link: string | null; error: string | null; expiresAt: string }

/** "Version 3 preview: starting (about a minute)" / "… ready until 14:20" */
export function previewLine(p: CodePreview, locale?: string, timeZone?: string): string {
  if (p.status === 'starting') return `Version ${p.version} preview: starting (about a minute)`
  if (p.status === 'ready') return `Version ${p.version} preview: open until ${new Date(p.expiresAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone })}`
  return `Version ${p.version} preview: ${p.error ?? 'ended'}`
}

/** Which code deploys to Decentraland. */
export function liveLine(live: number | null | undefined): string {
  return live ? `Version ${live} deploys to Decentraland. Redeploy now, on the scene's World or parcels card, puts it live.` : "No code deploys yet: Decentraland gets Virvi's plain runtime."
}

/** A new file name for "Add file": util.ts, util-2.ts, … */
export function newFileName(files: Record<string, string>): string {
  if (!('util.ts' in files)) return 'util.ts'
  for (let i = 2; ; i++) if (!(`util-${i}.ts` in files)) return `util-${i}.ts`
}
