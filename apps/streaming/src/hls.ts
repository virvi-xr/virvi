import { existsSync } from 'node:fs'
import path from 'node:path'

const HLS_EXT = new Set(['.m3u8', '.ts', '.mp4'])
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

/** `/streams/<key>/<file>` → absolute path inside outputDir, or null (traversal, bad encoding, other files). */
export function resolveHlsPath(outputDir: string, urlPath: string): string | null {
  if (typeof urlPath !== 'string' || urlPath.length > 1024) return null
  const raw = urlPath.split('?')[0]
  if (!raw.startsWith('/streams/')) return null
  let rel: string
  try {
    rel = decodeURIComponent(raw.slice('/streams/'.length))
  } catch {
    return null
  }
  if (!rel || CONTROL_CHAR_RE.test(rel) || rel.includes('\\')) return null
  const root = path.resolve(outputDir)
  const abs = path.resolve(root, rel)
  if (!abs.startsWith(root + path.sep)) return null
  if (!HLS_EXT.has(path.extname(abs))) return null
  return abs
}

/** Resolves true once `file` exists, false after `timeoutMs` (polls every `intervalMs`). */
export async function waitForFile(file: string, opts: { timeoutMs?: number; intervalMs?: number } = {}): Promise<boolean> {
  const timeoutMs = typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs >= 0 ? opts.timeoutMs : 20_000
  const intervalMs = typeof opts.intervalMs === 'number' && Number.isFinite(opts.intervalMs) && opts.intervalMs >= 1 ? opts.intervalMs : 500
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (existsSync(file)) return true
    if (Date.now() >= deadline) return false
    await new Promise((r) => setTimeout(r, intervalMs))
  }
}
