export interface ScenePass { sceneId: string; locationId: string | null }

export function payloadOf(token: string): Record<string, unknown> | null {
  const parts = token.split('.')
  if (parts.length !== 3 || !parts[1]) return null
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const padded = b64.padEnd(Math.ceil(b64.length / 4) * 4, '=')
    const json = typeof atob === 'function' ? atob(padded) : Buffer.from(parts[1], 'base64url').toString()
    const parsed = JSON.parse(json)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  } catch { return null }
}

/** The user a session token is for (`id`, or `sub`), or null. */
export function tokenUserId(token: string): string | null {
  const p = payloadOf(token)
  const id = p?.id ?? p?.sub
  return typeof id === 'string' && id ? id : null
}

/** A stored session is usable only if unexpired and of a known kind. Visitor passes (no scene) are never kept. */
export function readSession(token: string, now: number): { ok: false } | { ok: true; scenePass: ScenePass | null } {
  const p = payloadOf(token)
  if (!p || typeof p.exp !== 'number' || p.exp * 1000 <= now) return { ok: false }
  if (p.kind === 'account') return { ok: true, scenePass: null }
  if (p.kind === 'scene' && typeof p.sceneId === 'string') return { ok: true, scenePass: { sceneId: p.sceneId, locationId: typeof p.locationId === 'string' ? p.locationId : null } }
  return { ok: false }
}

/** Pages a scene pass may open: that scene's analytics. Extend here when HUD links to more scene pages. */
export function scenePassAllows(pathname: string, search: string, pass: ScenePass): boolean {
  if (pathname !== '/analytics' && !pathname.startsWith('/analytics/')) return false
  const q = new URLSearchParams(search)
  return q.get('scene') === pass.sceneId || (!!pass.locationId && q.get('location') === pass.locationId)
}

/** An unexpired trial session token (kept by the web app beside account sessions; never a scene pass). */
export function readTrialSession(token: string, now: number): boolean {
  const p = payloadOf(token)
  return !!p && typeof p.exp === 'number' && p.exp * 1000 > now && p.kind === 'trial'
}

/** Pages a trial session may open: the Design Studio, its scenes and the scene wizard, imports, Cities (public information), and the demo views. */
export function trialAllows(pathname: string): boolean {
  const p = pathname.replace(/\/+$/, '')
  if (p === '/studio' || p.startsWith('/studio/')) return true
  if (p === '/scenes' || p === '/spaces' || p === '/import' || p === '/virvi-cities') return true
  // `/scenes/new` and `/scenes/<id>`
  if (/^\/scenes\/[^/]+$/.test(p)) return true
  return /^\/demo\/[^/]+$/.test(p)
}
