// A scene code preview (LIV-256). Fetches one version's already-built files with a one-preview token, drops the token,
// and serves them with Decentraland's own preview server. It never builds or runs the scene's code: that runs only in
// visitors' explorers, in Decentraland's scene sandbox. The machine holds nothing of Virvi's but that spent token.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// Only these files, at these paths: nothing the answer says can write elsewhere
export const ALLOWED = new Set(['bin/index.js', 'scene.json'])
export const MAX_FILE_BYTES = 20 * 1024 * 1024
export const MAX_B64_CHARS = Math.ceil((MAX_FILE_BYTES * 4) / 3) + 128
export const MAX_RESPONSE_BYTES = 60 * 1024 * 1024

export function validatePreviewUrl(raw) {
  if (typeof raw !== 'string' || !raw || /[\x00-\x1f\x7f]/.test(raw)) {
    throw new Error('invalid preview source URL')
  }
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('invalid preview source URL')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`unsupported preview source protocol: ${parsed.protocol}`)
  }
  if (parsed.username || parsed.password) {
    throw new Error('preview source URL must not contain credentials')
  }
  return parsed.toString()
}

export async function readBoundedJson(res, maxBytes = MAX_RESPONSE_BYTES) {
  const lenHeader = res.headers?.get?.('content-length')
  if (lenHeader !== null && lenHeader !== undefined) {
    const declared = Number(lenHeader)
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`preview response exceeds ${maxBytes} bytes`)
    }
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const text = await res.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error(`preview response exceeds ${maxBytes} bytes`)
    }
    return JSON.parse(text)
  }
  const reader = res.body.getReader()
  const chunks = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new Error(`preview response exceeds ${maxBytes} bytes`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock?.()
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function extractAllowedFiles(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('preview response must be a JSON object')
  }
  const files = body.files
  if (!files || typeof files !== 'object' || Array.isArray(files)) {
    throw new Error('preview response missing files map')
  }
  const out = new Map()
  for (const [relPath, b64] of Object.entries(files)) {
    if (!ALLOWED.has(relPath) || typeof b64 !== 'string' || b64.length > MAX_B64_CHARS) continue
    const buf = Buffer.from(b64, 'base64')
    if (buf.byteLength > MAX_FILE_BYTES) continue
    out.set(relPath, buf)
  }
  return out
}

async function main() {
  const rawUrl = process.env.PREVIEW_SOURCE_URL
  const token = process.env.PREVIEW_TOKEN
  delete process.env.PREVIEW_SOURCE_URL
  delete process.env.PREVIEW_TOKEN
  if (!rawUrl || !token) { console.error('[preview] no source'); process.exit(1) }

  let url
  try {
    url = validatePreviewUrl(rawUrl)
  } catch (err) {
    console.error(`[preview] ${err.message}`)
    process.exit(1)
  }

  const res = await fetch(url, {
    headers: { authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) { console.error(`[preview] the source answered ${res.status}`); process.exit(1) }

  let files
  try {
    const body = await readBoundedJson(res)
    files = extractAllowedFiles(body)
  } catch (err) {
    console.error(`[preview] ${err.message}`)
    process.exit(1)
  }

  for (const [relPath, buf] of files) {
    if (relPath.includes('/')) mkdirSync(`/scene/${relPath.slice(0, relPath.lastIndexOf('/'))}`, { recursive: true })
    writeFileSync(`/scene/${relPath}`, buf)
  }
  console.log('[preview] serving the built scene')
  const child = spawn('npx', ['--no-install', 'sdk-commands', 'start', '--skip-build', '--no-client', '--no-watch', '-p', '8080'], {
    cwd: '/scene',
    stdio: 'inherit',
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '/home/preview', NODE_ENV: 'production' },
  })
  child.on('exit', (code) => process.exit(code ?? 1))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
