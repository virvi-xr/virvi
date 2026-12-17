import { createHash, createPublicKey, createVerify, randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { db } from '../src/db/connection.js'
import { identities, identityBindings, trustProfiles } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { createUser, randomWallet, testApp, tokenFor } from './helpers/factories.js'

const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const CALLBACK = 'https://app.example.com/auth/callback'

function pkce() {
  const verifier = b64url(randomBytes(32))
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) }
}

function verifyEs256Jwt(jwt: string, jwks: { keys: Array<Record<string, unknown>> }) {
  const parts = jwt.split('.')
  expect(parts).toHaveLength(3)
  const [hB64, pB64, sB64] = parts
  const header = JSON.parse(Buffer.from(hB64, 'base64url').toString('utf8'))
  const payload = JSON.parse(Buffer.from(pB64, 'base64url').toString('utf8'))
  expect(header.alg).toBe('ES256')
  const jwk = jwks.keys.find((k) => k.kid === header.kid)
  expect(jwk).toBeDefined()
  const pubKey = createPublicKey({ key: jwk as any, format: 'jwk' })
  const verifier = createVerify('SHA256')
  verifier.update(`${hB64}.${pB64}`)
  verifier.end()
  const ok = verifier.verify({ key: pubKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sB64, 'base64url'))
  expect(ok).toBe(true)
  return { header, payload }
}

describe('"Sign in with Virvi" OIDC Identity Provider (LIV-307)', () => {
  let app: Awaited<ReturnType<typeof testApp>>

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
  })

  afterEach(() => app.close())

  it('publishes OIDC discovery metadata and a valid ES256 JWKS document', async () => {
    const disc = await app.inject({ method: 'GET', url: '/.well-known/openid-configuration' })
    expect(disc.statusCode).toBe(200)
    const meta = disc.json()
    expect(meta).toMatchObject({
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code'],
      id_token_signing_alg_values_supported: ['ES256'],
      code_challenge_methods_supported: ['S256'],
      authorization_response_iss_parameter_supported: true,
    })
    expect(meta.scopes_supported).toEqual(expect.arrayContaining(['openid', 'profile', 'email', 'proof', 'wallets']))
    expect(meta.userinfo_endpoint).toMatch(/\/oauth\/userinfo$/)
    expect(meta.jwks_uri).toMatch(/\/\.well-known\/jwks\.json$/)

    const jwksRes = await app.inject({ method: 'GET', url: '/.well-known/jwks.json' })
    expect(jwksRes.statusCode).toBe(200)
    const jwks = jwksRes.json()
    expect(jwks.keys.length).toBeGreaterThanOrEqual(1)
    expect(jwks.keys[0]).toMatchObject({ kty: 'EC', crv: 'P-256', use: 'sig', alg: 'ES256' })
    expect(typeof jwks.keys[0].kid).toBe('string')
  })

  it('completes confidential OIDC flow with ES256 id_token verification, Virvi Proof + wallet claims, strict scope filtering, API isolation, and revocation', async () => {
    const dev = await createUser({ name: 'App Developer' })
    const wallet = randomWallet()
    const signer = await createUser({ name: 'Ada Lovelace', email: 'ada@virvi.test', wallet })

    // Create an active Virvi Proof identity + verified binding + trust profile for Ada
    const [identity] = await db
      .insert(identities)
      .values({
        urn: `urn:virvi:identity:${signer.id}`,
        ownerUserId: signer.id,
        handle: 'ada-proof',
        displayName: 'Ada Lovelace',
        avatarUrl: 'https://cdn.virvi.io/ada.png',
        genesisFingerprint: 'a'.repeat(96),
        status: 'active',
      })
      .returning()

    await db.insert(identityBindings).values({
      identityId: identity.id,
      kind: 'ethereum',
      externalId: wallet,
      displayLabel: wallet,
      status: 'active',
      verificationMethod: 'siwe_eip4361',
      proofEvidence: {},
    })

    await db.insert(trustProfiles).values({
      identityId: identity.id,
      karmaBalance: 14.5,
      uniqueEndorsersCount: 4,
    })

    // 1. Developer creates a confidential OAuth app
    const created = await app.inject({
      method: 'POST',
      url: '/api/oauth/apps',
      headers: { authorization: `Bearer ${tokenFor(dev)}` },
      payload: {
        name: 'Metaverse Portal',
        description: 'Community hub with Sign in with Virvi',
        homepageUrl: 'https://app.example.com',
        clientType: 'confidential',
        redirectUris: [CALLBACK],
        allowedScopes: ['openid', 'profile', 'email', 'proof', 'wallets'],
      },
    })
    expect(created.statusCode).toBe(201)
    const { app: oauthApp, clientSecret } = created.json()
    expect(oauthApp.clientType).toBe('confidential')
    expect(clientSecret).toMatch(/^vcs_/)

    // Cross-account developer cannot edit, rotate secret, or delete dev's app
    expect(
      (await app.inject({
        method: 'PATCH',
        url: `/api/oauth/apps/${oauthApp.id}`,
        headers: { authorization: `Bearer ${tokenFor(signer)}` },
        payload: { name: 'Hijacked' },
      })).statusCode,
    ).toBe(404)
    expect(
      (await app.inject({
        method: 'POST',
        url: `/api/oauth/apps/${oauthApp.id}/rotate-secret`,
        headers: { authorization: `Bearer ${tokenFor(signer)}` },
      })).statusCode,
    ).toBe(404)
    expect(
      (await app.inject({
        method: 'DELETE',
        url: `/api/oauth/apps/${oauthApp.id}`,
        headers: { authorization: `Bearer ${tokenFor(signer)}` },
      })).statusCode,
    ).toBe(404)

    // 2. Ada authorizes with full OIDC scopes + nonce + PKCE S256
    const { verifier, challenge } = pkce()
    const authRes = await app.inject({
      method: 'POST',
      url: '/api/oauth/authorize',
      headers: { authorization: `Bearer ${tokenFor(signer)}` },
      payload: {
        clientId: oauthApp.clientId,
        redirectUri: CALLBACK,
        codeChallenge: challenge,
        codeChallengeMethod: 'S256',
        scopes: ['openid', 'profile', 'email', 'proof', 'wallets'],
        nonce: 'nonce_abc_123',
        state: 'state_xyz',
      },
    })
    expect(authRes.statusCode).toBe(200)
    const oidcMeta = (await app.inject({ method: 'GET', url: '/.well-known/openid-configuration' })).json()
    const redirect = new URL(authRes.json().redirect)
    expect(redirect.origin + redirect.pathname).toBe(CALLBACK)
    expect(redirect.searchParams.get('state')).toBe('state_xyz')
    expect(redirect.searchParams.getAll('iss')).toEqual([oidcMeta.issuer])
    const code = redirect.searchParams.get('code')!

    // Wrong client_secret rejected with 401 BEFORE burning the code
    const badSecret = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${Buffer.from(`${oauthApp.clientId}:vcs_wrong`).toString('base64')}`,
      },
      payload: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        redirect_uri: CALLBACK,
      }).toString(),
    })
    expect(badSecret.statusCode).toBe(401)
    expect(badSecret.json().error).toBe('invalid_client')

    // Valid Basic auth + PKCE verifier exchanges code for ES256 id_token + userinfo-only access_token
    const tokRes = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${Buffer.from(`${oauthApp.clientId}:${clientSecret}`).toString('base64')}`,
      },
      payload: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        redirect_uri: CALLBACK,
      }).toString(),
    })
    expect(tokRes.statusCode).toBe(200)
    const tok = tokRes.json()
    expect(tok.token_type).toBe('Bearer')
    expect(tok.access_token).toMatch(/^virvi_oidc_/)
    expect(typeof tok.id_token).toBe('string')
    expect(tok.scope).toBe('openid profile email proof wallets')

    // Cryptographically verify id_token against /.well-known/jwks.json!
    const jwks = (await app.inject({ method: 'GET', url: '/.well-known/jwks.json' })).json()
    const { payload } = verifyEs256Jwt(tok.id_token, jwks)
    expect(payload).toMatchObject({
      sub: signer.id,
      aud: oauthApp.clientId,
      nonce: 'nonce_abc_123',
      name: 'Ada Lovelace',
      preferred_username: 'ada-proof',
      picture: 'https://cdn.virvi.io/ada.png',
      email: 'ada@virvi.test',
      email_verified: true,
      virvi_wallets: [wallet],
      virvi_proof: {
        handle: 'ada-proof',
        genesis_fingerprint: 'a'.repeat(96),
        verified: true,
        bindings_count: 1,
        karma: 14.5,
        trust_tier: 'contributor',
      },
    })

    // Single-use code replay fails
    const replay = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${Buffer.from(`${oauthApp.clientId}:${clientSecret}`).toString('base64')}`,
      },
      payload: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        redirect_uri: CALLBACK,
      }).toString(),
    })
    expect(replay.statusCode).toBe(400)
    expect(replay.json().error).toBe('invalid_grant')

    // /oauth/userinfo returns consented claims
    const uiRes = await app.inject({
      method: 'GET',
      url: '/oauth/userinfo',
      headers: { authorization: `Bearer ${tok.access_token}` },
    })
    expect(uiRes.statusCode).toBe(200)
    expect(uiRes.json()).toMatchObject({
      sub: signer.id,
      name: 'Ada Lovelace',
      email: 'ada@virvi.test',
      virvi_wallets: [wallet],
    })

    // STRICT TOKEN ISOLATION: OIDC access token MUST NOT authenticate Virvi API routes or MCP!
    expect((await app.inject({ method: 'GET', url: '/api/scenes', headers: { authorization: `Bearer ${tok.access_token}` } })).statusCode).toBe(401)
    expect((await app.inject({ method: 'GET', url: '/api/keys', headers: { authorization: `Bearer ${tok.access_token}` } })).statusCode).toBe(401)
    expect((await app.inject({ method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${tok.access_token}` }, payload: { jsonrpc: '2.0', id: 1, method: 'ping' } })).statusCode).toBe(401)

    // Shows up under Ada's connected apps (/api/oauth/grants), and revoking cuts off /oauth/userinfo immediately
    const grantsRes = await app.inject({
      method: 'GET',
      url: '/api/oauth/grants',
      headers: { authorization: `Bearer ${tokenFor(signer)}` },
    })
    expect(grantsRes.statusCode).toBe(200)
    expect(grantsRes.json().grants).toEqual([
      expect.objectContaining({
        clientId: oauthApp.clientId,
        appName: 'Metaverse Portal',
        scopes: ['openid', 'profile', 'email', 'proof', 'wallets'],
      }),
    ])

    const revokeRes = await app.inject({
      method: 'DELETE',
      url: `/api/oauth/grants/${oauthApp.clientId}`,
      headers: { authorization: `Bearer ${tokenFor(signer)}` },
    })
    expect(revokeRes.statusCode).toBe(200)

    expect(
      (await app.inject({
        method: 'GET',
        url: '/oauth/userinfo',
        headers: { authorization: `Bearer ${tok.access_token}` },
      })).statusCode,
    ).toBe(401)
  })

  it('omits unconsented claims (minimal openid+profile scope) and supports secret rotation + RFC 7009 revoke', async () => {
    const dev = await createUser({ name: 'Dev' })
    const user = await createUser({ name: 'Minimal User', email: 'secret@virvi.test', wallet: randomWallet() })

    const created = await app.inject({
      method: 'POST',
      url: '/api/oauth/apps',
      headers: { authorization: `Bearer ${tokenFor(dev)}` },
      payload: {
        name: 'Minimal App',
        clientType: 'confidential',
        redirectUris: [CALLBACK],
        allowedScopes: ['openid', 'profile'],
      },
    })
    const { app: oauthApp, clientSecret: oldSecret } = created.json()

    // Requesting disallowed scope (email) fails with invalid_scope
    const badScope = await app.inject({
      method: 'POST',
      url: '/api/oauth/authorize',
      headers: { authorization: `Bearer ${tokenFor(user)}` },
      payload: {
        clientId: oauthApp.clientId,
        redirectUri: CALLBACK,
        scopes: ['openid', 'profile', 'email'],
      },
    })
    expect(badScope.statusCode).toBe(400)
    expect(badScope.json().error).toBe('invalid_scope')

    // Rotate secret: old secret stops working, new secret works
    const rot = await app.inject({
      method: 'POST',
      url: `/api/oauth/apps/${oauthApp.id}/rotate-secret`,
      headers: { authorization: `Bearer ${tokenFor(dev)}` },
    })
    expect(rot.statusCode).toBe(200)
    const newSecret = rot.json().clientSecret
    expect(newSecret).not.toBe(oldSecret)

    const auth = await app.inject({
      method: 'POST',
      url: '/api/oauth/authorize',
      headers: { authorization: `Bearer ${tokenFor(user)}` },
      payload: {
        clientId: oauthApp.clientId,
        redirectUri: CALLBACK,
        scopes: ['openid', 'profile'],
      },
    })
    const code = new URL(auth.json().redirect).searchParams.get('code')!

    const oldTry = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: oauthApp.clientId,
        client_secret: oldSecret,
        code,
        redirect_uri: CALLBACK,
      }).toString(),
    })
    expect(oldTry.statusCode).toBe(401)

    const newTry = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: oauthApp.clientId,
        client_secret: newSecret,
        code,
        redirect_uri: CALLBACK,
      }).toString(),
    })
    expect(newTry.statusCode).toBe(200)
    const accessToken = newTry.json().access_token

    const ui = (await app.inject({
      method: 'GET',
      url: '/oauth/userinfo',
      headers: { authorization: `Bearer ${accessToken}` },
    })).json()
    expect(ui).toEqual({ sub: user.id, name: 'Minimal User' })
    expect(ui.email).toBeUndefined()
    expect(ui.virvi_proof).toBeUndefined()
    expect(ui.virvi_wallets).toBeUndefined()

    // RFC 7009 revoke with confidential client auth revokes the token
    const rev = await app.inject({
      method: 'POST',
      url: '/oauth/revoke',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        token: accessToken,
        client_id: oauthApp.clientId,
        client_secret: newSecret,
      }).toString(),
    })
    expect(rev.statusCode).toBe(200)
    expect(
      (await app.inject({
        method: 'GET',
        url: '/oauth/userinfo',
        headers: { authorization: `Bearer ${accessToken}` },
      })).statusCode,
    ).toBe(401)
  })
})
