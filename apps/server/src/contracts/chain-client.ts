import { Contract, JsonRpcProvider, Wallet, ZeroAddress, getAddress, zeroPadValue } from 'ethers'
import { config } from '../config.js'
import {
  ERC20_MIN_ABI,
  PUSH_SPLIT_FACTORY_ABI,
  PUSH_SPLIT_WALLET_ABI,
  SPLIT_CHAIN_META,
  SPLITS_NATIVE_TOKEN,
  erc20Interface,
  pushSplitFactoryInterface,
  pushSplitWalletInterface,
  rpcUrlForSplitChain,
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
}

export interface SplitHistoryEvent {
  kind: 'incoming' | 'distribution'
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
  ): Promise<DeployPushSplitResult>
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

const defaultChainClient: ContractsChainClient = {
  isDeployerConfigured() {
    return Boolean(config.contracts.deployerKey)
  },

  deployerAddress() {
    if (!config.contracts.deployerKey) return null
    return new Wallet(config.contracts.deployerKey).address
  },

  async deployImmutablePushSplit(chain, splitParams, salt) {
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
    const tupleArg = [
      splitParams.recipients,
      splitParams.allocations,
      splitParams.totalAllocation,
      splitParams.distributionIncentive,
    ]
    const expectedHash = computeSplitHash(splitParams)

    // Predict deterministic address first (createSplitDeterministic is idempotent if already deployed with same salt!)
    const predictedAddress = getAddress(
      await factory.predictDeterministicAddress(tupleArg, ZeroAddress, salt),
    )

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

    const tx = await factory.createSplitDeterministic(tupleArg, ZeroAddress, wallet.address, salt, {
      maxPriorityFeePerGas: tip,
      maxFeePerGas: maxFee,
    })

    const receipt = await tx.wait(1)
    if (!receipt || receipt.status !== 1) {
      throw new ContractsError(502, 'deploy_reverted', 'The on-chain split deployment transaction reverted.')
    }

    // Parse SplitCreated event if present, falling back to deterministic address
    let contractAddress = predictedAddress
    const splitCreatedTopic = pushSplitFactoryInterface.getEvent('SplitCreated(address,(address[],uint256[],uint256,uint16),address,address,bytes32)')?.topicHash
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
            symbol: String(sym).slice(0, 16),
            name: String(nm).slice(0, 48),
            address: customAddr,
            decimals: Number(dec) || 18,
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
          return {
            ...tok,
            splitBalanceWei: s.toString(),
            warehouseBalanceWei: w.toString(),
            totalBalanceWei: total.toString(),
            formattedBalance: formatTokenUnits(total, tok.decimals),
            hasBalance: total > 0n,
          }
        } catch {
          // Fallback to direct balanceOf / getBalance if RPC hiccups
          try {
            const raw = tok.isNative
              ? await provider.getBalance(splitAddr)
              : BigInt(await new Contract(tok.address, ERC20_MIN_ABI, provider).balanceOf(splitAddr))
            return {
              ...tok,
              splitBalanceWei: raw.toString(),
              warehouseBalanceWei: '0',
              totalBalanceWei: raw.toString(),
              formattedBalance: formatTokenUnits(raw, tok.decimals),
              hasBalance: raw > 0n,
            }
          } catch {
            return {
              ...tok,
              splitBalanceWei: '0',
              warehouseBalanceWei: '0',
              totalBalanceWei: '0',
              formattedBalance: '0',
              hasBalance: false,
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
        toBlock: latestBlock,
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
          toBlock: latestBlock,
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
}

let activeChainClient: ContractsChainClient = defaultChainClient

export function contractsChainClient(): ContractsChainClient {
  return activeChainClient
}

/** Tests swap in a deterministic fake chain client; pass null to restore real ethers client. */
export function setContractsChainClientForTest(client: ContractsChainClient | null): void {
  activeChainClient = client ?? defaultChainClient
}
