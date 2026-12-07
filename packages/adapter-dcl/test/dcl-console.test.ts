/**
 * Decentraland's scene runtime gives a scene `console.log` and `console.error` only (@dcl/js-runtime apis.d.ts). A call
 * to console.warn/info/debug/trace throws "console.warn is not a function", and the HUD shows it as "Something went
 * wrong" (seen on The Silt, 2026-12-07). Nothing that runs in a Decentraland scene may call them.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGES = fileURLToPath(new URL('../../', import.meta.url))
// Every package bundled into a Decentraland scene
const IN_SCENE = ['adapter-dcl/src', 'client/src', 'hud/src', 'core/src', 'shared/src', 'dcl/src', 'dcl/creator-hub']

function files(dir: string): string[] {
  let out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out = out.concat(files(p))
    else if (/\.(ts|tsx|js|mjs)$/.test(name) && !/\.test\./.test(name) && !/\.bundle\./.test(name)) out.push(p)
  }
  return out
}

describe('code that runs in a Decentraland scene', () => {
  it('calls only console.log and console.error', () => {
    const bad: string[] = []
    for (const dir of IN_SCENE) {
      let list: string[] = []
      try { list = files(join(PACKAGES, dir)) } catch { continue }
      for (const f of list) {
        readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
          if (/\bconsole\.(warn|info|debug|trace|warning)\s*\(/.test(line)) bad.push(`${f.slice(PACKAGES.length)}:${i + 1}`)
        })
      }
    }
    expect(bad).toEqual([])
  })
})
