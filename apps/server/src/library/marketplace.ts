/**
 * Asset Marketplace Checkout, Licensing & Revenue Split Fulfillment (LIV-21 + LIV-31).
 *
 * - Creators price public 3D assets in USD cents (`priceCents`: null = free, or $1.00–$10,000.00).
 * - Buyers purchase paid assets via Stripe Checkout (`mode: 'payment'`).
 * - Stripe `checkout.session.completed` webhook fulfills the purchase idempotently:
 *   marks `asset_purchases.status = 'completed'`, grants permanent license access,
 *   and records a split earning (`marketplace_sale`, 90/10 default) in the unified creator payouts ledger.
 */

import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { assetLibraryItems, assetPurchases, assetReviews, users } from '../db/schema.js'
import { config } from '../config.js'
import { isUuid } from '../auth/scene-from.js'
import { getStripe, STRIPE_SAAS_TAX_CODE } from '../integrations/stripe.js'
import { computeRevenueSplit, recordCreatorEarning } from '../payouts/service.js'

export const MIN_MARKETPLACE_PRICE_CENTS = 100 // $1.00
export const MAX_MARKETPLACE_PRICE_CENTS = 1_000_000 // $10,000.00

export class MarketplaceError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export function parseMarketplacePriceCents(
  raw: unknown,
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === null || raw === '' || raw === 0) return { ok: true, value: null }
  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    return { ok: false, error: 'priceCents must be an integer number of USD cents (or null for free).' }
  }
  if (raw < MIN_MARKETPLACE_PRICE_CENTS || raw > MAX_MARKETPLACE_PRICE_CENTS) {
    return {
      ok: false,
      error: `Paid assets must be priced between $${(MIN_MARKETPLACE_PRICE_CENTS / 100).toFixed(2)} and $${(MAX_MARKETPLACE_PRICE_CENTS / 100).toFixed(2)}.`,
    }
  }
  return { ok: true, value: raw }
}

/** Returns the set of asset IDs that `userId` has completed purchases for. */
export async function getPurchasedAssetIds(
  userId: string | null,
  assetIds?: string[],
): Promise<Set<string>> {
  if (!userId || !isUuid(userId)) return new Set()
  if (assetIds && assetIds.length === 0) return new Set()
  const rows = await db
    .select({ assetItemId: assetPurchases.assetItemId })
    .from(assetPurchases)
    .where(
      and(
        eq(assetPurchases.buyerId, userId),
        eq(assetPurchases.status, 'completed'),
        ...(assetIds ? [inArray(assetPurchases.assetItemId, assetIds)] : []),
      ),
    )
  return new Set(rows.map((r) => r.assetItemId))
}

/** Returns true if `userId` can add/use `asset` in a scene (free, owned by them, or purchased). */
export async function canUseMarketplaceAsset(
  asset: { id: string; priceCents: number | null; uploadedBy: string | null },
  userId: string | null,
): Promise<boolean> {
  if (!asset.priceCents || asset.priceCents <= 0) return true
  if (!userId || !isUuid(userId)) return false
  if (asset.uploadedBy === userId) return true
  const purchased = await getPurchasedAssetIds(userId, [asset.id])
  return purchased.has(asset.id)
}

/** Lists completed marketplace purchases for a buyer (for My Library & receipts). */
export async function listBuyerMarketplacePurchases(buyerId: string) {
  const rows = await db
    .select({
      purchaseId: assetPurchases.id,
      assetItemId: assetPurchases.assetItemId,
      priceCents: assetPurchases.priceCents,
      currency: assetPurchases.currency,
      receiptNumber: assetPurchases.receiptNumber,
      purchasedAt: assetPurchases.purchasedAt,
      assetName: assetLibraryItems.name,
      thumbnailUrl: assetLibraryItems.thumbnailUrl,
      cdnUrl: assetLibraryItems.cdnUrl,
      category: assetLibraryItems.category,
      author: assetLibraryItems.author,
      license: assetLibraryItems.license,
    })
    .from(assetPurchases)
    .innerJoin(assetLibraryItems, eq(assetLibraryItems.id, assetPurchases.assetItemId))
    .where(and(eq(assetPurchases.buyerId, buyerId), eq(assetPurchases.status, 'completed')))
    .orderBy(desc(assetPurchases.purchasedAt))
    .limit(200)

  return rows.map((r) => ({
    id: r.purchaseId,
    assetItemId: r.assetItemId,
    priceCents: r.priceCents,
    currency: r.currency,
    receiptNumber: r.receiptNumber,
    purchasedAt: r.purchasedAt?.toISOString() ?? null,
    asset: {
      id: r.assetItemId,
      name: r.assetName,
      thumbnailUrl: r.thumbnailUrl,
      cdnUrl: r.cdnUrl,
      category: r.category,
      author: r.author,
      license: r.license,
    },
  }))
}

/** Starts a Stripe Checkout session to purchase a paid public marketplace asset. */
export async function createMarketplaceAssetCheckout(assetId: string, buyerId: string) {
  if (!isUuid(assetId)) throw new MarketplaceError(404, 'not_found', 'Asset not found.')

  const [asset] = await db
    .select()
    .from(assetLibraryItems)
    .where(eq(assetLibraryItems.id, assetId))
    .limit(1)

  if (!asset || !asset.isPublic || asset.status !== 'ready' || asset.takenDownAt) {
    throw new MarketplaceError(404, 'not_found', 'Asset not found.')
  }
  if (!asset.priceCents || asset.priceCents < MIN_MARKETPLACE_PRICE_CENTS) {
    throw new MarketplaceError(400, 'asset_is_free', 'This asset is free and does not require checkout.')
  }
  if (!asset.uploadedBy) {
    throw new MarketplaceError(409, 'no_seller', 'This asset is not available for purchase.')
  }
  if (asset.uploadedBy === buyerId) {
    throw new MarketplaceError(409, 'own_asset', 'You already own this asset.')
  }

  const already = await getPurchasedAssetIds(buyerId, [asset.id])
  if (already.has(asset.id)) {
    throw new MarketplaceError(409, 'already_purchased', 'You already purchased this asset.')
  }

  let stripe: any
  try {
    stripe = await getStripe()
  } catch {
    throw new MarketplaceError(
      503,
      'checkout_not_configured',
      'Card checkout is not enabled on this server yet.',
    )
  }

  const [buyer] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, buyerId))
    .limit(1)

  const split = computeRevenueSplit(asset.priceCents)
  const now = new Date()

  const [purchase] = await db
    .insert(assetPurchases)
    .values({
      assetItemId: asset.id,
      buyerId,
      sellerId: asset.uploadedBy,
      priceCents: split.grossCents,
      platformFeeBps: split.platformFeeBps,
      platformFeeCents: split.platformFeeCents,
      sellerNetCents: split.netCents,
      currency: 'usd',
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    })
    .returning()

  const webBase = config.webAppUrl.replace(/\/$/, '')
  const assetUrl = `${webBase}/library?tab=catalog&asset=${encodeURIComponent(asset.id)}`

  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    payment_method_types: ['card'],
    ...(buyer?.email ? { customer_email: buyer.email } : {}),
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: split.grossCents,
          product_data: {
            name: asset.name.slice(0, 120),
            description: asset.author
              ? `Virvi Marketplace 3D asset by ${asset.author}`
              : 'Virvi Marketplace 3D asset license',
            tax_code: STRIPE_SAAS_TAX_CODE,
          },
        },
      },
    ],
    metadata: {
      kind: 'marketplace_asset',
      purchaseId: purchase.id,
      assetItemId: asset.id,
      buyerId,
      sellerId: asset.uploadedBy,
    },
    success_url: `${assetUrl}&purchased=1`,
    cancel_url: `${assetUrl}&cancelled=1`,
  })

  await db
    .update(assetPurchases)
    .set({ stripeSessionId: String(session.id), updatedAt: new Date() })
    .where(eq(assetPurchases.id, purchase.id))

  return {
    purchaseId: purchase.id,
    url: String(session.url),
    priceCents: split.grossCents,
    currency: 'usd',
  }
}

/**
 * Stripe webhook handler for `checkout.session.completed` on marketplace asset purchases.
 * Returns `true` if this event belonged to marketplace checkout (handled), `false` otherwise.
 */
export async function handleMarketplaceCheckoutSession(event: any): Promise<boolean> {
  if (event?.type !== 'checkout.session.completed') return false
  const session = event?.data?.object
  if (session?.metadata?.kind !== 'marketplace_asset') return false

  const purchaseId = session.metadata?.purchaseId
  if (!isUuid(purchaseId)) return true
  if (session.payment_status && session.payment_status !== 'paid') return true

  const now = new Date()
  const paymentIntentId =
    typeof session.payment_intent === 'string'
      ? session.payment_intent
      : session.payment_intent?.id ?? null

  const completed = await db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, asset_item_id, buyer_id, seller_id, price_cents, platform_fee_bps, status
          FROM asset_purchases
          WHERE id = ${purchaseId}
          FOR UPDATE`,
    )
    const row = (locked as unknown as Array<Record<string, unknown>>)[0]
    if (!row || row.status === 'completed') return null

    await tx
      .update(assetPurchases)
      .set({
        status: 'completed',
        stripeSessionId: typeof session.id === 'string' ? session.id : undefined,
        stripePaymentIntentId: paymentIntentId,
        purchasedAt: now,
        updatedAt: now,
      })
      .where(eq(assetPurchases.id, purchaseId))

    return {
      purchaseId,
      assetItemId: String(row.asset_item_id),
      buyerId: String(row.buyer_id),
      sellerId: row.seller_id ? String(row.seller_id) : null,
      priceCents: Number(row.price_cents),
      platformFeeBps: Number(row.platform_fee_bps),
    }
  })

  if (!completed || !completed.sellerId) return true

  const [asset] = await db
    .select({ name: assetLibraryItems.name })
    .from(assetLibraryItems)
    .where(eq(assetLibraryItems.id, completed.assetItemId))
    .limit(1)

  const { entry } = await recordCreatorEarning(
    {
      userId: completed.sellerId,
      source: 'marketplace_sale',
      referenceType: 'asset_purchase',
      referenceId: completed.purchaseId,
      grossCents: completed.priceCents,
      feeBps: completed.platformFeeBps,
      description: `Marketplace sale: ${asset?.name || '3D Asset'}`,
      metadata: {
        assetItemId: completed.assetItemId,
        buyerId: completed.buyerId,
        purchaseId: completed.purchaseId,
      },
    },
    now,
  )

  await db
    .update(assetPurchases)
    .set({
      receiptNumber: entry.receiptNumber,
      ledgerEntryId: entry.id,
      updatedAt: new Date(),
    })
    .where(eq(assetPurchases.id, completed.purchaseId))

  return true
}

// ── Marketplace Ratings & Reviews (LIV-21) ──────────────────────────────────

export const REVIEW_COMMENT_MAX = 600

export async function getAssetRatingSummaries(
  assetIds: string[],
): Promise<Map<string, { average: number; count: number }>> {
  if (!assetIds.length) return new Map()
  const rows = await db
    .select({
      assetItemId: assetReviews.assetItemId,
      avg: sql<number>`round(avg(${assetReviews.rating})::numeric, 2)::float`,
      count: sql<number>`count(*)::int`,
    })
    .from(assetReviews)
    .where(inArray(assetReviews.assetItemId, assetIds))
    .groupBy(assetReviews.assetItemId)

  const out = new Map<string, { average: number; count: number }>()
  for (const r of rows) {
    out.set(r.assetItemId, { average: Number(r.avg), count: Number(r.count) })
  }
  return out
}

export async function listAssetReviews(assetId: string, callerId: string | null) {
  if (!isUuid(assetId)) throw new MarketplaceError(404, 'not_found', 'Asset not found.')
  const [asset] = await db
    .select({ id: assetLibraryItems.id, isPublic: assetLibraryItems.isPublic, uploadedBy: assetLibraryItems.uploadedBy, takenDownAt: assetLibraryItems.takenDownAt })
    .from(assetLibraryItems)
    .where(eq(assetLibraryItems.id, assetId))
    .limit(1)

  const purchased = callerId ? (await getPurchasedAssetIds(callerId, [assetId])).has(assetId) : false
  if (!asset || (!asset.isPublic && !purchased && asset.uploadedBy !== callerId)) {
    throw new MarketplaceError(404, 'not_found', 'Asset not found.')
  }

  const [summaryMap, rows] = await Promise.all([
    getAssetRatingSummaries([assetId]),
    db
      .select({
        id: assetReviews.id,
        userId: assetReviews.userId,
        rating: assetReviews.rating,
        comment: assetReviews.comment,
        verifiedPurchase: assetReviews.verifiedPurchase,
        createdAt: assetReviews.createdAt,
        updatedAt: assetReviews.updatedAt,
        reviewerName: users.displayName,
      })
      .from(assetReviews)
      .leftJoin(users, eq(users.id, assetReviews.userId))
      .where(eq(assetReviews.assetItemId, assetId))
      .orderBy(desc(assetReviews.updatedAt))
      .limit(100),
  ])

  const stats = summaryMap.get(assetId)
  const reviews = rows.map((r) => ({
    id: r.id,
    reviewerName: r.reviewerName?.trim() || 'Virvi Creator',
    rating: r.rating,
    comment: r.comment,
    verifiedPurchase: r.verifiedPurchase,
    isMine: Boolean(callerId && r.userId === callerId),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }))

  return {
    average: stats ? stats.average : null,
    count: stats ? stats.count : 0,
    myReview: reviews.find((r) => r.isMine) ?? null,
    reviews,
  }
}

export async function upsertAssetReview(
  assetId: string,
  userId: string,
  input: { rating?: unknown; comment?: unknown },
) {
  if (!isUuid(assetId)) throw new MarketplaceError(404, 'not_found', 'Asset not found.')
  const [asset] = await db
    .select()
    .from(assetLibraryItems)
    .where(eq(assetLibraryItems.id, assetId))
    .limit(1)

  if (!asset || !asset.isPublic || asset.status !== 'ready' || asset.takenDownAt) {
    throw new MarketplaceError(404, 'not_found', 'Asset not found.')
  }
  if (asset.uploadedBy === userId) {
    throw new MarketplaceError(403, 'cannot_review_own_asset', 'You cannot review your own asset.')
  }

  const purchased = (await getPurchasedAssetIds(userId, [asset.id])).has(asset.id)
  if (asset.priceCents && asset.priceCents > 0 && !purchased) {
    throw new MarketplaceError(403, 'purchase_required_to_review', 'Purchase this asset before leaving a review.')
  }

  const rating = input.rating
  if (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new MarketplaceError(400, 'invalid_rating', 'Rating must be an integer between 1 and 5.')
  }

  let comment: string | null = null
  if (input.comment !== undefined && input.comment !== null && input.comment !== '') {
    if (typeof input.comment !== 'string') {
      throw new MarketplaceError(400, 'invalid_comment', 'Comment must be text.')
    }
    const clean = input.comment.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim()
    if (clean.length > REVIEW_COMMENT_MAX) {
      throw new MarketplaceError(400, 'comment_too_long', `Keep reviews to ${REVIEW_COMMENT_MAX} characters.`)
    }
    comment = clean || null
  }

  const now = new Date()
  const [row] = await db
    .insert(assetReviews)
    .values({
      assetItemId: asset.id,
      userId,
      rating,
      comment,
      verifiedPurchase: purchased,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [assetReviews.assetItemId, assetReviews.userId],
      set: {
        rating,
        comment,
        verifiedPurchase: purchased,
        updatedAt: now,
      },
    })
    .returning()

  return row
}

export async function deleteAssetReview(assetId: string, userId: string): Promise<boolean> {
  if (!isUuid(assetId)) throw new MarketplaceError(404, 'not_found', 'Asset not found.')
  const deleted = await db
    .delete(assetReviews)
    .where(and(eq(assetReviews.assetItemId, assetId), eq(assetReviews.userId, userId)))
    .returning({ id: assetReviews.id })
  return deleted.length > 0
}
