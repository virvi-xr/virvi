'use client'

export type SplitChain = 'polygon' | 'base' | 'base-sepolia'

export interface SplitTokenInfo {
  symbol: string
  name: string
  address: string
  decimals: number
  isNative: boolean
}

export interface SplitDeployQuote {
  chain: SplitChain
  amountCents: number
  isTestnet: boolean
  virviFeePercent: 0
  lines: Array<{ label: string; cents: number }>
}

export interface SplitChainConfig {
  id: SplitChain
  chainId: number
  label: string
  shortLabel: string
  testnet: boolean
  nativeSymbol: string
  explorerUrl: string
  splitsAppNetwork: string
  factoryAddress: string
  waterfallFactoryAddress?: string
  warehouseAddress: string
  tokens: SplitTokenInfo[]
  quote: SplitDeployQuote
}

export interface ContractsConfigResponse {
  deployerReady: boolean
  cardCheckoutEnabled: boolean
  isAdmin?: boolean
  creditCents: number
  virviFeePercent: 0
  protocol: string
  chains: SplitChainConfig[]
}

export interface SplitRecipientView {
  id: string
  position: number
  address: string
  inputLabel: string
  resolvedSource: 'address' | 'dcl' | 'ens'
  percentBps: number
  percentDisplay: string
}

export interface WaterfallTrancheMetadataView {
  position: number
  address: string
  inputLabel: string
  resolvedSource: 'address' | 'dcl' | 'ens'
  amountWei: string
  amountDisplay: string
  cumulativeThresholdWei: string
  cumulativeThresholdDisplay: string
}

export interface WaterfallTrancheProgressView extends WaterfallTrancheMetadataView {
  paidWei: string
  formattedPaid: string
  remainingWei: string
  formattedRemaining: string
  progressPercent: number
  status: 'paid' | 'in_progress' | 'waiting'
}

export interface WaterfallMetadataView {
  factoryAddress: string
  address: string | null
  txHash: string | null
  blockNumber: number | null
  explorerAddressUrl: string | null
  explorerTxUrl: string | null
  splitsAppUrl: string | null
  paybackRecipient: string
  paybackInputLabel: string
  paybackResolvedSource: 'address' | 'dcl' | 'ens'
  paybackTokenAddress: string
  paybackTokenSymbol: string
  paybackTokenDecimals: number
  paybackAmountWei: string
  paybackAmountDisplay: string
  isPaybackRecipient: boolean
  tranches?: WaterfallTrancheMetadataView[]
}

export interface ContractShareLinkView {
  enabled: boolean
  token: string | null
  role: 'viewer' | 'distributor' | null
  enabledAt: string | null
}

export interface SplitContractSummary {
  id: string
  kind: 'split' | 'waterfall'
  name: string
  description: string
  chain: SplitChain
  chainId: number
  chainLabel: string
  isTestnet: boolean
  protocol: string
  factoryAddress: string
  contractAddress: string | null
  primaryAddress: string | null
  primaryExplorerUrl: string | null
  splitHash: string | null
  status: 'draft' | 'payment_pending' | 'deploying' | 'deployed' | 'failed'
  distributionIncentive: number
  isMutable?: boolean
  controllerAddress?: string | null
  controllerInputLabel?: string
  controllerResolvedSource?: 'address' | 'dcl' | 'ens'
  isController?: boolean
  shareLink?: ContractShareLinkView
  deployTxHash: string | null
  deployBlockNumber: number | null
  deployError: string | null
  deployedAt: string | null
  createdAt: string
  explorerAddressUrl: string | null
  explorerTxUrl: string | null
  role: 'owner' | 'recipient' | 'both' | 'shared'
  shareRole?: 'viewer' | 'distributor' | null
  canDistribute?: boolean
  canManageShares?: boolean
  myShareBps: number | null
  mySharePercent: string | null
  isPaybackRecipient: boolean
  recipientsCount: number
  recipients: SplitRecipientView[]
  waterfall: WaterfallMetadataView | null
  autoDistribute?: boolean
  lastAutoDistributeAt?: string | null
  lastAutoDistributeTx?: string | null
  lastAutoDistributeTxUrl?: string | null
  lastAutoDistributeError?: string | null
  quote: SplitDeployQuote
}

export interface SplitContractDetail extends SplitContractSummary {
  qrCodeDataUrl: string | null
  splitsAppUrl: string | null
  splitSplitsAppUrl: string | null
  canRetryDeploy: boolean
  canDelete: boolean
  splitParams: {
    recipients: string[]
    allocations: string[]
    totalAllocation: string
    distributionIncentive: number
  }
}

export interface SplitTokenBalance extends SplitTokenInfo {
  splitBalanceWei: string
  warehouseBalanceWei: string
  totalBalanceWei: string
  formattedBalance: string
  hasBalance: boolean
  distributeCalldata: string
}

export interface WaterfallNonPaybackBalance {
  symbol: string
  name: string
  address: string
  waterfallTokenArg: string
  decimals: number
  isNative: boolean
  balanceWei: string
  formattedBalance: string
  recoverCalldata: string
}

export interface WaterfallOnChainState {
  waterfallAddress: string
  paybackTokenAddress: string
  paybackTokenSymbol: string
  paybackTokenDecimals: number
  thresholdWei: string
  formattedThreshold: string
  distributedFundsWei: string
  paidBackWei: string
  formattedPaidBack: string
  remainingPaybackWei: string
  formattedRemainingPayback: string
  progressPercent: number
  paybackComplete: boolean
  waitingPaybackWei: string
  formattedWaitingPayback: string
  hasWaitingPayback: boolean
  distributeCalldata: string
  trancheProgress?: WaterfallTrancheProgressView[]
  nonPaybackBalances: WaterfallNonPaybackBalance[]
}

export interface SplitHistoryEvent {
  kind: 'incoming' | 'distribution' | 'waterfall' | 'recovery'
  txHash: string
  blockNumber: number
  timestamp: string | null
  tokenAddress: string
  tokenSymbol: string
  tokenDecimals: number
  amountWei: string
  formattedAmount: string
  fromAddress?: string
  distributorAddress?: string
  payouts?: Array<{
    address: string
    inputLabel: string
    percentBps: number
    amountWei: string
    formattedAmount: string
  }>
}

export interface SplitChainStateResponse {
  kind: 'split' | 'waterfall'
  contractAddress: string
  primaryAddress: string
  chain: SplitChain
  chainId: number
  balances: SplitTokenBalance[]
  waterfall: WaterfallOnChainState | null
  history: SplitHistoryEvent[]
}

export interface ContractsListResponse {
  created: SplitContractSummary[]
  receiving: SplitContractSummary[]
  sharedWithMe?: SplitContractSummary[]
  knownWallets: string[]
}

export interface ContractShareView {
  id: string
  userId: string
  displayName: string
  proofHandle: string | null
  avatarUrl: string | null
  role: 'viewer' | 'distributor'
  matchedWallet: string | null
  createdAt: string
}

export interface ContractShareRecommendation {
  userId: string
  displayName: string
  proofHandle: string | null
  avatarUrl: string | null
  matchedWallet: string
  recipientLabel: string
  sharePercentDisplay: string | null
  isPaybackRecipient: boolean
  alreadyShared: boolean
}

export interface ContractSharesResponse {
  canManage: boolean
  shares: ContractShareView[]
  recommendations: ContractShareRecommendation[]
}

export interface PreparedSplitUpdateResponse {
  to: string
  chain: SplitChain
  chainId: number
  controllerAddress: string
  calldata: string
  splitHash: string
  recipients: Array<{
    position: number
    address: string
    inputLabel: string
    resolvedSource: 'address' | 'dcl' | 'ens'
    percentBps: number
    percentDisplay: string
  }>
}

export interface PublicSharedContractResponse {
  shareRole: 'viewer' | 'distributor'
  contract: SplitContractDetail
  chainState: SplitChainStateResponse | null
}

export interface ResolvedRecipientResponse {
  address: string
  inputLabel: string
  resolvedSource: 'address' | 'dcl' | 'ens'
}

export function shortAddr(addr: string | null | undefined): string {
  if (!addr || addr.length < 12) return addr ?? ''
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`
}

export function formatUsd(cents: number): string {
  if (cents <= 0) return 'Free'
  return `$${(cents / 100).toFixed(2)}`
}

export function statusBadgeClasses(status: SplitContractSummary['status']): string {
  switch (status) {
    case 'deployed':
      return 'border-emerald-700/80 bg-emerald-950/70 text-emerald-300'
    case 'deploying':
    case 'payment_pending':
      return 'border-blue-700/80 bg-blue-950/70 text-blue-300'
    case 'failed':
      return 'border-red-700/80 bg-red-950/70 text-red-300'
    default:
      return 'border-gray-700 bg-gray-800/80 text-gray-300'
  }
}

export function statusLabel(status: SplitContractSummary['status']): string {
  switch (status) {
    case 'deployed':
      return 'Deployed'
    case 'deploying':
      return 'Deploying…'
    case 'payment_pending':
      return 'Awaiting Payment'
    case 'failed':
      return 'Deploy Failed'
    default:
      return 'Draft'
  }
}

interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>
}

const CHAIN_ADD_PARAMS: Record<SplitChain, {
  chainId: string
  chainName: string
  nativeCurrency: { name: string; symbol: string; decimals: number }
  rpcUrls: string[]
  blockExplorerUrls: string[]
}> = {
  polygon: {
    chainId: '0x89',
    chainName: 'Polygon Mainnet',
    nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 },
    rpcUrls: ['https://polygon-bor-rpc.publicnode.com'],
    blockExplorerUrls: ['https://polygonscan.com'],
  },
  base: {
    chainId: '0x2105',
    chainName: 'Base',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: ['https://mainnet.base.org'],
    blockExplorerUrls: ['https://basescan.org'],
  },
  'base-sepolia': {
    chainId: '0x14a34',
    chainName: 'Base Sepolia',
    nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: ['https://sepolia.base.org'],
    blockExplorerUrls: ['https://sepolia.basescan.org'],
  },
}

/**
 * Triggers PushSplit.distribute() directly from the caller's connected browser wallet (MetaMask, Rabby, Coinbase Wallet).
 * Anyone — creator or recipient — can press Distribute; funds can only ever go to the immutable recipients set at deploy.
 */
export async function sendBrowserDistributeTx(opts: {
  chain: SplitChain
  contractAddress: string
  calldata: string
}): Promise<{ txHash: string; from: string }> {
  const eth = (typeof window !== 'undefined' ? (window as unknown as { ethereum?: Eip1193Provider }).ethereum : undefined)
  if (!eth) {
    throw new Error('No browser wallet detected. Install MetaMask, Rabby, or Coinbase Wallet, or use the Splits.org link.')
  }

  const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as string[]
  const from = accounts?.[0]
  if (!from) throw new Error('Connect a wallet to submit the Distribute transaction.')

  const target = CHAIN_ADD_PARAMS[opts.chain]
  try {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: target.chainId }] })
  } catch (err: any) {
    if (err?.code === 4902) {
      await eth.request({ method: 'wallet_addEthereumChain', params: [target] })
    } else {
      throw new Error(`Switch your wallet to ${target.chainName} and try again.`)
    }
  }

  const txHash = (await eth.request({
    method: 'eth_sendTransaction',
    params: [
      {
        from,
        to: opts.contractAddress,
        data: opts.calldata,
        value: '0x0',
      },
    ],
  })) as string

  return { txHash, from }
}

export type CreatorVaultKind = 'vesting' | 'auto_swap' | 'prize_pool' | 'milestone_escrow'

export interface CreatorVaultView {
  id: string
  kind: CreatorVaultKind
  name: string
  description: string
  chain: SplitChain
  chainId: number
  chainLabel: string
  status: 'draft' | 'deployed'
  contractAddress: string | null
  explorerAddressUrl: string | null
  deployTxHash: string | null
  explorerTxUrl: string | null
  deployedAt: string | null
  tokenAddress: string
  tokenSymbol: string
  tokenDecimals: number
  config: Record<string, unknown>
  linkedEventId: string | null
  shareToken: string | null
  isOwner: boolean
  qrCodeDataUrl: string | null
  deployTx: {
    chain: SplitChain
    chainId: number
    data: string
    value: string
    contractName: string
  } | null
  createdAt: string
}

export interface VaultOnChainState {
  kind: CreatorVaultKind
  contractAddress: string
  chain: SplitChain
  chainId: number
  tokenSymbol: string
  tokenDecimals: number
  tokenAddress: string
  vesting?: {
    totalDepositedWei: string
    formattedTotalDeposited: string
    totalWithdrawnWei: string
    formattedTotalWithdrawn: string
    vestedWei: string
    formattedVested: string
    withdrawableWei: string
    formattedWithdrawable: string
    progressPercent: number
    canceled: boolean
    canceledAt: number
    withdrawCalldata: string
    cancelCalldata: string
  }
  autoSwap?: {
    balances: Array<{
      symbol: string
      name: string
      address: string
      isNative: boolean
      decimals: number
      balanceWei: string
      formattedBalance: string
      isTarget: boolean
      forwardCalldata?: string
      rescueCalldata: string
    }>
  }
  prizePool?: {
    prizeBalanceWei: string
    formattedPrizeBalance: string
    totalAwardedWei: string
    formattedTotalAwarded: string
    refundAfter: number
    refundUnlocked: boolean
    refunded: boolean
    refundCalldata: string
  }
  milestoneEscrow?: {
    escrowBalanceWei: string
    formattedEscrowBalance: string
    totalBudgetWei: string
    formattedTotalBudget: string
    totalReleasedWei: string
    formattedTotalReleased: string
    disputed: boolean
    resolved: boolean
    milestones: Array<{
      index: number
      title: string
      amountWei: string
      amountDisplay: string
      released: boolean
      releaseCalldata: string
    }>
    refundCalldata: string
    raiseDisputeCalldata: string
  }
}

export interface EncodedVaultActionResponse {
  to: string
  chain: SplitChain
  chainId: number
  data: string
  value: string
  approveTx?: { to: string; data: string; value: string }
}

/** Sends a generic browser-wallet tx (supports optional native value and contract-creation when `to` is omitted). */
export async function sendBrowserWalletTx(opts: {
  chain: SplitChain
  to?: string
  data: string
  value?: string
}): Promise<{ txHash: string; from: string; contractAddress: string | null }> {
  const eth = (typeof window !== 'undefined' ? (window as unknown as { ethereum?: Eip1193Provider }).ethereum : undefined)
  if (!eth) {
    throw new Error('No browser wallet detected. Install MetaMask, Rabby, or Coinbase Wallet.')
  }
  const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as string[]
  const from = accounts?.[0]
  if (!from) throw new Error('Connect a wallet to submit this transaction.')

  const target = CHAIN_ADD_PARAMS[opts.chain]
  try {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: target.chainId }] })
  } catch (err: any) {
    if (err?.code === 4902) {
      await eth.request({ method: 'wallet_addEthereumChain', params: [target] })
    } else {
      throw new Error(`Switch your wallet to ${target.chainName} and try again.`)
    }
  }

  const txParams: Record<string, string> = {
    from,
    data: opts.data,
    value: opts.value ?? '0x0',
  }
  if (opts.to) txParams.to = opts.to

  const txHash = (await eth.request({
    method: 'eth_sendTransaction',
    params: [txParams],
  })) as string

  // For contract creation (`to` omitted), poll receipt briefly to capture `contractAddress`
  let contractAddress: string | null = null
  if (!opts.to) {
    for (let i = 0; i < 45; i++) {
      const receipt = (await eth.request({
        method: 'eth_getTransactionReceipt',
        params: [txHash],
      })) as { contractAddress?: string; status?: string } | null
      if (receipt) {
        if (receipt.status === '0x0') {
          throw new Error('Deployment transaction reverted on-chain.')
        }
        if (receipt.contractAddress) {
          contractAddress = receipt.contractAddress
        }
        break
      }
      await new Promise((r) => setTimeout(r, 2000))
    }
  }

  return { txHash, from, contractAddress }
}
