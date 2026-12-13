/**
 * Shared DTOs and strict URL/URN parser for Decentraland Item Holders & Buyers Lookup
 * (LIV-324, LIV-327, LIV-328, LIV-329, LIV-330).
 */

export type DclItemEventType = 'primary_sale' | 'creator_mint' | 'airdrop_mint' | 'secondary_sale'
export type DclItemEventSource = 'marketplace_api' | 'subgraph'
export type DclItemAccessRole = 'creator' | 'manager' | 'viewer'
export type DclItemSyncStatus = 'ready' | 'partial' | 'syncing' | 'failed'
export type DclHoldersSort = 'quantity_desc' | 'earliest_asc' | 'latest_desc'
export type DclHistoryHoldingFilter = 'all' | 'holding' | 'sold'

const ADDRESS_RE = /^0x[0-9a-f]{40}$/i
const DECIMAL_UINT_RE = /^\d{1,78}$/

const ALLOWED_MARKETPLACE_HOSTS = new Set([
  'decentraland.org',
  'www.decentraland.org',
  'market.decentraland.org',
])

export interface ParsedDclItemRef {
  network: 'MATIC'
  contractAddress: string
  itemId: string
}

/**
 * Parses a Decentraland Polygon v2 item reference from:
 * - Marketplace URL:
 *   - `https://decentraland.org/marketplace/contracts/0x.../items/0`
 *   - `https://market.decentraland.org/contracts/0x.../items/0`
 * - Item URN: `urn:decentraland:matic:collections-v2:0x...:0`
 * - Shorthand: `0x...:0` or `0x.../0`
 *
 * Rejects non-HTTPS URLs, non-Decentraland hosts, credentials, and malformed addresses/IDs.
 */
export function parseDclItemInput(raw: string | null | undefined): ParsedDclItemRef | null {
  if (typeof raw !== 'string') return null
  const input = raw.trim()
  if (!input || input.length > 512 || /[\u0000-\u001f\u007f]/.test(input)) return null

  // 1. Polygon v2 URN: urn:decentraland:matic:collections-v2:<contract>:<itemId>
  const urnMatch = /^urn:decentraland:matic:collections-v2:(0x[0-9a-f]{40}):(\d{1,78})$/i.exec(input)
  if (urnMatch) {
    return {
      network: 'MATIC',
      contractAddress: urnMatch[1].toLowerCase(),
      itemId: urnMatch[2],
    }
  }

  // 2. Direct shorthand: <contract>:<itemId> or <contract>/<itemId>
  const shortMatch = /^(0x[0-9a-f]{40})[:/](\d{1,78})$/i.exec(input)
  if (shortMatch) {
    return {
      network: 'MATIC',
      contractAddress: shortMatch[1].toLowerCase(),
      itemId: shortMatch[2],
    }
  }

  // 3. Decentraland Marketplace URL (strict HTTPS + allowlisted host, no credentials or custom port)
  const urlMatch =
    /^https:\/\/(decentraland\.org|www\.decentraland\.org|market\.decentraland\.org)\/(?:marketplace\/)?contracts\/(0x[0-9a-f]{40})\/items\/(\d{1,78})\/?(?:[?#].*)?$/i.exec(
      input,
    )
  if (!urlMatch) return null
  if (!ALLOWED_MARKETPLACE_HOSTS.has(urlMatch[1].toLowerCase())) return null
  if (!ADDRESS_RE.test(urlMatch[2]) || !DECIMAL_UINT_RE.test(urlMatch[3])) return null

  return {
    network: 'MATIC',
    contractAddress: urlMatch[2].toLowerCase(),
    itemId: urlMatch[3],
  }
}

export interface DclCreatorCollectionItem {
  network: 'MATIC'
  contractAddress: string
  collectionName: string | null
  itemId: string
  name: string
  category: 'wearable' | 'emote' | null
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

export interface DclCreatorCollectionsResponse {
  hasVerifiedWallet: boolean
  verifiedWallets: string[]
  items: DclCreatorCollectionItem[]
}

export interface DclItemSummaryDto {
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
  totalUniqueHolders: number
  totalActiveTokens: number
  totalPrimarySales: number
  totalMints: number
  status: 'idle' | 'syncing' | 'ready' | 'partial' | 'failed'
  profilesUnavailable: boolean
  salesUnavailable: boolean
  syncedAt: string | null
  expiresAt: string | null
  lastError: string | null
  /** True when the signed-in user holds a verified creator or manager wallet for this collection. */
  canExport: boolean
  accessRole: DclItemAccessRole
}

export interface DclHolderRowDto {
  wallet: string
  dclName: string | null
  hasClaimedName: boolean
  /** Public Virvi Proof handle, populated ONLY when the wallet has an active, public, non-archived Proof binding. */
  proofHandle: string | null
  proofDisplayName: string | null
  quantity: number
  issuedIds: number[]
  firstAcquiredAt: string | null
  latestAcquiredAt: string | null
}

export interface DclHoldersResponse {
  syncStatus: DclItemSyncStatus
  stale: boolean
  retryAfterSeconds?: number
  summary: DclItemSummaryDto
  total: number
  page: number
  limit: number
  totalPages: number
  holders: DclHolderRowDto[]
}

export interface DclHistoryEventDto {
  /** 1-based chronological rank under the active non-search filter (preserved when searching for a specific buyer). */
  rank: number
  eventKey: string
  tokenId: string
  issuedId: number
  eventType: DclItemEventType
  buyer: string
  dclName: string | null
  hasClaimedName: boolean
  /** Public Virvi Proof handle, populated ONLY when the wallet has an active, public, non-archived Proof binding. */
  proofHandle: string | null
  proofDisplayName: string | null
  sellerOrMinter: string | null
  priceWeiMana: string | null
  priceMana: string | null
  txHash: string | null
  occurredAt: string
  source: DclItemEventSource
  stillHoldingToken: boolean
  stillHoldingAny: boolean
  currentOwner: string | null
}

export interface DclHistoryResponse {
  syncStatus: DclItemSyncStatus
  stale: boolean
  retryAfterSeconds?: number
  summary: DclItemSummaryDto
  total: number
  totalBeforeFirstN: number
  page: number
  limit: number
  totalPages: number
  events: DclHistoryEventDto[]
}

export interface DclItemRefreshResponse {
  syncStatus: DclItemSyncStatus
  stale: boolean
  retryAfterSeconds?: number
  summary: DclItemSummaryDto
}

// ── Phase 2 (LIV-332): Allowlist Snapshots & Shareable Eligibility Page ──────

export type DclHolderSnapshotPublicMode = 'checker' | 'list'

export interface DclHolderSnapshotFilterSummary {
  firstN?: number | null
  holding?: DclHistoryHoldingFilter
  from?: string | null
  to?: string | null
  includeFreeMints?: boolean
  includeSecondary?: boolean
  dedupeBuyers?: boolean
  minQuantity?: number
  sort?: DclHoldersSort
  search?: string
}

export interface DclHolderSnapshotDto {
  id: string
  slug: string
  publicPath: string
  title: string
  network: string
  contractAddress: string
  itemId: string
  itemName: string | null
  collectionName: string | null
  thumbnail: string | null
  view: 'holders' | 'history'
  filterSummary: DclHolderSnapshotFilterSummary
  walletCount: number
  isPublic: boolean
  publicMode: DclHolderSnapshotPublicMode
  revokedAt: string | null
  capturedAt: string
  createdAt: string
}

export interface DclPublicSnapshotEntryDto {
  rank: number | null
  quantity: number | null
  walletShort: string
  dclName: string | null
  hasClaimedName: boolean
  proofHandle: string | null
  stillHolding: boolean | null
}

export interface DclPublicSnapshotDto {
  slug: string
  title: string
  network: string
  contractAddress: string
  itemId: string
  itemName: string | null
  collectionName: string | null
  thumbnail: string | null
  view: 'holders' | 'history'
  filterSummary: DclHolderSnapshotFilterSummary
  walletCount: number
  publicMode: DclHolderSnapshotPublicMode
  capturedAt: string
  /** Populated ONLY when creator opted into `publicMode === 'list'` (never includes prices or unshortened wallets). */
  entries?: DclPublicSnapshotEntryDto[]
  entriesTruncated?: boolean
}

export interface DclPublicEligibilityCheckResponse {
  eligible: boolean
  wallet: string
  rank: number | null
  quantity: number | null
  dclName: string | null
  hasClaimedName: boolean
  proofHandle: string | null
  stillHolding: boolean | null
  occurredAt: string | null
  capturedAt: string
  walletCount: number
}

