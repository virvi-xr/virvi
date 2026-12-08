import { createHmac, timingSafeEqual } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { BEAT_CODE_CONSENT_VERSION, claimAllowed } from '@virvixr/shared'
import { config } from '../config.js'
import { db } from '../db/connection.js'
import { beatClaims, beats, userAuthMethods, users } from '../db/schema.js'
import { isWalletBlocked } from '../auth/wallet-blocks.js'
import { BeatError, notAllowedHere, uniqueViolation } from './errors.js'
import { assertBeatHost, type BeatCaller } from './service.js'
import { claimUntil, hidden, takenCount, VISIBLE } from './visitor.js'

/**
 * "Show a claim code" (LIV-181, method 2). The host shows a QR code at the door that changes every 30 seconds: a
 * server-signed token for that BEAT and that moment. Scanning it opens virvi.io/claim, which swaps a fresh code (up
 * to CODE_GRACE_SLOTS old) for a 15-minute ticket, so signing in on the way doesn't make it expire, while a photo
 * shared online stops working within about a minute. The ticket then claims for the signed-in account: to its wallet,
 * or waiting for one (unless the BEAT requires a wallet). No time-present, profile or network check: the code is the
 * proof; the window, the cap and one per person and per wallet apply.
 */
export const CODE_SLOT_MS = 30_000
export const CODE_GRACE_SLOTS = 2
export const TICKET_MS = 15 * 60_000

const key = () => createHmac('sha256', config.jwtSecret).update('virvi-beat-claim-code').digest()
export const sign = (msg: string) => createHmac('sha256', key()).update(msg).digest('base64url').slice(0, 22)
export const same = (a: string, b: string) => {
  const ba = Buffer.from(a, 'utf8')
  const bb = Buffer.from(b, 'utf8')
  return ba.length === bb.length && timingSafeEqual(ba, bb)
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CANONICAL_UINT = /^(0|[1-9]\d*)$/

/**
 * Which claim way a code is for: 'code' (shown at the door), 'hyperfy' (shown in a Hyperfy world running the Virvi
 * app, LIV-193), or 'resonite' (shown in a Resonite world running the Virvi connector, LIV-210).
 * Hyperfy codes end in `.h` and Resonite codes end in `.r`, each signed under its own label so allowedClaims decides each.
 */
export type CodeWay = 'code' | 'hyperfy' | 'resonite'
const label = (way: CodeWay) => (way === 'hyperfy' ? 'hyperfy' : way === 'resonite' ? 'resonite' : 'code')
const suffix = (way: CodeWay) => (way === 'hyperfy' ? '.h' : way === 'resonite' ? '.r' : '')
const wayOf = (rest: string[]): CodeWay | null =>
  rest.length === 0 ? 'code' : rest.length === 1 && rest[0] === 'h' ? 'hyperfy' : rest.length === 1 && rest[0] === 'r' ? 'resonite' : null

export function codeFor(beatId: string, now = Date.now(), way: CodeWay = 'code'): string {
  const slot = Math.floor(now / CODE_SLOT_MS)
  return `${beatId}.${slot}.${sign(`${label(way)}:${beatId}:${slot}`)}${suffix(way)}`
}

/** The BEAT and way a fresh code is for, or null (tampered, or older than the grace). */
export function readCodeWay(code: unknown, now = Date.now()): { beatId: string; way: CodeWay } | null {
  if (typeof code !== 'string') return null
  const [beatId, slotText, sig, ...rest] = code.split('.')
  const way = wayOf(rest)
  if (!way || !UUID.test(beatId ?? '') || !slotText || !CANONICAL_UINT.test(slotText) || !sig) return null
  const slot = Number(slotText)
  if (!Number.isSafeInteger(slot)) return null
  const current = Math.floor(now / CODE_SLOT_MS)
  if (slot > current || current - slot > CODE_GRACE_SLOTS) return null
  return same(sig, sign(`${label(way)}:${beatId}:${slot}`)) ? { beatId, way } : null
}

/** The BEAT a fresh door code is for, or null. */
export function readCode(code: unknown, now = Date.now()): string | null {
  const r = readCodeWay(code, now)
  return r?.way === 'code' ? r.beatId : null
}

export function ticketFor(beatId: string, now = Date.now(), way: CodeWay = 'code'): string {
  const until = now + TICKET_MS
  const tag = way === 'code' ? '' : `${way}:`
  return `${beatId}.${until}.${sign(`ticket:${tag}${beatId}:${until}`)}${suffix(way)}`
}

export function readTicketWay(ticket: unknown, now = Date.now()): { beatId: string; way: CodeWay } | null {
  if (typeof ticket !== 'string') return null
  const [beatId, untilText, sig, ...rest] = ticket.split('.')
  const way = wayOf(rest)
  if (!way || !UUID.test(beatId ?? '') || !untilText || !CANONICAL_UINT.test(untilText) || !sig) return null
  const until = Number(untilText)
  if (!Number.isSafeInteger(until) || now > until) return null
  const tag = way === 'code' ? '' : `${way}:`
  return same(sig, sign(`ticket:${tag}${beatId}:${until}`)) ? { beatId, way } : null
}

export function readTicket(ticket: unknown, now = Date.now()): string | null {
  const r = readTicketWay(ticket, now)
  return r?.way === 'code' ? r.beatId : null
}

/** The claim page link for a code. */
export const claimUrlFor = (code: string) => `${config.webAppUrl.replace(/\/+$/, '')}/claim/?c=${encodeURIComponent(code)}`

const expired = () => new BeatError(410, 'code_expired', 'This code has expired. Scan the current code and try again.')

/** The host's door screen: the current code, its claim link, and the link as an SVG QR code. */
export async function claimCodeFor(c: BeatCaller, beatId: string, now = Date.now()): Promise<{ code: string; url: string; svg: string; refreshInMs: number }> {
  await assertBeatHost(c, beatId)
  const row = await db.query.beats.findFirst({ where: eq(beats.id, beatId), columns: { allowedClaims: true } })
  if (!claimAllowed(row?.allowedClaims, 'code')) throw new BeatError(409, 'platform_not_allowed', "This BEAT can't be claimed with a code. Change where it can be claimed on its page (before it starts).")
  const code = codeFor(beatId, now)
  const url = claimUrlFor(code)
  const QRCode = (await import('qrcode')).default
  const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
  return { code, url, svg, refreshInMs: CODE_SLOT_MS - (now % CODE_SLOT_MS) }
}

/** What the claim page shows, and its ticket. Public: the fresh code is the permission. */
export async function openClaimCode(code: unknown, now = Date.now()): Promise<{ ticket: string; beat: { name: string; description: string; imageUrl: string | null; walletRequired: boolean } }> {
  const read = readCodeWay(code, now)
  if (!read) throw expired()
  const { beatId, way } = read
  const b = await db.query.beats.findFirst({ where: eq(beats.id, beatId) })
  if (!b || !VISIBLE.includes(b.status) || hidden(b)) throw new BeatError(404, 'not_found', 'BEAT not found.')
  if (!claimAllowed(b.allowedClaims, way)) throw notAllowedHere()
  return { ticket: ticketFor(beatId, now, way), beat: { name: b.name, description: b.description, imageUrl: b.imageUrl, walletRequired: b.walletRequired } }
}

/** The signed-in account's verified wallets (lowercase). */
export async function walletsOf(userId: string): Promise<string[]> {
  // Oldest link first: a scanned pass sends to the first wallet linked
  const rows = await db.select({ identifier: userAuthMethods.identifier, metadata: userAuthMethods.metadata }).from(userAuthMethods)
    .where(and(eq(userAuthMethods.userId, userId), eq(userAuthMethods.type, 'wallet'))).orderBy(userAuthMethods.createdAt)
  return rows.filter((r) => (r.metadata as { verified?: boolean } | null)?.verified === true).map((r) => r.identifier.toLowerCase())
}

/** Accounts that may claim (LIV-198's rule): a verified wallet, a verified email, or a Google or Discord sign-in. */
export async function realAccount(userId: string, wallets: string[]): Promise<boolean> {
  if (wallets.length) return true
  const u = await db.query.users.findFirst({ where: eq(users.id, userId), columns: { emailVerifiedAt: true } })
  if (u?.emailVerifiedAt) return true
  // Google and Discord sign-ins are 'oauth' methods
  const oauth = await db.select({ t: userAuthMethods.type }).from(userAuthMethods).where(and(eq(userAuthMethods.userId, userId), eq(userAuthMethods.type, 'oauth'))).limit(1)
  return oauth.length > 0
}

export async function claimWithTicket(
  user: { id: string; verified: boolean },
  body: { ticket?: unknown; wallet?: unknown; consentVersion?: unknown },
  now = new Date(),
): Promise<{ status: 'claimed' | 'waiting'; wallet: string | null }> {
  const read = readTicketWay(body.ticket, now.getTime())
  if (!read) throw expired()
  const { beatId, way } = read
  if (body.consentVersion !== BEAT_CODE_CONSENT_VERSION) throw new BeatError(400, 'bad_consent', 'Agree to the text on the page to claim.')
  if (!user.verified) throw new BeatError(403, 'sign_in_required', 'Sign in to claim.')
  const wallets = await walletsOf(user.id)
  if (!(await realAccount(user.id, wallets))) throw new BeatError(403, 'verify_email', 'Confirm your email, or sign in with a wallet, Google or Discord, to claim.')
  let wallet: string | null = null
  if (typeof body.wallet === 'string' && body.wallet) {
    wallet = body.wallet.toLowerCase()
    if (!wallets.includes(wallet)) throw new BeatError(400, 'not_your_wallet', "That wallet isn't linked to your account.")
  } else if (wallets.length === 1) {
    wallet = wallets[0]
  } else if (wallets.length > 1) {
    throw new BeatError(409, 'choose_wallet', 'Choose which wallet gets this BEAT.', { wallets })
  }
  if (wallet && (await isWalletBlocked(wallet))) throw new BeatError(403, 'beats_blocked', "This wallet can't collect BEATs any more.")
  const me = await db.query.users.findFirst({ where: eq(users.id, user.id), columns: { displayName: true } })
  try {
    await db.transaction(async (tx) => {
      const [b] = await tx.select().from(beats).where(eq(beats.id, beatId)).for('update')
      if (!b || !VISIBLE.includes(b.status) || hidden(b)) throw new BeatError(404, 'not_found', 'BEAT not found.')
      if (!claimAllowed(b.allowedClaims, way)) throw notAllowedHere()
      if (now.getTime() < b.startsAt.getTime()) throw new BeatError(409, 'not_started', "This event hasn't started yet.")
      if (now.getTime() > claimUntil(b).getTime()) throw new BeatError(409, 'too_late', 'The time to claim this BEAT is over.')
      if (!wallet && b.walletRequired) throw new BeatError(403, 'wallet_required', 'This BEAT needs a wallet: link one to your Virvi account, then claim.')
      const [mine] = await tx
        .select({ id: beatClaims.id, status: beatClaims.status, deleteRequested: beatClaims.deleteRequested })
        .from(beatClaims)
        .where(and(eq(beatClaims.beatId, b.id), eq(beatClaims.userId, user.id)))
      if (mine?.deleteRequested) throw new BeatError(409, 'not_available', "You stopped tracking this BEAT, so you can't claim it.")
      if (mine && mine.status !== 'present') throw new BeatError(409, 'already_claimed', "You've already claimed this BEAT.")
      if (wallet) {
        const [other] = await tx.select({ id: beatClaims.id }).from(beatClaims).where(and(eq(beatClaims.beatId, b.id), eq(beatClaims.wallet, wallet)))
        if (other && other.id !== mine?.id) throw new BeatError(409, 'wallet_has_it', 'This wallet already has this BEAT.')
      }
      if ((await takenCount(tx, b.id)) >= b.supplyCap) throw new BeatError(409, 'all_claimed', 'All of these BEATs have been claimed.')
      const fields = {
        wallet, status: wallet ? ('claimed' as const) : ('waiting' as const), claimedAt: sql`clock_timestamp()`,
        consentVersion: BEAT_CODE_CONSENT_VERSION, consentedAt: now, displayName: me?.displayName ?? null,
      }
      if (mine) await tx.update(beatClaims).set(fields).where(eq(beatClaims.id, mine.id))
      else await tx.insert(beatClaims).values({ beatId: b.id, userId: user.id, source: way, secondsPresent: 0, ...fields })
    })
  } catch (e) {
    if (uniqueViolation(e)) throw new BeatError(409, 'already_claimed', "You've already claimed this BEAT.")
    throw e
  }
  return { status: wallet ? 'claimed' : 'waiting', wallet }
}
