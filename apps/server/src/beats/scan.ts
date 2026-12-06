import { and, eq, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { beatClaims, beats, userAuthMethods } from '../db/schema.js'
import { isWalletBlocked } from '../auth/wallet-blocks.js'
import { BeatError } from './errors.js'
import { assertBeatHost, type BeatCaller } from './service.js'
import { claimUntil, hidden, takenCount, VISIBLE } from './visitor.js'
import { notAllowedHere, uniqueViolation } from './errors.js'
import { BEAT_PASS_PREFIX, claimAllowed } from '@virvixr/shared'
import { readPass } from './pass.js'
import { realAccount, walletsOf } from './claim-code.js'
import { resolveRecipient } from './recipient.js'

/**
 * "Scan attendees" (LIV-181, method 1): at an in-person event the host, or anyone who can run events on the BEAT's
 * scenes, scans an attendee's wallet QR code. The scan is the proof of attendance, so there's no time-present or
 * profile check and no per-network limit; the claim window, the cap, one per wallet and blocked wallets still apply.
 * The claim records who scanned it, for the host's list, and is sent like any other (host review included).
 */

const ZERO = '0x0000000000000000000000000000000000000000'

/** An `ethereum:` link (EIP-681, `pay-` allowed) split up: the target, the function called on it, and its parameters. */
function eip681(code: string): { target: string; call: string | null; params: URLSearchParams } {
  let s = code.trim().replace(/^ethereum:(?:pay-)?/i, '')
  const q = s.indexOf('?')
  const params = new URLSearchParams(q >= 0 ? s.slice(q + 1) : '')
  if (q >= 0) s = s.slice(0, q)
  const slash = s.indexOf('/')
  const call = slash >= 0 ? s.slice(slash + 1).toLowerCase() : null
  if (slash >= 0) s = s.slice(0, slash)
  s = s.split('#')[0]
  // A trailing slash calls nothing
  return { target: s.split('@')[0], call: call?.split('#')[0] || null, params }
}

/**
 * The wallet in what was scanned: an `ethereum:` link (EIP-681, `pay-` and a chain allowed) or a plain address. A token
 * payment link (`…/transfer?address=`) names the attendee in `address=`: its target is the token, and a BEAT sent there
 * would be lost. Any other call, and the zero address (a mint there is silently skipped), are not wallets.
 */
export function walletFromScan(code: unknown): string | null {
  if (typeof code !== 'string') return null
  const { target, call, params } = eip681(code)
  const raw = call === null ? target : call === 'transfer' ? (params.get('address') ?? '') : ''
  // Some wallets write the whole QR in capitals (it packs denser), `0X` included
  if (!/^0x[0-9a-f]{40}$/i.test(raw.trim())) return null
  const wallet = raw.trim().toLowerCase()
  return wallet === ZERO ? null : wallet
}

/** A `.eth` name in what was scanned or typed (bare, or as an `ethereum:` link), as given; null otherwise. */
export function nameFromScan(code: unknown): string | null {
  if (typeof code !== 'string') return null
  const { target, call } = eip681(code)
  return call === null && /\.eth$/i.test(target.trim()) ? target.trim() : null
}

const short = (w: string) => `${w.slice(0, 6)}…${w.slice(-4)}`

const badCode = () => new BeatError(400, 'bad_code', "That isn't a wallet, a .eth name or a BEAT pass. Ask them to show their wallet address, or their BEAT pass from virvi.io.")

/** Who a scanned or typed code is: a wallet (and the account it signs in to), a .eth name's wallet, or a pass's account. */
async function identify(code: unknown, now: Date): Promise<{ wallet: string | null; name: string | null; owner?: { userId: string }; pass: boolean }> {
  const walletOwner = async (wallet: string) => {
    const rows = await db
      .select({ userId: userAuthMethods.userId, metadata: userAuthMethods.metadata })
      .from(userAuthMethods)
      .where(and(eq(userAuthMethods.type, 'wallet'), eq(userAuthMethods.identifier, wallet)))
      .limit(5)
    const verified = rows.find((r) => (r.metadata as { verified?: boolean } | null)?.verified === true)
    return verified ? { userId: verified.userId } : undefined
  }
  const wallet = walletFromScan(code)
  if (wallet) return { wallet, name: null, owner: await walletOwner(wallet), pass: false }
  const name = nameFromScan(code)
  if (name) {
    const r = await resolveRecipient(name)
    return { wallet: r.wallet, name: r.name, owner: await walletOwner(r.wallet), pass: false }
  }
  // An attendee's BEAT pass (their account, signed, from their own virvi.io page)
  const passUser = readPass(code, now.getTime())
  if (!passUser) {
    const stale = typeof code === 'string' && code.trim().startsWith(BEAT_PASS_PREFIX)
    if (stale) throw new BeatError(400, 'pass_expired', 'That pass has expired: ask them to show it again.')
    throw badCode()
  }
  const wallets = await walletsOf(passUser)
  if (!(await realAccount(passUser, wallets))) throw new BeatError(403, 'verify_email', 'Their Virvi account needs a confirmed email, or a wallet, Google or Discord sign-in, before it can collect BEATs.')
  return { wallet: wallets[0] ?? null, name: null, owner: { userId: passUser }, pass: true }
}

/**
 * What a code is, before anything is claimed: so a host who typed an address or a .eth name sees the wallet first. A
 * pass's wallet isn't shown (it's the attendee's account, not something they showed).
 */
export async function checkScan(c: BeatCaller, beatId: string, code: unknown, now = new Date()): Promise<{ wallet: string | null; name: string | null; pass: boolean }> {
  await assertBeatHost(c, beatId)
  const who = await identify(code, now)
  return who.pass ? { wallet: null, name: null, pass: true } : { wallet: who.wallet, name: who.name, pass: false }
}

export async function scanClaim(c: BeatCaller, beatId: string, code: unknown, now = new Date()): Promise<{ result: 'claimed'; wallet: string | null; name: string | null; waiting: boolean }> {
  await assertBeatHost(c, beatId)
  const { wallet, name, owner } = await identify(code, now)
  if (wallet && (await isWalletBlocked(wallet))) throw new BeatError(403, 'beats_blocked', "This wallet can't collect BEATs any more.")
  try {
    await db.transaction(async (tx) => {
      const [b] = await tx.select().from(beats).where(eq(beats.id, beatId)).for('update')
      if (!b || !VISIBLE.includes(b.status) || hidden(b)) throw new BeatError(409, 'not_available', "This BEAT isn't open for claims.")
      if (!claimAllowed(b.allowedClaims, 'scan')) throw notAllowedHere()
      if (now.getTime() < b.startsAt.getTime()) throw new BeatError(409, 'not_started', "This event hasn't started yet.")
      if (now.getTime() > claimUntil(b).getTime()) throw new BeatError(409, 'too_late', 'The time to claim this BEAT is over.')
      if (!wallet && b.walletRequired) throw new BeatError(403, 'wallet_required', 'This BEAT needs a wallet: they can link one to their Virvi account, then show their pass again.')
      // Their claim already, by wallet or by account: a tracking one is claimed, anything else is already done
      const byWallet = wallet
        ? (
            await tx
              .select({ id: beatClaims.id, status: beatClaims.status, deleteRequested: beatClaims.deleteRequested })
              .from(beatClaims)
              .where(and(eq(beatClaims.beatId, b.id), eq(beatClaims.wallet, wallet)))
          )[0]
        : undefined
      const byUser = owner
        ? (
            await tx
              .select({ id: beatClaims.id, status: beatClaims.status, deleteRequested: beatClaims.deleteRequested })
              .from(beatClaims)
              .where(and(eq(beatClaims.beatId, b.id), eq(beatClaims.userId, owner.userId)))
          )[0]
        : undefined
      const has = byWallet ?? byUser
      if (byWallet?.deleteRequested || byUser?.deleteRequested) {
        throw new BeatError(409, 'not_available', "This person opted out of this BEAT, so it can't be claimed.")
      }
      if ((byWallet && byWallet.status !== 'present') || (byUser && byUser.status !== 'present')) throw new BeatError(409, 'already_claimed', 'This person has already claimed this BEAT.')
      if ((await takenCount(tx, b.id)) >= b.supplyCap) throw new BeatError(409, 'all_claimed', 'All of these BEATs have been claimed.')
      const status = wallet ? ('claimed' as const) : ('waiting' as const)
      if (has) {
        // They had started tracking elsewhere: the scan claims it
        await tx.update(beatClaims).set({ status, wallet: wallet ?? undefined, claimedAt: sql`clock_timestamp()`, scannedBy: c.userId }).where(eq(beatClaims.id, has.id))
        return
      }
      await tx.insert(beatClaims).values({
        beatId: b.id, userId: owner?.userId ?? null, wallet, consentVersion: 0, consentedAt: null, secondsPresent: 0,
        status, source: 'scan', scannedBy: c.userId, claimedAt: sql`clock_timestamp()`,
      })
    })
  } catch (e) {
    if (uniqueViolation(e)) throw new BeatError(409, 'already_claimed', 'This person has already claimed this BEAT.')
    throw e
  }
  return { result: 'claimed', wallet: wallet ? short(wallet) : null, name, waiting: !wallet }
}
