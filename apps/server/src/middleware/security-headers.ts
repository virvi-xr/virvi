import type { FastifyInstance, FastifyRequest } from 'fastify'
import { config } from '../config.js'

/**
 * Global HTTP security headers for Virvi (dashboard, docs, API, uploads).
 *
 * Applied via an `onSend` hook on the root Fastify instance so every response —
 * including static files, API JSON, error responses, and 404s — carries baseline
 * browser hardening without overwriting route-specific headers already set.
 */

export const PERMISSIONS_POLICY = 'camera=(self), microphone=(), geolocation=(), payment=(self)'
export const HSTS_VALUE = 'max-age=31536000; includeSubDomains'

/** Strict CSP for non-HTML API, webhook, OAuth, MCP, metrics, and uploaded-file endpoints. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'"

/**
 * Content-Security-Policy for the static Next.js dashboard, Starlight docs, and Swagger UI.
 *
 * - `'unsafe-inline'` in script-src / style-src is required by Next.js static export hydration
 *   and inline styles (no SSR per-request nonces exist on static exports).
 * - `'wasm-unsafe-eval'` + `worker-src 'self' blob:` support Three.js / Draco / KTX2 WASM decoders.
 * - `https://challenges.cloudflare.com` supports Cloudflare Turnstile bot checks on /try/*.
 * - `https://*.stripe.com` supports Stripe payment frames if embedded.
 * - `connect-src` allows `https:` and `wss:` (plus `ws:` only on plain-HTTP self-hosted installs)
 *   for Colyseus rooms, R2/S3 uploads, Polygon RPCs, and Decentraland/Hyperfy endpoints.
 */
function buildWebCsp(allowInsecureWs: boolean): string {
  const connectSrc = allowInsecureWs
    ? "connect-src 'self' https: wss: ws: data: blob:"
    : "connect-src 'self' https: wss: data: blob:"
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://challenges.cloudflare.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob: https:",
    "font-src 'self' data:",
    connectSrc,
    "frame-src 'self' https://challenges.cloudflare.com https://*.stripe.com",
    "worker-src 'self' blob:",
  ].join('; ')
}

export const WEB_CSP_HTTPS = buildWebCsp(false)
export const WEB_CSP_HTTP = buildWebCsp(true)

const SENSITIVE_REFERRER_PREFIXES = [
  '/auth/handoff',
  '/auth/callback',
  '/auth/reset-password',
  '/auth/verify-email',
  '/auth/invite',
  '/auth/world-login',
  '/reset-password',
  '/verify-email',
  '/app-signed-in',
  '/welcome-back',
  '/vip',
  '/pair',
  '/u',
  '/studio/invite',
  '/s',
  '/proof',
  '/contracts/share',
  '/contracts/vault',
  '/claim',
  '/oauth/authorize',
]

function matchesSegmentPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`)
}

/** True for endpoints that serve API JSON, uploads, or machine protocols rather than web HTML. */
export function isStrictApiPath(pathname: string): boolean {
  if (matchesSegmentPrefix(pathname, '/api/docs')) return false
  // Next.js OAuth consent page is an HTML web route; /oauth/token and /oauth/register stay strict API.
  if (matchesSegmentPrefix(pathname, '/oauth/authorize')) return false
  return (
    matchesSegmentPrefix(pathname, '/api') ||
    matchesSegmentPrefix(pathname, '/.well-known') ||
    matchesSegmentPrefix(pathname, '/hook') ||
    matchesSegmentPrefix(pathname, '/oauth') ||
    matchesSegmentPrefix(pathname, '/mcp') ||
    matchesSegmentPrefix(pathname, '/metrics') ||
    matchesSegmentPrefix(pathname, '/uploads')
  )
}

/** True for URLs that may carry single-use codes, tokens, invite links, or identity proof challenges. */
export function isSensitiveReferrerPath(pathname: string): boolean {
  return SENSITIVE_REFERRER_PREFIXES.some((prefix) => matchesSegmentPrefix(pathname, prefix))
}

/** True when HSTS should be advertised (HTTPS request, cloud mode, or HTTPS PUBLIC_URL). */
export function isHttpsDeployment(request: FastifyRequest): boolean {
  return (
    request.protocol === 'https' ||
    config.mode === 'cloud' ||
    config.publicUrl.startsWith('https://')
  )
}

function requestPathname(url: string): string {
  const q = url.indexOf('?')
  return q === -1 ? url : url.slice(0, q)
}

export function registerSecurityHeaders(app: FastifyInstance): void {
  app.addHook('onSend', async (request, reply, payload) => {
    const pathname = requestPathname(request.url ?? '/')
    const https = isHttpsDeployment(request)

    if (!reply.hasHeader('x-content-type-options')) {
      reply.header('X-Content-Type-Options', 'nosniff')
    }
    if (!reply.hasHeader('x-frame-options')) {
      reply.header('X-Frame-Options', 'DENY')
    }
    if (!reply.hasHeader('referrer-policy')) {
      reply.header(
        'Referrer-Policy',
        isSensitiveReferrerPath(pathname) ? 'no-referrer' : 'strict-origin-when-cross-origin',
      )
    }
    if (!reply.hasHeader('permissions-policy')) {
      reply.header('Permissions-Policy', PERMISSIONS_POLICY)
    }
    if (https && !reply.hasHeader('strict-transport-security')) {
      reply.header('Strict-Transport-Security', HSTS_VALUE)
    }
    if (!reply.hasHeader('content-security-policy')) {
      reply.header(
        'Content-Security-Policy',
        isStrictApiPath(pathname) ? API_CSP : (https ? WEB_CSP_HTTPS : WEB_CSP_HTTP),
      )
    }

    return payload
  })
}
