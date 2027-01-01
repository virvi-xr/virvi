import type { FastifyInstance } from 'fastify'
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { getAddress, isAddress } from 'ethers'
import { beatTokenUrl, beatTxUrl, type CollectedBeat } from '@virvixr/shared'
import { config } from '../config.js'
import { db } from '../db/connection.js'
import { beatClaims, beatContracts, beatHoldings, beats, mediaAssets, userAuthMethods } from '../db/schema.js'
import { beatImageUrl, beatPlace } from './metadata.js'

/**
 * The BEAT collection (LIV-185 + LIV-247): the BEATs wallets hold, from the holdings index (holdings.ts), joined to
 * Virvi's BEAT and optional custom/branded attendance token contract (`beat_contracts`).
 * A holding with no BEAT row is never shown. A holding whose `replaced_by` is set was reissued away from that wallet.
 */
export async function collectionFor(wallets: string[], opts: { includeClaimTimes: boolean; waitingFor?: string }): Promise<CollectedBeat[]> {
  const lower = [...new Set(wallets.map((w) => w.toLowerCase()))]
  // The signed-in page also lists the account's claims saved for a wallet it hasn't linked (or can't use yet)
  const waiting = opts.waitingFor ? await waitingFor(opts.waitingFor, opts.includeClaimTimes) : []
  if (lower.length === 0) return waiting
  const chain = config.beats.chain
  const allowedChains = chain === 'polygon' ? ['polygon', 'base'] : [chain]
  const rows = await db.select({
    holding: beatHoldings,
    beat: beats,
    customContract: beatContracts,
    mediaUrl: mediaAssets.publicUrl,
    claim: { mintTx: beatClaims.mintTx, claimedAt: beatClaims.claimedAt, id: beatClaims.id },
  })
    .from(beatHoldings)
    .innerJoin(beats, and(
      sql`lower(${beats.contractAddress}) = ${beatHoldings.contract}`,
      sql`(${beats.customContractId} is not null or ${beats.chain} = ${beatHoldings.chain})`,
      sql`(${beats.tokenId} = ${beatHoldings.tokenId} or (${beats.externalTokenId} is not null and ${beats.externalTokenId} = ${beatHoldings.tokenId}::text) or (${beats.tokenId} is null and ${beats.externalTokenId} is null and exists (select 1 from beat_claims bc where bc.beat_id = ${beats.id} and bc.status = 'minted' and lower(bc.wallet) = ${beatHoldings.wallet})))`,
    ))
    .leftJoin(beatContracts, eq(beatContracts.id, beats.customContractId))
    .leftJoin(mediaAssets, eq(mediaAssets.id, beats.imageMediaId))
    .leftJoin(beatClaims, and(
      eq(beatClaims.beatId, beats.id),
      eq(beatClaims.status, 'minted'),
      sql`lower(${beatClaims.wallet}) = ${beatHoldings.wallet}`,
    ))
    .where(and(
      sql`${beatHoldings.chain} in (${sql.join(allowedChains.map((c) => sql`${c}`), sql`, `)})`,
      inArray(beatHoldings.wallet, lower),
      isNull(beatHoldings.replacedBy),
    ))
    .orderBy(desc(beats.startsAt), beats.tokenId, beatHoldings.wallet)

  const held = rows.map(({ holding: h, beat: b, customContract: cc, mediaUrl, claim }): CollectedBeat => {
    const earned = !!claim?.id
    const contract = getAddress(h.contract)
    const tokenId = h.tokenId.toString()
    const overrides = cc?.metadataOverrides ?? null
    const fallbackImg = overrides?.fallbackImageUrl ?? null
    const resolvedImage = beatImageUrl(b.imageUrl, mediaUrl ?? null) ?? fallbackImg
    const resolvedPlace = beatPlace(b)
    return {
      tokenId, contract, chain: h.chain, kind: b.customContractId ? 'custom' : 'basic',
      wallet: getAddress(h.wallet),
      quantity: Number(h.balance),
      earned,
      name: b.name || overrides?.fallbackName || cc?.name || 'Attendance Token',
      imageUrl: resolvedImage,
      place: resolvedPlace,
      startsAt: b.startsAt.toISOString(),
      endsAt: (b.scheduledEndsAt ?? b.endsAt).toISOString(),
      tradeable: b.tradeable,
      tokenUrl: beatTokenUrl(h.chain, contract, tokenId),
      mintTxUrl: earned && claim.mintTx ? beatTxUrl(h.chain, claim.mintTx) : null,
      claimedAt: opts.includeClaimTimes && earned && claim.claimedAt ? claim.claimedAt.toISOString() : null,
    }
  })
  return [...waiting, ...held]
}

/** The account's claims waiting for a wallet, newest first, as items with no token yet. */
async function waitingFor(userId: string, includeClaimTimes: boolean): Promise<CollectedBeat[]> {
  const rows = await db.select({ claim: beatClaims, beat: beats, mediaUrl: mediaAssets.publicUrl })
    .from(beatClaims).innerJoin(beats, eq(beats.id, beatClaims.beatId)).leftJoin(mediaAssets, eq(mediaAssets.id, beats.imageMediaId))
    .where(and(eq(beatClaims.userId, userId), eq(beatClaims.status, 'waiting'), eq(beatClaims.deleteRequested, false)))
    .orderBy(desc(beats.startsAt), beatClaims.id)
  return rows.map(({ claim, beat: b, mediaUrl }): CollectedBeat => ({
    tokenId: b.tokenId === null ? '' : String(b.tokenId), contract: b.contractAddress ?? '', chain: b.chain, kind: 'basic',
    wallet: '', quantity: 0, earned: false,
    name: b.name,
    imageUrl: beatImageUrl(b.imageUrl, mediaUrl ?? null),
    place: beatPlace(b),
    startsAt: b.startsAt.toISOString(),
    endsAt: (b.scheduledEndsAt ?? b.endsAt).toISOString(),
    tradeable: b.tradeable,
    tokenUrl: '', mintTxUrl: null,
    claimedAt: includeClaimTimes && claim.claimedAt ? claim.claimedAt.toISOString() : null,
    status: 'waiting',
    ...(claim.failReason === 'wallet_has_it' ? { reason: 'wallet_has_it' as const } : {}),
  }))
}

/** The account's linked wallets (checksummed), leaving out any marked unverified (`metadata.verified` false). */
export async function walletsOf(userId: string): Promise<string[]> {
  const rows = await db.select({ identifier: userAuthMethods.identifier, metadata: userAuthMethods.metadata }).from(userAuthMethods)
    .where(and(eq(userAuthMethods.userId, userId), eq(userAuthMethods.type, 'wallet')))
  return rows.filter((r) => (r.metadata as { verified?: unknown } | null)?.verified !== false)
    .map((r) => r.identifier).filter((w) => isAddress(w.toLowerCase())).map((w) => getAddress(w.toLowerCase()))
}

export const WALLET_BEATS_ROUTE = '/api/wallets/:address/beats'

/** The public page's data: no account, no other wallet, no claim times. Dark (404) unless BEAT_ENABLED. */
export default async function walletBeatsRoutes(app: FastifyInstance) {
  app.get<{ Params: { address: string } }>(WALLET_BEATS_ROUTE, { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request, reply) => {
    const { address } = request.params
    if (!config.beats.enabled || !isAddress(address.toLowerCase())) return reply.status(404).send({ error: 'not_found', message: 'Not found.' })
    const wallet = getAddress(address.toLowerCase())
    return reply.header('cache-control', 'public, max-age=60').send({ wallet, beats: await collectionFor([wallet], { includeClaimTimes: false }) })
  })
}
