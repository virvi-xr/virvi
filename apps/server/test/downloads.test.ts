import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { unzipSync, strFromU8 } from 'fflate'
import { HYPERFY_APP_VERSION } from '@virvixr/shared'
import { testApp } from './helpers/factories.js'

const PKG = JSON.parse(readFileSync(new URL('../../../packages/dcl/package.json', import.meta.url), 'utf8')) as { version: string }

describe('downloads', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeAll(async () => { app = await testApp() })
  afterAll(async () => { await app.close() })

  it('latest zip: the Virvi Manager folder, named with its version', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/downloads/virvi-manager.zip' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('application/zip')
    expect(res.headers['content-disposition']).toBe(`attachment; filename="virvi-manager-${PKG.version}.zip"`)
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    const files = unzipSync(new Uint8Array(res.rawPayload))
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['virvi_manager/data.json', 'virvi_manager/VirviManager.ts', 'virvi_manager/virvi.bundle.js', 'virvi_manager/thumbnail.png']))
    expect(JSON.parse(strFromU8(files['virvi_manager/data.json'])).name).toBe('Virvi Manager')
    const same = await app.inject({ method: 'GET', url: `/api/downloads/virvi-manager-${PKG.version}.zip` })
    expect(same.statusCode).toBe(200)
    expect(Buffer.compare(same.rawPayload, res.rawPayload)).toBe(0)
  })

  it('only current version', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/downloads/virvi-manager-0.0.1.zip' })).statusCode).toBe(404)
  })

  it('no traversal', async () => {
    for (const url of ['/api/downloads/virvi-manager-..%2F..%2Fetc.zip', '/api/downloads/..%2Fpackage.json', '/api/downloads/virvi-manager-2.25.0.zip%00.txt']) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404)
    }
  })

  it('info', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/downloads/info' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe('public, max-age=300')
    expect(res.json()).toEqual({
      virviManager: { version: PKG.version, url: '/api/downloads/virvi-manager.zip' },
      hyperfyApp: { version: HYPERFY_APP_VERSION, url: '/api/hyperfy/app.hyp' },
    })
  })
})

describe('the production image keeps the item whole', () => {
  it("the Dockerfile's .ts clean-up leaves the Virvi Manager item alone (its script is a .ts file)", () => {
    const docker = readFileSync(new URL('../../../Dockerfile', import.meta.url), 'utf8')
    const lines = docker.split('\n').filter((l) => /find packages .*-name '\*\.ts'.*-delete/.test(l))
    expect(lines.length).toBeGreaterThan(0)
    for (const l of lines) expect(l).toContain("-not -path '*/creator-hub-item/*'")
  })
})

describe('an incomplete item', () => {
  it('is never served: the zip must carry the script, its bundle and the composite', async () => {
    const { ITEM_REQUIRED_FILES } = await import('../src/routes/downloads.js')
    expect(ITEM_REQUIRED_FILES).toEqual(expect.arrayContaining(['VirviManager.ts', 'virvi.bundle.js', 'virvi.bundle.d.ts', 'composite.json', 'data.json']))
  })
})
