import { fetch as undiciFetch } from 'undici'
import { config } from '../../config.js'
import { guardedAgent } from '../../net/public-agent.js'
import { WELCOME_DROP_MIN_AGE_MS } from './identifiers.js'

/**
 * Older-wallet eligibility check for the Virvi Proof Welcome Drop (LIV-294).
 *
 * A verified Ethereum wallet qualifies via the "older wallet" route if EITHER:
 * 1. It sent an outgoing transaction itself (`from === wallet`, not failed) on Ethereum mainnet
 *    (chainId 1) or Polygon PoS mainnet (chainId 137) at least 90 days ago; OR
 * 2. It STILL holds a Decentraland NFT that it received at least 90 days ago:
 *    - a Decentraland NAME on Ethereum mainnet (`0x2a187453064356c898cae034eaed119e1663acb8`), OR
 *    - a Decentraland wearable or emote collection NFT on Polygon mainnet (verified against
 *      Decentraland's official Marketplace collections API).
 *
 * Read through the Etherscan V2 multichain API using `ETHERSCAN_API_KEY`.
 * Transient network / HTTP / rate-limit errors return `{ status: 'retry' }` so the account is
 * never permanently rejected and is re-checked on the next sweep.
 */

export const ETHERSCAN_V2_URL = 'https://api.etherscan.io/v2/api'
export const DCL_NAME_CONTRACT_ETHEREUM = '0x2a187453064356c898cae034eaed119e1663acb8'

const ETHEREUM_CHAIN_ID = 1
const POLYGON_CHAIN_ID = 137
const FETCH_TIMEOUT_MS = 12_000
const COLLECTION_CACHE_TTL_MS = 24 * 60 * 60 * 1000

const apiAgent = guardedAgent()

export interface EtherscanTxItem {
  from: string
  to?: string
  timeStamp: string
  isError?: string
}

export interface EtherscanNftTxItem {
  contractAddress: string
  tokenID: string
  from: string
  to: string
  timeStamp: string
}

export type EtherscanQueryResult<T> =
  | { ok: true; items: T[] }
  | { ok: false; retryable: boolean; reason: string }

export type DclCollectionCheckResult =
  | { ok: true; isDclCollection: boolean }
  | { ok: false; retryable: boolean; reason: string }

export interface OlderWalletExternalIo {
  fetchNormalTxs: (chainId: 1 | 137, walletLower: string, apiKey: string) => Promise<EtherscanQueryResult<EtherscanTxItem>>
  fetchNftTxs: (
    chainId: 1 | 137,
    walletLower: string,
    apiKey: string,
    contractAddress?: string,
  ) => Promise<EtherscanQueryResult<EtherscanNftTxItem>>
  isDclPolygonCollection: (contractLower: string) => Promise<DclCollectionCheckResult>
}

export type OlderWalletCheckResult =
  | { status: 'disabled' }
  | {
      status: 'qualified'
      walletLower: string
      route: 'outgoing_tx_ethereum' | 'outgoing_tx_polygon' | 'dcl_name_ethereum' | 'dcl_wearable_polygon'
    }
  | { status: 'not_qualified' }
  | { status: 'retry'; reason: string }

const dclCollectionCache = new Map<string, { expiresAt: number; value: boolean }>()

export function clearOlderWalletCaches(): void {
  dclCollectionCache.clear()
}

async function callEtherscanV2<T>(params: URLSearchParams): Promise<EtherscanQueryResult<T>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await undiciFetch(`${ETHERSCAN_V2_URL}?${params.toString()}`, {
      method: 'GET',
      redirect: 'manual',
      dispatcher: apiAgent,
      signal: controller.signal,
      headers: {
        accept: 'application/json',
        'user-agent': 'Virvi-Proof-WelcomeDrop/1.0 (+https://virvi.io/proof)',
      },
    })
    if (res.status === 429 || res.status >= 500) {
      await res.body?.cancel().catch(() => undefined)
      return { ok: false, retryable: true, reason: `etherscan_http_${res.status}` }
    }
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => undefined)
      return { ok: false, retryable: true, reason: `etherscan_http_${res.status}` }
    }
    const body = (await res.json()) as { status?: string; message?: string; result?: unknown }
    if (Array.isArray(body.result)) {
      return { ok: true, items: body.result as T[] }
    }
    const msg = `${body.message ?? ''} ${typeof body.result === 'string' ? body.result : ''}`.toLowerCase()
    if (msg.includes('no transactions found') || msg.includes('no records found')) {
      return { ok: true, items: [] }
    }
    // Rate limit, timeout, invalid key, or temporary error -> retryable so we never silently reject
    return { ok: false, retryable: true, reason: `etherscan_api:${(body.message || 'error').slice(0, 80)}` }
  } catch (err) {
    return { ok: false, retryable: true, reason: err instanceof Error ? err.name : 'etherscan_network_error' }
  } finally {
    clearTimeout(timer)
  }
}

async function defaultFetchNormalTxs(
  chainId: 1 | 137,
  walletLower: string,
  apiKey: string,
): Promise<EtherscanQueryResult<EtherscanTxItem>> {
  const params = new URLSearchParams({
    chainid: String(chainId),
    module: 'account',
    action: 'txlist',
    address: walletLower,
    startblock: '0',
    endblock: '99999999',
    page: '1',
    offset: '100',
    sort: 'asc',
    apikey: apiKey,
  })
  return callEtherscanV2<EtherscanTxItem>(params)
}

async function defaultFetchNftTxs(
  chainId: 1 | 137,
  walletLower: string,
  apiKey: string,
  contractAddress?: string,
): Promise<EtherscanQueryResult<EtherscanNftTxItem>> {
  const params = new URLSearchParams({
    chainid: String(chainId),
    module: 'account',
    action: 'tokennfttx',
    address: walletLower,
    startblock: '0',
    endblock: '99999999',
    page: '1',
    offset: '500',
    sort: 'asc',
    apikey: apiKey,
  })
  if (contractAddress) params.set('contractaddress', contractAddress)
  return callEtherscanV2<EtherscanNftTxItem>(params)
}

async function defaultIsDclPolygonCollection(contractLower: string): Promise<DclCollectionCheckResult> {
  const cached = dclCollectionCache.get(contractLower)
  if (cached && cached.expiresAt > Date.now()) {
    return { ok: true, isDclCollection: cached.value }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const base = config.dclMarketplaceApiUrl.replace(/\/+$/, '')
    const url = `${base}/v1/collections?contractAddress=${encodeURIComponent(contractLower)}`
    const res = await undiciFetch(url, {
      method: 'GET',
      redirect: 'manual',
      dispatcher: apiAgent,
      signal: controller.signal,
      headers: {
        accept: 'application/json',
        'user-agent': 'Virvi-Proof-WelcomeDrop/1.0 (+https://virvi.io/proof)',
      },
    })
    if (res.status === 429 || res.status >= 500) {
      await res.body?.cancel().catch(() => undefined)
      return { ok: false, retryable: true, reason: `dcl_marketplace_http_${res.status}` }
    }
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => undefined)
      return { ok: false, retryable: true, reason: `dcl_marketplace_http_${res.status}` }
    }
    const body = (await res.json()) as { data?: Array<{ contractAddress?: string; network?: string }> }
    const isDcl =
      Array.isArray(body.data) &&
      body.data.some(
        (c) =>
          typeof c?.contractAddress === 'string' &&
          c.contractAddress.toLowerCase() === contractLower &&
          (!c.network || c.network.toUpperCase() === 'MATIC' || c.network.toUpperCase() === 'POLYGON'),
      )
    dclCollectionCache.set(contractLower, { expiresAt: Date.now() + COLLECTION_CACHE_TTL_MS, value: isDcl })
    return { ok: true, isDclCollection: isDcl }
  } catch (err) {
    return { ok: false, retryable: true, reason: err instanceof Error ? err.name : 'dcl_marketplace_network_error' }
  } finally {
    clearTimeout(timer)
  }
}

export const defaultOlderWalletIo: OlderWalletExternalIo = {
  fetchNormalTxs: defaultFetchNormalTxs,
  fetchNftTxs: defaultFetchNftTxs,
  isDclPolygonCollection: defaultIsDclPolygonCollection,
}

/**
 * Replays ERC-721 transfer history chronologically and returns the set of contract addresses
 * for which `walletLower` STILL holds at least one token received on or before `cutoffSec`.
 */
export function contractsStillHeldBefore(
  items: readonly EtherscanNftTxItem[],
  walletLower: string,
  cutoffSec: number,
): string[] {
  // Sort ascending by timestamp to be resilient to API ordering quirks
  const sorted = [...items].sort((a, b) => Number(a.timeStamp) - Number(b.timeStamp))
  const heldSince = new Map<string, { contract: string; receivedSec: number }>()

  for (const tx of sorted) {
    const contract = tx.contractAddress?.toLowerCase()
    const tokenId = tx.tokenID
    const ts = Number(tx.timeStamp)
    if (!contract || !tokenId || !Number.isFinite(ts)) continue
    const key = `${contract}:${tokenId}`
    const from = tx.from?.toLowerCase()
    const to = tx.to?.toLowerCase()
    if (to === walletLower && from !== walletLower) {
      if (!heldSince.has(key)) {
        heldSince.set(key, { contract, receivedSec: ts })
      }
    } else if (from === walletLower && to !== walletLower) {
      heldSince.delete(key)
    }
  }

  const qualifyingContracts = new Set<string>()
  for (const entry of heldSince.values()) {
    if (entry.receivedSec <= cutoffSec) {
      qualifyingContracts.add(entry.contract)
    }
  }
  return Array.from(qualifyingContracts)
}

function hasOldOutgoingTx(items: readonly EtherscanTxItem[], walletLower: string, cutoffSec: number): boolean {
  for (const tx of items) {
    if (tx.from?.toLowerCase() !== walletLower) continue
    if (tx.isError === '1') continue
    const ts = Number(tx.timeStamp)
    if (Number.isFinite(ts) && ts > 0 && ts <= cutoffSec) {
      return true
    }
  }
  return false
}

/**
 * Checks whether any of the account's verified Ethereum wallets qualifies via the older-wallet route.
 */
export async function checkOlderWalletEligibility(
  walletsLower: readonly string[],
  opts: {
    apiKey: string | null
    now?: Date
    io?: OlderWalletExternalIo
  },
): Promise<OlderWalletCheckResult> {
  if (!opts.apiKey) return { status: 'disabled' }
  if (walletsLower.length === 0) return { status: 'not_qualified' }

  const io = opts.io ?? defaultOlderWalletIo
  const now = opts.now ?? new Date()
  const cutoffSec = Math.floor((now.getTime() - WELCOME_DROP_MIN_AGE_MS) / 1000)

  let retryReason: string | null = null

  for (const rawWallet of walletsLower) {
    const walletLower = rawWallet.toLowerCase()

    // 1. Outgoing tx on Ethereum mainnet >= 90 days ago
    const ethTxs = await io.fetchNormalTxs(ETHEREUM_CHAIN_ID, walletLower, opts.apiKey)
    if (!ethTxs.ok) {
      if (ethTxs.retryable) retryReason ??= ethTxs.reason
    } else if (hasOldOutgoingTx(ethTxs.items, walletLower, cutoffSec)) {
      return { status: 'qualified', walletLower, route: 'outgoing_tx_ethereum' }
    }

    // 2. Outgoing tx on Polygon mainnet >= 90 days ago
    const polyTxs = await io.fetchNormalTxs(POLYGON_CHAIN_ID, walletLower, opts.apiKey)
    if (!polyTxs.ok) {
      if (polyTxs.retryable) retryReason ??= polyTxs.reason
    } else if (hasOldOutgoingTx(polyTxs.items, walletLower, cutoffSec)) {
      return { status: 'qualified', walletLower, route: 'outgoing_tx_polygon' }
    }

    // 3. Decentraland NAME on Ethereum mainnet received >= 90 days ago and still held
    const dclNameTxs = await io.fetchNftTxs(ETHEREUM_CHAIN_ID, walletLower, opts.apiKey, DCL_NAME_CONTRACT_ETHEREUM)
    if (!dclNameTxs.ok) {
      if (dclNameTxs.retryable) retryReason ??= dclNameTxs.reason
    } else {
      const held = contractsStillHeldBefore(dclNameTxs.items, walletLower, cutoffSec)
      if (held.includes(DCL_NAME_CONTRACT_ETHEREUM)) {
        return { status: 'qualified', walletLower, route: 'dcl_name_ethereum' }
      }
    }

    // 4. Decentraland wearable or emote NFT on Polygon received >= 90 days ago and still held
    const polyNftTxs = await io.fetchNftTxs(POLYGON_CHAIN_ID, walletLower, opts.apiKey)
    if (!polyNftTxs.ok) {
      if (polyNftTxs.retryable) retryReason ??= polyNftTxs.reason
    } else {
      const candidateContracts = contractsStillHeldBefore(polyNftTxs.items, walletLower, cutoffSec)
      for (const contractAddr of candidateContracts) {
        const check = await io.isDclPolygonCollection(contractAddr)
        if (!check.ok) {
          if (check.retryable) retryReason ??= check.reason
          continue
        }
        if (check.isDclCollection) {
          return { status: 'qualified', walletLower, route: 'dcl_wearable_polygon' }
        }
      }
    }
  }

  if (retryReason) {
    return { status: 'retry', reason: retryReason }
  }
  return { status: 'not_qualified' }
}
