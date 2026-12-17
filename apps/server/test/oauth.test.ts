import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHash, randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { users } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { testApp, createUser, createScene, tokenFor, type TestUser } from './helpers/factories.js'
import { redirectAllowed } from '../src/oauth/routes.js'

/** LIV-170: OAuth 2.1 with PKCE for MCP clients; the token is an API key tied to the app. */
const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback'

describe('OAuth for MCP clients', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); app = await testApp() })
  afterEach(() => app.close())

  const register = () => app.inject({ method: 'POST', url: '/oauth/register', payload: { client_name: 'Claude', redirect_uris: [REDIRECT] } })
  const pkce = () => {
    const verifier = b64url(randomBytes(32))
    return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) }
  }
  const approve = (u: TestUser, body: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/api/oauth/authorize', headers: { authorization: `Bearer ${tokenFor(u)}` }, payload: body })
  const exchange = (form: Record<string, string>) =>
    app.inject({ method: 'POST', url: '/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams(form).toString() })

  it('publishes its metadata, and /mcp says where to sign in', async () => {
    const meta = (await app.inject({ method: 'GET', url: '/.well-known/oauth-authorization-server' })).json()
    expect(meta).toMatchObject({
      code_challenge_methods_supported: ['S256'],
      grant_types_supported: ['authorization_code'],
      token_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
    })
    expect(meta.authorization_endpoint).toMatch(/\/oauth\/authorize\/$/)
    expect(meta.issuer).not.toMatch(/\/$/)
    expect((await app.inject({ method: 'GET', url: '/.well-known/oauth-protected-resource' })).json().resource).toMatch(/\/mcp$/)
    const unauth = await app.inject({ method: 'POST', url: '/mcp', payload: { jsonrpc: '2.0', id: 1, method: 'ping' } })
    expect(unauth.statusCode).toBe(401)
    expect(unauth.headers['www-authenticate']).toMatch(/resource_metadata=".*\/\.well-known\/oauth-protected-resource"/)
  })

  it('register → approve → token → use, as a read-only, scene-limited connected app', async () => {
    const owner = await createUser()
    const { scene } = await createScene(owner, 'Club')
    const other = await createScene(owner, 'Other')
    const reg = await register()
    expect(reg.statusCode).toBe(201)
    const clientId = reg.json().client_id
    expect((await app.inject({ method: 'GET', url: `/api/oauth/clients/${clientId}` })).json()).toEqual({ clientId, name: 'Claude', redirectUris: [REDIRECT] })

    const { verifier, challenge } = pkce()
    const ok = await approve(owner, { clientId, redirectUri: REDIRECT, codeChallenge: challenge, codeChallengeMethod: 'S256', state: 'xyz', access: 'read', sceneIds: [scene.id] })
    expect(ok.statusCode).toBe(200)
    expect(ok.headers['cache-control']).toBe('no-store')
    expect(ok.headers['pragma']).toBe('no-cache')
    const meta = (await app.inject({ method: 'GET', url: '/.well-known/oauth-authorization-server' })).json()
    const to = new URL(ok.json().redirect)
    expect(to.origin + to.pathname).toBe(REDIRECT)
    expect(to.searchParams.get('state')).toBe('xyz')
    expect(to.searchParams.getAll('iss')).toEqual([meta.issuer])
    const code = to.searchParams.get('code')!

    // Malformed / short RFC 7636 verifier rejected with invalid_request before consuming the code
    expect((await exchange({ grant_type: 'authorization_code', code, code_verifier: 'too-short', client_id: clientId, redirect_uri: REDIRECT })).json().error).toBe('invalid_request')

    // A wrong verifier of valid length fails, and burns the code
    expect((await exchange({ grant_type: 'authorization_code', code, code_verifier: 'x'.repeat(43), client_id: clientId, redirect_uri: REDIRECT })).json().error).toBe('invalid_grant')
    const { verifier: v2, challenge: c2 } = pkce()
    const code2 = new URL((await approve(owner, { clientId, redirectUri: REDIRECT, codeChallenge: c2, codeChallengeMethod: 'S256', access: 'read', sceneIds: [scene.id] })).json().redirect).searchParams.get('code')!
    const tok = await exchange({ grant_type: 'authorization_code', code: code2, code_verifier: v2, client_id: clientId, redirect_uri: REDIRECT })
    expect(tok.statusCode).toBe(200)
    expect(tok.json()).toMatchObject({ token_type: 'Bearer', scope: 'read', expires_in: 90 * 86400 })
    // A code works once
    expect((await exchange({ grant_type: 'authorization_code', code: code2, code_verifier: v2, client_id: clientId, redirect_uri: REDIRECT })).json().error).toBe('invalid_grant')
    void verifier

    const access = tok.json().access_token
    const mcp = (body: unknown) => app.inject({ method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${access}` }, payload: body as any })
    const tools = (await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).json().result.tools.map((t: any) => t.name)
    expect(tools).toContain('get_scene')
    expect(tools).not.toContain('add_instance') // read-only
    const call = async (sceneId: string) => (await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_scene', arguments: { sceneId } } })).json().result.isError
    expect(await call(scene.id)).toBe(false)
    expect(await call(other.scene.id)).toBe(true) // scene-limited

    // It shows in Settings as a connected app, and deleting it cuts the app off
    const keys = (await app.inject({ method: 'GET', url: '/api/keys', headers: { authorization: `Bearer ${tokenFor(owner)}` } })).json().keys
    expect(keys).toEqual([expect.objectContaining({ name: 'Claude (connected app)', oauthClientId: clientId, access: 'read', sceneIds: [scene.id] })])
    await app.inject({ method: 'DELETE', url: `/api/keys/${keys[0].id}`, headers: { authorization: `Bearer ${tokenFor(owner)}` } })
    expect((await mcp({ jsonrpc: '2.0', id: 3, method: 'ping' })).statusCode).toBe(401)
  })

  it('refuses bad registrations, unregistered redirects, missing PKCE, and anyone but a signed-in account', async () => {
    expect((await app.inject({ method: 'POST', url: '/oauth/register', payload: { redirect_uris: ['http://evil.example/cb'] } })).statusCode).toBe(400)
    expect((await app.inject({ method: 'POST', url: '/oauth/register', payload: { redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_basic' } })).statusCode).toBe(400)
    const clientId = (await register()).json().client_id
    const owner = await createUser()
    const { challenge } = pkce()
    expect((await approve(owner, { clientId, redirectUri: 'https://elsewhere.example/cb', codeChallenge: challenge, codeChallengeMethod: 'S256', access: 'full' })).json().error).toBe('invalid_redirect_uri')
    expect((await approve(owner, { clientId, redirectUri: REDIRECT, codeChallenge: challenge, codeChallengeMethod: 'plain', access: 'full' })).json().error).toBe('invalid_request')
    expect((await app.inject({ method: 'POST', url: '/api/oauth/authorize', payload: { clientId } })).statusCode).toBe(401)
    const theirs = await createScene(await createUser())
    expect((await approve(owner, { clientId, redirectUri: REDIRECT, codeChallenge: challenge, codeChallengeMethod: 'S256', access: 'full', sceneIds: [theirs.scene.id] })).statusCode).toBe(404)
    expect((await exchange({ grant_type: 'password', username: 'a', password: 'b' })).json().error).toBe('unsupported_grant_type')
  })

  it('redirect URIs: https, or http on this machine', () => {
    expect(redirectAllowed('https://claude.ai/api/mcp/auth_callback')).toBe(true)
    expect(redirectAllowed('http://localhost:6274/oauth/callback')).toBe(true)
    expect(redirectAllowed('http://127.0.0.1:33418/')).toBe(true)
    expect(redirectAllowed('http://example.com/cb')).toBe(false)
    expect(redirectAllowed('javascript:alert(1)')).toBe(false)
    expect(redirectAllowed('https://a.example/cb#frag')).toBe(false)
    expect(redirectAllowed('https://user:pass@claude.ai/cb')).toBe(false)
    expect(redirectAllowed('http://user@localhost:6274/cb')).toBe(false)
    expect(redirectAllowed('https://claude.ai/cb\r\nX-Injected: 1')).toBe(false)
    expect(redirectAllowed('https://claude.ai/cb\tfoo')).toBe(false)
  })

  it('rejects duplicate form parameters on /oauth/token (RFC 6749 §3.2)', async () => {
    const dup = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'grant_type=authorization_code&client_id=a&client_id=b&code=x&code_verifier=' + 'v'.repeat(43) + '&redirect_uri=' + encodeURIComponent(REDIRECT),
    })
    expect(dup.statusCode).toBe(400)
    expect(dup.json().error).toBe('invalid_request')
  })

  it('strips control chars from client_name and refuses token exchange if the authorizing account was suspended', async () => {
    const reg = await app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: { client_name: 'Agent\r\n\x07App', redirect_uris: [REDIRECT] },
    })
    expect(reg.statusCode).toBe(201)
    expect(reg.json().client_name).toBe('AgentApp')

    const owner = await createUser()
    const { verifier, challenge } = pkce()
    const ok = await approve(owner, {
      clientId: reg.json().client_id,
      redirectUri: REDIRECT,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      access: 'read',
    })
    expect(ok.statusCode).toBe(200)
    const code = new URL(ok.json().redirect).searchParams.get('code')!

    // Suspend the account before the client exchanges the code
    await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, owner.id))
    const tok = await exchange({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: reg.json().client_id,
      redirect_uri: REDIRECT,
    })
    expect(tok.statusCode).toBe(400)
    expect(tok.json().error).toBe('invalid_grant')
  })

  it('binds cross-origin authorization callbacks to the canonical issuer and prevents caller-controlled iss substitution (RFC 9207)', async () => {
    const meta = (await app.inject({ method: 'GET', url: '/.well-known/oauth-authorization-server' })).json()
    expect(meta.authorization_response_iss_parameter_supported).toBe(true)

    const spoofedCallback = 'http://127.0.0.1:1455/auth/callback?iss=https%3A%2F%2Fevil.example&keep=1'
    const reg = await app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: { client_name: 'Codex CLI', redirect_uris: [spoofedCallback] },
    })
    expect(reg.statusCode).toBe(201)
    const owner = await createUser()
    const { challenge } = pkce()
    const ok = await approve(owner, {
      clientId: reg.json().client_id,
      redirectUri: spoofedCallback,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: 'codex-state',
      access: 'read',
      // Attacker-supplied issuer in body must be ignored
      iss: 'https://attacker.example',
      issuer: 'https://attacker.example',
    })
    expect(ok.statusCode).toBe(200)
    const to = new URL(ok.json().redirect)
    expect(to.origin + to.pathname).toBe('http://127.0.0.1:1455/auth/callback')
    expect(to.searchParams.get('keep')).toBe('1')
    expect(to.searchParams.get('state')).toBe('codex-state')
    expect(to.searchParams.getAll('iss')).toEqual([meta.issuer])
  })
})
