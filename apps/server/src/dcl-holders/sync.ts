/**
 * Multi-source sync, reconciliation, and Postgres caching service for Decentraland
 * Item Holders & Buyers Lookup (LIV-324 / LIV-326).
 *
 * Combines:
 * - Polygon Collections Subgraph (`nfts`, `mints`, `collection`)
 * - Decentraland Marketplace API (`/v1/items`, `/v1/sales`, `/v1/collections`)
 * - Catalyst Lambdas Profiles (`POST /lambdas/profiles`, batched by 50, persisted in `dcl_profile_cache`)
 */

import { and, asc, eq, inArray } from 'drizzle-orm'
import {
  HOLDERS_COLLECTION_ITEM_ID,
  isEvmNftNetwork,
  normalizeHoldersNetwork,
  type EvmNftNetwork,
  type HoldersNetwork,
} from '@virvixr/shared'
import { config } from '../config.js'
import { db } from '../db/connection.js'
import { dclItemEvents, dclItemHolderSyncs, dclItemTokens, dclProfileCache } from '../db/schema.js'
import { readBoundedResponseBytes } from '../net/public-agent.js'
import { fetchAndReconcileEvmCollection, fetchEvmCollectionMetadata } from './evm-sync.js'
import {
  aggregateHolders,
  annotateEventsWithHolding,
  DECIMAL_UINT_RE,
  normalizeAddress,
  reconcileItemData,
  type AggregatedHolder,
  type AnnotatedHistoryEvent,
  type DclItemEventSource,
  type DclItemEventType,
  type DclProfileInfo,
  type RawMarketplaceSale,
  type RawSubgraphMint,
  type RawSubgraphNft,
} from './reconcile.js'

export const DCL_HOLDERS_SUBGRAPH_URL = 'https://subgraph.decentraland.org/collections-matic-mainnet'
export const DCL_HOLDERS_PROFILES_URL = `${config.catalystUrl.replace(/\/+$/, '')}/lambdas/profiles`
export const DCL_HOLDERS_MARKETPLACE_URL = config.dclMarketplaceApiUrl.replace(/\/+$/, '')

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const SUBGRAPH_TIMEOUT_MS = 20_000
const MARKETPLACE_TIMEOUT_MS = 20_000
const PROFILE_TIMEOUT_MS = 15_000

const SUBGRAPH_PAGE_SIZE = 1000
const SALES_PAGE_SIZE = 1000
const PROFILE_BATCH_SIZE = 50
const MAX_TOKENS_CEILING = 100_000
const MAX_SALES_PAGES = 100
const PAGE_PACE_DELAY_MS = 100

export const DEFAULT_CACHE_TTL_MS = 10 * 60_000
export const DEFAULT_REFRESH_COOLDOWN_MS = 5 * 60_000
export const DEFAULT_INLINE_SUPPLY_THRESHOLD = 1000
const CLAIMED_PROFILE_TTL_MS = 24 * 60 * 60_000
const UNCLAIMED_PROFILE_TTL_MS = 6 * 60 * 60_000
const NAME_MAX_LEN = 120

export class DclHoldersError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly extra?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'DclHoldersError'
  }
}

export interface SyncItemOptions {
  /** Target network (`MATIC` for Decentraland Polygon v2; `POLYGON` / `ETHEREUM` / `BASE` / `ARBITRUM` / `OPTIMISM` for generic EVM NFTs). */
  network?: HoldersNetwork
  /** Force a fresh upstream sync (subject to cooldown unless bypassCooldown is true). */
  force?: boolean
  /** Bypass the manual refresh cooldown (used in tests/admin jobs). */
  bypassCooldown?: boolean
  /** When true, items with >inlineThreshold minted tokens return `{ syncStatus: 'syncing' }` immediately while syncing in background. */
  allowAsync?: boolean
  /** Token count threshold above which async syncing is triggered when `allowAsync` is true (default 1,000). */
  inlineThreshold?: number
  /** Override cache TTL in milliseconds (default 10 minutes). */
  cacheTtlMs?: number
  /** Override refresh cooldown in milliseconds (default 5 minutes). */
  refreshCooldownMs?: number
  /** Override pacing delay between sequential pages (set to 0 in tests). */
  pageDelayMs?: number
  /** Override subgraph page size (default 1,000; used in multi-page pagination tests). */
  subgraphPageSize?: number
  /** Clock override for deterministic tests. */
  now?: Date
}

export interface DclItemSummary {
  syncId: string
  network: string
  contractAddress: string
  itemId: string
  collectionName: string | null
  itemName: string | null
  category: string | null
  rarity: string | null
  thumbnail: string | null
  creator: string | null
  managers: string[]
  maxSupply: number | null
  totalMinted: number
  burnedCount: number
  status: 'idle' | 'syncing' | 'ready' | 'partial' | 'failed'
  profilesUnavailable: boolean
  salesUnavailable: boolean
  lastIssuedId: number
  syncedAt: string | null
  expiresAt: string | null
  lastError: string | null
}

export interface DclItemSyncResult {
  syncStatus: 'ready' | 'partial' | 'syncing' | 'failed'
  stale: boolean
  retryAfterSeconds?: number
  summary: DclItemSummary
  holders: AggregatedHolder[]
  totalActiveTokens: number
  events: AnnotatedHistoryEvent[]
}

export interface CreatorCollectionItemSummary {
  network: 'MATIC'
  contractAddress: string
  collectionName: string | null
  itemId: string
  name: string
  category: string | null
  rarity: string | null
  thumbnail: string | null
  available: number | null
  maxSupply: number | null
  totalMinted: number | null
  priceWeiMana: string | null
  creator: string
  managers: string[]
  isOnSale: boolean
}

let fetchImpl: typeof fetch = (...args) => fetch(...args)
const inFlightSyncs = new Map<string, Promise<DclItemSyncResult>>()
let paceDelayOverrideMs: number | null = null

/** Allows unit & integration tests to inject deterministic HTTP mocks and clear in-flight sync locks. */
export function setDclHoldersFetchForTests(
  fn: typeof fetch | null,
  opts?: { pageDelayMs?: number | null },
): void {
  fetchImpl = fn ?? ((...args) => fetch(...args))
  inFlightSyncs.clear()
  paceDelayOverrideMs = opts?.pageDelayMs === undefined ? (fn ? 0 : null) : opts.pageDelayMs
}

const cleanText = (s: unknown, maxLen = NAME_MAX_LEN): string | null => {
  if (typeof s !== 'string') return null
  const cleaned = s.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen)
  return cleaned || null
}

const safeHttpsUrl = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null
  try {
    const u = new URL(trimmed)
    if (u.protocol !== 'https:' || u.username || u.password) return null
    return u.toString()
  } catch {
    return null
  }
}

const parseOptionalInt = (raw: unknown): number | null => {
  if (raw === null || raw === undefined || raw === '') return null
  const n = typeof raw === 'number' ? raw : /^\d+$/.test(String(raw).trim()) ? Number(raw) : NaN
  return Number.isSafeInteger(n) && n >= 0 ? n : null
}

function itemKey(contractAddress: string, itemId: string, network = 'MATIC'): string {
  return `${network}:${contractAddress}:${itemId}`
}

async function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function fetchBoundedJson<T>(url: string, init: RequestInit, timeoutMs: number): Promise<T | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal })
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      return null
    }
    const buf = await readBoundedResponseBytes(res, MAX_RESPONSE_BYTES)
    if (!buf) return null
    return JSON.parse(buf.toString('utf8')) as T
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function querySubgraph<T>(query: string, variables: Record<string, unknown>): Promise<T | null> {
  const body = await fetchBoundedJson<{ data?: T; errors?: unknown[] }>(
    DCL_HOLDERS_SUBGRAPH_URL,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    },
    SUBGRAPH_TIMEOUT_MS,
  )
  if (!body?.data || (Array.isArray(body.errors) && body.errors.length > 0)) return null
  return body.data
}

interface SubgraphCollectionMeta {
  id: string
  name: string | null
  creator: string | null
  managers: string[]
  item?: {
    id: string
    rarity: string | null
    totalSupply: string | null
    maxSupply: string | null
    available: string | null
    metadata?: {
      wearable?: { name?: string | null } | null
      emote?: { name?: string | null } | null
    } | null
  } | null
}

async function fetchItemMetadata(
  contractAddress: string,
  itemId: string,
): Promise<{
  collectionName: string | null
  itemName: string | null
  category: string | null
  rarity: string | null
  thumbnail: string | null
  creator: string | null
  managers: string[]
  maxSupply: number | null
  totalSupply: number | null
} | null> {
  const [subData, mktData] = await Promise.all([
    querySubgraph<{
      collection?: { id?: string; name?: string; creator?: string; managers?: string[] } | null
      items?: Array<{
        id?: string
        blockchainId?: string
        rarity?: string
        totalSupply?: string
        maxSupply?: string
        available?: string
        itemType?: string
        metadata?: {
          wearable?: { name?: string } | null
          emote?: { name?: string } | null
        } | null
      }>
    }>(
      `query ItemMeta($contract: ID!, $contractStr: String!, $itemId: BigInt!) {
        collection(id: $contract) {
          id
          name
          creator
          managers
        }
        items(first: 1, where: { collection: $contractStr, blockchainId: $itemId }) {
          id
          blockchainId
          rarity
          totalSupply
          maxSupply
          available
          itemType
          metadata {
            wearable { name }
            emote { name }
          }
        }
      }`,
      { contract: contractAddress, contractStr: contractAddress, itemId },
    ),
    fetchBoundedJson<{
      data?: Array<{
        name?: string
        category?: string
        rarity?: string
        thumbnail?: string
        creator?: string
        available?: string | number
      }>
    }>(
      `${DCL_HOLDERS_MARKETPLACE_URL}/v1/items?contractAddress=${encodeURIComponent(contractAddress)}&itemId=${encodeURIComponent(itemId)}&first=1`,
      { method: 'GET' },
      MARKETPLACE_TIMEOUT_MS,
    ),
  ])

  const col = subData?.collection ?? null
  const subItem = subData?.items?.[0] ?? null
  const mktItem = Array.isArray(mktData?.data) ? mktData.data[0] : null
  if (!col && !subItem && !mktItem) return null

  const managers = Array.isArray(col?.managers)
    ? col.managers.map((m) => normalizeAddress(m)).filter((m): m is string => m !== null)
    : []
  const subName = subItem?.metadata?.wearable?.name ?? subItem?.metadata?.emote?.name ?? null
  const category =
    mktItem?.category === 'wearable' || mktItem?.category === 'emote'
      ? mktItem.category
      : subItem?.itemType?.startsWith('emote')
        ? 'emote'
        : subItem?.itemType?.startsWith('wearable')
          ? 'wearable'
          : null

  return {
    collectionName: cleanText(col?.name),
    itemName: cleanText(mktItem?.name ?? subName),
    category,
    rarity: cleanText(mktItem?.rarity ?? subItem?.rarity, 40),
    thumbnail: safeHttpsUrl(mktItem?.thumbnail),
    creator: normalizeAddress(col?.creator ?? mktItem?.creator),
    managers,
    maxSupply: parseOptionalInt(subItem?.maxSupply),
    totalSupply: parseOptionalInt(subItem?.totalSupply),
  }
}

async function fetchAllSubgraphNfts(
  contractAddress: string,
  itemId: string,
  pageDelayMs: number,
  pageSize = SUBGRAPH_PAGE_SIZE,
): Promise<RawSubgraphNft[] | null> {
  const out: RawSubgraphNft[] = []
  let issuedIdGt = '0'
  let page = 0
  while (out.length < MAX_TOKENS_CEILING) {
    if (page >= 2 && pageDelayMs > 0) await sleepMs(pageDelayMs)
    const data = await querySubgraph<{ nfts?: RawSubgraphNft[] }>(
      `query ItemTokensPage($contract: String!, $itemId: BigInt!, $issuedIdGt: BigInt!, $first: Int!) {
        nfts(
          first: $first
          where: { contractAddress: $contract, itemBlockchainId: $itemId, issuedId_gt: $issuedIdGt }
          orderBy: issuedId
          orderDirection: asc
        ) {
          tokenId
          issuedId
          owner { address }
          createdAt
          soldAt
          transferredAt
        }
      }`,
      { contract: contractAddress, itemId, issuedIdGt, first: pageSize },
    )
    if (!data) return page === 0 ? null : out
    const rows = Array.isArray(data.nfts) ? data.nfts : []
    if (rows.length === 0) break
    out.push(...rows)
    const lastIssued = String(rows[rows.length - 1]?.issuedId ?? '')
    if (!/^\d+$/.test(lastIssued) || lastIssued === issuedIdGt) break
    issuedIdGt = lastIssued
    page++
    if (rows.length < pageSize) break
  }
  return out
}

async function fetchSubgraphMintsSince(
  contractAddress: string,
  itemId: string,
  sinceIssuedId: number,
  pageDelayMs: number,
  pageSize = SUBGRAPH_PAGE_SIZE,
): Promise<RawSubgraphMint[] | null> {
  const out: RawSubgraphMint[] = []
  let issuedIdGt = String(Math.max(0, sinceIssuedId))
  let page = 0
  while (out.length < MAX_TOKENS_CEILING) {
    if (page >= 2 && pageDelayMs > 0) await sleepMs(pageDelayMs)
    const data = await querySubgraph<{ mints?: RawSubgraphMint[] }>(
      `query ItemMintsPage($contract: String!, $itemId: BigInt!, $issuedIdGt: BigInt!, $first: Int!) {
        mints(
          first: $first
          where: { searchContractAddress: $contract, searchItemId: $itemId, searchIssuedId_gt: $issuedIdGt }
          orderBy: searchIssuedId
          orderDirection: asc
        ) {
          beneficiary
          minter
          timestamp
          searchPrimarySalePrice
          searchIssuedId
          searchTokenId
          searchIsStoreMinter
        }
      }`,
      { contract: contractAddress, itemId, issuedIdGt, first: pageSize },
    )
    if (!data) return page === 0 ? null : out
    const rows = Array.isArray(data.mints) ? data.mints : []
    if (rows.length === 0) break
    out.push(...rows)
    const lastIssued = String(rows[rows.length - 1]?.searchIssuedId ?? '')
    if (!/^\d+$/.test(lastIssued) || lastIssued === issuedIdGt) break
    issuedIdGt = lastIssued
    page++
    if (rows.length < pageSize) break
  }
  return out
}

async function fetchAllMarketplaceSales(
  contractAddress: string,
  itemId: string,
  pageDelayMs: number,
): Promise<{ sales: RawMarketplaceSale[]; unavailable: boolean }> {
  const out: RawMarketplaceSale[] = []
  for (let page = 0; page < MAX_SALES_PAGES; page++) {
    if (page >= 2 && pageDelayMs > 0) await sleepMs(pageDelayMs)
    const skip = page * SALES_PAGE_SIZE
    const url = `${DCL_HOLDERS_MARKETPLACE_URL}/v1/sales?contractAddress=${encodeURIComponent(contractAddress)}&itemId=${encodeURIComponent(itemId)}&first=${SALES_PAGE_SIZE}&skip=${skip}`
    const body = await fetchBoundedJson<{ data?: RawMarketplaceSale[]; total?: number }>(
      url,
      { method: 'GET' },
      MARKETPLACE_TIMEOUT_MS,
    )
    if (!body || !Array.isArray(body.data)) {
      return { sales: out, unavailable: true }
    }
    out.push(...body.data)
    if (body.data.length < SALES_PAGE_SIZE) break
  }
  return { sales: out, unavailable: false }
}

/**
 * Resolves Decentraland profile names (`dclName`, `hasClaimedName`) for a list of lower-case wallets
 * using the shared `dcl_profile_cache` Postgres table and batched Catalyst POST requests (50/batch).
 */
export async function resolveAndCacheDclProfiles(
  wallets: ReadonlyArray<string>,
  now = new Date(),
): Promise<{ profiles: Map<string, DclProfileInfo>; profilesUnavailable: boolean }> {
  const unique = [...new Set(wallets.map((w) => normalizeAddress(w)).filter((w): w is string => w !== null))]
  const profiles = new Map<string, DclProfileInfo>()
  if (unique.length === 0) return { profiles, profilesUnavailable: false }

  const existingRows = await db
    .select()
    .from(dclProfileCache)
    .where(inArray(dclProfileCache.wallet, unique))

  const nowMs = now.getTime()
  const staleOrMissing: string[] = []
  const rowByWallet = new Map(existingRows.map((r) => [r.wallet.toLowerCase(), r]))

  for (const w of unique) {
    const cached = rowByWallet.get(w)
    if (cached) {
      const ttl = cached.hasClaimedName ? CLAIMED_PROFILE_TTL_MS : UNCLAIMED_PROFILE_TTL_MS
      if (nowMs - cached.updatedAt.getTime() < ttl) {
        profiles.set(w, { dclName: cached.dclName, hasClaimedName: cached.hasClaimedName })
        continue
      }
      // Keep stale value as fallback if Catalyst fails
      profiles.set(w, { dclName: cached.dclName, hasClaimedName: cached.hasClaimedName })
    }
    staleOrMissing.push(w)
  }

  let profilesUnavailable = false
  for (let i = 0; i < staleOrMissing.length; i += PROFILE_BATCH_SIZE) {
    const batch = staleOrMissing.slice(i, i + PROFILE_BATCH_SIZE)
    const parsed = await fetchBoundedJson<unknown>(
      DCL_HOLDERS_PROFILES_URL,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids: batch }),
      },
      PROFILE_TIMEOUT_MS,
    )
    if (!Array.isArray(parsed)) {
      profilesUnavailable = true
      continue
    }

    const seen = new Set<string>()
    const toUpsert: Array<{ wallet: string; dclName: string | null; hasClaimedName: boolean; updatedAt: Date }> = []

    for (const entry of parsed) {
      const avatar = (entry as { avatars?: Array<Record<string, unknown>> } | null)?.avatars?.[0]
      if (!avatar || typeof avatar !== 'object') continue
      const addr = normalizeAddress(avatar.ethAddress ?? avatar.userId)
      if (!addr) continue
      const hasClaimedName = avatar.hasClaimedName === true
      const rawName =
        typeof avatar.name === 'string' && avatar.name.trim()
          ? avatar.name
          : typeof avatar.unclaimedName === 'string' && avatar.unclaimedName.trim()
            ? avatar.unclaimedName
            : ''
      const dclName = rawName ? cleanText(rawName) : null
      profiles.set(addr, { dclName, hasClaimedName })
      toUpsert.push({ wallet: addr, dclName, hasClaimedName, updatedAt: now })
      seen.add(addr)
    }

    for (const addr of batch) {
      if (!seen.has(addr)) {
        profiles.set(addr, { dclName: null, hasClaimedName: false })
        toUpsert.push({ wallet: addr, dclName: null, hasClaimedName: false, updatedAt: now })
      }
    }

    if (toUpsert.length > 0) {
      for (const row of toUpsert) {
        await db
          .insert(dclProfileCache)
          .values(row)
          .onConflictDoUpdate({
            target: dclProfileCache.wallet,
            set: { dclName: row.dclName, hasClaimedName: row.hasClaimedName, updatedAt: row.updatedAt },
          })
      }
    }
  }

  return { profiles, profilesUnavailable }
}

function toSummary(row: typeof dclItemHolderSyncs.$inferSelect): DclItemSummary {
  return {
    syncId: row.id,
    network: row.network,
    contractAddress: row.contractAddress,
    itemId: row.itemId,
    collectionName: row.collectionName,
    itemName: row.itemName,
    category: row.category,
    rarity: row.rarity,
    thumbnail: row.thumbnail,
    creator: row.creator,
    managers: Array.isArray(row.managers) ? row.managers : [],
    maxSupply: row.maxSupply,
    totalMinted: row.totalMinted,
    burnedCount: row.burnedCount,
    status: row.status as DclItemSummary['status'],
    profilesUnavailable: row.profilesUnavailable,
    salesUnavailable: row.salesUnavailable,
    lastIssuedId: row.lastIssuedId,
    syncedAt: row.syncedAt ? row.syncedAt.toISOString() : null,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    lastError: row.lastError,
  }
}

function isValidItemIdForNetwork(itemId: string, network: HoldersNetwork): boolean {
  if (network === 'MATIC') return DECIMAL_UINT_RE.test(itemId)
  return itemId === HOLDERS_COLLECTION_ITEM_ID || DECIMAL_UINT_RE.test(itemId)
}

/**
 * Loads the currently persisted snapshot (tokens + reconciled events + cached DCL profiles) from Postgres.
 */
export async function getCachedItemSnapshot(
  rawContract: string,
  rawItemId: string,
  now = new Date(),
  rawNetwork: HoldersNetwork = 'MATIC',
): Promise<DclItemSyncResult | null> {
  const network = normalizeHoldersNetwork(rawNetwork) ?? 'MATIC'
  const contractAddress = normalizeAddress(rawContract)
  const itemId = String(rawItemId ?? '').trim()
  if (!contractAddress || !isValidItemIdForNetwork(itemId, network)) return null

  const [syncRow] = await db
    .select()
    .from(dclItemHolderSyncs)
    .where(
      and(
        eq(dclItemHolderSyncs.network, network),
        eq(dclItemHolderSyncs.contractAddress, contractAddress),
        eq(dclItemHolderSyncs.itemId, itemId),
      ),
    )
    .limit(1)

  if (!syncRow) return null

  const [tokenRows, eventRows] = await Promise.all([
    db
      .select()
      .from(dclItemTokens)
      .where(eq(dclItemTokens.syncId, syncRow.id))
      .orderBy(asc(dclItemTokens.issuedId)),
    db
      .select()
      .from(dclItemEvents)
      .where(eq(dclItemEvents.syncId, syncRow.id))
      .orderBy(asc(dclItemEvents.occurredAt), asc(dclItemEvents.issuedId)),
  ])

  const wallets = new Set<string>()
  for (const t of tokenRows) if (!t.isBurned) wallets.add(t.currentOwner)
  for (const e of eventRows) wallets.add(e.buyerOrRecipient)

  const cachedProfiles =
    wallets.size > 0
      ? await db.select().from(dclProfileCache).where(inArray(dclProfileCache.wallet, [...wallets]))
      : []
  const profileMap = new Map<string, DclProfileInfo>(
    cachedProfiles.map((p) => [p.wallet.toLowerCase(), { dclName: p.dclName, hasClaimedName: p.hasClaimedName }]),
  )

  const { holders, totalActiveTokens } = aggregateHolders(tokenRows, profileMap)
  const events = annotateEventsWithHolding(
    eventRows.map((e) => ({
      eventKey: e.eventKey,
      tokenId: e.tokenId,
      issuedId: e.issuedId,
      eventType: e.eventType as DclItemEventType,
      buyerOrRecipient: e.buyerOrRecipient,
      sellerOrMinter: e.sellerOrMinter,
      priceWeiMana: e.priceWeiMana,
      txHash: e.txHash,
      occurredAt: e.occurredAt,
      source: e.source as DclItemEventSource,
    })),
    tokenRows,
    profileMap,
  )

  const stale = !syncRow.expiresAt || syncRow.expiresAt.getTime() <= now.getTime()
  const syncStatus: DclItemSyncResult['syncStatus'] =
    syncRow.status === 'syncing'
      ? 'syncing'
      : syncRow.status === 'failed'
        ? 'failed'
        : syncRow.status === 'partial'
          ? 'partial'
          : 'ready'

  return {
    syncStatus,
    stale,
    ...(syncStatus === 'syncing' ? { retryAfterSeconds: 5 } : {}),
    summary: toSummary(syncRow),
    holders,
    totalActiveTokens,
    events,
  }
}

async function executeSync(
  syncId: string,
  contractAddress: string,
  itemId: string,
  meta: NonNullable<Awaited<ReturnType<typeof fetchItemMetadata>>>,
  opts: { cacheTtlMs: number; pageDelayMs: number; subgraphPageSize: number; previousLastIssuedId: number; previousSalesUnavailable: boolean; now: Date },
): Promise<DclItemSyncResult> {
  const { cacheTtlMs, pageDelayMs, subgraphPageSize, previousLastIssuedId, previousSalesUnavailable, now } = opts
  try {
    // Full owner refresh ensures current holders reflect P2P transfers;
    // Mints use the incremental `lastIssuedId` cursor unless the previous sync had missing sales data.
    const mintCursor = previousSalesUnavailable ? 0 : previousLastIssuedId
    const [nfts, mints, salesResult] = await Promise.all([
      fetchAllSubgraphNfts(contractAddress, itemId, pageDelayMs, subgraphPageSize),
      fetchSubgraphMintsSince(contractAddress, itemId, mintCursor, pageDelayMs, subgraphPageSize),
      fetchAllMarketplaceSales(contractAddress, itemId, pageDelayMs),
    ])

    if (!nfts || !mints) {
      throw new DclHoldersError(502, 'subgraph_unavailable', 'Decentraland Polygon subgraph is temporarily unavailable.')
    }

    const reconciled = reconcileItemData({
      creator: meta.creator,
      nfts,
      mints,
      sales: salesResult.sales,
      salesUnavailable: salesResult.unavailable,
    })

    const maxIssued = reconciled.tokens.reduce((m, t) => (t.issuedId > m ? t.issuedId : m), previousLastIssuedId)

    // Batch-resolve Decentraland profile names for all active holders & buyers
    const walletsToResolve = new Set<string>()
    for (const t of reconciled.tokens) if (!t.isBurned) walletsToResolve.add(t.currentOwner)
    for (const e of reconciled.events) walletsToResolve.add(e.buyerOrRecipient)
    const { profilesUnavailable } = await resolveAndCacheDclProfiles([...walletsToResolve], now)

    const syncedAt = new Date(now.getTime())
    const expiresAt = new Date(now.getTime() + cacheTtlMs)
    const finalStatus: 'ready' | 'partial' = profilesUnavailable || salesResult.unavailable ? 'partial' : 'ready'

    // Persist atomically: replace token ownership snapshot + upsert chronological events
    await db.transaction(async (tx) => {
      await tx.delete(dclItemTokens).where(eq(dclItemTokens.syncId, syncId))
      const TOKEN_CHUNK = 500
      for (let i = 0; i < reconciled.tokens.length; i += TOKEN_CHUNK) {
        const chunk = reconciled.tokens.slice(i, i + TOKEN_CHUNK)
        await tx.insert(dclItemTokens).values(
          chunk.map((t) => ({
            syncId,
            tokenId: t.tokenId,
            issuedId: t.issuedId,
            quantity: t.quantity ?? 1,
            currentOwner: t.currentOwner,
            isBurned: t.isBurned,
            mintedAt: t.mintedAt,
            transferredAt: t.transferredAt,
            soldAt: t.soldAt,
          })),
        )
      }

      for (const ev of reconciled.events) {
        await tx
          .insert(dclItemEvents)
          .values({
            syncId,
            eventKey: ev.eventKey,
            tokenId: ev.tokenId,
            issuedId: ev.issuedId,
            eventType: ev.eventType,
            buyerOrRecipient: ev.buyerOrRecipient,
            sellerOrMinter: ev.sellerOrMinter,
            priceWeiMana: ev.priceWeiMana,
            txHash: ev.txHash,
            occurredAt: ev.occurredAt,
            source: ev.source,
          })
          .onConflictDoUpdate({
            target: [dclItemEvents.syncId, dclItemEvents.eventKey],
            set: {
              eventType: ev.eventType,
              buyerOrRecipient: ev.buyerOrRecipient,
              sellerOrMinter: ev.sellerOrMinter,
              priceWeiMana: ev.priceWeiMana,
              txHash: ev.txHash,
              occurredAt: ev.occurredAt,
              source: ev.source,
            },
          })
      }

      await tx
        .update(dclItemHolderSyncs)
        .set({
          collectionName: meta.collectionName,
          itemName: meta.itemName,
          category: meta.category,
          rarity: meta.rarity,
          thumbnail: meta.thumbnail,
          creator: meta.creator,
          managers: meta.managers,
          maxSupply: meta.maxSupply,
          totalMinted: reconciled.tokens.length,
          burnedCount: reconciled.burnedCount,
          status: finalStatus,
          profilesUnavailable,
          salesUnavailable: salesResult.unavailable,
          lastIssuedId: maxIssued,
          syncedAt,
          expiresAt,
          lastError: null,
          updatedAt: syncedAt,
        })
        .where(eq(dclItemHolderSyncs.id, syncId))
    })

    const snap = await getCachedItemSnapshot(contractAddress, itemId, syncedAt)
    if (!snap) throw new DclHoldersError(500, 'snapshot_missing', 'Synced item snapshot could not be loaded.')
    return snap
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Sync failed'
    await db
      .update(dclItemHolderSyncs)
      .set({
        status: 'failed',
        lastError: msg.slice(0, 400),
        updatedAt: new Date(),
      })
      .where(eq(dclItemHolderSyncs.id, syncId))
    throw err
  }
}

async function executeEvmSync(
  syncId: string,
  network: EvmNftNetwork,
  contractAddress: string,
  itemId: string,
  opts: { cacheTtlMs: number; pageDelayMs: number; now: Date },
): Promise<DclItemSyncResult> {
  const { cacheTtlMs, pageDelayMs, now } = opts
  try {
    const payload = await fetchAndReconcileEvmCollection(fetchImpl, network, contractAddress, itemId, {
      pageDelayMs,
    })
    if (!payload) {
      throw new DclHoldersError(
        502,
        'evm_indexer_unavailable',
        'Unable to load NFT collection transfer/holder data right now. Please try again shortly.',
      )
    }
    if (payload.meta.isErc20) {
      throw new DclHoldersError(
        400,
        'not_an_nft_contract',
        'This contract is an ERC-20 fungible token, not an ERC-721 or ERC-1155 NFT collection.',
      )
    }

    // Batch-resolve Decentraland profile names for all active holders & recipients
    const walletsToResolve = new Set<string>()
    for (const t of payload.tokens) if (!t.isBurned) walletsToResolve.add(t.currentOwner)
    for (const e of payload.events) walletsToResolve.add(e.buyerOrRecipient)
    const { profilesUnavailable } = await resolveAndCacheDclProfiles([...walletsToResolve], now)

    const syncedAt = new Date(now.getTime())
    const expiresAt = new Date(now.getTime() + cacheTtlMs)
    const finalStatus: 'ready' | 'partial' =
      profilesUnavailable || payload.historyIncomplete ? 'partial' : 'ready'

    await db.transaction(async (tx) => {
      await tx.delete(dclItemTokens).where(eq(dclItemTokens.syncId, syncId))
      const TOKEN_CHUNK = 500
      for (let i = 0; i < payload.tokens.length; i += TOKEN_CHUNK) {
        const chunk = payload.tokens.slice(i, i + TOKEN_CHUNK)
        await tx.insert(dclItemTokens).values(
          chunk.map((t) => ({
            syncId,
            tokenId: t.tokenId,
            issuedId: t.issuedId,
            quantity: t.quantity ?? 1,
            currentOwner: t.currentOwner,
            isBurned: t.isBurned,
            mintedAt: t.mintedAt,
            transferredAt: t.transferredAt,
            soldAt: t.soldAt,
          })),
        )
      }

      // Replace events for generic EVM collections so re-syncs always reflect clean transfer history
      await tx.delete(dclItemEvents).where(eq(dclItemEvents.syncId, syncId))
      const EVENT_CHUNK = 500
      for (let i = 0; i < payload.events.length; i += EVENT_CHUNK) {
        const chunk = payload.events.slice(i, i + EVENT_CHUNK)
        await tx
          .insert(dclItemEvents)
          .values(
            chunk.map((ev) => ({
              syncId,
              eventKey: ev.eventKey,
              tokenId: ev.tokenId,
              issuedId: ev.issuedId,
              eventType: ev.eventType,
              buyerOrRecipient: ev.buyerOrRecipient,
              sellerOrMinter: ev.sellerOrMinter,
              priceWeiMana: ev.priceWeiMana,
              txHash: ev.txHash,
              occurredAt: ev.occurredAt,
              source: ev.source,
            })),
          )
          .onConflictDoNothing()
      }

      await tx
        .update(dclItemHolderSyncs)
        .set({
          collectionName: payload.meta.collectionName,
          itemName: payload.meta.itemName,
          category: payload.meta.standard,
          rarity: null,
          thumbnail: payload.meta.thumbnail,
          creator: payload.meta.creator,
          managers: [],
          maxSupply: null,
          totalMinted: payload.totalMinted,
          burnedCount: payload.burnedCount,
          status: finalStatus,
          profilesUnavailable,
          salesUnavailable: payload.historyIncomplete,
          lastIssuedId: 0,
          syncedAt,
          expiresAt,
          lastError: null,
          updatedAt: syncedAt,
        })
        .where(eq(dclItemHolderSyncs.id, syncId))
    })

    const snap = await getCachedItemSnapshot(contractAddress, itemId, syncedAt, network)
    if (!snap) throw new DclHoldersError(500, 'snapshot_missing', 'Synced NFT snapshot could not be loaded.')
    return snap
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Sync failed'
    await db
      .update(dclItemHolderSyncs)
      .set({
        status: 'failed',
        lastError: msg.slice(0, 400),
        updatedAt: new Date(),
      })
      .where(eq(dclItemHolderSyncs.id, syncId))
    throw err
  }
}

/**
 * Ensures a Decentraland Polygon v2 item OR any EVM ERC-721 / ERC-1155 NFT collection's holders &
 * chronological acquisition ledger are synced and cached in Postgres. Deduplicates concurrent calls
 * via a single-flight lock, enforces manual refresh cooldowns, and switches to async background
 * syncing for large-supply items/collections (>1,000 minted).
 */
export async function syncDclItem(
  rawContract: string,
  rawItemId: string,
  opts: SyncItemOptions = {},
): Promise<DclItemSyncResult> {
  const network: HoldersNetwork = normalizeHoldersNetwork(opts.network) ?? 'MATIC'
  const contractAddress = normalizeAddress(rawContract)
  const itemId = String(rawItemId ?? '').trim()
  if (!contractAddress || !isValidItemIdForNetwork(itemId, network)) {
    throw new DclHoldersError(400, 'invalid_item_id', 'Invalid contract address or item ID.')
  }

  const now = opts.now ?? new Date()
  const cacheTtlMs = opts.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
  const refreshCooldownMs = opts.refreshCooldownMs ?? DEFAULT_REFRESH_COOLDOWN_MS
  const inlineThreshold = opts.inlineThreshold ?? DEFAULT_INLINE_SUPPLY_THRESHOLD
  const pageDelayMs = opts.pageDelayMs ?? paceDelayOverrideMs ?? PAGE_PACE_DELAY_MS
  const key = itemKey(contractAddress, itemId, network)

  // Single-flight deduplication: share an already-running sync for the same item/collection
  const running = inFlightSyncs.get(key)
  if (running) {
    if (opts.allowAsync) {
      const current = await getCachedItemSnapshot(contractAddress, itemId, now, network)
      if (current) {
        return { ...current, syncStatus: 'syncing', retryAfterSeconds: 5 }
      }
    }
    return running
  }

  // Register the single-flight promise synchronously before ANY await so concurrent callers
  // never race past `inFlightSyncs.get(key)` and run duplicate metadata/DB syncs.
  let handedOffToBackground = false
  const work: Promise<DclItemSyncResult> = (async () => {
    const existing = await getCachedItemSnapshot(contractAddress, itemId, now, network)

    if (existing && !opts.force && !existing.stale && (existing.syncStatus === 'ready' || existing.syncStatus === 'partial')) {
      return existing
    }

    // Enforce manual refresh cooldown when forcing a refresh on a recently synced item
    if (opts.force && !opts.bypassCooldown && existing) {
      const [syncRow] = await db
        .select({ lastRefreshRequestedAt: dclItemHolderSyncs.lastRefreshRequestedAt, syncedAt: dclItemHolderSyncs.syncedAt })
        .from(dclItemHolderSyncs)
        .where(eq(dclItemHolderSyncs.id, existing.summary.syncId))
        .limit(1)
      const lastRef = syncRow?.lastRefreshRequestedAt ?? syncRow?.syncedAt
      if (lastRef) {
        const elapsed = now.getTime() - lastRef.getTime()
        if (elapsed >= 0 && elapsed < refreshCooldownMs) {
          const retryAfterSeconds = Math.max(1, Math.ceil((refreshCooldownMs - elapsed) / 1000))
          throw new DclHoldersError(
            429,
            'refresh_cooldown',
            `This item was refreshed recently. Try again in ${retryAfterSeconds} seconds.`,
            { retryAfterSeconds },
          )
        }
      }
    }

    // ── Generic EVM ERC-721 / ERC-1155 NFT collection branch ──
    if (isEvmNftNetwork(network)) {
      const meta = await fetchEvmCollectionMetadata(fetchImpl, network, contractAddress, itemId)
      if (!meta) {
        throw new DclHoldersError(404, 'item_not_found', 'NFT contract not found on that network.')
      }
      if (meta.isErc20) {
        throw new DclHoldersError(
          400,
          'not_an_nft_contract',
          'This contract is an ERC-20 fungible token, not an ERC-721 or ERC-1155 NFT collection.',
        )
      }

      const [syncRow] = await db
        .insert(dclItemHolderSyncs)
        .values({
          network,
          contractAddress,
          itemId,
          collectionName: meta.collectionName,
          itemName: meta.itemName,
          category: meta.standard,
          rarity: null,
          thumbnail: meta.thumbnail,
          creator: meta.creator,
          managers: [],
          maxSupply: null,
          status: 'syncing',
          lastRefreshRequestedAt: opts.force ? now : null,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [dclItemHolderSyncs.network, dclItemHolderSyncs.contractAddress, dclItemHolderSyncs.itemId],
          set: {
            collectionName: meta.collectionName,
            itemName: meta.itemName,
            category: meta.standard,
            rarity: null,
            thumbnail: meta.thumbnail,
            creator: meta.creator,
            managers: [],
            maxSupply: null,
            status: 'syncing',
            ...(opts.force ? { lastRefreshRequestedAt: now } : {}),
            updatedAt: now,
          },
        })
        .returning()

      const execPromise = executeEvmSync(syncRow.id, network, contractAddress, itemId, {
        cacheTtlMs,
        pageDelayMs,
        now,
      })

      const estimatedSupply = meta.totalSupply ?? meta.holdersCount ?? existing?.summary.totalMinted ?? 0
      if (opts.allowAsync && estimatedSupply > inlineThreshold) {
        handedOffToBackground = true
        const bg = execPromise.finally(() => {
          if (inFlightSyncs.get(key) === bg) inFlightSyncs.delete(key)
        })
        inFlightSyncs.set(key, bg)
        bg.catch(() => {})
        return {
          syncStatus: 'syncing' as const,
          stale: existing ? existing.stale : true,
          retryAfterSeconds: 5,
          summary: toSummary(syncRow),
          holders: existing?.holders ?? [],
          totalActiveTokens: existing?.totalActiveTokens ?? 0,
          events: existing?.events ?? [],
        }
      }

      return execPromise
    }

    // ── Decentraland Polygon v2 branch (MATIC) ──
    const meta = await fetchItemMetadata(contractAddress, itemId)
    if (!meta) {
      throw new DclHoldersError(404, 'item_not_found', 'Decentraland Polygon item not found.')
    }

    // Upsert the sync row as `syncing` before starting upstream pagination
    const [syncRow] = await db
      .insert(dclItemHolderSyncs)
      .values({
        network: 'MATIC',
        contractAddress,
        itemId,
        collectionName: meta.collectionName,
        itemName: meta.itemName,
        category: meta.category,
        rarity: meta.rarity,
        thumbnail: meta.thumbnail,
        creator: meta.creator,
        managers: meta.managers,
        maxSupply: meta.maxSupply,
        status: 'syncing',
        lastRefreshRequestedAt: opts.force ? now : null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [dclItemHolderSyncs.network, dclItemHolderSyncs.contractAddress, dclItemHolderSyncs.itemId],
        set: {
          collectionName: meta.collectionName,
          itemName: meta.itemName,
          category: meta.category,
          rarity: meta.rarity,
          thumbnail: meta.thumbnail,
          creator: meta.creator,
          managers: meta.managers,
          maxSupply: meta.maxSupply,
          status: 'syncing',
          ...(opts.force ? { lastRefreshRequestedAt: now } : {}),
          updatedAt: now,
        },
      })
      .returning()

    const execPromise = executeSync(syncRow.id, contractAddress, itemId, meta, {
      cacheTtlMs,
      pageDelayMs,
      subgraphPageSize: opts.subgraphPageSize ?? SUBGRAPH_PAGE_SIZE,
      previousLastIssuedId: existing?.summary.lastIssuedId ?? 0,
      previousSalesUnavailable: existing?.summary.salesUnavailable ?? false,
      now,
    })

    // Large-supply items (>1,000 minted) return immediately as `syncing` when async mode is enabled
    const estimatedSupply = meta.totalSupply ?? existing?.summary.totalMinted ?? 0
    if (opts.allowAsync && estimatedSupply > inlineThreshold) {
      handedOffToBackground = true
      const bg = execPromise.finally(() => {
        if (inFlightSyncs.get(key) === bg) inFlightSyncs.delete(key)
      })
      inFlightSyncs.set(key, bg)
      bg.catch(() => {
        // Failure state is persisted in dcl_item_holder_syncs.last_error
      })
      return {
        syncStatus: 'syncing' as const,
        stale: existing ? existing.stale : true,
        retryAfterSeconds: 5,
        summary: toSummary(syncRow),
        holders: existing?.holders ?? [],
        totalActiveTokens: existing?.totalActiveTokens ?? 0,
        events: existing?.events ?? [],
      }
    }

    return execPromise
  })().finally(() => {
    if (!handedOffToBackground && inFlightSyncs.get(key) === work) {
      inFlightSyncs.delete(key)
    }
  })

  inFlightSyncs.set(key, work)
  return work
}

/**
 * Fetches Polygon v2 collections and items created or managed by any of the supplied wallets
 * (reusable by LIV-327 permissions and LIV-328 `/api/dcl/creator/collections`).
 */
export async function fetchCreatorPolygonItems(
  wallets: ReadonlyArray<string>,
  opts: { includeManaged?: boolean } = {},
): Promise<CreatorCollectionItemSummary[]> {
  const unique = [...new Set(wallets.map((w) => normalizeAddress(w)).filter((w): w is string => w !== null))]
  if (unique.length === 0) return []

  const includeManaged = opts.includeManaged ?? true
  const collectionMap = new Map<string, { id: string; name: string | null; creator: string; managers: string[] }>()

  for (const w of unique) {
    const data = await querySubgraph<{
      created?: Array<{ id: string; name?: string; creator: string; managers?: string[] }>
      managed?: Array<{ id: string; name?: string; creator: string; managers?: string[] }>
    }>(
      includeManaged
        ? `query CreatorCollections($w: String!) {
            created: collections(first: 200, where: { creator: $w }, orderBy: createdAt, orderDirection: desc) {
              id name creator managers
            }
            managed: collections(first: 200, where: { managers_contains: [$w] }, orderBy: createdAt, orderDirection: desc) {
              id name creator managers
            }
          }`
        : `query CreatorCollections($w: String!) {
            created: collections(first: 200, where: { creator: $w }, orderBy: createdAt, orderDirection: desc) {
              id name creator managers
            }
          }`,
      { w },
    )
    const rows = [...(data?.created ?? []), ...(data?.managed ?? [])]
    for (const c of rows) {
      const id = normalizeAddress(c.id)
      const creator = normalizeAddress(c.creator)
      if (!id || !creator) continue
      const managers = Array.isArray(c.managers)
        ? c.managers.map((m) => normalizeAddress(m)).filter((m): m is string => m !== null)
        : []
      collectionMap.set(id, { id, name: cleanText(c.name), creator, managers })
    }
  }

  const out: CreatorCollectionItemSummary[] = []
  for (const col of collectionMap.values()) {
    const body = await fetchBoundedJson<{
      data?: Array<{
        itemId?: string
        name?: string
        category?: string
        rarity?: string
        thumbnail?: string
        available?: string | number
        price?: string
        isOnSale?: boolean
      }>
    }>(
      `${DCL_HOLDERS_MARKETPLACE_URL}/v1/items?contractAddress=${encodeURIComponent(col.id)}&first=100`,
      { method: 'GET' },
      MARKETPLACE_TIMEOUT_MS,
    )
    const rows = Array.isArray(body?.data) ? body.data : []
    for (const r of rows) {
      const itemId = typeof r.itemId === 'string' ? r.itemId.trim() : ''
      if (!DECIMAL_UINT_RE.test(itemId)) continue
      const available = parseOptionalInt(r.available)
      out.push({
        network: 'MATIC',
        contractAddress: col.id,
        collectionName: col.name,
        itemId,
        name: cleanText(r.name) ?? `Item #${itemId}`,
        category: r.category === 'wearable' || r.category === 'emote' ? r.category : null,
        rarity: cleanText(r.rarity, 40),
        thumbnail: safeHttpsUrl(r.thumbnail),
        available,
        maxSupply: null,
        totalMinted: null,
        priceWeiMana: typeof r.price === 'string' && /^\d+$/.test(r.price) ? r.price : null,
        creator: col.creator,
        managers: col.managers,
        isOnSale: r.isOnSale === true,
      })
    }
  }

  return out
}
