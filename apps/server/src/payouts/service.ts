/**
 * Unified Creator Payouts, Earnings Ledger & Stripe Connect Service (LIV-31).
 *
 * Shared payout rail for BOTH the Ad Platform (LIV-25) and Asset Marketplace (LIV-21):
 * - Configurable Virvi / creator revenue split (default 90% creator / 10% Virvi, `PAYOUT_PLATFORM_FEE_BPS`).
 * - Stripe Connect Express onboarding (KYC + W-9 / W-8 tax collection handled by Stripe).
 * - Immutable earnings/payout/refund/dispute ledger with unique receipt numbers (`VRV-YYYY-XXXXXXXX`).
 * - Atomic payout request + double-spend prevention via row locking (`FOR UPDATE`).
 * - Admin payout processing (Stripe Connect transfers with idempotency keys), cancellations,
 *   payout holds, and refund/dispute reversals.
 */

import { randomBytes } from 'node:crypto'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import {
  creatorLedgerEntries,
  creatorPayoutAccounts,
  creatorPayouts,
  users,
} from '../db/schema.js'
import { config } from '../config.js'
import { getStripe } from '../integrations/stripe.js'
import { isUuid } from '../auth/scene-from.js'

export class PayoutError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export type PayoutOnboardingStatus = 'not_started' | 'pending' | 'complete' | 'restricted'
export type TaxFormStatus = 'unsubmitted' | 'pending' | 'verified'
export type LedgerSource =
  | 'ad_revenue'
  | 'house_ad'
  | 'marketplace_sale'
  | 'city_lease'
  | 'payout'
  | 'refund'
  | 'dispute'
  | 'adjustment'

const VALID_COUNTRIES = new Set([
  'US', 'CA', 'GB', 'AU', 'NZ', 'DE', 'FR', 'ES', 'IT', 'NL', 'BE', 'AT', 'CH', 'IE',
  'SE', 'NO', 'DK', 'FI', 'PT', 'PL', 'CZ', 'MX', 'BR', 'JP', 'SG', 'HK',
])

/** Configurable platform fee in basis points (default 1000 = 10% Virvi / 90% creator, clamped 0..5000). */
export function getPlatformFeeBps(): number {
  const raw = Number(process.env.PAYOUT_PLATFORM_FEE_BPS ?? '1000')
  if (!Number.isFinite(raw)) return 1000
  return Math.max(0, Math.min(5000, Math.round(raw)))
}

/** Minimum payout threshold in cents (default 2500 = $25.00, clamped $1..$10,000). */
export function getMinPayoutCents(): number {
  const raw = Number(process.env.PAYOUT_MIN_CENTS ?? '2500')
  if (!Number.isFinite(raw)) return 2500
  return Math.max(100, Math.min(1_000_000, Math.round(raw)))
}

/** Pure integer split calculation: creator gets remainder so `platformFeeCents + netCents === grossCents`. */
export function computeRevenueSplit(
  grossCents: number,
  feeBps = getPlatformFeeBps(),
): { grossCents: number; platformFeeBps: number; platformFeeCents: number; netCents: number } {
  const safeGross = Math.max(0, Math.round(grossCents))
  const safeBps = Math.max(0, Math.min(5000, Math.round(feeBps)))
  const platformFeeCents = Math.round((safeGross * safeBps) / 10_000)
  return {
    grossCents: safeGross,
    platformFeeBps: safeBps,
    platformFeeCents,
    netCents: safeGross - platformFeeCents,
  }
}

export function generateReceiptNumber(now = new Date()): string {
  const year = now.getUTCFullYear()
  const token = randomBytes(4).toString('hex').toUpperCase()
  return `VRV-${year}-${token}`
}

function mapStripeAccountState(acct: {
  charges_enabled?: boolean
  payouts_enabled?: boolean
  details_submitted?: boolean
  country?: string | null
  default_currency?: string | null
  requirements?: {
    currently_due?: string[] | null
    past_due?: string[] | null
    disabled_reason?: string | null
  } | null
}): {
  onboardingStatus: PayoutOnboardingStatus
  chargesEnabled: boolean
  payoutsEnabled: boolean
  detailsSubmitted: boolean
  taxFormStatus: TaxFormStatus
  requirementsDue: string[]
  country: string
  currency: string
} {
  const chargesEnabled = Boolean(acct.charges_enabled)
  const payoutsEnabled = Boolean(acct.payouts_enabled)
  const detailsSubmitted = Boolean(acct.details_submitted)
  const due = [
    ...(acct.requirements?.past_due ?? []),
    ...(acct.requirements?.currently_due ?? []),
  ].filter((x): x is string => typeof x === 'string' && x.length > 0)
  const requirementsDue = [...new Set(due)].slice(0, 25)
  const disabledReason = acct.requirements?.disabled_reason ?? null

  let onboardingStatus: PayoutOnboardingStatus = 'pending'
  if (disabledReason && disabledReason.startsWith('rejected')) {
    onboardingStatus = 'restricted'
  } else if (payoutsEnabled && detailsSubmitted && requirementsDue.length === 0) {
    onboardingStatus = 'complete'
  } else if (disabledReason && !payoutsEnabled && detailsSubmitted) {
    onboardingStatus = 'restricted'
  } else if (!detailsSubmitted && !payoutsEnabled) {
    onboardingStatus = 'pending'
  }

  const taxDue = requirementsDue.some((r) => /tax|ssn|id_number|tin|vat/i.test(r))
  const taxFormStatus: TaxFormStatus = payoutsEnabled && detailsSubmitted && !taxDue
    ? 'verified'
    : detailsSubmitted
      ? 'pending'
      : 'unsubmitted'

  return {
    onboardingStatus,
    chargesEnabled,
    payoutsEnabled,
    detailsSubmitted,
    taxFormStatus,
    requirementsDue,
    country: (acct.country || 'US').toUpperCase().slice(0, 2),
    currency: (acct.default_currency || 'usd').toLowerCase().slice(0, 3),
  }
}

async function resolveStripeForConnect() {
  try {
    return await getStripe()
  } catch {
    throw new PayoutError(
      503,
      'connect_not_configured',
      'Stripe Connect payouts are not enabled on this server yet.',
    )
  }
}

function connectReturnBaseUrl(): string {
  return `${config.webAppUrl.replace(/\/$/, '')}/settings`
}

/** Creates (or reuses) a creator's Stripe Connect Express account and returns a fresh onboarding URL. */
export async function startConnectOnboarding(
  userId: string,
  opts: { email?: string | null; country?: string | null } = {},
): Promise<{ url: string; stripeAccountId: string; account: typeof creatorPayoutAccounts.$inferSelect }> {
  const stripe = await resolveStripeForConnect()
  const rawCountry = typeof opts.country === 'string' ? opts.country.trim().toUpperCase() : 'US'
  const country = VALID_COUNTRIES.has(rawCountry) ? rawCountry : 'US'

  let [account] = await db
    .select()
    .from(creatorPayoutAccounts)
    .where(eq(creatorPayoutAccounts.userId, userId))
    .limit(1)

  let stripeAccountId = account?.stripeAccountId ?? null
  if (!stripeAccountId) {
    const created = await stripe.accounts.create({
      type: 'express',
      country,
      ...(opts.email ? { email: opts.email } : {}),
      capabilities: {
        transfers: { requested: true },
      },
      business_profile: {
        product_description: 'Virvi creator earnings (virtual space ads and 3D asset marketplace)',
      },
      metadata: {
        virviUserId: userId,
      },
    })
    stripeAccountId = String(created.id)
    const mapped = mapStripeAccountState(created)
    const now = new Date()

    if (account) {
      ;[account] = await db
        .update(creatorPayoutAccounts)
        .set({
          stripeAccountId,
          country: mapped.country,
          currency: mapped.currency,
          onboardingStatus: mapped.onboardingStatus,
          chargesEnabled: mapped.chargesEnabled,
          payoutsEnabled: mapped.payoutsEnabled,
          detailsSubmitted: mapped.detailsSubmitted,
          taxFormStatus: mapped.taxFormStatus,
          requirementsDue: mapped.requirementsDue,
          updatedAt: now,
        })
        .where(eq(creatorPayoutAccounts.id, account.id))
        .returning()
    } else {
      ;[account] = await db
        .insert(creatorPayoutAccounts)
        .values({
          userId,
          provider: 'stripe_connect',
          stripeAccountId,
          country: mapped.country,
          currency: mapped.currency,
          onboardingStatus: mapped.onboardingStatus,
          chargesEnabled: mapped.chargesEnabled,
          payoutsEnabled: mapped.payoutsEnabled,
          detailsSubmitted: mapped.detailsSubmitted,
          taxFormStatus: mapped.taxFormStatus,
          requirementsDue: mapped.requirementsDue,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
    }
  }

  const base = connectReturnBaseUrl()
  const link = await stripe.accountLinks.create({
    account: stripeAccountId,
    refresh_url: `${base}?payouts=refresh`,
    return_url: `${base}?payouts=return`,
    type: 'account_onboarding',
    collect: 'eventually_due',
  })

  return { url: String(link.url), stripeAccountId, account }
}

/** Syncs a creator's Stripe Connect account state from Stripe API. */
export async function syncConnectAccount(userId: string) {
  const [existing] = await db
    .select()
    .from(creatorPayoutAccounts)
    .where(eq(creatorPayoutAccounts.userId, userId))
    .limit(1)
  if (!existing || !existing.stripeAccountId) {
    throw new PayoutError(404, 'payout_account_not_found', 'No Stripe Connect payout account linked yet.')
  }
  const stripe = await resolveStripeForConnect()
  const acct = await stripe.accounts.retrieve(existing.stripeAccountId)
  const mapped = mapStripeAccountState(acct)
  const [updated] = await db
    .update(creatorPayoutAccounts)
    .set({
      ...mapped,
      updatedAt: new Date(),
    })
    .where(eq(creatorPayoutAccounts.id, existing.id))
    .returning()
  return updated
}

/** Syncs a creator's payout account when Stripe fires an `account.updated` webhook event. */
export async function syncConnectAccountFromStripeEvent(acct: {
  id?: string
  charges_enabled?: boolean
  payouts_enabled?: boolean
  details_submitted?: boolean
  country?: string | null
  default_currency?: string | null
  requirements?: {
    currently_due?: string[] | null
    past_due?: string[] | null
    disabled_reason?: string | null
  } | null
}): Promise<boolean> {
  if (!acct?.id) return false
  const [existing] = await db
    .select()
    .from(creatorPayoutAccounts)
    .where(eq(creatorPayoutAccounts.stripeAccountId, acct.id))
    .limit(1)
  if (!existing) return false
  const mapped = mapStripeAccountState(acct)
  await db
    .update(creatorPayoutAccounts)
    .set({
      ...mapped,
      updatedAt: new Date(),
    })
    .where(eq(creatorPayoutAccounts.id, existing.id))
  return true
}

/** Creates a single-use Stripe Express Dashboard login link (for tax forms, bank account, and transfer history). */
export async function createConnectDashboardLink(userId: string): Promise<{ url: string }> {
  const [existing] = await db
    .select()
    .from(creatorPayoutAccounts)
    .where(eq(creatorPayoutAccounts.userId, userId))
    .limit(1)
  if (!existing || !existing.stripeAccountId) {
    throw new PayoutError(404, 'payout_account_not_found', 'Set up your Stripe Connect account first.')
  }
  if (!existing.detailsSubmitted) {
    throw new PayoutError(409, 'onboarding_incomplete', 'Finish Stripe Connect onboarding before opening the Express dashboard.')
  }
  const stripe = await resolveStripeForConnect()
  const link = await stripe.accounts.createLoginLink(existing.stripeAccountId)
  return { url: String(link.url) }
}

export interface RecordEarningInput {
  userId: string
  source: 'ad_revenue' | 'house_ad' | 'marketplace_sale' | 'city_lease'
  referenceType: string
  referenceId: string
  grossCents: number
  feeBps?: number
  currency?: string
  description: string
  availableAt?: Date
  metadata?: Record<string, unknown>
}

/**
 * Idempotently records a split creator earning into the immutable ledger.
 * Re-calling with the same `(source, referenceType, referenceId)` returns the existing row without double-crediting.
 */
export async function recordCreatorEarning(input: RecordEarningInput, now = new Date()) {
  if (!isUuid(input.userId)) throw new PayoutError(400, 'invalid_user', 'Invalid creator user id.')
  if (!Number.isInteger(input.grossCents) || input.grossCents <= 0) {
    throw new PayoutError(400, 'invalid_amount', 'grossCents must be a positive integer.')
  }
  const split = computeRevenueSplit(input.grossCents, input.feeBps)
  const availableAt = input.availableAt ?? now
  const status: 'pending' | 'available' = availableAt.getTime() > now.getTime() ? 'pending' : 'available'

  const [existing] = await db
    .select()
    .from(creatorLedgerEntries)
    .where(
      and(
        eq(creatorLedgerEntries.source, input.source),
        eq(creatorLedgerEntries.referenceType, input.referenceType),
        eq(creatorLedgerEntries.referenceId, input.referenceId),
      ),
    )
    .limit(1)
  if (existing) return { entry: existing, created: false }

  const [inserted] = await db
    .insert(creatorLedgerEntries)
    .values({
      userId: input.userId,
      source: input.source,
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      grossCents: split.grossCents,
      platformFeeBps: split.platformFeeBps,
      platformFeeCents: split.platformFeeCents,
      netCents: split.netCents,
      currency: (input.currency || 'usd').toLowerCase().slice(0, 3),
      status,
      availableAt,
      receiptNumber: generateReceiptNumber(now),
      description: input.description.trim().slice(0, 240) || 'Creator earnings',
      metadata: input.metadata ?? {},
      createdAt: now,
    })
    .onConflictDoNothing()
    .returning()

  if (inserted) return { entry: inserted, created: true }

  const [afterRace] = await db
    .select()
    .from(creatorLedgerEntries)
    .where(
      and(
        eq(creatorLedgerEntries.source, input.source),
        eq(creatorLedgerEntries.referenceType, input.referenceType),
        eq(creatorLedgerEntries.referenceId, input.referenceId),
      ),
    )
    .limit(1)
  return { entry: afterRace!, created: false }
}

export interface CreatorBalanceSummary {
  availableCents: number
  pendingCents: number
  paidOutCents: number
  lifetimeGrossCents: number
  lifetimePlatformFeeCents: number
  lifetimeNetCents: number
  currency: string
  platformFeeBps: number
  creatorSharePct: number
  minPayoutCents: number
  canRequestPayout: boolean
  blockedReason: string | null
}

function summarizeBalanceRows(
  entries: Array<{
    source: string
    grossCents: number
    platformFeeCents: number
    netCents: number
    status: string
    availableAt: Date
  }>,
  account: typeof creatorPayoutAccounts.$inferSelect | null,
  now: Date,
): CreatorBalanceSummary {
  let availableRaw = 0
  let pendingCents = 0
  let paidOutCents = 0
  let lifetimeGrossCents = 0
  let lifetimePlatformFeeCents = 0
  let lifetimeNetCents = 0

  for (const e of entries) {
    if (e.source === 'ad_revenue' || e.source === 'house_ad' || e.source === 'marketplace_sale') {
      if (e.status === 'reversed') {
        // Reversed entries always have a matching negative refund/dispute row, so netting both yields 0
        availableRaw += e.netCents
      } else {
        lifetimeGrossCents += e.grossCents
        lifetimePlatformFeeCents += e.platformFeeCents
        lifetimeNetCents += e.netCents
        if (e.status === 'pending' || e.availableAt.getTime() > now.getTime()) {
          pendingCents += e.netCents
        } else {
          availableRaw += e.netCents
        }
      }
    } else if (e.source === 'payout') {
      availableRaw += e.netCents // negative debit
      paidOutCents += Math.abs(e.netCents)
    } else if (e.source === 'refund' || e.source === 'dispute') {
      availableRaw += e.netCents // negative reversal
    } else if (e.source === 'adjustment') {
      availableRaw += e.netCents
      if (e.netCents > 0) {
        // Cancelled/failed payout refund offsets the earlier payout debit regardless of row order
        paidOutCents -= e.netCents
      }
    }
  }

  const availableCents = Math.max(0, availableRaw)
  paidOutCents = Math.max(0, paidOutCents)
  const platformFeeBps = getPlatformFeeBps()
  const minPayoutCents = getMinPayoutCents()

  let blockedReason: string | null = null
  if (!account || !account.stripeAccountId) {
    blockedReason = 'connect_not_started'
  } else if (!account.payoutsEnabled) {
    blockedReason = 'connect_incomplete'
  } else if (account.payoutHold) {
    blockedReason = 'payout_hold'
  } else if (availableCents < minPayoutCents) {
    blockedReason = 'below_minimum'
  }

  return {
    availableCents,
    pendingCents: Math.max(0, pendingCents),
    paidOutCents,
    lifetimeGrossCents,
    lifetimePlatformFeeCents,
    lifetimeNetCents,
    currency: account?.currency || 'usd',
    platformFeeBps,
    creatorSharePct: Math.round((10_000 - platformFeeBps) / 100),
    minPayoutCents,
    canRequestPayout: blockedReason === null,
    blockedReason,
  }
}

/** Returns the creator's payout account, balance summary, recent ledger entries, and payout history. */
export async function getCreatorPayoutSummary(userId: string, now = new Date()) {
  const [accountRows, ledgerRows, payoutRows] = await Promise.all([
    db.select().from(creatorPayoutAccounts).where(eq(creatorPayoutAccounts.userId, userId)).limit(1),
    db
      .select()
      .from(creatorLedgerEntries)
      .where(eq(creatorLedgerEntries.userId, userId))
      .orderBy(desc(creatorLedgerEntries.createdAt))
      .limit(200),
    db
      .select()
      .from(creatorPayouts)
      .where(eq(creatorPayouts.userId, userId))
      .orderBy(desc(creatorPayouts.requestedAt))
      .limit(50),
  ])

  const account = accountRows[0] ?? null
  const balance = summarizeBalanceRows(ledgerRows, account, now)

  return {
    connectConfigured: Boolean(config.stripeSecretKey),
    account: account
      ? {
          id: account.id,
          provider: account.provider,
          connected: Boolean(account.stripeAccountId),
          country: account.country,
          currency: account.currency,
          onboardingStatus: account.onboardingStatus,
          chargesEnabled: account.chargesEnabled,
          payoutsEnabled: account.payoutsEnabled,
          detailsSubmitted: account.detailsSubmitted,
          taxFormStatus: account.taxFormStatus,
          requirementsDue: account.requirementsDue,
          payoutHold: account.payoutHold,
          payoutHoldReason: account.payoutHoldReason,
        }
      : null,
    balance,
    ledger: ledgerRows.slice(0, 50).map((e) => ({
      id: e.id,
      source: e.source,
      referenceType: e.referenceType,
      referenceId: e.referenceId,
      grossCents: e.grossCents,
      platformFeeBps: e.platformFeeBps,
      platformFeeCents: e.platformFeeCents,
      netCents: e.netCents,
      currency: e.currency,
      status: e.status === 'available' && e.availableAt.getTime() > now.getTime() ? 'pending' : e.status,
      availableAt: e.availableAt.toISOString(),
      receiptNumber: e.receiptNumber,
      description: e.description,
      createdAt: e.createdAt.toISOString(),
    })),
    payouts: payoutRows.map((p) => ({
      id: p.id,
      amountCents: p.amountCents,
      currency: p.currency,
      status: p.status,
      stripeTransferId: p.stripeTransferId,
      failureReason: p.failureReason,
      receiptNumber: p.receiptNumber,
      requestedAt: p.requestedAt.toISOString(),
      processedAt: p.processedAt?.toISOString() ?? null,
      completedAt: p.completedAt?.toISOString() ?? null,
    })),
  }
}

/**
 * Atomically requests a payout from a creator's available balance.
 * Serializes concurrent withdrawal requests by locking the creator's `creator_payout_accounts` row (`FOR UPDATE`).
 */
export async function requestCreatorPayout(
  userId: string,
  requestedAmountCents?: number,
  now = new Date(),
) {
  const minPayoutCents = getMinPayoutCents()

  return await db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, stripe_account_id, payouts_enabled, payout_hold, payout_hold_reason, currency
          FROM creator_payout_accounts
          WHERE user_id = ${userId}
          FOR UPDATE`,
    )
    const row = (locked as unknown as Array<Record<string, unknown>>)[0]
    if (!row || !row.stripe_account_id) {
      throw new PayoutError(409, 'connect_not_started', 'Complete Stripe Connect setup before requesting a payout.')
    }
    if (!row.payouts_enabled) {
      throw new PayoutError(409, 'connect_incomplete', 'Finish identity & tax verification in Stripe Connect before requesting a payout.')
    }
    if (row.payout_hold) {
      throw new PayoutError(
        403,
        'payout_hold',
        typeof row.payout_hold_reason === 'string' && row.payout_hold_reason
          ? `Payouts are currently on hold: ${row.payout_hold_reason}`
          : 'Payouts are currently on hold pending review.',
      )
    }

    const entries = await tx
      .select()
      .from(creatorLedgerEntries)
      .where(eq(creatorLedgerEntries.userId, userId))

    const accountStub = {
      stripeAccountId: String(row.stripe_account_id),
      payoutsEnabled: Boolean(row.payouts_enabled),
      payoutHold: Boolean(row.payout_hold),
      currency: String(row.currency || 'usd'),
    } as typeof creatorPayoutAccounts.$inferSelect

    const balance = summarizeBalanceRows(entries, accountStub, now)
    const amountCents =
      requestedAmountCents === undefined ? balance.availableCents : Math.round(requestedAmountCents)

    if (!Number.isInteger(amountCents) || amountCents < minPayoutCents) {
      throw new PayoutError(
        400,
        'below_minimum',
        `Minimum payout is $${(minPayoutCents / 100).toFixed(2)}.`,
      )
    }
    if (amountCents > balance.availableCents) {
      throw new PayoutError(
        409,
        'insufficient_balance',
        `Requested amount exceeds your available balance ($${(balance.availableCents / 100).toFixed(2)}).`,
      )
    }

    const receiptNumber = generateReceiptNumber(now)
    const currency = accountStub.currency || 'usd'

    const [ledgerDebit] = await tx
      .insert(creatorLedgerEntries)
      .values({
        userId,
        source: 'payout',
        referenceType: 'payout_request',
        referenceId: receiptNumber,
        grossCents: 0,
        platformFeeBps: 0,
        platformFeeCents: 0,
        netCents: -amountCents,
        currency,
        status: 'paid',
        availableAt: now,
        receiptNumber,
        description: `Creator payout request (${receiptNumber})`,
        metadata: { payoutAccountId: String(row.id) },
        createdAt: now,
      })
      .returning()

    const [payout] = await tx
      .insert(creatorPayouts)
      .values({
        userId,
        payoutAccountId: String(row.id),
        amountCents,
        currency,
        status: 'requested',
        receiptNumber,
        ledgerEntryId: ledgerDebit.id,
        requestedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning()

    return { payout, receiptNumber, remainingAvailableCents: balance.availableCents - amountCents }
  })
}

/**
 * Admin: processes a requested payout by creating an idempotent Stripe Connect transfer.
 * If the transfer fails, marks the payout `failed` and credits the creator's balance back.
 */
export async function processCreatorPayout(payoutId: string, adminUserId: string, now = new Date()) {
  if (!isUuid(payoutId)) throw new PayoutError(404, 'payout_not_found', 'Payout not found.')
  const stripe = await resolveStripeForConnect()

  const claimed = await db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, user_id, payout_account_id, amount_cents, currency, status, receipt_number
          FROM creator_payouts
          WHERE id = ${payoutId}
          FOR UPDATE`,
    )
    const row = (locked as unknown as Array<Record<string, unknown>>)[0]
    if (!row) throw new PayoutError(404, 'payout_not_found', 'Payout not found.')
    if (row.status !== 'requested') {
      throw new PayoutError(409, 'payout_not_requested', `Payout is already ${String(row.status)}.`)
    }

    const [account] = await tx
      .select()
      .from(creatorPayoutAccounts)
      .where(eq(creatorPayoutAccounts.userId, String(row.user_id)))
      .limit(1)
    if (!account || !account.stripeAccountId || !account.payoutsEnabled) {
      throw new PayoutError(409, 'connect_incomplete', 'Creator Stripe Connect account is not ready for transfers.')
    }
    if (account.payoutHold) {
      throw new PayoutError(409, 'payout_hold', 'Creator account has an active payout hold.')
    }

    await tx
      .update(creatorPayouts)
      .set({ status: 'processing', processedBy: adminUserId, processedAt: now, updatedAt: now })
      .where(eq(creatorPayouts.id, payoutId))

    return {
      payoutId,
      userId: String(row.user_id),
      amountCents: Number(row.amount_cents),
      currency: String(row.currency || 'usd'),
      receiptNumber: String(row.receipt_number),
      stripeAccountId: account.stripeAccountId,
    }
  })

  try {
    const transfer = await stripe.transfers.create(
      {
        amount: claimed.amountCents,
        currency: claimed.currency,
        destination: claimed.stripeAccountId,
        transfer_group: claimed.receiptNumber,
        metadata: {
          virviPayoutId: claimed.payoutId,
          virviUserId: claimed.userId,
          receiptNumber: claimed.receiptNumber,
        },
      },
      { idempotencyKey: `virvi-payout-${claimed.payoutId}` },
    )

    const completedAt = new Date()
    const [paid] = await db
      .update(creatorPayouts)
      .set({
        status: 'paid',
        stripeTransferId: String(transfer.id),
        completedAt,
        updatedAt: completedAt,
      })
      .where(eq(creatorPayouts.id, claimed.payoutId))
      .returning()

    return paid
  } catch (err) {
    const reason = err instanceof Error ? err.message.slice(0, 300) : 'Stripe transfer failed'
    const failedAt = new Date()
    const [failed] = await db.transaction(async (tx) => {
      await tx.insert(creatorLedgerEntries).values({
        userId: claimed.userId,
        source: 'adjustment',
        referenceType: 'payout_failed_refund',
        referenceId: claimed.payoutId,
        grossCents: 0,
        platformFeeBps: 0,
        platformFeeCents: 0,
        netCents: claimed.amountCents,
        currency: claimed.currency,
        status: 'available',
        availableAt: failedAt,
        receiptNumber: generateReceiptNumber(failedAt),
        description: `Payout failed — balance restored (${claimed.receiptNumber})`,
        metadata: { payoutId: claimed.payoutId, reason },
        createdAt: failedAt,
      })
      return tx
        .update(creatorPayouts)
        .set({
          status: 'failed',
          failureReason: reason,
          updatedAt: failedAt,
        })
        .where(eq(creatorPayouts.id, claimed.payoutId))
        .returning()
    })
    return failed
  }
}

/** Admin: cancels a requested payout and restores the creator's balance. */
export async function cancelCreatorPayout(
  payoutId: string,
  adminUserId: string,
  reason = 'Cancelled by admin',
  now = new Date(),
) {
  if (!isUuid(payoutId)) throw new PayoutError(404, 'payout_not_found', 'Payout not found.')

  return await db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, user_id, amount_cents, currency, status, receipt_number
          FROM creator_payouts
          WHERE id = ${payoutId}
          FOR UPDATE`,
    )
    const row = (locked as unknown as Array<Record<string, unknown>>)[0]
    if (!row) throw new PayoutError(404, 'payout_not_found', 'Payout not found.')
    if (row.status !== 'requested') {
      throw new PayoutError(409, 'payout_not_requested', `Cannot cancel payout in status ${String(row.status)}.`)
    }

    const amountCents = Number(row.amount_cents)
    const currency = String(row.currency || 'usd')
    const receiptNumber = String(row.receipt_number)

    await tx.insert(creatorLedgerEntries).values({
      userId: String(row.user_id),
      source: 'adjustment',
      referenceType: 'payout_cancelled_refund',
      referenceId: payoutId,
      grossCents: 0,
      platformFeeBps: 0,
      platformFeeCents: 0,
      netCents: amountCents,
      currency,
      status: 'available',
      availableAt: now,
      receiptNumber: generateReceiptNumber(now),
      description: `Payout cancelled — balance restored (${receiptNumber})`,
      metadata: { payoutId, reason: reason.slice(0, 240), adminUserId },
      createdAt: now,
    })

    const [updated] = await tx
      .update(creatorPayouts)
      .set({
        status: 'cancelled',
        failureReason: reason.slice(0, 240),
        processedBy: adminUserId,
        processedAt: now,
        updatedAt: now,
      })
      .where(eq(creatorPayouts.id, payoutId))
      .returning()

    return updated
  })
}

/** Admin: places or lifts a payout hold on a creator account (e.g., fraud/compliance review). */
export async function setCreatorPayoutHold(
  targetUserId: string,
  hold: boolean,
  reason: string | null,
  adminUserId: string,
  now = new Date(),
) {
  if (!isUuid(targetUserId)) throw new PayoutError(404, 'user_not_found', 'Creator not found.')
  const [existing] = await db
    .select()
    .from(creatorPayoutAccounts)
    .where(eq(creatorPayoutAccounts.userId, targetUserId))
    .limit(1)

  const cleanReason = hold ? (reason?.trim().slice(0, 240) || 'Compliance review') : null

  if (existing) {
    const [updated] = await db
      .update(creatorPayoutAccounts)
      .set({
        payoutHold: hold,
        payoutHoldReason: cleanReason,
        payoutHoldSetBy: hold ? adminUserId : null,
        payoutHoldSetAt: hold ? now : null,
        updatedAt: now,
      })
      .where(eq(creatorPayoutAccounts.id, existing.id))
      .returning()
    return updated
  }

  const [created] = await db
    .insert(creatorPayoutAccounts)
    .values({
      userId: targetUserId,
      payoutHold: hold,
      payoutHoldReason: cleanReason,
      payoutHoldSetBy: hold ? adminUserId : null,
      payoutHoldSetAt: hold ? now : null,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return created
}

/** Admin: handles a refund or dispute by atomically reversing an earning ledger entry. */
export async function reverseCreatorLedgerEntry(
  entryId: string,
  kind: 'refund' | 'dispute',
  reason: string,
  adminUserId: string,
  now = new Date(),
) {
  if (!isUuid(entryId)) throw new PayoutError(404, 'ledger_entry_not_found', 'Ledger entry not found.')

  return await db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, user_id, source, gross_cents, platform_fee_bps, platform_fee_cents, net_cents, currency, status, receipt_number
          FROM creator_ledger_entries
          WHERE id = ${entryId}
          FOR UPDATE`,
    )
    const row = (locked as unknown as Array<Record<string, unknown>>)[0]
    if (!row) throw new PayoutError(404, 'ledger_entry_not_found', 'Ledger entry not found.')
    const source = String(row.source)
    if (source !== 'ad_revenue' && source !== 'house_ad' && source !== 'marketplace_sale') {
      throw new PayoutError(400, 'not_reversible', 'Only earning entries can be refunded or disputed.')
    }
    if (row.status === 'reversed') {
      throw new PayoutError(409, 'already_reversed', 'This ledger entry has already been reversed.')
    }

    const netCents = Number(row.net_cents)
    const origReceipt = String(row.receipt_number)
    const cleanReason = reason.trim().slice(0, 240) || (kind === 'refund' ? 'Buyer refund' : 'Payment dispute')

    await tx
      .update(creatorLedgerEntries)
      .set({ status: 'reversed' })
      .where(eq(creatorLedgerEntries.id, entryId))

    const [reversal] = await tx
      .insert(creatorLedgerEntries)
      .values({
        userId: String(row.user_id),
        source: kind,
        referenceType: 'ledger_reversal',
        referenceId: entryId,
        grossCents: -Number(row.gross_cents),
        platformFeeBps: Number(row.platform_fee_bps),
        platformFeeCents: -Number(row.platform_fee_cents),
        netCents: -netCents,
        currency: String(row.currency || 'usd'),
        status: 'available',
        availableAt: now,
        receiptNumber: generateReceiptNumber(now),
        description: `${kind === 'refund' ? 'Refund' : 'Dispute'} for ${origReceipt}: ${cleanReason}`,
        metadata: { reversedEntryId: entryId, origReceipt, reason: cleanReason, adminUserId },
        createdAt: now,
      })
      .returning()

    return reversal
  })
}

/** Admin overview: recent payout requests, connected accounts, and ledger transactions. */
export async function getAdminPayoutsOverview() {
  const [payoutRows, accountRows, ledgerRows] = await Promise.all([
    db.select().from(creatorPayouts).orderBy(desc(creatorPayouts.requestedAt)).limit(50),
    db.select().from(creatorPayoutAccounts).orderBy(desc(creatorPayoutAccounts.updatedAt)).limit(50),
    db.select().from(creatorLedgerEntries).orderBy(desc(creatorLedgerEntries.createdAt)).limit(50),
  ])

  const userIds = [
    ...new Set([
      ...payoutRows.map((p) => p.userId),
      ...accountRows.map((a) => a.userId),
      ...ledgerRows.map((l) => l.userId),
    ]),
  ]
  const userRows = userIds.length
    ? await db
        .select({ id: users.id, displayName: users.displayName, email: users.email })
        .from(users)
        .where(inArray(users.id, userIds))
    : []
  const userMap = new Map(userRows.map((u) => [u.id, u]))

  const label = (uid: string) => {
    const u = userMap.get(uid)
    return {
      userId: uid,
      displayName: u?.displayName || u?.email || uid.slice(0, 8),
      email: u?.email ?? null,
    }
  }

  return {
    config: {
      connectConfigured: Boolean(config.stripeSecretKey),
      platformFeeBps: getPlatformFeeBps(),
      creatorSharePct: Math.round((10_000 - getPlatformFeeBps()) / 100),
      minPayoutCents: getMinPayoutCents(),
    },
    payouts: payoutRows.map((p) => ({
      id: p.id,
      ...label(p.userId),
      amountCents: p.amountCents,
      currency: p.currency,
      status: p.status,
      stripeTransferId: p.stripeTransferId,
      failureReason: p.failureReason,
      receiptNumber: p.receiptNumber,
      requestedAt: p.requestedAt.toISOString(),
      processedAt: p.processedAt?.toISOString() ?? null,
      completedAt: p.completedAt?.toISOString() ?? null,
    })),
    accounts: accountRows.map((a) => ({
      id: a.id,
      ...label(a.userId),
      connected: Boolean(a.stripeAccountId),
      country: a.country,
      currency: a.currency,
      onboardingStatus: a.onboardingStatus,
      payoutsEnabled: a.payoutsEnabled,
      taxFormStatus: a.taxFormStatus,
      payoutHold: a.payoutHold,
      payoutHoldReason: a.payoutHoldReason,
      updatedAt: a.updatedAt.toISOString(),
    })),
    ledger: ledgerRows.map((e) => ({
      id: e.id,
      ...label(e.userId),
      source: e.source,
      grossCents: e.grossCents,
      platformFeeCents: e.platformFeeCents,
      netCents: e.netCents,
      currency: e.currency,
      status: e.status,
      receiptNumber: e.receiptNumber,
      description: e.description,
      createdAt: e.createdAt.toISOString(),
    })),
  }
}
