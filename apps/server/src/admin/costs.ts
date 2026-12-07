import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, sql } from 'drizzle-orm'
import { JsonRpcProvider, Wallet, formatEther } from 'ethers'
import { db } from '../db/connection.js'
import {
  adminCostEntries,
  assistantUsage,
  beatPayments,
  hyperfyWorlds,
  mediaAssets,
  splitContractPayments,
  streamingSessions,
  studioPayments,
  studioTrialSpendDays,
  studioUsageDays,
  subscriptions,
  users,
  type AdminCostCadence,
  type AdminCostCategory,
} from '../db/schema.js'
import { config } from '../config.js'
import { getStripe, planPrices, type PaidTier } from '../integrations/stripe.js'

export const ADMIN_COST_CATEGORIES: readonly AdminCostCategory[] = [
  'infrastructure',
  'ai',
  'storage_email',
  'blockchain',
  'domains_licenses',
  'payment_fees',
  'contractors',
  'marketing',
  'other',
] as const

export const ADMIN_COST_CATEGORY_LABELS: Record<AdminCostCategory, string> = {
  infrastructure: 'Infrastructure & Hosting',
  ai: 'AI & LLM Usage',
  storage_email: 'Storage, CDN & Email',
  blockchain: 'Blockchain & RPC Gas',
  domains_licenses: 'Domains & Licenses',
  payment_fees: 'Payment Processing Fees',
  contractors: 'Contractors & Creators',
  marketing: 'Marketing & Events',
  other: 'Other Operating Costs',
}

export const ADMIN_COST_CADENCES: readonly AdminCostCadence[] = ['monthly', 'annual', 'one_time'] as const

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SINGLE_LINE_CTRL = /[\x00-\x1f\x7f]/g
const MULTILINE_CTRL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g

/** Standard monthly subscription prices (USD cents) used for active MRR estimates. */
const SUBSCRIPTION_MRR_CENTS: Record<string, number> = {
  free: 0,
  creator: 1900,
  pro: 4900,
  studio: 14900,
  enterprise: 49900,
}

/** Cloudflare R2 standard storage pricing: 10 GB free/mo, then $0.015 per GB-month. */
const R2_FREE_GB = 10
const R2_CENTS_PER_GB = 1.5

export class AdminCostError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export function currentUtcMonth(now = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
}

export function parseMonthParam(raw: unknown, now = new Date()): string {
  if (raw === undefined || raw === null || raw === '') return currentUtcMonth(now)
  if (typeof raw !== 'string' || !MONTH_RE.test(raw.trim())) {
    throw new AdminCostError(400, 'invalid_month', 'Month must be in YYYY-MM format (e.g. 2026-12).')
  }
  return raw.trim()
}

export function shiftMonth(month: string, deltaMonths: number): string {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + deltaMonths, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

export function monthBounds(month: string): { start: Date; end: Date; startDay: string; endDay: string } {
  const [y, m] = month.split('-').map(Number)
  const start = new Date(Date.UTC(y, m - 1, 1, 0, 0, 0, 0))
  const end = new Date(Date.UTC(y, m, 1, 0, 0, 0, 0))
  const lastDay = new Date(Date.UTC(y, m, 0))
  const startDay = `${month}-01`
  const endDay = `${month}-${String(lastDay.getUTCDate()).padStart(2, '0')}`
  return { start, end, startDay, endDay }
}

/** Computes how many USD cents a manual/vendor ledger entry contributes to a given YYYY-MM month. */
export function entryMonthlyCentsForMonth(
  entry: Pick<typeof adminCostEntries.$inferSelect, 'active' | 'cadence' | 'amountCents' | 'startMonth' | 'endMonth'>,
  month: string,
): number {
  if (!entry.active) return 0
  if (entry.cadence === 'one_time') {
    return entry.startMonth === month ? entry.amountCents : 0
  }
  if (month < entry.startMonth) return 0
  if (entry.endMonth && month > entry.endMonth) return 0
  if (entry.cadence === 'annual') {
    return Math.round(entry.amountCents / 12)
  }
  return entry.amountCents
}

function estimateStripeCardFeeCents(amountCents: number): number {
  if (amountCents <= 0) return 0
  return Math.round(amountCents * 0.029) + 30
}

function parseStrictCents(raw: unknown): number {
  let num: number
  if (typeof raw === 'number') {
    num = raw
  } else if (typeof raw === 'string' && raw.trim() !== '') {
    num = Number(raw.trim())
  } else {
    throw new AdminCostError(400, 'invalid_amount', 'Amount must be a non-negative dollar amount.')
  }
  if (!Number.isFinite(num) || num < 0 || num > 1_000_000) {
    throw new AdminCostError(400, 'invalid_amount', 'Amount must be between $0 and $1,000,000.')
  }
  return Math.round(num * 100)
}

export interface AdminCostEntryView {
  id: string
  name: string
  vendor: string
  category: AdminCostCategory
  cadence: AdminCostCadence
  amountCents: number
  monthlyCentsForSelectedMonth: number
  appliesToSelectedMonth: boolean
  startMonth: string
  endMonth: string | null
  notes: string
  active: boolean
  createdAt: string
  updatedAt: string
}

export interface LiveVendorSignals {
  stripe: {
    configured: boolean
    grossCents: number | null
    feesCents: number | null
    refundsCents: number | null
    netCents: number | null
    transactionCount: number | null
    error?: string
  }
  railway: {
    configured: boolean
    estimatedMonthlyCents: number | null
    projectName: string | null
    error?: string
  }
  relayerWallets: Array<{
    chain: 'polygon' | 'base'
    symbol: string
    address: string | null
    balanceFormatted: string | null
    lowBalance: boolean
    error?: string
  }>
}

export interface MonthlyBucketSummary {
  month: string
  studioPaidAiCents: number
  studioTrialAiCents: number
  assistantAiCents: number
  variableAiCents: number
  vendorLedgerCents: number
  paymentFeesCents: number
  r2EstimatedCents: number
  totalCostCents: number
  studioRevenueCents: number
  beatRevenueCents: number
  contractsRevenueCents: number
  subscriptionMrrCents: number
  totalRevenueCents: number
  netCents: number
}

export interface TopAiUserSpend {
  userId: string
  displayName: string
  email: string | null
  role: string
  tier: string
  paidViaStripe: boolean
  studioAiCents: number
  studioPrompts: number
  assistantAiCents: number
  assistantMessages: number
  assistantTokensIn: number
  assistantTokensOut: number
  totalAiCents: number
  studioRevenueCents: number
  netCents: number
}

export interface AdminMonthlyCostsReport {
  month: string
  generatedAt: string
  summary: MonthlyBucketSummary & {
    studioPrompts: number
    assistantMessages: number
    assistantTokensIn: number
    assistantTokensOut: number
    activePaidSubscriptions: number
    subscriptionsByTier: Record<string, number>
  }
  unitEconomics: {
    studioMarginCents: number
    assistantVsMrrCents: number
  }
  footprint: {
    r2StorageBytes: number
    r2StorageGb: number
    r2EstimatedMonthlyCents: number
    runningHyperfyWorlds: number
    streamingSessionsCount: number
    streamingHours: number
  }
  categories: Array<{
    category: AdminCostCategory
    label: string
    autoCents: number
    ledgerCents: number
    totalCents: number
  }>
  autoLineItems: Array<{
    id: string
    name: string
    vendor: string
    category: AdminCostCategory
    amountCents: number
    detail: string
  }>
  topAiUsers: TopAiUserSpend[]
  entries: AdminCostEntryView[]
  trend: MonthlyBucketSummary[]
  live: LiveVendorSignals | null
}

async function fetchTopAiUsers(month: string, limit = 25): Promise<TopAiUserSpend[]> {
  const { start, end, startDay, endDay } = monthBounds(month)
  const startIso = start.toISOString()
  const endIso = end.toISOString()

  const [studioRows, assistantRows] = await Promise.all([
    db
      .select({
        userId: studioUsageDays.userId,
        costUsd: sql<number>`coalesce(sum(${studioUsageDays.costUsd}), 0)::double precision`,
        prompts: sql<number>`coalesce(sum(${studioUsageDays.prompts}), 0)::int`,
      })
      .from(studioUsageDays)
      .where(and(gte(studioUsageDays.day, startDay), lte(studioUsageDays.day, endDay)))
      .groupBy(studioUsageDays.userId),
    db
      .select({
        userId: assistantUsage.userId,
        costUsd: sql<number>`coalesce(sum(${assistantUsage.costUsd}), 0)::double precision`,
        messages: sql<number>`coalesce(sum(${assistantUsage.messages}), 0)::int`,
        tokensIn: sql<number>`coalesce(sum(${assistantUsage.tokensIn}), 0)::bigint`,
        tokensOut: sql<number>`coalesce(sum(${assistantUsage.tokensOut}), 0)::bigint`,
      })
      .from(assistantUsage)
      .where(and(gte(assistantUsage.day, startDay), lte(assistantUsage.day, endDay)))
      .groupBy(assistantUsage.userId),
  ])

  const merged = new Map<
    string,
    {
      studioAiCents: number
      studioPrompts: number
      assistantAiCents: number
      assistantMessages: number
      assistantTokensIn: number
      assistantTokensOut: number
    }
  >()

  for (const r of studioRows) {
    const cur = merged.get(r.userId) ?? {
      studioAiCents: 0,
      studioPrompts: 0,
      assistantAiCents: 0,
      assistantMessages: 0,
      assistantTokensIn: 0,
      assistantTokensOut: 0,
    }
    cur.studioAiCents = Math.round(Number(r.costUsd ?? 0) * 100)
    cur.studioPrompts = Number(r.prompts ?? 0)
    merged.set(r.userId, cur)
  }

  for (const r of assistantRows) {
    const cur = merged.get(r.userId) ?? {
      studioAiCents: 0,
      studioPrompts: 0,
      assistantAiCents: 0,
      assistantMessages: 0,
      assistantTokensIn: 0,
      assistantTokensOut: 0,
    }
    cur.assistantAiCents = Math.round(Number(r.costUsd ?? 0) * 100)
    cur.assistantMessages = Number(r.messages ?? 0)
    cur.assistantTokensIn = Number(r.tokensIn ?? 0)
    cur.assistantTokensOut = Number(r.tokensOut ?? 0)
    merged.set(r.userId, cur)
  }

  const ranked = [...merged.entries()]
    .map(([userId, v]) => ({ userId, ...v, totalAiCents: v.studioAiCents + v.assistantAiCents }))
    .filter((u) => u.totalAiCents > 0 || u.studioPrompts > 0 || u.assistantMessages > 0)
    .sort((a, b) => b.totalAiCents - a.totalAiCents || b.studioPrompts + b.assistantMessages - (a.studioPrompts + a.assistantMessages))
    .slice(0, limit)

  if (ranked.length === 0) return []

  const userIds = ranked.map((r) => r.userId)
  const [userRows, subRows, payRows] = await Promise.all([
    db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        role: users.role,
      })
      .from(users)
      .where(inArray(users.id, userIds)),
    db
      .select({
        userId: subscriptions.userId,
        tier: subscriptions.tier,
        stripeSubscriptionId: subscriptions.stripeSubscriptionId,
      })
      .from(subscriptions)
      .where(and(inArray(subscriptions.userId, userIds), eq(subscriptions.status, 'active'))),
    db
      .select({
        userId: studioPayments.userId,
        amountCents: studioPayments.amountCents,
        refundedCents: studioPayments.refundedCents,
        method: studioPayments.method,
      })
      .from(studioPayments)
      .where(
        and(
          inArray(studioPayments.userId, userIds),
          eq(studioPayments.status, 'paid'),
          sql`coalesce(${studioPayments.paidAt}, ${studioPayments.createdAt}) >= ${startIso}::timestamptz`,
          sql`coalesce(${studioPayments.paidAt}, ${studioPayments.createdAt}) < ${endIso}::timestamptz`,
        ),
      ),
  ])

  const userById = new Map(userRows.map((u) => [u.id, u]))
  const subByUser = new Map<string, { tier: string; paidViaStripe: boolean }>()
  for (const s of subRows) {
    const existing = subByUser.get(s.userId)
    const paid = Boolean(s.stripeSubscriptionId)
    if (!existing || paid) {
      subByUser.set(s.userId, { tier: s.tier, paidViaStripe: paid })
    }
  }
  const revByUser = new Map<string, number>()
  for (const p of payRows) {
    if (!p.userId || p.method === 'credit') continue
    const net = Math.max(0, Number(p.amountCents) - Number(p.refundedCents ?? 0))
    revByUser.set(p.userId, (revByUser.get(p.userId) ?? 0) + net)
  }

  return ranked.map((r) => {
    const u = userById.get(r.userId)
    const sub = subByUser.get(r.userId)
    const studioRevenueCents = revByUser.get(r.userId) ?? 0
    return {
      userId: r.userId,
      displayName: u?.displayName || u?.email || 'Deleted user',
      email: u?.email ?? null,
      role: u?.role ?? 'creator',
      tier: sub?.tier ?? 'free',
      paidViaStripe: sub?.paidViaStripe ?? false,
      studioAiCents: r.studioAiCents,
      studioPrompts: r.studioPrompts,
      assistantAiCents: r.assistantAiCents,
      assistantMessages: r.assistantMessages,
      assistantTokensIn: r.assistantTokensIn,
      assistantTokensOut: r.assistantTokensOut,
      totalAiCents: r.totalAiCents,
      studioRevenueCents,
      netCents: studioRevenueCents - r.totalAiCents,
    }
  })
}

async function computeMonthAggregates(
  month: string,
  allEntries: Array<typeof adminCostEntries.$inferSelect>,
  r2EstimatedCents: number,
  subscriptionMrrCents: number,
): Promise<{
  bucket: MonthlyBucketSummary
  studioPrompts: number
  assistantMessages: number
  assistantTokensIn: number
  assistantTokensOut: number
  streamingSessionsCount: number
  streamingSeconds: number
}> {
  const { start, end, startDay, endDay } = monthBounds(month)
  const startIso = start.toISOString()
  const endIso = end.toISOString()

  const [
    studioPaidRow,
    studioTrialRow,
    assistantRow,
    studioRevRows,
    beatRevRows,
    contractRevRows,
    streamRow,
  ] = await Promise.all([
    db
      .select({
        costUsd: sql<number>`coalesce(sum(${studioUsageDays.costUsd}), 0)::double precision`,
        prompts: sql<number>`coalesce(sum(${studioUsageDays.prompts}), 0)::int`,
      })
      .from(studioUsageDays)
      .where(and(gte(studioUsageDays.day, startDay), lte(studioUsageDays.day, endDay))),
    db
      .select({
        costUsd: sql<number>`coalesce(sum(${studioTrialSpendDays.costUsd}), 0)::double precision`,
      })
      .from(studioTrialSpendDays)
      .where(and(gte(studioTrialSpendDays.day, startDay), lte(studioTrialSpendDays.day, endDay))),
    db
      .select({
        costUsd: sql<number>`coalesce(sum(${assistantUsage.costUsd}), 0)::double precision`,
        messages: sql<number>`coalesce(sum(${assistantUsage.messages}), 0)::int`,
        tokensIn: sql<number>`coalesce(sum(${assistantUsage.tokensIn}), 0)::bigint`,
        tokensOut: sql<number>`coalesce(sum(${assistantUsage.tokensOut}), 0)::bigint`,
      })
      .from(assistantUsage)
      .where(and(gte(assistantUsage.day, startDay), lte(assistantUsage.day, endDay))),
    db
      .select({
        amountCents: studioPayments.amountCents,
        refundedCents: studioPayments.refundedCents,
        method: studioPayments.method,
      })
      .from(studioPayments)
      .where(
        and(
          eq(studioPayments.status, 'paid'),
          sql`coalesce(${studioPayments.paidAt}, ${studioPayments.createdAt}) >= ${startIso}::timestamptz`,
          sql`coalesce(${studioPayments.paidAt}, ${studioPayments.createdAt}) < ${endIso}::timestamptz`,
        ),
      ),
    db
      .select({
        amountCents: beatPayments.amountCents,
        method: beatPayments.method,
      })
      .from(beatPayments)
      .where(
        and(
          eq(beatPayments.status, 'paid'),
          sql`coalesce(${beatPayments.paidAt}, ${beatPayments.createdAt}) >= ${startIso}::timestamptz`,
          sql`coalesce(${beatPayments.paidAt}, ${beatPayments.createdAt}) < ${endIso}::timestamptz`,
        ),
      ),
    db
      .select({
        amountCents: splitContractPayments.amountCents,
        method: splitContractPayments.method,
      })
      .from(splitContractPayments)
      .where(
        and(
          eq(splitContractPayments.status, 'paid'),
          sql`coalesce(${splitContractPayments.paidAt}, ${splitContractPayments.createdAt}) >= ${startIso}::timestamptz`,
          sql`coalesce(${splitContractPayments.paidAt}, ${splitContractPayments.createdAt}) < ${endIso}::timestamptz`,
        ),
      ),
    db
      .select({
        cnt: sql<number>`count(*)::int`,
        secs: sql<number>`coalesce(sum(coalesce(${streamingSessions.durationSeconds}, 0)), 0)::int`,
      })
      .from(streamingSessions)
      .where(and(gte(streamingSessions.startedAt, start), lt(streamingSessions.startedAt, end))),
  ])

  const studioPaidAiCents = Math.round(Number(studioPaidRow[0]?.costUsd ?? 0) * 100)
  const studioTrialAiCents = Math.round(Number(studioTrialRow[0]?.costUsd ?? 0) * 100)
  const assistantAiCents = Math.round(Number(assistantRow[0]?.costUsd ?? 0) * 100)
  const variableAiCents = studioPaidAiCents + studioTrialAiCents + assistantAiCents

  let studioRevenueCents = 0
  let paymentFeesCents = 0
  for (const r of studioRevRows) {
    if (r.method === 'credit') continue
    const net = Math.max(0, Number(r.amountCents) - Number(r.refundedCents ?? 0))
    studioRevenueCents += net
    if (r.method === 'card' && r.amountCents > 0) paymentFeesCents += estimateStripeCardFeeCents(r.amountCents)
  }

  let beatRevenueCents = 0
  for (const r of beatRevRows) {
    if (r.method !== 'card') continue
    beatRevenueCents += Number(r.amountCents)
    if (r.amountCents > 0) paymentFeesCents += estimateStripeCardFeeCents(r.amountCents)
  }

  let contractsRevenueCents = 0
  for (const r of contractRevRows) {
    if (r.method !== 'card') continue
    contractsRevenueCents += Number(r.amountCents)
    if (r.amountCents > 0) paymentFeesCents += estimateStripeCardFeeCents(r.amountCents)
  }

  let vendorLedgerCents = 0
  for (const e of allEntries) {
    vendorLedgerCents += entryMonthlyCentsForMonth(e, month)
  }

  const totalCostCents = variableAiCents + vendorLedgerCents + paymentFeesCents + r2EstimatedCents
  const totalRevenueCents = studioRevenueCents + beatRevenueCents + contractsRevenueCents + subscriptionMrrCents
  const netCents = totalRevenueCents - totalCostCents

  return {
    bucket: {
      month,
      studioPaidAiCents,
      studioTrialAiCents,
      assistantAiCents,
      variableAiCents,
      vendorLedgerCents,
      paymentFeesCents,
      r2EstimatedCents,
      totalCostCents,
      studioRevenueCents,
      beatRevenueCents,
      contractsRevenueCents,
      subscriptionMrrCents,
      totalRevenueCents,
      netCents,
    },
    studioPrompts: Number(studioPaidRow[0]?.prompts ?? 0),
    assistantMessages: Number(assistantRow[0]?.messages ?? 0),
    assistantTokensIn: Number(assistantRow[0]?.tokensIn ?? 0),
    assistantTokensOut: Number(assistantRow[0]?.tokensOut ?? 0),
    streamingSessionsCount: Number(streamRow[0]?.cnt ?? 0),
    streamingSeconds: Number(streamRow[0]?.secs ?? 0),
  }
}

async function fetchLiveVendorSignals(month: string): Promise<LiveVendorSignals> {
  const { start, end } = monthBounds(month)
  const startUnix = Math.floor(start.getTime() / 1000)
  const endUnix = Math.floor(end.getTime() / 1000)

  // 1. Live Stripe balance transactions for the month (if STRIPE_SECRET_KEY configured)
  const stripePromise: Promise<LiveVendorSignals['stripe']> = (async () => {
    const stripe = await getStripe()
    if (!stripe) {
      return { configured: false, grossCents: null, feesCents: null, refundsCents: null, netCents: null, transactionCount: null }
    }
    try {
      let grossCents = 0
      let feesCents = 0
      let refundsCents = 0
      let transactionCount = 0
      let startingAfter: string | undefined
      for (let page = 0; page < 5; page++) {
        const list = await stripe.balanceTransactions.list({
          created: { gte: startUnix, lt: endUnix },
          limit: 100,
          ...(startingAfter ? { starting_after: startingAfter } : {}),
        })
        for (const tx of list.data) {
          if (tx.type === 'charge' || tx.type === 'payment') {
            grossCents += tx.amount
            feesCents += tx.fee
            transactionCount++
          } else if (tx.type === 'refund' || tx.type === 'payment_refund') {
            refundsCents += Math.abs(tx.amount)
            feesCents += tx.fee
          }
        }
        if (!list.has_more || list.data.length === 0) break
        startingAfter = list.data[list.data.length - 1].id
      }
      return {
        configured: true,
        grossCents,
        feesCents,
        refundsCents,
        netCents: grossCents - refundsCents - feesCents,
        transactionCount,
      }
    } catch (err) {
      return {
        configured: true,
        grossCents: null,
        feesCents: null,
        refundsCents: null,
        netCents: null,
        transactionCount: null,
        error: err instanceof Error ? err.message : 'Stripe sync failed',
      }
    }
  })()

  // 2. Live Railway estimated monthly usage (if RAILWAY_API_TOKEN is set)
  const railwayPromise: Promise<LiveVendorSignals['railway']> = (async () => {
    const token = process.env.RAILWAY_API_TOKEN?.trim()
    const projectId = process.env.RAILWAY_PROJECT_ID?.trim()
    if (!token || !projectId) {
      return { configured: false, estimatedMonthlyCents: null, projectName: null }
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 4_000)
    try {
      const res = await fetch('https://backboard.railway.com/graphql/v2', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          query: `query($projectId: String!) {
            project(id: $projectId) {
              name
              workspace {
                plan
                customer {
                  currentUsage
                }
              }
            }
            estimatedUsage(projectId: $projectId, measurements: [CPU_USAGE, MEMORY_USAGE_GB, NETWORK_TX_GB, DISK_USAGE_GB]) {
              measurement
              estimatedValue
            }
          }`,
          variables: { projectId },
        }),
      })
      if (!res.ok) {
        return { configured: true, estimatedMonthlyCents: null, projectName: null, error: `HTTP ${res.status}` }
      }
      const json = (await res.json()) as {
        data?: {
          project?: {
            name?: string
            workspace?: {
              plan?: string
              customer?: { currentUsage?: number | null } | null
            } | null
          }
          estimatedUsage?: Array<{ measurement?: string; estimatedValue?: number }>
        }
        errors?: Array<{ message?: string }>
      }
      if (json.errors?.length) {
        return { configured: true, estimatedMonthlyCents: null, projectName: null, error: json.errors[0].message ?? 'GraphQL error' }
      }
      // Prefer Railway's direct USD currentUsage figure; fall back to unit-converted estimatedUsage
      // (estimatedUsage returns raw resource units like vCPU-minutes & GB-minutes, NOT USD!)
      const directUsd = json.data?.project?.workspace?.customer?.currentUsage
      let totalUsd: number
      if (typeof directUsd === 'number' && Number.isFinite(directUsd) && directUsd >= 0) {
        totalUsd = directUsd
      } else {
        // Railway published usage rates (per vCPU-min, GB-min RAM, GB egress, GB-min disk)
        const UNIT_USD: Record<string, number> = {
          CPU_USAGE: 0.000463,
          MEMORY_USAGE_GB: 0.000231,
          NETWORK_TX_GB: 0.05,
          DISK_USAGE_GB: 0.00000347,
        }
        totalUsd = (json.data?.estimatedUsage ?? []).reduce((sum, u) => {
          const rate = UNIT_USD[u.measurement ?? ''] ?? 0
          return sum + (Number(u.estimatedValue) || 0) * rate
        }, 0)
      }
      return {
        configured: true,
        estimatedMonthlyCents: Math.round(totalUsd * 100),
        projectName: json.data?.project?.name ?? null,
      }
    } catch (err) {
      return {
        configured: true,
        estimatedMonthlyCents: null,
        projectName: null,
        error: err instanceof Error ? err.message : 'Railway API unreachable',
      }
    } finally {
      clearTimeout(timer)
    }
  })()

  // 3. Relayer wallet native balances on Polygon & Base
  const walletsPromise: Promise<LiveVendorSignals['relayerWallets']> = (async () => {
    const key = config.beats.minterKey || config.contracts.deployerKey
    let addr: string | null = null
    if (key) {
      try {
        addr = new Wallet(key).address
      } catch {
        addr = null
      }
    }
    const chains: Array<{ chain: 'polygon' | 'base'; symbol: string; rpc: string; chainId: number; lowEth: number }> = [
      { chain: 'polygon', symbol: 'POL', rpc: config.contracts.rpc.polygon, chainId: 137, lowEth: 10 },
      { chain: 'base', symbol: 'ETH', rpc: config.contracts.rpc.base, chainId: 8453, lowEth: 0.005 },
    ]
    return Promise.all(
      chains.map(async (c) => {
        if (!addr || !c.rpc) {
          return { chain: c.chain, symbol: c.symbol, address: addr, balanceFormatted: null, lowBalance: false }
        }
        try {
          const provider = new JsonRpcProvider(c.rpc, { name: c.chain, chainId: c.chainId }, { staticNetwork: true })
          const bal = await Promise.race([
            provider.getBalance(addr),
            new Promise<never>((_, rej) => setTimeout(() => rej(new Error('RPC timeout')), 4_000)),
          ])
          const ethNum = Number(formatEther(bal))
          return {
            chain: c.chain,
            symbol: c.symbol,
            address: addr,
            balanceFormatted: `${ethNum.toFixed(4)} ${c.symbol}`,
            lowBalance: Number.isFinite(ethNum) && ethNum < c.lowEth,
          }
        } catch (err) {
          return {
            chain: c.chain,
            symbol: c.symbol,
            address: addr,
            balanceFormatted: null,
            lowBalance: false,
            error: err instanceof Error ? err.message : 'RPC error',
          }
        }
      }),
    )
  })()

  const [stripe, railway, relayerWallets] = await Promise.all([stripePromise, railwayPromise, walletsPromise])
  return { stripe, railway, relayerWallets }
}

export async function getAdminMonthlyCostsReport(
  rawMonth?: unknown,
  opts: { includeLive?: boolean; now?: Date } = {},
): Promise<AdminMonthlyCostsReport> {
  const now = opts.now ?? new Date()
  const month = parseMonthParam(rawMonth, now)

  const [allEntries, storageRow, subRows, worldsRow, livePlanPrices] = await Promise.all([
    db.select().from(adminCostEntries).orderBy(desc(adminCostEntries.active), adminCostEntries.category, adminCostEntries.name),
    db
      .select({ totalBytes: sql<number>`coalesce(sum(${mediaAssets.sizeBytes}), 0)::bigint` })
      .from(mediaAssets),
    // Count only real Stripe-billed, non-admin subscriptions toward MRR (exclude admins and complimentary/manual grants)
    db
      .select({ tier: subscriptions.tier, cnt: sql<number>`count(*)::int` })
      .from(subscriptions)
      .innerJoin(users, eq(users.id, subscriptions.userId))
      .where(
        and(
          eq(subscriptions.status, 'active'),
          ne(users.role, 'admin'),
          isNotNull(subscriptions.stripeSubscriptionId),
        ),
      )
      .groupBy(subscriptions.tier),
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(hyperfyWorlds)
      .where(and(eq(hyperfyWorlds.status, 'running'), isNull(hyperfyWorlds.purgedAt))),
    !process.env.VITEST && process.env.NODE_ENV !== 'test'
      ? planPrices().catch(() => null)
      : Promise.resolve(null),
  ])

  const r2StorageBytes = Number(storageRow[0]?.totalBytes ?? 0)
  const r2StorageGb = Math.round((r2StorageBytes / (1024 * 1024 * 1024)) * 100) / 100
  const billableGb = Math.max(0, r2StorageGb - R2_FREE_GB)
  const r2EstimatedCents = Math.round(billableGb * R2_CENTS_PER_GB)

  const subscriptionsByTier: Record<string, number> = {}
  let activePaidSubscriptions = 0
  let subscriptionMrrCents = 0
  for (const r of subRows) {
    const cnt = Number(r.cnt)
    const livePrice = livePlanPrices ? livePlanPrices[r.tier as PaidTier] : null
    const price =
      livePrice && livePrice.amountCents > 0
        ? livePrice.interval === 'year'
          ? Math.round(livePrice.amountCents / 12)
          : livePrice.amountCents
        : (SUBSCRIPTION_MRR_CENTS[r.tier] ?? 0)
    if (price > 0) {
      subscriptionsByTier[r.tier] = cnt
      activePaidSubscriptions += cnt
      subscriptionMrrCents += cnt * price
    }
  }

  // Trailing 6 months ending at selected month
  const months = [-5, -4, -3, -2, -1, 0].map((d) => shiftMonth(month, d))
  const currentMonth = currentUtcMonth(now)
  const monthResults = await Promise.all(
    months.map((m) =>
      computeMonthAggregates(
        m,
        allEntries,
        m === currentMonth ? r2EstimatedCents : 0,
        m === currentMonth ? subscriptionMrrCents : 0,
      ),
    ),
  )

  const selected = monthResults[monthResults.length - 1]
  const trend = monthResults.map((r) => r.bucket)

  const autoLineItems: AdminMonthlyCostsReport['autoLineItems'] = [
    {
      id: 'auto:studio_ai_paid',
      name: 'Design Studio AI (Account Prompts)',
      vendor: 'Anthropic / OpenAI / xAI',
      category: 'ai',
      amountCents: selected.bucket.studioPaidAiCents,
      detail: `${selected.studioPrompts.toLocaleString()} prompts metered`,
    },
    {
      id: 'auto:studio_ai_trial',
      name: 'Design Studio AI (Guest Trials)',
      vendor: 'Anthropic / OpenAI / xAI',
      category: 'ai',
      amountCents: selected.bucket.studioTrialAiCents,
      detail: 'Free signed-out trial spend',
    },
    {
      id: 'auto:assistant_ai',
      name: 'Virvi Assistant AI',
      vendor: 'Anthropic',
      category: 'ai',
      amountCents: selected.bucket.assistantAiCents,
      detail: `${selected.assistantMessages.toLocaleString()} messages (${selected.assistantTokensIn.toLocaleString()} in / ${selected.assistantTokensOut.toLocaleString()} out tokens)`,
    },
    {
      id: 'auto:stripe_fees',
      name: 'Estimated Stripe Card Processing Fees',
      vendor: 'Stripe',
      category: 'payment_fees',
      amountCents: selected.bucket.paymentFeesCents,
      detail: '2.9% + $0.30 across paid card checkouts',
    },
    {
      id: 'auto:r2_storage',
      name: 'Cloudflare R2 Storage (Estimated)',
      vendor: 'Cloudflare R2',
      category: 'storage_email',
      amountCents: selected.bucket.r2EstimatedCents,
      detail: `${r2StorageGb.toFixed(2)} GB stored (first ${R2_FREE_GB} GB free)`,
    },
  ]

  const catTotals = new Map<AdminCostCategory, { autoCents: number; ledgerCents: number }>()
  for (const c of ADMIN_COST_CATEGORIES) catTotals.set(c, { autoCents: 0, ledgerCents: 0 })
  for (const item of autoLineItems) {
    catTotals.get(item.category)!.autoCents += item.amountCents
  }

  const entriesView: AdminCostEntryView[] = allEntries.map((e) => {
    const monthlyCents = entryMonthlyCentsForMonth(e, month)
    if (monthlyCents > 0) {
      catTotals.get(e.category)!.ledgerCents += monthlyCents
    }
    return {
      id: e.id,
      name: e.name,
      vendor: e.vendor,
      category: e.category,
      cadence: e.cadence,
      amountCents: e.amountCents,
      monthlyCentsForSelectedMonth: monthlyCents,
      appliesToSelectedMonth: monthlyCents > 0,
      startMonth: e.startMonth,
      endMonth: e.endMonth,
      notes: e.notes,
      active: e.active,
      createdAt: e.createdAt.toISOString(),
      updatedAt: e.updatedAt.toISOString(),
    }
  })

  const categories = ADMIN_COST_CATEGORIES.map((category) => {
    const t = catTotals.get(category)!
    return {
      category,
      label: ADMIN_COST_CATEGORY_LABELS[category],
      autoCents: t.autoCents,
      ledgerCents: t.ledgerCents,
      totalCents: t.autoCents + t.ledgerCents,
    }
  })

  const [topAiUsers, live] = await Promise.all([
    fetchTopAiUsers(month, 25),
    opts.includeLive && !process.env.VITEST && process.env.NODE_ENV !== 'test'
      ? fetchLiveVendorSignals(month)
      : Promise.resolve(null),
  ])

  return {
    month,
    generatedAt: now.toISOString(),
    summary: {
      ...selected.bucket,
      studioPrompts: selected.studioPrompts,
      assistantMessages: selected.assistantMessages,
      assistantTokensIn: selected.assistantTokensIn,
      assistantTokensOut: selected.assistantTokensOut,
      activePaidSubscriptions,
      subscriptionsByTier,
    },
    unitEconomics: {
      studioMarginCents: selected.bucket.studioRevenueCents - (selected.bucket.studioPaidAiCents + selected.bucket.studioTrialAiCents),
      assistantVsMrrCents: selected.bucket.subscriptionMrrCents - selected.bucket.assistantAiCents,
    },
    footprint: {
      r2StorageBytes,
      r2StorageGb,
      r2EstimatedMonthlyCents: r2EstimatedCents,
      runningHyperfyWorlds: Number(worldsRow[0]?.cnt ?? 0),
      streamingSessionsCount: selected.streamingSessionsCount,
      streamingHours: Math.round((selected.streamingSeconds / 3600) * 100) / 100,
    },
    categories,
    autoLineItems,
    topAiUsers,
    entries: entriesView,
    trend,
    live,
  }
}

export interface UpsertAdminCostEntryInput {
  name?: unknown
  vendor?: unknown
  category?: unknown
  cadence?: unknown
  amountUsd?: unknown
  startMonth?: unknown
  endMonth?: unknown
  notes?: unknown
  active?: unknown
}

export async function createAdminCostEntry(
  adminUserId: string,
  input: UpsertAdminCostEntryInput,
): Promise<AdminCostEntryView> {
  const name = typeof input.name === 'string' ? input.name.replace(SINGLE_LINE_CTRL, '').trim() : ''
  if (name.length < 2 || name.length > 120) {
    throw new AdminCostError(400, 'invalid_name', 'Cost name must be between 2 and 120 characters.')
  }
  const vendor = typeof input.vendor === 'string' ? input.vendor.replace(SINGLE_LINE_CTRL, '').trim().slice(0, 80) : ''
  const category = (input.category ?? 'infrastructure') as AdminCostCategory
  if (typeof category !== 'string' || !ADMIN_COST_CATEGORIES.includes(category)) {
    throw new AdminCostError(400, 'invalid_category', 'Select a valid cost category.')
  }
  const cadence = (input.cadence ?? 'monthly') as AdminCostCadence
  if (typeof cadence !== 'string' || !ADMIN_COST_CADENCES.includes(cadence)) {
    throw new AdminCostError(400, 'invalid_cadence', 'Cadence must be monthly, annual, or one_time.')
  }
  const amountCents = parseStrictCents(input.amountUsd)
  const startMonth = parseMonthParam(input.startMonth)
  let endMonth: string | null = null
  if (cadence !== 'one_time' && input.endMonth !== undefined && input.endMonth !== null && input.endMonth !== '') {
    endMonth = parseMonthParam(input.endMonth)
    if (endMonth < startMonth) {
      throw new AdminCostError(400, 'invalid_month_range', 'End month cannot be earlier than start month.')
    }
  }
  const notes = typeof input.notes === 'string' ? input.notes.replace(MULTILINE_CTRL, '').trim().slice(0, 500) : ''
  if (input.active !== undefined && typeof input.active !== 'boolean') {
    throw new AdminCostError(400, 'invalid_active', 'Active must be true or false.')
  }
  const active = input.active === undefined ? true : input.active

  const [created] = await db
    .insert(adminCostEntries)
    .values({
      name,
      vendor,
      category,
      cadence,
      amountCents,
      startMonth,
      endMonth,
      notes,
      active,
      createdByUserId: UUID_RE.test(adminUserId) ? adminUserId : null,
    })
    .returning()

  const monthly = entryMonthlyCentsForMonth(created, startMonth)
  return {
    id: created.id,
    name: created.name,
    vendor: created.vendor,
    category: created.category,
    cadence: created.cadence,
    amountCents: created.amountCents,
    monthlyCentsForSelectedMonth: monthly,
    appliesToSelectedMonth: monthly > 0,
    startMonth: created.startMonth,
    endMonth: created.endMonth,
    notes: created.notes,
    active: created.active,
    createdAt: created.createdAt.toISOString(),
    updatedAt: created.updatedAt.toISOString(),
  }
}

export async function updateAdminCostEntry(
  entryId: string,
  input: UpsertAdminCostEntryInput,
): Promise<AdminCostEntryView> {
  if (!UUID_RE.test(entryId)) {
    throw new AdminCostError(404, 'entry_not_found', 'Cost entry not found.')
  }
  const [existing] = await db.select().from(adminCostEntries).where(eq(adminCostEntries.id, entryId)).limit(1)
  if (!existing) {
    throw new AdminCostError(404, 'entry_not_found', 'Cost entry not found.')
  }

  const patch: Partial<typeof adminCostEntries.$inferInsert> = { updatedAt: new Date() }
  if (input.name !== undefined) {
    const name = typeof input.name === 'string' ? input.name.replace(SINGLE_LINE_CTRL, '').trim() : ''
    if (name.length < 2 || name.length > 120) {
      throw new AdminCostError(400, 'invalid_name', 'Cost name must be between 2 and 120 characters.')
    }
    patch.name = name
  }
  if (input.vendor !== undefined) {
    patch.vendor = typeof input.vendor === 'string' ? input.vendor.replace(SINGLE_LINE_CTRL, '').trim().slice(0, 80) : ''
  }
  if (input.category !== undefined) {
    if (typeof input.category !== 'string' || !ADMIN_COST_CATEGORIES.includes(input.category as AdminCostCategory)) {
      throw new AdminCostError(400, 'invalid_category', 'Select a valid cost category.')
    }
    patch.category = input.category as AdminCostCategory
  }
  const nextCadence =
    input.cadence !== undefined
      ? (() => {
          if (typeof input.cadence !== 'string' || !ADMIN_COST_CADENCES.includes(input.cadence as AdminCostCadence)) {
            throw new AdminCostError(400, 'invalid_cadence', 'Cadence must be monthly, annual, or one_time.')
          }
          patch.cadence = input.cadence as AdminCostCadence
          return input.cadence as AdminCostCadence
        })()
      : existing.cadence

  if (input.amountUsd !== undefined) {
    patch.amountCents = parseStrictCents(input.amountUsd)
  }

  const nextStart =
    input.startMonth !== undefined
      ? (() => {
          const m = parseMonthParam(input.startMonth)
          patch.startMonth = m
          return m
        })()
      : existing.startMonth

  if (nextCadence === 'one_time') {
    patch.endMonth = null
  } else if (input.endMonth !== undefined) {
    if (input.endMonth === null || input.endMonth === '') {
      patch.endMonth = null
    } else {
      const m = parseMonthParam(input.endMonth)
      if (m < nextStart) {
        throw new AdminCostError(400, 'invalid_month_range', 'End month cannot be earlier than start month.')
      }
      patch.endMonth = m
    }
  } else if (existing.endMonth && existing.endMonth < nextStart) {
    throw new AdminCostError(400, 'invalid_month_range', 'End month cannot be earlier than start month.')
  }

  if (input.notes !== undefined) {
    patch.notes = typeof input.notes === 'string' ? input.notes.replace(MULTILINE_CTRL, '').trim().slice(0, 500) : ''
  }
  if (input.active !== undefined) {
    if (typeof input.active !== 'boolean') {
      throw new AdminCostError(400, 'invalid_active', 'Active must be true or false.')
    }
    patch.active = input.active
  }

  const [saved] = await db.update(adminCostEntries).set(patch).where(eq(adminCostEntries.id, entryId)).returning()
  const monthly = entryMonthlyCentsForMonth(saved, currentUtcMonth())
  return {
    id: saved.id,
    name: saved.name,
    vendor: saved.vendor,
    category: saved.category,
    cadence: saved.cadence,
    amountCents: saved.amountCents,
    monthlyCentsForSelectedMonth: monthly,
    appliesToSelectedMonth: monthly > 0,
    startMonth: saved.startMonth,
    endMonth: saved.endMonth,
    notes: saved.notes,
    active: saved.active,
    createdAt: saved.createdAt.toISOString(),
    updatedAt: saved.updatedAt.toISOString(),
  }
}

export async function deleteAdminCostEntry(entryId: string): Promise<void> {
  if (!UUID_RE.test(entryId)) {
    throw new AdminCostError(404, 'entry_not_found', 'Cost entry not found.')
  }
  const deleted = await db.delete(adminCostEntries).where(eq(adminCostEntries.id, entryId)).returning({ id: adminCostEntries.id })
  if (deleted.length === 0) {
    throw new AdminCostError(404, 'entry_not_found', 'Cost entry not found.')
  }
}

function csvCell(raw: string | number): string {
  const s = String(raw)
  // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR)
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

export function renderAdminCostsCsv(report: AdminMonthlyCostsReport): string {
  const rows: string[][] = [
    ['Month', 'Source', 'Category', 'Vendor', 'Item', 'Cadence', 'Monthly USD', 'Billed USD', 'Notes'],
  ]
  for (const item of report.autoLineItems) {
    rows.push([
      report.month,
      'auto_tracked',
      ADMIN_COST_CATEGORY_LABELS[item.category],
      item.vendor,
      item.name,
      'monthly',
      (item.amountCents / 100).toFixed(2),
      (item.amountCents / 100).toFixed(2),
      item.detail,
    ])
  }
  for (const e of report.entries) {
    if (!e.appliesToSelectedMonth) continue
    rows.push([
      report.month,
      'vendor_ledger',
      ADMIN_COST_CATEGORY_LABELS[e.category],
      e.vendor,
      e.name,
      e.cadence,
      (e.monthlyCentsForSelectedMonth / 100).toFixed(2),
      (e.amountCents / 100).toFixed(2),
      e.notes,
    ])
  }
  rows.push([
    report.month,
    'total',
    'TOTAL COSTS',
    '',
    'Total Monthly Spend',
    '',
    (report.summary.totalCostCents / 100).toFixed(2),
    '',
    '',
  ])
  rows.push([
    report.month,
    'total',
    'TOTAL REVENUE',
    '',
    'Total Monthly Revenue (incl. Est. MRR)',
    '',
    (report.summary.totalRevenueCents / 100).toFixed(2),
    '',
    '',
  ])
  rows.push([
    report.month,
    'total',
    'NET P&L',
    '',
    'Net Monthly P&L',
    '',
    (report.summary.netCents / 100).toFixed(2),
    '',
    '',
  ])
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n'
}
