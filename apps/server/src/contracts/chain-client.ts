import { Contract, JsonRpcProvider, Wallet, ZeroAddress, getAddress, zeroPadValue, type TransactionReceipt } from 'ethers'
import { config } from '../config.js'
import {
  ERC20_MIN_ABI,
  PUSH_SPLIT_FACTORY_ABI,
  PUSH_SPLIT_WALLET_ABI,
  SPLIT_CHAIN_META,
  SPLITS_NATIVE_TOKEN,
  WATERFALL_FACTORY_ABI,
  WATERFALL_MODULE_ABI,
  erc20Interface,
  pushSplitFactoryInterface,
  pushSplitWalletInterface,
  rpcUrlForSplitChain,
  waterfallFactoryInterface,
  waterfallModuleInterface,
  waterfallTokenAddressFor,
  type SplitChain,
  type SplitTokenInfo,
} from './chains.js'
import {
  ContractsError,
  computeSplitHash,
  formatTokenUnits,
  type NormalizedSplitRecipient,
  type SplitV2Tuple,
} from './validation.js'

/**
 * On-chain client for 0xSplits v2.2 PushSplit contracts (LIV-164).
 *
 * - Deploys immutable PushSplit clones via PushSplitFactoryV2.2.createSplitDeterministic (owner = ZeroAddress).
 * - Reads live waiting balances (splitBalance + warehouseBalance) for native currency and ERC-20 tokens.
 * - Reads on-chain SplitDistributed & incoming ERC-20 Transfer history.
 */

export interface DeployPushSplitResult {
  contractAddress: string
  txHash: string
  blockNumber: number
  splitHash: string
}

export interface DeployWaterfallModuleResult {
  waterfallAddress: string
  txHash: string
  blockNumber: number
}

export interface WaterfallNonPaybackBalance {
  symbol: string
  name: string
  address: string
  /** ZeroAddress for native currency, ERC-20 address otherwise (arg to recoverNonWaterfallFunds). */
  waterfallTokenArg: string
  decimals: number
  isNative: boolean
  balanceWei: string
  formattedBalance: string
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
  /** True when reading the live waiting payback balance from RPC failed (callers must not treat 0 as a real drop). */
  waitingReadFailed?: boolean
  nonPaybackBalances: WaterfallNonPaybackBalance[]
}

export interface TokenBalanceView {
  symbol: string
  name: string
  address: string
  decimals: number
  isNative: boolean
  splitBalanceWei: string
  warehouseBalanceWei: string
  totalBalanceWei: string
  formattedBalance: string
  hasBalance: boolean
  /** True when reading this token's balance from RPC failed (callers must not treat 0 as a real drop). */
  readFailed?: boolean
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

export interface ContractsChainClient {
  isDeployerConfigured(): boolean
  deployerAddress(): string | null
  deployImmutablePushSplit(
    chain: SplitChain,
    splitParams: SplitV2Tuple,
    salt: string,
    ownerAddress?: string,
  ): Promise<DeployPushSplitResult>
  deployWaterfallModule?(
    chain: SplitChain,
    params: {
      tokenAddress: string
      splitAddress: string
      paybackRecipient: string
      thresholdWei: bigint
      /** Optional multi-tranche list (1..10 sequential recipients + cumulative thresholds). */
      tranches?: ReadonlyArray<{ recipient: string; cumulativeThresholdWei: bigint }>
    },
  ): Promise<DeployWaterfallModuleResult>
  /** Reads live splitHash() and owner() directly from a deployed PushSplit contract on-chain. */
  readOnChainSplitHash?(
    chain: SplitChain,
    contractAddress: string,
  ): Promise<{ splitHash: string; owner: string }>
  getSplitBalances(
    chain: SplitChain,
    contractAddress: string,
    customTokenAddress?: string | null,
  ): Promise<TokenBalanceView[]>
  getSplitHistory(
    chain: SplitChain,
    contractAddress: string,
    recipients: readonly Pick<NormalizedSplitRecipient, 'address' | 'inputLabel' | 'percentBps'>[],
    deployBlockNumber?: number | null,
  ): Promise<SplitHistoryEvent[]>
  getWaterfallState?(
    chain: SplitChain,
    params: {
      waterfallAddress: string
      paybackTokenAddress: string
      paybackTokenSymbol: string
      paybackTokenDecimals: number
      thresholdWei: bigint
      customTokenAddress?: string | null
    },
  ): Promise<WaterfallOnChainState>
  getWaterfallHistory?(
    chain: SplitChain,
    params: {
      waterfallAddress: string
      paybackRecipient: string
      paybackInputLabel: string
      splitAddress: string
      paybackTokenAddress: string
      paybackTokenSymbol: string
      paybackTokenDecimals: number
      deployBlockNumber?: number | null
    },
  ): Promise<SplitHistoryEvent[]>
  /** Submits a permissionless distribute / waterfallFunds / recoverNonWaterfallFunds call from Virvi's relayer wallet. */
  executeContractCall?(
    chain: SplitChain,
    to: string,
    calldata: string,
  ): Promise<{ txHash: string; blockNumber: number }>
}

const providers = new Map<SplitChain, JsonRpcProvider>()

function getProvider(chain: SplitChain): JsonRpcProvider {
  let p = providers.get(chain)
  if (!p) {
    const meta = SPLIT_CHAIN_META[chain]
    p = new JsonRpcProvider(rpcUrlForSplitChain(chain), { name: meta.id, chainId: meta.chainId }, { staticNetwork: true })
    providers.set(chain, p)
  }
  return p
}

const GWEI = 1_000_000_000n
/** Maximum gas limit Virvi's relayer will ever pay for a single auto-distribute tx (prevents gas-griefing drain). */
export const MAX_AUTO_DISTRIBUTE_GAS = 1_500_000n

function sanitizeTokenDecimals(raw: unknown): number {
  const n = Number(raw)
  return Number.isInteger(n) && n >= 0 && n <= 36 ? n : 18
}

function sanitizeTokenLabel(raw: unknown, maxLen: number, fallback: string): string {
  const clean = String(raw ?? '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, maxLen)
  return clean || fallback
}

/** Per-chain in-process serialization mutex so concurrent deployments and auto-distribute txs never collide on nonces. */
const relayerQueues = new Map<string, Promise<unknown>>()
export async function withRelayerNonceLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = relayerQueues.get(key) ?? Promise.resolve()
  let release!: () => void
  const next = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = prev.then(() => next)
  relayerQueues.set(key, tail)
  await prev
  try {
    return await fn()
  } finally {
    release()
    if (relayerQueues.get(key) === tail) relayerQueues.delete(key)
  }
}

/**
 * Polls `eth_getTransactionReceipt` directly instead of calling ethers v6 `tx.wait(1)`.
 *
 * Ethers v6 `TransactionResponse.wait()` runs replacement-tx scanning (`getTransactionCount` / `getBlock`
 * at historical block numbers) whenever a load-balanced RPC node lags by a block, which triggers
 * `403 Forbidden: Archive requests require a personal token` on non-archive public RPCs such as publicnode.
 */
export async function waitForTxReceipt(
  provider: Pick<JsonRpcProvider, 'getTransactionReceipt'>,
  txHash: string,
  timeoutMs = 90_000,
  pollMs = 1_500,
): Promise<TransactionReceipt> {
  const deadline = Date.now() + timeoutMs
  let lastErr: unknown = null
  while (Date.now() < deadline) {
    try {
      const receipt = await provider.getTransactionReceipt(txHash)
      if (receipt) return receipt
      lastErr = null
    } catch (err) {
      // Transient RPC or load-balancer hiccup while tx is still propagating; keep polling until deadline.
      lastErr = err
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, remaining)))
  }
  const suffix = lastErr instanceof Error ? ` (${lastErr.message})` : ''
  throw new ContractsError(
    504,
    'deploy_confirmation_timeout',
    `Deployment transaction ${txHash} was broadcast but did not confirm within ${Math.round(timeoutMs / 1000)}s${suffix}. Click Retry to verify on-chain status.`,
  )
}

const defaultChainClient: ContractsChainClient = {
  isDeployerConfigured() {
    return Boolean(config.contracts.deployerKey)
  },

  deployerAddress() {
    if (!config.contracts.deployerKey) return null
    return new Wallet(config.contracts.deployerKey).address
  },

  async deployImmutablePushSplit(chain, splitParams, salt, ownerAddress = ZeroAddress) {
    const key = config.contracts.deployerKey
    if (!key) {
      throw new ContractsError(
        503,
        'deployer_not_configured',
        'On-chain contract deployment is not configured on this server yet (missing deployer key).',
      )
    }

    const meta = SPLIT_CHAIN_META[chain]
    const provider = getProvider(chain)
    const wallet = new Wallet(key, provider)
    const factory = new Contract(meta.factoryAddress, PUSH_SPLIT_FACTORY_ABI, wallet)
    const effectiveOwner = ownerAddress && ownerAddress !== ZeroAddress ? getAddress(ownerAddress) : ZeroAddress
    const tupleArg = [
      splitParams.recipients,
      splitParams.allocations,
      splitParams.totalAllocation,
      splitParams.distributionIncentive,
    ]
    const expectedHash = computeSplitHash(splitParams)

    // Predict deterministic address first (createSplitDeterministic is idempotent if already deployed with same salt!)
    const predictedAddress = getAddress(
      await factory.predictDeterministicAddress(tupleArg, effectiveOwner, salt),
    )

    const splitCreatedTopic = pushSplitFactoryInterface.getEvent(
      'SplitCreated(address,(address[],uint256[],uint256,uint16),address,address,bytes32)',
    )?.topicHash

    // If a prior attempt already mined on-chain (e.g. receipt polling timed out or hit an RPC hiccup),
    // recover the deployed address & tx metadata cleanly instead of sending a reverting duplicate tx.
    const existingCode = await provider.getCode(predictedAddress).catch(() => '0x')
    if (existingCode && existingCode !== '0x') {
      let recoveredTxHash = ''
      let recoveredBlock = 0
      try {
        const latest = await provider.getBlockNumber()
        recoveredBlock = latest
        if (splitCreatedTopic) {
          const splitTopic = zeroPadValue(predictedAddress, 32).toLowerCase()
          const logs = await provider.getLogs({
            address: meta.factoryAddress,
            topics: [splitCreatedTopic, splitTopic],
            fromBlock: Math.max(0, latest - 10_000),
            toBlock: 'latest',
          })
          const match = logs[logs.length - 1]
          if (match) {
            recoveredTxHash = match.transactionHash
            recoveredBlock = Number(match.blockNumber)
          }
        }
      } catch {
        // Keep predictedAddress + fallback block; contract is confirmed live on-chain via getCode
      }
      return {
        contractAddress: predictedAddress,
        txHash: recoveredTxHash,
        blockNumber: recoveredBlock,
        splitHash: expectedHash,
      }
    }

    const feeData = await provider.getFeeData()
    const minTip = BigInt(meta.minPriorityFeeGwei) * GWEI
    const maxFeeCap = BigInt(meta.maxFeeGwei) * GWEI
    const tip = feeData.maxPriorityFeePerGas && feeData.maxPriorityFeePerGas > minTip
      ? feeData.maxPriorityFeePerGas
      : minTip
    const base = feeData.gasPrice ?? feeData.maxFeePerGas ?? minTip
    const maxFee = feeData.maxFeePerGas && feeData.maxFeePerGas > base * 2n + tip
      ? feeData.maxFeePerGas
      : base * 2n + tip

    if (maxFee > maxFeeCap) {
      throw new ContractsError(
        503,
        'gas_too_high',
        `${meta.label} gas fees are temporarily above our safety cap. Retry deployment in a few minutes.`,
      )
    }

    const tx = await withRelayerNonceLock(`contracts:${chain}`, () =>
      factory.createSplitDeterministic(tupleArg, effectiveOwner, wallet.address, salt, {
        maxPriorityFeePerGas: tip,
        maxFeePerGas: maxFee,
      }),
    )

    const receipt = await waitForTxReceipt(provider, tx.hash)
    if (!receipt || receipt.status !== 1) {
      throw new ContractsError(502, 'deploy_reverted', 'The on-chain split deployment transaction reverted.')
    }

    // Parse SplitCreated event if present, falling back to deterministic address
    let contractAddress = predictedAddress
    for (const log of receipt.logs) {
      if (
        log.address.toLowerCase() === meta.factoryAddress.toLowerCase() &&
        (!splitCreatedTopic || log.topics[0] === splitCreatedTopic) &&
        log.topics.length >= 2
      ) {
        try {
          contractAddress = getAddress('0x' + log.topics[1].slice(-40))
          break
        } catch {
          // keep predicted
        }
      }
    }

    return {
      contractAddress,
      txHash: receipt.hash,
      blockNumber: Number(receipt.blockNumber),
      splitHash: expectedHash,
    }
  },

  async deployWaterfallModule(chain, params) {
    const key = config.contracts.deployerKey
    if (!key) {
      throw new ContractsError(
        503,
        'deployer_not_configured',
        'On-chain contract deployment is not configured on this server yet (missing deployer key).',
      )
    }

    const meta = SPLIT_CHAIN_META[chain]
    const provider = getProvider(chain)
    const wallet = new Wallet(key, provider)
    const factory = new Contract(meta.waterfallFactoryAddress, WATERFALL_FACTORY_ABI, wallet)

    const tokenArg = params.tokenAddress === ZeroAddress ? ZeroAddress : getAddress(params.tokenAddress)
    const splitAddr = getAddress(params.splitAddress)
    const effectiveTranches =
      params.tranches && params.tranches.length > 0
        ? params.tranches
        : [{ recipient: params.paybackRecipient, cumulativeThresholdWei: params.thresholdWei }]
    const trancheRecipients = [...effectiveTranches.map((t) => getAddress(t.recipient)), splitAddr]
    const trancheThresholds = effectiveTranches.map((t) => t.cumulativeThresholdWei)

    const feeData = await provider.getFeeData()
    const minTip = BigInt(meta.minPriorityFeeGwei) * GWEI
    const maxFeeCap = BigInt(meta.maxFeeGwei) * GWEI
    const tip = feeData.maxPriorityFeePerGas && feeData.maxPriorityFeePerGas > minTip
      ? feeData.maxPriorityFeePerGas
      : minTip
    const base = feeData.gasPrice ?? feeData.maxFeePerGas ?? minTip
    const maxFee = feeData.maxFeePerGas && feeData.maxFeePerGas > base * 2n + tip
      ? feeData.maxFeePerGas
      : base * 2n + tip

    if (maxFee > maxFeeCap) {
      throw new ContractsError(
        503,
        'gas_too_high',
        `${meta.label} gas fees are temporarily above our safety cap. Retry deployment in a few minutes.`,
      )
    }

    // Immutable 0xSplits WaterfallModule:
    // - token = payback token (ZeroAddress for native POL/ETH, or ERC-20 address such as Polygon MANA)
    // - nonWaterfallRecipient = splitAddr (other tokens go straight to the split without counting toward payback)
    // - recipients = [...trancheRecipients, splitAddr], thresholds = [...cumulativeThresholds]
    const tx = await withRelayerNonceLock(`contracts:${chain}`, () =>
      factory.createWaterfallModule(
        tokenArg,
        splitAddr,
        trancheRecipients,
        trancheThresholds,
        {
          maxPriorityFeePerGas: tip,
          maxFeePerGas: maxFee,
        },
      ),
    )

    const receipt = await waitForTxReceipt(provider, tx.hash)
    if (!receipt || receipt.status !== 1) {
      throw new ContractsError(502, 'deploy_reverted', 'The on-chain waterfall deployment transaction reverted.')
    }

    const createdTopic = waterfallFactoryInterface.getEvent('CreateWaterfallModule')?.topicHash
    let waterfallAddress: string | null = null
    for (const log of receipt.logs) {
      if (
        log.address.toLowerCase() === meta.waterfallFactoryAddress.toLowerCase() &&
        (!createdTopic || log.topics[0] === createdTopic) &&
        log.topics.length >= 2
      ) {
        try {
          waterfallAddress = getAddress('0x' + log.topics[1].slice(-40))
          break
        } catch {
          // continue searching logs
        }
      }
    }

    if (!waterfallAddress) {
      throw new ContractsError(502, 'deploy_missing_address', 'Waterfall deployment confirmed but no module address was emitted.')
    }

    return {
      waterfallAddress,
      txHash: receipt.hash,
      blockNumber: Number(receipt.blockNumber),
    }
  },

  async getSplitBalances(chain, contractAddress, customTokenAddress) {
    const meta = SPLIT_CHAIN_META[chain]
    const provider = getProvider(chain)
    const splitAddr = getAddress(contractAddress)
    const wallet = new Contract(splitAddr, PUSH_SPLIT_WALLET_ABI, provider)

    const tokens: SplitTokenInfo[] = [...meta.tokens]
    if (customTokenAddress && /^0x[0-9a-fA-F]{40}$/.test(customTokenAddress.trim())) {
      const customAddr = getAddress(customTokenAddress.trim())
      if (!tokens.some((t) => t.address.toLowerCase() === customAddr.toLowerCase())) {
        try {
          const erc = new Contract(customAddr, ERC20_MIN_ABI, provider)
          const [sym, nm, dec] = await Promise.all([
            erc.symbol().catch(() => 'TOKEN'),
            erc.name().catch(() => 'Custom Token'),
            erc.decimals().catch(() => 18),
          ])
          tokens.push({
            symbol: sanitizeTokenLabel(sym, 16, 'TOKEN'),
            name: sanitizeTokenLabel(nm, 48, 'Custom Token'),
            address: customAddr,
            decimals: sanitizeTokenDecimals(dec),
            isNative: false,
          })
        } catch {
          // ignore malformed custom token
        }
      }
    }

    const results = await Promise.all(
      tokens.map(async (tok): Promise<TokenBalanceView> => {
        try {
          const [splitBal, warehouseBal] = await wallet.getSplitBalance(tok.address)
          const s = BigInt(splitBal)
          const w = BigInt(warehouseBal)
          const total = s + w
          const formattedBalance = formatTokenUnits(total, tok.decimals)
          return {
            ...tok,
            splitBalanceWei: s.toString(),
            warehouseBalanceWei: w.toString(),
            totalBalanceWei: total.toString(),
            formattedBalance,
            // 0xSplits v2 intentionally leaves 1 wei in storage after distribute() to save gas; ignore sub-display dust.
            hasBalance: total > 1n && formattedBalance !== '0',
          }
        } catch {
          // Fallback to direct balanceOf / getBalance if RPC hiccups
          try {
            const raw = tok.isNative
              ? await provider.getBalance(splitAddr)
              : BigInt(await new Contract(tok.address, ERC20_MIN_ABI, provider).balanceOf(splitAddr))
            const formattedBalance = formatTokenUnits(raw, tok.decimals)
            return {
              ...tok,
              splitBalanceWei: raw.toString(),
              warehouseBalanceWei: '0',
              totalBalanceWei: raw.toString(),
              formattedBalance,
              hasBalance: raw > 1n && formattedBalance !== '0',
            }
          } catch {
            return {
              ...tok,
              splitBalanceWei: '0',
              warehouseBalanceWei: '0',
              totalBalanceWei: '0',
              formattedBalance: '0',
              hasBalance: false,
              readFailed: true,
            }
          }
        }
      }),
    )

    return results
  },

  async getSplitHistory(chain, contractAddress, recipients, deployBlockNumber) {
    const meta = SPLIT_CHAIN_META[chain]
    const provider = getProvider(chain)
    const splitAddr = getAddress(contractAddress)

    const tokenByAddr = new Map<string, SplitTokenInfo>()
    for (const t of meta.tokens) tokenByAddr.set(t.address.toLowerCase(), t)

    let latestBlock: number
    try {
      latestBlock = await provider.getBlockNumber()
    } catch {
      return []
    }

    // Public RPCs cap eth_getLogs block spans (typically 10k-50k blocks); stay safely within 20_000 blocks
    const maxLookback = 20_000
    const fromBlock = deployBlockNumber && deployBlockNumber > 0
      ? Math.max(deployBlockNumber, Math.max(0, latestBlock - maxLookback))
      : Math.max(0, latestBlock - maxLookback)

    const events: SplitHistoryEvent[] = []
    const blockTimestamps = new Map<number, string>()

    async function getBlockIso(blockNum: number): Promise<string | null> {
      if (blockTimestamps.has(blockNum)) return blockTimestamps.get(blockNum)!
      try {
        const blk = await provider.getBlock(blockNum)
        if (blk?.timestamp) {
          const iso = new Date(Number(blk.timestamp) * 1000).toISOString()
          blockTimestamps.set(blockNum, iso)
          return iso
        }
      } catch {
        // ignore
      }
      return null
    }

    // 1. Outgoing SplitDistributed(address indexed token, address indexed distributor, uint256 amount)
    const distTopic = pushSplitWalletInterface.getEvent('SplitDistributed')!.topicHash
    try {
      const logs = await provider.getLogs({
        address: splitAddr,
        topics: [distTopic],
        fromBlock,
        toBlock: 'latest',
      })
      for (const l of logs.slice(-40)) {
        const parsed = pushSplitWalletInterface.parseLog({ topics: [...l.topics], data: l.data })
        if (!parsed) continue
        const tokenAddr = getAddress(String(parsed.args[0]))
        const distributorAddr = getAddress(String(parsed.args[1]))
        const amount = BigInt(parsed.args[2])
        const tokInfo = tokenByAddr.get(tokenAddr.toLowerCase()) ?? {
          symbol: tokenAddr.toLowerCase() === SPLITS_NATIVE_TOKEN.toLowerCase() ? meta.nativeSymbol : 'ERC20',
          name: 'Token',
          address: tokenAddr,
          decimals: 18,
          isNative: tokenAddr.toLowerCase() === SPLITS_NATIVE_TOKEN.toLowerCase(),
        }
        const payouts = recipients.map((r) => {
          const share = (amount * BigInt(r.percentBps)) / 10_000n
          return {
            address: r.address,
            inputLabel: r.inputLabel,
            percentBps: r.percentBps,
            amountWei: share.toString(),
            formattedAmount: formatTokenUnits(share, tokInfo.decimals),
          }
        })
        events.push({
          kind: 'distribution',
          txHash: l.transactionHash,
          blockNumber: Number(l.blockNumber),
          timestamp: await getBlockIso(Number(l.blockNumber)),
          tokenAddress: tokenAddr,
          tokenSymbol: tokInfo.symbol,
          tokenDecimals: tokInfo.decimals,
          amountWei: amount.toString(),
          formattedAmount: formatTokenUnits(amount, tokInfo.decimals),
          distributorAddress: distributorAddr,
          payouts,
        })
      }
    } catch {
      // RPC log scan unavailable; return partial history
    }

    // 2. Incoming ERC-20 Transfers for tracked tokens (MANA, USDC, WETH)
    const transferTopic = erc20Interface.getEvent('Transfer')!.topicHash
    const toTopic = zeroPadValue(splitAddr, 32).toLowerCase()
    const trackedErc20s = meta.tokens.filter((t) => !t.isNative)
    for (const tok of trackedErc20s) {
      try {
        const logs = await provider.getLogs({
          address: tok.address,
          topics: [transferTopic, null, toTopic],
          fromBlock,
          toBlock: 'latest',
        })
        for (const l of logs.slice(-25)) {
          const parsed = erc20Interface.parseLog({ topics: [...l.topics], data: l.data })
          if (!parsed) continue
          const fromAddr = getAddress(String(parsed.args[0]))
          const value = BigInt(parsed.args[2])
          events.push({
            kind: 'incoming',
            txHash: l.transactionHash,
            blockNumber: Number(l.blockNumber),
            timestamp: await getBlockIso(Number(l.blockNumber)),
            tokenAddress: tok.address,
            tokenSymbol: tok.symbol,
            tokenDecimals: tok.decimals,
            amountWei: value.toString(),
            formattedAmount: formatTokenUnits(value, tok.decimals),
            fromAddress: fromAddr,
          })
        }
      } catch {
        // ignore individual token log failures
      }
    }

    events.sort((a, b) => b.blockNumber - a.blockNumber)
    return events.slice(0, 50)
  },

  async getWaterfallState(chain, params) {
    const meta = SPLIT_CHAIN_META[chain]
    const provider = getProvider(chain)
    const wmAddr = getAddress(params.waterfallAddress)
    const wm = new Contract(wmAddr, WATERFALL_MODULE_ABI, provider)
    const paybackTokLower = params.paybackTokenAddress.toLowerCase()
    const isPaybackNative = paybackTokLower === ZeroAddress.toLowerCase()

    let distributedFundsWei = 0n
    let effectiveThreshold = params.thresholdWei
    try {
      const [distRaw, tranches] = await Promise.all([
        wm.distributedFunds(),
        wm.getTranches().catch(() => null),
      ])
      distributedFundsWei = BigInt(distRaw)
      if (tranches && Array.isArray(tranches[1]) && tranches[1].length >= 1) {
        const onChainThreshold = BigInt(tranches[1][tranches[1].length - 1])
        if (onChainThreshold > 0n) effectiveThreshold = onChainThreshold
      }
    } catch {
      // RPC hiccup: default to 0 distributed so UI still renders safely
    }

    let waitingPaybackWei = 0n
    let waitingReadFailed = false
    try {
      waitingPaybackWei = isPaybackNative
        ? await provider.getBalance(wmAddr)
        : BigInt(await new Contract(getAddress(params.paybackTokenAddress), ERC20_MIN_ABI, provider).balanceOf(wmAddr))
    } catch {
      waitingPaybackWei = 0n
      waitingReadFailed = true
    }

    const paidBackWei = distributedFundsWei >= effectiveThreshold ? effectiveThreshold : distributedFundsWei
    const remainingPaybackWei = effectiveThreshold > paidBackWei ? effectiveThreshold - paidBackWei : 0n
    const progressPercent = effectiveThreshold > 0n
      ? Number(((paidBackWei * 10_000n) / effectiveThreshold)) / 100
      : 100
    const paybackComplete = distributedFundsWei >= effectiveThreshold

    // Check every OTHER tracked token (+ optional custom ERC-20) sitting inside the waterfall module
    const candidateTokens: SplitTokenInfo[] = [...meta.tokens]
    if (params.customTokenAddress && /^0x[0-9a-fA-F]{40}$/.test(params.customTokenAddress.trim())) {
      const customAddr = getAddress(params.customTokenAddress.trim())
      if (!candidateTokens.some((t) => t.address.toLowerCase() === customAddr.toLowerCase())) {
        try {
          const erc = new Contract(customAddr, ERC20_MIN_ABI, provider)
          const [sym, nm, dec] = await Promise.all([
            erc.symbol().catch(() => 'TOKEN'),
            erc.name().catch(() => 'Custom Token'),
            erc.decimals().catch(() => 18),
          ])
          candidateTokens.push({
            symbol: sanitizeTokenLabel(sym, 16, 'TOKEN'),
            name: sanitizeTokenLabel(nm, 48, 'Custom Token'),
            address: customAddr,
            decimals: sanitizeTokenDecimals(dec),
            isNative: false,
          })
        } catch {
          // ignore malformed custom token
        }
      }
    }

    const nonPaybackBalances: WaterfallNonPaybackBalance[] = []
    await Promise.all(
      candidateTokens.map(async (tok) => {
        const wfTokArg = waterfallTokenAddressFor(tok)
        if (wfTokArg.toLowerCase() === paybackTokLower) return
        try {
          const bal = tok.isNative
            ? await provider.getBalance(wmAddr)
            : BigInt(await new Contract(tok.address, ERC20_MIN_ABI, provider).balanceOf(wmAddr))
          if (bal > 0n) {
            nonPaybackBalances.push({
              symbol: tok.symbol,
              name: tok.name,
              address: tok.address,
              waterfallTokenArg: wfTokArg,
              decimals: tok.decimals,
              isNative: tok.isNative,
              balanceWei: bal.toString(),
              formattedBalance: formatTokenUnits(bal, tok.decimals),
            })
          }
        } catch {
          // ignore individual token failures
        }
      }),
    )

    return {
      waterfallAddress: wmAddr,
      paybackTokenAddress: params.paybackTokenAddress,
      paybackTokenSymbol: params.paybackTokenSymbol,
      paybackTokenDecimals: params.paybackTokenDecimals,
      thresholdWei: effectiveThreshold.toString(),
      formattedThreshold: formatTokenUnits(effectiveThreshold, params.paybackTokenDecimals),
      distributedFundsWei: distributedFundsWei.toString(),
      paidBackWei: paidBackWei.toString(),
      formattedPaidBack: formatTokenUnits(paidBackWei, params.paybackTokenDecimals),
      remainingPaybackWei: remainingPaybackWei.toString(),
      formattedRemainingPayback: formatTokenUnits(remainingPaybackWei, params.paybackTokenDecimals),
      progressPercent,
      paybackComplete,
      waitingPaybackWei: waitingPaybackWei.toString(),
      formattedWaitingPayback: formatTokenUnits(waitingPaybackWei, params.paybackTokenDecimals),
      hasWaitingPayback: waitingPaybackWei > 1n && formatTokenUnits(waitingPaybackWei, params.paybackTokenDecimals) !== '0',
      ...(waitingReadFailed ? { waitingReadFailed: true } : {}),
      nonPaybackBalances,
    }
  },

  async getWaterfallHistory(chain, params) {
    const meta = SPLIT_CHAIN_META[chain]
    const provider = getProvider(chain)
    const wmAddr = getAddress(params.waterfallAddress)
    const splitAddr = getAddress(params.splitAddress)
    const paybackAddr = getAddress(params.paybackRecipient)

    const tokenByWfAddr = new Map<string, SplitTokenInfo>()
    for (const t of meta.tokens) {
      tokenByWfAddr.set(waterfallTokenAddressFor(t).toLowerCase(), t)
      tokenByWfAddr.set(t.address.toLowerCase(), t)
    }

    let latestBlock: number
    try {
      latestBlock = await provider.getBlockNumber()
    } catch {
      return []
    }

    const maxLookback = 20_000
    const fromBlock = params.deployBlockNumber && params.deployBlockNumber > 0
      ? Math.max(params.deployBlockNumber, Math.max(0, latestBlock - maxLookback))
      : Math.max(0, latestBlock - maxLookback)

    const events: SplitHistoryEvent[] = []
    const blockTimestamps = new Map<number, string>()

    async function getBlockIso(blockNum: number): Promise<string | null> {
      if (blockTimestamps.has(blockNum)) return blockTimestamps.get(blockNum)!
      try {
        const blk = await provider.getBlock(blockNum)
        if (blk?.timestamp) {
          const iso = new Date(Number(blk.timestamp) * 1000).toISOString()
          blockTimestamps.set(blockNum, iso)
          return iso
        }
      } catch {
        // ignore
      }
      return null
    }

    // 1. WaterfallFunds(address[] recipients, uint256[] payouts, uint256 pullFlowFlag)
    const wfTopic = waterfallModuleInterface.getEvent('WaterfallFunds')!.topicHash
    try {
      const logs = await provider.getLogs({
        address: wmAddr,
        topics: [wfTopic],
        fromBlock,
        toBlock: 'latest',
      })
      for (const l of logs.slice(-40)) {
        const parsed = waterfallModuleInterface.parseLog({ topics: [...l.topics], data: l.data })
        if (!parsed) continue
        const recs = [...parsed.args[0]].map((a: unknown) => getAddress(String(a)))
        const payoutsRaw = [...parsed.args[1]].map((v: unknown) => BigInt(String(v)))
        let total = 0n
        for (const p of payoutsRaw) total += p
        if (total === 0n) continue
        const payouts = recs
          .map((addr, idx) => {
            const amt = payoutsRaw[idx] ?? 0n
            const isSplitTarget = addr.toLowerCase() === splitAddr.toLowerCase()
            const label = isSplitTarget
              ? 'Downstream Split'
              : addr.toLowerCase() === paybackAddr.toLowerCase()
                ? (params.paybackInputLabel || 'Pay-Back Recipient')
                : ''
            const bps = total > 0n ? Number((amt * 10_000n) / total) : 0
            return {
              address: addr,
              inputLabel: label,
              percentBps: bps,
              amountWei: amt.toString(),
              formattedAmount: formatTokenUnits(amt, params.paybackTokenDecimals),
            }
          })
          .filter((p) => BigInt(p.amountWei) > 0n)

        events.push({
          kind: 'waterfall',
          txHash: l.transactionHash,
          blockNumber: Number(l.blockNumber),
          timestamp: await getBlockIso(Number(l.blockNumber)),
          tokenAddress: params.paybackTokenAddress,
          tokenSymbol: params.paybackTokenSymbol,
          tokenDecimals: params.paybackTokenDecimals,
          amountWei: total.toString(),
          formattedAmount: formatTokenUnits(total, params.paybackTokenDecimals),
          payouts,
        })
      }
    } catch {
      // ignore RPC log scan errors
    }

    // 2. RecoverNonWaterfallFunds(address nonWaterfallToken, address recipient, uint256 amount)
    const recTopic = waterfallModuleInterface.getEvent('RecoverNonWaterfallFunds')!.topicHash
    try {
      const logs = await provider.getLogs({
        address: wmAddr,
        topics: [recTopic],
        fromBlock,
        toBlock: 'latest',
      })
      for (const l of logs.slice(-25)) {
        const parsed = waterfallModuleInterface.parseLog({ topics: [...l.topics], data: l.data })
        if (!parsed) continue
        const tokAddr = getAddress(String(parsed.args[0]))
        const recipientAddr = getAddress(String(parsed.args[1]))
        const amt = BigInt(parsed.args[2])
        const tokInfo = tokenByWfAddr.get(tokAddr.toLowerCase()) ?? {
          symbol: tokAddr === ZeroAddress ? meta.nativeSymbol : 'ERC20',
          name: 'Token',
          address: tokAddr,
          decimals: 18,
          isNative: tokAddr === ZeroAddress,
        }
        events.push({
          kind: 'recovery',
          txHash: l.transactionHash,
          blockNumber: Number(l.blockNumber),
          timestamp: await getBlockIso(Number(l.blockNumber)),
          tokenAddress: tokAddr,
          tokenSymbol: tokInfo.symbol,
          tokenDecimals: tokInfo.decimals,
          amountWei: amt.toString(),
          formattedAmount: formatTokenUnits(amt, tokInfo.decimals),
          payouts: [
            {
              address: recipientAddr,
              inputLabel: 'Downstream Split (Non-Payback Token)',
              percentBps: 10_000,
              amountWei: amt.toString(),
              formattedAmount: formatTokenUnits(amt, tokInfo.decimals),
            },
          ],
        })
      }
    } catch {
      // ignore
    }

    // 3. Incoming ERC-20 Transfers to the WaterfallModule address
    const transferTopic = erc20Interface.getEvent('Transfer')!.topicHash
    const toTopic = zeroPadValue(wmAddr, 32).toLowerCase()
    for (const tok of meta.tokens.filter((t) => !t.isNative)) {
      try {
        const logs = await provider.getLogs({
          address: tok.address,
          topics: [transferTopic, null, toTopic],
          fromBlock,
          toBlock: 'latest',
        })
        for (const l of logs.slice(-25)) {
          const parsed = erc20Interface.parseLog({ topics: [...l.topics], data: l.data })
          if (!parsed) continue
          const fromAddr = getAddress(String(parsed.args[0]))
          const value = BigInt(parsed.args[2])
          events.push({
            kind: 'incoming',
            txHash: l.transactionHash,
            blockNumber: Number(l.blockNumber),
            timestamp: await getBlockIso(Number(l.blockNumber)),
            tokenAddress: tok.address,
            tokenSymbol: tok.symbol,
            tokenDecimals: tok.decimals,
            amountWei: value.toString(),
            formattedAmount: formatTokenUnits(value, tok.decimals),
            fromAddress: fromAddr,
          })
        }
      } catch {
        // ignore
      }
    }

    events.sort((a, b) => b.blockNumber - a.blockNumber)
    return events.slice(0, 50)
  },

  async executeContractCall(chain, to, calldata) {
    const key = config.contracts.deployerKey
    if (!key) {
      throw new ContractsError(503, 'deployer_not_configured', 'Relayer wallet is not configured for auto-distribution.')
    }
    const meta = SPLIT_CHAIN_META[chain]
    const provider = getProvider(chain)
    const wallet = new Wallet(key, provider)
    const target = getAddress(to)
    const estimated = await provider.estimateGas({ from: wallet.address, to: target, data: calldata })
    const gasLimit = (estimated * 125n) / 100n
    if (gasLimit > MAX_AUTO_DISTRIBUTE_GAS) {
      throw new ContractsError(
        503,
        'gas_limit_exceeded',
        `Estimated gas (${gasLimit.toString()}) exceeds the auto-distribute safety cap.`,
      )
    }
    const feeData = await provider.getFeeData()
    const minTip = BigInt(meta.minPriorityFeeGwei) * GWEI
    const maxFeeCap = BigInt(meta.maxFeeGwei) * GWEI
    const tip = feeData.maxPriorityFeePerGas && feeData.maxPriorityFeePerGas > minTip
      ? feeData.maxPriorityFeePerGas
      : minTip
    const base = feeData.gasPrice ?? feeData.maxFeePerGas ?? minTip
    const maxFee = feeData.maxFeePerGas && feeData.maxFeePerGas > base * 2n + tip
      ? feeData.maxFeePerGas
      : base * 2n + tip
    if (maxFee > maxFeeCap) {
      throw new ContractsError(
        503,
        'gas_too_high',
        `${meta.label} gas fees are temporarily above our auto-distribute safety cap.`,
      )
    }
    const tx = await withRelayerNonceLock(`contracts:${chain}`, () =>
      wallet.sendTransaction({
        to: target,
        data: calldata,
        gasLimit,
        maxFeePerGas: maxFee,
        maxPriorityFeePerGas: tip,
      }),
    )
    const receipt = await waitForTxReceipt(provider, tx.hash, 90_000)
    if (!receipt || receipt.status !== 1) {
      throw new ContractsError(502, 'auto_distribute_reverted', `Auto-distribute transaction ${tx.hash} reverted on-chain.`)
    }
    return { txHash: receipt.hash, blockNumber: Number(receipt.blockNumber) }
  },

  async readOnChainSplitHash(chain, contractAddress) {
    const provider = getProvider(chain)
    const wallet = new Contract(getAddress(contractAddress), PUSH_SPLIT_WALLET_ABI, provider)
    const [hash, owner] = await Promise.all([wallet.splitHash(), wallet.owner()])
    return {
      splitHash: String(hash),
      owner: getAddress(String(owner)),
    }
  },
}

let activeChainClient: ContractsChainClient = defaultChainClient

export function contractsChainClient(): ContractsChainClient {
  return activeChainClient
}

/** Tests swap in a deterministic fake chain client; pass null to restore real ethers client. */
export function setContractsChainClientForTest(client: ContractsChainClient | null): void {
  activeChainClient = client ?? defaultChainClient
}
