import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { userAuthMethods, userPasskeys, walletBlocks } from '../db/schema.js'

type DbExec = Pick<typeof db, 'select'>

export interface SignInMethodCounts {
  passkeyCount: number
  hasPassword: boolean
  otherMethodsCount: number
  totalMethods: number
}

/**
 * Counts actually usable sign-in methods for an account:
 * - active (non-revoked) passkeys
 * - email auth method with a password hash
 * - OAuth methods (Google, Discord, Apple)
 * - verified wallets that are not blocked on this account
 *
 * Call inside a transaction that holds `SELECT id FROM users WHERE id = $1 FOR UPDATE`
 * before removing any sign-in method to prevent concurrent lockout races.
 */
export async function countSignInMethods(userId: string, exec: DbExec = db): Promise<SignInMethodCounts> {
  const [activePasskeys, authMethods, blockedWallets] = await Promise.all([
    exec
      .select({ id: userPasskeys.id })
      .from(userPasskeys)
      .where(and(eq(userPasskeys.userId, userId), isNull(userPasskeys.revokedAt))),
    exec
      .select({
        type: userAuthMethods.type,
        identifier: userAuthMethods.identifier,
        credentialHash: userAuthMethods.credentialHash,
        metadata: userAuthMethods.metadata,
      })
      .from(userAuthMethods)
      .where(eq(userAuthMethods.userId, userId)),
    exec
      .select({ wallet: walletBlocks.wallet })
      .from(walletBlocks)
      .where(eq(walletBlocks.userId, userId)),
  ])

  const blockedSet = new Set(blockedWallets.map((b) => b.wallet.toLowerCase()))
  const hasPassword = authMethods.some((m) => m.type === 'email' && !!m.credentialHash)
  const otherMethodsCount = authMethods.filter((m) => {
    if (m.type === 'oauth') return true
    if (m.type === 'wallet') {
      const verified = (m.metadata as { verified?: unknown } | null)?.verified === true
      return verified && !blockedSet.has(m.identifier.toLowerCase())
    }
    return false
  }).length

  return {
    passkeyCount: activePasskeys.length,
    hasPassword,
    otherMethodsCount,
    totalMethods: activePasskeys.length + (hasPassword ? 1 : 0) + otherMethodsCount,
  }
}
