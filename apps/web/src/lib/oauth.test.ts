import { describe, expect, it } from 'vitest'
import { deniedRedirect, isSafeOAuthRedirectUri, parseAuthorize, redirectHost } from './oauth'

describe('OAuth approval page (LIV-170 & LIV-307)', () => {
  const ok = '?response_type=code&client_id=vc_1&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcb&code_challenge=abc&code_challenge_method=S256&state=s1&scope=read'
  it('reads a well-formed MCP request', () => {
    expect(parseAuthorize(ok)).toEqual({
      ok: true,
      value: {
        mode: 'mcp',
        clientId: 'vc_1',
        redirectUri: 'https://claude.ai/cb',
        codeChallenge: 'abc',
        state: 's1',
        scope: 'read',
        scopes: [],
        nonce: null,
      },
    })
  })
  it('reads a well-formed OIDC Sign in with Virvi request (with or without PKCE)', () => {
    const oidc = '?response_type=code&client_id=vc_app&redirect_uri=https%3A%2F%2Fapp.example%2Fcb&scope=openid+profile+proof+wallets&nonce=n_123&state=s2'
    expect(parseAuthorize(oidc)).toEqual({
      ok: true,
      value: {
        mode: 'oidc',
        clientId: 'vc_app',
        redirectUri: 'https://app.example/cb',
        codeChallenge: null,
        state: 's2',
        scope: null,
        scopes: ['openid', 'profile', 'proof', 'wallets'],
        nonce: 'n_123',
      },
    })
    expect(parseAuthorize(`${oidc}&code_challenge=abc&code_challenge_method=plain`).ok).toBe(false)
    expect(parseAuthorize(`${oidc.replace('wallets', 'admin')}`).ok).toBe(false)
  })
  it('refuses a request without PKCE S256, a code response or a redirect', () => {
    expect(parseAuthorize(ok.replace('S256', 'plain')).ok).toBe(false)
    expect(parseAuthorize(ok.replace('response_type=code', 'response_type=token')).ok).toBe(false)
    expect(parseAuthorize('?response_type=code&client_id=vc_1').ok).toBe(false)
  })
  it('refuses unsafe redirect_uri schemes, non-loopback http, credentials, and fragments', () => {
    expect(isSafeOAuthRedirectUri('https://claude.ai/cb')).toBe(true)
    expect(isSafeOAuthRedirectUri('http://127.0.0.1:8787/cb')).toBe(true)
    expect(isSafeOAuthRedirectUri('http://localhost:3000/cb')).toBe(true)
    expect(isSafeOAuthRedirectUri('http://[::1]:3000/cb')).toBe(true)
    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'http://evil.example/cb',
      'https://user:pass@claude.ai/cb',
      'https://claude.ai/cb#frag',
    ]) {
      expect(isSafeOAuthRedirectUri(bad), bad).toBe(false)
      expect(parseAuthorize(`?response_type=code&client_id=vc_1&redirect_uri=${encodeURIComponent(bad)}&code_challenge=abc&code_challenge_method=S256`).ok, bad).toBe(false)
      expect(() => deniedRedirect({ redirectUri: bad, state: 's1' }), bad).toThrow()
    }
  })
  it("Deny goes back to the app's own redirect with access_denied and its state", () => {
    expect(deniedRedirect({ redirectUri: 'https://claude.ai/cb?x=1', state: 's1' })).toBe('https://claude.ai/cb?x=1&error=access_denied&state=s1')
    expect(redirectHost('https://claude.ai/cb')).toBe('claude.ai')
  })
})
