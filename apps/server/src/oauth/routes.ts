import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { and, desc, eq, gt, isNull, lt } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { oauthClients, oauthCodes, oauthIdentityTokens, users } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { getSceneAccess } from '../auth/permissions.js'
import { actorFromClaims } from '../auth/actor.js'
import { config } from '../config.js'
import { issueApiKey } from './keys.js'
import {
  OIDC_CLIENT_SECRET_PREFIX,
  OIDC_CODE_TTL_SECONDS,
  OIDC_SCOPES,
  OIDC_TOKEN_PREFIX,
  OIDC_TOKEN_TTL_SECONDS,
  buildOidcClaims,
  getOidcJwks,
  openidConfiguration,
  parseOidcScopes,
  signOidcIdToken,
} from './oidc.js'

/**
 * OAuth 2.1 for MCP clients (LIV-170) & OpenID Connect "Sign in with Virvi" Identity Provider (LIV-307):
 *
 * - Discovery & JWKS:
 *   - `GET /.well-known/oauth-protected-resource` (MCP)
 *   - `GET /.well-known/oauth-authorization-server` (MCP OAuth 2.1)
 *   - `GET /.well-known/openid-configuration` (OIDC Discovery)
 *   - `GET /.well-known/jwks.json` (ES256 public signing keys)
 * - Authorization & Tokens:
 *   - `POST /oauth/register` (RFC 7591 public dynamic client registration for MCP)
 *   - `GET  /api/oauth/clients/:clientId` (public client metadata for /oauth/authorize)
 *   - `POST /api/oauth/authorize` (signed-in account approves MCP API access OR OIDC identity scopes)
 *   - `POST /oauth/token` (authorization_code exchange: MCP API key OR ES256 id_token + userinfo-only token)
 *   - `GET|POST /oauth/userinfo` (OIDC claims strictly scoped to granted identity scopes)
 *   - `POST /oauth/revoke` (RFC 7009 token revocation)
 * - Developer OAuth Apps & Connected Sign-In Grants (signed-in interactive account session):
 *   - `GET    /api/oauth/apps`
 *   - `POST   /api/oauth/apps`
 *   - `PATCH  /api/oauth/apps/:id`
 *   - `POST   /api/oauth/apps/:id/rotate-secret`
 *   - `DELETE /api/oauth/apps/:id`
 *   - `GET    /api/oauth/grants`
 *   - `DELETE /api/oauth/grants/:clientId`
 */
export const OAUTH_TOKEN_DAYS = 90
const CODE_MINUTES = 10
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
const b64url = (buf: Buffer) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** A redirect URI a client may register: https anywhere, or http on this machine (desktop and CLI clients). */
export function redirectAllowed(uri: unknown): uri is string {
  if (typeof uri !== 'string' || uri.length > 500 || /[\x00-\x1f\x7f]/.test(uri)) return false
  let u: URL
  try { u = new URL(uri) } catch { return false }
  if (u.hash || u.username || u.password) return false
  if (u.protocol === 'https:') return true
  return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]')
}

function optionalHttpsUrl(raw: unknown): string | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null || raw === '') return null
  if (typeof raw !== 'string' || raw.length > 500 || /[\x00-\x1f\x7f]/.test(raw)) return undefined
  try {
    const u = new URL(raw.trim())
    if (u.username || u.password || u.hash) return undefined
    if (u.protocol !== 'https:') return undefined
    return u.toString()
  } catch {
    return undefined
  }
}

const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/
const NONCE_RE = /^[A-Za-z0-9._~-]{1,256}$/

function constantTimeEqualStr(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8')
  const bb = Buffer.from(b, 'utf8')
  return ab.length === bb.length && timingSafeEqual(ab, bb)
}

const api = () => config.publicUrl.replace(/\/+$/, '')
const web = () => config.webAppUrl.replace(/\/+$/, '')

export function authorizationServerMetadata() {
  return {
    issuer: api(),
    authorization_endpoint: `${web()}/oauth/authorize/`,
    token_endpoint: `${api()}/oauth/token`,
    registration_endpoint: `${api()}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['read', 'full'],
    service_documentation: `${web()}/docs/agents/use-virvi-with-your-agent/`,
  }
}

const oauthError = (reply: FastifyReply, status: number, error: string, description: string) =>
  reply.status(status).header('cache-control', 'no-store').send({ error, error_description: description })

function parseBasicClientAuth(header: string | undefined): { clientId: string; clientSecret: string } | null {
  if (!header || !header.startsWith('Basic ')) return null
  try {
    const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8')
    const idx = decoded.indexOf(':')
    if (idx <= 0) return null
    const clientId = decodeURIComponent(decoded.slice(0, idx))
    const clientSecret = decodeURIComponent(decoded.slice(idx + 1))
    if (!clientId || !clientSecret) return null
    return { clientId, clientSecret }
  } catch {
    return null
  }
}

function bearerTokenOf(request: FastifyRequest): string | null {
  const auth = request.headers.authorization
  if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return null
  const tok = auth.slice(7).trim()
  return tok || null
}

function formatDeveloperApp(c: typeof oauthClients.$inferSelect) {
  return {
    id: c.id,
    clientId: c.id,
    name: c.name,
    description: c.description,
    homepageUrl: c.homepageUrl,
    logoUrl: c.logoUrl,
    clientType: c.clientType,
    clientSecretPrefix: c.clientSecretPrefix,
    redirectUris: c.redirectUris,
    allowedScopes: c.allowedScopes,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  }
}

function requireInteractiveAccount(
  request: { user?: { id?: string; viaApiKey?: boolean; via?: string; readOnlyKey?: boolean; guest?: boolean; kind?: string; trial?: boolean } },
  reply: FastifyReply,
): boolean {
  const u = request.user
  if (!u?.id || u.viaApiKey || u.via || u.readOnlyKey || u.guest || u.kind !== 'account' || u.trial) {
    void reply.status(403).send({ error: 'account_required', message: 'Sign in with a Virvi account to manage OAuth apps.' })
    return false
  }
  return true
}

function registerFormParser(instance: FastifyInstance) {
  instance.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 16 * 1024 }, (_req, body, done) => {
    try {
      const params = new URLSearchParams(String(body))
      const parsed: Record<string, unknown> = Object.create(null)
      for (const [k, v] of params) {
        // RFC 6749 §3.2: parameters MUST NOT be included more than once
        if (k in parsed) {
          parsed.__duplicate_param = k
          break
        }
        parsed[k] = v
      }
      done(null, parsed)
    } catch (err) {
      done(err as Error, undefined)
    }
  })
}

export default async function oauthRoutes(app: FastifyInstance) {
  const resource = () => ({ resource: `${api()}/mcp`, authorization_servers: [api()], scopes_supported: ['read', 'full'], resource_name: 'Virvi' })
  app.get('/.well-known/oauth-protected-resource', async () => resource())
  app.get('/.well-known/oauth-protected-resource/mcp', async () => resource())
  app.get('/.well-known/oauth-authorization-server', async () => authorizationServerMetadata())

  // OpenID Connect Discovery & JWKS (LIV-307)
  app.get('/.well-known/openid-configuration', async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=300')
    return openidConfiguration(api(), web())
  })
  app.get('/.well-known/jwks.json', async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=300')
    return getOidcJwks()
  })

  // RFC 7591: anyone may register a public client; what it can do is decided by the person who approves it
  app.post('/oauth/register', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (request, reply) => {
    const b = (request.body ?? {}) as { client_name?: unknown; redirect_uris?: unknown; token_endpoint_auth_method?: unknown }
    const uris = b.redirect_uris
    if (!Array.isArray(uris) || uris.length < 1 || uris.length > 5 || !uris.every(redirectAllowed)) {
      return oauthError(reply, 400, 'invalid_redirect_uri', 'Give 1 to 5 redirect_uris: https, or http on localhost.')
    }
    if (b.token_endpoint_auth_method !== undefined && b.token_endpoint_auth_method !== 'none') {
      return oauthError(reply, 400, 'invalid_client_metadata', 'Only public clients (token_endpoint_auth_method "none") are supported.')
    }
    const rawName = typeof b.client_name === 'string' ? b.client_name.replace(/[\x00-\x1f\x7f]/g, '').trim() : ''
    const name = rawName ? rawName.slice(0, 100) : 'An AI app'
    const id = `vc_${b64url(randomBytes(18))}`
    const [row] = await db.insert(oauthClients).values({ id, name, redirectUris: [...new Set(uris as string[])] }).returning()
    return reply.status(201).header('cache-control', 'no-store').send({
      client_id: row.id, client_name: row.name, redirect_uris: row.redirectUris, client_id_issued_at: Math.floor(row.createdAt.getTime() / 1000),
      token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'],
    })
  })

  // The approval page reads the app's name and redirect URIs (public: a client id names no person)
  app.get<{ Params: { clientId: string } }>(
    '/api/oauth/clients/:clientId',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request, reply) => {
      reply.header('cache-control', 'no-store')
      if (request.params.clientId.length > 100) return reply.status(404).send({ error: 'client_not_found' })
      const [c] = await db.select().from(oauthClients).where(eq(oauthClients.id, request.params.clientId))
      if (!c) return reply.status(404).send({ error: 'client_not_found' })
      // Preserve exact shape for RFC 7591 dynamic public MCP clients (`ownerId === null`).
      if (!c.ownerId) {
        return reply.send({ clientId: c.id, name: c.name, redirectUris: c.redirectUris })
      }
      return reply.send({
        clientId: c.id,
        name: c.name,
        redirectUris: c.redirectUris,
        description: c.description,
        homepageUrl: c.homepageUrl,
        logoUrl: c.logoUrl,
        clientType: c.clientType,
        allowedScopes: c.allowedScopes,
      })
    },
  )

  // The signed-in person approves: a one-time code for either MCP API access or OIDC "Sign in with Virvi"
  app.post(
    '/api/oauth/authorize',
    { preHandler: [authenticate], config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const u = request.user
      if (!u || u.viaApiKey || u.via || u.readOnlyKey || u.guest || u.kind !== 'account' || u.trial) {
        return reply.status(403).send({ error: 'account_required', message: 'Sign in to Virvi to connect an app.' })
      }
      const b = (request.body ?? {}) as Record<string, unknown>
      const [c] = typeof b.clientId === 'string' ? await db.select().from(oauthClients).where(eq(oauthClients.id, b.clientId)) : []
      if (!c) return reply.status(400).send({ error: 'invalid_client', message: 'That app is not registered.' })
      if (typeof b.redirectUri !== 'string' || !c.redirectUris.includes(b.redirectUri)) {
        return reply.status(400).send({ error: 'invalid_redirect_uri', message: "That redirect isn't one the app registered." })
      }

      const isOidc = b.scopes !== undefined
      const hasPkce = typeof b.codeChallenge === 'string' && b.codeChallenge.length > 0

      // Public clients (and all MCP clients) ALWAYS require PKCE S256.
      // Confidential OIDC clients strongly support PKCE S256; if provided it MUST be S256.
      if (!isOidc || c.clientType !== 'confidential' || hasPkce) {
        if (b.codeChallengeMethod !== 'S256' || typeof b.codeChallenge !== 'string' || !PKCE_CHALLENGE_RE.test(b.codeChallenge)) {
          return reply.status(400).send({ error: 'invalid_request', message: 'The app must use PKCE with S256.' })
        }
      }

      // Opportunistically prune expired codes older than 1 hour.
      await db.delete(oauthCodes).where(lt(oauthCodes.expiresAt, new Date(Date.now() - 3_600_000)))

      const code = b64url(randomBytes(32))
      const now = new Date()

      if (isOidc) {
        // Strictly reject mixing OIDC identity scopes with API-key scopes.
        const parsedScopes = parseOidcScopes(b.scopes, c.allowedScopes)
        if (!parsedScopes) {
          return reply.status(400).send({
            error: 'invalid_scope',
            message: 'Requested identity scopes must include openid and only scopes allowed for this app.',
          })
        }
        let nonce: string | null = null
        if (b.nonce !== undefined && b.nonce !== null && b.nonce !== '') {
          if (typeof b.nonce !== 'string' || !NONCE_RE.test(b.nonce)) {
            return reply.status(400).send({ error: 'invalid_request', message: 'Invalid OIDC nonce parameter.' })
          }
          nonce = b.nonce
        }
        await db.insert(oauthCodes).values({
          codeHash: sha256(code),
          clientId: c.id,
          userId: request.user.id,
          redirectUri: b.redirectUri,
          codeChallenge: hasPkce ? String(b.codeChallenge) : '',
          access: 'oidc',
          scopes: parsedScopes,
          nonce,
          authTime: now,
          sceneIds: [],
          expiresAt: new Date(now.getTime() + OIDC_CODE_TTL_SECONDS * 1000),
        })
      } else {
        const access = b.access === 'read' ? 'read' : b.access === 'full' ? 'full' : null
        if (!access) return reply.status(400).send({ error: 'invalid_request', message: "access must be 'read' or 'full'" })
        const sceneIds = b.sceneIds === undefined ? [] : b.sceneIds
        if (!Array.isArray(sceneIds) || sceneIds.length > 50 || !sceneIds.every((x) => typeof x === 'string' && UUID.test(x))) {
          return reply.status(400).send({ error: 'invalid_request', message: 'sceneIds must be up to 50 scene ids' })
        }
        for (const sceneId of sceneIds as string[]) {
          if ((await getSceneAccess(actorFromClaims(request.user), sceneId)).level === 'none') {
            return reply.status(404).send({ error: 'scene_not_found', message: 'One of those scenes was not found.' })
          }
        }
        await db.insert(oauthCodes).values({
          codeHash: sha256(code),
          clientId: c.id,
          userId: request.user.id,
          redirectUri: b.redirectUri,
          codeChallenge: String(b.codeChallenge),
          access,
          scopes: [],
          sceneIds: [...new Set(sceneIds as string[])],
          expiresAt: new Date(now.getTime() + CODE_MINUTES * 60_000),
        })
      }

      const to = new URL(b.redirectUri)
      to.searchParams.set('code', code)
      if (typeof b.state === 'string' && b.state) to.searchParams.set('state', b.state.slice(0, 500))
      to.searchParams.set('iss', api())
      return reply.header('cache-control', 'no-store').header('pragma', 'no-cache').send({ redirect: to.toString() })
    },
  )

  // Token & revocation endpoints accept form bodies (RFC 6749) as well as JSON
  await app.register(async (token) => {
    registerFormParser(token)

    token.post('/oauth/token', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
      const b = (request.body ?? {}) as Record<string, unknown>
      if (b.__duplicate_param !== undefined) {
        return oauthError(reply, 400, 'invalid_request', 'Duplicate form parameters are not allowed.')
      }
      if (b.grant_type !== 'authorization_code') {
        return oauthError(reply, 400, 'unsupported_grant_type', 'Only authorization_code is supported.')
      }

      const basic = parseBasicClientAuth(request.headers.authorization)
      const clientId = basic?.clientId ?? (typeof b.client_id === 'string' ? b.client_id : null)
      const clientSecret = basic?.clientSecret ?? (typeof b.client_secret === 'string' ? b.client_secret : null)
      if (basic && typeof b.client_id === 'string' && b.client_id !== basic.clientId) {
        return oauthError(reply, 400, 'invalid_request', 'Conflicting client_id in Authorization header and body.')
      }

      const { code, code_verifier: verifier, redirect_uri: redirectUri } = b
      if (typeof code !== 'string' || !clientId || typeof redirectUri !== 'string') {
        return oauthError(reply, 400, 'invalid_request', 'code, client_id and redirect_uri are required.')
      }

      const [client] = await db.select().from(oauthClients).where(eq(oauthClients.id, clientId)).limit(1)
      if (!client) {
        return oauthError(reply, 401, 'invalid_client', 'Client authentication failed.')
      }

      // Confidential clients MUST authenticate with their secret (Basic or form POST).
      if (client.clientType === 'confidential') {
        if (!clientSecret || !client.clientSecretHash || !constantTimeEqualStr(sha256(clientSecret), client.clientSecretHash)) {
          return oauthError(reply, 401, 'invalid_client', 'Invalid client_secret.')
        }
      } else {
        // Public clients MUST present a valid RFC 7636 code_verifier before we touch the code.
        if (typeof verifier !== 'string') {
          return oauthError(reply, 400, 'invalid_request', 'code, code_verifier, client_id and redirect_uri are required.')
        }
        if (!PKCE_VERIFIER_RE.test(verifier)) {
          return oauthError(reply, 400, 'invalid_request', 'code_verifier must be 43 to 128 unreserved RFC 7636 characters.')
        }
      }

      if (verifier !== undefined && (typeof verifier !== 'string' || !PKCE_VERIFIER_RE.test(verifier))) {
        return oauthError(reply, 400, 'invalid_request', 'code_verifier must be 43 to 128 unreserved RFC 7636 characters.')
      }

      // Used once: the update that claims it is the only one that can succeed.
      const [row] = await db.update(oauthCodes).set({ usedAt: new Date() })
        .where(and(eq(oauthCodes.codeHash, sha256(code)), isNull(oauthCodes.usedAt), gt(oauthCodes.expiresAt, new Date())))
        .returning()
      if (!row || row.clientId !== clientId || row.redirectUri !== redirectUri) {
        return oauthError(reply, 400, 'invalid_grant', 'That code is not valid (used, expired, or for another app).')
      }

      if (row.codeChallenge) {
        if (typeof verifier !== 'string') {
          return oauthError(reply, 400, 'invalid_grant', 'The code_verifier is required.')
        }
        const computedChallenge = b64url(createHash('sha256').update(verifier).digest())
        if (!constantTimeEqualStr(computedChallenge, row.codeChallenge)) {
          return oauthError(reply, 400, 'invalid_grant', 'The code_verifier does not match.')
        }
      }

      const [owner] = await db.select({ id: users.id, suspendedAt: users.suspendedAt }).from(users).where(eq(users.id, row.userId)).limit(1)
      if (!owner || owner.suspendedAt) {
        return oauthError(reply, 400, 'invalid_grant', 'This account cannot issue access tokens.')
      }

      // OIDC "Sign in with Virvi" branch (strictly separate from Virvi API keys!)
      if (row.access === 'oidc' && row.scopes.includes('openid')) {
        const claims = await buildOidcClaims(row.userId, row.scopes)
        if (!claims) {
          return oauthError(reply, 400, 'invalid_grant', 'This account cannot issue identity tokens.')
        }
        const nowSec = Math.floor(Date.now() / 1000)
        const idTokenPayload: Record<string, unknown> = {
          ...claims,
          iss: api(),
          aud: client.id,
          iat: nowSec,
          exp: nowSec + OIDC_TOKEN_TTL_SECONDS,
          auth_time: row.authTime ? Math.floor(row.authTime.getTime() / 1000) : nowSec,
        }
        if (row.nonce) idTokenPayload.nonce = row.nonce

        const idToken = await signOidcIdToken(idTokenPayload)
        const rawAccessToken = `${OIDC_TOKEN_PREFIX}${b64url(randomBytes(32))}`
        const expiresAt = new Date(Date.now() + OIDC_TOKEN_TTL_SECONDS * 1000)

        await db.insert(oauthIdentityTokens).values({
          tokenHash: sha256(rawAccessToken),
          clientId: client.id,
          userId: row.userId,
          scopes: row.scopes,
          expiresAt,
        })

        // Best-effort opportunistic pruning of long-expired codes & tokens to keep tables lean.
        const staleCodeCutoff = new Date(Date.now() - 24 * 3600_000)
        const staleTokenCutoff = new Date(Date.now() - 30 * 86_400_000)
        void db.delete(oauthCodes).where(lt(oauthCodes.expiresAt, staleCodeCutoff)).catch(() => {})
        void db.delete(oauthIdentityTokens).where(lt(oauthIdentityTokens.expiresAt, staleTokenCutoff)).catch(() => {})

        return reply.header('cache-control', 'no-store').header('pragma', 'no-cache').send({
          access_token: rawAccessToken,
          token_type: 'Bearer',
          expires_in: OIDC_TOKEN_TTL_SECONDS,
          scope: row.scopes.join(' '),
          id_token: idToken,
        })
      }

      // Existing MCP API-key branch
      const { rawKey } = await issueApiKey({
        userId: row.userId,
        orgId: null,
        name: `${client.name || 'An AI app'} (connected app)`,
        access: row.access === 'read' ? 'read' : 'full',
        sceneIds: row.sceneIds,
        expiresAt: new Date(Date.now() + OAUTH_TOKEN_DAYS * 86_400_000),
        oauthClientId: row.clientId,
      })
      return reply.header('cache-control', 'no-store').header('pragma', 'no-cache').send({
        access_token: rawKey,
        token_type: 'Bearer',
        expires_in: OAUTH_TOKEN_DAYS * 86_400,
        scope: row.access,
      })
    })

    // RFC 7009: Token Revocation for OIDC identity tokens
    token.post('/oauth/revoke', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
      const b = (request.body ?? {}) as Record<string, unknown>
      const rawToken = typeof b.token === 'string' ? b.token.trim() : ''
      if (!rawToken || !rawToken.startsWith(OIDC_TOKEN_PREFIX)) {
        // RFC 7009 §2.2: unknown tokens return 200 OK
        return reply.header('cache-control', 'no-store').send({})
      }
      const [tokRow] = await db
        .select()
        .from(oauthIdentityTokens)
        .where(eq(oauthIdentityTokens.tokenHash, sha256(rawToken)))
        .limit(1)
      if (!tokRow) {
        return reply.header('cache-control', 'no-store').send({})
      }
      const [client] = await db.select().from(oauthClients).where(eq(oauthClients.id, tokRow.clientId)).limit(1)
      if (client?.clientType === 'confidential') {
        const basic = parseBasicClientAuth(request.headers.authorization)
        const clientId = basic?.clientId ?? (typeof b.client_id === 'string' ? b.client_id : null)
        const clientSecret = basic?.clientSecret ?? (typeof b.client_secret === 'string' ? b.client_secret : null)
        if (
          clientId !== client.id ||
          !clientSecret ||
          !client.clientSecretHash ||
          !constantTimeEqualStr(sha256(clientSecret), client.clientSecretHash)
        ) {
          return oauthError(reply, 401, 'invalid_client', 'Client authentication failed.')
        }
      }
      await db
        .update(oauthIdentityTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(oauthIdentityTokens.id, tokRow.id), isNull(oauthIdentityTokens.revokedAt)))
      return reply.header('cache-control', 'no-store').send({})
    })
  })

  // OIDC Core §5.3 UserInfo Endpoint (GET and POST)
  const handleUserinfo = async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'private, no-store')
    const rawToken = bearerTokenOf(request)
    if (!rawToken || !rawToken.startsWith(OIDC_TOKEN_PREFIX)) {
      return reply
        .status(401)
        .header('www-authenticate', 'Bearer error="invalid_token"')
        .send({ error: 'invalid_token', error_description: 'Missing or invalid OIDC access token.' })
    }
    const [tokRow] = await db
      .select()
      .from(oauthIdentityTokens)
      .where(
        and(
          eq(oauthIdentityTokens.tokenHash, sha256(rawToken)),
          isNull(oauthIdentityTokens.revokedAt),
          gt(oauthIdentityTokens.expiresAt, new Date()),
        ),
      )
      .limit(1)

    if (!tokRow) {
      return reply
        .status(401)
        .header('www-authenticate', 'Bearer error="invalid_token"')
        .send({ error: 'invalid_token', error_description: 'Token is invalid, expired, or revoked.' })
    }

    const claims = await buildOidcClaims(tokRow.userId, tokRow.scopes)
    if (!claims) {
      return reply
        .status(401)
        .header('www-authenticate', 'Bearer error="invalid_token"')
        .send({ error: 'invalid_token', error_description: 'Account is unavailable.' })
    }

    await db
      .update(oauthIdentityTokens)
      .set({ lastUsedAt: new Date() })
      .where(eq(oauthIdentityTokens.id, tokRow.id))

    return reply.send(claims)
  }

  app.get('/oauth/userinfo', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, handleUserinfo)
  app.post('/oauth/userinfo', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, handleUserinfo)

  // ── Developer OAuth Apps Management (LIV-307) ─────────────────────────────

  app.get('/api/oauth/apps', { preHandler: [authenticate] }, async (request, reply) => {
    reply.header('cache-control', 'private, no-store')
    if (!requireInteractiveAccount(request, reply)) return
    const rows = await db
      .select()
      .from(oauthClients)
      .where(eq(oauthClients.ownerId, request.user.id))
      .orderBy(desc(oauthClients.createdAt))
    return reply.send({ apps: rows.map(formatDeveloperApp) })
  })

  app.post('/api/oauth/apps', {
    preHandler: [authenticate],
    config: { rateLimit: { max: 20, timeWindow: '1 hour' } },
  }, async (request, reply) => {
    reply.header('cache-control', 'private, no-store')
    if (!requireInteractiveAccount(request, reply)) return
    const b = (request.body ?? {}) as Record<string, unknown>

    const rawName = typeof b.name === 'string' ? b.name.replace(/[\x00-\x1f\x7f]/g, '').trim() : ''
    if (!rawName || rawName.length > 100) {
      return reply.status(400).send({ error: 'invalid_name', message: 'App name is required (up to 100 characters).' })
    }
    const description =
      typeof b.description === 'string'
        ? b.description.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 300) || null
        : null
    const homepageUrl = optionalHttpsUrl(b.homepageUrl)
    if (b.homepageUrl !== undefined && homepageUrl === undefined) {
      return reply.status(400).send({ error: 'invalid_homepage_url', message: 'Homepage URL must be a valid https:// URL.' })
    }
    const logoUrl = optionalHttpsUrl(b.logoUrl)
    if (b.logoUrl !== undefined && logoUrl === undefined) {
      return reply.status(400).send({ error: 'invalid_logo_url', message: 'Logo URL must be a valid https:// URL.' })
    }
    const clientType = b.clientType === 'confidential' ? 'confidential' : b.clientType === 'public' || b.clientType === undefined ? 'public' : null
    if (!clientType) {
      return reply.status(400).send({ error: 'invalid_client_type', message: "clientType must be 'public' or 'confidential'." })
    }
    const uris = b.redirectUris
    if (!Array.isArray(uris) || uris.length < 1 || uris.length > 10 || !uris.every(redirectAllowed)) {
      return reply.status(400).send({ error: 'invalid_redirect_uris', message: 'Provide 1 to 10 valid https:// (or http://localhost) redirect URIs.' })
    }
    const allowedScopes =
      b.allowedScopes === undefined
        ? [...OIDC_SCOPES]
        : parseOidcScopes(b.allowedScopes)
    if (!allowedScopes) {
      return reply.status(400).send({ error: 'invalid_scopes', message: 'allowedScopes must include openid and valid OIDC scopes.' })
    }

    const existingCount = await db
      .select({ id: oauthClients.id })
      .from(oauthClients)
      .where(eq(oauthClients.ownerId, request.user.id))
    if (existingCount.length >= 25) {
      return reply.status(400).send({ error: 'app_limit_reached', message: 'You can create up to 25 OAuth apps per account.' })
    }

    const id = `vc_${b64url(randomBytes(18))}`
    let rawSecret: string | null = null
    let secretHash: string | null = null
    let secretPrefix: string | null = null
    if (clientType === 'confidential') {
      rawSecret = `${OIDC_CLIENT_SECRET_PREFIX}${b64url(randomBytes(32))}`
      secretHash = sha256(rawSecret)
      secretPrefix = rawSecret.slice(0, 12)
    }

    const [created] = await db
      .insert(oauthClients)
      .values({
        id,
        ownerId: request.user.id,
        name: rawName,
        description,
        homepageUrl: homepageUrl ?? null,
        logoUrl: logoUrl ?? null,
        clientType,
        clientSecretHash: secretHash,
        clientSecretPrefix: secretPrefix,
        redirectUris: [...new Set(uris as string[])],
        allowedScopes,
      })
      .returning()

    return reply.status(201).send({
      app: formatDeveloperApp(created),
      ...(rawSecret ? { clientSecret: rawSecret } : {}),
    })
  })

  app.patch<{ Params: { id: string } }>(
    '/api/oauth/apps/:id',
    { preHandler: [authenticate] },
    async (request, reply) => {
      reply.header('cache-control', 'private, no-store')
      if (!requireInteractiveAccount(request, reply)) return
      const { id } = request.params
      const [existing] = await db
        .select()
        .from(oauthClients)
        .where(and(eq(oauthClients.id, id), eq(oauthClients.ownerId, request.user.id)))
        .limit(1)
      if (!existing) return reply.status(404).send({ error: 'app_not_found' })

      const b = (request.body ?? {}) as Record<string, unknown>
      const updates: Partial<typeof oauthClients.$inferInsert> = { updatedAt: new Date() }

      if (b.name !== undefined) {
        const rawName = typeof b.name === 'string' ? b.name.replace(/[\x00-\x1f\x7f]/g, '').trim() : ''
        if (!rawName || rawName.length > 100) {
          return reply.status(400).send({ error: 'invalid_name', message: 'App name must be 1 to 100 characters.' })
        }
        updates.name = rawName
      }
      if (b.description !== undefined) {
        updates.description =
          typeof b.description === 'string'
            ? b.description.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 300) || null
            : null
      }
      if (b.homepageUrl !== undefined) {
        const homepageUrl = optionalHttpsUrl(b.homepageUrl)
        if (homepageUrl === undefined) {
          return reply.status(400).send({ error: 'invalid_homepage_url', message: 'Homepage URL must be a valid https:// URL.' })
        }
        updates.homepageUrl = homepageUrl
      }
      if (b.logoUrl !== undefined) {
        const logoUrl = optionalHttpsUrl(b.logoUrl)
        if (logoUrl === undefined) {
          return reply.status(400).send({ error: 'invalid_logo_url', message: 'Logo URL must be a valid https:// URL.' })
        }
        updates.logoUrl = logoUrl
      }
      if (b.redirectUris !== undefined) {
        if (!Array.isArray(b.redirectUris) || b.redirectUris.length < 1 || b.redirectUris.length > 10 || !b.redirectUris.every(redirectAllowed)) {
          return reply.status(400).send({ error: 'invalid_redirect_uris', message: 'Provide 1 to 10 valid https:// (or http://localhost) redirect URIs.' })
        }
        updates.redirectUris = [...new Set(b.redirectUris as string[])]
      }
      if (b.allowedScopes !== undefined) {
        const parsed = parseOidcScopes(b.allowedScopes)
        if (!parsed) {
          return reply.status(400).send({ error: 'invalid_scopes', message: 'allowedScopes must include openid and valid OIDC scopes.' })
        }
        updates.allowedScopes = parsed
      }

      const [updated] = await db
        .update(oauthClients)
        .set(updates)
        .where(and(eq(oauthClients.id, id), eq(oauthClients.ownerId, request.user.id)))
        .returning()
      return reply.send({ app: formatDeveloperApp(updated) })
    },
  )

  app.post<{ Params: { id: string } }>(
    '/api/oauth/apps/:id/rotate-secret',
    { preHandler: [authenticate], config: { rateLimit: { max: 15, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      reply.header('cache-control', 'private, no-store')
      if (!requireInteractiveAccount(request, reply)) return
      const { id } = request.params
      const [existing] = await db
        .select()
        .from(oauthClients)
        .where(and(eq(oauthClients.id, id), eq(oauthClients.ownerId, request.user.id)))
        .limit(1)
      if (!existing) return reply.status(404).send({ error: 'app_not_found' })
      if (existing.clientType !== 'confidential') {
        return reply.status(400).send({ error: 'not_confidential', message: 'Only confidential OAuth apps have a client secret.' })
      }
      const rawSecret = `${OIDC_CLIENT_SECRET_PREFIX}${b64url(randomBytes(32))}`
      const [updated] = await db
        .update(oauthClients)
        .set({
          clientSecretHash: sha256(rawSecret),
          clientSecretPrefix: rawSecret.slice(0, 12),
          updatedAt: new Date(),
        })
        .where(and(eq(oauthClients.id, id), eq(oauthClients.ownerId, request.user.id)))
        .returning()
      return reply.send({ app: formatDeveloperApp(updated), clientSecret: rawSecret })
    },
  )

  app.delete<{ Params: { id: string } }>(
    '/api/oauth/apps/:id',
    { preHandler: [authenticate] },
    async (request, reply) => {
      reply.header('cache-control', 'private, no-store')
      if (!requireInteractiveAccount(request, reply)) return
      const { id } = request.params
      const deleted = await db
        .delete(oauthClients)
        .where(and(eq(oauthClients.id, id), eq(oauthClients.ownerId, request.user.id)))
        .returning({ id: oauthClients.id })
      if (!deleted.length) return reply.status(404).send({ error: 'app_not_found' })
      return reply.send({ deleted: true })
    },
  )

  // ── User's Connected "Sign in with Virvi" App Grants ──────────────────────

  app.get('/api/oauth/grants', { preHandler: [authenticate] }, async (request, reply) => {
    reply.header('cache-control', 'private, no-store')
    if (!requireInteractiveAccount(request, reply)) return
    const rows = await db
      .select({
        clientId: oauthIdentityTokens.clientId,
        scopes: oauthIdentityTokens.scopes,
        createdAt: oauthIdentityTokens.createdAt,
        lastUsedAt: oauthIdentityTokens.lastUsedAt,
        appName: oauthClients.name,
        homepageUrl: oauthClients.homepageUrl,
      })
      .from(oauthIdentityTokens)
      .innerJoin(oauthClients, eq(oauthIdentityTokens.clientId, oauthClients.id))
      .where(and(eq(oauthIdentityTokens.userId, request.user.id), isNull(oauthIdentityTokens.revokedAt)))
      .orderBy(desc(oauthIdentityTokens.createdAt))

    const byClient = new Map<string, {
      clientId: string
      appName: string
      homepageUrl: string | null
      scopes: string[]
      firstConnectedAt: string
      lastUsedAt: string | null
    }>()

    for (const r of rows) {
      const existing = byClient.get(r.clientId)
      if (!existing) {
        byClient.set(r.clientId, {
          clientId: r.clientId,
          appName: r.appName,
          homepageUrl: r.homepageUrl,
          scopes: [...new Set(r.scopes)],
          firstConnectedAt: r.createdAt.toISOString(),
          lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
        })
      } else {
        existing.scopes = [...new Set([...existing.scopes, ...r.scopes])]
        if (r.createdAt.toISOString() < existing.firstConnectedAt) {
          existing.firstConnectedAt = r.createdAt.toISOString()
        }
        if (r.lastUsedAt && (!existing.lastUsedAt || r.lastUsedAt.toISOString() > existing.lastUsedAt)) {
          existing.lastUsedAt = r.lastUsedAt.toISOString()
        }
      }
    }

    return reply.send({ grants: [...byClient.values()] })
  })

  app.delete<{ Params: { clientId: string } }>(
    '/api/oauth/grants/:clientId',
    { preHandler: [authenticate] },
    async (request, reply) => {
      reply.header('cache-control', 'private, no-store')
      if (!requireInteractiveAccount(request, reply)) return
      const { clientId } = request.params
      const revoked = await db
        .update(oauthIdentityTokens)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(oauthIdentityTokens.userId, request.user.id),
            eq(oauthIdentityTokens.clientId, clientId),
            isNull(oauthIdentityTokens.revokedAt),
          ),
        )
        .returning({ id: oauthIdentityTokens.id })
      if (!revoked.length) return reply.status(404).send({ error: 'grant_not_found' })
      return reply.send({ revoked: true, count: revoked.length })
    },
  )
}
