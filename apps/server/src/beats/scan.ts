import { and, eq, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { beatClaims, beats, userAuthMethods } from '../db/schema.js'
import { isWalletBlocked } from '../auth/wallet-blocks.js'
import { BeatError } from './errors.js'
import { assertBeatHost, type BeatCaller } from './service.js'
import { claimUntil, hidden, takenCount, VISIBLE } from './visitor.js'
import { notAllowedHere, uniqueViolation } from './errors.js'
import { claimAllowed } from '@virvixr/shared'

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

export async function scanClaim(c: BeatCaller, beatId: string, code: unknown, now = new Date()): Promise<{ result: 'claimed'; wallet: string }> {
  await assertBeatHost(c, beatId)
  const wallet = walletFromScan(code)
  if (!wallet) throw new BeatError(400, 'bad_code', "That isn't a wallet's QR code. Ask them to show their wallet address.")
  if (await isWalletBlocked(wallet)) throw new BeatError(403, 'beats_blocked', "This wallet can't collect BEATs any more.")
  // The account that wallet signs in to, if any, so the attendee hears when it arrives
  const [owner] = await db.select({ userId: userAuthMethods.userId }).from(userAuthMethods)
    .where(and(eq(userAuthMethods.type, 'wallet'), eq(userAuthMethods.identifier, wallet))).limit(1)
  try {
    await db.transaction(async (tx) => {
      const [b] = await tx.select().from(beats).where(eq(beats.id, beatId)).for('update')
      if (!b || !VISIBLE.includes(b.status) || hidden(b)) throw new BeatError(409, 'not_available', "This BEAT isn't open for claims.")
      if (!claimAllowed(b.allowedClaims, 'scan')) throw notAllowedHere()
      if (now.getTime() < b.startsAt.getTime()) throw new BeatError(409, 'not_started', "This event hasn't started yet.")
      if (now.getTime() > claimUntil(b).getTime()) throw new BeatError(409, 'too_late', 'The time to claim this BEAT is over.')
      const [has] = await tx.select({ id: beatClaims.id, status: beatClaims.status }).from(beatClaims).where(and(eq(beatClaims.beatId, b.id), eq(beatClaims.wallet, wallet)))
      if (has && has.status !== 'present') throw new BeatError(409, 'already_claimed', 'This wallet has already claimed this BEAT.')
      if ((await takenCount(tx, b.id)) >= b.supplyCap) throw new BeatError(409, 'all_claimed', 'All of these BEATs have been claimed.')
      if (has) {
        // They had started tracking in a scene: the scan claims it
        await tx.update(beatClaims).set({ status: 'claimed', claimedAt: sql`clock_timestamp()`, scannedBy: c.userId }).where(eq(beatClaims.id, has.id))
        return
      }
      // The same account may already have claimed this BEAT with another wallet: one per person
      if (owner) {
        const [mine] = await tx.select({ id: beatClaims.id }).from(beatClaims).where(and(eq(beatClaims.beatId, b.id), eq(beatClaims.userId, owner.userId)))
        if (mine) throw new BeatError(409, 'already_claimed', 'This person has already claimed this BEAT.')
      }
      await tx.insert(beatClaims).values({
        beatId: b.id, userId: owner?.userId ?? null, wallet, consentVersion: 0, consentedAt: null, secondsPresent: 0,
        status: 'claimed', source: 'scan', scannedBy: c.userId, claimedAt: sql`clock_timestamp()`,
      })
    })
  } catch (e) {
    if (uniqueViolation(e)) throw new BeatError(409, 'already_claimed', 'This wallet has already claimed this BEAT.')
    throw e
  }
  return { result: 'claimed', wallet: short(wallet) }
}
