import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { testApp } from './helpers/factories.js'
import { config } from '../src/config.js'
import {
  API_CSP,
  HSTS_VALUE,
  PERMISSIONS_POLICY,
  WEB_CSP_HTTP,
  WEB_CSP_HTTPS,
  isSensitiveReferrerPath,
  isStrictApiPath,
} from '../src/middleware/security-headers.js'
import { buildTrustProxy, isTrustedProxyPeer } from '../src/http/trust-proxy.js'
import { redactPairingCode } from '../src/app.js'

describe('global HTTP security headers', () => {
  let app: Awaited<ReturnType<typeof testApp>>

  beforeEach(async () => {
    app = await testApp()
  })

  afterEach(async () => {
    await app.close()
  })

  it('applies strict API CSP and baseline hardening headers on API routes', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['x-frame-options']).toBe('DENY')
    expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin')
    expect(res.headers['permissions-policy']).toBe(PERMISSIONS_POLICY)
    expect(res.headers['content-security-policy']).toBe(API_CSP)
    expect(res.headers['strict-transport-security']).toBeUndefined()
  })

  it('uses web CSP on Swagger UI (/api/docs) instead of default-src none', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/docs/' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['x-frame-options']).toBe('DENY')
    expect(res.headers['content-security-policy']).toBe(WEB_CSP_HTTP)
  })

  it('uses web CSP and no-referrer on OAuth consent page (/oauth/authorize) while keeping API CSP on /oauth/token', async () => {
    const consentRes = await app.inject({ method: 'GET', url: '/oauth/authorize/?response_type=code&client_id=test' })
    expect(consentRes.headers['content-security-policy']).toBe(WEB_CSP_HTTP)
    expect(consentRes.headers['referrer-policy']).toBe('no-referrer')
    expect(consentRes.headers['x-frame-options']).toBe('DENY')

    const tokenRes = await app.inject({ method: 'POST', url: '/oauth/token', payload: {} })
    expect(tokenRes.headers['content-security-policy']).toBe(API_CSP)
  })

  it('never applies strict API CSP to any Next.js web route in apps/web/src/app', () => {
    const webAppDir = join(dirname(fileURLToPath(import.meta.url)), '../../web/src/app')
    const routes: string[] = []
    const walk = (dir: string, segments: string[]) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          // Route groups like (dashboard) do not appear in the public URL path
          const next = /^\(.+\)$/.test(entry.name)
            ? segments
            : [...segments, entry.name.replace(/^\[.+\]$/, 'sample')]
          walk(join(dir, entry.name), next)
        } else if (entry.name === 'page.tsx') {
          routes.push('/' + segments.join('/'))
        }
      }
    }
    walk(webAppDir, [])
    expect(routes.length).toBeGreaterThan(20)
    expect(routes).toContain('/oauth/authorize')
    for (const route of routes) {
      expect(isStrictApiPath(route), `Web route ${route} must not receive API_CSP`).toBe(false)
      expect(isStrictApiPath(`${route}/`), `Web route ${route}/ must not receive API_CSP`).toBe(false)
    }
  })

  it('uses web CSP on non-API routes and 404 responses', async () => {
    const res = await app.inject({ method: 'GET', url: '/pricing' })
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['x-frame-options']).toBe('DENY')
    expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin')
    expect(res.headers['permissions-policy']).toBe(PERMISSIONS_POLICY)
    expect(res.headers['content-security-policy']).toBe(WEB_CSP_HTTP)
  })

  it('sets Referrer-Policy: no-referrer on credential, invite, handoff, and proof URLs', async () => {
    const sensitiveUrls = [
      '/auth/handoff?code=secret',
      '/auth/callback?code=oauth&state=123',
      '/reset-password?token=secret',
      '/verify-email?token=secret',
      '/app-signed-in?code=one-time',
      '/welcome-back?code=VIP123',
      '/vip?code=VIP-ALEX-1234',
      '/pair/ABCD1234',
      '/u/upload-code',
      '/studio/invite/secret-token',
      '/s/ar-space-code',
      '/proof/unknower',
      '/contracts/share?t=secretShareToken',
      '/contracts/vault?t=secretVaultToken',
    ]

    for (const url of sensitiveUrls) {
      const res = await app.inject({ method: 'GET', url })
      expect(res.headers['referrer-policy'], url).toBe('no-referrer')
      expect(res.headers['x-frame-options'], url).toBe('DENY')
      expect(res.headers['x-content-type-options'], url).toBe('nosniff')
    }
  })

  it('emits HSTS and HTTPS-only CSP in cloud mode or when PUBLIC_URL is HTTPS', async () => {
    const saved = { mode: config.mode, publicUrl: config.publicUrl }
    try {
      ;(config as { mode: string }).mode = 'cloud'
      const apiRes = await app.inject({ method: 'GET', url: '/api/health' })
      expect(apiRes.headers['strict-transport-security']).toBe(HSTS_VALUE)
      expect(apiRes.headers['content-security-policy']).toBe(API_CSP)

      const webRes = await app.inject({ method: 'GET', url: '/pricing' })
      expect(webRes.headers['strict-transport-security']).toBe(HSTS_VALUE)
      expect(webRes.headers['content-security-policy']).toBe(WEB_CSP_HTTPS)
      expect(webRes.headers['content-security-policy']).not.toContain(' ws:')
    } finally {
      ;(config as { mode: string }).mode = saved.mode
      ;(config as { publicUrl: string }).publicUrl = saved.publicUrl
    }
  })

  it('matches path segment boundaries accurately', () => {
    expect(isStrictApiPath('/api/health')).toBe(true)
    expect(isStrictApiPath('/api/v1/scenes')).toBe(true)
    expect(isStrictApiPath('/hook/register')).toBe(true)
    expect(isStrictApiPath('/oauth/token')).toBe(true)
    expect(isStrictApiPath('/oauth/register')).toBe(true)
    expect(isStrictApiPath('/oauth/authorize')).toBe(false)
    expect(isStrictApiPath('/oauth/authorize/')).toBe(false)
    expect(isStrictApiPath('/mcp')).toBe(true)
    expect(isStrictApiPath('/metrics')).toBe(true)
    expect(isStrictApiPath('/uploads/avatar.svg')).toBe(true)
    expect(isStrictApiPath('/api/docs')).toBe(false)
    expect(isStrictApiPath('/api/docs/static/index.html')).toBe(false)
    expect(isStrictApiPath('/api-keys')).toBe(false)

    expect(isSensitiveReferrerPath('/s/abc')).toBe(true)
    expect(isSensitiveReferrerPath('/settings')).toBe(false)
    expect(isSensitiveReferrerPath('/studio/invite/tok')).toBe(true)
    expect(isSensitiveReferrerPath('/studio')).toBe(false)
    expect(isSensitiveReferrerPath('/proof/unknower')).toBe(true)
    expect(isSensitiveReferrerPath('/proofs')).toBe(false)
    expect(isSensitiveReferrerPath('/contracts/share')).toBe(true)
    expect(isSensitiveReferrerPath('/contracts/vault')).toBe(true)
    expect(isSensitiveReferrerPath('/contracts')).toBe(false)
    expect(isSensitiveReferrerPath('/claim')).toBe(true)
    expect(isSensitiveReferrerPath('/oauth/authorize')).toBe(true)
    expect(isSensitiveReferrerPath('/auth/verify-email')).toBe(true)
    expect(isSensitiveReferrerPath('/auth/reset-password')).toBe(true)
    expect(isSensitiveReferrerPath('/auth/invite')).toBe(true)
    expect(isSensitiveReferrerPath('/auth/world-login')).toBe(true)
    expect(isStrictApiPath('/.well-known/openid-configuration')).toBe(true)
    expect(isStrictApiPath('/.well-known/jwks.json')).toBe(true)

    // Second Life HUD pairing codes and /auth/* token URLs are redacted from server access logs
    expect(redactPairingCode('/api/sl/pair/ABC234/approve')).toBe('/api/sl/pair/:code/approve')
    expect(redactPairingCode('/api/v1/sl/pair/ABC234/claim')).toBe('/api/v1/sl/pair/:code/claim')
    expect(redactPairingCode('/pair/sl/ABC234')).toBe('/pair/sl/:code')
    expect(redactPairingCode('/pair/sl/ABC234/')).toBe('/pair/sl/:code/')
    expect(redactPairingCode('/pair/preview/ABC234')).toBe('/pair/preview/:code')
    expect(redactPairingCode('/api/preview/requests/ABC234/approve')).toBe('/api/preview/requests/:code/approve')
    expect(redactPairingCode('/auth/verify-email?token=verTok789')).toBe('/auth/verify-email?token=:token')
    expect(redactPairingCode('/auth/reset-password/?x=1&token=resetTok456')).toBe('/auth/reset-password/?x=1&token=:token')
    expect(redactPairingCode('/auth/invite?token=orgInviteTok123')).toBe('/auth/invite?token=:token')

    // Revocable contract & vault share tokens are redacted from server access logs
    expect(redactPairingCode('/api/contracts/public/share/secretTok123')).toBe('/api/contracts/public/share/:token')
    expect(redactPairingCode('/api/v1/auth/google/callback?code=secret&state=st')).toBe('/api/v1/auth/google/callback?:redacted')
    expect(redactPairingCode('/api/auth/verify-email?token=secret123')).toBe('/api/auth/verify-email?token=:token')
    expect(redactPairingCode('/reset-password?token=resetTok456&x=1')).toBe('/reset-password?token=:token&x=1')
    expect(redactPairingCode('/verify-email?token=verTok789')).toBe('/verify-email?token=:token')
    expect(redactPairingCode('/api/v1/contracts/public/share/secretTok123')).toBe('/api/v1/contracts/public/share/:token')
    expect(redactPairingCode('/api/contracts/vaults/public/secretVaultTok456')).toBe('/api/contracts/vaults/public/:token')
    expect(redactPairingCode('/api/v1/contracts/vaults/public/secretVaultTok456')).toBe('/api/v1/contracts/vaults/public/:token')
    expect(redactPairingCode('/contracts/share?t=secretTok123&view=1')).toBe('/contracts/share?t=:token&view=1')
    expect(redactPairingCode('/contracts/vault/?x=1&t=secretVaultTok456')).toBe('/contracts/vault/?x=1&t=:token')

    // Welcome-back & Summit VIP redemption codes are redacted from server access logs
    expect(redactPairingCode('/api/welcome-back/WB-ALEX-1234')).toBe('/api/welcome-back/:code')
    expect(redactPairingCode('/api/v1/welcome-back/VIP-ALEX-1234/redeem')).toBe('/api/v1/welcome-back/:code/redeem')
    expect(redactPairingCode('/welcome-back?code=WB-ALEX-1234&utm=mail')).toBe('/welcome-back?code=:code&utm=mail')
    expect(redactPairingCode('/vip/?ref=card&code=VIP-ALEX-1234')).toBe('/vip/?ref=card&code=:code')

    // Studio bearer invite-link tokens and Discord OAuth linkTokens are redacted from server access logs
    expect(redactPairingCode('/api/studio/invite-links/secretInviteToken12345')).toBe('/api/studio/invite-links/:token')
    expect(redactPairingCode('/api/v1/studio/invite-links/secretInviteToken12345/accept')).toBe('/api/v1/studio/invite-links/:token/accept')
    expect(redactPairingCode('/studio/invite/secretInviteToken12345')).toBe('/studio/invite/:token')
    expect(redactPairingCode('/api/auth/discord?linkToken=signedJwt123')).toBe('/api/auth/discord?linkToken=:token')
    expect(redactPairingCode('/api/v1/auth/discord?state=abc&linkToken=signedJwt123&x=1')).toBe('/api/v1/auth/discord?state=abc&linkToken=:token&x=1')
    expect(redactPairingCode('/auth/handoff?code=secretHandoffCode')).toBe('/auth/handoff?code=:code')
    expect(redactPairingCode('/auth/handoff/?next=%2Fscenes&code=secretHandoffCode')).toBe('/auth/handoff/?next=%2Fscenes&code=:code')
    expect(redactPairingCode('/claim?c=secretDoorCode123')).toBe('/claim?c=:code')
    expect(redactPairingCode('/claim/?ref=qr&c=secretDoorCode123&x=1')).toBe('/claim/?ref=qr&c=:code&x=1')
  })

  it('trusts X-Forwarded-Proto from loopback/private proxies but ignores spoofing from public peers', async () => {
    const trusted = await app.inject({
      method: 'GET',
      url: '/api/health',
      remoteAddress: '100.64.0.10',
      headers: { 'x-forwarded-proto': 'https' },
    })
    expect(trusted.headers['strict-transport-security']).toBe(HSTS_VALUE)

    const spoofed = await app.inject({
      method: 'GET',
      url: '/api/health',
      remoteAddress: '203.0.113.55',
      headers: { 'x-forwarded-proto': 'https' },
    })
    expect(spoofed.headers['strict-transport-security']).toBeUndefined()
  })

  it('validates trusted proxy peers and hop limits', () => {
    expect(isTrustedProxyPeer('127.0.0.1')).toBe(true)
    expect(isTrustedProxyPeer('::ffff:127.0.0.1')).toBe(true)
    expect(isTrustedProxyPeer('10.0.1.5')).toBe(true)
    expect(isTrustedProxyPeer('172.16.0.2')).toBe(true)
    expect(isTrustedProxyPeer('192.168.1.1')).toBe(true)
    expect(isTrustedProxyPeer('100.64.0.42')).toBe(true)
    expect(isTrustedProxyPeer('fd12::1')).toBe(true)
    expect(isTrustedProxyPeer('::1')).toBe(true)
    expect(isTrustedProxyPeer('203.0.113.55')).toBe(false)
    expect(isTrustedProxyPeer('8.8.8.8')).toBe(false)

    expect(buildTrustProxy(0)).toBe(false)
    const oneHop = buildTrustProxy(1)
    expect(typeof oneHop).toBe('function')
    if (typeof oneHop === 'function') {
      expect(oneHop('100.64.0.42', 0)).toBe(true)
      expect(oneHop('203.0.113.55', 0)).toBe(false)
      expect(oneHop('100.64.0.42', 1)).toBe(false)
    }
  })
})
