/**
 * "Sign in with Virvi" — OpenID Connect (OIDC) Core, Asymmetric ES256 JWKS, and Virvi Proof Claims (LIV-307).
 *
 * - Asymmetric P-256 (`ES256`) signing keys persisted in `oidc_signing_keys` with private PKCS#8 PEM
 *   encrypted at rest via HKDF-SHA256 + AES-256-GCM derived from `config.jwtSecret`.
 * - Strictly separates OIDC identity tokens (`virvi_oidc_...` in `oauth_identity_tokens`) from Virvi
 *   dashboard/MCP API keys (`api_keys`), so identity tokens can ONLY read `/oauth/userinfo` and never
 *   call Virvi management APIs.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createSign,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from 'node:crypto'
import { and, desc, eq, isNull } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { identities, identityBindings, oidcSigningKeys, trustProfiles, users } from '../db/schema.js'
import { config } from '../config.js'
import { verifiedWalletsOf } from '../analytics/claims.js'
import { computeTrustTier } from '../trust/math.js'

export const OIDC_SCOPES = ['openid', 'profile', 'email', 'proof', 'wallets'] as const
export type OidcScope = (typeof OIDC_SCOPES)[number]
const OIDC_SCOPE_SET = new Set<string>(OIDC_SCOPES)

export const OIDC_TOKEN_PREFIX = 'virvi_oidc_'
export const OIDC_CLIENT_SECRET_PREFIX = 'vcs_'
export const OIDC_TOKEN_TTL_SECONDS = 3600 // 1 hour
export const OIDC_CODE_TTL_SECONDS = 120 // 2 minutes

const b64url = (buf: Buffer | string) =>
  (typeof buf === 'string' ? Buffer.from(buf, 'utf8') : buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

function wrappingKey(): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(config.jwtSecret, 'utf8'),
      Buffer.from('virvi-oidc-key-wrap-salt-v1', 'utf8'),
      Buffer.from('virvi-oidc-es256-signing-key-v1', 'utf8'),
      32,
    ),
  )
}

function encryptPem(pem: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', wrappingKey(), iv)
  const enc = Buffer.concat([cipher.update(pem, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`
}

function decryptPem(payload: string): string {
  const parts = payload.split('.')
  if (parts.length !== 3) throw new Error('Invalid encrypted OIDC key format')
  const [ivB64, tagB64, encB64] = parts
  const decipher = createDecipheriv('aes-256-gcm', wrappingKey(), Buffer.from(ivB64, 'base64url'))
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'))
  return Buffer.concat([decipher.update(Buffer.from(encB64, 'base64url')), decipher.final()]).toString('utf8')
}

export interface ActiveOidcSigningKey {
  kid: string
  alg: 'ES256'
  publicJwk: Record<string, unknown>
  privateKey: KeyObject
}

/**
 * Returns the active ES256 signing keypair from `oidc_signing_keys`, generating and persisting one on first use.
 * Safe across multiple replicas (`onConflictDoNothing` + re-select).
 */
export async function getActiveOidcSigningKey(): Promise<ActiveOidcSigningKey> {
  const existing = await db
    .select()
    .from(oidcSigningKeys)
    .where(and(eq(oidcSigningKeys.active, true), isNull(oidcSigningKeys.retiredAt)))
    .orderBy(desc(oidcSigningKeys.createdAt))
    .limit(1)

  if (existing.length > 0) {
    const row = existing[0]
    return {
      kid: row.kid,
      alg: 'ES256',
      publicJwk: row.publicJwk,
      privateKey: createPrivateKey(decryptPem(row.privateKeyEnc)),
    }
  }

  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const rawJwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>
  const thumbprint = createHash('sha256')
    .update(JSON.stringify({ crv: rawJwk.crv, kty: rawJwk.kty, x: rawJwk.x, y: rawJwk.y }))
    .digest('base64url')
    .slice(0, 24)
  const kid = `virvi-es256-${thumbprint}`
  const publicJwk: Record<string, unknown> = {
    kty: rawJwk.kty,
    crv: rawJwk.crv,
    x: rawJwk.x,
    y: rawJwk.y,
    kid,
    use: 'sig',
    alg: 'ES256',
  }
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()

  await db
    .insert(oidcSigningKeys)
    .values({
      kid,
      alg: 'ES256',
      publicJwk,
      privateKeyEnc: encryptPem(pem),
      active: true,
    })
    .onConflictDoNothing()

  const [fresh] = await db
    .select()
    .from(oidcSigningKeys)
    .where(and(eq(oidcSigningKeys.active, true), isNull(oidcSigningKeys.retiredAt)))
    .orderBy(desc(oidcSigningKeys.createdAt))
    .limit(1)

  if (!fresh) {
    return { kid, alg: 'ES256', publicJwk, privateKey }
  }
  return {
    kid: fresh.kid,
    alg: 'ES256',
    publicJwk: fresh.publicJwk,
    privateKey: createPrivateKey(decryptPem(fresh.privateKeyEnc)),
  }
}

/** Returns the public JWKS document (`{ keys: [...] }`) for `GET /.well-known/jwks.json`. */
export async function getOidcJwks(): Promise<{ keys: Array<Record<string, unknown>> }> {
  await getActiveOidcSigningKey()
  const rows = await db
    .select({ publicJwk: oidcSigningKeys.publicJwk })
    .from(oidcSigningKeys)
    .where(isNull(oidcSigningKeys.retiredAt))
    .orderBy(desc(oidcSigningKeys.createdAt))
  return { keys: rows.map((r) => r.publicJwk) }
}

/** Signs an OIDC `id_token` as an RFC 7515 compact JWS with `ES256` (IEEE P1363 64-byte signature). */
export async function signOidcIdToken(payload: Record<string, unknown>): Promise<string> {
  const key = await getActiveOidcSigningKey()
  const header = { alg: 'ES256', typ: 'JWT', kid: key.kid }
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`
  const signer = createSign('SHA256')
  signer.update(signingInput)
  signer.end()
  const sig = signer.sign({ key: key.privateKey, dsaEncoding: 'ieee-p1363' })
  return `${signingInput}.${b64url(sig)}`
}

/**
 * Validates and normalizes an OIDC scope list.
 * Requires `'openid'`, allows only known OIDC identity scopes, and enforces client `allowedScopes` if given.
 */
export function parseOidcScopes(raw: unknown, allowedScopes?: readonly string[]): OidcScope[] | null {
  const parts = Array.isArray(raw)
    ? raw.filter((x): x is string => typeof x === 'string')
    : typeof raw === 'string'
      ? raw.trim().split(/\s+/).filter(Boolean)
      : []

  if (parts.length === 0 || parts.length > OIDC_SCOPES.length) return null
  const unique: OidcScope[] = []
  const allowed = allowedScopes ? new Set(allowedScopes) : null
  for (const s of parts) {
    if (!OIDC_SCOPE_SET.has(s)) return null
    if (allowed && !allowed.has(s)) return null
    if (!unique.includes(s as OidcScope)) unique.push(s as OidcScope)
  }
  if (!unique.includes('openid')) return null
  return unique
}

export interface VirviProofOidcClaim {
  handle: string
  urn: string
  genesis_fingerprint: string
  verified: boolean
  bindings_count: number
  karma: number
  trust_tier: string
  trust_tier_label: string
}

/**
 * Builds OIDC claims for a Virvi user filtered strictly to the granted scopes.
 * Always includes `sub`.
 */
export async function buildOidcClaims(
  userId: string,
  scopes: readonly string[],
): Promise<Record<string, unknown> | null> {
  const user = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: {
      id: true,
      displayName: true,
      email: true,
      emailVerifiedAt: true,
      suspendedAt: true,
    },
  })
  if (!user || user.suspendedAt) return null

  const scopeSet = new Set(scopes)
  const claims: Record<string, unknown> = { sub: user.id }

  const needsIdentity = scopeSet.has('profile') || scopeSet.has('proof')
  let identity: {
    id: string
    urn: string
    handle: string
    displayName: string
    avatarUrl: string | null
    genesisFingerprint: string
  } | null = null

  if (needsIdentity) {
    const [row] = await db
      .select({
        id: identities.id,
        urn: identities.urn,
        handle: identities.handle,
        displayName: identities.displayName,
        avatarUrl: identities.avatarUrl,
        genesisFingerprint: identities.genesisFingerprint,
      })
      .from(identities)
      .where(and(eq(identities.ownerUserId, user.id), eq(identities.status, 'active')))
      .limit(1)
    identity = row ?? null
  }

  if (scopeSet.has('profile')) {
    claims.name = user.displayName
    if (identity) {
      claims.preferred_username = identity.handle
      if (identity.avatarUrl) claims.picture = identity.avatarUrl
    }
  }

  if (scopeSet.has('email') && user.email) {
    claims.email = user.email
    claims.email_verified = Boolean(user.emailVerifiedAt)
  }

  if (scopeSet.has('proof')) {
    if (!identity) {
      claims.virvi_proof = null
    } else {
      const activeBindings = await db
        .select({ id: identityBindings.id })
        .from(identityBindings)
        .where(and(eq(identityBindings.identityId, identity.id), eq(identityBindings.status, 'active')))
      const [trust] = await db
        .select({
          karmaBalance: trustProfiles.karmaBalance,
          uniqueEndorsersCount: trustProfiles.uniqueEndorsersCount,
        })
        .from(trustProfiles)
        .where(eq(trustProfiles.identityId, identity.id))
        .limit(1)

      const bindingsCount = activeBindings.length
      const karma = Math.round((trust?.karmaBalance ?? 0) * 100) / 100
      const tier = computeTrustTier({
        karma,
        uniqueEndorsers: trust?.uniqueEndorsersCount ?? 0,
        verifiedSignalsCount: bindingsCount,
      })

      const proofClaim: VirviProofOidcClaim = {
        handle: identity.handle,
        urn: identity.urn,
        genesis_fingerprint: identity.genesisFingerprint,
        verified: bindingsCount > 0,
        bindings_count: bindingsCount,
        karma,
        trust_tier: tier.tier,
        trust_tier_label: tier.label,
      }
      claims.virvi_proof = proofClaim
    }
  }

  if (scopeSet.has('wallets')) {
    claims.virvi_wallets = await verifiedWalletsOf(user.id)
  }

  return claims
}

export function openidConfiguration(apiBase: string, webBase: string) {
  return {
    issuer: apiBase,
    authorization_endpoint: `${webBase}/oauth/authorize/`,
    token_endpoint: `${apiBase}/oauth/token`,
    userinfo_endpoint: `${apiBase}/oauth/userinfo`,
    revocation_endpoint: `${apiBase}/oauth/revoke`,
    jwks_uri: `${apiBase}/.well-known/jwks.json`,
    registration_endpoint: `${apiBase}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['ES256'],
    scopes_supported: ['openid', 'profile', 'email', 'proof', 'wallets', 'read', 'full'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
    code_challenge_methods_supported: ['S256'],
    claims_supported: [
      'sub',
      'iss',
      'aud',
      'exp',
      'iat',
      'auth_time',
      'nonce',
      'name',
      'preferred_username',
      'picture',
      'email',
      'email_verified',
      'virvi_proof',
      'virvi_wallets',
    ],
    service_documentation: `${webBase}/docs/developers/sign-in-with-virvi/`,
  }
}
