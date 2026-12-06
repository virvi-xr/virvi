import { createHmac, timingSafeEqual } from 'node:crypto'
import { config } from '../config.js'

/**
 * Signed, short-lived URLs for render frames: the only studio files a browser ever receives. The token names one
 * frame; the server builds the store key from its verified fields, so no token can reach a GLB, checker report or
 * workspace.
 */

export type RenderFrame = { designId: string; revisionId: string; viewKey: string; category: string; frame: number; jobId: string }

export const RENDER_URL_TTL_MS = 3600_000

/** Expiries fall on the hour, one to two hours out, so re-reading a design gives the same URLs and the browser cache holds. */
export function frameUrlExpiry(now: Date): Date {
  return new Date(Math.ceil(now.getTime() / RENDER_URL_TTL_MS) * RENDER_URL_TTL_MS + RENDER_URL_TTL_MS)
}

const key = () => createHmac('sha256', config.jwtSecret).update('studio-render-frames').digest()
const mac = (body: string) => createHmac('sha256', key()).update(body).digest('base64url')

export function signRenderFrame(f: RenderFrame, expiresAt: Date): string {
  const body = Buffer.from(JSON.stringify({
    d: f.designId, r: f.revisionId, v: f.viewKey, c: f.category, f: f.frame, j: f.jobId, e: expiresAt.getTime(),
  })).toString('base64url')
  return `${config.publicUrl}/api/studio/render-frames/${body}.${mac(body)}`
}

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/
const isSafeSeg = (v: unknown, max = 100): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max && v !== '.' && v !== '..' && SAFE_SEGMENT.test(v)
const isSafeRelPath = (v: unknown, max = 200): v is string => {
  if (typeof v !== 'string' || v.length === 0 || v.length > max || v.startsWith('/') || v.includes('\\') || /[\x00-\x1f\x7f]/.test(v)) return false
  const parts = v.split('/')
  return parts.length > 0 && parts.every((seg) => isSafeSeg(seg, max))
}

export function verifyRenderFrame(token: string, now: Date): RenderFrame | null {
  const [body, sig, extra] = token.split('.')
  if (!body || !sig || extra !== undefined) return null
  const want = Buffer.from(mac(body))
  const got = Buffer.from(sig)
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const c = parsed as Record<string, unknown>
  if (typeof c.e !== 'number' || !Number.isFinite(c.e) || c.e <= now.getTime()) return null
  if (!isSafeSeg(c.d) || !isSafeSeg(c.r) || !isSafeSeg(c.v) || !isSafeSeg(c.c) || !isSafeSeg(c.j)) return null
  if (!Number.isInteger(c.f) || (c.f as number) < 0 || (c.f as number) > 999) return null
  return { designId: c.d, revisionId: c.r, viewKey: c.v, category: c.c, frame: c.f as number, jobId: c.j }
}

/** The frame's path in its job's files, as the contract names it. */
export const framePath = (f: Pick<RenderFrame, 'category' | 'viewKey' | 'frame'>) =>
  `renders/${f.category}/${f.viewKey}/${String(f.frame).padStart(3, '0')}.webp`

/** The frame's PNG (the server's own conversion, for Decentraland), stored beside its WebP on first request. */
export const framePngPath = (f: Pick<RenderFrame, 'category' | 'viewKey' | 'frame'>) => framePath(f).replace(/\.webp$/, '.png')

/**
 * An emote revision's sound, for the studio's previews: signed like a frame, under its own key, naming one revision's
 * sound file; the route checks the revision still lists it. The file name goes on the end so players know the type.
 */
export type PieceSound = { designId: string; revisionId: string; jobId: string; path: string }

const soundKey = () => createHmac('sha256', config.jwtSecret).update('studio-piece-sounds').digest()
const soundMac = (body: string) => createHmac('sha256', soundKey()).update(body).digest('base64url')

export function signPieceSound(s: PieceSound, expiresAt: Date): string {
  const body = Buffer.from(JSON.stringify({ d: s.designId, r: s.revisionId, j: s.jobId, p: s.path, e: expiresAt.getTime() })).toString('base64url')
  return `${config.publicUrl}/api/studio/piece-sounds/${body}.${soundMac(body)}/${s.path.split('/').pop()}`
}

export function verifyPieceSound(token: string, now: Date): PieceSound | null {
  const [signed, name, extra] = token.split('/')
  if (!signed || !name || extra !== undefined) return null
  const [body, sig, more] = signed.split('.')
  if (!body || !sig || more !== undefined) return null
  const want = Buffer.from(soundMac(body))
  const got = Buffer.from(sig)
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const c = parsed as Record<string, unknown>
  if (typeof c.e !== 'number' || !Number.isFinite(c.e) || c.e <= now.getTime()) return null
  if (!isSafeSeg(c.d, 200) || !isSafeSeg(c.r, 200) || !isSafeSeg(c.j, 200) || !isSafeRelPath(c.p, 200) || c.p.split('/').pop() !== name) return null
  return { designId: c.d, revisionId: c.r, jobId: c.j, path: c.p }
}
