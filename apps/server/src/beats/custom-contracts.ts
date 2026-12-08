import { isIP } from 'node:net'
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm'
import { fetch as undiciFetch, type Response as UndiciResponse } from 'undici'
import { AbiCoder, Contract, Interface, JsonRpcProvider, Wallet, ZeroAddress, getAddress, getCreateAddress, id as keccakText, verifyMessage } from 'ethers'
import { db } from '../db/connection.js'
import {
  beatContracts,
  beats,
  mediaAssets,
  type BeatContractCapabilities,
  type BeatContractMetadataOverrides,
} from '../db/schema.js'
import { config } from '../config.js'
import { assertPublicHttpUrl, isPrivateAddress, isPrivateHostname } from '../net/public-url.js'
import { guardedAgent } from '../net/public-agent.js'
import { waitForTxReceipt, withRelayerNonceLock } from '../contracts/chain-client.js'
import { getUserKnownWalletsLower } from '../contracts/service.js'
import { matchesRuntimeBytecode } from '../contracts/vaults.js'
import { buildTokenMetadataJson, collectionMetadata } from './metadata.js'
import {
  VIRVI_BRANDED_BEAT_BYTECODE,
  VIRVI_BRANDED_BEAT_COMPILER,
  VIRVI_BRANDED_BEAT_DEPLOYED_BYTECODE,
  VIRVI_BRANDED_BEAT_IMMUTABLE_RANGES,
  VIRVI_BRANDED_BEAT_SOURCE_URL,
} from './branded-artifact.js'

export type CustomBeatChain = 'polygon' | 'polygon-amoy' | 'base'
export type CustomBeatStandard = 'erc1155' | 'erc721'
export type CustomBeatDistributionMode = 'delegated_mint' | 'vault_transfer'
export type CustomBeatOrigin = 'virvi_branded' | 'external_imported'

export const CUSTOM_BEAT_CHAINS: readonly CustomBeatChain[] = ['polygon', 'base', 'polygon-amoy'] as const

export const SUPPORTED_MINT_SIGNATURES = [
  { value: 'mintTo(uint256,address[])', label: 'VirviBeat batch — mintTo(uint256 id, address[] to)', standard: 'erc1155' as const },
  { value: 'mint(address,uint256,uint256,bytes)', label: 'OpenZeppelin ERC-1155 — mint(address to, uint256 id, uint256 amount, bytes data)', standard: 'erc1155' as const },
  { value: 'mint(address,uint256,uint256)', label: 'Simple ERC-1155 — mint(address to, uint256 id, uint256 amount)', standard: 'erc1155' as const },
  { value: 'safeMint(address)', label: 'OpenZeppelin ERC-721 — safeMint(address to)', standard: 'erc721' as const },
  { value: 'mint(address)', label: 'Simple ERC-721 — mint(address to)', standard: 'erc721' as const },
] as const

const CHAIN_IDS: Record<CustomBeatChain, number> = {
  polygon: 137,
  base: 8453,
  'polygon-amoy': 80002,
}

const EXPLORER_BASES: Record<CustomBeatChain, string> = {
  polygon: 'https://polygonscan.com',
  base: 'https://basescan.org',
  'polygon-amoy': 'https://amoy.polygonscan.com',
}

const IFACE_ERC1155 = '0xd9b67a26'
const IFACE_ERC721 = '0x80ac58cd'
const IFACE_ACCESS_CONTROL = '0x7965db0b'
const IFACE_ERC6454 = '0x911ec470'
const MINTER_ROLE = keccakText('MINTER_ROLE')

const PROBE_ABI = [
  'function supportsInterface(bytes4 interfaceId) external view returns (bool)',
  'function name() external view returns (string)',
  'function symbol() external view returns (string)',
  'function owner() external view returns (address)',
  'function hasRole(bytes32 role, address account) external view returns (bool)',
  'function MINTER_ROLE() external view returns (bytes32)',
  'function REISSUER_ROLE() external view returns (bytes32)',
  'function MAX_BATCH() external view returns (uint256)',
  'function uri(uint256 id) external view returns (string)',
  'function tokenURI(uint256 tokenId) external view returns (string)',
  'function isApprovedForAll(address account, address operator) external view returns (bool)',
  'function balanceOf(address account, uint256 id) external view returns (uint256)',
  'function balanceOf(address owner) external view returns (uint256)',
] as const

const DISPENSE_ABI = [
  'function exists(uint256 id) external view returns (bool)',
  'function closed(uint256 id) external view returns (bool)',
  'function minted(uint256 id, address account) external view returns (bool)',
  'function createBeat(uint256 id, bool isTradeable) external',
  'function closeBeat(uint256 id) external',
  'function mintTo(uint256 id, address[] to) external returns (uint256)',
  'function mint(address to, uint256 id, uint256 amount, bytes data) external',
  'function mint(address to, uint256 id, uint256 amount) external',
  'function safeMint(address to) external',
  'function mint(address to) external',
  'function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data) external',
  'function safeTransferFrom(address from, address to, uint256 tokenId) external',
  'function balanceOf(address account, uint256 id) external view returns (uint256)',
  'function balanceOf(address owner) external view returns (uint256)',
  'event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)',
  'event MintSkipped(uint256 indexed id, address indexed to)',
  'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)',
] as const

const ETH_ADDR_RE = /^0x[0-9a-fA-F]{40}$/
const UINT_RE = /^\d+$/
const MAX_UINT256 = (1n << 256n) - 1n
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CTRL_RE = /[\x00-\x1f\x7f]/g

function isValidUint256String(raw: string): boolean {
  if (!UINT_RE.test(raw) || raw.length > 78) return false
  try {
    return BigInt(raw) <= MAX_UINT256
  } catch {
    return false
  }
}

function stripCtrl(s: string): string {
  return s.replace(CTRL_RE, '').trim()
}

export class CustomBeatContractError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export interface ExternalTokenMetadataPreview {
  rawUri: string | null
  resolvedUrl: string | null
  name: string | null
  description: string | null
  image: string | null
  attributesCount: number
  missingTraits: Array<'name' | 'description' | 'image'>
}

export interface ContractInspectionResult {
  chain: CustomBeatChain
  chainId: number
  address: string
  explorerUrl: string
  virviMinterAddress: string | null
  hasCode: boolean
  origin: CustomBeatOrigin
  standard: CustomBeatStandard
  name: string
  symbol: string
  ownerAddress: string | null
  recommendedDistributionMode: CustomBeatDistributionMode
  recommendedMintSignature: string | null
  capabilities: BeatContractCapabilities
  compensations: string[]
  delegation: {
    minterRoleGranted: boolean | null
    vaultApproved: boolean | null
    vaultTokenBalance: string | null
  }
  tokenPreview: ExternalTokenMetadataPreview | null
}

export interface BeatContractView {
  id: string
  chain: CustomBeatChain
  chainId: number
  address: string
  explorerUrl: string
  name: string
  symbol: string
  origin: CustomBeatOrigin
  standard: CustomBeatStandard
  distributionMode: CustomBeatDistributionMode
  mintFunctionSignature: string | null
  vaultWallet: string | null
  defaultTokenId: string | null
  capabilities: BeatContractCapabilities
  compensations: string[]
  metadataOverrides: BeatContractMetadataOverrides
  delegationVerified: boolean
  delegationCheckedAt: string | null
  lastError: string | null
  linkedBeatsCount: number
  createdAt: string
  updatedAt: string
}

export function isCustomBeatChain(v: unknown): v is CustomBeatChain {
  return typeof v === 'string' && (CUSTOM_BEAT_CHAINS as readonly string[]).includes(v)
}

export function virviMinterAddress(): string | null {
  const key = config.beats.minterKey || config.contracts.deployerKey
  if (!key) return null
  try {
    return new Wallet(key).address
  } catch {
    return null
  }
}

function rpcUrlForCustomChain(chain: CustomBeatChain): string {
  if (chain === 'polygon') return config.contracts.rpc.polygon
  if (chain === 'base') return config.contracts.rpc.base
  return config.beats.rpc['polygon-amoy']
}

const rpcProviders = new Map<string, JsonRpcProvider>()
let customProviderForTests: ((chain: CustomBeatChain) => JsonRpcProvider) | null = null

export function setBeatCustomProviderForTest(fn: ((chain: CustomBeatChain) => JsonRpcProvider) | null): void {
  customProviderForTests = fn
}

export function getCustomBeatProvider(chain: CustomBeatChain): JsonRpcProvider {
  return getCustomProvider(chain)
}

function getCustomProvider(chain: CustomBeatChain): JsonRpcProvider {
  if (customProviderForTests) return customProviderForTests(chain)
  const url = rpcUrlForCustomChain(chain)
  const key = `${chain}:${url}`
  let p = rpcProviders.get(key)
  if (!p) {
    p = new JsonRpcProvider(url, { name: chain, chainId: CHAIN_IDS[chain] }, { staticNetwork: true, cacheTimeout: -1 })
    rpcProviders.set(key, p)
  }
  return p
}

export function contractScopedMetadataBaseUri(chain: CustomBeatChain, contractAddress: string): string {
  return `${config.publicUrl.replace(/\/+$/, '')}/api/beats/metadata/${chain}/${contractAddress.toLowerCase()}/`
}

export function buildCompensations(
  caps: BeatContractCapabilities,
  distributionMode: CustomBeatDistributionMode,
): string[] {
  const list: string[] = []
  if (!caps.hasOnChainMintedGuard) {
    list.push('No on-chain 1-per-wallet guard → Virvi checks claim records + live balanceOf before sending.')
  }
  if (!caps.hasReceiverGasGuard) {
    list.push('No receiver gas isolation → Virvi pre-simulates estimateGas per attendee so reverting smart wallets skip cleanly.')
  }
  if (!caps.canBatchMint || distributionMode === 'vault_transfer') {
    list.push('Single-recipient delivery → Virvi paces transfers one attendee at a time to protect nonces and gas.')
  }
  if (!caps.canCloseOnChain) {
    list.push('No on-chain close → Virvi enforces your event window and supply cap off-chain.')
  }
  if (!caps.supportsReissue) {
    list.push('No compromised-wallet Reissue → Managed externally by the contract owner.')
  }
  if (caps.metadataHostedBy === 'external') {
    list.push('External metadata → Virvi caches token URI traits and applies your fallback name, description, or artwork if any are missing.')
  }
  return list
}

function resolveIpfsUrl(raw: string): string {
  const t = raw.trim()
  if (t.startsWith('ipfs://ipfs/')) return `https://ipfs.io/ipfs/${t.slice('ipfs://ipfs/'.length)}`
  if (t.startsWith('ipfs://')) return `https://ipfs.io/ipfs/${t.slice('ipfs://'.length)}`
  return t
}

const MAX_METADATA_BYTES = 128 * 1024
const GWEI = 1_000_000_000n
const MAX_FEE_GWEI_BY_CHAIN: Record<CustomBeatChain, bigint> = {
  polygon: 1000n,
  'polygon-amoy': 1000n,
  base: 100n,
}
/** Safety ceilings preventing malicious external contracts or gas-burning receivers from draining Virvi's hot minter wallet. */
export const MAX_CUSTOM_DISPENSE_GAS_LIMIT = 600_000n
export const MAX_CUSTOM_ADMIN_GAS_LIMIT = 500_000n

/** Deterministic EIP-191 ownership message proving a user controls a contract's admin/owner or vault wallet. */
export function buildContractOwnershipMessage(params: {
  userId: string
  chain: CustomBeatChain
  address: string
  vaultWallet?: string | null
}): string {
  const lines = [
    'Virvi Custom Attendance Contract Ownership Verification',
    `Account: ${params.userId}`,
    `Chain: ${params.chain}`,
    `Contract: ${getAddress(params.address)}`,
  ]
  if (params.vaultWallet) {
    lines.push(`Vault: ${getAddress(params.vaultWallet)}`)
  }
  return lines.join('\n')
}

function isVirviSharedBeatContract(chain: CustomBeatChain, addressLower: string): boolean {
  const candidates = [config.beats.contracts?.polygon, config.beats.contracts?.['polygon-amoy']]
    .filter((a): a is string => Boolean(a && ETH_ADDR_RE.test(a.trim())))
    .map((a) => a.trim().toLowerCase())
  if (candidates.includes(addressLower)) return true
  if (chain === 'polygon' && config.beats.contracts?.polygon?.toLowerCase() === addressLower) return true
  if (chain === 'polygon-amoy' && config.beats.contracts?.['polygon-amoy']?.toLowerCase() === addressLower) return true
  return false
}

function isSafeExternalFetchUrl(urlStr: string, opts: { httpsOnly?: boolean } = {}): boolean {
  if (!urlStr || urlStr.length > 2048 || /[\x00-\x1f\x7f]/.test(urlStr)) return false
  try {
    const u = new URL(urlStr)
    if (opts.httpsOnly ? u.protocol !== 'https:' : u.protocol !== 'https:' && u.protocol !== 'http:') return false
    if (u.username || u.password) return false
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
    if (!h || isPrivateHostname(h)) return false
    if (isIP(h) && isPrivateAddress(h)) return false
    return true
  } catch {
    return false
  }
}

async function resolveAndVerifyPublicUrl(urlStr: string): Promise<boolean> {
  try {
    await assertPublicHttpUrl(urlStr)
    return true
  } catch {
    return false
  }
}

const metadataAgent = guardedAgent()

async function readTextBounded(res: UndiciResponse, maxBytes: number): Promise<string | null> {
  const lenHeader = res.headers.get('content-length')
  if (lenHeader !== null) {
    const declared = Number(lenHeader)
    if (!/^\d+$/.test(lenHeader.trim()) || !Number.isFinite(declared) || declared > maxBytes) {
      await res.body?.cancel().catch(() => {})
      return null
    }
  }
  if (!res.body) {
    const text = await res.text()
    return Buffer.byteLength(text, 'utf8') <= maxBytes ? text : null
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total).toString('utf8')
}

function substituteErc1155Id(uri: string, tokenId: string): string {
  if (!uri.includes('{id}')) return uri
  try {
    const hex64 = BigInt(tokenId).toString(16).padStart(64, '0')
    return uri.replace(/\{id\}/g, hex64)
  } catch {
    return uri
  }
}

async function fetchExternalMetadataPreview(
  rawUri: string | null,
  tokenId: string,
): Promise<ExternalTokenMetadataPreview> {
  const empty: ExternalTokenMetadataPreview = {
    rawUri,
    resolvedUrl: null,
    name: null,
    description: null,
    image: null,
    attributesCount: 0,
    missingTraits: ['name', 'description', 'image'],
  }
  if (!rawUri || !rawUri.trim()) return empty

  const expanded = substituteErc1155Id(rawUri.trim(), tokenId)
  let json: Record<string, unknown> | null = null
  let resolvedUrl: string | null = null

  if (expanded.startsWith('data:application/json;base64,')) {
    try {
      const b64 = expanded.slice('data:application/json;base64,'.length)
      if (b64.length > Math.ceil((MAX_METADATA_BYTES * 4) / 3) + 4) return empty
      const rawBuf = Buffer.from(b64, 'base64')
      if (rawBuf.byteLength > MAX_METADATA_BYTES) return empty
      json = JSON.parse(rawBuf.toString('utf8')) as Record<string, unknown>
    } catch {
      return empty
    }
  } else {
    resolvedUrl = resolveIpfsUrl(expanded)
    if (!(await resolveAndVerifyPublicUrl(resolvedUrl))) {
      return { ...empty, resolvedUrl }
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 4_000)
    try {
      const res = await undiciFetch(resolvedUrl, {
        dispatcher: metadataAgent,
        signal: controller.signal,
        redirect: 'manual',
        headers: { Accept: 'application/json' },
      })
      if (res.ok) {
        const text = await readTextBounded(res, MAX_METADATA_BYTES)
        if (text !== null) {
          json = JSON.parse(text) as Record<string, unknown>
        }
      } else {
        await res.body?.cancel().catch(() => {})
      }
    } catch {
      return { ...empty, resolvedUrl }
    } finally {
      clearTimeout(timer)
    }
  }

  const name = typeof json?.name === 'string' && json.name.trim() ? json.name.trim() : null
  const description = typeof json?.description === 'string' && json.description.trim() ? json.description.trim() : null
  const rawImg =
    typeof json?.image === 'string' && json.image.trim()
      ? json.image.trim()
      : typeof json?.image_url === 'string' && json.image_url.trim()
        ? json.image_url.trim()
        : null
  const candidateImage = rawImg ? resolveIpfsUrl(rawImg) : null
  const image = candidateImage && isSafeExternalFetchUrl(candidateImage) ? candidateImage : null
  const attributesCount = Array.isArray(json?.attributes) ? json.attributes.length : 0

  const missingTraits: Array<'name' | 'description' | 'image'> = []
  if (!name) missingTraits.push('name')
  if (!description) missingTraits.push('description')
  if (!image) missingTraits.push('image')

  return {
    rawUri,
    resolvedUrl,
    name,
    description,
    image,
    attributesCount,
    missingTraits,
  }
}

export type ContractInspectorFn = (
  chain: CustomBeatChain,
  address: string,
  opts?: { tokenId?: string | null; vaultWallet?: string | null },
) => Promise<ContractInspectionResult>

let customInspectorForTests: ContractInspectorFn | null = null

export function setBeatContractInspectorForTest(fn: ContractInspectorFn | null): void {
  customInspectorForTests = fn
}

export async function inspectExternalBeatContract(
  chain: CustomBeatChain,
  rawAddress: string,
  opts: { tokenId?: string | null; vaultWallet?: string | null } = {},
): Promise<ContractInspectionResult> {
  const cleanAddr = rawAddress.trim()
  if (!ETH_ADDR_RE.test(cleanAddr)) {
    throw new CustomBeatContractError(400, 'invalid_address', 'Contract address must be a valid 0x Ethereum address.')
  }
  const address = getAddress(cleanAddr)

  const cleanTokenId = opts.tokenId?.trim() || null
  if (cleanTokenId !== null && !isValidUint256String(cleanTokenId)) {
    throw new CustomBeatContractError(400, 'invalid_token_id', 'Token ID must be a non-negative integer.')
  }

  let vaultWallet: string | null = null
  if (opts.vaultWallet?.trim()) {
    if (!ETH_ADDR_RE.test(opts.vaultWallet.trim())) {
      throw new CustomBeatContractError(400, 'invalid_vault_wallet', 'Vault wallet must be a valid 0x address.')
    }
    const normalizedVault = getAddress(opts.vaultWallet.trim())
    if (normalizedVault === ZeroAddress) {
      throw new CustomBeatContractError(400, 'invalid_vault_wallet', 'Vault wallet cannot be the zero address.')
    }
    vaultWallet = normalizedVault
  }

  if (customInspectorForTests) {
    return customInspectorForTests(chain, address, { tokenId: cleanTokenId, vaultWallet })
  }

  const provider = getCustomProvider(chain)
  const code = await provider.getCode(address)
  if (!code || code === '0x') {
    throw new CustomBeatContractError(
      400,
      'not_a_contract',
      `No deployed contract bytecode found at ${address} on ${chain}. Check the chain and address.`,
    )
  }

  const c = new Contract(address, PROBE_ABI, provider)
  const minter = virviMinterAddress()

  const [
    is1155,
    is721,
    isAccessControl,
    isSoulbound,
    nameRes,
    symbolRes,
    ownerRes,
    hasMinterRoleConst,
    hasReissuerRoleConst,
    hasMaxBatchConst,
  ] = await Promise.all([
    c.supportsInterface(IFACE_ERC1155).catch(() => false) as Promise<boolean>,
    c.supportsInterface(IFACE_ERC721).catch(() => false) as Promise<boolean>,
    c.supportsInterface(IFACE_ACCESS_CONTROL).catch(() => false) as Promise<boolean>,
    c.supportsInterface(IFACE_ERC6454).catch(() => false) as Promise<boolean>,
    c.name().catch(() => null) as Promise<string | null>,
    c.symbol().catch(() => null) as Promise<string | null>,
    c.owner().catch(() => null) as Promise<string | null>,
    c.MINTER_ROLE().catch(() => null) as Promise<string | null>,
    c.REISSUER_ROLE().catch(() => null) as Promise<string | null>,
    c.MAX_BATCH().catch(() => null) as Promise<bigint | null>,
  ])

  let standard: CustomBeatStandard
  if (is1155) {
    standard = 'erc1155'
  } else if (is721) {
    standard = 'erc721'
  } else {
    // Fallback heuristic if ERC-165 isn't implemented: try ERC-1155 uri(0) vs ERC-721 tokenURI(0)
    const uriOk = await c.uri(0n).then(() => true).catch(() => false)
    if (uriOk) {
      standard = 'erc1155'
    } else {
      throw new CustomBeatContractError(
        400,
        'unsupported_standard',
        'Contract does not report ERC-1155 or ERC-721 support via ERC-165. Only ERC-1155 and ERC-721 attendance tokens are supported.',
      )
    }
  }

  const isVirviBranded = Boolean(
    standard === 'erc1155' &&
      matchesRuntimeBytecode(code, VIRVI_BRANDED_BEAT_DEPLOYED_BYTECODE, VIRVI_BRANDED_BEAT_IMMUTABLE_RANGES) &&
      hasMinterRoleConst &&
      hasReissuerRoleConst &&
      hasMaxBatchConst &&
      hasMaxBatchConst > 0n,
  )

  const minterRoleBytes = hasMinterRoleConst || MINTER_ROLE
  const [minterRoleGranted, vaultApproved, vaultTokenBalance] = await Promise.all([
    minter && (isAccessControl || hasMinterRoleConst)
      ? (c.hasRole(minterRoleBytes, minter).catch(() => null) as Promise<boolean | null>)
      : Promise.resolve(null),
    minter && vaultWallet
      ? (c.isApprovedForAll(vaultWallet, minter).catch(() => null) as Promise<boolean | null>)
      : Promise.resolve(null),
    vaultWallet && standard === 'erc1155' && cleanTokenId !== null
      ? (c['balanceOf(address,uint256)'](vaultWallet, BigInt(cleanTokenId))
          .then((b: bigint) => b.toString())
          .catch(() => null) as Promise<string | null>)
      : vaultWallet && standard === 'erc721'
        ? (c['balanceOf(address)'](vaultWallet)
            .then((b: bigint) => b.toString())
            .catch(() => null) as Promise<string | null>)
        : Promise.resolve(null),
  ])

  const capabilities: BeatContractCapabilities = isVirviBranded
    ? {
        canCreateTokenOnChain: true,
        canBatchMint: true,
        hasOnChainMintedGuard: true,
        hasReceiverGasGuard: true,
        supportsSoulbound: Boolean(isSoulbound),
        canCloseOnChain: true,
        supportsReissue: true,
        supportsAccessControl: true,
        metadataHostedBy: 'virvi',
      }
    : {
        canCreateTokenOnChain: false,
        canBatchMint: false,
        hasOnChainMintedGuard: false,
        hasReceiverGasGuard: false,
        supportsSoulbound: Boolean(isSoulbound),
        canCloseOnChain: false,
        supportsReissue: false,
        supportsAccessControl: Boolean(isAccessControl || hasMinterRoleConst),
        metadataHostedBy: 'external',
      }

  const recommendedDistributionMode: CustomBeatDistributionMode =
    isVirviBranded || minterRoleGranted || capabilities.supportsAccessControl ? 'delegated_mint' : 'vault_transfer'

  const recommendedMintSignature = isVirviBranded
    ? 'mintTo(uint256,address[])'
    : recommendedDistributionMode === 'delegated_mint'
      ? standard === 'erc1155'
        ? 'mint(address,uint256,uint256,bytes)'
        : 'safeMint(address)'
      : null

  let tokenPreview: ExternalTokenMetadataPreview | null = null
  if (cleanTokenId !== null) {
    const rawUri =
      standard === 'erc1155'
        ? await (c.uri(BigInt(cleanTokenId)).catch(() => null) as Promise<string | null>)
        : await (c.tokenURI(BigInt(cleanTokenId)).catch(() => null) as Promise<string | null>)
    tokenPreview = await fetchExternalMetadataPreview(rawUri, cleanTokenId)
  }

  const cleanName = typeof nameRes === 'string' ? stripCtrl(nameRes).slice(0, 120) : ''
  const cleanSymbol = typeof symbolRes === 'string' ? stripCtrl(symbolRes).slice(0, 32) : ''
  const parsedOwner = typeof ownerRes === 'string' && ETH_ADDR_RE.test(ownerRes) ? getAddress(ownerRes) : null
  const ownerAddress = parsedOwner && parsedOwner !== ZeroAddress ? parsedOwner : null

  return {
    chain,
    chainId: CHAIN_IDS[chain],
    address,
    explorerUrl: `${EXPLORER_BASES[chain]}/address/${address}`,
    virviMinterAddress: minter,
    hasCode: true,
    origin: isVirviBranded ? 'virvi_branded' : 'external_imported',
    standard,
    name: cleanName || `Imported ${standard.toUpperCase()}`,
    symbol: cleanSymbol,
    ownerAddress,
    recommendedDistributionMode,
    recommendedMintSignature,
    capabilities,
    compensations: buildCompensations(capabilities, recommendedDistributionMode),
    delegation: {
      minterRoleGranted,
      vaultApproved,
      vaultTokenBalance,
    },
    tokenPreview,
  }
}

function sanitizeOverrides(raw: unknown): BeatContractMetadataOverrides {
  if (!raw || typeof raw !== 'object') return {}
  const obj = raw as Record<string, unknown>
  const out: BeatContractMetadataOverrides = {}
  if (typeof obj.fallbackName === 'string') {
    const cleaned = stripCtrl(obj.fallbackName).slice(0, 120)
    if (cleaned) out.fallbackName = cleaned
  }
  if (typeof obj.fallbackDescription === 'string') {
    const cleaned = obj.fallbackDescription.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim().slice(0, 1000)
    if (cleaned) out.fallbackDescription = cleaned
  }
  if (typeof obj.fallbackImageUrl === 'string' && obj.fallbackImageUrl.trim()) {
    const u = resolveIpfsUrl(obj.fallbackImageUrl.trim())
    if (!isSafeExternalFetchUrl(u, { httpsOnly: true })) {
      throw new CustomBeatContractError(400, 'invalid_image_url', 'Fallback image URL must be a valid https:// or ipfs:// URL.')
    }
    out.fallbackImageUrl = u
  }
  if (typeof obj.externalUrl === 'string' && obj.externalUrl.trim()) {
    const u = obj.externalUrl.trim()
    if (!isSafeExternalFetchUrl(u, { httpsOnly: true })) {
      throw new CustomBeatContractError(400, 'invalid_url', 'External URL must be a valid https:// URL.')
    }
    out.externalUrl = u
  }
  return out
}

function formatContractRow(
  row: typeof beatContracts.$inferSelect,
  linkedBeatsCount: number,
): BeatContractView {
  return {
    id: row.id,
    chain: row.chain,
    chainId: CHAIN_IDS[row.chain],
    address: row.address,
    explorerUrl: `${EXPLORER_BASES[row.chain]}/address/${row.address}`,
    name: row.name,
    symbol: row.symbol,
    origin: row.origin,
    standard: row.standard,
    distributionMode: row.distributionMode,
    mintFunctionSignature: row.mintFunctionSignature,
    vaultWallet: row.vaultWallet,
    defaultTokenId: row.defaultTokenId,
    capabilities: row.capabilities,
    compensations: buildCompensations(row.capabilities, row.distributionMode),
    metadataOverrides: row.metadataOverrides ?? {},
    delegationVerified: row.delegationVerified,
    delegationCheckedAt: row.delegationCheckedAt ? row.delegationCheckedAt.toISOString() : null,
    lastError: row.lastError,
    linkedBeatsCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function listCustomBeatContractsForUser(userId: string) {
  if (!UUID_RE.test(userId)) {
    return {
      virviMinterAddress: virviMinterAddress(),
      supportedMintSignatures: SUPPORTED_MINT_SIGNATURES,
      contracts: [],
    }
  }
  const rows = await db
    .select()
    .from(beatContracts)
    .where(eq(beatContracts.ownerUserId, userId))
    .orderBy(desc(beatContracts.createdAt))

  const ids = rows.map((r) => r.id)
  const counts = new Map<string, number>()
  if (ids.length > 0) {
    const countRows = await db
      .select({
        customContractId: beats.customContractId,
        cnt: sql<number>`count(*)::int`,
      })
      .from(beats)
      .where(inArray(beats.customContractId, ids))
      .groupBy(beats.customContractId)
    for (const r of countRows) {
      if (r.customContractId) counts.set(r.customContractId, Number(r.cnt))
    }
  }

  return {
    virviMinterAddress: virviMinterAddress(),
    supportedMintSignatures: SUPPORTED_MINT_SIGNATURES,
    contracts: rows.map((r) => formatContractRow(r, counts.get(r.id) ?? 0)),
  }
}

export interface ImportCustomBeatContractInput {
  chain?: unknown
  address?: unknown
  name?: unknown
  distributionMode?: unknown
  mintFunctionSignature?: unknown
  vaultWallet?: unknown
  defaultTokenId?: unknown
  metadataOverrides?: unknown
  ownershipSignature?: unknown
}

/**
 * Verifies the authenticated Virvi account actually controls either:
 * - the vault wallet (in `vault_transfer` mode), or
 * - the contract's on-chain `owner()` / admin wallet (in `delegated_mint` mode),
 * via either an already-linked verified Virvi wallet / Proof binding OR an EIP-191 ownership signature.
 * Prevents cross-tenant hijacking of another organizer's delegated contract or approved vault.
 */
async function assertContractOwnershipProof(params: {
  userId: string
  chain: CustomBeatChain
  contractAddress: string
  distributionMode: CustomBeatDistributionMode
  expectedOwnerAddress: string | null
  vaultWallet: string | null
  ownershipSignature: unknown
}): Promise<void> {
  const requiredWallet =
    params.distributionMode === 'vault_transfer'
      ? params.vaultWallet
      : params.expectedOwnerAddress

  if (!requiredWallet) {
    throw new CustomBeatContractError(
      403,
      'ownership_proof_required',
      params.distributionMode === 'vault_transfer'
        ? 'A vault wallet address is required to verify ownership.'
        : 'Could not determine an on-chain owner/admin address for this contract. Use Pre-Minted Vault Transfer mode with a verified wallet you control.',
    )
  }

  const requiredLower = requiredWallet.toLowerCase()
  const knownWallets = await getUserKnownWalletsLower(params.userId)
  if (knownWallets.includes(requiredLower)) {
    return
  }

  if (typeof params.ownershipSignature === 'string' && params.ownershipSignature.trim()) {
    const msg = buildContractOwnershipMessage({
      userId: params.userId,
      chain: params.chain,
      address: params.contractAddress,
      vaultWallet: params.distributionMode === 'vault_transfer' ? params.vaultWallet : null,
    })
    try {
      const recovered = verifyMessage(msg, params.ownershipSignature.trim()).toLowerCase()
      if (recovered === requiredLower) return
    } catch {
      // fall through to 403
    }
    throw new CustomBeatContractError(
      403,
      'invalid_ownership_signature',
      `Ownership signature does not match ${getAddress(requiredWallet)}. Sign the verification message with that wallet or link it to your Virvi account.`,
    )
  }

  throw new CustomBeatContractError(
    403,
    'ownership_proof_required',
    `Link ${getAddress(requiredWallet)} to your Virvi account (or sign an ownership proof with that wallet) before connecting this contract.`,
  )
}

export async function importCustomBeatContract(
  userId: string,
  input: ImportCustomBeatContractInput,
): Promise<BeatContractView> {
  const chain: CustomBeatChain = input.chain === undefined ? 'polygon' : isCustomBeatChain(input.chain)
    ? input.chain
    : (() => {
        throw new CustomBeatContractError(400, 'invalid_chain', 'Chain must be polygon, base, or polygon-amoy.')
      })()

  if (typeof input.address !== 'string' || !input.address.trim()) {
    throw new CustomBeatContractError(400, 'address_required', 'Contract address is required.')
  }
  const cleanAddr = input.address.trim()
  if (!ETH_ADDR_RE.test(cleanAddr)) {
    throw new CustomBeatContractError(400, 'invalid_address', 'Contract address must be a valid 0x Ethereum address.')
  }
  const normalizedAddrLower = getAddress(cleanAddr).toLowerCase()
  if (isVirviSharedBeatContract(chain, normalizedAddrLower)) {
    throw new CustomBeatContractError(
      400,
      'virvi_shared_contract_forbidden',
      "Virvi's shared BEAT contract cannot be imported as a custom contract.",
    )
  }

  let distributionMode: CustomBeatDistributionMode
  if (input.distributionMode === undefined) {
    distributionMode = 'delegated_mint'
  } else if (input.distributionMode === 'delegated_mint' || input.distributionMode === 'vault_transfer') {
    distributionMode = input.distributionMode
  } else {
    throw new CustomBeatContractError(400, 'invalid_distribution_mode', 'Distribution mode must be delegated_mint or vault_transfer.')
  }

  let normalizedVault: string | null = null
  if (distributionMode === 'vault_transfer') {
    const vaultWalletRaw = typeof input.vaultWallet === 'string' && input.vaultWallet.trim() ? input.vaultWallet.trim() : null
    if (!vaultWalletRaw) {
      throw new CustomBeatContractError(
        400,
        'vault_wallet_required',
        'Provide the holder wallet address that owns the pre-minted tokens for vault transfer mode.',
      )
    }
    if (!ETH_ADDR_RE.test(vaultWalletRaw)) {
      throw new CustomBeatContractError(400, 'invalid_vault_wallet', 'Vault wallet must be a valid 0x address.')
    }
    normalizedVault = getAddress(vaultWalletRaw)
    if (normalizedVault === ZeroAddress) {
      throw new CustomBeatContractError(400, 'invalid_vault_wallet', 'Vault wallet cannot be the zero address.')
    }
  }

  const defaultTokenId =
    typeof input.defaultTokenId === 'string' && input.defaultTokenId.trim()
      ? input.defaultTokenId.trim()
      : null
  if (defaultTokenId !== null && !isValidUint256String(defaultTokenId)) {
    throw new CustomBeatContractError(400, 'invalid_token_id', 'Default token ID must be a non-negative integer.')
  }

  const inspected = await inspectExternalBeatContract(chain, input.address, {
    tokenId: defaultTokenId,
    vaultWallet: normalizedVault,
  })

  // Prevent cross-tenant takeover: verify the caller controls the owner/admin or vault wallet
  await assertContractOwnershipProof({
    userId,
    chain,
    contractAddress: inspected.address,
    distributionMode,
    expectedOwnerAddress: inspected.ownerAddress,
    vaultWallet: normalizedVault,
    ownershipSignature: input.ownershipSignature,
  })

  const mintSigRaw =
    typeof input.mintFunctionSignature === 'string' && input.mintFunctionSignature.trim()
      ? input.mintFunctionSignature.trim()
      : inspected.recommendedMintSignature

  if (distributionMode === 'delegated_mint') {
    const allowed = new Set<string>(SUPPORTED_MINT_SIGNATURES.map((s) => s.value))
    if (!mintSigRaw || !allowed.has(mintSigRaw)) {
      throw new CustomBeatContractError(
        400,
        'unsupported_mint_signature',
        'Select a supported mint function signature, or switch to Pre-Minted Vault Transfer mode.',
      )
    }
  }

  const cleanedInputName = typeof input.name === 'string' ? stripCtrl(input.name) : ''
  const displayName =
    cleanedInputName.length >= 2
      ? cleanedInputName.slice(0, 120)
      : stripCtrl(inspected.name).slice(0, 120) || 'Imported Contract'
  const cleanSymbol = stripCtrl(inspected.symbol).slice(0, 32)

  const overrides = sanitizeOverrides(input.metadataOverrides)
  const delegationVerified =
    distributionMode === 'delegated_mint'
      ? inspected.delegation.minterRoleGranted === true
      : inspected.delegation.vaultApproved === true

  const addressLower = inspected.address.toLowerCase()
  const now = new Date()
  const created = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`beat_contract:${chain}:${addressLower}`}))`)
    // Enforce global uniqueness for delegated-mint contracts (and per-vault uniqueness for vault_transfer)
    const existingOwners = await tx
      .select({ id: beatContracts.id, ownerUserId: beatContracts.ownerUserId, distributionMode: beatContracts.distributionMode, vaultWallet: beatContracts.vaultWallet })
      .from(beatContracts)
      .where(and(eq(beatContracts.chain, chain), eq(beatContracts.addressLower, addressLower), ne(beatContracts.ownerUserId, userId)))
    for (const other of existingOwners) {
      if (
        distributionMode === 'delegated_mint' ||
        other.distributionMode === 'delegated_mint' ||
        (normalizedVault && other.vaultWallet?.toLowerCase() === normalizedVault.toLowerCase())
      ) {
        throw new CustomBeatContractError(
          409,
          'contract_owned_by_another_account',
          'This contract is already connected to another Virvi account.',
        )
      }
    }

    const [row] = await tx
      .insert(beatContracts)
      .values({
        ownerUserId: userId,
        chain,
        address: inspected.address,
        addressLower,
        name: displayName,
        symbol: cleanSymbol,
        origin: inspected.origin,
        standard: inspected.standard,
        distributionMode,
        mintFunctionSignature: distributionMode === 'delegated_mint' ? mintSigRaw : null,
        vaultWallet: normalizedVault,
        defaultTokenId,
        capabilities: inspected.capabilities,
        metadataOverrides: overrides,
        delegationVerified,
        delegationCheckedAt: now,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [beatContracts.ownerUserId, beatContracts.chain, beatContracts.addressLower],
        set: {
          name: displayName,
          symbol: cleanSymbol,
          origin: inspected.origin,
          standard: inspected.standard,
          distributionMode,
          mintFunctionSignature: distributionMode === 'delegated_mint' ? mintSigRaw : null,
          vaultWallet: normalizedVault,
          defaultTokenId,
          capabilities: inspected.capabilities,
          metadataOverrides: overrides,
          delegationVerified,
          delegationCheckedAt: now,
          lastError: null,
          updatedAt: now,
        },
      })
      .returning()
    return row
  })

  return formatContractRow(created, 0)
}

export async function verifyCustomBeatContractDelegation(
  userId: string,
  contractId: string,
): Promise<{ contract: BeatContractView; inspection: ContractInspectionResult }> {
  if (!UUID_RE.test(userId) || !UUID_RE.test(contractId)) {
    throw new CustomBeatContractError(404, 'contract_not_found', 'Imported contract not found.')
  }
  const [row] = await db
    .select()
    .from(beatContracts)
    .where(and(eq(beatContracts.id, contractId), eq(beatContracts.ownerUserId, userId)))
    .limit(1)
  if (!row) {
    throw new CustomBeatContractError(404, 'contract_not_found', 'Imported contract not found.')
  }

  const inspection = await inspectExternalBeatContract(row.chain, row.address, {
    tokenId: row.defaultTokenId,
    vaultWallet: row.vaultWallet,
  })
  const verified =
    row.distributionMode === 'delegated_mint'
      ? inspection.delegation.minterRoleGranted === true
      : inspection.delegation.vaultApproved === true

  const now = new Date()
  const [updated] = await db
    .update(beatContracts)
    .set({
      capabilities: inspection.capabilities,
      delegationVerified: verified,
      delegationCheckedAt: now,
      lastError: verified
        ? null
        : row.distributionMode === 'delegated_mint'
          ? 'Virvi minter does not hold MINTER_ROLE on this contract yet.'
          : 'Vault wallet has not approved Virvi dispenser via setApprovalForAll yet.',
      updatedAt: now,
    })
    .where(and(eq(beatContracts.id, row.id), eq(beatContracts.ownerUserId, userId)))
    .returning()

  return {
    contract: formatContractRow(updated, 0),
    inspection,
  }
}

export async function updateCustomBeatContract(
  userId: string,
  contractId: string,
  input: {
    name?: unknown
    defaultTokenId?: unknown
    vaultWallet?: unknown
    distributionMode?: unknown
    mintFunctionSignature?: unknown
    metadataOverrides?: unknown
    ownershipSignature?: unknown
  },
): Promise<BeatContractView> {
  if (!UUID_RE.test(userId) || !UUID_RE.test(contractId)) {
    throw new CustomBeatContractError(404, 'contract_not_found', 'Imported contract not found.')
  }
  const [row] = await db
    .select()
    .from(beatContracts)
    .where(and(eq(beatContracts.id, contractId), eq(beatContracts.ownerUserId, userId)))
    .limit(1)
  if (!row) {
    throw new CustomBeatContractError(404, 'contract_not_found', 'Imported contract not found.')
  }

  const patch: Partial<typeof beatContracts.$inferInsert> = { updatedAt: new Date() }
  let delegationChanged = false

  if (typeof input.name === 'string') {
    const cleaned = stripCtrl(input.name)
    if (cleaned.length >= 2) patch.name = cleaned.slice(0, 120)
  }
  if (input.defaultTokenId !== undefined) {
    if (input.defaultTokenId === null || input.defaultTokenId === '') {
      patch.defaultTokenId = null
    } else if (typeof input.defaultTokenId === 'string' && isValidUint256String(input.defaultTokenId.trim())) {
      patch.defaultTokenId = input.defaultTokenId.trim()
    } else {
      throw new CustomBeatContractError(400, 'invalid_token_id', 'Default token ID must be a non-negative integer.')
    }
  }

  let nextMode: CustomBeatDistributionMode = row.distributionMode
  if (input.distributionMode !== undefined) {
    if (input.distributionMode === 'delegated_mint' || input.distributionMode === 'vault_transfer') {
      nextMode = input.distributionMode
    } else {
      throw new CustomBeatContractError(400, 'invalid_distribution_mode', 'Distribution mode must be delegated_mint or vault_transfer.')
    }
  }
  if (nextMode !== row.distributionMode) {
    delegationChanged = true
    patch.distributionMode = nextMode
  }

  let nextVault = row.vaultWallet
  let vaultChanged = false
  if (input.vaultWallet !== undefined) {
    if (input.vaultWallet === null || input.vaultWallet === '') {
      if (row.vaultWallet !== null) delegationChanged = true
      nextVault = null
      patch.vaultWallet = null
    } else if (typeof input.vaultWallet === 'string' && ETH_ADDR_RE.test(input.vaultWallet.trim())) {
      const normalized = getAddress(input.vaultWallet.trim())
      if (normalized === ZeroAddress) {
        throw new CustomBeatContractError(400, 'invalid_vault_wallet', 'Vault wallet cannot be the zero address.')
      }
      if (normalized.toLowerCase() !== row.vaultWallet?.toLowerCase()) {
        vaultChanged = true
        delegationChanged = true
      }
      nextVault = normalized
      patch.vaultWallet = normalized
    } else {
      throw new CustomBeatContractError(400, 'invalid_vault_wallet', 'Vault wallet must be a valid 0x address.')
    }
  }

  // Switching to or remaining in vault_transfer requires a verified vault wallet
  if (nextMode === 'vault_transfer' && !nextVault) {
    throw new CustomBeatContractError(
      400,
      'vault_wallet_required',
      'Provide the holder wallet address that owns the pre-minted tokens for vault transfer mode.',
    )
  }
  if (vaultChanged && nextVault) {
    await assertContractOwnershipProof({
      userId,
      chain: row.chain,
      contractAddress: row.address,
      distributionMode: 'vault_transfer',
      expectedOwnerAddress: null,
      vaultWallet: nextVault,
      ownershipSignature: input.ownershipSignature,
    })
  } else if (nextMode === 'vault_transfer' && row.distributionMode !== 'vault_transfer' && nextVault) {
    await assertContractOwnershipProof({
      userId,
      chain: row.chain,
      contractAddress: row.address,
      distributionMode: 'vault_transfer',
      expectedOwnerAddress: null,
      vaultWallet: nextVault,
      ownershipSignature: input.ownershipSignature,
    })
  }

  // Switching from vault_transfer to delegated_mint MUST prove control of the contract's on-chain owner()
  // so a token holder cannot escalate into delegated minting on someone else's contract.
  if (nextMode === 'delegated_mint' && row.distributionMode !== 'delegated_mint') {
    const inspected = await inspectExternalBeatContract(row.chain, row.address, {
      tokenId: patch.defaultTokenId !== undefined ? patch.defaultTokenId : row.defaultTokenId,
      vaultWallet: nextVault,
    })
    await assertContractOwnershipProof({
      userId,
      chain: row.chain,
      contractAddress: row.address,
      distributionMode: 'delegated_mint',
      expectedOwnerAddress: inspected.ownerAddress,
      vaultWallet: null,
      ownershipSignature: input.ownershipSignature,
    })
  }

  if (input.mintFunctionSignature !== undefined) {
    if (input.mintFunctionSignature === null || input.mintFunctionSignature === '') {
      if (row.mintFunctionSignature !== null) delegationChanged = true
      patch.mintFunctionSignature = null
    } else if (typeof input.mintFunctionSignature === 'string') {
      const sig = input.mintFunctionSignature.trim()
      const allowed = new Set<string>(SUPPORTED_MINT_SIGNATURES.map((s) => s.value))
      if (!allowed.has(sig)) {
        throw new CustomBeatContractError(400, 'unsupported_mint_signature', 'Select a supported mint function signature.')
      }
      if (sig !== row.mintFunctionSignature) delegationChanged = true
      patch.mintFunctionSignature = sig
    } else {
      throw new CustomBeatContractError(400, 'unsupported_mint_signature', 'Invalid mint function signature.')
    }
  }
  if (delegationChanged) {
    patch.delegationVerified = false
    patch.lastError = 'Configuration changed — re-verify delegation before using for live BEATs.'
  }
  if (input.metadataOverrides !== undefined) {
    patch.metadataOverrides = sanitizeOverrides(input.metadataOverrides)
  }

  const updated = await db.transaction(async (tx) => {
    if (nextMode !== row.distributionMode || vaultChanged) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`beat_contract:${row.chain}:${row.addressLower}`}))`)
      const existingOwners = await tx
        .select({ id: beatContracts.id, distributionMode: beatContracts.distributionMode, vaultWallet: beatContracts.vaultWallet })
        .from(beatContracts)
        .where(and(eq(beatContracts.chain, row.chain), eq(beatContracts.addressLower, row.addressLower), ne(beatContracts.ownerUserId, userId)))
      for (const other of existingOwners) {
        if (
          nextMode === 'delegated_mint' ||
          other.distributionMode === 'delegated_mint' ||
          (nextVault && other.vaultWallet?.toLowerCase() === nextVault.toLowerCase())
        ) {
          throw new CustomBeatContractError(
            409,
            'contract_owned_by_another_account',
            'This contract is already connected to another Virvi account.',
          )
        }
      }
    }
    const [saved] = await tx
      .update(beatContracts)
      .set(patch)
      .where(and(eq(beatContracts.id, row.id), eq(beatContracts.ownerUserId, userId)))
      .returning()
    if (!saved) {
      throw new CustomBeatContractError(404, 'contract_not_found', 'Imported contract not found.')
    }
    return saved
  })

  return formatContractRow(updated, 0)
}

export async function deleteCustomBeatContract(userId: string, contractId: string): Promise<void> {
  if (!UUID_RE.test(userId) || !UUID_RE.test(contractId)) {
    throw new CustomBeatContractError(404, 'contract_not_found', 'Imported contract not found.')
  }
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`beat_contract_delete:${contractId}`}))`)
    const [row] = await tx
      .select({ id: beatContracts.id })
      .from(beatContracts)
      .where(and(eq(beatContracts.id, contractId), eq(beatContracts.ownerUserId, userId)))
      .limit(1)
    if (!row) {
      throw new CustomBeatContractError(404, 'contract_not_found', 'Imported contract not found.')
    }

    const [inUse] = await tx
      .select({ id: beats.id })
      .from(beats)
      .where(and(eq(beats.customContractId, row.id), inArray(beats.status, ['paid', 'live'])))
      .limit(1)
    if (inUse) {
      throw new CustomBeatContractError(
        409,
        'contract_in_use',
        'This contract is attached to an active or paid BEAT event and cannot be removed right now.',
      )
    }

    await tx.delete(beatContracts).where(and(eq(beatContracts.id, row.id), eq(beatContracts.ownerUserId, userId)))
  })
}

/**
 * Capability-aware single-recipient dispenser for imported external contracts (delegated mint OR
 * pre-minted vault safeTransferFrom). Compensates for missing on-chain duplicate & receiver guards.
 */
export async function dispenseFromCustomBeatContract(
  contractRow: typeof beatContracts.$inferSelect,
  params: { toWallet: string; tokenId?: string | null },
): Promise<{
  status: 'minted' | 'already_held' | 'skipped_receiver'
  txHash?: string
  blockNumber?: number
  mintedTokenId?: string | null
}> {
  const key = config.beats.minterKey || config.contracts.deployerKey
  if (!key) {
    throw new CustomBeatContractError(503, 'minter_not_configured', 'Virvi minter key is not configured.')
  }

  if (typeof params.toWallet !== 'string' || !ETH_ADDR_RE.test(params.toWallet.trim())) {
    throw new CustomBeatContractError(400, 'invalid_recipient', 'Recipient wallet must be a valid 0x address.')
  }
  const to = getAddress(params.toWallet.trim())
  if (to === ZeroAddress) {
    throw new CustomBeatContractError(400, 'invalid_recipient', 'Recipient wallet cannot be the zero address.')
  }
  const tokenIdStr = params.tokenId ?? contractRow.defaultTokenId
  if (tokenIdStr !== null && !isValidUint256String(tokenIdStr)) {
    throw new CustomBeatContractError(400, 'invalid_token_id', 'Token ID must be a valid uint256 integer.')
  }
  const provider = getCustomProvider(contractRow.chain)
  const signer = new Wallet(key, provider)
  const contract = new Contract(contractRow.address, DISPENSE_ABI, signer)

  // 1. Compensate for missing on-chain 1-per-wallet guard via live balanceOf check
  if (!contractRow.capabilities.hasOnChainMintedGuard) {
    const existingBal: bigint =
      contractRow.standard === 'erc1155' && tokenIdStr !== null
        ? await contract['balanceOf(address,uint256)'](to, BigInt(tokenIdStr)).catch(() => 0n)
        : await contract['balanceOf(address)'](to).catch(() => 0n)
    if (existingBal > 0n) {
      return { status: 'already_held' }
    }
  }

  // 2. Encode the call for either vault_transfer or delegated_mint
  const iface = new Interface(DISPENSE_ABI)
  let calldata: string
  if (contractRow.distributionMode === 'vault_transfer') {
    if (!contractRow.vaultWallet) {
      throw new CustomBeatContractError(400, 'vault_wallet_required', 'Vault wallet is missing on this imported contract.')
    }
    if (tokenIdStr === null) {
      throw new CustomBeatContractError(400, 'token_id_required', 'Token ID is required for vault transfer distribution.')
    }
    calldata =
      contractRow.standard === 'erc1155'
        ? iface.encodeFunctionData('safeTransferFrom(address,address,uint256,uint256,bytes)', [
            contractRow.vaultWallet,
            to,
            BigInt(tokenIdStr),
            1n,
            '0x',
          ])
        : iface.encodeFunctionData('safeTransferFrom(address,address,uint256)', [
            contractRow.vaultWallet,
            to,
            BigInt(tokenIdStr),
          ])
  } else {
    const sig = contractRow.mintFunctionSignature
    if (sig === 'mintTo(uint256,address[])' && tokenIdStr !== null) {
      calldata = iface.encodeFunctionData('mintTo', [BigInt(tokenIdStr), [to]])
    } else if (sig === 'mint(address,uint256,uint256,bytes)' && tokenIdStr !== null) {
      calldata = iface.encodeFunctionData('mint(address,uint256,uint256,bytes)', [to, BigInt(tokenIdStr), 1n, '0x'])
    } else if (sig === 'mint(address,uint256,uint256)' && tokenIdStr !== null) {
      calldata = iface.encodeFunctionData('mint(address,uint256,uint256)', [to, BigInt(tokenIdStr), 1n])
    } else if (sig === 'safeMint(address)') {
      calldata = iface.encodeFunctionData('safeMint', [to])
    } else if (sig === 'mint(address)') {
      calldata = iface.encodeFunctionData('mint(address)', [to])
    } else {
      throw new CustomBeatContractError(400, 'unsupported_mint_signature', `Unsupported mint signature: ${sig ?? 'none'}`)
    }
  }

  // 3. Enforce per-chain gas fee safety ceiling before signing
  const feeData = await provider.getFeeData()
  const maxFeeCap = MAX_FEE_GWEI_BY_CHAIN[contractRow.chain] * GWEI
  const minTip = contractRow.chain === 'base' ? 1n * GWEI : 30n * GWEI
  const tip = feeData.maxPriorityFeePerGas && feeData.maxPriorityFeePerGas > minTip ? feeData.maxPriorityFeePerGas : minTip
  const base = feeData.gasPrice ?? feeData.maxFeePerGas ?? minTip
  const maxFee = feeData.maxFeePerGas && feeData.maxFeePerGas > base * 2n + tip ? feeData.maxFeePerGas : base * 2n + tip
  if (maxFee > maxFeeCap) {
    throw new CustomBeatContractError(503, 'gas_too_high', `${contractRow.chain} gas fees are temporarily above the safety cap.`)
  }

  // 4. Compensate for missing MintSkipped receiver isolation via pre-flight estimateGas,
  //    and enforce a strict gas-limit cap so malicious external contracts or gas-burning receivers
  //    cannot drain Virvi's hot minter wallet.
  let gasLimit: bigint
  try {
    const est = await provider.estimateGas({ from: signer.address, to: contractRow.address, data: calldata })
    gasLimit = (est * 120n) / 100n
  } catch {
    return { status: 'skipped_receiver' }
  }
  if (gasLimit > MAX_CUSTOM_DISPENSE_GAS_LIMIT) {
    throw new CustomBeatContractError(
      502,
      'gas_limit_exceeded',
      `Estimated gas (${gasLimit.toString()}) exceeds Virvi's safety ceiling (${MAX_CUSTOM_DISPENSE_GAS_LIMIT.toString()}) for single-recipient custom delivery.`,
    )
  }

  const tx = await withRelayerNonceLock(`beats-minter:${contractRow.chain}`, () =>
    signer.sendTransaction({ to: contractRow.address, data: calldata, gasLimit, maxFeePerGas: maxFee, maxPriorityFeePerGas: tip }),
  )
  const receipt = await waitForTxReceipt(provider, tx.hash)
  if (!receipt || receipt.status !== 1) {
    throw new CustomBeatContractError(502, 'dispense_reverted', 'Custom attendance token transaction reverted on-chain.')
  }

  // Extract actual tokenId from receipt logs (critical for auto-incrementing ERC-721 safeMint/mint)
  let mintedTokenId: string | null = tokenIdStr ?? null
  const toLower = to.toLowerCase()
  const contractLower = contractRow.address.toLowerCase()
  for (const log of receipt.logs ?? []) {
    if (log.address.toLowerCase() !== contractLower) continue
    try {
      const parsed = iface.parseLog({ topics: [...log.topics], data: log.data })
      if (!parsed) continue
      if (parsed.name === 'Transfer' && log.topics.length === 4 && String(parsed.args.to).toLowerCase() === toLower) {
        mintedTokenId = BigInt(parsed.args.tokenId).toString()
        break
      }
      if (parsed.name === 'TransferSingle' && String(parsed.args.to).toLowerCase() === toLower) {
        mintedTokenId = BigInt(parsed.args.id).toString()
        break
      }
    } catch {
      // Ignore unrelated logs
    }
  }

  return {
    status: 'minted',
    txHash: receipt.hash,
    blockNumber: Number(receipt.blockNumber),
    mintedTokenId,
  }
}

/**
 * Ensures a BEAT token id exists on a customer-owned `VirviBrandedBeat` contract (idempotent).
 */
export async function createEventOnCustomBeatContract(
  contractRow: typeof beatContracts.$inferSelect,
  tokenId: string | number | bigint,
  tradeable: boolean,
): Promise<{ alreadyExists: boolean; txHash?: string }> {
  const key = config.beats.minterKey || config.contracts.deployerKey
  if (!key) {
    throw new CustomBeatContractError(503, 'minter_not_configured', 'Virvi minter key is not configured.')
  }
  if (contractRow.origin !== 'virvi_branded') {
    throw new CustomBeatContractError(400, 'not_virvi_branded_contract', 'Only VirviBrandedBeat contracts support on-chain createBeat.')
  }
  const id = BigInt(tokenId)
  const provider = getCustomProvider(contractRow.chain)
  const signer = new Wallet(key, provider)
  const contract = new Contract(contractRow.address, DISPENSE_ABI, signer)

  const already = await contract.exists(id).catch(() => false)
  if (already) return { alreadyExists: true }

  const feeData = await provider.getFeeData()
  const maxFeeCap = MAX_FEE_GWEI_BY_CHAIN[contractRow.chain] * GWEI
  const minTip = contractRow.chain === 'base' ? 1n * GWEI : 30n * GWEI
  const tip = feeData.maxPriorityFeePerGas && feeData.maxPriorityFeePerGas > minTip ? feeData.maxPriorityFeePerGas : minTip
  const base = feeData.gasPrice ?? feeData.maxFeePerGas ?? minTip
  const maxFee = feeData.maxFeePerGas && feeData.maxFeePerGas > base * 2n + tip ? feeData.maxFeePerGas : base * 2n + tip
  if (maxFee > maxFeeCap) {
    throw new CustomBeatContractError(503, 'gas_too_high', `${contractRow.chain} gas fees are temporarily above the safety cap.`)
  }

  const iface = new Interface(DISPENSE_ABI)
  const calldata = iface.encodeFunctionData('createBeat', [id, tradeable])
  const est = await provider.estimateGas({ from: signer.address, to: contractRow.address, data: calldata })
  const gasLimit = (est * 120n) / 100n
  if (gasLimit > MAX_CUSTOM_ADMIN_GAS_LIMIT) {
    throw new CustomBeatContractError(
      502,
      'gas_limit_exceeded',
      `Estimated createBeat gas (${gasLimit.toString()}) exceeds Virvi's safety ceiling (${MAX_CUSTOM_ADMIN_GAS_LIMIT.toString()}).`,
    )
  }
  const tx = await withRelayerNonceLock(`beats-minter:${contractRow.chain}`, () =>
    signer.sendTransaction({ to: contractRow.address, data: calldata, gasLimit, maxFeePerGas: maxFee, maxPriorityFeePerGas: tip }),
  )
  const receipt = await waitForTxReceipt(provider, tx.hash)
  if (!receipt || receipt.status !== 1) {
    throw new CustomBeatContractError(502, 'create_reverted', 'Creating the BEAT id on your branded contract reverted.')
  }
  return { alreadyExists: false, txHash: receipt.hash }
}

export const BRANDED_MINT_BATCH_SIZE = 50
const BRANDED_RECEIVER_GAS_BUFFER = 140_000n
const BRANDED_MAX_BATCH_GAS_LIMIT = 15_000_000n

export interface BrandedBatchMintResult {
  txHash: string
  blockNumber: number
  /** Lowercased wallet addresses confirmed minted via TransferSingle in this tx. */
  minted: Set<string>
  /** Lowercased wallet addresses skipped by VirviBrandedBeat's MintSkipped receiver isolation. */
  skipped: Set<string>
  /** Lowercased wallet addresses already minted prior to this tx (idempotent on-chain skip). */
  alreadyMinted: Set<string>
}

/**
 * Batch-mints a BEAT token ID to up to 50 recipients in a single `mintTo(uint256,address[])` transaction
 * on a customer-owned `VirviBrandedBeat` contract (LIV-247).
 */
export async function batchMintOnBrandedBeatContract(
  contractRow: typeof beatContracts.$inferSelect,
  tokenId: string | number | bigint,
  toWallets: string[],
): Promise<BrandedBatchMintResult> {
  const key = config.beats.minterKey || config.contracts.deployerKey
  if (!key) {
    throw new CustomBeatContractError(503, 'minter_not_configured', 'Virvi minter key is not configured.')
  }
  if (contractRow.origin !== 'virvi_branded' || contractRow.distributionMode !== 'delegated_mint') {
    throw new CustomBeatContractError(400, 'unsupported_mint_signature', 'Batch minting is only supported for VirviBrandedBeat contracts.')
  }

  const deduped: string[] = []
  const seen = new Set<string>()
  for (const w of toWallets) {
    if (!ETH_ADDR_RE.test(w)) continue
    const checksummed = getAddress(w)
    const lower = checksummed.toLowerCase()
    if (!seen.has(lower)) {
      seen.add(lower)
      deduped.push(checksummed)
    }
    if (deduped.length >= BRANDED_MINT_BATCH_SIZE) break
  }
  if (deduped.length === 0) {
    throw new CustomBeatContractError(400, 'no_recipients', 'At least one valid recipient wallet is required.')
  }

  const id = BigInt(tokenId)
  const provider = getCustomProvider(contractRow.chain)
  const signer = new Wallet(key, provider)
  const iface = new Interface(DISPENSE_ABI)
  const calldata = iface.encodeFunctionData('mintTo', [id, deduped])

  const feeData = await provider.getFeeData()
  const maxFeeCap = MAX_FEE_GWEI_BY_CHAIN[contractRow.chain] * GWEI
  const minTip = contractRow.chain === 'base' ? 1n * GWEI : 30n * GWEI
  const tip = feeData.maxPriorityFeePerGas && feeData.maxPriorityFeePerGas > minTip ? feeData.maxPriorityFeePerGas : minTip
  const base = feeData.gasPrice ?? feeData.maxFeePerGas ?? minTip
  const maxFee = feeData.maxFeePerGas && feeData.maxFeePerGas > base * 2n + tip ? feeData.maxFeePerGas : base * 2n + tip
  if (maxFee > maxFeeCap) {
    throw new CustomBeatContractError(503, 'gas_too_high', `${contractRow.chain} gas fees are temporarily above the safety cap.`)
  }

  let est: bigint
  try {
    est = await provider.estimateGas({ from: signer.address, to: contractRow.address, data: calldata })
  } catch {
    throw new CustomBeatContractError(502, 'dispense_reverted', 'Branded BEAT batch mint estimate reverted on-chain.')
  }
  // Reserve enough gas headroom so VirviBrandedBeat's RECEIVER_GAS (120k) isolation guard can skip
  // a reverting/gas-burning smart wallet without running the outer batch transaction out of gas.
  const padded = (est * 125n) / 100n
  const withReceiverRoom = est + BRANDED_RECEIVER_GAS_BUFFER * BigInt(deduped.length)
  const unclamped = padded > withReceiverRoom ? padded : withReceiverRoom
  const gasLimit = unclamped > BRANDED_MAX_BATCH_GAS_LIMIT ? BRANDED_MAX_BATCH_GAS_LIMIT : unclamped

  const tx = await withRelayerNonceLock(`beats-minter:${contractRow.chain}`, () =>
    signer.sendTransaction({ to: contractRow.address, data: calldata, gasLimit, maxFeePerGas: maxFee, maxPriorityFeePerGas: tip }),
  )
  const receipt = await waitForTxReceipt(provider, tx.hash)
  if (!receipt || receipt.status !== 1) {
    throw new CustomBeatContractError(502, 'dispense_reverted', 'Branded BEAT batch mint transaction reverted on-chain.')
  }

  const minted = new Set<string>()
  const skipped = new Set<string>()
  const contractLower = contractRow.address.toLowerCase()
  for (const log of receipt.logs ?? []) {
    if (log.address.toLowerCase() !== contractLower) continue
    try {
      const parsed = iface.parseLog({ topics: [...log.topics], data: log.data })
      if (!parsed) continue
      if (parsed.name === 'TransferSingle' && BigInt(parsed.args.id) === id) {
        minted.add(String(parsed.args.to).toLowerCase())
      } else if (parsed.name === 'MintSkipped' && BigInt(parsed.args.id) === id) {
        skipped.add(String(parsed.args.to).toLowerCase())
      }
    } catch {
      // Ignore unrelated logs
    }
  }

  const alreadyMinted = new Set<string>()
  for (const lower of seen) {
    if (!minted.has(lower) && !skipped.has(lower)) {
      alreadyMinted.add(lower)
    }
  }

  return {
    txHash: receipt.hash,
    blockNumber: Number(receipt.blockNumber),
    minted,
    skipped,
    alreadyMinted,
  }
}

/**
 * Closes a finished or cancelled BEAT token ID on a customer-owned `VirviBrandedBeat` contract (idempotent).
 */
export async function closeEventOnCustomBeatContract(
  contractRow: typeof beatContracts.$inferSelect,
  tokenId: string | number | bigint,
): Promise<{ alreadyClosed: boolean; txHash?: string }> {
  const key = config.beats.minterKey || config.contracts.deployerKey
  if (!key) {
    throw new CustomBeatContractError(503, 'minter_not_configured', 'Virvi minter key is not configured.')
  }
  if (contractRow.origin !== 'virvi_branded') {
    throw new CustomBeatContractError(400, 'not_virvi_branded_contract', 'Only VirviBrandedBeat contracts support on-chain closeBeat.')
  }
  const id = BigInt(tokenId)
  const provider = getCustomProvider(contractRow.chain)
  const signer = new Wallet(key, provider)
  const contract = new Contract(contractRow.address, DISPENSE_ABI, signer)

  const already = await contract.closed(id).catch(() => false)
  if (already) return { alreadyClosed: true }

  const feeData = await provider.getFeeData()
  const maxFeeCap = MAX_FEE_GWEI_BY_CHAIN[contractRow.chain] * GWEI
  const minTip = contractRow.chain === 'base' ? 1n * GWEI : 30n * GWEI
  const tip = feeData.maxPriorityFeePerGas && feeData.maxPriorityFeePerGas > minTip ? feeData.maxPriorityFeePerGas : minTip
  const base = feeData.gasPrice ?? feeData.maxFeePerGas ?? minTip
  const maxFee = feeData.maxFeePerGas && feeData.maxFeePerGas > base * 2n + tip ? feeData.maxFeePerGas : base * 2n + tip
  if (maxFee > maxFeeCap) {
    throw new CustomBeatContractError(503, 'gas_too_high', `${contractRow.chain} gas fees are temporarily above the safety cap.`)
  }

  const iface = new Interface(DISPENSE_ABI)
  const calldata = iface.encodeFunctionData('closeBeat', [id])
  const est = await provider.estimateGas({ from: signer.address, to: contractRow.address, data: calldata })
  const gasLimit = (est * 120n) / 100n
  if (gasLimit > MAX_CUSTOM_ADMIN_GAS_LIMIT) {
    throw new CustomBeatContractError(
      502,
      'gas_limit_exceeded',
      `Estimated closeBeat gas (${gasLimit.toString()}) exceeds Virvi's safety ceiling (${MAX_CUSTOM_ADMIN_GAS_LIMIT.toString()}).`,
    )
  }
  const tx = await withRelayerNonceLock(`beats-minter:${contractRow.chain}`, () =>
    signer.sendTransaction({ to: contractRow.address, data: calldata, gasLimit, maxFeePerGas: maxFee, maxPriorityFeePerGas: tip }),
  )
  const receipt = await waitForTxReceipt(provider, tx.hash)
  if (!receipt || receipt.status !== 1) {
    throw new CustomBeatContractError(502, 'close_reverted', 'Closing the BEAT id on your branded contract reverted.')
  }
  return { alreadyClosed: false, txHash: receipt.hash }
}

export interface BrandedBeatDeployPrep {
  chain: CustomBeatChain
  chainId: number
  collectionName: string
  collectionSymbol: string
  adminAddress: string
  minterAddress: string
  baseUri: string
  predictedAddress: string | null
  deployerNonce: number | null
  deployData: string
  compiler: string
  sourceUrl: string
}

/**
 * Encodes deployment bytecode for a customer-owned `VirviBrandedBeat` contract (LIV-247).
 * The organizer signs and broadcasts this transaction from their own wallet so Virvi NEVER holds admin keys.
 * When `deployerNonce` is supplied (and no custom `baseUri` override is set), deterministically derives
 * the contract's `CREATE` address so `baseUri` points straight at the contract-scoped metadata endpoint
 * (`/api/beats/metadata/<chain>/<contractAddress>/`) from block 0.
 */
export function prepareBrandedBeatDeploy(input: {
  chain?: unknown
  collectionName?: unknown
  collectionSymbol?: unknown
  adminAddress?: unknown
  deployerAddress?: unknown
  deployerNonce?: unknown
  baseUri?: unknown
}): BrandedBeatDeployPrep {
  const chain: CustomBeatChain =
    input.chain === undefined
      ? 'polygon'
      : isCustomBeatChain(input.chain)
        ? input.chain
        : (() => {
            throw new CustomBeatContractError(400, 'invalid_chain', 'Chain must be polygon, base, or polygon-amoy.')
          })()

  const collectionName = typeof input.collectionName === 'string' ? stripCtrl(input.collectionName) : ''
  const collectionSymbol = typeof input.collectionSymbol === 'string' ? input.collectionSymbol.trim().toUpperCase() : ''
  if (!collectionName || Buffer.byteLength(collectionName, 'utf8') > 64) {
    throw new CustomBeatContractError(400, 'invalid_name', 'Collection name must be 1 to 64 bytes.')
  }
  if (!collectionSymbol || Buffer.byteLength(collectionSymbol, 'utf8') > 16 || !/^[A-Z0-9_-]+$/.test(collectionSymbol)) {
    throw new CustomBeatContractError(400, 'invalid_symbol', 'Symbol must be 1 to 16 uppercase letters, numbers, - or _.')
  }

  if (typeof input.adminAddress !== 'string' || !ETH_ADDR_RE.test(input.adminAddress.trim())) {
    throw new CustomBeatContractError(400, 'invalid_admin', 'Provide a valid 0x owner/admin wallet address.')
  }
  const adminAddress = getAddress(input.adminAddress.trim())
  if (adminAddress === ZeroAddress) {
    throw new CustomBeatContractError(400, 'invalid_admin', 'Owner/admin wallet cannot be the zero address.')
  }
  const deployerAddress =
    typeof input.deployerAddress === 'string' && input.deployerAddress.trim()
      ? ETH_ADDR_RE.test(input.deployerAddress.trim())
        ? getAddress(input.deployerAddress.trim())
        : (() => {
            throw new CustomBeatContractError(400, 'invalid_deployer', 'Provide a valid 0x deployer wallet address.')
          })()
      : adminAddress
  if (deployerAddress === ZeroAddress) {
    throw new CustomBeatContractError(400, 'invalid_deployer', 'Deployer wallet cannot be the zero address.')
  }

  let deployerNonce: number | null = null
  if (input.deployerNonce !== undefined && input.deployerNonce !== null && input.deployerNonce !== '') {
    let parsed: number
    if (typeof input.deployerNonce === 'number') {
      parsed = input.deployerNonce
    } else if (typeof input.deployerNonce === 'string' && UINT_RE.test(input.deployerNonce.trim())) {
      parsed = Number(input.deployerNonce.trim())
    } else {
      throw new CustomBeatContractError(400, 'invalid_nonce', 'Deployer nonce must be a non-negative integer.')
    }
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw new CustomBeatContractError(400, 'invalid_nonce', 'Deployer nonce must be a non-negative integer.')
    }
    deployerNonce = parsed
  }

  const minterAddress = virviMinterAddress()
  if (!minterAddress) {
    throw new CustomBeatContractError(503, 'minter_not_configured', 'Virvi minter wallet is not configured yet.')
  }
  if (adminAddress.toLowerCase() === minterAddress.toLowerCase()) {
    throw new CustomBeatContractError(
      400,
      'same_admin_and_minter',
      'Your owner/admin wallet must be different from Virvi’s delegated minter address.',
    )
  }

  const predictedAddress =
    deployerNonce !== null ? getCreateAddress({ from: deployerAddress, nonce: deployerNonce }) : null
  const defaultBase = predictedAddress
    ? contractScopedMetadataBaseUri(chain, predictedAddress)
    : `${config.publicUrl.replace(/\/+$/, '')}/api/beats/metadata/${chain}/`
  const rawBase = typeof input.baseUri === 'string' && input.baseUri.trim() ? input.baseUri.trim() : defaultBase
  const baseUri = rawBase.endsWith('/') ? rawBase : `${rawBase}/`
  if (baseUri.length > 512 || /[\x00-\x1f\x7f\s]/.test(baseUri) || !/^(https?:\/\/|ipfs:\/\/)/i.test(baseUri)) {
    throw new CustomBeatContractError(400, 'invalid_base_uri', 'Base URI must be a valid https://, http://, or ipfs:// URI (max 512 chars).')
  }
  if (/^https?:\/\//i.test(baseUri)) {
    try {
      const parsed = new URL(baseUri)
      if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) {
        throw new Error('bad')
      }
    } catch {
      throw new CustomBeatContractError(400, 'invalid_base_uri', 'Base URI must be a valid https://, http://, or ipfs:// URI (max 512 chars).')
    }
  }

  const encodedArgs = AbiCoder.defaultAbiCoder().encode(
    ['string', 'string', 'address', 'address', 'string'],
    [collectionName, collectionSymbol, adminAddress, minterAddress, baseUri],
  )
  const deployData = `${VIRVI_BRANDED_BEAT_BYTECODE}${encodedArgs.slice(2)}`

  return {
    chain,
    chainId: CHAIN_IDS[chain],
    collectionName,
    collectionSymbol,
    adminAddress,
    minterAddress,
    baseUri,
    predictedAddress,
    deployerNonce,
    deployData,
    compiler: VIRVI_BRANDED_BEAT_COMPILER,
    sourceUrl: VIRVI_BRANDED_BEAT_SOURCE_URL,
  }
}

/**
 * Verifies a freshly deployed customer-owned `VirviBrandedBeat` on-chain and registers it in `beat_contracts`.
 */
export async function registerDeployedBrandedBeat(
  userId: string,
  input: {
    chain?: unknown
    address?: unknown
    name?: unknown
    metadataOverrides?: unknown
    ownershipSignature?: unknown
  },
): Promise<BeatContractView> {
  const chain: CustomBeatChain =
    input.chain === undefined
      ? 'polygon'
      : isCustomBeatChain(input.chain)
        ? input.chain
        : (() => {
            throw new CustomBeatContractError(400, 'invalid_chain', 'Chain must be polygon, base, or polygon-amoy.')
          })()
  if (typeof input.address !== 'string' || !ETH_ADDR_RE.test(input.address.trim())) {
    throw new CustomBeatContractError(400, 'invalid_address', 'Deployed contract address must be a valid 0x address.')
  }
  const normalizedAddrLower = getAddress(input.address.trim()).toLowerCase()
  if (isVirviSharedBeatContract(chain, normalizedAddrLower)) {
    throw new CustomBeatContractError(
      400,
      'virvi_shared_contract_forbidden',
      "Virvi's shared BEAT contract cannot be registered as a customer-owned branded contract.",
    )
  }

  const inspected = await inspectExternalBeatContract(chain, input.address.trim())
  if (!inspected.hasCode) {
    throw new CustomBeatContractError(400, 'no_contract_code', 'No deployed bytecode found at that address yet. Wait a few seconds for confirmation and retry.')
  }
  if (inspected.origin !== 'virvi_branded') {
    throw new CustomBeatContractError(
      400,
      'not_virvi_branded_contract',
      'The deployed bytecode at that address does not match VirviBrandedBeat.sol. Use Import Existing Contract instead.',
    )
  }

  await assertContractOwnershipProof({
    userId,
    chain,
    contractAddress: inspected.address,
    distributionMode: 'delegated_mint',
    expectedOwnerAddress: inspected.ownerAddress,
    vaultWallet: null,
    ownershipSignature: input.ownershipSignature,
  })

  const now = new Date()
  const cleanedLabel = typeof input.name === 'string' ? stripCtrl(input.name) : ''
  const label = cleanedLabel ? cleanedLabel.slice(0, 80) : stripCtrl(inspected.name).slice(0, 80) || 'Branded BEAT'
  const cleanSymbol = stripCtrl(inspected.symbol).slice(0, 32)

  const delegationVerified = inspected.delegation.minterRoleGranted === true
  const addressLower = inspected.address.toLowerCase()

  const saved = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`beat_contract:${chain}:${addressLower}`}))`)
    const [takenByOther] = await tx
      .select({ id: beatContracts.id })
      .from(beatContracts)
      .where(and(eq(beatContracts.chain, chain), eq(beatContracts.addressLower, addressLower), ne(beatContracts.ownerUserId, userId)))
      .limit(1)
    if (takenByOther) {
      throw new CustomBeatContractError(
        409,
        'contract_owned_by_another_account',
        'This branded contract is already registered to another Virvi account.',
      )
    }

    const [existing] = await tx
      .select()
      .from(beatContracts)
      .where(and(eq(beatContracts.ownerUserId, userId), eq(beatContracts.chain, chain), eq(beatContracts.addressLower, addressLower)))
      .limit(1)

    if (existing) {
      const [updated] = await tx
        .update(beatContracts)
        .set({
          address: inspected.address,
          addressLower,
          name: label,
          symbol: cleanSymbol,
          origin: 'virvi_branded',
          standard: 'erc1155',
          distributionMode: 'delegated_mint',
          mintFunctionSignature: 'mintTo(uint256,address[])',
          capabilities: inspected.capabilities,
          metadataOverrides: sanitizeOverrides(input.metadataOverrides ?? existing.metadataOverrides),
          delegationVerified,
          delegationCheckedAt: now,
          lastError: delegationVerified ? null : 'MINTER_ROLE is not currently granted to Virvi’s minter address.',
          updatedAt: now,
        })
        .where(and(eq(beatContracts.id, existing.id), eq(beatContracts.ownerUserId, userId)))
        .returning()
      return updated
    }

    const [created] = await tx
      .insert(beatContracts)
      .values({
        ownerUserId: userId,
        chain,
        address: inspected.address,
        addressLower,
        name: label,
        symbol: cleanSymbol,
        origin: 'virvi_branded',
        standard: 'erc1155',
        distributionMode: 'delegated_mint',
        mintFunctionSignature: 'mintTo(uint256,address[])',
        vaultWallet: null,
        defaultTokenId: null,
        capabilities: inspected.capabilities,
        metadataOverrides: sanitizeOverrides(input.metadataOverrides),
        delegationVerified,
        delegationCheckedAt: now,
        lastError: delegationVerified ? null : 'MINTER_ROLE is not currently granted to Virvi’s minter address.',
      })
      .returning()
    return created
  })

  return formatContractRow(saved, 0)
}

/**
 * Exports an IPFS / static-host ready JSON metadata bundle for a custom or branded attendance token contract
 * (LIV-247 customer independence: organizers can pin these files and call `setBaseURI("ipfs://.../")` anytime).
 */
export async function exportContractMetadataBundle(userId: string, contractId: string) {
  if (!UUID_RE.test(userId) || !UUID_RE.test(contractId)) {
    throw new CustomBeatContractError(404, 'contract_not_found', 'Contract not found.')
  }
  const [cc] = await db
    .select()
    .from(beatContracts)
    .where(and(eq(beatContracts.id, contractId), eq(beatContracts.ownerUserId, userId)))
    .limit(1)
  if (!cc) {
    throw new CustomBeatContractError(404, 'contract_not_found', 'Contract not found.')
  }

  const linkedBeats = await db
    .select({ beat: beats, mediaUrl: mediaAssets.publicUrl })
    .from(beats)
    .leftJoin(mediaAssets, eq(mediaAssets.id, beats.imageMediaId))
    .where(eq(beats.customContractId, cc.id))
    .orderBy(desc(beats.startsAt))

  const chainLabel = cc.chain === 'base' ? 'Base' : cc.chain === 'polygon-amoy' ? 'Polygon Amoy (test)' : 'Polygon'
  const files: Record<string, object> = {
    'contract.json': collectionMetadata(cc),
  }

  for (const { beat, mediaUrl } of linkedBeats) {
    const idStr = beat.externalTokenId ?? (beat.tokenId !== null ? String(beat.tokenId) : null)
    if (!idStr) continue
    files[`${idStr}.json`] = buildTokenMetadataJson(beat, {
      mediaUrl: mediaUrl ?? null,
      chainLabel,
      overrides: cc.metadataOverrides ?? null,
    })
  }

  return {
    exportedAt: new Date().toISOString(),
    contract: {
      id: cc.id,
      name: cc.name,
      symbol: cc.symbol,
      chain: cc.chain,
      address: cc.address,
      standard: cc.standard,
      origin: cc.origin,
      recommendedVirviBaseUri: `${config.publicUrl.replace(/\/+$/, '')}/api/beats/metadata/${cc.chain}/${cc.address}/`,
    },
    files,
  }
}
