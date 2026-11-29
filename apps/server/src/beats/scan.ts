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

/**
 * "Scan attendees" (LIV-181, method 1): at an in-person event the host, or anyone who can run events on the BEAT's
 * scenes, scans an attendee's wallet QR code. The scan is the proof of attendance, so there's no time-present or
 * profile check and no per-network limit; the claim window, the cap, one per wallet and blocked wallets still apply.
 * The claim records who scanned it, for the host's list, and is sent like any other (host review included).
 */

/** The wallet in what was scanned: an `ethereum:` link (EIP-681, `pay-` and a chain allowed) or a plain address. */
export function walletFromScan(code: unknown): string | null {
  if (typeof code !== 'string') return null
  const m = /^\s*(?:ethereum:(?:pay-)?)?(0x[0-9a-fA-F]{40})(?:[@/?#].*)?\s*$/.exec(code)
  return m ? m[1].toLowerCase() : null
}

const short = (w: string) => `${w.slice(0, 6)}…${w.slice(-4)}`

export async function scanClaim(c: BeatCaller, beatId: string, code: unknown, now = new Date()): Promise<{ result: 'claimed'; wallet: string | null; waiting: boolean }> {
  await assertBeatHost(c, beatId)
  // A wallet's QR code, or an attendee's BEAT pass (their account, signed, from their own virvi.io page)
  let wallet = walletFromScan(code)
  let owner: { userId: string } | undefined
  if (!wallet) {
    const passUser = readPass(code, now.getTime())
    if (!passUser) {
      const stale = typeof code === 'string' && code.trim().startsWith(BEAT_PASS_PREFIX)
      throw stale
        ? new BeatError(400, 'pass_expired', 'That pass has expired: ask them to show it again.')
        : new BeatError(400, 'bad_code', "That isn't a wallet or a BEAT pass. Ask them to show their wallet address, or their BEAT pass from virvi.io.")
    }
    const wallets = await walletsOf(passUser)
    if (!(await realAccount(passUser, wallets))) throw new BeatError(403, 'verify_email', 'Their Virvi account needs a confirmed email, or a wallet, Google or Discord sign-in, before it can collect BEATs.')
    owner = { userId: passUser }
    wallet = wallets[0] ?? null
  } else {
    // The account that wallet signs in to, if any, so the attendee hears when it arrives
    ;[owner] = await db.select({ userId: userAuthMethods.userId }).from(userAuthMethods)
      .where(and(eq(userAuthMethods.type, 'wallet'), eq(userAuthMethods.identifier, wallet))).limit(1)
  }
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
      const byWallet = wallet ? (await tx.select({ id: beatClaims.id, status: beatClaims.status }).from(beatClaims).where(and(eq(beatClaims.beatId, b.id), eq(beatClaims.wallet, wallet))))[0] : undefined
      const byUser = owner ? (await tx.select({ id: beatClaims.id, status: beatClaims.status }).from(beatClaims).where(and(eq(beatClaims.beatId, b.id), eq(beatClaims.userId, owner.userId))))[0] : undefined
      const has = byWallet ?? byUser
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
  return { result: 'claimed', wallet: wallet ? short(wallet) : null, waiting: !wallet }
}
