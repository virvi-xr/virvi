// The scene-builder's pure parts: what a deploy ships, the log tail Virvi gets, and a zip extract that writes nothing
// outside the scene root. build.mjs does the I/O around them.
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { unzipSync } from 'fflate'
import ignore from 'ignore'

export const LOG_LIMIT = 64 * 1024
// The result's X-Build-Log header (Ruling R9): small enough for ordinary header limits once base64'd (~11 KB)
export const HEADER_LOG_LIMIT = 8 * 1024
// Upper bounds on extracted source / packaged deployable trees (matches Virvi's import-build limits)
export const MAX_EXTRACT_FILES = 5000
export const MAX_EXTRACT_BYTES = 500 * 1024 * 1024
export const MAX_WALK_DEPTH = 32
export const MAX_WALK_FILES = 50_000
export const MAX_DCLIGNORE_BYTES = 64 * 1024

// The SDK's own deploy ignores: `defaultDclIgnore` plus the extras `getDCLIgnorePatterns` always adds, in
// @dcl/sdk-commands 7.31.0 dist/logic/dcl-ignore.js. Then the brief's: `src` (bundled into the main file, never loaded
// at runtime) and every README.
const SDK_IGNORES = [
  '.*', 'package.json', 'package-lock.json', 'yarn-lock.json', 'build.json', 'export', 'tsconfig.json', 'tslint.json',
  'node_modules', 'dclcontext', '**/*.ts', '**/*.tsx', 'Dockerfile', 'thumbnails', 'dist', 'README.md', '*.blend',
  '*.fbx', '*.zip', '*.rar', '*.map', 'node_modules/**', '*.md',
]
const DEFAULT_IGNORES = [...SDK_IGNORES, 'src', 'README*']

/** A zip entry or scene path as a clean relative path (`a/b.glb`), or null when it is absolute, climbs out, or is odd. */
export function safeEntryPath(name) {
  if (typeof name !== 'string' || name === '' || /[\x00-\x1f\x7f\\]/.test(name)) return null
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return null
  const parts = name.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..' || p === '__proto__')) return null
  return parts.join('/')
}

/**
 * A regular file at `root/rel` reached through real directories only, no symlink anywhere on the way: the build
 * could have pointed one anywhere the uploader can read (its own /proc/self/environ holds the token).
 */
function isRegularFile(root, rel) {
  const parts = rel.split('/')
  try {
    for (let i = 1; i < parts.length; i++) {
      if (!lstatSync(join(root, ...parts.slice(0, i))).isDirectory()) return false
    }
    return lstatSync(join(root, rel)).isFile()
  } catch {
    return false
  }
}

/**
 * Every file under `root` a deploy ships, as sorted relative paths: the SDK's default ignores and the scene's
 * `.dclignore` (gitignore syntax) applied, symlinks and other non-regular files skipped and never followed, dot
 * entries and `node_modules` not walked. `scene.json` and its `main` file always stay; either missing throws.
 */
export function deployableFiles(root, dclignore, { maxWalkDepth = MAX_WALK_DEPTH, maxWalkFiles = MAX_WALK_FILES } = {}) {
  if (!isRegularFile(root, 'scene.json')) throw new Error('scene.json is missing (or not a regular file) after the build')
  let main
  try {
    main = JSON.parse(readFileSync(join(root, 'scene.json'), 'utf8')).main
  } catch {
    throw new Error('scene.json is not valid JSON')
  }
  const mainPath = safeEntryPath(main)
  if (!mainPath) throw new Error(`scene.json's main (${JSON.stringify(main)}) is not a relative path inside the scene`)
  if (!isRegularFile(root, mainPath)) throw new Error(`The build did not produce ${mainPath} (scene.json's main)`)

  // The user's patterns first, the defaults after: a `!pattern` can't bring back what the SDK always drops
  const ig = ignore().add(dclignore ? dclignore.split('\n') : []).add(DEFAULT_IGNORES)
  const found = []
  const walk = (rel, depth) => {
    if (depth > maxWalkDepth) throw new Error(`Build output exceeds maximum directory depth (${maxWalkDepth})`)
    for (const entry of readdirSync(rel ? join(root, rel) : root, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const path = rel ? `${rel}/${entry.name}` : entry.name
      // A name no zip entry should carry (a backslash, a newline...) is left out, directory and all
      if (!safeEntryPath(path)) continue
      if (entry.isDirectory()) walk(path, depth + 1)
      else if (entry.isFile()) {
        if (found.length >= maxWalkFiles) throw new Error(`Build output exceeds maximum walked files (${maxWalkFiles})`)
        found.push(path)
      }
    }
  }
  walk('', 0)

  const files = new Set(ig.filter(found))
  files.add('scene.json')
  files.add(mainPath)
  const sorted = [...files].sort()
  // The SDK refuses a deploy whose paths collide once lowercased; so does this
  const seen = new Set()
  for (const f of sorted) {
    const lower = f.toLowerCase()
    if (seen.has(lower)) throw new Error(`Two files differ only by case: ${f}`)
    seen.add(lower)
  }
  return sorted
}

function redact(text, token) {
  let out = token ? text.split(token).join('[redacted]') : text
  out = out.replace(/(:_(?:authToken|auth|password)\s*=\s*)\S+/g, '$1[redacted]')
  out = out.replace(/(authorization:\s*(?:bearer|basic)\s+)\S+/gi, '$1[redacted]')
  return out
}

/**
 * The last `limit` bytes of `log` with the token and npm/HTTP credentials redacted. Redacts before cutting, from a
 * window wider than the limit, so a token straddling the cut can't leave a fragment; never starts mid-character.
 */
export function logTail(log, token, limit = LOG_LIMIT) {
  const margin = 8192 + (token ? token.length : 0)
  const start = Math.max(0, log.length - limit - margin)
  let text = log.subarray(start).toString('utf8')
  // A window that starts inside the token: drop the fragment
  if (start > 0 && token) {
    for (let k = token.length - 1; k > 0; k--) {
      if (text.startsWith(token.slice(-k))) {
        text = text.slice(k)
        break
      }
    }
  }
  let out = Buffer.from(redact(text, token), 'utf8')
  if (out.length > limit) out = out.subarray(out.length - limit)
  let skip = 0
  while (skip < out.length && (out[skip] & 0xc0) === 0x80) skip++
  return out.subarray(skip)
}

/** The X-Build-Log value: base64 of the redacted last HEADER_LOG_LIMIT bytes of `log`. */
export function resultLogHeader(log, token) {
  return logTail(log, token, HEADER_LOG_LIMIT).toString('base64')
}

/**
 * Extracts a zip into `root` with fflate (never `unzip`/`tar`, which honour links). Every entry name, count, and
 * uncompressed byte budget is checked before anything is inflated or written; a bad one throws naming it. Files are
 * created exclusively, so nothing is overwritten through an existing path.
 */
export function extractZip(data, root, { maxFiles = MAX_EXTRACT_FILES, maxBytes = MAX_EXTRACT_BYTES } = {}) {
  const base = resolve(root)
  // fflate's result is an object, so a repeated name would collapse silently; also validate paths and
  // declared size/file caps inside filter before fflate allocates memory to inflate any entry.
  const names = new Set()
  let declaredBytes = 0
  const entries = unzipSync(data instanceof Uint8Array ? data : new Uint8Array(data), {
    filter: (file) => {
      if (names.has(file.name)) throw new Error(`Refusing zip entry ${JSON.stringify(file.name)}: it appears twice`)
      names.add(file.name)
      if (names.size > maxFiles) throw new Error(`Refusing zip: more than ${maxFiles} entries`)
      const isDir = file.name.endsWith('/')
      const rel = safeEntryPath(isDir ? file.name.slice(0, -1) : file.name)
      const target = rel && resolve(base, rel)
      if (!rel || !target.startsWith(base + sep)) throw new Error(`Refusing zip entry ${JSON.stringify(file.name)}`)
      if (!isDir) {
        declaredBytes += file.originalSize
        if (declaredBytes > maxBytes) throw new Error(`Refusing zip: exceeds ${maxBytes} uncompressed bytes`)
      }
      return true
    },
  })
  const plan = []
  let actualBytes = 0
  for (const [name, body] of Object.entries(entries)) {
    const isDir = name.endsWith('/')
    const rel = safeEntryPath(isDir ? name.slice(0, -1) : name)
    const target = rel && resolve(base, rel)
    if (!rel || !target.startsWith(base + sep)) throw new Error(`Refusing zip entry ${JSON.stringify(name)}`)
    if (!isDir) {
      actualBytes += body.byteLength
      if (actualBytes > maxBytes) throw new Error(`Refusing zip: exceeds ${maxBytes} uncompressed bytes`)
    }
    plan.push({ rel, target, isDir, body })
  }
  for (const { target, isDir, body, rel } of plan) {
    if (isDir) {
      mkdirSync(target, { recursive: true })
      continue
    }
    const slash = rel.lastIndexOf('/')
    if (slash > 0) mkdirSync(join(base, rel.slice(0, slash)), { recursive: true })
    writeFileSync(target, body, { flag: 'wx', mode: 0o644 })
  }
}

/**
 * Reads a Fetch `Response` into a `Uint8Array`, refusing payloads larger than `maxBytes` before buffering them in full.
 */
export async function readBoundedResponse(res, maxBytes = MAX_EXTRACT_BYTES) {
  const declared = Number(res.headers?.get?.('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel?.().catch(() => {})
    throw new Error(`Response exceeds ${maxBytes} bytes`)
  }
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader()
    const chunks = []
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value)
        total += chunk.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => {})
          throw new Error(`Response exceeds ${maxBytes} bytes`)
        }
        chunks.push(chunk)
      }
    } finally {
      reader.releaseLock?.()
    }
    const out = new Uint8Array(total)
    let offset = 0
    for (const c of chunks) {
      out.set(c, offset)
      offset += c.byteLength
    }
    return out
  }
  const buf = new Uint8Array(await res.arrayBuffer())
  if (buf.byteLength > maxBytes) throw new Error(`Response exceeds ${maxBytes} bytes`)
  return buf
}

/**
 * Sends with `send()` again while Virvi answers 503 (it is busy with other imports and refused before reading the
 * body), up to `tries` times, `waitMs` apart. Any other answer, or the last one, is returned as it is.
 */
export async function whileBusy(send, { tries = 8, waitMs = 15_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let i = 1; ; i++) {
    const res = await send()
    if (res.status !== 503 || i >= tries) return res
    await sleep(waitMs)
  }
}
