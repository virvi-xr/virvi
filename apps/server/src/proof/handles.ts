/**
 * Strict ASCII handle validation and reserved-name blocklist for Virvi Proof (LIV-268).
 *
 * Rejects all non-ASCII characters (preventing Unicode confusable/homoglyph impersonation),
 * leading/trailing/consecutive hyphens, and reserved platform routes.
 */

export const HANDLE_REGEX = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/
export const IDENTITY_URN_REGEX = /^urn:virvi:identity:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const RESERVED_HANDLES = new Set([
  'about',
  'account',
  'accounts',
  'admin',
  'administrator',
  'api',
  'app',
  'auth',
  'billing',
  'challenge',
  'challenges',
  'continuity',
  'create',
  'credential',
  'credentials',
  'dashboard',
  'docs',
  'enroll',
  'help',
  'home',
  'identities',
  'identity',
  'index',
  'keys',
  'livication',
  'login',
  'logout',
  'manage',
  'manifest',
  'me',
  'new',
  'null',
  'oauth',
  'official',
  'org',
  'orgs',
  'owner',
  'passkey',
  'passkeys',
  'privacy',
  'profile',
  'profiles',
  'proof',
  'proofs',
  'recover',
  'recovery',
  'revoke',
  'root',
  'security',
  'settings',
  'signin',
  'signout',
  'signup',
  'staff',
  'static',
  'status',
  'studio',
  'support',
  'system',
  'team',
  'terms',
  'transparency',
  'undefined',
  'verify',
  'virvi',
  'virvi-proof',
  'virvixr',
  'vlm',
  'well-known',
  'www',
])

export function validateHandle(raw: unknown): { ok: true; handle: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Handle must be a string' }
  }
  const trimmed = raw.trim().toLowerCase()
  if (trimmed.length < 3 || trimmed.length > 32) {
    return { ok: false, error: 'Handle must be between 3 and 32 characters' }
  }
  // Reject non-ASCII or disallowed punctuation before regex check so errors stay clear
  if (/[^\x20-\x7e]/.test(raw)) {
    return { ok: false, error: 'Handle must use plain ASCII letters, numbers, and hyphens only' }
  }
  if (!HANDLE_REGEX.test(trimmed)) {
    return { ok: false, error: 'Handle must start and end with a letter or number and contain only lowercase a-z, 0-9, and hyphens' }
  }
  if (trimmed.includes('--')) {
    return { ok: false, error: 'Handle cannot contain consecutive hyphens' }
  }
  if (RESERVED_HANDLES.has(trimmed)) {
    return { ok: false, error: 'That handle is reserved' }
  }
  return { ok: true, handle: trimmed }
}

export function isIdentityUrn(raw: string): boolean {
  return IDENTITY_URN_REGEX.test(raw.trim())
}
