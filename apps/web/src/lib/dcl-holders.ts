/**
 * Pure UI helpers for Decentraland Item Holders & Buyers Lookup (LIV-329, LIV-330).
 */

import {
  getHoldersNetworkInfo,
  HOLDERS_COLLECTION_ITEM_ID,
  HOLDERS_NETWORK_LIST,
  HOLDERS_NETWORKS,
  isEvmNftNetwork,
  normalizeHoldersNetwork,
  parseDclItemInput,
  parseNftLookupInput,
  type DclCreatorCollectionItem,
  type DclHistoryEventDto,
  type DclHistoryHoldingFilter,
  type DclHolderRowDto,
  type DclHoldersSort,
  type DclItemEventType,
  type HoldersNetwork,
} from '@virvixr/shared'
import type { MessageKey } from '@/lib/i18n/messages'

export {
  getHoldersNetworkInfo,
  HOLDERS_COLLECTION_ITEM_ID,
  HOLDERS_NETWORK_LIST,
  HOLDERS_NETWORKS,
  isEvmNftNetwork,
  normalizeHoldersNetwork,
  parseDclItemInput,
  parseNftLookupInput,
}
export type { HoldersNetwork }

export interface HoldersFilterState {
  search: string
  minQuantity: number
  sort: DclHoldersSort
  page: number
  limit: number
}

export interface HistoryFilterState {
  from: string
  to: string
  firstN: string
  holding: DclHistoryHoldingFilter
  includeFreeMints: boolean
  includeSecondary: boolean
  dedupeBuyers: boolean
  search: string
  page: number
  limit: number
}

export const DEFAULT_HOLDERS_FILTERS: HoldersFilterState = {
  search: '',
  minQuantity: 1,
  sort: 'quantity_desc',
  page: 1,
  limit: 50,
}

export const DEFAULT_HISTORY_FILTERS: HistoryFilterState = {
  from: '',
  to: '',
  firstN: '',
  holding: 'all',
  // Confirmed product defaults: include all mints (free/airdrop + paid) and unique buyer wallets
  includeFreeMints: true,
  includeSecondary: false,
  dedupeBuyers: true,
  search: '',
  page: 1,
  limit: 50,
}

export function buildHoldersQueryString(
  f: Partial<HoldersFilterState>,
  network?: HoldersNetwork | null,
): string {
  const sp = new URLSearchParams()
  if (network && network !== 'MATIC') sp.set('network', network)
  if (f.search?.trim()) sp.set('search', f.search.trim())
  if (f.minQuantity && f.minQuantity > 1) sp.set('minQuantity', String(f.minQuantity))
  if (f.sort && f.sort !== 'quantity_desc') sp.set('sort', f.sort)
  if (f.page && f.page > 1) sp.set('page', String(f.page))
  if (f.limit && f.limit !== 50) sp.set('limit', String(f.limit))
  const s = sp.toString()
  return s ? `?${s}` : ''
}

export function buildHistoryQueryString(
  f: Partial<HistoryFilterState>,
  network?: HoldersNetwork | null,
): string {
  const sp = new URLSearchParams()
  if (network && network !== 'MATIC') sp.set('network', network)
  if (f.from?.trim()) sp.set('from', f.from.trim())
  if (f.to?.trim()) sp.set('to', f.to.trim())
  if (f.firstN?.trim() && /^\d+$/.test(f.firstN.trim()) && Number(f.firstN.trim()) > 0) {
    sp.set('firstN', f.firstN.trim())
  }
  if (f.holding && f.holding !== 'all') sp.set('holding', f.holding)
  if (f.includeFreeMints !== undefined) sp.set('includeFreeMints', String(f.includeFreeMints))
  if (f.includeSecondary !== undefined) sp.set('includeSecondary', String(f.includeSecondary))
  if (f.dedupeBuyers !== undefined) sp.set('dedupeBuyers', String(f.dedupeBuyers))
  if (f.search?.trim()) sp.set('search', f.search.trim())
  if (f.page && f.page > 1) sp.set('page', String(f.page))
  if (f.limit && f.limit !== 50) sp.set('limit', String(f.limit))
  const s = sp.toString()
  return s ? `?${s}` : ''
}

export function buildExportCsvPath(
  contractAddress: string,
  itemId: string,
  view: 'holders' | 'history',
  holdersFilters: HoldersFilterState,
  historyFilters: HistoryFilterState,
  network?: HoldersNetwork | null,
): string {
  const sp = new URLSearchParams()
  if (network && network !== 'MATIC') sp.set('network', network)
  sp.set('view', view)
  if (view === 'holders') {
    if (holdersFilters.search.trim()) sp.set('search', holdersFilters.search.trim())
    if (holdersFilters.minQuantity > 1) sp.set('minQuantity', String(holdersFilters.minQuantity))
    if (holdersFilters.sort !== 'quantity_desc') sp.set('sort', holdersFilters.sort)
  } else {
    if (historyFilters.from.trim()) sp.set('from', historyFilters.from.trim())
    if (historyFilters.to.trim()) sp.set('to', historyFilters.to.trim())
    if (historyFilters.firstN.trim() && /^\d+$/.test(historyFilters.firstN.trim()) && Number(historyFilters.firstN.trim()) > 0) {
      sp.set('firstN', historyFilters.firstN.trim())
    }
    if (historyFilters.holding !== 'all') sp.set('holding', historyFilters.holding)
    sp.set('includeFreeMints', String(historyFilters.includeFreeMints))
    sp.set('includeSecondary', String(historyFilters.includeSecondary))
    sp.set('dedupeBuyers', String(historyFilters.dedupeBuyers))
    if (historyFilters.search.trim()) sp.set('search', historyFilters.search.trim())
  }
  return `/api/dcl/items/${encodeURIComponent(contractAddress)}/${encodeURIComponent(itemId)}/export.csv?${sp.toString()}`
}

export function extractUniqueWalletsFromHolders(rows: ReadonlyArray<DclHolderRowDto>): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const r of rows) {
    const w = r.wallet.toLowerCase()
    if (seen.has(w)) continue
    seen.add(w)
    out.push(w)
  }
  return out
}

export function extractUniqueWalletsFromHistory(rows: ReadonlyArray<DclHistoryEventDto>): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const r of rows) {
    const w = r.buyer.toLowerCase()
    if (seen.has(w)) continue
    seen.add(w)
    out.push(w)
  }
  return out
}

export function shortAddress(addr: string): string {
  if (!addr || addr.length < 12) return addr
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`
}

export function polygonscanAddressUrl(addr: string): string {
  return `https://polygonscan.com/address/${encodeURIComponent(addr)}`
}

export function polygonscanTxUrl(txHash: string): string {
  return `https://polygonscan.com/tx/${encodeURIComponent(txHash)}`
}

export function explorerAddressUrl(network: string | null | undefined, addr: string): string {
  const info = getHoldersNetworkInfo(network)
  return `${info.explorerUrl}/address/${encodeURIComponent(addr)}`
}

export function explorerTxUrl(network: string | null | undefined, txHash: string): string {
  const info = getHoldersNetworkInfo(network)
  return `${info.explorerUrl}/tx/${encodeURIComponent(txHash)}`
}

export function explorerTokenUrl(
  network: string | null | undefined,
  contractAddress: string,
  itemId?: string | null,
): string {
  const info = getHoldersNetworkInfo(network)
  if (itemId && itemId !== HOLDERS_COLLECTION_ITEM_ID) {
    return `${info.explorerUrl}/nft/${encodeURIComponent(contractAddress)}/${encodeURIComponent(itemId)}`
  }
  return `${info.explorerUrl}/token/${encodeURIComponent(contractAddress)}`
}

export function dclMarketplaceItemUrl(contractAddress: string, itemId: string): string {
  return `https://decentraland.org/marketplace/contracts/${encodeURIComponent(contractAddress)}/items/${encodeURIComponent(itemId)}`
}

export function groupCreatorItemsByCollection(
  items: ReadonlyArray<DclCreatorCollectionItem>,
): Array<{ contractAddress: string; collectionName: string; items: DclCreatorCollectionItem[] }> {
  const map = new Map<string, { contractAddress: string; collectionName: string; items: DclCreatorCollectionItem[] }>()
  for (const item of items) {
    const existing = map.get(item.contractAddress)
    if (existing) {
      existing.items.push(item)
    } else {
      map.set(item.contractAddress, {
        contractAddress: item.contractAddress,
        collectionName: item.collectionName || shortAddress(item.contractAddress),
        items: [item],
      })
    }
  }
  return [...map.values()]
}

export function eventTypeLabelKey(eventType: DclItemEventType): MessageKey {
  switch (eventType) {
    case 'primary_sale':
      return 'itemHolders.eventPrimarySale'
    case 'creator_mint':
      return 'itemHolders.eventCreatorMint'
    case 'airdrop_mint':
      return 'itemHolders.eventAirdropMint'
    case 'secondary_sale':
      return 'itemHolders.eventSecondarySale'
  }
}

export function itemHoldersErrorKey(code: string | undefined): MessageKey {
  switch (code) {
    case 'invalid_item_id':
    case 'invalid_item_url':
    case 'invalid_network':
      return 'itemHolders.errInvalidItem'
    case 'not_an_nft_contract':
      return 'itemHolders.errNotNftContract'
    case 'item_not_found':
      return 'itemHolders.errNotFound'
    case 'creator_wallet_required':
      return 'itemHolders.errCreatorWalletRequired'
    case 'refresh_cooldown':
      return 'itemHolders.errRefreshCooldown'
    case 'account_required':
      return 'itemHolders.errAccountRequired'
    case 'invalid_date':
    case 'invalid_date_range':
      return 'itemHolders.errInvalidDateRange'
    case 'invalid_first_n':
      return 'itemHolders.errInvalidFirstN'
    case 'sync_in_progress':
      return 'itemHolders.errSyncInProgress'
    default:
      return 'itemHolders.errGeneric'
  }
}

export function rarityBadgeClass(rarity: string | null | undefined): string {
  switch ((rarity ?? '').toLowerCase()) {
    case 'unique':
      return 'border-amber-500/50 bg-amber-500/15 text-amber-200'
    case 'mythic':
      return 'border-fuchsia-500/50 bg-fuchsia-500/15 text-fuchsia-200'
    case 'exotic':
      return 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
    case 'legendary':
      return 'border-purple-500/50 bg-purple-500/15 text-purple-200'
    case 'epic':
      return 'border-blue-500/50 bg-blue-500/15 text-blue-200'
    case 'rare':
      return 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
    case 'uncommon':
      return 'border-orange-500/50 bg-orange-500/15 text-orange-200'
    default:
      return 'border-gray-600 bg-gray-800 text-gray-300'
  }
}
