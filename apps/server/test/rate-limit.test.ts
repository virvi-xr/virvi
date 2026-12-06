import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { config } from '../src/config.js'
import { rateLimitExempt } from '../src/http/rate-key.js'
import { tokenFor, type TestUser } from './helpers/factories.js'

describe('global rate limit', () => {
  let app: FastifyInstance
  beforeAll(async () => {
    app = await buildApp({ logger: false, backfill: false })
    await app.ready()
  })
  afterAll(async () => { await app.close() })

  const hit = (url: string, remoteAddress: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url, remoteAddress, headers })

  it('allows a dashboard session a few hundred API calls a minute', () => {
    expect(config.rateLimitMax).toBe(300)
  })

  it('still limits API calls per address', async () => {
    let last = 0
    for (let i = 0; i <= config.rateLimitMax; i++) last = (await hit('/api/health', '198.51.100.1')).statusCode
    expect(last).toBe(429)
  })

  // Venue Wi-Fi: a signed-in account has its own allowance, wherever its network is shared
  it('limits signed-in accounts per account, not per address', async () => {
    const fake = () => ({ id: crypto.randomUUID(), email: null, role: 'viewer', wallet: null }) as unknown as TestUser
    const accounts = Array.from({ length: 60 }, () => ({ authorization: `Bearer ${tokenFor(fake())}` }))
    const statuses: number[] = []
    for (let round = 0; round < 6; round++) for (const h of accounts) statuses.push((await hit('/api/health', '198.51.100.3', h)).statusCode)
    expect(statuses.length).toBeGreaterThan(config.rateLimitMax)
    expect(statuses.filter((s) => s === 429)).toHaveLength(0)
    // One account still has one allowance
    let last = 0
    const one = accounts[0]
    for (let i = 0; i <= config.rateLimitMax; i++) last = (await hit('/api/health', '198.51.100.4', one)).statusCode
    expect(last).toBe(429)
  })

  it('counts a token that does not verify against the address', async () => {
    let last = 0
    for (let i = 0; i <= config.rateLimitMax; i++) {
      const forged = `x.${Buffer.from(JSON.stringify({ id: crypto.randomUUID(), kind: 'account' })).toString('base64url')}.y`
      last = (await hit('/api/health', '198.51.100.5', { authorization: `Bearer ${forged}` })).statusCode
    }
    expect(last).toBe(429)
  })

  // A route's own limit (sign-in, pairing, sign-ups...) stays per address: many accounts must not multiply the guesses
  const accountBearer = () => ({ authorization: `Bearer ${tokenFor({ id: crypto.randomUUID(), email: null, role: 'viewer', wallet: null } as unknown as TestUser)}` })
  const post = (url: string, remoteAddress: string, headers: Record<string, string>, payload: unknown) =>
    app.inject({ method: 'POST', url, remoteAddress, headers, payload: payload as Record<string, unknown> })

  it('limits sign-in attempts per address, with or without an account bearer', async () => {
    const tries = async (ip: string, bearer: boolean) => {
      const out: number[] = []
      for (let i = 0; i < 21; i++) out.push((await post('/api/auth/login', ip, bearer ? accountBearer() : {}, { email: `nobody${i}@test.dev`, password: 'wrong-password' })).statusCode)
      return out
    }
    const plain = await tries('198.51.100.6', false)
    const withBearer = await tries('198.51.100.7', true)
    expect(plain.slice(0, 20)).not.toContain(429)
    expect(plain[20]).toBe(429)
    expect(withBearer.slice(0, 20)).not.toContain(429)
    expect(withBearer[20]).toBe(429)
  })

  it("keeps a route's own limit per address for other routes too (headset pairing)", async () => {
    let last = 0
    for (let i = 0; i < 11; i++) last = (await post('/api/ar/pair', '198.51.100.8', accountBearer(), {})).statusCode
    expect(last).toBe(429)
  })

  it("doesn't count the dashboard's own files, uploads or well-known files", async () => {
    for (let i = 0; i <= config.rateLimitMax; i++) await hit('/api/health', '198.51.100.2')
    for (const url of ['/.well-known/assetlinks.json', '/', '/scenes/abc', '/_next/static/chunk.js', '/uploads/missing.png']) {
      const res = await hit(url, '198.51.100.2')
      expect(res.statusCode, url).not.toBe(429)
    }
  })

  // Sign-up, tokens, hooks, MCP and metrics live outside /api/ but do real work, so they count too
  it('limits the routes outside /api/ that do work, and every write', async () => {
    for (const url of ['/oauth/register', '/hook/register', '/mcp']) {
      let last = 0
      const addr = `198.51.100.${20 + ['/oauth/register', '/hook/register', '/mcp'].indexOf(url)}`
      for (let i = 0; i <= config.rateLimitMax; i++) last = (await app.inject({ method: 'POST', url, remoteAddress: addr, payload: {} })).statusCode
      expect(last, url).toBe(429)
    }
    let last = 0
    for (let i = 0; i <= config.rateLimitMax; i++) last = (await hit('/hook/scene?sceneId=x', '198.51.100.30')).statusCode
    expect(last).toBe(429)
  })

  it('buckets rotating IPv6 host addresses by /64 prefix on the global limiter', async () => {
    let last = 0
    for (let i = 0; i <= config.rateLimitMax; i++) {
      // Rotating lower-64-bit host IDs within the same /64 must share one bucket
      last = (await hit('/api/health', `2001:db8:cafe:1234::${(i + 1).toString(16)}`)).statusCode
    }
    expect(last).toBe(429)
  })

  it('does not exempt DB-backed /proof/ pages from the global limiter', () => {
    for (const url of ['/proof/alice', '/proof/alice/', '/proof/challenge/abc', '/proof/v/xyz']) {
      expect(rateLimitExempt({ method: 'GET', url }), url).toBe(false)
    }
  })
})
