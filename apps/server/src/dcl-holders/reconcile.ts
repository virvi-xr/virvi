/**
 * Pure reconciliation, MANA formatting, and holder-aggregation helpers for
 * Decentraland Item Holders Lookup (LIV-324 / LIV-326).
 *
 * Follows the accepted ADR (`docs/superpowers/specs/2026-12-10-dcl-item-holders-data-source-adr.md`):
 * - `tokenId` is a 256-bit ERC721CollectionV2 decimal string (never JS `number` or SQL `BIGINT`).
 * - Joins subgraph `mints` + Marketplace API `/v1/sales` on `(contractAddress, tokenId)` so modern
 *   Polygon MarketplaceV5 / Credits purchases retain exact MANA checkout prices while free creator
 *   mints and giveaways remain clearly classified.
 */

export const ADDRESS_RE = /^0x[0-9a-f]{40}$/i
export const DECIMAL_UINT_RE = /^\d{1,78}$/

export const BURN_ADDRESSES: ReadonlySet<string> = new Set([
  '0x0000000000000000000000000000000000000000',
  '0x000000000000000000000000000000000000dead',
])

/** Known Decentraland Polygon store/marketplace contracts that mint items on paid primary checkouts. */
export const DCL_KNOWN_STORE_MINTERS: ReadonlySet<string> = new Set([
  '0xe38ef22abe871513555cba89adfe45ab4f548ada', // Polygon MarketplaceV5 / OffChainMarketplace
  '0x214ffc0f0103735728dc66b61a22e4f163e275ae', // Polygon legacy CollectionStore
])

export type DclItemEventType = 'primary_sale' | 'creator_mint' | 'airdrop_mint' | 'secondary_sale'
export type DclItemEventSource = 'marketplace_api' | 'subgraph' | 'etherscan' | 'blockscout'

export interface RawSubgraphNft {
  tokenId: string
  issuedId: string | number
  owner: { address: string } | string
  createdAt?: string | null
  soldAt?: string | null
  transferredAt?: string | null
}

export interface RawSubgraphMint {
  searchTokenId?: string | null
  tokenId?: string | null
  searchIssuedId?: string | number | null
  issuedId?: string | number | null
  beneficiary: string
  minter: string
  timestamp: string
  searchPrimarySalePrice?: string | null
  searchIsStoreMinter?: boolean | null
}

export interface RawMarketplaceSale {
  id: string
  itemId?: string | null
  contractAddress?: string | null
  buyer: string
  seller?: string | null
  price?: string | null
  timestamp: number | string
  tokenId: string
  txHash?: string | null
  type: 'mint' | 'order' | 'bid' | string
}

export interface ReconciledToken {
  tokenId: string
  issuedId: number
  /** Number of copies represented by this row (1 for ERC-721 / DCL v2; exact balance for ERC-1155). */
  quantity?: number
  currentOwner: string
  isBurned: boolean
  mintedAt: Date | null
  transferredAt: Date | null
  soldAt: Date | null
}

export interface ReconciledEvent {
  eventKey: string
  tokenId: string
  issuedId: number
  eventType: DclItemEventType
  buyerOrRecipient: string
  sellerOrMinter: string | null
  priceWeiMana: string | null
  txHash: string | null
  occurredAt: Date
  source: DclItemEventSource
}

export interface DclProfileInfo {
  dclName: string | null
  hasClaimedName: boolean
}

export interface AggregatedHolder {
  wallet: string
  dclName: string | null
  hasClaimedName: boolean
  quantity: number
  issuedIds: number[]
  firstAcquiredAt: string | null
  latestAcquiredAt: string | null
}

export interface AnnotatedHistoryEvent {
  eventKey: string
  tokenId: string
  issuedId: number
  eventType: DclItemEventType
  buyer: string
  dclName: string | null
  hasClaimedName: boolean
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

export function normalizeAddress(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().toLowerCase()
  return ADDRESS_RE.test(trimmed) ? trimmed : null
}

export function isBurnAddress(addr: string | null | undefined): boolean {
  return Boolean(addr && BURN_ADDRESSES.has(addr.toLowerCase()))
}

export function parseEpochDate(raw: string | number | null | undefined): Date | null {
  if (raw === null || raw === undefined || raw === '') return null
  const n = typeof raw === 'number' ? raw : /^\d+$/.test(String(raw).trim()) ? Number(raw) : NaN
  if (!Number.isFinite(n) || n <= 0) return null
  const ms = n > 1e12 ? n : n * 1000
  const d = new Date(ms)
  return Number.isNaN(d.getTime()) ? null : d
}

export function parseIssuedId(raw: string | number | null | undefined): number {
  if (raw === null || raw === undefined) return 0
  const n = typeof raw === 'number' ? raw : /^\d+$/.test(String(raw).trim()) ? Number(raw) : 0
  return Number.isSafeInteger(n) && n >= 0 ? n : 0
}

/**
 * Formats an exact 18-decimal wei MANA string into a concise decimal string (up to 4 fractional digits,
 * trimming trailing zeroes). Pure BigInt math — never loses precision on large wei values.
 */
export function formatWeiMana(wei: string | null | undefined): string | null {
  if (!wei || !/^\d+$/.test(wei.trim())) return null
  const val = BigInt(wei.trim())
  const base = 10n ** 18n
  const whole = val / base
  const frac = val % base
  if (frac === 0n) return whole.toString()
  const fracStr = frac.toString().padStart(18, '0').slice(0, 4).replace(/0+$/, '')
  return fracStr ? `${whole.toString()}.${fracStr}` : whole.toString()
}

function isPositiveWei(raw: string | null | undefined): boolean {
  if (!raw || !/^\d+$/.test(raw.trim())) return false
  return BigInt(raw.trim()) > 0n
}

const EVENT_TYPE_ORDER: Record<DclItemEventType, number> = {
  creator_mint: 0,
  airdrop_mint: 1,
  primary_sale: 2,
  secondary_sale: 3,
}

/**
 * Reconciles raw subgraph `nfts` + `mints` and Marketplace API `/v1/sales` into authoritative
 * current token ownership and a deterministic chronological acquisition ledger.
 */
export function reconcileItemData(input: {
  creator: string | null
  nfts: RawSubgraphNft[]
  mints: RawSubgraphMint[]
  sales: RawMarketplaceSale[]
  salesUnavailable?: boolean
}): { tokens: ReconciledToken[]; events: ReconciledEvent[]; burnedCount: number } {
  const creator = normalizeAddress(input.creator)

  // 1. Authoritative per-token current ownership
  const tokenMap = new Map<string, ReconciledToken>()
  for (const row of input.nfts) {
    const tokenId = typeof row.tokenId === 'string' ? row.tokenId.trim() : ''
    if (!DECIMAL_UINT_RE.test(tokenId)) continue
    const ownerRaw = typeof row.owner === 'string' ? row.owner : row.owner?.address
    const currentOwner = normalizeAddress(ownerRaw)
    if (!currentOwner) continue
    const issuedId = parseIssuedId(row.issuedId)
    tokenMap.set(tokenId, {
      tokenId,
      issuedId,
      currentOwner,
      isBurned: isBurnAddress(currentOwner),
      mintedAt: parseEpochDate(row.createdAt),
      transferredAt: parseEpochDate(row.transferredAt),
      soldAt: parseEpochDate(row.soldAt),
    })
  }

  const tokens = [...tokenMap.values()].sort((a, b) => a.issuedId - b.issuedId || a.tokenId.localeCompare(b.tokenId))
  const burnedCount = tokens.filter((t) => t.isBurned).length

  // 2. Index Marketplace API sales by tokenId (mint primary sales vs secondary order/bid sales)
  const primarySaleByToken = new Map<string, RawMarketplaceSale>()
  const secondarySales: RawMarketplaceSale[] = []
  for (const s of input.sales) {
    const tokenId = typeof s.tokenId === 'string' ? s.tokenId.trim() : ''
    if (!DECIMAL_UINT_RE.test(tokenId)) continue
    if (!normalizeAddress(s.buyer)) continue
    if (s.type === 'mint') {
      if (!primarySaleByToken.has(tokenId)) primarySaleByToken.set(tokenId, s)
    } else if (s.type === 'order' || s.type === 'bid') {
      secondarySales.push(s)
    }
  }

  // 3. Reconcile primary acquisition events from subgraph mints + Marketplace API mint sales
  const eventMap = new Map<string, ReconciledEvent>()
  const seenMintTokens = new Set<string>()

  for (const m of input.mints) {
    const tokenId = String(m.searchTokenId ?? m.tokenId ?? '').trim()
    if (!DECIMAL_UINT_RE.test(tokenId)) continue
    const beneficiary = normalizeAddress(m.beneficiary)
    const minter = normalizeAddress(m.minter)
    if (!beneficiary) continue
    seenMintTokens.add(tokenId)

    const token = tokenMap.get(tokenId)
    const issuedId = parseIssuedId(m.searchIssuedId ?? m.issuedId ?? token?.issuedId)
    const matchedSale = primarySaleByToken.get(tokenId)
    const eventKey = `mint:${tokenId}`

    if (matchedSale) {
      const buyer = normalizeAddress(matchedSale.buyer) ?? beneficiary
      const seller = normalizeAddress(matchedSale.seller) ?? creator ?? minter
      const occurredAt = parseEpochDate(matchedSale.timestamp) ?? parseEpochDate(m.timestamp) ?? token?.mintedAt ?? new Date(0)
      eventMap.set(eventKey, {
        eventKey,
        tokenId,
        issuedId,
        eventType: 'primary_sale',
        buyerOrRecipient: buyer,
        sellerOrMinter: seller,
        priceWeiMana: matchedSale.price && /^\d+$/.test(matchedSale.price) ? matchedSale.price : null,
        txHash: typeof matchedSale.txHash === 'string' && matchedSale.txHash.trim() ? matchedSale.txHash.trim().toLowerCase() : null,
        occurredAt,
        source: 'marketplace_api',
      })
      continue
    }

    const isKnownStore = Boolean(m.searchIsStoreMinter || (minter && DCL_KNOWN_STORE_MINTERS.has(minter)))
    const hasSubgraphPrice = isPositiveWei(m.searchPrimarySalePrice)
    const occurredAt = parseEpochDate(m.timestamp) ?? token?.mintedAt ?? new Date(0)

    if (isKnownStore || hasSubgraphPrice) {
      // Paid primary sale (legacy CollectionStore or MarketplaceV5 when /v1/sales was unavailable)
      eventMap.set(eventKey, {
        eventKey,
        tokenId,
        issuedId,
        eventType: 'primary_sale',
        buyerOrRecipient: beneficiary,
        sellerOrMinter: creator ?? minter,
        priceWeiMana: hasSubgraphPrice ? m.searchPrimarySalePrice!.trim() : null,
        txHash: null,
        occurredAt,
        source: 'subgraph',
      })
    } else if (creator && minter === creator) {
      eventMap.set(eventKey, {
        eventKey,
        tokenId,
        issuedId,
        eventType: 'creator_mint',
        buyerOrRecipient: beneficiary,
        sellerOrMinter: minter,
        priceWeiMana: null,
        txHash: null,
        occurredAt,
        source: 'subgraph',
      })
    } else {
      eventMap.set(eventKey, {
        eventKey,
        tokenId,
        issuedId,
        eventType: 'airdrop_mint',
        buyerOrRecipient: beneficiary,
        sellerOrMinter: minter,
        priceWeiMana: null,
        txHash: null,
        occurredAt,
        source: 'subgraph',
      })
    }
  }

  // Fallback: any /v1/sales mint row whose token wasn't returned in subgraph mints (subgraph lag)
  for (const [tokenId, sale] of primarySaleByToken) {
    if (seenMintTokens.has(tokenId)) continue
    const buyer = normalizeAddress(sale.buyer)
    if (!buyer) continue
    const token = tokenMap.get(tokenId)
    const eventKey = `mint:${tokenId}`
    eventMap.set(eventKey, {
      eventKey,
      tokenId,
      issuedId: token?.issuedId ?? 0,
      eventType: 'primary_sale',
      buyerOrRecipient: buyer,
      sellerOrMinter: normalizeAddress(sale.seller) ?? creator,
      priceWeiMana: sale.price && /^\d+$/.test(sale.price) ? sale.price : null,
      txHash: typeof sale.txHash === 'string' && sale.txHash.trim() ? sale.txHash.trim().toLowerCase() : null,
      occurredAt: parseEpochDate(sale.timestamp) ?? token?.mintedAt ?? new Date(0),
      source: 'marketplace_api',
    })
  }

  // 4. Add secondary Marketplace sales (order / bid)
  for (const sale of secondarySales) {
    const tokenId = sale.tokenId.trim()
    const buyer = normalizeAddress(sale.buyer)
    if (!buyer) continue
    const token = tokenMap.get(tokenId)
    const saleId = String(sale.id || `${tokenId}-${sale.timestamp}`).trim()
    const eventKey = `sale:${saleId}`
    eventMap.set(eventKey, {
      eventKey,
      tokenId,
      issuedId: token?.issuedId ?? 0,
      eventType: 'secondary_sale',
      buyerOrRecipient: buyer,
      sellerOrMinter: normalizeAddress(sale.seller),
      priceWeiMana: sale.price && /^\d+$/.test(sale.price) ? sale.price : null,
      txHash: typeof sale.txHash === 'string' && sale.txHash.trim() ? sale.txHash.trim().toLowerCase() : null,
      occurredAt: parseEpochDate(sale.timestamp) ?? new Date(0),
      source: 'marketplace_api',
    })
  }

  // 5. Deterministic chronological sort: occurredAt ASC, issuedId ASC, eventType order, eventKey
  const events = [...eventMap.values()].sort((a, b) => {
    const tDiff = a.occurredAt.getTime() - b.occurredAt.getTime()
    if (tDiff !== 0) return tDiff
    if (a.issuedId !== b.issuedId) return a.issuedId - b.issuedId
    const typeDiff = EVENT_TYPE_ORDER[a.eventType] - EVENT_TYPE_ORDER[b.eventType]
    if (typeDiff !== 0) return typeDiff
    return a.eventKey.localeCompare(b.eventKey)
  })

  return { tokens, events, burnedCount }
}

/**
 * Aggregates active (non-burned) tokens by current owner wallet with Decentraland profile metadata.
 */
export function aggregateHolders(
  tokens: ReadonlyArray<Pick<ReconciledToken, 'issuedId' | 'quantity' | 'currentOwner' | 'isBurned' | 'mintedAt' | 'transferredAt'>>,
  profiles: ReadonlyMap<string, DclProfileInfo>,
): { holders: AggregatedHolder[]; totalActiveTokens: number; burnedCount: number } {
  const byOwner = new Map<
    string,
    { quantity: number; issuedIds: number[]; seenIssued: Set<number>; firstMs: number | null; latestMs: number | null }
  >()
  let totalActiveTokens = 0
  let burnedCount = 0

  for (const t of tokens) {
    const qty = typeof t.quantity === 'number' && Number.isSafeInteger(t.quantity) && t.quantity > 0 ? t.quantity : 1
    if (t.isBurned || isBurnAddress(t.currentOwner)) {
      burnedCount += qty
      continue
    }
    totalActiveTokens += qty
    const owner = t.currentOwner.toLowerCase()
    const acq = (t.transferredAt ?? t.mintedAt)?.getTime() ?? null
    let rec = byOwner.get(owner)
    if (!rec) {
      rec = { quantity: 0, issuedIds: [], seenIssued: new Set(), firstMs: acq, latestMs: acq }
      byOwner.set(owner, rec)
    }
    rec.quantity += qty
    if (t.issuedId > 0 && !rec.seenIssued.has(t.issuedId)) {
      rec.seenIssued.add(t.issuedId)
      rec.issuedIds.push(t.issuedId)
    }
    if (acq !== null) {
      if (rec.firstMs === null || acq < rec.firstMs) rec.firstMs = acq
      if (rec.latestMs === null || acq > rec.latestMs) rec.latestMs = acq
    }
  }

  const holders: AggregatedHolder[] = []
  for (const [wallet, rec] of byOwner) {
    rec.issuedIds.sort((a, b) => a - b)
    const p = profiles.get(wallet)
    holders.push({
      wallet,
      dclName: p?.dclName ?? null,
      hasClaimedName: p?.hasClaimedName ?? false,
      quantity: rec.quantity,
      issuedIds: rec.issuedIds,
      firstAcquiredAt: rec.firstMs !== null ? new Date(rec.firstMs).toISOString() : null,
      latestAcquiredAt: rec.latestMs !== null ? new Date(rec.latestMs).toISOString() : null,
    })
  }

  holders.sort((a, b) => b.quantity - a.quantity || (a.issuedIds[0] ?? 0) - (b.issuedIds[0] ?? 0) || a.wallet.localeCompare(b.wallet))
  return { holders, totalActiveTokens, burnedCount }
}

/**
 * Annotates chronological acquisition events with dynamic `stillHoldingToken` & `stillHoldingAny`
 * flags computed against current on-chain token ownership, plus Decentraland names.
 */
export function annotateEventsWithHolding(
  events: ReadonlyArray<ReconciledEvent>,
  tokens: ReadonlyArray<Pick<ReconciledToken, 'tokenId' | 'quantity' | 'currentOwner' | 'isBurned'>>,
  profiles: ReadonlyMap<string, DclProfileInfo>,
): AnnotatedHistoryEvent[] {
  const ownerByToken = new Map<string, { owner: string; isBurned: boolean }>()
  // For ERC-1155 rows (`tokenId` stored as `${rawTokenId}:${owner}`), track active `(rawTokenId, owner)` pairs.
  const erc1155Active = new Set<string>()
  const activeHolders = new Set<string>()
  for (const t of tokens) {
    const owner = t.currentOwner.toLowerCase()
    const qty = typeof t.quantity === 'number' && Number.isSafeInteger(t.quantity) ? t.quantity : 1
    const burned = t.isBurned || isBurnAddress(owner) || qty <= 0
    if (t.tokenId.includes(':')) {
      if (!burned) {
        const sep = t.tokenId.indexOf(':')
        const rawTok = t.tokenId.slice(0, sep)
        erc1155Active.add(`${rawTok}:${owner}`)
        activeHolders.add(owner)
      }
    } else {
      ownerByToken.set(t.tokenId, { owner, isBurned: burned })
      if (!burned) activeHolders.add(owner)
    }
  }

  return events.map((ev) => {
    const buyer = ev.buyerOrRecipient.toLowerCase()
    const tok = ownerByToken.get(ev.tokenId)
    const holdsErc1155 = erc1155Active.has(`${ev.tokenId}:${buyer}`)
    const p = profiles.get(buyer)
    return {
      eventKey: ev.eventKey,
      tokenId: ev.tokenId,
      issuedId: ev.issuedId,
      eventType: ev.eventType,
      buyer,
      dclName: p?.dclName ?? null,
      hasClaimedName: p?.hasClaimedName ?? false,
      sellerOrMinter: ev.sellerOrMinter,
      priceWeiMana: ev.priceWeiMana,
      priceMana: formatWeiMana(ev.priceWeiMana),
      txHash: ev.txHash,
      occurredAt: ev.occurredAt.toISOString(),
      source: ev.source,
      stillHoldingToken: holdsErc1155 || Boolean(tok && !tok.isBurned && tok.owner === buyer),
      stillHoldingAny: activeHolders.has(buyer),
      currentOwner: tok?.owner ?? (holdsErc1155 ? buyer : null),
    }
  })
}
