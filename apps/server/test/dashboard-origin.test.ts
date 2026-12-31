import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { config } from '../src/config.js'
import { dashboardRedirect } from '../src/http/dashboard-url.js'
import { testApp } from './helpers/factories.js'

describe('dashboard pages on a separate API host', () => {
  const web = 'https://virvi.io'
  const api = 'api.virvi.io'
  const original = { webAppUrl: config.webAppUrl, publicUrl: config.publicUrl, dashboardDir: config.dashboardDir }
  const dashboardDir = mkdtempSync(join(tmpdir(), 'virvi-dashboard-origin-'))
  let app: Awaited<ReturnType<typeof testApp>>

  beforeAll(async () => {
    mkdirSync(join(dashboardDir, 'signin'))
    writeFileSync(join(dashboardDir, 'index.html'), 'Home')
    writeFileSync(join(dashboardDir, 'signin/index.html'), 'Sign in')
    writeFileSync(join(dashboardDir, 'signin/index.txt'), 'Flight')
    Object.assign(config, { dashboardDir, webAppUrl: web + '/', publicUrl: 'https://' + api })
    app = await testApp()
  })
  afterAll(async () => {
    Object.assign(config, original)
    await app?.close()
    rmSync(dashboardDir, { recursive: true, force: true })
  })

  it.each([
    '/', '/signin/?next=%2Fproof%2F%3Ftab%3Dactivity', '/auth/callback?state=s&code=a%2Bb',
    '/auth/handoff/', '/auth/verify-email?token=a%2Fb', '/scenes?id=123', '/pair/headset/ABC',
    '/oauth/authorize/?state=1&scope=a+b', '/docs/', '/proof/verify/?a=1&a=2', '/api-keys/',
    '/studio/invite/abc', '/assets/', '/admin/errors?id=22', '/unknown-page',
  ])('returns %s to the dashboard preserving the entire path and query', async (url) => {
    const res = await app.inject({ url, headers: { host: api } })
    expect(res.statusCode).toBe(302)
    expect(res.headers.location).toBe(web + url)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.headers['referrer-policy']).toBe('no-referrer')
  })

  it('resolves HEAD and stale Next.js navigation in one hop, but serves actual data requests', async () => {
    const res = await app.inject({ method: 'HEAD', url: '/signin/index.txt?next=home&_rsc=x', headers: { host: 'API.VIRVI.IO:443' } })
    expect(res.headers.location).toBe(web + '/signin/?next=home')
    const data = await app.inject({ url: '/signin/index.txt', headers: { host: api, rsc: '1' } })
    expect(data.body).toBe('Flight')
  })

  it('leaves the canonical site and unrelated hosts alone', async () => {
    for (const host of ['virvi.io', 'api.virvi.io.example', 'localhost:3010']) {
      const res = await app.inject({ url: '/signin/', headers: { host } })
      expect(res.body).toBe('Sign in')
    }
  })

  it('keeps a fixed destination, supports separate development ports and avoids single-host loops', () => {
    expect(dashboardRedirect(web, web + '/')('virvi.io', '/signin/')).toBeNull()
    const local = dashboardRedirect('http://localhost:3010', 'http://localhost:3000/')
    expect(local('localhost:3010', '/signin/')).toBe('http://localhost:3000/signin/')
    expect(local('localhost:3000', '/signin/')).toBeNull()
    expect(new URL(local('localhost:3010', '//other.example/signin/')!).origin).toBe('http://localhost:3000')
  })

  it('keeps API calls, machine protocols, uploads and static data on their original host', async () => {
    for (const url of ['/api/health', '/api/v1/health', '/api/docs/json', '/api/missing', '/oauth/userinfo',
      '/.well-known/assetlinks.json', '/hook/config', '/mcp', '/metrics', '/uploads/photo.jpg', '/_next/static/chunk.js', '/release-manifest.json']) {
      const res = await app.inject({ url, headers: { host: api, accept: 'text/html' } })
      expect(res.headers.location, url).toBeUndefined()
    }
    const post = await app.inject({ method: 'POST', url: '/api/auth/wallet/challenge', headers: { host: api, origin: web }, payload: {} })
    expect(post.statusCode).toBe(400)
    const options = await app.inject({ method: 'OPTIONS', url: '/api/auth/wallet/challenge', headers: { host: api, origin: web, 'access-control-request-method': 'POST' } })
    expect(options.statusCode).toBe(204)
  })
})
