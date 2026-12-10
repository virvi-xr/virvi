import { and, eq, inArray, sql } from 'drizzle-orm'
import { giveawayMarketplaceApi } from '@virvixr/shared'
import { verifiedWalletsOf } from '../analytics/claims.js'
import { MARKETPLACE_TIMEOUT_MS, readCapped } from '../assistant/show-wearables.js'
import { db } from '../db/connection.js'
import { userAuthMethods, users } from '../db/schema.js'

/**
 * The Collection page (LIV-160): the Decentraland wearables, emotes, NAMEs and land held by an account's
 * verified wallets, from the Decentraland Marketplace API (Ethereum and Polygon), enriched with gift
 * detection (Decentraland Polygon collections subgraph) and sender names (Decentraland profiles + Virvi
 * display names). Read-only and cached; a slow or failing upstream degrades gracefully and never breaks the page.
 */

export const COLLECTION_KINDS = ['wearable', 'emote', 'ens', 'parcel', 'estate'] as const
export type CollectionKind = (typeof COLLECTION_KINDS)[number]

export interface CollectionGift {
  /** Sender wallet address (lower-case). */
  from: string
  /** Decentraland profile name / claimed NAME, if any. */
  dclName: string | null
  /** Virvi display name if the sender also has a Virvi account, if any. */
  virviName: string | null
  /** ISO-8601 timestamp when the gift arrived, if known. */
  at: string | null
  /** How the gift reached the wallet: plain transfer or free direct mint from another wallet. */
  via: 'transfer' | 'mint'
}

export interface CollectionItem {
  id: string
  kind: CollectionKind
  name: string
  image: string | null
  /** Wearables and emotes: common … unique */
  rarity: string | null
  /** Wearables: hat, upper_body …; emotes: dance, …; null otherwise */
  slot: string | null
  network: 'ETHEREUM' | 'MATIC'
  contractAddress: string
  tokenId: string
  /** Which of the account's wallets holds it (lower-case) */
  wallet: string
  /** The item's page on the Decentraland Marketplace */
  url: string
  /** Present when the item arrived as a gift from another wallet (not a mint by self, sale, or own-wallet move). */
  gift?: CollectionGift | null
}

export interface Collection {
  wallets: string[]
  items: CollectionItem[]
  unavailable: string[]
  truncated: string[]
  /** True when the Decentraland transfer subgraph didn't answer, so gift attribution could not be loaded. */
  giftsUnavailable?: boolean
}

export interface SubgraphTransferInfo {
  transferredFrom: string | null
  transferredAt: string | null
  soldAt: string | null
}

export interface SubgraphMintInfo {
  minter: string | null
  timestamp: string | null
  searchPrimarySalePrice: string | null
  searchIsStoreMinter?: boolean | null
  soldAt?: string | null
}

/** Known Decentraland Polygon store/marketplace contracts that mint items on paid checkouts (including MarketplaceV5 / Credits). */
export const DCL_MARKETPLACE_MINTERS: ReadonlySet<string> = new Set([
  '0xe38ef22abe871513555cba89adfe45ab4f548ada', // Polygon MarketplaceV5 / OffChainMarketplace
  '0x214ffc0f0103735728dc66b61a22e4f163e275ae', // Polygon CollectionStore
])

const FIRST = 100
/** Items read per wallet: the first 2,000. */
export const MAX_PER_WALLET = 2000
const SUBGRAPH_PAGE = 1000
const MAX_BYTES = 4 * 1024 * 1024
const CACHE_MS = 5 * 60_000
const PROFILE_CACHE_MS = 15 * 60_000
const PROFILE_BATCH = 50
const MAX_SENDERS = 200
const NAME_MAX = 120
const MARKETPLACE_SITE = 'https://decentraland.org/marketplace'
export const DCL_COLLECTIONS_SUBGRAPH = 'https://subgraph.decentraland.org/collections-matic-mainnet'
export const DCL_PROFILES_API = 'https://peer.decentraland.org/lambdas/profiles'
const ADDRESS = /^0x[0-9a-f]{40}$/
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'
const TOKEN = /^\d{1,90}$/

let fetchImpl: typeof fetch = (...a) => fetch(...a)
const cache = new Map<string, { at: number; items: CollectionItem[]; truncated: boolean }>()
const giftCache = new Map<
  string,
  { at: number; transfers: Map<string, SubgraphTransferInfo>; mints: Map<string, SubgraphMintInfo>; boughtTokens: Set<string> }
>()
const profileCache = new Map<string, { at: number; name: string | null }>()

/** Tests serve the Marketplace, Subgraph and Profiles APIs themselves; null puts the real fetch back and clears caches. */
export function setCollectionFetchForTests(f: typeof fetch | null): void {
  fetchImpl = f ?? ((...a) => fetch(...a))
  cache.clear()
  giftCache.clear()
  profileCache.clear()
}

const clean = (s: string) => s.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX)
const httpsUrl = (v: unknown) => (typeof v === 'string' && /^https:\/\//.test(v) ? v : null)

function secToIso(raw: string | null | undefined): string | null {
  if (!raw || !/^\d+$/.test(raw)) return null
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return null
  // Subgraph timestamps are seconds; handle ms defensively if ever encountered
  const ms = n > 1e12 ? n : n * 1000
  const d = new Date(ms)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/**
 * Classifies whether an NFT arrived as a gift rather than a self-mint, marketplace sale, or move between the
 * user's own linked wallets (LIV-160). Pure function so every case is unit-tested directly.
 */
export function classifyGift(input: {
  ownWallets: ReadonlySet<string>
  transfer?: SubgraphTransferInfo | null
  mint?: SubgraphMintInfo | null
  boughtInSale?: boolean
}): { from: string; at: string | null; via: 'transfer' | 'mint' } | null {
  const { ownWallets, transfer, mint, boughtInSale } = input
  const fromRaw = transfer?.transferredFrom?.toLowerCase() ?? null
  const transferredAtNum = transfer?.transferredAt && /^\d+$/.test(transfer.transferredAt) ? Number(transfer.transferredAt) : null
  const transferSoldAt = transfer?.soldAt && /^\d+$/.test(transfer.soldAt) ? Number(transfer.soldAt) : null
  const mintSoldAt = mint?.soldAt && /^\d+$/.test(mint.soldAt) ? Number(mint.soldAt) : null
  const soldAtNum = transferSoldAt ?? mintSoldAt

  if (fromRaw && ADDRESS.test(fromRaw) && fromRaw !== ZERO_ADDRESS) {
    // Marketplace secondary sale: transferred at or before the recorded sale
    if (soldAtNum !== null && (transferredAtNum === null || soldAtNum >= transferredAtNum)) {
      return null
    }
    // Moved between the user's own linked wallets
    if (ownWallets.has(fromRaw)) {
      return null
    }
    return { from: fromRaw, at: secToIso(transfer?.transferredAt), via: 'transfer' }
  }

  // No post-mint transfer: check if someone else minted it directly to this wallet for free (not a store/marketplace purchase)
  const minter = mint?.minter?.toLowerCase() ?? null
  if (minter && ADDRESS.test(minter) && minter !== ZERO_ADDRESS) {
    if (ownWallets.has(minter)) return null
    if (mint?.searchIsStoreMinter) return null
    if (DCL_MARKETPLACE_MINTERS.has(minter)) return null
    if (boughtInSale) return null
    if (soldAtNum !== null) return null
    const priceRaw = mint?.searchPrimarySalePrice?.trim() ?? ''
    if (priceRaw && priceRaw !== '0') return null
    return { from: minter, at: secToIso(mint?.timestamp), via: 'mint' }
  }

  return null
}

/** One Marketplace row, or null when it isn't a well-formed item of a kind the page shows. */
export function itemFromMarketplace(row: unknown, wallet: string): CollectionItem | null {
  const nft = (row as { nft?: Record<string, unknown> } | null)?.nft
  if (!nft || typeof nft !== 'object') return null
  const kind = nft.category as CollectionKind
  if (!COLLECTION_KINDS.includes(kind)) return null
  const contract = typeof nft.contractAddress === 'string' ? nft.contractAddress.toLowerCase() : ''
  const tokenId = typeof nft.tokenId === 'string' ? nft.tokenId : ''
  if (!ADDRESS.test(contract) || !TOKEN.test(tokenId)) return null
  const network = nft.network === 'ETHEREUM' ? 'ETHEREUM' : nft.network === 'MATIC' ? 'MATIC' : null
  if (!network) return null
  const data = (nft.data && typeof nft.data === 'object' ? nft.data : {}) as Record<string, Record<string, unknown> | undefined>
  const detail = data[kind] ?? {}
  const rarity = typeof detail.rarity === 'string' ? clean(detail.rarity) : null
  const slot = typeof detail.category === 'string' ? clean(detail.category) : null
  const rawName = typeof nft.name === 'string' && nft.name.trim() ? nft.name : kind === 'ens' && typeof detail.subdomain === 'string' ? detail.subdomain : 'Untitled'
  const name = kind === 'ens' ? `${clean(rawName)}.dcl.eth` : clean(rawName)
  return {
    id: `${contract}-${tokenId}`, kind, name, image: httpsUrl(nft.image), rarity, slot, network, contractAddress: contract, tokenId, wallet,
    url: `${MARKETPLACE_SITE}/contracts/${contract}/tokens/${tokenId}`,
  }
}

class MarketplaceDown extends Error {}

async function walletItems(wallet: string): Promise<{ items: CollectionItem[]; truncated: boolean }> {
  const hit = cache.get(wallet)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit
  const base = giveawayMarketplaceApi('polygon')
  const items: CollectionItem[] = []
  let truncated = false
  for (let skip = 0; ; skip += FIRST) {
    if (skip >= MAX_PER_WALLET) { truncated = true; break }
    let res: Response
    try {
      res = await fetchImpl(`${base}/v1/nfts?owner=${wallet}&first=${FIRST}&skip=${skip}&sortBy=newest`, { signal: AbortSignal.timeout(MARKETPLACE_TIMEOUT_MS) })
    } catch {
      throw new MarketplaceDown()
    }
    if (!res.ok) throw new MarketplaceDown()
    const text = await readCapped(res, MAX_BYTES)
    if (text === null) throw new MarketplaceDown()
    let rows: unknown[]
    try {
      const body = JSON.parse(text) as { data?: unknown }
      rows = Array.isArray(body.data) ? body.data : []
    } catch {
      throw new MarketplaceDown()
    }
    for (const r of rows) {
      const item = itemFromMarketplace(r, wallet)
      // The API is asked for this owner; anything else in the answer isn't shown
      if (item && ((r as { nft?: { owner?: unknown } }).nft?.owner as string | undefined)?.toLowerCase() === wallet) items.push(item)
    }
    if (rows.length < FIRST) break
  }
  const entry = { at: Date.now(), items, truncated }
  cache.set(wallet, entry)
  return entry
}

async function fetchWalletBoughtTokens(wallet: string): Promise<Set<string>> {
  const bought = new Set<string>()
  const base = giveawayMarketplaceApi('polygon')
  try {
    const res = await fetchImpl(`${base}/v1/sales?buyer=${wallet}&network=MATIC&first=1000`, {
      signal: AbortSignal.timeout(MARKETPLACE_TIMEOUT_MS),
    })
    if (!res.ok) return bought
    const text = await readCapped(res, MAX_BYTES)
    if (text === null) return bought
    const body = JSON.parse(text) as { data?: unknown }
    for (const row of Array.isArray(body?.data) ? body.data : []) {
      const r = row as Record<string, unknown>
      const contract = typeof r.contractAddress === 'string' ? r.contractAddress.toLowerCase() : ''
      const tokenId = typeof r.tokenId === 'string' ? r.tokenId : ''
      if (ADDRESS.test(contract) && TOKEN.test(tokenId)) {
        bought.add(`${contract}-${tokenId}`)
      }
    }
  } catch {
    // Best-effort secondary check; DCL_MARKETPLACE_MINTERS + soldAt still filter known paid mints
  }
  return bought
}

async function fetchWalletGiftHistory(
  wallet: string,
): Promise<{ transfers: Map<string, SubgraphTransferInfo>; mints: Map<string, SubgraphMintInfo>; boughtTokens: Set<string> } | null> {
  const hit = giftCache.get(wallet)
  if (hit && Date.now() - hit.at < CACHE_MS) {
    return { transfers: hit.transfers, mints: hit.mints, boughtTokens: hit.boughtTokens }
  }

  // Decentraland's collections-matic-mainnet schema does not expose `NFT.transferredFrom`;
  // query `mints` with verified schema fields so direct free mints resolve cleanly without GraphQL errors.
  const query = `query WalletGiftHistory($owner: String!, $first: Int!) {
    mints(first: $first, where: { beneficiary: $owner, searchIsStoreMinter: false }, orderBy: timestamp, orderDirection: desc) {
      minter
      timestamp
      searchPrimarySalePrice
      searchIsStoreMinter
      nft {
        contractAddress
        tokenId
        soldAt
      }
    }
  }`

  let res: Response
  const boughtPromise = fetchWalletBoughtTokens(wallet)
  try {
    res = await fetchImpl(DCL_COLLECTIONS_SUBGRAPH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables: { owner: wallet, first: SUBGRAPH_PAGE } }),
      signal: AbortSignal.timeout(MARKETPLACE_TIMEOUT_MS),
    })
  } catch {
    await boughtPromise.catch(() => {})
    return null
  }
  if (!res.ok) {
    await boughtPromise.catch(() => {})
    return null
  }
  const text = await readCapped(res, MAX_BYTES)
  if (text === null) {
    await boughtPromise.catch(() => {})
    return null
  }

  let data: { nfts?: unknown[]; mints?: unknown[] }
  try {
    const body = JSON.parse(text) as { data?: { nfts?: unknown[]; mints?: unknown[] }; errors?: unknown[] }
    if (!body?.data || (Array.isArray(body.errors) && body.errors.length > 0)) {
      await boughtPromise.catch(() => {})
      return null
    }
    data = body.data
  } catch {
    await boughtPromise.catch(() => {})
    return null
  }

  const transfers = new Map<string, SubgraphTransferInfo>()
  for (const row of Array.isArray(data.nfts) ? data.nfts : []) {
    const r = row as Record<string, unknown>
    const contract = typeof r.contractAddress === 'string' ? r.contractAddress.toLowerCase() : ''
    const tokenId = typeof r.tokenId === 'string' ? r.tokenId : ''
    if (!ADDRESS.test(contract) || !TOKEN.test(tokenId)) continue
    transfers.set(`${contract}-${tokenId}`, {
      transferredFrom: typeof r.transferredFrom === 'string' ? r.transferredFrom.toLowerCase() : null,
      transferredAt: typeof r.transferredAt === 'string' ? r.transferredAt : null,
      soldAt: typeof r.soldAt === 'string' ? r.soldAt : null,
    })
  }

  const mints = new Map<string, SubgraphMintInfo>()
  for (const row of Array.isArray(data.mints) ? data.mints : []) {
    const r = row as Record<string, unknown>
    const nft = r.nft && typeof r.nft === 'object' ? (r.nft as Record<string, unknown>) : null
    const contract = typeof nft?.contractAddress === 'string' ? nft.contractAddress.toLowerCase() : ''
    const tokenId = typeof nft?.tokenId === 'string' ? nft.tokenId : ''
    if (!ADDRESS.test(contract) || !TOKEN.test(tokenId)) continue
    mints.set(`${contract}-${tokenId}`, {
      minter: typeof r.minter === 'string' ? r.minter.toLowerCase() : null,
      timestamp: typeof r.timestamp === 'string' ? r.timestamp : null,
      searchPrimarySalePrice: typeof r.searchPrimarySalePrice === 'string' ? r.searchPrimarySalePrice : null,
      searchIsStoreMinter: typeof r.searchIsStoreMinter === 'boolean' ? r.searchIsStoreMinter : null,
      soldAt: typeof nft?.soldAt === 'string' ? nft.soldAt : null,
    })
  }

  const boughtTokens = await boughtPromise
  giftCache.set(wallet, { at: Date.now(), transfers, mints, boughtTokens })
  return { transfers, mints, boughtTokens }
}

/** Resolves Decentraland profile names (claimed NAME or profile name) for a list of lower-case wallets. */
async function resolveDclProfileNames(addresses: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>()
  const missing: string[] = []
  const now = Date.now()
  for (const addr of addresses.slice(0, MAX_SENDERS)) {
    const hit = profileCache.get(addr)
    if (hit && now - hit.at < PROFILE_CACHE_MS) out.set(addr, hit.name)
    else missing.push(addr)
  }

  for (let i = 0; i < missing.length; i += PROFILE_BATCH) {
    const batch = missing.slice(i, i + PROFILE_BATCH)
    try {
      const res = await fetchImpl(DCL_PROFILES_API, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids: batch }),
        signal: AbortSignal.timeout(MARKETPLACE_TIMEOUT_MS),
      })
      if (!res.ok) continue
      const text = await readCapped(res, MAX_BYTES)
      if (text === null) continue
      const parsed = JSON.parse(text)
      const list = Array.isArray(parsed) ? parsed : []
      const seenInBatch = new Set<string>()
      for (const entry of list) {
        const avatar = (entry as { avatars?: Array<Record<string, unknown>> })?.avatars?.[0]
        if (!avatar || typeof avatar !== 'object') continue
        const rawAddr = typeof avatar.ethAddress === 'string' ? avatar.ethAddress : typeof avatar.userId === 'string' ? avatar.userId : ''
        const addr = rawAddr.toLowerCase()
        if (!ADDRESS.test(addr)) continue
        const rawName =
          typeof avatar.name === 'string' && avatar.name.trim()
            ? avatar.name
            : typeof avatar.unclaimedName === 'string' && avatar.unclaimedName.trim()
              ? avatar.unclaimedName
              : ''
        const name = rawName ? clean(rawName) : null
        profileCache.set(addr, { at: now, name })
        out.set(addr, name)
        seenInBatch.add(addr)
      }
      for (const addr of batch) {
        if (!seenInBatch.has(addr)) {
          profileCache.set(addr, { at: now, name: null })
          out.set(addr, null)
        }
      }
    } catch {
      // Profile resolution is best-effort; UI falls back to shortened address
    }
  }
  return out
}

/** Resolves Virvi display names for sender wallets that belong to Virvi accounts. */
async function resolveVirviSenderNames(addresses: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (addresses.length === 0) return out
  const target = addresses.slice(0, MAX_SENDERS)
  const rows = await db
    .select({ wallet: sql<string>`lower(${userAuthMethods.identifier})`, displayName: users.displayName })
    .from(userAuthMethods)
    .innerJoin(users, eq(users.id, userAuthMethods.userId))
    .where(and(eq(userAuthMethods.type, 'wallet'), inArray(sql`lower(${userAuthMethods.identifier})`, target)))
  for (const r of rows) {
    if (r.wallet && r.displayName && r.displayName.trim()) {
      out.set(r.wallet.toLowerCase(), clean(r.displayName))
    }
  }
  return out
}

/** Everything the account's verified wallets hold, newest first per wallet, with gift attribution. */
export async function collectionFor(userId: string): Promise<Collection> {
  const wallets = (await verifiedWalletsOf(userId)).map((w) => w.toLowerCase())
  if (wallets.length === 0) {
    return { wallets: [], items: [], unavailable: [], truncated: [] }
  }
  const results = await Promise.all(wallets.map(async (w) => {
    try { return { wallet: w, ...(await walletItems(w)) } } catch (err) {
      if (err instanceof MarketplaceDown) return { wallet: w, items: [] as CollectionItem[], truncated: false, down: true }
      throw err
    }
  }))
  // One NFT can't be in two wallets, but the same wallet linked twice must not list it twice
  const seen = new Set<string>()
  const items: CollectionItem[] = []
  for (const r of results) for (const i of r.items) if (!seen.has(i.id)) { seen.add(i.id); items.push({ ...i }) }

  // Enrich MATIC wearables & emotes with gift history (non-blocking: subgraph outage degrades cleanly)
  const maticWallets = [...new Set(items.filter((i) => i.network === 'MATIC').map((i) => i.wallet))]
  let giftsUnavailable = false
  if (maticWallets.length > 0) {
    const ownSet = new Set(wallets)
    const histories = await Promise.all(maticWallets.map(async (w) => ({ wallet: w, history: await fetchWalletGiftHistory(w) })))
    const byWallet = new Map<
      string,
      { transfers: Map<string, SubgraphTransferInfo>; mints: Map<string, SubgraphMintInfo>; boughtTokens: Set<string> }
    >()
    for (const h of histories) {
      if (h.history) byWallet.set(h.wallet, h.history)
      else giftsUnavailable = true
    }

    const rawGifts = new Map<string, { from: string; at: string | null; via: 'transfer' | 'mint' }>()
    const senderSet = new Set<string>()
    for (const item of items) {
      if (item.network !== 'MATIC') continue
      const hist = byWallet.get(item.wallet)
      if (!hist) continue
      const g = classifyGift({
        ownWallets: ownSet,
        transfer: hist.transfers.get(item.id),
        mint: hist.mints.get(item.id),
        boughtInSale: hist.boughtTokens.has(item.id),
      })
      if (g) {
        rawGifts.set(item.id, g)
        senderSet.add(g.from)
      }
    }

    if (senderSet.size > 0) {
      const senders = [...senderSet]
      const [dclNames, virviNames] = await Promise.all([
        resolveDclProfileNames(senders),
        resolveVirviSenderNames(senders),
      ])
      for (const item of items) {
        const g = rawGifts.get(item.id)
        if (!g) continue
        item.gift = {
          from: g.from,
          dclName: dclNames.get(g.from) ?? null,
          virviName: virviNames.get(g.from) ?? null,
          at: g.at,
          via: g.via,
        }
      }
    }
  }

  return {
    wallets,
    items,
    unavailable: results.filter((r) => 'down' in r && r.down).map((r) => r.wallet),
    truncated: results.filter((r) => r.truncated).map((r) => r.wallet),
    ...(giftsUnavailable ? { giftsUnavailable: true } : {}),
  }
}
