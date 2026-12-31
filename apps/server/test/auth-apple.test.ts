import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import crypto from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { users, userAuthMethods } from '../src/db/schema.js'
import { config } from '../src/config.js'
import { appleClient, verifyAppleIdToken, verifyAppleIdTokenFresh, buildAppleClientSecret, resetAppleKeysForTests } from '../src/auth/apple.js'
import { resetDb } from './helpers/db.js'
import { testApp, createUser } from './helpers/factories.js'

const SERVICE = 'io.virvi.signin'
const ISS = 'https://appleid.apple.com'
const NOW = 1_800_000_000_000

const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const jwkOf = (pub: crypto.KeyObject, kid: string, alg: string) => ({ ...pub.export({ format: 'jwk' }), kid, alg, use: 'sig' })
const JWKS = { keys: [jwkOf(rsa.publicKey, 'rsa1', 'RS256'), jwkOf(ec.publicKey, 'ec1', 'ES256')] }

const b64 = (o: object | Buffer) => Buffer.from(o instanceof Buffer ? o : JSON.stringify(o)).toString('base64url')
function sign(claims: Record<string, unknown>, kind: 'rsa' | 'ec' = 'rsa') {
  const header = kind === 'rsa' ? { alg: 'RS256', kid: 'rsa1' } : { alg: 'ES256', kid: 'ec1' }
  const input = `${b64(header)}.${b64(claims)}`
  const sig = kind === 'rsa'
    ? crypto.sign('sha256', Buffer.from(input), rsa.privateKey)
    : crypto.sign('sha256', Buffer.from(input), { key: ec.privateKey, dsaEncoding: 'ieee-p1363' })
  return `${input}.${b64(sig)}`
}
const good = (over: Record<string, unknown> = {}) => ({
  iss: ISS, aud: SERVICE, sub: '001234.abc', email: 'jo@example.com', email_verified: 'true',
  iat: NOW / 1000 - 10, exp: NOW / 1000 + 600, ...over,
})

describe('verifyAppleIdToken', () => {
  beforeEach(() => { (config as any).appleSigninServiceId = SERVICE })
  it('returns the identity for a valid RS256 and ES256 token', () => {
    expect(verifyAppleIdToken(sign(good()), JWKS, NOW)).toEqual({ sub: '001234.abc', email: 'jo@example.com', emailVerified: true })
    expect(verifyAppleIdToken(sign(good(), 'ec'), JWKS, NOW).sub).toBe('001234.abc')
  })
  it('refuses a wrong audience, wrong issuer, expired token, bad signature and unknown key', () => {
    expect(() => verifyAppleIdToken(sign(good({ aud: 'other' })), JWKS, NOW)).toThrow()
    expect(() => verifyAppleIdToken(sign(good({ iss: 'https://evil.example' })), JWKS, NOW)).toThrow()
    expect(() => verifyAppleIdToken(sign(good({ exp: NOW / 1000 - 1 })), JWKS, NOW)).toThrow()
    const t = sign(good()).split('.')
    expect(() => verifyAppleIdToken(`${t[0]}.${b64(good({ sub: 'someone-else' }))}.${t[2]}`, JWKS, NOW)).toThrow()
    expect(() => verifyAppleIdToken(sign(good()), { keys: [] }, NOW)).toThrow()
    expect(() => verifyAppleIdToken('garbage', JWKS, NOW)).toThrow()
    // Null JSON header/claims, missing kid, kty/alg mismatch, and future nbf
    expect(() => verifyAppleIdToken(`${b64(Buffer.from('null'))}.${b64(good())}.sig`, JWKS, NOW)).toThrow('malformed id_token')
    expect(() => verifyAppleIdToken(`${b64({ alg: 'RS256' })}.${b64(good())}.sig`, { keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), alg: 'RS256' }] }, NOW)).toThrow('malformed id_token')
    expect(() => verifyAppleIdToken(`${b64({ alg: 'RS256', kid: 'ec1' })}.${b64(good())}.sig`, { keys: [{ ...ec.publicKey.export({ format: 'jwk' }), kid: 'ec1' }] }, NOW)).toThrow('unknown signing key')
    expect(() => verifyAppleIdToken(sign(good({ nbf: NOW / 1000 + 300 })), JWKS, NOW)).toThrow('id_token not yet valid')
  })
})

describe("Apple's keys", () => {
  const origDownload = appleClient.downloadJwks
  beforeEach(() => { (config as any).appleSigninServiceId = SERVICE; resetAppleKeysForTests() })
  afterEach(() => { appleClient.downloadJwks = origDownload; resetAppleKeysForTests() })
  /** A token signed by the RSA key under another key id (Apple rotated its keys). */
  const rotated = (kid: string) => {
    const input = `${b64({ alg: 'RS256', kid })}.${b64(good())}`
    return `${input}.${b64(crypto.sign('sha256', Buffer.from(input), rsa.privateKey))}`
  }

  it('fetches the keys again once on an unknown key id, and not more than once a minute', async () => {
    let downloads = 0
    let served: typeof JWKS = JWKS
    appleClient.downloadJwks = async () => { downloads++; return served }
    expect((await verifyAppleIdTokenFresh(sign(good()), NOW)).sub).toBe('001234.abc')
    expect(downloads).toBe(1)
    // Apple adds a key: the cached set doesn't have it, so one fresh fetch finds it
    served = { keys: [...JWKS.keys, jwkOf(rsa.publicKey, 'new1', 'RS256')] }
    expect((await verifyAppleIdTokenFresh(rotated('new1'), NOW)).sub).toBe('001234.abc')
    expect(downloads).toBe(2)
    // A key id nobody has, 30 s later: no fetch (one a minute at most), refused
    await expect(verifyAppleIdTokenFresh(rotated('nope'), NOW + 30_000)).rejects.toThrow('unknown signing key')
    expect(downloads).toBe(2)
    // A minute on: one fetch, still refused
    await expect(verifyAppleIdTokenFresh(rotated('nope'), NOW + 61_000)).rejects.toThrow('unknown signing key')
    expect(downloads).toBe(3)
    // Any other failure never fetches again
    await expect(verifyAppleIdTokenFresh(sign(good({ aud: 'other' })), NOW + 200_000)).rejects.toThrow()
    expect(downloads).toBe(3)
  })
})

describe('buildAppleClientSecret', () => {
  it('is an ES256 JWT for the service id signed by the team key, accepting \\n escapes', () => {
    const pem = ec.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
    const jwt = buildAppleClientSecret({ teamId: 'TEAM123456', keyId: 'KEY1234567', serviceId: SERVICE, privateKey: pem.replace(/\n/g, '\\n') }, NOW)
    const [h, p, s] = jwt.split('.')
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ alg: 'ES256', kid: 'KEY1234567' })
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString())
    expect(claims).toMatchObject({ iss: 'TEAM123456', sub: SERVICE, aud: ISS, iat: NOW / 1000 })
    expect(claims.exp).toBeGreaterThan(claims.iat)
    expect(crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key: ec.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'))).toBe(true)
  })
})

describe('Sign in with Apple routes', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  const prev = { ...config } as any
  const enable = () => Object.assign(config as any, {
    appleSigninServiceId: SERVICE, appleSigninTeamId: 'TEAM123456', appleSigninKeyId: 'KEY1234567',
    appleSigninPrivateKey: ec.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
  })
  const origExchange = appleClient.exchangeCode
  const origJwks = appleClient.fetchJwks
  const origRevoke = appleClient.revoke
  let idToken = ''
  let refreshToken: string | undefined
  let revoked: string[] = []
  let revokeFails = false
  beforeEach(async () => {
    await resetDb()
    app = await testApp()
    enable()
    appleClient.fetchJwks = async () => JWKS
    refreshToken = undefined
    revoked = []
    revokeFails = false
    appleClient.exchangeCode = async () => ({ idToken, refreshToken })
    appleClient.revoke = async (t: string) => { revoked.push(t); if (revokeFails) throw new Error('Apple revoke failed (500)') }
  })
  afterEach(async () => {
    for (const k of ['appleSigninServiceId', 'appleSigninTeamId', 'appleSigninKeyId', 'appleSigninPrivateKey', 'webAppUrl']) (config as any)[k] = prev[k]
    appleClient.exchangeCode = origExchange
    appleClient.fetchJwks = origJwks
    appleClient.revoke = origRevoke
    await app.close()
  })

  // A callback from the browser that started the sign-in: it sends back the state and carries that state's cookie
  const STATE = 'abcdefghijklmnop1234'
  const callback = (body: Record<string, string>, cookie = true) => app.inject({
    method: 'POST', url: '/api/auth/apple/callback',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie: `virvi_oauth_${body.state ?? STATE}=1` } : {}) },
    payload: new URLSearchParams({ state: STATE, ...body }).toString(),
  })
  /** The session the website gets for a callback's hand-off code. */
  const exchange = async (res: { headers: Record<string, unknown> }) => {
    const code = new URL(res.headers.location as string).searchParams.get('code')
    return app.inject({ method: 'POST', url: '/api/auth/handoff/exchange', payload: { code } })
  }
  const liveClaims = (over: Record<string, unknown> = {}) => good({ iat: Date.now() / 1000 - 5, exp: Date.now() / 1000 + 600, ...over })

  it('providers reports apple false without config and true with it', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/auth/providers' })).json().apple).toBe(true)
    ;(config as any).appleSigninPrivateKey = undefined
    expect((await app.inject({ method: 'GET', url: '/api/auth/providers' })).json().apple).toBe(false)
  })

  it('authorize is 501 unconfigured, else redirects to Apple with form_post and the state', async () => {
    const state = 'abcdefghijklmnop1234'
    const res = await app.inject({ method: 'GET', url: `/api/auth/apple?state=${state}` })
    expect(res.statusCode).toBe(302)
    const loc = new URL(res.headers.location as string)
    expect(loc.origin + loc.pathname).toBe('https://appleid.apple.com/auth/authorize')
    expect(loc.searchParams.get('response_mode')).toBe('form_post')
    expect(loc.searchParams.get('scope')).toBe('name email')
    expect(loc.searchParams.get('client_id')).toBe(SERVICE)
    expect(loc.searchParams.get('state')).toBe(state)
    expect(loc.searchParams.get('redirect_uri')).toBe(`${config.oauthCallbackUrl}/api/auth/apple/callback`)
    ;(config as any).appleSigninKeyId = undefined
    expect((await app.inject({ method: 'GET', url: '/api/auth/apple' })).statusCode).toBe(501)
  })

  it('creates one user, takes the name from the first callback, and signs the same user in the second time', async () => {
    Object.assign(config, { webAppUrl: 'https://dashboard.example/' })
    idToken = sign(liveClaims())
    const state = 'abcdefghijklmnop1234'
    const first = await callback({ code: 'c1', state, user: JSON.stringify({ name: { firstName: 'Jo', lastName: 'Park' }, email: 'jo@example.com' }) })
    expect(first.statusCode).toBe(302)
    const url = new URL(first.headers.location as string)
    expect(url.origin).toBe('https://dashboard.example')
    expect(url.pathname).toBe('/auth/callback')
    expect(url.searchParams.get('code')).toBeTruthy()
    expect(url.searchParams.get('state')).toBe(state)
    // No session in the address: only a code the website exchanges, once
    expect(url.searchParams.get('token')).toBeNull()
    expect(url.searchParams.get('refresh')).toBeNull()
    const session = await exchange(first)
    expect(session.statusCode).toBe(200)
    expect(session.json()).toMatchObject({ accessToken: expect.any(String), refreshToken: expect.any(String), user: { displayName: 'Jo Park' } })
    expect((await exchange(first)).statusCode).toBe(410)
    const [u] = await db.select().from(users)
    expect(u.displayName).toBe('Jo Park')
    expect(u.email).toBe('jo@example.com')
    expect(u.emailVerifiedAt).toBeTruthy()

    const second = await callback({ code: 'c2' })
    expect(new URL(second.headers.location as string).searchParams.get('code')).toBeTruthy()
    expect(await db.select().from(users)).toHaveLength(1)
    const methods = await db.select().from(userAuthMethods)
    expect(methods).toHaveLength(1)
    expect(methods[0].identifier).toBe('apple:001234.abc')
  })

  it('a malformed user field is ignored', async () => {
    idToken = sign(liveClaims())
    const res = await callback({ code: 'c', user: '{not json' })
    expect(new URL(res.headers.location as string).searchParams.get('code')).toBeTruthy()
    expect((await db.select().from(users))[0].displayName).toBeTruthy()
  })

  it('a privaterelay email is verified and never attaches to an existing user with another method', async () => {
    const existing = await createUser({ email: 'jo@example.com' })
    idToken = sign(liveClaims({ sub: 'relay.1', email: 'abc123@privaterelay.appleid.com' }))
    const res = await callback({ code: 'c' })
    expect(new URL(res.headers.location as string).searchParams.get('code')).toBeTruthy()
    const all = await db.select().from(users)
    expect(all).toHaveLength(2)
    const created = all.find((x) => x.id !== existing.id)!
    expect(created.email).toBe('abc123@privaterelay.appleid.com')
    expect(created.emailVerifiedAt).toBeTruthy()
    expect(await db.select().from(userAuthMethods).where(eq(userAuthMethods.userId, existing.id))).toHaveLength(0)
  })

  it('redirects with an error for a bad token, a missing code or an Apple error, creating nothing', async () => {
    idToken = sign(liveClaims({ aud: 'other' }))
    expect(new URL((await callback({ code: 'c' })).headers.location as string).searchParams.get('error')).toBe('oauth_failed')
    expect(new URL((await callback({})).headers.location as string).searchParams.get('error')).toBe('missing_code')
    expect(new URL((await callback({ error: 'user_cancelled_authorize' })).headers.location as string).searchParams.get('error')).toBe('user_cancelled_authorize')
    expect(await db.select().from(users)).toHaveLength(0)
  })

  it('refuses a callback without the cookie of the browser that started it, or with another state (login CSRF)', async () => {
    idToken = sign(liveClaims())
    for (const res of [await callback({ code: 'c' }, false), await callback({ code: 'c', state: 'zzzzzzzzzzzzzzzzzzzz' }, false),
      await callback({ code: 'c', state: 'not valid!' })]) {
      expect(new URL(res.headers.location as string).searchParams.get('error')).toBe('state_mismatch')
    }
    expect(await db.select().from(users)).toHaveLength(0)
  })

  it('the start sets a cookie for its state, and makes one up when the website sends none', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/auth/apple' })
    const state = new URL(res.headers.location as string).searchParams.get('state')!
    expect(state).toMatch(/^[A-Za-z0-9_-]{32}$/)
    expect(String(res.headers['set-cookie'])).toMatch(new RegExp(`^virvi_oauth_${state}=1; Path=/api/auth; Max-Age=600; HttpOnly`))
  })

  const appleMethod = async () => (await db.select().from(userAuthMethods).where(eq(userAuthMethods.type, 'oauth')))[0]

  it("keeps Apple's refresh token on the sign-in, the newest one each time, and never puts it in the redirect", async () => {
    idToken = sign(liveClaims())
    refreshToken = 'rt-first'
    const first = await callback({ code: 'c1' })
    expect(first.headers.location).not.toContain('rt-first')
    expect((await appleMethod()).metadata).toMatchObject({ provider: 'apple', appleUserId: '001234.abc', appleRefreshToken: 'rt-first' })
    refreshToken = 'rt-second'
    await callback({ code: 'c2' })
    expect((await appleMethod()).metadata).toMatchObject({ provider: 'apple', appleRefreshToken: 'rt-second' })
    // A sign-in that brings no refresh token keeps the one held
    refreshToken = undefined
    await callback({ code: 'c3' })
    expect((await appleMethod()).metadata).toMatchObject({ appleRefreshToken: 'rt-second' })
  })

  const deleteSignedIn = async () => {
    idToken = sign(liveClaims())
    refreshToken = 'rt-held'
    const token = (await exchange(await callback({ code: 'c' }))).json().accessToken as string
    return app.inject({ method: 'DELETE', url: '/api/auth/account', payload: { confirm: 'DELETE' }, headers: { authorization: `Bearer ${token}` } })
  }

  it("deleting an Apple account revokes Apple's token", async () => {
    const r = await deleteSignedIn()
    expect(r.statusCode).toBe(204)
    expect(await db.select().from(users)).toHaveLength(0)
    expect(revoked).toEqual(['rt-held'])
  })

  it('a failed revoke still deletes the account', async () => {
    revokeFails = true
    const r = await deleteSignedIn()
    expect(r.statusCode).toBe(204)
    expect(await db.select().from(users)).toHaveLength(0)
    expect(revoked).toEqual(['rt-held'])
  })
})
