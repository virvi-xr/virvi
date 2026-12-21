/**
 * Shared DTOs, network registry, and strict URL/URN/contract parser for Item Holders & Buyers Lookup
 * (Decentraland Polygon v2 wearables/emotes + any ERC-721 / ERC-1155 NFT collection on EVM chains).
 */

export type DclItemEventType = 'primary_sale' | 'creator_mint' | 'airdrop_mint' | 'secondary_sale'
export type DclItemEventSource = 'marketplace_api' | 'subgraph' | 'etherscan' | 'blockscout'
export type DclItemAccessRole = 'creator' | 'manager' | 'viewer'
export type DclItemSyncStatus = 'ready' | 'partial' | 'syncing' | 'failed'
export type DclHoldersSort = 'quantity_desc' | 'earliest_asc' | 'latest_desc'
export type DclHistoryHoldingFilter = 'all' | 'holding' | 'sold'

/**
 * Supported lookup networks:
 * - `MATIC`: Decentraland Polygon v2 wearables & emotes (Collections Subgraph + DCL Marketplace API)
 * - `POLYGON`, `ETHEREUM`, `BASE`, `ARBITRUM`, `OPTIMISM`: Any ERC-721 / ERC-1155 NFT collection
 */
export type HoldersNetwork = 'MATIC' | 'POLYGON' | 'ETHEREUM' | 'BASE' | 'ARBITRUM' | 'OPTIMISM'
export type EvmNftNetwork = Exclude<HoldersNetwork, 'MATIC'>

export const HOLDERS_COLLECTION_ITEM_ID = 'all' as const

export interface HoldersNetworkInfo {
  id: HoldersNetwork
  chainId: number
  label: string
  shortLabel: string
  explorerUrl: string
  explorerName: string
  isDclV2: boolean
}

export const HOLDERS_NETWORKS: Readonly<Record<HoldersNetwork, HoldersNetworkInfo>> = {
  MATIC: {
    id: 'MATIC',
    chainId: 137,
    label: 'Decentraland (Polygon)',
    shortLabel: 'Decentraland',
    explorerUrl: 'https://polygonscan.com',
    explorerName: 'Polygonscan',
    isDclV2: true,
  },
  POLYGON: {
    id: 'POLYGON',
    chainId: 137,
    label: 'Polygon',
    shortLabel: 'Polygon',
    explorerUrl: 'https://polygonscan.com',
    explorerName: 'Polygonscan',
    isDclV2: false,
  },
  ETHEREUM: {
    id: 'ETHEREUM',
    chainId: 1,
    label: 'Ethereum',
    shortLabel: 'Ethereum',
    explorerUrl: 'https://etherscan.io',
    explorerName: 'Etherscan',
    isDclV2: false,
  },
  BASE: {
    id: 'BASE',
    chainId: 8453,
    label: 'Base',
    shortLabel: 'Base',
    explorerUrl: 'https://basescan.org',
    explorerName: 'Basescan',
    isDclV2: false,
  },
  ARBITRUM: {
    id: 'ARBITRUM',
    chainId: 42161,
    label: 'Arbitrum',
    shortLabel: 'Arbitrum',
    explorerUrl: 'https://arbiscan.io',
    explorerName: 'Arbiscan',
    isDclV2: false,
  },
  OPTIMISM: {
    id: 'OPTIMISM',
    chainId: 10,
    label: 'Optimism',
    shortLabel: 'Optimism',
    explorerUrl: 'https://optimistic.etherscan.io',
    explorerName: 'Optimism Explorer',
    isDclV2: false,
  },
}

export const HOLDERS_NETWORK_LIST: ReadonlyArray<HoldersNetworkInfo> = [
  HOLDERS_NETWORKS.MATIC,
  HOLDERS_NETWORKS.POLYGON,
  HOLDERS_NETWORKS.ETHEREUM,
  HOLDERS_NETWORKS.BASE,
  HOLDERS_NETWORKS.ARBITRUM,
  HOLDERS_NETWORKS.OPTIMISM,
]

export function normalizeHoldersNetwork(raw: string | null | undefined): HoldersNetwork | null {
  if (typeof raw !== 'string') return null
  const upper = raw.trim().toUpperCase()
  if (upper === 'MATIC' || upper === 'DCL' || upper === 'DECENTRALAND') return 'MATIC'
  if (upper === 'POLYGON' || upper === 'POL' || upper === '137') return 'POLYGON'
  if (upper === 'ETHEREUM' || upper === 'ETH' || upper === 'MAINNET' || upper === '1') return 'ETHEREUM'
  if (upper === 'BASE' || upper === '8453') return 'BASE'
  if (upper === 'ARBITRUM' || upper === 'ARB' || upper === 'ARBITRUM_ONE' || upper === '42161') return 'ARBITRUM'
  if (upper === 'OPTIMISM' || upper === 'OP' || upper === '10') return 'OPTIMISM'
  return null
}

export function isEvmNftNetwork(network: string | null | undefined): network is EvmNftNetwork {
  return (
    network === 'POLYGON' ||
    network === 'ETHEREUM' ||
    network === 'BASE' ||
    network === 'ARBITRUM' ||
    network === 'OPTIMISM'
  )
}

export function getHoldersNetworkInfo(network: string | null | undefined): HoldersNetworkInfo {
  const norm = normalizeHoldersNetwork(network)
  return norm ? HOLDERS_NETWORKS[norm] : HOLDERS_NETWORKS.MATIC
}

const ADDRESS_RE = /^0x[0-9a-f]{40}$/i
const DECIMAL_UINT_RE = /^\d{1,78}$/

const ALLOWED_MARKETPLACE_HOSTS = new Set([
  'decentraland.org',
  'www.decentraland.org',
  'market.decentraland.org',
])

const OPENSEA_CHAIN_MAP: Readonly<Record<string, EvmNftNetwork>> = {
  ethereum: 'ETHEREUM',
  eth: 'ETHEREUM',
  matic: 'POLYGON',
  polygon: 'POLYGON',
  base: 'BASE',
  arbitrum: 'ARBITRUM',
  optimism: 'OPTIMISM',
}

const EXPLORER_HOST_MAP: Readonly<Record<string, EvmNftNetwork>> = {
  'etherscan.io': 'ETHEREUM',
  'www.etherscan.io': 'ETHEREUM',
  'eth.blockscout.com': 'ETHEREUM',
  'polygonscan.com': 'POLYGON',
  'www.polygonscan.com': 'POLYGON',
  'polygon.blockscout.com': 'POLYGON',
  'basescan.org': 'BASE',
  'www.basescan.org': 'BASE',
  'base.blockscout.com': 'BASE',
  'arbiscan.io': 'ARBITRUM',
  'www.arbiscan.io': 'ARBITRUM',
  'arbitrum.blockscout.com': 'ARBITRUM',
  'optimistic.etherscan.io': 'OPTIMISM',
  'optimism.blockscout.com': 'OPTIMISM',
}

export interface ParsedDclItemRef {
  network: 'MATIC'
  contractAddress: string
  itemId: string
}

export interface ParsedNftLookupRef {
  network: HoldersNetwork
  contractAddress: string
  /** Decimal uint item/token ID, or `'all'` for a whole ERC-721 / ERC-1155 collection. */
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

/**
 * Parses either a Decentraland Polygon v2 item OR any EVM ERC-721 / ERC-1155 NFT collection / token ID from:
 * - Decentraland Marketplace URL / Polygon v2 URN
 * - OpenSea URL (`https://opensea.io/assets/<chain>/<contract>[/<tokenId>]` or `/item/...`)
 * - Block explorer URL (`etherscan.io`, `polygonscan.com`, `basescan.org`, `arbiscan.io`, `optimistic.etherscan.io`, `*.blockscout.com`)
 * - Chain-prefixed shorthand (`polygon:0x...`, `ethereum:0x...:42`, `base:0x.../1`)
 * - Raw contract address (`0x...`) or `0x...:<id>` using `preferredNetwork` (defaults to `POLYGON` for bare `0x...` or `MATIC` for `0x...:<id>` when `preferredNetwork` is omitted)
 */
export function parseNftLookupInput(
  raw: string | null | undefined,
  opts?: { preferredNetwork?: HoldersNetwork | null; tokenIdOverride?: string | null },
): ParsedNftLookupRef | null {
  if (typeof raw !== 'string') return null
  const input = raw.trim()
  if (!input || input.length > 512 || /[\u0000-\u001f\u007f]/.test(input)) return null

  const overrideId = typeof opts?.tokenIdOverride === 'string' ? opts.tokenIdOverride.trim() : ''
  if (overrideId && !DECIMAL_UINT_RE.test(overrideId)) return null

  const preferred = opts?.preferredNetwork ?? null

  // 1. Explicit Decentraland Polygon v2 URN
  const urnMatch = /^urn:decentraland:matic:collections-v2:(0x[0-9a-f]{40}):(\d{1,78})$/i.exec(input)
  if (urnMatch) {
    return {
      network: 'MATIC',
      contractAddress: urnMatch[1].toLowerCase(),
      itemId: urnMatch[2],
    }
  }

  // 2. Explicit Decentraland Marketplace URL
  const dclUrlMatch =
    /^https:\/\/(decentraland\.org|www\.decentraland\.org|market\.decentraland\.org)\/(?:marketplace\/)?contracts\/(0x[0-9a-f]{40})\/items\/(\d{1,78})\/?(?:[?#].*)?$/i.exec(
      input,
    )
  if (dclUrlMatch && ALLOWED_MARKETPLACE_HOSTS.has(dclUrlMatch[1].toLowerCase())) {
    return {
      network: 'MATIC',
      contractAddress: dclUrlMatch[2].toLowerCase(),
      itemId: dclUrlMatch[3],
    }
  }

  // 3. Explicit OpenSea URL: https://opensea.io/(assets|item)/<chain>/<contract>(/<tokenId>)?
  const openseaMatch =
    /^https:\/\/(?:www\.)?opensea\.io\/(?:assets|item)\/([a-z0-9_-]+)\/(0x[0-9a-f]{40})(?:\/(\d{1,78}))?\/?(?:[?#].*)?$/i.exec(
      input,
    )
  if (openseaMatch) {
    const net = OPENSEA_CHAIN_MAP[openseaMatch[1].toLowerCase()]
    if (!net) return null
    return {
      network: net,
      contractAddress: openseaMatch[2].toLowerCase(),
      itemId: openseaMatch[3] || overrideId || HOLDERS_COLLECTION_ITEM_ID,
    }
  }

  // 4. Explicit Block Explorer URL (Etherscan / Polygonscan / Basescan / Arbiscan / Optimism / Blockscout)
  // Strict HTTPS, allowlisted host, no credentials or custom port.
  const explorerMatch = /^https:\/\/([a-z0-9.-]+)(\/[^?#]*)?(?:\?([^#]*))?(?:#.*)?$/i.exec(input)
  if (explorerMatch) {
    const host = explorerMatch[1].toLowerCase()
    const pathname = explorerMatch[2] ?? '/'
    const queryStr = explorerMatch[3] ?? ''
    const net = EXPLORER_HOST_MAP[host]
    if (!net) return null

    // /nft/<contract>/<tokenId>
    const nftPath = /^\/nft\/(0x[0-9a-f]{40})(?:\/(\d{1,78}))?\/?$/i.exec(pathname)
    if (nftPath) {
      return {
        network: net,
        contractAddress: nftPath[1].toLowerCase(),
        itemId: nftPath[2] || overrideId || HOLDERS_COLLECTION_ITEM_ID,
      }
    }
    // Blockscout: /token/<contract>/instance/<tokenId>
    const blockscoutInstance = /^\/token\/(0x[0-9a-f]{40})\/instance\/(\d{1,78})\/?$/i.exec(pathname)
    if (blockscoutInstance) {
      return {
        network: net,
        contractAddress: blockscoutInstance[1].toLowerCase(),
        itemId: blockscoutInstance[2],
      }
    }
    // /token/<contract> or /address/<contract> (optional ?a=<tokenId> on Etherscan/Polygonscan)
    const tokenOrAddr = /^\/(?:token|address)\/(0x[0-9a-f]{40})\/?$/i.exec(pathname)
    if (tokenOrAddr) {
      const qsMatch = /(?:^|&)a=(\d{1,78})(?:&|$)/.exec(queryStr)
      const validQsTokenId = qsMatch ? qsMatch[1] : ''
      return {
        network: net,
        contractAddress: tokenOrAddr[1].toLowerCase(),
        itemId: overrideId || validQsTokenId || HOLDERS_COLLECTION_ITEM_ID,
      }
    }
    return null
  }

  // 5. Chain-prefixed shorthand: <chain>:<contract>(:<tokenId>|/<tokenId>)?
  const prefixed = /^([a-z0-9_-]+):(0x[0-9a-f]{40})(?:[:/](\d{1,78}|all))?$/i.exec(input)
  if (prefixed) {
    const net = normalizeHoldersNetwork(prefixed[1])
    if (!net) return null
    const rawToken = prefixed[3]?.toLowerCase()
    if (net === 'MATIC') {
      const itemId = rawToken && DECIMAL_UINT_RE.test(rawToken) ? rawToken : overrideId
      if (!itemId) return null
      return { network: 'MATIC', contractAddress: prefixed[2].toLowerCase(), itemId }
    }
    return {
      network: net,
      contractAddress: prefixed[2].toLowerCase(),
      itemId: rawToken && rawToken !== 'all' ? rawToken : overrideId || HOLDERS_COLLECTION_ITEM_ID,
    }
  }

  // 6. Direct shorthand: <contract>:<id> or <contract>/<id>
  const shortMatch = /^(0x[0-9a-f]{40})[:/](\d{1,78}|all)$/i.exec(input)
  if (shortMatch) {
    const tokenPart = shortMatch[2].toLowerCase()
    const contractAddress = shortMatch[1].toLowerCase()
    if (tokenPart === 'all') {
      const net: HoldersNetwork = preferred && preferred !== 'MATIC' ? preferred : 'POLYGON'
      return { network: net, contractAddress, itemId: HOLDERS_COLLECTION_ITEM_ID }
    }
    const net: HoldersNetwork = preferred ?? 'MATIC'
    return { network: net, contractAddress, itemId: tokenPart }
  }

  // 7. Bare contract address: 0x...
  if (ADDRESS_RE.test(input)) {
    const contractAddress = input.toLowerCase()
    if (preferred === 'MATIC') {
      if (overrideId) {
        return { network: 'MATIC', contractAddress, itemId: overrideId }
      }
      // Bare contract address with no itemId defaults to whole-collection Polygon ERC-721/ERC-1155 lookup
      return { network: 'POLYGON', contractAddress, itemId: HOLDERS_COLLECTION_ITEM_ID }
    }
    return {
      network: preferred ?? 'POLYGON',
      contractAddress,
      itemId: overrideId || HOLDERS_COLLECTION_ITEM_ID,
    }
  }

  return null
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

