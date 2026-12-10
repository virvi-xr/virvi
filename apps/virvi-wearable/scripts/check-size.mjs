#!/usr/bin/env node
/**
 * Enforces Decentraland's 3 MB uncompressed smart-wearable asset limit (LIV-192).
 * Usage:
 *   node scripts/check-size.mjs                 # inspects scene.json, wearable.json, bin/, models/, images/
 *   node scripts/check-size.mjs smart-wearable.zip  # inspects packed zip via `unzip -l`
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const MAX_BYTES = 3 * 1024 * 1024
const zipArg = process.argv[2]

function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (entry.isFile()) out.push({ path: relative(process.cwd(), full), size: statSync(full).size })
  }
  return out
}

let files = []
if (zipArg) {
  if (!existsSync(zipArg)) {
    console.error(`[check-size] Zip file not found: ${zipArg}`)
    process.exit(1)
  }
  const output = execFileSync('unzip', ['-l', zipArg], { encoding: 'utf8' })
  for (const line of output.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+\d{2,4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+(.+)$/)
    if (m && m[2] && !m[2].endsWith('/')) {
      files.push({ path: m[2].trim(), size: Number(m[1]) })
    }
  }
} else {
  for (const root of ['scene.json', 'wearable.json']) {
    if (existsSync(root)) files.push({ path: root, size: statSync(root).size })
  }
  for (const dir of ['bin', 'models', 'images']) {
    walk(dir, files)
  }
}

const total = files.reduce((sum, f) => sum + f.size, 0)
const sorted = [...files].sort((a, b) => b.size - a.size)
const mb = (n) => `${(n / (1024 * 1024)).toFixed(2)} MB`

console.log(`[check-size] Total unpacked size: ${mb(total)} (${total.toLocaleString()} bytes) / limit 3.00 MB`)
for (const f of sorted.slice(0, 5)) {
  console.log(`  - ${f.path}: ${(f.size / 1024).toFixed(1)} KB`)
}

if (total > MAX_BYTES) {
  console.error(`[check-size] FAIL: packed wearable exceeds Decentraland's 3 MB uncompressed limit by ${mb(total - MAX_BYTES)}.`)
  process.exit(1)
}
console.log('[check-size] PASS: within Decentraland 3 MB smart-wearable limit.')
