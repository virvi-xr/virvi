/**
 * Pure filtering, ranking, and pagination helpers for Decentraland Item Holders & Buyers Lookup
 * (LIV-328, LIV-330).
 *
 * Confirmed product defaults:
 * - History defaults to `includeFreeMints = true`, `dedupeBuyers = true`, `includeSecondary = false`,
 *   `holding = 'all'`.
 * - Chronological `rank` (1..N) is assigned BEFORE applying `firstN` and BEFORE applying `search`,
 *   so searching for a specific buyer immediately reveals their true chronological rank and whether
 *   they made the First N cutoff.
 */

import type {
  DclHistoryEventDto,
  DclHistoryHoldingFilter,
  DclHolderRowDto,
  DclHoldersSort,
  DclItemAccessRole,
  DclItemSummaryDto,
} from '@virvixr/shared'
import type { PublicProofHandleInfo } from './access.js'
import type { AggregatedHolder, AnnotatedHistoryEvent } from './reconcile.js'
import type { DclItemSyncResult } from './sync.js'

export interface HoldersQueryParams {
  search?: string
  minQuantity?: number
  sort?: DclHoldersSort
  page?: number
  limit?: number
}

export interface HistoryQueryParams {
  from?: Date | null
  to?: Date | null
  firstN?: number | null
  holding?: DclHistoryHoldingFilter
  includeFreeMints?: boolean
  includeSecondary?: boolean
  dedupeBuyers?: boolean
  search?: string
  page?: number
  limit?: number
}

export const DEFAULT_PAGE_LIMIT = 50
export const MAX_PAGE_LIMIT = 200

export function clampPage(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : 1
  return Number.isSafeInteger(n) && n >= 1 ? Math.min(n, 100_000) : 1
}

export function clampLimit(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : DEFAULT_PAGE_LIMIT
  if (!Number.isSafeInteger(n) || n < 1) return DEFAULT_PAGE_LIMIT
  return Math.min(n, MAX_PAGE_LIMIT)
}

export function parsePositiveInt(raw: unknown, max = 100_000): number | null {
  if (raw === undefined || raw === null || raw === '') return null
  const s = String(raw).trim()
  if (!/^\d+$/.test(s)) return null
  const n = Number(s)
  if (!Number.isSafeInteger(n) || n < 1) return null
  return Math.min(n, max)
}

export function parseBoolFlag(raw: unknown, defaultValue: boolean): boolean {
  if (raw === undefined || raw === null || raw === '') return defaultValue
  if (typeof raw === 'boolean') return raw
  const s = String(raw).trim().toLowerCase()
  if (s === 'true' || s === '1' || s === 'yes') return true
  if (s === 'false' || s === '0' || s === 'no') return false
  return defaultValue
}

export function parseIsoDateBound(raw: unknown, endOfDayIfDateOnly = false): Date | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  // Support YYYY-MM-DD cleanly in UTC
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const iso = endOfDayIfDateOnly ? `${trimmed}T23:59:59.999Z` : `${trimmed}T00:00:00.000Z`
    const d = new Date(iso)
    return Number.isNaN(d.getTime()) ? null : d
  }
  const d = new Date(trimmed)
  return Number.isNaN(d.getTime()) ? null : d
}

export function buildItemSummaryDto(
  result: DclItemSyncResult,
  access: { canExport: boolean; accessRole: DclItemAccessRole },
): DclItemSummaryDto {
  let totalPrimarySales = 0
  let totalMints = 0
  for (const e of result.events) {
    if (e.eventType === 'primary_sale') {
      totalPrimarySales++
      totalMints++
    } else if (e.eventType === 'creator_mint' || e.eventType === 'airdrop_mint') {
      totalMints++
    }
  }
  return {
    syncId: result.summary.syncId,
    network: result.summary.network,
    contractAddress: result.summary.contractAddress,
    itemId: result.summary.itemId,
    collectionName: result.summary.collectionName,
    itemName: result.summary.itemName,
    category: result.summary.category,
    rarity: result.summary.rarity,
    thumbnail: result.summary.thumbnail,
    creator: result.summary.creator,
    managers: result.summary.managers,
    maxSupply: result.summary.maxSupply,
    totalMinted: result.summary.totalMinted,
    burnedCount: result.summary.burnedCount,
    totalUniqueHolders: result.holders.length,
    totalActiveTokens: result.totalActiveTokens,
    totalPrimarySales,
    totalMints,
    status: result.summary.status,
    profilesUnavailable: result.summary.profilesUnavailable,
    salesUnavailable: result.summary.salesUnavailable,
    syncedAt: result.summary.syncedAt,
    expiresAt: result.summary.expiresAt,
    lastError: result.summary.lastError,
    canExport: access.canExport,
    accessRole: access.accessRole,
  }
}

export function filterHolders(
  holders: ReadonlyArray<AggregatedHolder>,
  proofMap: ReadonlyMap<string, PublicProofHandleInfo>,
  params: HoldersQueryParams = {},
): DclHolderRowDto[] {
  const minQty = params.minQuantity && params.minQuantity > 1 ? params.minQuantity : 1
  const search = (params.search ?? '').trim().toLowerCase()
  const sort: DclHoldersSort = params.sort ?? 'quantity_desc'

  const rows: DclHolderRowDto[] = []
  for (const h of holders) {
    if (h.quantity < minQty) continue
    const proof = proofMap.get(h.wallet) ?? null
    if (search) {
      const hayWallet = h.wallet.toLowerCase()
      const hayName = (h.dclName ?? '').toLowerCase()
      const hayHandle = (proof?.handle ?? '').toLowerCase()
      const hayProofName = (proof?.displayName ?? '').toLowerCase()
      const cleanSearch = search.startsWith('@') ? search.slice(1) : search
      if (
        !hayWallet.includes(search) &&
        !hayName.includes(search) &&
        !hayHandle.includes(cleanSearch) &&
        !hayProofName.includes(search)
      ) {
        continue
      }
    }
    rows.push({
      wallet: h.wallet,
      dclName: h.dclName,
      hasClaimedName: h.hasClaimedName,
      proofHandle: proof?.handle ?? null,
      proofDisplayName: proof?.displayName ?? null,
      quantity: h.quantity,
      issuedIds: h.issuedIds,
      firstAcquiredAt: h.firstAcquiredAt,
      latestAcquiredAt: h.latestAcquiredAt,
    })
  }

  rows.sort((a, b) => {
    if (sort === 'earliest_asc') {
      const aTs = a.firstAcquiredAt ?? '9999'
      const bTs = b.firstAcquiredAt ?? '9999'
      return aTs.localeCompare(bTs) || b.quantity - a.quantity || a.wallet.localeCompare(b.wallet)
    }
    if (sort === 'latest_desc') {
      const aTs = a.latestAcquiredAt ?? ''
      const bTs = b.latestAcquiredAt ?? ''
      return bTs.localeCompare(aTs) || b.quantity - a.quantity || a.wallet.localeCompare(b.wallet)
    }
    // quantity_desc (default)
    const aTs = a.firstAcquiredAt ?? '9999'
    const bTs = b.firstAcquiredAt ?? '9999'
    return b.quantity - a.quantity || aTs.localeCompare(bTs) || a.wallet.localeCompare(b.wallet)
  })

  return rows
}

export function filterHistoryEvents(
  events: ReadonlyArray<AnnotatedHistoryEvent>,
  proofMap: ReadonlyMap<string, PublicProofHandleInfo>,
  params: HistoryQueryParams = {},
): { rows: DclHistoryEventDto[]; totalBeforeFirstN: number } {
  const includeFreeMints = params.includeFreeMints ?? true
  const includeSecondary = params.includeSecondary ?? false
  const dedupeBuyers = params.dedupeBuyers ?? true
  const holding: DclHistoryHoldingFilter = params.holding ?? 'all'
  const fromMs = params.from ? params.from.getTime() : null
  const toMs = params.to ? params.to.getTime() : null
  const firstN = params.firstN && params.firstN > 0 ? params.firstN : null
  const search = (params.search ?? '').trim().toLowerCase()

  // 1. Filter by event type, date bounds, and holding status
  const eligible: AnnotatedHistoryEvent[] = []
  for (const e of events) {
    if (!includeFreeMints && (e.eventType === 'creator_mint' || e.eventType === 'airdrop_mint')) continue
    if (!includeSecondary && e.eventType === 'secondary_sale') continue

    const ts = new Date(e.occurredAt).getTime()
    if (fromMs !== null && ts < fromMs) continue
    if (toMs !== null && ts > toMs) continue

    const isStillHolding = dedupeBuyers ? e.stillHoldingAny : e.stillHoldingToken
    if (holding === 'holding' && !isStillHolding) continue
    if (holding === 'sold' && isStillHolding) continue

    eligible.push(e)
  }

  // 2. Deterministic chronological sort
  eligible.sort(
    (a, b) =>
      a.occurredAt.localeCompare(b.occurredAt) ||
      a.issuedId - b.issuedId ||
      a.eventKey.localeCompare(b.eventKey),
  )

  // 3. Dedupe by buyer wallet (keeping earliest eligible event) when enabled
  const deduped: AnnotatedHistoryEvent[] = []
  if (dedupeBuyers) {
    const seen = new Set<string>()
    for (const e of eligible) {
      if (seen.has(e.buyer)) continue
      seen.add(e.buyer)
      deduped.push(e)
    }
  } else {
    deduped.push(...eligible)
  }

  const totalBeforeFirstN = deduped.length

  // 4. Assign chronological rank 1..N and apply First N cutoff
  const capped = firstN !== null ? deduped.slice(0, firstN) : deduped

  const ranked: DclHistoryEventDto[] = []
  for (let i = 0; i < capped.length; i++) {
    const e = capped[i]
    const proof = proofMap.get(e.buyer) ?? null
    if (search) {
      const cleanSearch = search.startsWith('@') ? search.slice(1) : search
      const issuedStr = `#${e.issuedId}`
      const hayWallet = e.buyer.toLowerCase()
      const hayName = (e.dclName ?? '').toLowerCase()
      const hayHandle = (proof?.handle ?? '').toLowerCase()
      const hayProofName = (proof?.displayName ?? '').toLowerCase()
      const hayTx = (e.txHash ?? '').toLowerCase()
      if (
        !hayWallet.includes(search) &&
        !hayName.includes(search) &&
        !hayHandle.includes(cleanSearch) &&
        !hayProofName.includes(search) &&
        !hayTx.includes(search) &&
        issuedStr !== search &&
        String(e.issuedId) !== search
      ) {
        continue
      }
    }
    ranked.push({
      rank: i + 1,
      eventKey: e.eventKey,
      tokenId: e.tokenId,
      issuedId: e.issuedId,
      eventType: e.eventType,
      buyer: e.buyer,
      dclName: e.dclName,
      hasClaimedName: e.hasClaimedName,
      proofHandle: proof?.handle ?? null,
      proofDisplayName: proof?.displayName ?? null,
      sellerOrMinter: e.sellerOrMinter,
      priceWeiMana: e.priceWeiMana,
      priceMana: e.priceMana,
      txHash: e.txHash,
      occurredAt: e.occurredAt,
      source: e.source,
      stillHoldingToken: e.stillHoldingToken,
      stillHoldingAny: e.stillHoldingAny,
      currentOwner: e.currentOwner,
    })
  }

  return { rows: ranked, totalBeforeFirstN }
}

export function paginateList<T>(items: ReadonlyArray<T>, page: number, limit: number): {
  items: T[]
  total: number
  page: number
  limit: number
  totalPages: number
} {
  const total = items.length
  const totalPages = Math.max(1, Math.ceil(total / limit))
  const safePage = Math.min(Math.max(1, page), totalPages)
  const start = (safePage - 1) * limit
  return {
    items: items.slice(start, start + limit),
    total,
    page: safePage,
    limit,
    totalPages,
  }
}
