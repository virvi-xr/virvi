import { Interface, ZeroAddress, getAddress } from 'ethers'
import { config } from '../config.js'

/**
 * 0xSplits v2.2 audited PushSplit & WaterfallModule registry + token catalog (LIV-164, LIV-169).
 *
 * Official deterministic deployments from 0xSplits
 * (verified identical bytecode across Polygon 137, Base 8453, and Base Sepolia 84532):
 * - PushSplitFactoryV2.2:   0x8E8eB0cC6AE34A38B67D5Cf91ACa38f60bc3Ecf4
 * - SplitsWarehouse:        0x8fb66F38cF86A3d5e8768f8F1754A24A6c661Fb8
 * - WaterfallModuleFactory: 0x4Df01754eBd055498C8087b1e9a5c7a9ad19b0F6
 */

export type SplitChain = 'polygon' | 'base' | 'base-sepolia'

export const SPLIT_CHAINS: readonly SplitChain[] = ['polygon', 'base', 'base-sepolia'] as const

export const PUSH_SPLIT_FACTORY_V2_2 = getAddress('0x8E8eB0cC6AE34A38B67D5Cf91ACa38f60bc3Ecf4')
export const SPLITS_WAREHOUSE_V2 = getAddress('0x8fb66F38cF86A3d5e8768f8F1754A24A6c661Fb8')
export const WATERFALL_MODULE_FACTORY = getAddress('0x4Df01754eBd055498C8087b1e9a5c7a9ad19b0F6')
/** 0xSplits v2 canonical sentinel address for native chain currency (POL / ETH). */
export const SPLITS_NATIVE_TOKEN = getAddress('0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE')
/** 0xSplits WaterfallModule canonical sentinel address for native chain currency (POL / ETH). */
export const WATERFALL_NATIVE_TOKEN = ZeroAddress

export interface SplitTokenInfo {
  symbol: string
  name: string
  address: string
  decimals: number
  isNative: boolean
}

export interface SplitChainMeta {
  id: SplitChain
  chainId: number
  label: string
  shortLabel: string
  testnet: boolean
  nativeSymbol: string
  explorerUrl: string
  splitsAppNetwork: string
  factoryAddress: string
  waterfallFactoryAddress: string
  warehouseAddress: string
  minPriorityFeeGwei: number
  maxFeeGwei: number
  tokens: SplitTokenInfo[]
}

export const SPLIT_CHAIN_META: Record<SplitChain, SplitChainMeta> = {
  polygon: {
    id: 'polygon',
    chainId: 137,
    label: 'Polygon',
    shortLabel: 'Polygon',
    testnet: false,
    nativeSymbol: 'POL',
    explorerUrl: 'https://polygonscan.com',
    splitsAppNetwork: 'polygon',
    factoryAddress: PUSH_SPLIT_FACTORY_V2_2,
    waterfallFactoryAddress: WATERFALL_MODULE_FACTORY,
    warehouseAddress: SPLITS_WAREHOUSE_V2,
    minPriorityFeeGwei: 30,
    maxFeeGwei: 1000,
    tokens: [
      { symbol: 'POL', name: 'Polygon (Native)', address: SPLITS_NATIVE_TOKEN, decimals: 18, isNative: true },
      { symbol: 'MANA', name: 'Decentraland MANA', address: getAddress('0xA1c57f48F0Deb89f569dFbE6E2B7f46D33606fD4'), decimals: 18, isNative: false },
      { symbol: 'USDC', name: 'USD Coin', address: getAddress('0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359'), decimals: 6, isNative: false },
      { symbol: 'USDC.e', name: 'Bridged USDC (PoS)', address: getAddress('0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174'), decimals: 6, isNative: false },
      { symbol: 'WETH', name: 'Wrapped Ether', address: getAddress('0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619'), decimals: 18, isNative: false },
    ],
  },
  base: {
    id: 'base',
    chainId: 8453,
    label: 'Base',
    shortLabel: 'Base',
    testnet: false,
    nativeSymbol: 'ETH',
    explorerUrl: 'https://basescan.org',
    splitsAppNetwork: 'base',
    factoryAddress: PUSH_SPLIT_FACTORY_V2_2,
    waterfallFactoryAddress: WATERFALL_MODULE_FACTORY,
    warehouseAddress: SPLITS_WAREHOUSE_V2,
    minPriorityFeeGwei: 1,
    maxFeeGwei: 100,
    tokens: [
      { symbol: 'ETH', name: 'Ether (Native)', address: SPLITS_NATIVE_TOKEN, decimals: 18, isNative: true },
      { symbol: 'USDC', name: 'USD Coin', address: getAddress('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'), decimals: 6, isNative: false },
      { symbol: 'WETH', name: 'Wrapped Ether', address: getAddress('0x4200000000000000000000000000000000000006'), decimals: 18, isNative: false },
    ],
  },
  'base-sepolia': {
    id: 'base-sepolia',
    chainId: 84532,
    label: 'Base Sepolia (Testnet)',
    shortLabel: 'Base Sepolia',
    testnet: true,
    nativeSymbol: 'ETH',
    explorerUrl: 'https://sepolia.basescan.org',
    splitsAppNetwork: 'baseSepolia',
    factoryAddress: PUSH_SPLIT_FACTORY_V2_2,
    waterfallFactoryAddress: WATERFALL_MODULE_FACTORY,
    warehouseAddress: SPLITS_WAREHOUSE_V2,
    minPriorityFeeGwei: 1,
    maxFeeGwei: 100,
    tokens: [
      { symbol: 'ETH', name: 'Sepolia ETH (Test)', address: SPLITS_NATIVE_TOKEN, decimals: 18, isNative: true },
      { symbol: 'USDC', name: 'Test USDC', address: getAddress('0x036CbD53842c5426634e7929541eC2318f3dCF7e'), decimals: 6, isNative: false },
    ],
  },
}

export function isSplitChain(v: unknown): v is SplitChain {
  return typeof v === 'string' && (SPLIT_CHAINS as readonly string[]).includes(v)
}

export function rpcUrlForSplitChain(chain: SplitChain): string {
  return config.contracts.rpc[chain]
}

export function explorerAddressUrl(chain: SplitChain, address: string): string {
  return `${SPLIT_CHAIN_META[chain].explorerUrl}/address/${address}`
}

export function explorerTxUrl(chain: SplitChain, txHash: string): string {
  return `${SPLIT_CHAIN_META[chain].explorerUrl}/tx/${txHash}`
}

/** Returns ZeroAddress for native chain currency (WaterfallModule convention), or the checksummed ERC-20 address. */
export function waterfallTokenAddressFor(tok: SplitTokenInfo): string {
  return tok.isNative ? WATERFALL_NATIVE_TOKEN : getAddress(tok.address)
}

/** Matches a supported token on `chain` by symbol (e.g. MANA, POL, USDC) or address (including ZeroAddress / 0xEeee... for native). */
export function findChainToken(chain: SplitChain, tokenInput: string): SplitTokenInfo | null {
  const clean = tokenInput.trim()
  if (!clean) return null
  const lower = clean.toLowerCase()
  const tokens = SPLIT_CHAIN_META[chain].tokens
  for (const t of tokens) {
    if (t.symbol.toLowerCase() === lower) return t
    if (t.address.toLowerCase() === lower) return t
    if (t.isNative && (lower === 'native' || lower === ZeroAddress.toLowerCase())) return t
  }
  return null
}

export const WATERFALL_FACTORY_ABI = [
  'function wmImpl() external view returns (address)',
  'function createWaterfallModule(address token, address nonWaterfallRecipient, address[] recipients, uint256[] thresholds) external returns (address wm)',
  'event CreateWaterfallModule(address indexed waterfallModule, address token, address nonWaterfallRecipient, address[] recipients, uint256[] thresholds)',
] as const

export const WATERFALL_MODULE_ABI = [
  'function token() external view returns (address)',
  'function nonWaterfallRecipient() external view returns (address)',
  'function distributedFunds() external view returns (uint256)',
  'function getTranches() external view returns (address[] recipients, uint256[] thresholds)',
  'function waterfallFunds() external',
  'function recoverNonWaterfallFunds(address nonWaterfallToken, address recipient) external',
  'event WaterfallFunds(address[] recipients, uint256[] payouts, uint256 pullFlowFlag)',
  'event RecoverNonWaterfallFunds(address nonWaterfallToken, address recipient, uint256 amount)',
] as const

export const PUSH_SPLIT_FACTORY_ABI = [
  'function createSplitDeterministic((address[] recipients, uint256[] allocations, uint256 totalAllocation, uint16 distributionIncentive) _splitParams, address _owner, address _creator, bytes32 _salt) external returns (address split)',
  'function predictDeterministicAddress((address[] recipients, uint256[] allocations, uint256 totalAllocation, uint16 distributionIncentive) _splitParams, address _owner, bytes32 _salt) external view returns (address)',
  'event SplitCreated(address indexed split, (address[] recipients, uint256[] allocations, uint256 totalAllocation, uint16 distributionIncentive) splitParams, address owner, address creator, bytes32 salt)',
] as const

export const PUSH_SPLIT_WALLET_ABI = [
  'function splitHash() external view returns (bytes32)',
  'function owner() external view returns (address)',
  'function getSplitBalance(address _token) external view returns (uint256 splitBalance, uint256 warehouseBalance)',
  'function distribute((address[] recipients, uint256[] allocations, uint256 totalAllocation, uint16 distributionIncentive) _split, address _token, address _distributor) external',
  'function updateSplit((address[] recipients, uint256[] allocations, uint256 totalAllocation, uint16 distributionIncentive) _split) external',
  'function withdrawFromWarehouse(address _token) external',
  'event SplitDistributed(address indexed token, address indexed distributor, uint256 amount)',
  'event SplitUpdated((address[] recipients, uint256[] allocations, uint256 totalAllocation, uint16 distributionIncentive) _split)',
] as const

export const ERC20_MIN_ABI = [
  'function symbol() external view returns (string)',
  'function name() external view returns (string)',
  'function decimals() external view returns (uint8)',
  'function balanceOf(address account) external view returns (uint256)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
] as const

export const pushSplitFactoryInterface = new Interface(PUSH_SPLIT_FACTORY_ABI)
export const pushSplitWalletInterface = new Interface(PUSH_SPLIT_WALLET_ABI)
export const waterfallFactoryInterface = new Interface(WATERFALL_FACTORY_ABI)
export const waterfallModuleInterface = new Interface(WATERFALL_MODULE_ABI)
export const erc20Interface = new Interface(ERC20_MIN_ABI)
