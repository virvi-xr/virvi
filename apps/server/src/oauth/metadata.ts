/**
 * Pure RFC 8414 / OpenID Connect Discovery metadata & RFC 9207 issuer-bound redirect helpers.
 * Kept free of DB imports so it can be unit-tested in isolation and shared consistently across OAuth & OIDC routes.
 */

export function normalizeIssuer(url: string): string {
  return url.replace(/\/+$/, '')
}

export function buildAuthorizationServerMetadata(apiBase: string, webBase: string) {
  const issuer = normalizeIssuer(apiBase)
  const dashboard = normalizeIssuer(webBase)
  return {
    issuer,
    authorization_endpoint: `${dashboard}/oauth/authorize/`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['read', 'full'],
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${dashboard}/docs/agents/use-virvi-with-your-agent/`,
  }
}

export function buildOpenidConfiguration(apiBase: string, webBase: string) {
  const issuer = normalizeIssuer(apiBase)
  const dashboard = normalizeIssuer(webBase)
  return {
    issuer,
    authorization_endpoint: `${dashboard}/oauth/authorize/`,
    token_endpoint: `${issuer}/oauth/token`,
    userinfo_endpoint: `${issuer}/oauth/userinfo`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    jwks_uri: `${issuer}/.well-known/jwks.json`,
    registration_endpoint: `${issuer}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['ES256'],
    scopes_supported: ['openid', 'profile', 'email', 'proof', 'wallets', 'read', 'full'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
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
    service_documentation: `${dashboard}/docs/api/sign-in-with-virvi/`,
  }
}

/** Builds a successful authorization callback URL with RFC 9207 `iss` pinned to the canonical issuer. */
export function buildAuthorizationSuccessRedirect(opts: {
  redirectUri: string
  code: string
  state?: unknown
  issuer: string
}): string {
  const to = new URL(opts.redirectUri)
  to.searchParams.set('code', opts.code)
  if (typeof opts.state === 'string' && opts.state) to.searchParams.set('state', opts.state.slice(0, 500))
  to.searchParams.set('iss', normalizeIssuer(opts.issuer))
  return to.toString()
}
