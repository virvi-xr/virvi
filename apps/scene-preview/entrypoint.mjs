// A scene code preview (LIV-256). Fetches one version's already-built files with a one-preview token, drops the token,
// and serves them with Decentraland's own preview server. It never builds or runs the scene's code: that runs only in
// visitors' explorers, in Decentraland's scene sandbox. The machine holds nothing of Virvi's but that spent token.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'

const url = process.env.PREVIEW_SOURCE_URL
const token = process.env.PREVIEW_TOKEN
delete process.env.PREVIEW_SOURCE_URL
delete process.env.PREVIEW_TOKEN
if (!url || !token) { console.error('[preview] no source'); process.exit(1) }

// Only these files, at these paths: nothing the answer says can write elsewhere
const ALLOWED = new Set(['bin/index.js', 'scene.json'])
const MAX_B64_CHARS = Math.ceil((20 * 1024 * 1024 * 4) / 3) + 128
const res = await fetch(url, {
  headers: { authorization: `Bearer ${token}` },
  redirect: 'error',
  signal: AbortSignal.timeout(30_000),
})
if (!res.ok) { console.error(`[preview] the source answered ${res.status}`); process.exit(1) }
const body = await res.json()
for (const [path, b64] of Object.entries(body?.files ?? {})) {
  if (!ALLOWED.has(path) || typeof b64 !== 'string' || b64.length > MAX_B64_CHARS) continue
  if (path.includes('/')) mkdirSync(`/scene/${path.slice(0, path.lastIndexOf('/'))}`, { recursive: true })
  writeFileSync(`/scene/${path}`, Buffer.from(b64, 'base64'))
}
console.log('[preview] serving the built scene')
const child = spawn('npx', ['--no-install', 'sdk-commands', 'start', '--skip-build', '--no-client', '--no-watch', '-p', '8080'], {
  cwd: '/scene',
  stdio: 'inherit',
  env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '/home/preview', NODE_ENV: 'production' },
})
child.on('exit', (code) => process.exit(code ?? 1))
