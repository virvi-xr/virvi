import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createHash } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { addressKey } from '../src/http/rate-key.js'
import { CREDENTIAL_RATE_LIMIT } from '../src/auth/credential-rate-limit.js'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { passwordResetTokens, userAuthMethods } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { createUser } from './helpers/factories.js'

// Credential-guessing routes get 20 a minute per address, not just the global 300 (LIV-136).
describe('credential route rate limits', () => {
  let app: FastifyInstance
  beforeAll(async () => {
    app = await buildApp({ logger: false, backfill: false })
    await app.ready()
  })
  afterAll(async () => { await app.close() })

  it('is 20 a minute, per address', () => {
    expect(CREDENTIAL_RATE_LIMIT).toEqual({ max: 20, timeWindow: '1 minute', keyGenerator: addressKey })
  })

  const routes: Array<{ method: 'POST' | 'PUT'; url: string }> = [
    { method: 'POST', url: '/api/auth/login' },
    { method: 'POST', url: '/api/auth/register' },
    { method: 'POST', url: '/api/auth/forgot-password' },
    { method: 'POST', url: '/api/auth/reset-password' },
    { method: 'PUT', url: '/api/auth/password' },
    { method: 'POST', url: '/api/auth/wallet/verify' },
    { method: 'POST', url: '/api/auth/verify-email' },
  ]

  routes.forEach(({ method, url }, i) => {
    it(`${method} ${url}: the 21st call from one address in a minute is 429; another address is unaffected`, async () => {
      const ip = `198.51.100.${100 + i}`
      const codes: number[] = []
      for (let n = 0; n < 21; n++) codes.push((await app.inject({ method, url, remoteAddress: ip, payload: {} })).statusCode)
      expect(codes.slice(0, 20).every((c) => c !== 429)).toBe(true)
      expect(codes[20]).toBe(429)
      const other = await app.inject({ method, url, remoteAddress: `203.0.113.${100 + i}`, payload: {} })
      expect(other.statusCode).not.toBe(429)
    })
  })

  it('leaves token refresh on the global limit', async () => {
    const codes: number[] = []
    for (let n = 0; n < 21; n++) codes.push((await app.inject({ method: 'POST', url: '/api/auth/refresh', remoteAddress: '198.51.100.200', payload: {} })).statusCode)
    expect(codes).not.toContain(429)
  })

  it('rate-limits wallet challenge creation at 30/min and sets no-store headers', async () => {
    const ip = '198.51.100.210'
    const address = '0x00000000000000000000000000000000000000aa'
    const first = await app.inject({ method: 'POST', url: '/api/auth/wallet/challenge', remoteAddress: ip, payload: { address } })
    expect(first.statusCode).toBe(200)
    expect(first.headers['cache-control']).toBe('no-store')
    expect(first.headers['pragma']).toBe('no-cache')
    for (let n = 1; n < 30; n++) {
      const r = await app.inject({ method: 'POST', url: '/api/auth/wallet/challenge', remoteAddress: ip, payload: { address } })
      expect(r.statusCode).toBe(200)
    }
    const blocked = await app.inject({ method: 'POST', url: '/api/auth/wallet/challenge', remoteAddress: ip, payload: { address } })
    expect(blocked.statusCode).toBe(429)
  })

  it('sets no-store on session issuance and atomically consumes password reset tokens under concurrency', async () => {
    await resetDb()
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: '198.51.100.220',
      payload: { email: 'atomic-reset@example.com', password: 'initial-password-1', displayName: 'Atomic User' },
    })
    expect(reg.statusCode).toBe(201)
    expect(reg.headers['cache-control']).toBe('no-store')
    expect(reg.headers['pragma']).toBe('no-cache')
    const { refreshToken } = reg.json()

    const ref = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      remoteAddress: '198.51.100.221',
      headers: { authorization: `Bearer ${refreshToken}` },
    })
    expect(ref.statusCode).toBe(200)
    expect(ref.headers['cache-control']).toBe('no-store')
    expect(ref.headers['pragma']).toBe('no-cache')

    const u = await createUser({ email: 'race-reset@example.com' })
    await db.insert(userAuthMethods).values({
      userId: u.id,
      type: 'email',
      identifier: 'race-reset@example.com',
      credentialHash: '$2a$12$.ra2KV5b8bbrLnFzOeLvoOdxuR1xKEVtd0qUvu9dwe2BMXt/FZobS',
    })
    const rawToken = 'r'.repeat(64)
    await db.insert(passwordResetTokens).values({
      userId: u.id,
      token: createHash('sha256').update(rawToken).digest('hex'),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    })

    const [a, b] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/auth/reset-password',
        remoteAddress: '198.51.100.222',
        payload: { token: rawToken, newPassword: 'new-password-alpha-1' },
      }),
      app.inject({
        method: 'POST',
        url: '/api/auth/reset-password',
        remoteAddress: '198.51.100.223',
        payload: { token: rawToken, newPassword: 'new-password-beta-2' },
      }),
    ])
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 400])
  })
})

describe('public wallet BEATs page rate limit (LIV-185)', () => {
  let app: FastifyInstance
  const prev = config.beats
  beforeAll(async () => {
    ;(config as any).beats = { ...config.beats, enabled: true, chain: 'polygon' }
    app = await buildApp({ logger: false, backfill: false })
    await app.ready()
  })
  afterAll(async () => {
    await app.close()
    ;(config as any).beats = prev
  })

  it("the public wallet BEATs page allows 60 calls a minute per address (LIV-185)", async () => {
    const url = '/api/wallets/0x00000000000000000000000000000000000000aa/beats'
    const codes: number[] = []
    for (let n = 0; n < 61; n++) codes.push((await app.inject({ method: 'GET', url, remoteAddress: '198.51.100.77' })).statusCode)
    expect(codes.slice(0, 60).every((c) => c !== 429)).toBe(true)
    expect(codes[60]).toBe(429)
    expect((await app.inject({ method: 'GET', url, remoteAddress: '203.0.113.77' })).statusCode).not.toBe(429)
  })
})
