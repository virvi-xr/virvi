/**
 * Multi-chain ERC-721 & ERC-1155 NFT collection sync & transfer replay engine.
 *
 * Powers Item Holders lookup, Allowlist Snapshots, Giveaway gating, and shareable `/holders/:slug`
 * eligibility pages for ANY ERC-721 or ERC-1155 NFT collection (e.g. a VIP pass or partner NFT)
 * on Polygon, Ethereum, Base, Arbitrum, and Optimism.
 *
 * Uses a dual-source strategy with automatic fallback:
 * 1. Blockscout v2 REST API (no API key required; native ERC-721/1155 metadata, thumbnails,
 *    per-instance `/instances/:tokenId/holders` & `/transfers`, and collection `/holders` & `/transfers`).
 * 2. Etherscan V2 multichain API (when `ETHERSCAN_API_KEY` is configured; full chronological
 *    `tokennfttx` / `token1155tx` history from block 0).
 * 3. Lightweight JSON-RPC `eth_call` (`supportsInterface`, `name`, `symbol`, `owner`) as
 *    authoritative on-chain fallback & owner detection.
 */

import {
  HOLDERS_COLLECTION_ITEM_ID,
  HOLDERS_NETWORKS,
  type EvmNftNetwork,
} from '@virvixr/shared'
import { readBoundedResponseBytes } from '../net/public-agent.js'
import {
  DECIMAL_UINT_RE,
  isBurnAddress,
  normalizeAddress,
  type DclItemEventSource,
  type DclItemEventType,
  type ReconciledEvent,
  type ReconciledToken,
} from './reconcile.js'

export type EvmNftStandard = 'erc721' | 'erc1155'

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'
export const ETHERSCAN_V2_API_URL = 'https://api.etherscan.io/v2/api'

export const BLOCKSCOUT_V2_BASE_URLS: Readonly<Record<EvmNftNetwork, string>> = {
  POLYGON: 'https://polygon.blockscout.com/api/v2',
  ETHEREUM: 'https://eth.blockscout.com/api/v2',
  BASE: 'https://base.blockscout.com/api/v2',
  ARBITRUM: 'https://arbitrum.blockscout.com/api/v2',
  OPTIMISM: 'https://optimism.blockscout.com/api/v2',
}

const PG_INT32_MAX = 2_147_483_647
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
const FETCH_TIMEOUT_MS = 20_000
const RPC_TIMEOUT_MS = 10_000

const MAX_TRANSFERS_CEILING = 30_000
const MAX_BLOCKSCOUT_PAGES = 120
const MAX_ETHERSCAN_PAGES = 4
const ETHERSCAN_PAGE_SIZE = 10_000
const MAX_HOLDER_ROWS = 50_000
const NAME_MAX_LEN = 120

const IFACE_ERC721_CALLDATA = '0x01ffc9a780ac58cd00000000000000000000000000000000000000000000000000000000'
const IFACE_ERC1155_CALLDATA = '0x01ffc9a7d9b67a2600000000000000000000000000000000000000000000000000000000'
const SELECTOR_NAME = '0x06fdde03'
const SELECTOR_SYMBOL = '0x95d89b41'
const SELECTOR_OWNER = '0x8da5cb5b'

export interface EvmNftTransfer {
  txHash: string
  blockNumber: number
  logIndex: number
  timestamp: number // unix seconds
  from: string
  to: string
  tokenId: string
  value: number
  source: 'etherscan' | 'blockscout'
}

export interface EvmAuthoritativeHolder {
  wallet: string
  quantity: number
  tokenId?: string | null
}

export interface EvmCollectionMetadata {
  network: EvmNftNetwork
  contractAddress: string
  itemId: string
  standard: EvmNftStandard
  collectionName: string | null
  symbol: string | null
  itemName: string | null
  thumbnail: string | null
  creator: string | null
  totalSupply: number | null
  holdersCount: number | null
  isErc20: boolean
}

export interface EvmSyncPayload {
  meta: EvmCollectionMetadata
  tokens: ReconciledToken[]
  events: ReconciledEvent[]
  burnedCount: number
  totalMinted: number
  historyIncomplete: boolean
}

export function getEvmRpcUrl(network: EvmNftNetwork): string {
  const e = process.env
  switch (network) {
    case 'POLYGON':
      return e.POLYGON_RPC_URL?.trim() || 'https://polygon-bor-rpc.publicnode.com'
    case 'ETHEREUM':
      return e.ETH_RPC_URL?.trim() || 'https://ethereum-rpc.publicnode.com'
    case 'BASE':
      return e.BASE_RPC_URL?.trim() || 'https://mainnet.base.org'
    case 'ARBITRUM':
      return e.ARBITRUM_RPC_URL?.trim() || 'https://arbitrum-one-rpc.publicnode.com'
    case 'OPTIMISM':
      return e.OPTIMISM_RPC_URL?.trim() || 'https://optimism-rpc.publicnode.com'
  }
}

const cleanText = (s: unknown, maxLen = NAME_MAX_LEN): string | null => {
  if (typeof s !== 'string') return null
  const cleaned = s.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen)
  return cleaned || null
}

/**
 * Normalizes an NFT image URL (supporting `ipfs://` gateway conversion) and rejects
 * non-HTTPS, credentialed, or control-character URLs.
 */
export function normalizeNftImageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  let trimmed = raw.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null
  if (/^ipfs:\/\//i.test(trimmed)) {
    const path = trimmed.replace(/^ipfs:\/\/(?:ipfs\/)?/i, '')
    if (!path) return null
    trimmed = `https://ipfs.io/ipfs/${path}`
  }
  try {
    const u = new URL(trimmed)
    if (u.protocol !== 'https:' || u.username || u.password) return null
    return u.toString()
  } catch {
    return null
  }
}

export function safePgInt32(raw: string | number | null | undefined): number {
  if (raw === null || raw === undefined) return 0
  const s = typeof raw === 'number' ? String(Math.trunc(raw)) : String(raw).trim()
  if (!/^\d+$/.test(s)) return 0
  if (s.length > 10) return 0
  const n = Number(s)
  return Number.isSafeInteger(n) && n >= 0 && n <= PG_INT32_MAX ? n : 0
}

function parsePositiveCount(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const s = typeof raw === 'number' ? String(Math.trunc(raw)) : String(raw).trim()
  if (!/^\d+$/.test(s)) return null
  if (s.length > 12) return null
  const n = Number(s)
  return Number.isSafeInteger(n) && n >= 0 ? n : null
}

function parseIsoOrEpochSeconds(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw)
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return 0
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed)
      if (!Number.isFinite(n) || n <= 0) return 0
      return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n)
    }
    const ms = Date.parse(trimmed)
    if (!Number.isNaN(ms) && ms > 0) return Math.floor(ms / 1000)
  }
  return 0
}

async function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function fetchJsonBounded<T>(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchFn(url, { ...init, signal: controller.signal })
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      return { ok: false, status: res.status, data: null }
    }
    const buf = await readBoundedResponseBytes(res, MAX_RESPONSE_BYTES)
    if (!buf) return { ok: false, status: res.status, data: null }
    return { ok: true, status: res.status, data: JSON.parse(buf.toString('utf8')) as T }
  } catch {
    return { ok: false, status: 0, data: null }
  } finally {
    clearTimeout(timer)
  }
}

// ── Lightweight ABI helpers for JSON-RPC eth_call ────────────────────────────

function decodeAbiBool(hex: string | null): boolean | null {
  if (!hex || !hex.startsWith('0x') || hex.length < 66) return null
  const lastWord = hex.slice(-64)
  if (!/^[0-9a-f]{64}$/i.test(lastWord)) return null
  return BigInt(`0x${lastWord}`) !== 0n
}

function decodeAbiAddress(hex: string | null): string | null {
  if (!hex || !hex.startsWith('0x') || hex.length < 66) return null
  const word = hex.slice(2, 66)
  if (!/^[0-9a-f]{64}$/i.test(word)) return null
  const addr = normalizeAddress(`0x${word.slice(24)}`)
  if (!addr || addr === ZERO_ADDRESS) return null
  return addr
}

function decodeAbiString(hex: string | null): string | null {
  if (!hex || !hex.startsWith('0x') || hex.length <= 2) return null
  const raw = hex.slice(2)
  if (raw.length < 64 || raw.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(raw)) return null
  try {
    const buf = Buffer.from(raw, 'hex')
    // Standard ABI-encoded dynamic string: [offset (32B), length (32B), utf8 bytes]
    if (buf.length >= 64) {
      const offset = Number(BigInt(`0x${raw.slice(0, 64)}`))
      if (offset >= 32 && offset + 32 <= buf.length) {
        const len = Number(BigInt(`0x${raw.slice(offset * 2, (offset + 32) * 2)}`))
        if (len >= 0 && len <= 1024 && offset + 32 + len <= buf.length) {
          return cleanText(buf.subarray(offset + 32, offset + 32 + len).toString('utf8'))
        }
      }
    }
    // Fallback: fixed bytes32 string
    if (buf.length === 32) {
      return cleanText(buf.toString('utf8').replace(/\0+$/g, ''))
    }
    return null
  } catch {
    return null
  }
}

async function ethCall(
  fetchFn: typeof fetch,
  rpcUrl: string,
  to: string,
  data: string,
): Promise<string | null> {
  const res = await fetchJsonBounded<{ result?: string; error?: unknown }>(
    fetchFn,
    rpcUrl,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'eth_call',
        params: [{ to, data }, 'latest'],
      }),
    },
    RPC_TIMEOUT_MS,
  )
  if (!res.ok || !res.data || res.data.error || typeof res.data.result !== 'string') return null
  return res.data.result
}

async function readEvmContractViaRpc(
  fetchFn: typeof fetch,
  network: EvmNftNetwork,
  contractAddress: string,
): Promise<{
  isErc721: boolean
  isErc1155: boolean
  name: string | null
  symbol: string | null
  owner: string | null
}> {
  const rpcUrl = getEvmRpcUrl(network)
  const [erc721Hex, erc1155Hex, nameHex, symbolHex, ownerHex] = await Promise.all([
    ethCall(fetchFn, rpcUrl, contractAddress, IFACE_ERC721_CALLDATA),
    ethCall(fetchFn, rpcUrl, contractAddress, IFACE_ERC1155_CALLDATA),
    ethCall(fetchFn, rpcUrl, contractAddress, SELECTOR_NAME),
    ethCall(fetchFn, rpcUrl, contractAddress, SELECTOR_SYMBOL),
    ethCall(fetchFn, rpcUrl, contractAddress, SELECTOR_OWNER),
  ])
  return {
    isErc721: decodeAbiBool(erc721Hex) === true,
    isErc1155: decodeAbiBool(erc1155Hex) === true,
    name: decodeAbiString(nameHex),
    symbol: decodeAbiString(symbolHex),
    owner: decodeAbiAddress(ownerHex),
  }
}

// ── Blockscout v2 fetchers ───────────────────────────────────────────────────

interface BlockscoutTokenResponse {
  name?: string | null
  symbol?: string | null
  type?: string | null
  total_supply?: string | number | null
  holders?: string | number | null
  holders_count?: string | number | null
  icon_url?: string | null
}

interface BlockscoutInstanceResponse {
  id?: string | null
  image_url?: string | null
  metadata?: {
    name?: string | null
    image?: string | null
    image_url?: string | null
  } | null
}

interface BlockscoutTransferItem {
  tx_hash?: string | null
  transaction_hash?: string | null
  block_number?: number | string | null
  log_index?: number | string | null
  timestamp?: string | null
  from?: { hash?: string | null } | string | null
  to?: { hash?: string | null } | string | null
  total?: { token_id?: string | null; value?: string | null } | null
  token_id?: string | null
}

interface BlockscoutHolderItem {
  address?: { hash?: string | null } | string | null
  address_hash?: string | null
  value?: string | number | null
  token_id?: string | null
}

function appendPageParams(baseUrl: string, params: Record<string, unknown> | null | undefined): string {
  if (!params || typeof params !== 'object') return baseUrl
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined) continue
    sp.set(k, String(v))
  }
  const qs = sp.toString()
  if (!qs) return baseUrl
  return baseUrl.includes('?') ? `${baseUrl}&${qs}` : `${baseUrl}?${qs}`
}

async function fetchBlockscoutTransfers(
  fetchFn: typeof fetch,
  network: EvmNftNetwork,
  contractAddress: string,
  itemId: string,
  standard: EvmNftStandard,
  pageDelayMs: number,
): Promise<{ transfers: EvmNftTransfer[]; truncated: boolean; ok: boolean }> {
  const base = BLOCKSCOUT_V2_BASE_URLS[network]
  const endpoint =
    itemId === HOLDERS_COLLECTION_ITEM_ID
      ? `${base}/tokens/${contractAddress}/transfers`
      : `${base}/tokens/${contractAddress}/instances/${encodeURIComponent(itemId)}/transfers`

  const out: EvmNftTransfer[] = []
  let nextParams: Record<string, unknown> | null | undefined = null
  let truncated = false

  for (let page = 0; page < MAX_BLOCKSCOUT_PAGES; page++) {
    if (page >= 2 && pageDelayMs > 0) await sleepMs(pageDelayMs)
    const url = appendPageParams(endpoint, nextParams)
    const res = await fetchJsonBounded<{
      items?: BlockscoutTransferItem[]
      next_page_params?: Record<string, unknown> | null
    }>(fetchFn, url, { method: 'GET', headers: { accept: 'application/json' } }, FETCH_TIMEOUT_MS)

    if (!res.ok || !res.data || !Array.isArray(res.data.items)) {
      return { transfers: out, truncated: page > 0, ok: page > 0 }
    }

    for (let idx = 0; idx < res.data.items.length; idx++) {
      const row = res.data.items[idx]
      const fromRaw = typeof row.from === 'string' ? row.from : row.from?.hash
      const toRaw = typeof row.to === 'string' ? row.to : row.to?.hash
      const from = normalizeAddress(fromRaw)
      const to = normalizeAddress(toRaw)
      const rawTokenId = String(
        row.total?.token_id ?? row.token_id ?? (itemId !== HOLDERS_COLLECTION_ITEM_ID ? itemId : ''),
      ).trim()
      if (!from || !to || !DECIMAL_UINT_RE.test(rawTokenId)) continue
      const txHash = String(row.tx_hash ?? row.transaction_hash ?? '').trim().toLowerCase()
      const blockNumber = parsePositiveCount(row.block_number) ?? 0
      const logIndex = parsePositiveCount(row.log_index) ?? idx
      const timestamp = parseIsoOrEpochSeconds(row.timestamp)
      const val =
        standard === 'erc1155'
          ? Math.max(1, parsePositiveCount(row.total?.value) ?? 1)
          : 1

      out.push({
        txHash,
        blockNumber,
        logIndex,
        timestamp,
        from,
        to,
        tokenId: rawTokenId,
        value: val,
        source: 'blockscout',
      })
      if (out.length >= MAX_TRANSFERS_CEILING) {
        truncated = true
        break
      }
    }

    if (truncated || !res.data.next_page_params) break
    nextParams = res.data.next_page_params
    if (page === MAX_BLOCKSCOUT_PAGES - 1) truncated = true
  }

  return { transfers: out, truncated, ok: true }
}

async function fetchBlockscoutHolders(
  fetchFn: typeof fetch,
  network: EvmNftNetwork,
  contractAddress: string,
  itemId: string,
  pageDelayMs: number,
): Promise<{ holders: EvmAuthoritativeHolder[]; ok: boolean }> {
  const base = BLOCKSCOUT_V2_BASE_URLS[network]
  const endpoint =
    itemId === HOLDERS_COLLECTION_ITEM_ID
      ? `${base}/tokens/${contractAddress}/holders`
      : `${base}/tokens/${contractAddress}/instances/${encodeURIComponent(itemId)}/holders`

  const out: EvmAuthoritativeHolder[] = []
  let nextParams: Record<string, unknown> | null | undefined = null

  for (let page = 0; page < MAX_BLOCKSCOUT_PAGES; page++) {
    if (page >= 2 && pageDelayMs > 0) await sleepMs(pageDelayMs)
    const url = appendPageParams(endpoint, nextParams)
    const res = await fetchJsonBounded<{
      items?: BlockscoutHolderItem[]
      next_page_params?: Record<string, unknown> | null
    }>(fetchFn, url, { method: 'GET', headers: { accept: 'application/json' } }, FETCH_TIMEOUT_MS)

    if (!res.ok || !res.data || !Array.isArray(res.data.items)) {
      return { holders: out, ok: page > 0 }
    }

    for (const row of res.data.items) {
      const addrRaw = typeof row.address === 'string' ? row.address : row.address?.hash ?? row.address_hash
      const wallet = normalizeAddress(addrRaw)
      if (!wallet || isBurnAddress(wallet)) continue
      const qty = parsePositiveCount(row.value) ?? 1
      if (qty <= 0) continue
      out.push({
        wallet,
        quantity: qty,
        tokenId: row.token_id ? String(row.token_id).trim() : itemId !== HOLDERS_COLLECTION_ITEM_ID ? itemId : null,
      })
      if (out.length >= MAX_HOLDER_ROWS) break
    }

    if (out.length >= MAX_HOLDER_ROWS || !res.data.next_page_params) break
    nextParams = res.data.next_page_params
  }

  return { holders: out, ok: true }
}

// ── Etherscan V2 multichain fetcher ──────────────────────────────────────────

interface EtherscanNftTxRow {
  blockNumber?: string
  timeStamp?: string
  hash?: string
  from?: string
  to?: string
  tokenID?: string
  tokenValue?: string
  tokenName?: string
  tokenSymbol?: string
  transactionIndex?: string
  logIndex?: string
}

async function fetchEtherscanNftTransfers(
  fetchFn: typeof fetch,
  network: EvmNftNetwork,
  contractAddress: string,
  standard: EvmNftStandard,
  apiKey: string,
  pageDelayMs: number,
): Promise<{
  transfers: EvmNftTransfer[]
  truncated: boolean
  ok: boolean
  tokenName: string | null
  tokenSymbol: string | null
}> {
  const chainId = HOLDERS_NETWORKS[network].chainId
  const action = standard === 'erc1155' ? 'token1155tx' : 'tokennfttx'
  const out: EvmNftTransfer[] = []
  let startBlock = 0
  let truncated = false
  let tokenName: string | null = null
  let tokenSymbol: string | null = null

  for (let page = 0; page < MAX_ETHERSCAN_PAGES; page++) {
    if (page >= 1 && pageDelayMs > 0) await sleepMs(Math.max(pageDelayMs, 220))
    const sp = new URLSearchParams({
      chainid: String(chainId),
      module: 'account',
      action,
      contractaddress: contractAddress,
      startblock: String(startBlock),
      endblock: '99999999',
      page: '1',
      offset: String(ETHERSCAN_PAGE_SIZE),
      sort: 'asc',
      apikey: apiKey,
    })
    const res = await fetchJsonBounded<{ status?: string; message?: string; result?: unknown }>(
      fetchFn,
      `${ETHERSCAN_V2_API_URL}?${sp.toString()}`,
      { method: 'GET', headers: { accept: 'application/json' } },
      FETCH_TIMEOUT_MS,
    )
    if (!res.ok || !res.data) {
      return { transfers: out, truncated: page > 0, ok: page > 0, tokenName, tokenSymbol }
    }
    if (!Array.isArray(res.data.result)) {
      const msg = `${res.data.message ?? ''} ${typeof res.data.result === 'string' ? res.data.result : ''}`.toLowerCase()
      if (msg.includes('no transactions found') || msg.includes('no records found')) {
        return { transfers: out, truncated: false, ok: true, tokenName, tokenSymbol }
      }
      return { transfers: out, truncated: page > 0, ok: page > 0, tokenName, tokenSymbol }
    }

    const rows = res.data.result as EtherscanNftTxRow[]
    if (rows.length === 0) break

    let maxBlock = startBlock
    for (let idx = 0; idx < rows.length; idx++) {
      const r = rows[idx]
      if (!tokenName && r.tokenName) tokenName = cleanText(r.tokenName)
      if (!tokenSymbol && r.tokenSymbol) tokenSymbol = cleanText(r.tokenSymbol, 32)
      const from = normalizeAddress(r.from)
      const to = normalizeAddress(r.to)
      const tokenId = String(r.tokenID ?? '').trim()
      if (!from || !to || !DECIMAL_UINT_RE.test(tokenId)) continue
      const blockNumber = parsePositiveCount(r.blockNumber) ?? 0
      if (blockNumber > maxBlock) maxBlock = blockNumber
      const txHash = String(r.hash ?? '').trim().toLowerCase()
      const logIndex = parsePositiveCount(r.logIndex) ?? (parsePositiveCount(r.transactionIndex) ?? 0) * 1000 + idx
      const timestamp = parseIsoOrEpochSeconds(r.timeStamp)
      const value =
        standard === 'erc1155'
          ? Math.max(1, parsePositiveCount(r.tokenValue) ?? 1)
          : 1

      out.push({
        txHash,
        blockNumber,
        logIndex,
        timestamp,
        from,
        to,
        tokenId,
        value,
        source: 'etherscan',
      })
      if (out.length >= MAX_TRANSFERS_CEILING) {
        truncated = true
        break
      }
    }

    if (truncated || rows.length < ETHERSCAN_PAGE_SIZE) break
    if (maxBlock <= startBlock) {
      truncated = true
      break
    }
    startBlock = maxBlock
    if (page === MAX_ETHERSCAN_PAGES - 1) truncated = true
  }

  return { transfers: out, truncated, ok: true, tokenName, tokenSymbol }
}

// ── Metadata Discovery ───────────────────────────────────────────────────────

export async function fetchEvmCollectionMetadata(
  fetchFn: typeof fetch,
  network: EvmNftNetwork,
  contractAddress: string,
  itemId: string,
): Promise<EvmCollectionMetadata | null> {
  const base = BLOCKSCOUT_V2_BASE_URLS[network]
  const [tokenRes, instanceRes, rpcInfo] = await Promise.all([
    fetchJsonBounded<BlockscoutTokenResponse>(
      fetchFn,
      `${base}/tokens/${contractAddress}`,
      { method: 'GET', headers: { accept: 'application/json' } },
      FETCH_TIMEOUT_MS,
    ),
    itemId !== HOLDERS_COLLECTION_ITEM_ID
      ? fetchJsonBounded<BlockscoutInstanceResponse>(
          fetchFn,
          `${base}/tokens/${contractAddress}/instances/${encodeURIComponent(itemId)}`,
          { method: 'GET', headers: { accept: 'application/json' } },
          FETCH_TIMEOUT_MS,
        )
      : Promise.resolve({ ok: false, status: 0, data: null as BlockscoutInstanceResponse | null }),
    readEvmContractViaRpc(fetchFn, network, contractAddress),
  ])

  const bsToken = tokenRes.ok ? tokenRes.data : null
  const bsInstance = instanceRes.ok ? instanceRes.data : null
  const bsType = (bsToken?.type ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

  if (bsType === 'ERC20' && !rpcInfo.isErc721 && !rpcInfo.isErc1155) {
    return {
      network,
      contractAddress,
      itemId,
      standard: 'erc721',
      collectionName: cleanText(bsToken?.name ?? rpcInfo.name),
      symbol: cleanText(bsToken?.symbol ?? rpcInfo.symbol, 32),
      itemName: null,
      thumbnail: null,
      creator: rpcInfo.owner,
      totalSupply: null,
      holdersCount: null,
      isErc20: true,
    }
  }

  let standard: EvmNftStandard | null = null
  if (bsType === 'ERC1155' || rpcInfo.isErc1155) standard = 'erc1155'
  else if (bsType === 'ERC721' || rpcInfo.isErc721) standard = 'erc721'

  if (!standard && !bsToken && !rpcInfo.name && !rpcInfo.symbol && !rpcInfo.owner) {
    return null
  }

  const finalStandard: EvmNftStandard = standard ?? 'erc721'
  const collectionName = cleanText(bsToken?.name ?? rpcInfo.name)
  const symbol = cleanText(bsToken?.symbol ?? rpcInfo.symbol, 32)
  const instanceName = cleanText(bsInstance?.metadata?.name)
  const itemName =
    itemId === HOLDERS_COLLECTION_ITEM_ID
      ? collectionName ?? (symbol ? `${symbol} Collection` : null)
      : instanceName ?? (collectionName ? `${collectionName} #${itemId}` : `Token #${itemId}`)

  const thumbnail =
    normalizeNftImageUrl(bsInstance?.image_url) ??
    normalizeNftImageUrl(bsInstance?.metadata?.image_url) ??
    normalizeNftImageUrl(bsInstance?.metadata?.image) ??
    normalizeNftImageUrl(bsToken?.icon_url)

  return {
    network,
    contractAddress,
    itemId,
    standard: finalStandard,
    collectionName: collectionName && symbol && !collectionName.includes(`(${symbol})`)
      ? `${collectionName} (${symbol})`.slice(0, NAME_MAX_LEN)
      : collectionName ?? symbol,
    symbol,
    itemName,
    thumbnail,
    creator: rpcInfo.owner,
    totalSupply: parsePositiveCount(bsToken?.total_supply),
    holdersCount: parsePositiveCount(bsToken?.holders_count ?? bsToken?.holders),
    isErc20: false,
  }
}

// ── Pure Deterministic Transfer Replay Engine ────────────────────────────────

/**
 * Replays chronological ERC-721 or ERC-1155 transfer events into authoritative current token
 * ownership (`ReconciledToken[]`) and a chronological mint/transfer ledger (`ReconciledEvent[]`).
 *
 * When `authoritativeHolders` is supplied (e.g. from Blockscout `/instances/:id/holders` or
 * `/tokens/:contract/holders` after transfer truncation), balances are reconciled against the
 * authoritative snapshot while preserving earliest/latest acquisition timestamps from transfers.
 */
export function reconcileEvmTransfers(input: {
  standard: EvmNftStandard
  creator: string | null
  transfers: ReadonlyArray<EvmNftTransfer>
  filterTokenId?: string | null
  authoritativeHolders?: ReadonlyArray<EvmAuthoritativeHolder> | null
  transfersTruncated?: boolean
}): {
  tokens: ReconciledToken[]
  events: ReconciledEvent[]
  burnedCount: number
  totalMinted: number
} {
  const creator = normalizeAddress(input.creator)
  const filterTokenId =
    input.filterTokenId && input.filterTokenId !== HOLDERS_COLLECTION_ITEM_ID
      ? input.filterTokenId.trim()
      : null

  // 1. Deduplicate overlapping block-boundary transfers and sort deterministically ASC
  const deduped: EvmNftTransfer[] = []
  const seenKey = new Set<string>()
  for (const t of input.transfers) {
    if (filterTokenId && t.tokenId !== filterTokenId) continue
    const from = normalizeAddress(t.from)
    const to = normalizeAddress(t.to)
    if (!from || !to || !DECIMAL_UINT_RE.test(t.tokenId)) continue
    const key = `${t.txHash}:${t.blockNumber}:${t.logIndex}:${from}:${to}:${t.tokenId}:${t.value}`
    if (seenKey.has(key)) continue
    seenKey.add(key)
    deduped.push({ ...t, from, to })
  }

  deduped.sort(
    (a, b) =>
      a.blockNumber - b.blockNumber ||
      a.timestamp - b.timestamp ||
      a.logIndex - b.logIndex ||
      a.txHash.localeCompare(b.txHash) ||
      a.tokenId.localeCompare(b.tokenId),
  )

  const events: ReconciledEvent[] = []
  const eventKeys = new Set<string>()
  const walletTimestamps = new Map<string, { first: Date | null; latest: Date | null }>()

  const recordWalletTs = (wallet: string, ts: Date) => {
    const rec = walletTimestamps.get(wallet)
    if (!rec) {
      walletTimestamps.set(wallet, { first: ts, latest: ts })
      return
    }
    if (!rec.first || ts.getTime() < rec.first.getTime()) rec.first = ts
    if (!rec.latest || ts.getTime() > rec.latest.getTime()) rec.latest = ts
  }

  const pushEvent = (t: EvmNftTransfer, eventType: DclItemEventType, occurredAt: Date) => {
    const baseKey = `evm:${t.txHash || t.blockNumber}:${t.logIndex}:${t.tokenId}:${t.to}`
    let eventKey = baseKey
    let n = 1
    while (eventKeys.has(eventKey)) {
      eventKey = `${baseKey}:${n++}`
    }
    eventKeys.add(eventKey)
    events.push({
      eventKey,
      tokenId: t.tokenId,
      issuedId: safePgInt32(t.tokenId),
      eventType,
      buyerOrRecipient: t.to,
      sellerOrMinter: t.from === ZERO_ADDRESS ? creator : t.from,
      priceWeiMana: null,
      txHash: t.txHash || null,
      occurredAt,
      source: t.source as DclItemEventSource,
    })
  }

  let totalMinted = 0
  let burnedCount = 0

  if (input.standard === 'erc721') {
    const tokenState = new Map<
      string,
      {
        tokenId: string
        currentOwner: string
        isBurned: boolean
        mintedAt: Date | null
        transferredAt: Date | null
      }
    >()

    for (const t of deduped) {
      const occurredAt = new Date((t.timestamp > 0 ? t.timestamp : 0) * 1000)
      const isMint = t.from === ZERO_ADDRESS
      const isBurn = isBurnAddress(t.to)
      const prev = tokenState.get(t.tokenId)

      if (isMint) {
        totalMinted++
        if (!isBurn) {
          recordWalletTs(t.to, occurredAt)
          pushEvent(t, creator && t.to === creator ? 'creator_mint' : 'airdrop_mint', occurredAt)
        }
      } else if (!isBurn) {
        recordWalletTs(t.to, occurredAt)
        pushEvent(t, 'secondary_sale', occurredAt)
      }

      tokenState.set(t.tokenId, {
        tokenId: t.tokenId,
        currentOwner: t.to,
        isBurned: isBurn,
        mintedAt: isMint ? occurredAt : prev?.mintedAt ?? occurredAt,
        transferredAt: occurredAt,
      })
    }

    // If transfer history was truncated and we have authoritative holder counts, prefer authoritative holders
    if (
      (input.transfersTruncated || tokenState.size === 0) &&
      input.authoritativeHolders &&
      input.authoritativeHolders.length > 0
    ) {
      const tokens: ReconciledToken[] = []
      let activeTotal = 0
      for (const h of input.authoritativeHolders) {
        if (isBurnAddress(h.wallet) || h.quantity <= 0) continue
        activeTotal += h.quantity
        const ts = walletTimestamps.get(h.wallet)
        const syntheticId = filterTokenId ? `${filterTokenId}:${h.wallet}` : `holder:${h.wallet}`
        tokens.push({
          tokenId: syntheticId,
          issuedId: filterTokenId ? safePgInt32(filterTokenId) : 0,
          quantity: h.quantity,
          currentOwner: h.wallet,
          isBurned: false,
          mintedAt: ts?.first ?? null,
          transferredAt: ts?.latest ?? ts?.first ?? null,
          soldAt: null,
        })
      }
      burnedCount = [...tokenState.values()].filter((t) => t.isBurned).length
      return {
        tokens,
        events,
        burnedCount,
        totalMinted: Math.max(totalMinted, activeTotal + burnedCount),
      }
    }

    const tokens: ReconciledToken[] = [...tokenState.values()]
      .map((s) => ({
        tokenId: s.tokenId,
        issuedId: safePgInt32(s.tokenId),
        quantity: 1,
        currentOwner: s.currentOwner,
        isBurned: s.isBurned,
        mintedAt: s.mintedAt,
        transferredAt: s.transferredAt,
        soldAt: null,
      }))
      .sort((a, b) => a.issuedId - b.issuedId || a.tokenId.localeCompare(b.tokenId))

    burnedCount = tokens.filter((t) => t.isBurned).length
    return {
      tokens,
      events,
      burnedCount,
      totalMinted: Math.max(totalMinted, tokens.length),
    }
  }

  // ── ERC-1155 replay ──
  const balances = new Map<
    string,
    { tokenId: string; owner: string; quantity: number; firstAt: Date | null; latestAt: Date | null }
  >()

  for (const t of deduped) {
    const occurredAt = new Date((t.timestamp > 0 ? t.timestamp : 0) * 1000)
    const qty = Math.max(1, t.value)
    const isMint = t.from === ZERO_ADDRESS
    const isBurn = isBurnAddress(t.to)

    if (isMint) {
      totalMinted += qty
      if (!isBurn) {
        recordWalletTs(t.to, occurredAt)
        pushEvent(t, creator && t.to === creator ? 'creator_mint' : 'airdrop_mint', occurredAt)
      }
    } else if (!isBurn) {
      recordWalletTs(t.to, occurredAt)
      pushEvent(t, 'secondary_sale', occurredAt)
    }

    if (!isMint && !isBurnAddress(t.from)) {
      const fromKey = `${t.tokenId}:${t.from}`
      const existing = balances.get(fromKey)
      if (existing) {
        existing.quantity = Math.max(0, existing.quantity - qty)
      }
    }

    if (isBurn) {
      burnedCount += qty
    } else {
      const toKey = `${t.tokenId}:${t.to}`
      const existing = balances.get(toKey)
      if (existing) {
        existing.quantity += qty
        if (!existing.firstAt || occurredAt.getTime() < existing.firstAt.getTime()) existing.firstAt = occurredAt
        if (!existing.latestAt || occurredAt.getTime() > existing.latestAt.getTime()) existing.latestAt = occurredAt
      } else {
        balances.set(toKey, {
          tokenId: t.tokenId,
          owner: t.to,
          quantity: qty,
          firstAt: occurredAt,
          latestAt: occurredAt,
        })
      }
    }
  }

  // Prefer authoritative holders snapshot when querying a specific ERC-1155 tokenId OR when transfers truncated
  const useAuthoritative =
    input.authoritativeHolders &&
    input.authoritativeHolders.length > 0 &&
    (Boolean(filterTokenId) || input.transfersTruncated || balances.size === 0)

  if (useAuthoritative && input.authoritativeHolders) {
    const merged = new Map<string, { tokenId: string; owner: string; quantity: number }>()
    for (const h of input.authoritativeHolders) {
      if (isBurnAddress(h.wallet) || h.quantity <= 0) continue
      const tok = h.tokenId ?? filterTokenId ?? 'all'
      const key = `${tok}:${h.wallet}`
      const prev = merged.get(key)
      if (prev) prev.quantity += h.quantity
      else merged.set(key, { tokenId: tok, owner: h.wallet, quantity: h.quantity })
    }

    const tokens: ReconciledToken[] = []
    let activeTotal = 0
    for (const [key, rec] of merged) {
      activeTotal += rec.quantity
      const fromBal = balances.get(key)
      const ts = walletTimestamps.get(rec.owner)
      tokens.push({
        tokenId: key,
        issuedId: rec.tokenId !== 'all' ? safePgInt32(rec.tokenId) : 0,
        quantity: rec.quantity,
        currentOwner: rec.owner,
        isBurned: false,
        mintedAt: fromBal?.firstAt ?? ts?.first ?? null,
        transferredAt: fromBal?.latestAt ?? ts?.latest ?? fromBal?.firstAt ?? ts?.first ?? null,
        soldAt: null,
      })
    }
    tokens.sort((a, b) => (b.quantity ?? 1) - (a.quantity ?? 1) || a.currentOwner.localeCompare(b.currentOwner))
    return {
      tokens,
      events,
      burnedCount,
      totalMinted: Math.max(totalMinted, activeTotal + burnedCount),
    }
  }

  const tokens: ReconciledToken[] = []
  let activeTotal = 0
  for (const [key, rec] of balances) {
    if (rec.quantity <= 0) continue
    activeTotal += rec.quantity
    tokens.push({
      tokenId: key,
      issuedId: safePgInt32(rec.tokenId),
      quantity: rec.quantity,
      currentOwner: rec.owner,
      isBurned: false,
      mintedAt: rec.firstAt,
      transferredAt: rec.latestAt ?? rec.firstAt,
      soldAt: null,
    })
  }
  tokens.sort((a, b) => (b.quantity ?? 1) - (a.quantity ?? 1) || a.issuedId - b.issuedId || a.currentOwner.localeCompare(b.currentOwner))

  return {
    tokens,
    events,
    burnedCount,
    totalMinted: Math.max(totalMinted, activeTotal + burnedCount),
  }
}

// ── End-to-end Upstream Fetch & Reconcile ────────────────────────────────────

export async function fetchAndReconcileEvmCollection(
  fetchFn: typeof fetch,
  network: EvmNftNetwork,
  contractAddress: string,
  itemId: string,
  opts: { pageDelayMs: number; etherscanApiKey?: string | null },
): Promise<EvmSyncPayload | null> {
  const meta = await fetchEvmCollectionMetadata(fetchFn, network, contractAddress, itemId)
  if (!meta) return null
  if (meta.isErc20) {
    return {
      meta,
      tokens: [],
      events: [],
      burnedCount: 0,
      totalMinted: 0,
      historyIncomplete: false,
    }
  }

  const apiKey =
    opts.etherscanApiKey !== undefined
      ? opts.etherscanApiKey
      : process.env.ETHERSCAN_API_KEY?.trim() || null
  const isSpecificToken = itemId !== HOLDERS_COLLECTION_ITEM_ID

  let transfers: EvmNftTransfer[] = []
  let transfersTruncated = false
  let transfersOk = false
  let authoritativeHolders: EvmAuthoritativeHolder[] | null = null

  if (isSpecificToken) {
    // Specific token ID (e.g. ERC-1155 special pass): Blockscout /instances/:id/holders + /transfers filter server-side
    const [bsTransfers, bsHolders] = await Promise.all([
      fetchBlockscoutTransfers(fetchFn, network, contractAddress, itemId, meta.standard, opts.pageDelayMs),
      fetchBlockscoutHolders(fetchFn, network, contractAddress, itemId, opts.pageDelayMs),
    ])
    if (bsHolders.ok && bsHolders.holders.length > 0) {
      authoritativeHolders = bsHolders.holders
    }
    if (bsTransfers.ok && bsTransfers.transfers.length > 0) {
      transfers = bsTransfers.transfers
      transfersTruncated = bsTransfers.truncated
      transfersOk = true
    } else if (apiKey) {
      // Fallback: Etherscan V2 contract transfers filtered to itemId
      const es = await fetchEtherscanNftTransfers(fetchFn, network, contractAddress, meta.standard, apiKey, opts.pageDelayMs)
      if (es.ok) {
        transfers = es.transfers.filter((t) => t.tokenId === itemId)
        transfersTruncated = es.truncated
        transfersOk = true
        if (!meta.collectionName && es.tokenName) meta.collectionName = es.tokenName
        if (!meta.itemName && es.tokenName) meta.itemName = `${es.tokenName} #${itemId}`
      }
    } else if (bsTransfers.ok || bsHolders.ok) {
      transfersOk = true
    }
  } else {
    // Whole collection: prefer Etherscan V2 chronological transfers when key works, else Blockscout v2
    if (apiKey) {
      const es = await fetchEtherscanNftTransfers(fetchFn, network, contractAddress, meta.standard, apiKey, opts.pageDelayMs)
      if (es.ok && (es.transfers.length > 0 || meta.totalSupply === 0)) {
        transfers = es.transfers
        transfersTruncated = es.truncated
        transfersOk = true
        if (!meta.collectionName && es.tokenName) {
          meta.collectionName = es.tokenSymbol ? `${es.tokenName} (${es.tokenSymbol})` : es.tokenName
        }
        if (!meta.itemName && es.tokenName) meta.itemName = es.tokenName
      }
    }

    if (!transfersOk) {
      const bsTransfers = await fetchBlockscoutTransfers(
        fetchFn,
        network,
        contractAddress,
        itemId,
        meta.standard,
        opts.pageDelayMs,
      )
      if (bsTransfers.ok) {
        transfers = bsTransfers.transfers
        transfersTruncated = bsTransfers.truncated
        transfersOk = true
      }
    }

    // If transfers hit ceiling (huge collection) or came back empty despite non-zero supply, fetch Blockscout /holders
    if (transfersTruncated || (!transfersOk || transfers.length === 0)) {
      const bsHolders = await fetchBlockscoutHolders(fetchFn, network, contractAddress, itemId, opts.pageDelayMs)
      if (bsHolders.ok && bsHolders.holders.length > 0) {
        authoritativeHolders = bsHolders.holders
        transfersOk = true
      }
    }
  }

  if (!transfersOk && !authoritativeHolders) {
    return null
  }

  const reconciled = reconcileEvmTransfers({
    standard: meta.standard,
    creator: meta.creator,
    transfers,
    filterTokenId: isSpecificToken ? itemId : null,
    authoritativeHolders,
    transfersTruncated,
  })

  return {
    meta,
    tokens: reconciled.tokens,
    events: reconciled.events,
    burnedCount: reconciled.burnedCount,
    totalMinted: Math.max(reconciled.totalMinted, meta.totalSupply ?? 0),
    historyIncomplete: transfersTruncated,
  }
}
