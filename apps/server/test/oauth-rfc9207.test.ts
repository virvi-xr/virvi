import { describe, it, expect } from 'vitest'
import {
  buildAuthorizationServerMetadata,
  buildAuthorizationSuccessRedirect,
  buildOpenidConfiguration,
} from '../src/oauth/metadata.js'

describe('RFC 9207 issuer-bound OAuth & OIDC metadata and callbacks', () => {
  it('advertises authorization_response_iss_parameter_supported on both OAuth AS and OIDC discovery metadata', () => {
    const oauth = buildAuthorizationServerMetadata('https://api.virvi.io/', 'https://virvi.io/')
    const oidc = buildOpenidConfiguration('https://api.virvi.io/', 'https://virvi.io/')

    expect(oauth.authorization_response_iss_parameter_supported).toBe(true)
    expect(oidc.authorization_response_iss_parameter_supported).toBe(true)

    // Exact canonical issuer equality across both discovery documents and trailing-slash normalization
    expect(oauth.issuer).toBe('https://api.virvi.io')
    expect(oidc.issuer).toBe('https://api.virvi.io')
    expect(oauth.issuer).toBe(oidc.issuer)

    // Cross-origin separation preserved: dashboard hosts authorize UI, API hosts issuer & token endpoint
    expect(new URL(oauth.authorization_endpoint).origin).toBe('https://virvi.io')
    expect(new URL(oauth.token_endpoint).origin).toBe('https://api.virvi.io')
    expect(new URL(oidc.authorization_endpoint).origin).toBe('https://virvi.io')
    expect(new URL(oidc.token_endpoint).origin).toBe('https://api.virvi.io')
  })

  it('binds successful callbacks to the exact advertised issuer across environments', () => {
    for (const [apiBase, webBase] of [
      ['https://api.virvi.io', 'https://virvi.io'],
      ['https://api.virvi.io/', 'https://virvi.io/'],
      ['https://api.staging.virvi.io/', 'https://staging.virvi.io/'],
      ['http://localhost:3010', 'http://localhost:3000'],
    ] as const) {
      const meta = buildAuthorizationServerMetadata(apiBase, webBase)
      const redirect = buildAuthorizationSuccessRedirect({
        redirectUri: 'http://127.0.0.1:1455/auth/callback',
        code: 'code_123',
        state: 'state_abc',
        issuer: meta.issuer,
      })
      const url = new URL(redirect)
      expect(url.origin + url.pathname).toBe('http://127.0.0.1:1455/auth/callback')
      expect(url.searchParams.get('code')).toBe('code_123')
      expect(url.searchParams.get('state')).toBe('state_abc')
      expect(url.searchParams.getAll('iss')).toEqual([meta.issuer])
    }
  })

  it('prevents caller-controlled issuer substitution by overwriting any pre-existing iss query params', () => {
    const meta = buildAuthorizationServerMetadata('https://api.virvi.io', 'https://virvi.io')
    const redirect = buildAuthorizationSuccessRedirect({
      redirectUri: 'https://client.example/cb?iss=https%3A%2F%2Fevil.example&foo=1&iss=https%3A%2F%2Fother.example',
      code: 'code_xyz',
      state: 'st_1',
      issuer: meta.issuer,
    })
    const url = new URL(redirect)
    expect(url.searchParams.get('foo')).toBe('1')
    expect(url.searchParams.get('code')).toBe('code_xyz')
    expect(url.searchParams.get('state')).toBe('st_1')
    expect(url.searchParams.getAll('iss')).toEqual(['https://api.virvi.io'])
  })
})
