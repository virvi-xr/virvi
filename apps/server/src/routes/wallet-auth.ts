import type { FastifyInstance } from 'fastify'
import { randomBytes } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { getAddress, verifyMessage } from 'ethers'
import { db } from '../db/connection.js'
import { userAuthMethods, users, walletBlocks, walletChallenges } from '../db/schema.js'
import { config } from '../config.js'
import { actorFromClaims } from '../auth/actor.js'
import { ACCOUNT_SUSPENDED } from '../auth/suspensions.js'
import { authenticate } from '../middleware/auth.js'
import { linkWalletGrants } from '../auth/permissions.js'
import { recordTrialEvent, cleanAction } from '../auth/trial-events.js'
import { convertTrial, isTrialGone, mergeTrial, movedHeadsetsField, refuseExpiredTrial, trialFromBearer } from '../auth/trial-convert.js'
import { linkVerifiedWallet, resolveVerifiedWalletUser } from '../auth/wallet-users.js'
import { signInOf, walletBlockedOn, walletSignInBlocked } from '../auth/wallet-blocks.js'
import type { SignInMethod } from '@virvixr/shared'
import { claimWalletInvites } from '../studio/invites.js'
import { issueWalletSession } from '../auth/sessions.js'
import { CREDENTIAL_RATE_LIMIT } from '../auth/credential-rate-limit.js'

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/
const TTL_MS = 5 * 60_000

// Both configured hosts serve the dashboard. The signing page can differ from the
// API receiving this POST. Never let an arbitrary Origin or Host name the site.
function siweOrigin(origin: string | undefined): URL | null {
  for (const candidate of [config.webAppUrl, config.publicUrl]) {
    try {
      const u = new URL(candidate)
      if (u.protocol !== 'https:' && u.protocol !== 'http:') continue
      // Non-browser clients without an Origin keep the canonical dashboard URL.
      if (origin === undefined || origin === u.origin) return u
    } catch {
      /* try the next candidate */
    }
  }
  return null
}

export default async function walletAuthRoutes(app: FastifyInstance) {
  /**
   * A trial visitor's wallet sign-in converts the trial (new wallet) or moves it into the wallet's account. Null when a
   * concurrent sign-up converted or merged the trial first: the caller carries on as a sign-in without a trial.
   */
  async function signInFromTrial(trialId: string, recovered: string, fromAction: unknown) {
    const known = await db.query.userAuthMethods.findFirst({
      where: and(eq(userAuthMethods.type, 'wallet'), eq(userAuthMethods.identifier, recovered)),
      with: { user: true },
    })
    const verified = !!known && (known.metadata as { verified?: unknown } | null)?.verified === true
    if (verified && known.user?.suspendedAt) return { suspended: true as const }
    const user = verified
      ? await resolveVerifiedWalletUser(recovered, `${recovered.slice(0, 6)}…${recovered.slice(-4)}`, 'account')
      : await db.transaction(async (tx) => {
          const converted = await convertTrial(trialId, { displayName: `${recovered.slice(0, 6)}…${recovered.slice(-4)}` }, tx)
          await tx.insert(userAuthMethods).values({ userId: trialId, type: 'wallet', identifier: recovered, metadata: { verified: true }, linkedBy: { method: 'wallet', how: 'trial', wallet: recovered } })
          return converted
        }).catch((e) => { if (isTrialGone(e)) return null; throw e })
    if (!user) return null
    if (user.suspendedAt) return { suspended: true as const }
    const merged = user.id !== trialId ? await mergeTrial(trialId, user.id, fromAction) : false
    if (user.id === trialId) {
      recordTrialEvent('signed_up', trialId, cleanAction(fromAction))
      // Now an account holding the wallet: design invites waiting on it become theirs
      await claimWalletInvites(trialId, recovered)
    }
    await linkWalletGrants(user.id, recovered)
    return { ...issueWalletSession(app, user, recovered), ...movedHeadsetsField(merged) }
  }

  app.post<{ Body: { address?: string } }>('/api/auth/wallet/challenge', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
    const address = request.body?.address
    if (typeof address !== 'string' || !ADDRESS_RE.test(address)) return reply.status(400).send({ error: 'address must be a 0x wallet address' })
    const url = siweOrigin(request.headers.origin)
    if (!url) return reply.status(403).send({ error: 'Wallet sign-in is not available on this site.' })
    const nonce = randomBytes(16).toString('hex')
    const issuedAt = new Date()
    const expiresAt = new Date(issuedAt.getTime() + TTL_MS)
    const message = [
      `${url.host} wants you to sign in with your Ethereum account:`,
      getAddress(address.toLowerCase()),
      '',
      'Sign in to Virvi to manage your scenes and analytics.',
      '',
      `URI: ${url.origin}`,
      'Version: 1',
      'Chain ID: 1',
      `Nonce: ${nonce}`,
      `Issued At: ${issuedAt.toISOString()}`,
      `Expiration Time: ${expiresAt.toISOString()}`,
    ].join('\n')
    await db.insert(walletChallenges).values({ nonce, address: address.toLowerCase(), message, expiresAt })
    return reply
      .header('Cache-Control', 'no-store')
      .header('Pragma', 'no-cache')
      .send({ nonce, message })
  })

  app.post<{ Body: { address?: string; nonce?: string; signature?: string; fromAction?: string } }>('/api/auth/wallet/verify', { preHandler: refuseExpiredTrial(app), config: { rateLimit: CREDENTIAL_RATE_LIMIT } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store').header('Pragma', 'no-cache')
    const { address, nonce, signature } = request.body ?? {}
    if (
      typeof address !== 'string' || !ADDRESS_RE.test(address) ||
      typeof nonce !== 'string' || !nonce || nonce.length > 128 ||
      typeof signature !== 'string' || !signature || signature.length > 512
    ) {
      return reply.status(400).send({ error: 'address, nonce and signature are required' })
    }
    // Single use: delete first so a failed attempt also burns the nonce.
    const [challenge] = await db.delete(walletChallenges).where(eq(walletChallenges.nonce, nonce)).returning()
    // The stored, signed URI binds the challenge to the same scheme, host and port.
    const url = siweOrigin(request.headers.origin)
    if (!challenge || challenge.expiresAt < new Date() || challenge.address !== address.toLowerCase() ||
        !url || !challenge.message.includes(`\nURI: ${url.origin}\n`)) {
      return reply.status(401).send({ error: 'Challenge expired or invalid' })
    }
    let recovered: string
    try {
      recovered = verifyMessage(challenge.message, signature).toLowerCase()
    } catch {
      return reply.status(401).send({ error: 'Invalid signature' })
    }
    if (recovered !== challenge.address) return reply.status(401).send({ error: 'Invalid signature' })
    // A blocked wallet (a reissue's compromised wallet, or one an admin unlinked) still on the account that blocked it
    // doesn't sign in (LIV-11); once off it, it signs up as a new account
    if (await walletSignInBlocked(recovered)) return reply.status(403).send({ error: 'wallet_blocked', message: 'This wallet can no longer sign in to this account.' })

    const trialId = await trialFromBearer(app, request)
    const fromTrial = trialId ? await signInFromTrial(trialId, recovered, request.body?.fromAction) : null
    if (fromTrial) {
      if ('suspended' in fromTrial) return reply.status(403).send(ACCOUNT_SUSPENDED)
      return reply.send(fromTrial)
    }

    const auth = request.headers.authorization
    // Only an account session may link a wallet; a scene pass is ignored as if absent (it must never link one).
    // A trial bearer that lost a concurrent conversion is ignored too: this is then a plain wallet sign-in.
    const bearerKind = auth?.startsWith('Bearer ') ? (app.jwt.decode<{ kind?: string }>(auth.slice(7)) as { kind?: string } | null)?.kind : undefined
    if (!trialId && auth?.startsWith('Bearer ') && bearerKind !== 'scene') {
      type Bearer = { id: string; refresh?: boolean; guest?: boolean; verified?: boolean; kind?: 'account' | 'scene'; via?: 'hyperfy' | 'ar' | 'studio'; wallet?: string | null; email?: string | null; am?: SignInMethod }
      let bearer: Bearer | null = null
      try {
        bearer = app.jwt.verify<Bearer>(auth.slice(7))
      } catch {
        return reply.status(401).send({ error: 'Invalid token' })
      }
      const actor = actorFromClaims(bearer)
      if (bearer!.kind !== 'account' || bearer!.refresh || bearer!.guest || bearer!.via || !actor.userId || !actor.verified) {
        return reply.status(401).send({ error: 'Invalid token' })
      }
      const [bearerUser] = await db.select({ id: users.id, suspendedAt: users.suspendedAt }).from(users).where(eq(users.id, actor.userId)).limit(1)
      if (!bearerUser) return reply.status(401).send({ error: 'Invalid token' })
      if (bearerUser.suspendedAt) return reply.status(403).send(ACCOUNT_SUSPENDED)
      // The linking session's own wallet must not be blocked on this account (its access token would be refused elsewhere),
      // and a wallet blocked on this account is never linked back to it
      if (bearer!.wallet && (await walletBlockedOn(bearer!.wallet, actor.userId))) return reply.status(401).send({ error: 'wallet_blocked' })
      if (await walletBlockedOn(recovered, actor.userId)) return reply.status(403).send({ error: 'wallet_blocked', message: 'This wallet was blocked on this account.' })
      const result = await linkVerifiedWallet(actor.userId, recovered, { ...signInOf(bearer), how: 'link' })
      if (result === 'conflict') return reply.status(409).send({ error: 'That wallet is linked to another account' })
      await linkWalletGrants(actor.userId, recovered)
      return reply.send({ linked: true })
    }

    const user = await resolveVerifiedWalletUser(recovered, `${recovered.slice(0, 6)}…${recovered.slice(-4)}`, 'account')
    if (user.suspendedAt) return reply.status(403).send(ACCOUNT_SUSPENDED)
    await linkWalletGrants(user.id, recovered)
    return reply.send(issueWalletSession(app, user, recovered))
  })

  /**
   * Verified wallets linked to the signed-in user (legacy unverified records are not shown). `blocked` marks one that
   * can no longer sign in (a reissue's old wallet stays linked until the reissue is done; M-8), and `linkedAt` is when
   * it was linked to this account (linked_at, else when its record was made, for links from before it was kept).
   */
  app.get('/api/auth/wallets', { preHandler: authenticate }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    if (request.user.kind !== 'account' || request.user.guest || request.user.trial || request.user.viaApiKey || request.user.readOnlyKey || request.user.via) {
      return reply.status(403).send({ error: 'Forbidden' })
    }
    const methods = await db.query.userAuthMethods.findMany({
      where: and(eq(userAuthMethods.userId, request.user.id), eq(userAuthMethods.type, 'wallet')),
    })
    const verified = methods.filter((m) => (m.metadata as { verified?: unknown } | null)?.verified === true)
    const blocks = verified.length
      ? await db.select({ wallet: walletBlocks.wallet }).from(walletBlocks).where(inArray(walletBlocks.wallet, verified.map((m) => m.identifier.toLowerCase())))
      : []
    const blocked = new Set(blocks.map((b) => b.wallet))
    const wallets = verified.map((m) => ({
      address: m.identifier, linkedAt: (m.linkedAt ?? m.createdAt).toISOString(), blocked: blocked.has(m.identifier.toLowerCase()),
    }))
    return { wallets }
  })
}
