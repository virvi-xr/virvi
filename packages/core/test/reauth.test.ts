import { describe, it, expect, vi, afterEach } from 'vitest'
import { VirviAuth, VirviHttpClient } from '@virvixr/client'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const bearer = (init: RequestInit | undefined) => (init?.headers as Record<string, string> | undefined)?.Authorization

describe('VirviHttpClient re-signs an expired scene pass', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('on a 401 it signs in again once, then retries with the new token', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      bearer(init) === 'Bearer fresh' ? json({ items: [] }) : json({ error: 'Unauthorized' }, 401))
    vi.stubGlobal('fetch', fetchMock)
    const client = new VirviHttpClient('https://api.example')
    client.auth.setTokens('stale', null)
    const reauth = vi.fn(async () => { client.auth.setTokens('fresh', null) })
    client.reauthenticate = reauth
    expect(await client.getSceneLibrary('s1')).toEqual({ items: [] })
    expect(reauth).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('a second 401 after signing in again is thrown, not retried forever', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'Unauthorized' }, 401)))
    const client = new VirviHttpClient('https://api.example')
    client.auth.setTokens('stale', null)
    const reauth = vi.fn(async () => { client.auth.setTokens('still-bad', null) })
    client.reauthenticate = reauth
    await expect(client.getSceneLibrary('s1')).rejects.toThrow('HTTP 401')
    expect(reauth).toHaveBeenCalledTimes(1)
  })

  it('concurrent 401s share one new sign-in', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: RequestInit) =>
      bearer(init) === 'Bearer fresh' ? json({ items: [] }) : json({ error: 'Unauthorized' }, 401)))
    const client = new VirviHttpClient('https://api.example')
    client.auth.setTokens('stale', null)
    const reauth = vi.fn(async () => { await new Promise((r) => setTimeout(r, 5)); client.auth.setTokens('fresh', null) })
    client.reauthenticate = reauth
    await Promise.all([client.getSceneLibrary('a'), client.getSceneLibrary('b'), client.getScenes()])
    expect(reauth).toHaveBeenCalledTimes(1)
  })

  it('without a re-auth hook (or a failing one) a 401 is thrown as before', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'Unauthorized' }, 401)))
    const client = new VirviHttpClient('https://api.example')
    await expect(client.getSceneLibrary('s1')).rejects.toThrow('HTTP 401')
    client.reauthenticate = async () => { throw new Error('signedFetch failed') }
    await expect(client.getSceneLibrary('s1')).rejects.toThrow('HTTP 401')
  })

  it('percent-encodes path parameters and rejects protocol-relative paths', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(url)
      return new Response(null, { status: 204 })
    }))
    const client = new VirviHttpClient('https://api.example')
    client.auth.setTokens('tok', null)
    await client.removeSceneRole('../other', '0x1/../../admin')
    expect(urls[0]).toBe('https://api.example/api/scenes/..%2Fother/roles/0x1%2F..%2F..%2Fadmin')
    await expect((client as any)._fetch('//evil.example/steal')).rejects.toThrow('Invalid API path')
  })
})

describe('VirviAuth.isExpired', () => {
  const b64url = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

  it('decodes base64url JWT payloads containing - and _ without padding', () => {
    const auth = new VirviAuth()
    // Choose a string whose UTF-8 bytes yield both '-' and '_' in base64url (0xfb -> '+', 0xff -> '/')
    const futureExp = Math.floor(Date.now() / 1000) + 600
    const payload = b64url({ sub: 'u', note: '???>>>???', exp: futureExp })
    // Force an unpadded payload with both base64url characters
    const raw = Buffer.from(JSON.stringify({ sub: '?>?>', exp: futureExp }))
    const enc = raw.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    expect(enc).toContain('_')
    auth.setTokens(`hdr.${enc}.sig`, null)
    expect(auth.isExpired()).toBe(false)

    // Also test '-' character
    const encDash = Buffer.from(JSON.stringify({ sub: '>>>', exp: futureExp })).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    expect(encDash).toContain('-')
    auth.setTokens(`hdr.${encDash}.sig`, null)
    expect(auth.isExpired()).toBe(false)

    // Expired or malformed tokens return true
    auth.setTokens(`hdr.${b64url({ exp: Math.floor(Date.now() / 1000) - 10 })}.sig`, null)
    expect(auth.isExpired()).toBe(true)
    auth.setTokens(`hdr.${b64url({ exp: 'not-a-number' })}.sig`, null)
    expect(auth.isExpired()).toBe(true)
    auth.setTokens('not-a-jwt', null)
    expect(auth.isExpired()).toBe(true)
    void payload
  })
})
