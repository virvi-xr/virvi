import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { rscBrowserRedirectTarget } from '../src/app.js'
import { testApp } from './helpers/factories.js'

describe('Next.js static-export RSC index.txt browser redirect', () => {
  it('computes clean redirects for browser navigations to /index.txt while preserving RSC fetches and non-doc paths', () => {
    const docHeaders = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'sec-fetch-dest': 'document' }

    expect(rscBrowserRedirectTarget('/proof/index.txt', docHeaders)).toBe('/proof/')
    expect(rscBrowserRedirectTarget('/proof/index.txt/', docHeaders)).toBe('/proof/')
    expect(rscBrowserRedirectTarget('/proof/index.txt?_rsc=abc12', docHeaders)).toBe('/proof/')
    expect(rscBrowserRedirectTarget('/proof/manage/index.txt', docHeaders)).toBe('/proof/manage/')
    expect(rscBrowserRedirectTarget('/identity/index.txt?tab=reputation&_rsc=xyz', docHeaders)).toBe('/identity/?tab=reputation')
    expect(rscBrowserRedirectTarget('/index.txt', docHeaders)).toBe('/')

    // Real Next.js client-router RSC fetches MUST NOT be redirected
    expect(rscBrowserRedirectTarget('/proof/index.txt', { rsc: '1', accept: '*/*' })).toBeNull()
    expect(rscBrowserRedirectTarget('/proof/index.txt', { rsc: '1', ...docHeaders })).toBeNull()

    // Any non-RSC request to */index.txt or */__next.*.txt redirects cleanly; unrelated .txt files stay untouched
    expect(rscBrowserRedirectTarget('/proof/index.txt', { accept: 'text/plain' })).toBe('/proof/')
    expect(rscBrowserRedirectTarget('/proof/__next.proof.txt', {})).toBe('/proof/')
    expect(rscBrowserRedirectTarget('/robots.txt', docHeaders)).toBeNull()
    expect(rscBrowserRedirectTarget('/llms.txt', docHeaders)).toBeNull()
    expect(rscBrowserRedirectTarget('/api/proof/index.txt', docHeaders)).toBeNull()
    expect(rscBrowserRedirectTarget('/docs/proof/index.txt', docHeaders)).toBeNull()
    // Reject protocol-relative open redirect attempts
    expect(rscBrowserRedirectTarget('//evil.com/index.txt', docHeaders)).toBeNull()
  })

  describe('HTTP integration', () => {
    let app: Awaited<ReturnType<typeof testApp>>

    beforeEach(async () => {
      app = await testApp()
    })

    afterEach(async () => {
      await app.close()
    })

    it('redirects browser document requests for /proof/index.txt to /proof/ with 302', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/proof/index.txt?_rsc=stale123',
        headers: { accept: 'text/html,application/xhtml+xml', 'sec-fetch-dest': 'document' },
      })
      expect(res.statusCode).toBe(302)
      expect(res.headers.location).toBe('/proof/')
      expect(res.headers['cache-control']).toBe('no-store')
      expect(String(res.headers.vary ?? '')).toContain('RSC')
    })

    it('does not redirect RSC flight fetches carrying rsc: 1', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/proof/index.txt?_rsc=fresh123',
        headers: { rsc: '1', accept: '*/*' },
      })
      expect(res.statusCode).not.toBe(302)
    })
  })
})
