import crypto from 'node:crypto'
import { config } from '../config.js'

const APPLE_ISSUER = 'https://appleid.apple.com'
const APPLE_KEYS_URL = `${APPLE_ISSUER}/auth/keys`
const APPLE_TOKEN_URL = `${APPLE_ISSUER}/auth/token`
const JWKS_TTL_MS = 3600_000
/** At most one fetch of Apple's keys a minute for a key id the cached set doesn't have. */
const JWKS_REFETCH_MIN_MS = 60_000

export interface AppleIdentity { sub: string; email: string | null; emailVerified: boolean }
export interface AppleJwk { kty: string; kid?: string; alg?: string; [k: string]: unknown }
export interface AppleJwks { keys: AppleJwk[] }

export interface AppleSigninConfig { teamId: string; keyId: string; serviceId: string; privateKey: string }

/** True when all four Sign in with Apple settings are present. */
export const appleConfigured = () => !!(config.appleSigninServiceId && config.appleSigninTeamId && config.appleSigninKeyId && config.appleSigninPrivateKey)

const b64u = (v: object | Buffer) => Buffer.from(v instanceof Buffer ? v : JSON.stringify(v)).toString('base64url')

/** The ES256 JWT Apple takes as the client secret. The key may carry literal `\n` escapes (env vars). Never log the result. */
export function buildAppleClientSecret(c: AppleSigninConfig, nowMs = Date.now()): string {
  const key = crypto.createPrivateKey(c.privateKey.replace(/\\n/g, '\n'))
  const iat = Math.floor(nowMs / 1000)
  const input = `${b64u({ alg: 'ES256', kid: c.keyId })}.${b64u({ iss: c.teamId, iat, exp: iat + 300, aud: APPLE_ISSUER, sub: c.serviceId })}`
  const sig = crypto.sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' })
  return `${input}.${b64u(sig)}`
}

/** The id_token names a key the given set doesn't have (Apple may have rotated its keys). */
export class AppleUnknownKeyError extends Error {
  constructor() { super('unknown signing key') }
}

/** Checks an Apple id_token's signature against the JWKS, its issuer, audience (our service id) and expiry. Throws if anything is off. */
export function verifyAppleIdToken(idToken: string, jwks: AppleJwks, nowMs = Date.now()): AppleIdentity {
  const parts = idToken.split('.')
  if (parts.length !== 3) throw new Error('malformed id_token')
  let rawHeader: unknown
  let rawClaims: unknown
  try {
    rawHeader = JSON.parse(Buffer.from(parts[0], 'base64url').toString())
    rawClaims = JSON.parse(Buffer.from(parts[1], 'base64url').toString())
  } catch { throw new Error('malformed id_token') }
  if (!rawHeader || typeof rawHeader !== 'object' || Array.isArray(rawHeader) || !rawClaims || typeof rawClaims !== 'object' || Array.isArray(rawClaims)) {
    throw new Error('malformed id_token')
  }
  const header = rawHeader as { alg?: unknown; kid?: unknown }
  const claims = rawClaims as Record<string, unknown>
  if (header.alg !== 'RS256' && header.alg !== 'ES256') throw new Error('unsupported id_token algorithm')
  if (typeof header.kid !== 'string' || !header.kid) throw new Error('malformed id_token')
  const expectedKty = header.alg === 'RS256' ? 'RSA' : 'EC'
  const jwk = jwks.keys.find((k) => k.kid === header.kid && k.kty === expectedKty && (!k.alg || k.alg === header.alg))
  if (!jwk) throw new AppleUnknownKeyError()
  const key = crypto.createPublicKey({ key: jwk as crypto.JsonWebKey, format: 'jwk' })
  const ok = crypto.verify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`), header.alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : key, Buffer.from(parts[2], 'base64url'))
  if (!ok) throw new Error('bad id_token signature')
  if (claims.iss !== APPLE_ISSUER) throw new Error('wrong id_token issuer')
  if (!config.appleSigninServiceId || claims.aud !== config.appleSigninServiceId) throw new Error('wrong id_token audience')
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp <= nowMs / 1000) throw new Error('id_token expired')
  if (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf) || claims.nbf > nowMs / 1000 + 60)) {
    throw new Error('id_token not yet valid')
  }
  if (typeof claims.sub !== 'string' || !claims.sub) throw new Error('id_token has no subject')
  const email = typeof claims.email === 'string' && claims.email ? claims.email : null
  // Apple only returns addresses it has verified, relay addresses included
  return { sub: claims.sub, email, emailVerified: true }
}

let jwksCache: { at: number; jwks: AppleJwks } | null = null
let lastRefetchAt = -Infinity

/** Test hook: forgets the cached keys and the last refetch. */
export function resetAppleKeysForTests(): void {
  jwksCache = null
  lastRefetchAt = -Infinity
}

/** The network calls, replaceable in tests. */
const APPLE_REVOKE_URL = 'https://appleid.apple.com/auth/revoke'

const clientSecret = () => buildAppleClientSecret({
  teamId: config.appleSigninTeamId!, keyId: config.appleSigninKeyId!, serviceId: config.appleSigninServiceId!, privateKey: config.appleSigninPrivateKey!,
})

export const appleClient = {
  /** Apple's current keys, from the network. */
  async downloadJwks(): Promise<AppleJwks> {
    const res = await fetch(APPLE_KEYS_URL, { redirect: 'error', signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error(`Apple keys request failed (${res.status})`)
    const jwks = (await res.json()) as AppleJwks
    if (!Array.isArray(jwks?.keys)) throw new Error('Apple keys response malformed')
    return jwks
  },
  /** The keys, cached for an hour; `fresh` skips the cache (and refills it). */
  async fetchJwks(opts: { fresh?: boolean } = {}): Promise<AppleJwks> {
    if (!opts.fresh && jwksCache && Date.now() - jwksCache.at < JWKS_TTL_MS) return jwksCache.jwks
    const jwks = await appleClient.downloadJwks()
    jwksCache = { at: Date.now(), jwks }
    return jwks
  },
  /** Trades the authorization code for the id_token, and the refresh token Apple gives with it (kept to revoke on account deletion). */
  async exchangeCode(code: string, redirectUri: string): Promise<{ idToken: string; refreshToken?: string }> {
    const body = new URLSearchParams({
      client_id: config.appleSigninServiceId!,
      client_secret: clientSecret(),
      code,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
    })
    const res = await fetch(APPLE_TOKEN_URL, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error(`Apple token request failed (${res.status})`)
    const json = (await res.json()) as { id_token?: string; refresh_token?: string }
    if (!json.id_token) throw new Error('Apple token response had no id_token')
    return { idToken: json.id_token, refreshToken: typeof json.refresh_token === 'string' && json.refresh_token ? json.refresh_token : undefined }
  },
  /** Revokes a user's Apple refresh token (Apple requires it when a Sign in with Apple account is deleted). */
  async revoke(refreshToken: string): Promise<void> {
    const body = new URLSearchParams({
      client_id: config.appleSigninServiceId!, client_secret: clientSecret(), token: refreshToken, token_type_hint: 'refresh_token',
    })
    const res = await fetch(APPLE_REVOKE_URL, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error(`Apple revoke failed (${res.status})`)
  },
}

/**
 * Verifies an id_token against Apple's keys (verifyAppleIdToken). A key id the cached keys don't have (Apple rotated
 * them) fetches the keys again and retries, once, and not more than once a minute whatever the tokens say.
 */
export async function verifyAppleIdTokenFresh(idToken: string, nowMs = Date.now()): Promise<AppleIdentity> {
  try {
    return verifyAppleIdToken(idToken, await appleClient.fetchJwks(), nowMs)
  } catch (e) {
    if (!(e instanceof AppleUnknownKeyError) || nowMs - lastRefetchAt < JWKS_REFETCH_MIN_MS) throw e
    lastRefetchAt = nowMs
    return verifyAppleIdToken(idToken, await appleClient.fetchJwks({ fresh: true }), nowMs)
  }
}

/** Apple's `user` form field (first authorization only) is a JSON string: the name, or null when absent or unreadable. */
export function appleNameFromUserField(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  try {
    const n = (JSON.parse(raw) as { name?: { firstName?: unknown; lastName?: unknown } })?.name
    const full = [n?.firstName, n?.lastName].filter((p): p is string => typeof p === 'string' && p.trim() !== '').map((p) => p.trim()).join(' ')
    return full.slice(0, 100) || null
  } catch { return null }
}
