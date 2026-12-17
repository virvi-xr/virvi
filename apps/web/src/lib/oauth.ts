import { API_URL } from './config'

/**
 * The OAuth / OIDC approval page (LIV-170 MCP OAuth & LIV-307 "Sign in with Virvi" OIDC):
 * parses and validates /oauth/authorize query params before anything is shown.
 * The server validates every parameter again; this decides which consent UI to render.
 */
export const OIDC_SCOPES = ['openid', 'profile', 'email', 'proof', 'wallets'] as const
export type OidcScope = (typeof OIDC_SCOPES)[number]
const OIDC_SCOPE_SET = new Set<string>(OIDC_SCOPES)

export interface AuthorizeRequest {
  mode: 'mcp' | 'oidc'
  clientId: string
  redirectUri: string
  codeChallenge: string | null
  state: string | null
  /** MCP mode: 'read' when the app asked only to read; the person can still choose either. */
  scope: 'read' | 'full' | null
  /** OIDC mode: validated identity scopes (always starts with 'openid'). */
  scopes: OidcScope[]
  /** OIDC mode: optional nonce echoed verbatim into the signed id_token. */
  nonce: string | null
}

/** OAuth redirect URIs must be https://, or loopback http:// (localhost / 127.0.0.1 / [::1]) with no fragment or credentials. */
export function isSafeOAuthRedirectUri(uri: string): boolean {
  if (!uri || /[\u0000-\u001f\u007f]/.test(uri)) return false
  try {
    const u = new URL(uri)
    if (u.hash || u.username || u.password) return false
    if (u.protocol === 'https:') return true
    if (u.protocol === 'http:') {
      return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]'
    }
    return false
  } catch {
    return false
  }
}

export function parseAuthorize(search: string): { ok: true; value: AuthorizeRequest } | { ok: false; error: string } {
  const q = new URLSearchParams(search)
  const clientId = q.get('client_id')
  const redirectUri = q.get('redirect_uri')
  const challenge = q.get('code_challenge')
  const challengeMethod = q.get('code_challenge_method')
  if (q.get('response_type') !== 'code') return { ok: false, error: 'This sign-in link is missing response_type=code.' }
  if (!clientId || !redirectUri) return { ok: false, error: 'This sign-in link is missing the app or where to send you back.' }
  if (!isSafeOAuthRedirectUri(redirectUri)) return { ok: false, error: "This app's redirect link isn't a valid HTTPS or localhost address." }

  const rawScope = (q.get('scope') ?? '').trim()
  const tokens = rawScope ? rawScope.split(/\s+/).filter(Boolean) : []
  if (tokens.includes('openid')) {
    const unknown = tokens.find((t) => !OIDC_SCOPE_SET.has(t))
    if (unknown) return { ok: false, error: `This app requested an unsupported scope (${unknown}).` }
    if (challenge && challengeMethod !== 'S256') {
      return { ok: false, error: "The app's PKCE challenge must use S256." }
    }
    if (!challenge && challengeMethod && challengeMethod !== 'S256') {
      return { ok: false, error: "The app's PKCE challenge must use S256." }
    }
    const scopes = OIDC_SCOPES.filter((s) => tokens.includes(s))
    return {
      ok: true,
      value: {
        mode: 'oidc',
        clientId,
        redirectUri,
        codeChallenge: challenge || null,
        state: q.get('state'),
        scope: null,
        scopes,
        nonce: q.get('nonce') || null,
      },
    }
  }

  if (challengeMethod !== 'S256' || !challenge) return { ok: false, error: "The app didn't send a PKCE challenge (S256), so Virvi can't connect it safely." }
  return {
    ok: true,
    value: {
      mode: 'mcp',
      clientId,
      redirectUri,
      codeChallenge: challenge,
      state: q.get('state'),
      scope: rawScope === 'read' ? 'read' : rawScope === 'full' ? 'full' : null,
      scopes: [],
      nonce: null,
    },
  }
}

/** Canonical RFC 9207 OAuth issuer identifier: matches the API server's `issuer` with trailing slashes stripped. */
export function canonicalOAuthIssuer(apiUrl: string = API_URL): string {
  return apiUrl.replace(/\/+$/, '')
}

/** Where Deny sends the person: the app's own redirect with access_denied and RFC 9207 `iss` (only one the app registered). */
export function deniedRedirect(
  r: Pick<AuthorizeRequest, 'redirectUri' | 'state'>,
  issuer: string = canonicalOAuthIssuer(),
): string {
  if (!isSafeOAuthRedirectUri(r.redirectUri)) throw new Error('Invalid redirect URI')
  const canonicalIss = canonicalOAuthIssuer(issuer)
  if (!canonicalIss) throw new Error('Invalid OAuth issuer')
  const u = new URL(r.redirectUri)
  u.searchParams.set('error', 'access_denied')
  if (r.state) u.searchParams.set('state', r.state)
  u.searchParams.set('iss', canonicalIss)
  return u.toString()
}

/** The host the app sends people back to, shown so a look-alike name gives itself away. */
export const redirectHost = (uri: string): string => {
  try { return new URL(uri).host } catch { return uri }
}
