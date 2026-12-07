import { randomBytes } from 'node:crypto'
import { Contract, Interface, JsonRpcProvider, ZeroAddress, getAddress, keccak256, toUtf8Bytes } from 'ethers'
import { and, desc, eq, ne, sql } from 'drizzle-orm'
import QRCode from 'qrcode'
import { db } from '../db/connection.js'
import { creatorVaults, events } from '../db/schema.js'
import { isUuid } from '../auth/scene-from.js'
import {
  ERC20_MIN_ABI,
  SPLIT_CHAIN_META,
  explorerAddressUrl,
  explorerTxUrl,
  findChainToken,
  isSplitChain,
  rpcUrlForSplitChain,
  type SplitChain,
} from './chains.js'
import { getUserKnownWalletsLower } from './service.js'
import { ContractsError, formatTokenUnits, parsePositiveTokenAmount } from './validation.js'
import { VAULT_ARTIFACTS } from './vault-artifacts.js'

export type CreatorVaultKind = 'vesting' | 'auto_swap' | 'prize_pool' | 'milestone_escrow'

/** Canonical verified Uniswap V3 SwapRouter02 & wrapped native token addresses per chain. */
export const SWAP_INFRA_BY_CHAIN: Record<SplitChain, { swapRouter: string; wrappedNative: string; defaultUsdc: string }> = {
  polygon: {
    swapRouter: getAddress('0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45'),
    wrappedNative: getAddress('0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270'),
    defaultUsdc: getAddress('0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359'),
  },
  base: {
    swapRouter: getAddress('0x2626664c2603336E57B271c5C0b26F421741e481'),
    wrappedNative: getAddress('0x4200000000000000000000000000000000000006'),
    defaultUsdc: getAddress('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'),
  },
  'base-sepolia': {
    swapRouter: getAddress('0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4'),
    wrappedNative: getAddress('0x4200000000000000000000000000000000000006'),
    defaultUsdc: getAddress('0x036CbD53842c5426634e7929541eC2318f3dCF7e'),
  },
}

const erc20ApproveIface = new Interface([
  'function approve(address spender, uint256 amount) external returns (bool)',
])
const streamIface = new Interface(VAULT_ARTIFACTS.VirviStreamRetainer.abi)
const swapIface = new Interface(VAULT_ARTIFACTS.VirviAutoSwapReceiver.abi)
const prizeIface = new Interface(VAULT_ARTIFACTS.VirviPrizePool.abi)
const escrowIface = new Interface(VAULT_ARTIFACTS.VirviMilestoneEscrow.abi)

export interface VaultChainClient {
  verifyContractCode(chain: SplitChain, address: string): Promise<boolean>
  verifyDeployedVault?(row: typeof creatorVaults.$inferSelect, address: string): Promise<{ ok: boolean; reason?: string }>
  readVaultState(row: typeof creatorVaults.$inferSelect): Promise<VaultOnChainState>
}

/**
 * Compares live on-chain runtime bytecode against a compiled Solc artifact's `deployedBytecode`,
 * masking out constructor-populated `immutableRanges` (byte offset + byte length).
 */
export function matchesRuntimeBytecode(
  liveCode: string,
  expectedDeployedBytecode: string,
  immutableRanges: ReadonlyArray<readonly [number, number]>,
): boolean {
  const live = liveCode.toLowerCase().replace(/^0x/, '')
  const exp = expectedDeployedBytecode.toLowerCase().replace(/^0x/, '')
  if (!live || live.length !== exp.length || live.length % 2 !== 0) return false

  const liveBuf = Buffer.from(live, 'hex')
  const expBuf = Buffer.from(exp, 'hex')
  for (const [start, len] of immutableRanges) {
    if (start < 0 || len < 0 || start + len > expBuf.length) return false
    liveBuf.fill(0, start, start + len)
    expBuf.fill(0, start, start + len)
  }
  return liveBuf.equals(expBuf)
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

const providerCache = new Map<SplitChain, JsonRpcProvider>()
function getVaultProvider(chain: SplitChain): JsonRpcProvider {
  let p = providerCache.get(chain)
  if (!p) {
    p = new JsonRpcProvider(rpcUrlForSplitChain(chain), SPLIT_CHAIN_META[chain].chainId, { staticNetwork: true })
    providerCache.set(chain, p)
  }
  return p
}

const defaultVaultChainClient: VaultChainClient = {
  async verifyContractCode(chain, address) {
    const p = getVaultProvider(chain)
    const code = await p.getCode(getAddress(address))
    return Boolean(code && code !== '0x' && code.length > 4)
  },

  async verifyDeployedVault(row, address) {
    const p = getVaultProvider(row.chain)
    const addr = getAddress(address)
    const code = await p.getCode(addr)
    if (!code || code === '0x' || code.length <= 4) {
      return { ok: false, reason: 'No deployed bytecode was found at that address yet. Wait a few seconds for confirmation and try again.' }
    }

    const artifactName =
      row.kind === 'vesting'
        ? 'VirviStreamRetainer'
        : row.kind === 'auto_swap'
          ? 'VirviAutoSwapReceiver'
          : row.kind === 'prize_pool'
            ? 'VirviPrizePool'
            : 'VirviMilestoneEscrow'
    const artifact = VAULT_ARTIFACTS[artifactName]
    if (!matchesRuntimeBytecode(code, artifact.deployedBytecode, artifact.immutableRanges)) {
      return {
        ok: false,
        reason: `The deployed bytecode at ${addr} does not match Virvi's verified ${artifactName} contract.`,
      }
    }

    const cfg = row.config as Record<string, unknown>
    const expectedToken = (row.tokenAddress === ZeroAddress ? ZeroAddress : getAddress(row.tokenAddress)).toLowerCase()
    try {
      if (row.kind === 'vesting') {
        const c = new Contract(addr, artifact.abi, p)
        const [payer, beneficiary, token, startTime, cliffTime, endTime, cancelable] = await Promise.all([
          c.payer(),
          c.beneficiary(),
          c.token(),
          c.startTime(),
          c.cliffTime(),
          c.endTime(),
          c.cancelable(),
        ])
        if (
          String(payer).toLowerCase() !== String(cfg.payer).toLowerCase() ||
          String(beneficiary).toLowerCase() !== String(cfg.beneficiary).toLowerCase() ||
          String(token).toLowerCase() !== expectedToken ||
          Number(startTime) !== Number(cfg.startTime) ||
          Number(cliffTime) !== Number(cfg.cliffTime) ||
          Number(endTime) !== Number(cfg.endTime) ||
          Boolean(cancelable) !== Boolean(cfg.cancelable)
        ) {
          return { ok: false, reason: 'On-chain vesting parameters do not match this draft contract.' }
        }
      } else if (row.kind === 'auto_swap') {
        const c = new Contract(addr, artifact.abi, p)
        const [recipient, operator, targetToken, swapRouter, wrappedNative, defaultPoolFee] = await Promise.all([
          c.recipient(),
          c.operator(),
          c.targetToken(),
          c.swapRouter(),
          c.wrappedNative(),
          c.defaultPoolFee(),
        ])
        const expectedOperator = String(cfg.operator || cfg.recipient).toLowerCase()
        if (
          String(recipient).toLowerCase() !== String(cfg.recipient).toLowerCase() ||
          String(operator).toLowerCase() !== expectedOperator ||
          String(targetToken).toLowerCase() !== expectedToken ||
          String(swapRouter).toLowerCase() !== String(cfg.swapRouter).toLowerCase() ||
          String(wrappedNative).toLowerCase() !== String(cfg.wrappedNative).toLowerCase() ||
          Number(defaultPoolFee) !== Number(cfg.defaultPoolFee || 3000)
        ) {
          return { ok: false, reason: 'On-chain Auto-Swap parameters do not match this draft contract.' }
        }
      } else if (row.kind === 'prize_pool') {
        const c = new Contract(addr, artifact.abi, p)
        const [organizer, funder, token, refundAfter, eventRef] = await Promise.all([
          c.organizer(),
          c.funder(),
          c.token(),
          c.refundAfter(),
          c.eventRef(),
        ])
        const expectedEventRef = keccak256(toUtf8Bytes(String(cfg.eventId || row.id))).toLowerCase()
        if (
          String(organizer).toLowerCase() !== String(cfg.organizer).toLowerCase() ||
          String(funder).toLowerCase() !== String(cfg.funder).toLowerCase() ||
          String(token).toLowerCase() !== expectedToken ||
          Number(refundAfter) !== Number(cfg.refundAfter) ||
          String(eventRef).toLowerCase() !== expectedEventRef
        ) {
          return { ok: false, reason: 'On-chain Prize Pool parameters do not match this draft contract.' }
        }
      } else {
        const c = new Contract(addr, artifact.abi, p)
        const cfgMilestones = Array.isArray(cfg.milestones)
          ? (cfg.milestones as Array<{ amountWei: string }>)
          : []
        const [client, provider, arbiter, token, totalBudget, safetyValveAfter, milestoneCount] = await Promise.all([
          c.client(),
          c.provider(),
          c.arbiter(),
          c.token(),
          c.totalBudget(),
          c.safetyValveAfter(),
          c.milestoneCount(),
        ])
        const expectedArbiter = (cfg.arbiter ? getAddress(String(cfg.arbiter)) : ZeroAddress).toLowerCase()
        if (
          String(client).toLowerCase() !== String(cfg.client).toLowerCase() ||
          String(provider).toLowerCase() !== String(cfg.provider).toLowerCase() ||
          String(arbiter).toLowerCase() !== expectedArbiter ||
          String(token).toLowerCase() !== expectedToken ||
          BigInt(totalBudget) !== BigInt(String(cfg.totalBudgetWei ?? '0')) ||
          Number(safetyValveAfter) !== Number(cfg.safetyValveAfter ?? 0) ||
          Number(milestoneCount) !== cfgMilestones.length
        ) {
          return { ok: false, reason: 'On-chain Milestone Escrow parameters do not match this draft contract.' }
        }
        const onChainAmounts = await Promise.all(cfgMilestones.map((_, idx) => c.milestoneAmounts(idx)))
        for (let i = 0; i < cfgMilestones.length; i++) {
          if (BigInt(onChainAmounts[i]) !== BigInt(cfgMilestones[i].amountWei)) {
            return { ok: false, reason: 'On-chain Milestone Escrow amounts do not match this draft contract.' }
          }
        }
      }
    } catch {
      return { ok: false, reason: 'Unable to verify on-chain parameters for this contract.' }
    }

    return { ok: true }
  },

  async readVaultState(row) {
    const chain = row.chain
    const meta = SPLIT_CHAIN_META[chain]
    const provider = getVaultProvider(chain)
    const addr = getAddress(row.contractAddress!)
    const base = {
      kind: row.kind,
      contractAddress: addr,
      chain,
      chainId: meta.chainId,
      tokenSymbol: row.tokenSymbol,
      tokenDecimals: row.tokenDecimals,
      tokenAddress: row.tokenAddress,
    }

    if (row.kind === 'vesting') {
      const c = new Contract(addr, VAULT_ARTIFACTS.VirviStreamRetainer.abi, provider)
      const nowSec = Math.floor(Date.now() / 1000)
      const [deposited, withdrawn, vested, withdrawable, canceled, canceledAt] = await Promise.all([
        c.totalDeposited().then(BigInt).catch(() => 0n),
        c.totalWithdrawn().then(BigInt).catch(() => 0n),
        c.vestedAt(nowSec).then(BigInt).catch(() => 0n),
        c.withdrawableAmount().then(BigInt).catch(() => 0n),
        c.canceled().then(Boolean).catch(() => false),
        c.canceledAt().then(Number).catch(() => 0),
      ])
      // Also account for direct transfers not yet synced into totalDeposited
      let liveBal = 0n
      try {
        liveBal =
          row.tokenAddress === ZeroAddress
            ? await provider.getBalance(addr)
            : BigInt(await new Contract(row.tokenAddress, ERC20_MIN_ABI, provider).balanceOf(addr))
      } catch {
        liveBal = 0n
      }
      const effectiveTotal = liveBal + withdrawn > deposited ? liveBal + withdrawn : deposited
      const progressPercent = effectiveTotal > 0n ? Number((vested * 10_000n) / effectiveTotal) / 100 : 0
      return {
        ...base,
        vesting: {
          totalDepositedWei: effectiveTotal.toString(),
          formattedTotalDeposited: formatTokenUnits(effectiveTotal, row.tokenDecimals),
          totalWithdrawnWei: withdrawn.toString(),
          formattedTotalWithdrawn: formatTokenUnits(withdrawn, row.tokenDecimals),
          vestedWei: vested.toString(),
          formattedVested: formatTokenUnits(vested, row.tokenDecimals),
          withdrawableWei: withdrawable.toString(),
          formattedWithdrawable: formatTokenUnits(withdrawable, row.tokenDecimals),
          progressPercent,
          canceled,
          canceledAt,
          withdrawCalldata: streamIface.encodeFunctionData('withdraw', []),
          cancelCalldata: streamIface.encodeFunctionData('cancel', []),
        },
      }
    }

    if (row.kind === 'auto_swap') {
      const targetLower = row.tokenAddress.toLowerCase()
      const balances = await Promise.all(
        meta.tokens.map(async (tok) => {
          const isTarget = !tok.isNative && tok.address.toLowerCase() === targetLower
          let bal = 0n
          try {
            bal = tok.isNative
              ? await provider.getBalance(addr)
              : BigInt(await new Contract(tok.address, ERC20_MIN_ABI, provider).balanceOf(addr))
          } catch {
            bal = 0n
          }
          const argAddr = tok.isNative ? ZeroAddress : tok.address
          return {
            symbol: tok.symbol,
            name: tok.name,
            address: argAddr,
            isNative: tok.isNative,
            decimals: tok.decimals,
            balanceWei: bal.toString(),
            formattedBalance: formatTokenUnits(bal, tok.decimals),
            isTarget,
            ...(isTarget ? { forwardCalldata: swapIface.encodeFunctionData('forwardTargetToken', []) } : {}),
            rescueCalldata: swapIface.encodeFunctionData('rescueToken', [argAddr]),
          }
        }),
      )
      return {
        ...base,
        autoSwap: { balances },
      }
    }

    if (row.kind === 'prize_pool') {
      const c = new Contract(addr, VAULT_ARTIFACTS.VirviPrizePool.abi, provider)
      const [bal, awarded, refundAfter, refunded] = await Promise.all([
        c.prizeBalance().then(BigInt).catch(() => 0n),
        c.totalAwarded().then(BigInt).catch(() => 0n),
        c.refundAfter().then(Number).catch(() => Number((row.config as { refundAfter?: number }).refundAfter ?? 0)),
        c.refunded().then(Boolean).catch(() => false),
      ])
      const nowSec = Math.floor(Date.now() / 1000)
      return {
        ...base,
        prizePool: {
          prizeBalanceWei: bal.toString(),
          formattedPrizeBalance: formatTokenUnits(bal, row.tokenDecimals),
          totalAwardedWei: awarded.toString(),
          formattedTotalAwarded: formatTokenUnits(awarded, row.tokenDecimals),
          refundAfter,
          refundUnlocked: nowSec >= refundAfter,
          refunded,
          refundCalldata: prizeIface.encodeFunctionData('refundUnclaimed', []),
        },
      }
    }

    // milestone_escrow
    const c = new Contract(addr, VAULT_ARTIFACTS.VirviMilestoneEscrow.abi, provider)
    const cfgMilestones = Array.isArray((row.config as { milestones?: unknown }).milestones)
      ? ((row.config as { milestones: Array<{ title: string; amountWei: string; amountDisplay: string }> }).milestones)
      : []
    const [bal, budget, released, disputed, resolved, releasedFlags] = await Promise.all([
      c.escrowBalance().then(BigInt).catch(() => 0n),
      c.totalBudget().then(BigInt).catch(() => 0n),
      c.totalReleased().then(BigInt).catch(() => 0n),
      c.disputed().then(Boolean).catch(() => false),
      c.resolved().then(Boolean).catch(() => false),
      Promise.all(cfgMilestones.map((_, idx) => c.milestoneReleased(idx).then(Boolean).catch(() => false))),
    ])
    return {
      ...base,
      milestoneEscrow: {
        escrowBalanceWei: bal.toString(),
        formattedEscrowBalance: formatTokenUnits(bal, row.tokenDecimals),
        totalBudgetWei: budget.toString(),
        formattedTotalBudget: formatTokenUnits(budget, row.tokenDecimals),
        totalReleasedWei: released.toString(),
        formattedTotalReleased: formatTokenUnits(released, row.tokenDecimals),
        disputed,
        resolved,
        milestones: cfgMilestones.map((m, idx) => ({
          index: idx,
          title: m.title,
          amountWei: m.amountWei,
          amountDisplay: m.amountDisplay,
          released: releasedFlags[idx] ?? false,
          releaseCalldata: escrowIface.encodeFunctionData('releaseMilestone', [idx]),
        })),
        refundCalldata: escrowIface.encodeFunctionData('refundRemaining', []),
        raiseDisputeCalldata: escrowIface.encodeFunctionData('raiseDispute', []),
      },
    }
  },
}

let activeVaultChainClient: VaultChainClient = defaultVaultChainClient
export function vaultChainClient(): VaultChainClient {
  return activeVaultChainClient
}
export function setVaultChainClientForTest(client: VaultChainClient | null): void {
  activeVaultChainClient = client ?? defaultVaultChainClient
}

function parseFiniteNumber(raw: unknown): number | null {
  if (typeof raw === 'boolean' || raw === null || raw === undefined) return null
  if (typeof raw === 'string' && raw.trim() === '') return null
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

const MAX_UNIX_SEC = 4_102_444_800 // 2100-01-01T00:00:00Z (well within uint64)

function requireEthAddr(raw: unknown, label: string, allowZero = false): string {
  if (typeof raw !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(raw.trim())) {
    throw new ContractsError(400, 'invalid_address', `${label} must be a valid 0x wallet address.`)
  }
  let addr: string
  try {
    addr = getAddress(raw.trim())
  } catch {
    throw new ContractsError(400, 'invalid_address', `${label} has an invalid Ethereum address checksum.`)
  }
  if (!allowZero && addr === ZeroAddress) {
    throw new ContractsError(400, 'zero_address', `${label} cannot be the zero address.`)
  }
  return addr
}

function buildDeployTxForVault(row: typeof creatorVaults.$inferSelect): {
  chain: SplitChain
  chainId: number
  data: string
  value: string
  contractName: string
} {
  const meta = SPLIT_CHAIN_META[row.chain]
  const cfg = row.config as Record<string, unknown>

  if (row.kind === 'vesting') {
    const args = streamIface.encodeDeploy([
      getAddress(String(cfg.payer)),
      getAddress(String(cfg.beneficiary)),
      row.tokenAddress === ZeroAddress ? ZeroAddress : getAddress(row.tokenAddress),
      BigInt(Number(cfg.startTime)),
      BigInt(Number(cfg.cliffTime)),
      BigInt(Number(cfg.endTime)),
      Boolean(cfg.cancelable),
    ])
    return {
      chain: row.chain,
      chainId: meta.chainId,
      data: `${VAULT_ARTIFACTS.VirviStreamRetainer.bytecode}${args.slice(2)}`,
      value: '0x0',
      contractName: 'VirviStreamRetainer',
    }
  }

  if (row.kind === 'auto_swap') {
    const recipient = getAddress(String(cfg.recipient))
    const operator = cfg.operator ? getAddress(String(cfg.operator)) : recipient
    const args = swapIface.encodeDeploy([
      recipient,
      operator,
      getAddress(row.tokenAddress),
      getAddress(String(cfg.swapRouter)),
      getAddress(String(cfg.wrappedNative)),
      Number(cfg.defaultPoolFee || 3000),
    ])
    return {
      chain: row.chain,
      chainId: meta.chainId,
      data: `${VAULT_ARTIFACTS.VirviAutoSwapReceiver.bytecode}${args.slice(2)}`,
      value: '0x0',
      contractName: 'VirviAutoSwapReceiver',
    }
  }

  if (row.kind === 'prize_pool') {
    const eventRefStr = String(cfg.eventId || row.id)
    const eventRef = keccak256(toUtf8Bytes(eventRefStr))
    const args = prizeIface.encodeDeploy([
      getAddress(String(cfg.organizer)),
      getAddress(String(cfg.funder)),
      row.tokenAddress === ZeroAddress ? ZeroAddress : getAddress(row.tokenAddress),
      BigInt(Number(cfg.refundAfter)),
      eventRef,
    ])
    return {
      chain: row.chain,
      chainId: meta.chainId,
      data: `${VAULT_ARTIFACTS.VirviPrizePool.bytecode}${args.slice(2)}`,
      value: '0x0',
      contractName: 'VirviPrizePool',
    }
  }

  // milestone_escrow
  const milestones = Array.isArray(cfg.milestones)
    ? (cfg.milestones as Array<{ amountWei: string }>).map((m) => BigInt(m.amountWei))
    : []
  const arbiter = cfg.arbiter ? getAddress(String(cfg.arbiter)) : ZeroAddress
  const args = escrowIface.encodeDeploy([
    getAddress(String(cfg.client)),
    getAddress(String(cfg.provider)),
    arbiter,
    row.tokenAddress === ZeroAddress ? ZeroAddress : getAddress(row.tokenAddress),
    milestones,
    BigInt(Number(cfg.safetyValveAfter || Math.floor(Date.now() / 1000) + 90 * 86400)),
  ])
  return {
    chain: row.chain,
    chainId: meta.chainId,
    data: `${VAULT_ARTIFACTS.VirviMilestoneEscrow.bytecode}${args.slice(2)}`,
    value: '0x0',
    contractName: 'VirviMilestoneEscrow',
  }
}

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
  deployTx: ReturnType<typeof buildDeployTxForVault> | null
  createdAt: string
}

async function formatVault(
  row: typeof creatorVaults.$inferSelect,
  viewerUserId: string | null,
  includeQr = false,
): Promise<CreatorVaultView> {
  const meta = SPLIT_CHAIN_META[row.chain]
  const isOwner = Boolean(viewerUserId && row.ownerId === viewerUserId)
  const qrCodeDataUrl =
    includeQr && row.contractAddress
      ? await QRCode.toDataURL(row.contractAddress, {
          width: 220,
          margin: 2,
          color: { dark: '#0f172a', light: '#ffffff' },
        })
      : null

  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    description: row.description,
    chain: row.chain,
    chainId: meta.chainId,
    chainLabel: meta.label,
    status: row.status,
    contractAddress: row.contractAddress,
    explorerAddressUrl: row.contractAddress ? explorerAddressUrl(row.chain, row.contractAddress) : null,
    deployTxHash: row.deployTxHash,
    explorerTxUrl: row.deployTxHash ? explorerTxUrl(row.chain, row.deployTxHash) : null,
    deployedAt: row.deployedAt ? row.deployedAt.toISOString() : null,
    tokenAddress: row.tokenAddress,
    tokenSymbol: row.tokenSymbol,
    tokenDecimals: row.tokenDecimals,
    config: row.config,
    linkedEventId: row.linkedEventId,
    shareToken: row.shareToken,
    isOwner,
    qrCodeDataUrl,
    deployTx: row.status === 'draft' && isOwner ? buildDeployTxForVault(row) : null,
    createdAt: row.createdAt.toISOString(),
  }
}

export async function createCreatorVault(
  ownerId: string,
  input: {
    kind?: unknown
    name?: unknown
    description?: unknown
    chain?: unknown
    token?: unknown
    config?: unknown
    linkedEventId?: unknown
  },
  isAdmin: boolean,
): Promise<CreatorVaultView> {
  const kind = input.kind
  if (kind !== 'vesting' && kind !== 'auto_swap' && kind !== 'prize_pool' && kind !== 'milestone_escrow') {
    throw new ContractsError(400, 'invalid_kind', 'Vault kind must be vesting, auto_swap, prize_pool, or milestone_escrow.')
  }
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (name.length < 2 || name.length > 120 || /[\x00-\x1f\x7f]/.test(name)) {
    throw new ContractsError(400, 'invalid_name', 'Give your contract a name (2 to 120 characters).')
  }
  const description = typeof input.description === 'string' ? input.description.trim().slice(0, 400) : ''
  const chain: SplitChain = input.chain === undefined ? 'polygon' : isSplitChain(input.chain)
    ? input.chain
    : (() => { throw new ContractsError(400, 'invalid_chain', 'Chain must be polygon, base, or base-sepolia.') })()
  if (SPLIT_CHAIN_META[chain].testnet && !isAdmin) {
    throw new ContractsError(403, 'admin_only_testnet', 'Testnet contracts are restricted to Virvi admins.')
  }

  const rawCfg = (input.config && typeof input.config === 'object' ? input.config : {}) as Record<string, unknown>
  const tokenSymOrAddr =
    typeof input.token === 'string' && input.token.trim()
      ? input.token.trim()
      : kind === 'auto_swap'
        ? 'USDC'
        : 'USDC'
  const tokenInfo = findChainToken(chain, tokenSymOrAddr)
  if (!tokenInfo) {
    throw new ContractsError(400, 'unsupported_token', `Unsupported token "${tokenSymOrAddr}" on ${SPLIT_CHAIN_META[chain].label}.`)
  }
  if (kind === 'auto_swap' && tokenInfo.isNative) {
    throw new ContractsError(400, 'invalid_target_token', 'Auto-Swap target token must be an ERC-20 token such as USDC.')
  }

  const tokenAddress = tokenInfo.isNative ? ZeroAddress : getAddress(tokenInfo.address)
  const participantSet = new Set<string>()
  let configObj: Record<string, unknown> = {}
  let linkedEventId: string | null = null
  let shareToken: string | null = null

  if (kind === 'vesting') {
    const payer = requireEthAddr(rawCfg.payer, 'Payer wallet')
    const beneficiary = requireEthAddr(rawCfg.beneficiary, 'Beneficiary wallet')
    const nowSec = Math.floor(Date.now() / 1000)
    const rawStart = parseFiniteNumber(rawCfg.startTime)
    if (rawCfg.startTime !== undefined && rawCfg.startTime !== null && rawCfg.startTime !== '' && (rawStart === null || rawStart <= 0 || rawStart > MAX_UNIX_SEC)) {
      throw new ContractsError(400, 'invalid_schedule', 'Enter a valid start timestamp.')
    }
    const startTime = rawStart !== null && rawStart > 0 ? Math.floor(rawStart) : nowSec
    const rawEnd = parseFiniteNumber(rawCfg.endTime)
    const durationDays = parseFiniteNumber(rawCfg.durationDays)
    let endTime: number
    if (rawCfg.endTime !== undefined && rawCfg.endTime !== null && rawCfg.endTime !== '') {
      if (rawEnd === null || Math.floor(rawEnd) <= startTime || rawEnd > MAX_UNIX_SEC) {
        throw new ContractsError(400, 'invalid_schedule', 'End time must be after start time and before year 2100.')
      }
      endTime = Math.floor(rawEnd)
    } else if (durationDays !== null && durationDays > 0 && durationDays <= 3650) {
      endTime = startTime + Math.floor(durationDays * 86400)
    } else {
      throw new ContractsError(400, 'invalid_schedule', 'Enter a valid vesting/retainer duration (1 to 3650 days).')
    }
    const rawCliff = parseFiniteNumber(rawCfg.cliffTime)
    const cliffDays = rawCfg.cliffDays === undefined || rawCfg.cliffDays === null || rawCfg.cliffDays === ''
      ? 0
      : parseFiniteNumber(rawCfg.cliffDays)
    let cliffTime: number
    if (rawCfg.cliffTime !== undefined && rawCfg.cliffTime !== null && rawCfg.cliffTime !== '') {
      if (rawCliff === null || rawCliff > MAX_UNIX_SEC) {
        throw new ContractsError(400, 'invalid_schedule', 'Enter a valid cliff timestamp.')
      }
      cliffTime = Math.floor(rawCliff)
    } else {
      if (cliffDays === null || cliffDays < 0 || cliffDays > 3650) {
        throw new ContractsError(400, 'invalid_schedule', 'Cliff days must be between 0 and 3650.')
      }
      cliffTime = startTime + Math.floor(cliffDays * 86400)
    }
    if (!Number.isSafeInteger(cliffTime) || cliffTime < startTime || cliffTime > endTime) {
      throw new ContractsError(400, 'invalid_schedule', 'Cliff must be between the start and end time.')
    }
    const cancelable = rawCfg.cancelable === true
    participantSet.add(payer.toLowerCase())
    participantSet.add(beneficiary.toLowerCase())
    configObj = {
      payer,
      beneficiary,
      beneficiaryLabel: typeof rawCfg.beneficiaryLabel === 'string' ? rawCfg.beneficiaryLabel.trim().slice(0, 120) : '',
      startTime,
      cliffTime,
      endTime,
      cancelable,
      targetAmountDisplay: typeof rawCfg.targetAmount === 'string' ? rawCfg.targetAmount.trim().slice(0, 40) : '',
    }
    shareToken = randomBytes(18).toString('base64url')
  } else if (kind === 'auto_swap') {
    const recipient = requireEthAddr(rawCfg.recipient, 'Destination wallet or Split address')
    const operator =
      typeof rawCfg.operator === 'string' && rawCfg.operator.trim()
        ? requireEthAddr(rawCfg.operator, 'Operator wallet')
        : recipient
    const infra = SWAP_INFRA_BY_CHAIN[chain]
    const fee =
      rawCfg.defaultPoolFee === undefined || rawCfg.defaultPoolFee === null || rawCfg.defaultPoolFee === ''
        ? 3000
        : parseFiniteNumber(rawCfg.defaultPoolFee)
    if (fee === null || ![100, 500, 3000, 10000].includes(fee)) {
      throw new ContractsError(400, 'invalid_fee_tier', 'Uniswap V3 fee tier must be 100, 500, 3000, or 10000.')
    }
    participantSet.add(recipient.toLowerCase())
    participantSet.add(operator.toLowerCase())
    configObj = {
      recipient,
      operator,
      recipientLabel: typeof rawCfg.recipientLabel === 'string' ? rawCfg.recipientLabel.trim().slice(0, 120) : '',
      swapRouter: infra.swapRouter,
      wrappedNative: infra.wrappedNative,
      defaultPoolFee: fee,
    }
    shareToken = randomBytes(18).toString('base64url')
  } else if (kind === 'prize_pool') {
    const organizer = requireEthAddr(rawCfg.organizer, 'Organizer wallet')
    const funder = rawCfg.funder ? requireEthAddr(rawCfg.funder, 'Funder wallet') : organizer
    const nowSec = Math.floor(Date.now() / 1000)
    const rawRefund = parseFiniteNumber(rawCfg.refundAfter)
    let refundAfter: number
    if (rawCfg.refundAfter !== undefined && rawCfg.refundAfter !== null && rawCfg.refundAfter !== '') {
      if (rawRefund === null || Math.floor(rawRefund) <= nowSec + 300 || rawRefund > MAX_UNIX_SEC) {
        throw new ContractsError(400, 'invalid_schedule', 'Refund unlock time must be at least 5 minutes in the future and before year 2100.')
      }
      refundAfter = Math.floor(rawRefund)
    } else {
      const rawLock = rawCfg.lockDays === undefined || rawCfg.lockDays === null || rawCfg.lockDays === ''
        ? 14
        : parseFiniteNumber(rawCfg.lockDays)
      if (rawLock === null || rawLock < 1 || rawLock > 365) {
        throw new ContractsError(400, 'invalid_schedule', 'Prize pool lock duration must be between 1 and 365 days.')
      }
      refundAfter = nowSec + Math.floor(rawLock) * 86400
    }
    const rawTiers = Array.isArray(rawCfg.prizeTiers) ? rawCfg.prizeTiers.slice(0, 20) : []
    const prizeTiers = rawTiers
      .filter((t): t is { label?: unknown; amount?: unknown } => Boolean(t && typeof t === 'object'))
      .map((t, i) => ({
        label: typeof t.label === 'string' && t.label.trim() ? t.label.trim().slice(0, 80) : `Place #${i + 1}`,
        amountDisplay: typeof t.amount === 'string' ? t.amount.trim().slice(0, 40) : '',
      }))
    if (input.linkedEventId !== undefined && input.linkedEventId !== null && input.linkedEventId !== '') {
      if (typeof input.linkedEventId !== 'string' || !isUuid(input.linkedEventId.trim())) {
        throw new ContractsError(400, 'invalid_event_id', 'Linked event ID must be a valid UUID.')
      }
      const candidateEventId = input.linkedEventId.trim()
      const [ev] = await db
        .select({ id: events.id, ownerId: events.ownerId })
        .from(events)
        .where(eq(events.id, candidateEventId))
        .limit(1)
      if (!ev) {
        throw new ContractsError(404, 'event_not_found', 'Linked event was not found.')
      }
      if (ev.ownerId !== ownerId && !isAdmin) {
        throw new ContractsError(403, 'event_not_owned', 'You can only attach a Prize Pool to an event you own.')
      }
      linkedEventId = ev.id
    }
    participantSet.add(organizer.toLowerCase())
    participantSet.add(funder.toLowerCase())
    configObj = {
      organizer,
      funder,
      refundAfter,
      eventId: linkedEventId ?? (typeof rawCfg.eventId === 'string' ? rawCfg.eventId.trim().slice(0, 80) : ''),
      eventTitle: typeof rawCfg.eventTitle === 'string' ? rawCfg.eventTitle.trim().slice(0, 120) : '',
      prizeTiers,
      targetTotalDisplay: typeof rawCfg.targetTotal === 'string' ? rawCfg.targetTotal.trim().slice(0, 40) : '',
    }
    // Always generate a public attendee verification link for Event Prize Pools
    shareToken = randomBytes(18).toString('base64url')
  } else {
    // milestone_escrow
    const client = requireEthAddr(rawCfg.client, 'Client wallet')
    const providerAddr = requireEthAddr(rawCfg.provider, 'Creator / Builder wallet')
    const arbiter =
      typeof rawCfg.arbiter === 'string' && rawCfg.arbiter.trim()
        ? requireEthAddr(rawCfg.arbiter, 'Arbiter wallet', true)
        : ZeroAddress
    if (
      client.toLowerCase() === providerAddr.toLowerCase() ||
      (arbiter !== ZeroAddress &&
        (arbiter.toLowerCase() === client.toLowerCase() || arbiter.toLowerCase() === providerAddr.toLowerCase()))
    ) {
      throw new ContractsError(
        400,
        'invalid_participants',
        'Client, creator/builder, and arbiter wallets must be distinct addresses.',
      )
    }
    const rawMilestones = Array.isArray(rawCfg.milestones) ? rawCfg.milestones : []
    if (rawMilestones.length < 1 || rawMilestones.length > 20) {
      throw new ContractsError(400, 'invalid_milestones', 'Provide between 1 and 20 milestones.')
    }
    let totalBudgetWei = 0n
    const milestones = rawMilestones.map((m, idx) => {
      const o = (m && typeof m === 'object' ? m : {}) as { title?: unknown; amount?: unknown }
      const title = typeof o.title === 'string' && o.title.trim() ? o.title.trim().slice(0, 120) : `Milestone #${idx + 1}`
      const parsed = parsePositiveTokenAmount(o.amount, tokenInfo.decimals, tokenInfo.symbol)
      totalBudgetWei += parsed.wei
      return {
        title,
        amountWei: parsed.wei.toString(),
        amountDisplay: parsed.display,
      }
    })
    participantSet.add(client.toLowerCase())
    participantSet.add(providerAddr.toLowerCase())
    if (arbiter !== ZeroAddress) participantSet.add(arbiter.toLowerCase())
    configObj = {
      client,
      clientLabel: typeof rawCfg.clientLabel === 'string' ? rawCfg.clientLabel.trim().slice(0, 120) : '',
      provider: providerAddr,
      providerLabel: typeof rawCfg.providerLabel === 'string' ? rawCfg.providerLabel.trim().slice(0, 120) : '',
      arbiter: arbiter === ZeroAddress ? null : arbiter,
      arbiterLabel: typeof rawCfg.arbiterLabel === 'string' ? rawCfg.arbiterLabel.trim().slice(0, 120) : '',
      milestones,
      totalBudgetWei: totalBudgetWei.toString(),
      totalBudgetDisplay: formatTokenUnits(totalBudgetWei, tokenInfo.decimals, tokenInfo.decimals),
      safetyValveAfter: Math.floor(Date.now() / 1000) + 90 * 86400,
    }
    shareToken = randomBytes(18).toString('base64url')
  }

  const [created] = await db
    .insert(creatorVaults)
    .values({
      ownerId,
      kind,
      name,
      description,
      chain,
      status: 'draft',
      tokenAddress,
      tokenSymbol: tokenInfo.symbol,
      tokenDecimals: tokenInfo.decimals,
      config: configObj,
      participantWallets: [...participantSet],
      linkedEventId,
      shareToken,
    })
    .returning()

  return formatVault(created, ownerId, true)
}

export async function confirmCreatorVaultDeploy(
  vaultId: string,
  ownerId: string,
  input: { contractAddress?: unknown; txHash?: unknown },
): Promise<CreatorVaultView> {
  if (!isUuid(vaultId) || !isUuid(ownerId)) {
    throw new ContractsError(404, 'vault_not_found', 'Contract vault not found.')
  }
  const [row] = await db
    .select()
    .from(creatorVaults)
    .where(and(eq(creatorVaults.id, vaultId), eq(creatorVaults.ownerId, ownerId)))
    .limit(1)
  if (!row) throw new ContractsError(404, 'vault_not_found', 'Contract vault not found.')
  if (row.status === 'deployed') {
    throw new ContractsError(409, 'already_deployed', 'This contract vault is already deployed and locked to its on-chain address.')
  }

  const contractAddress = requireEthAddr(input.contractAddress, 'Deployed contract address')
  const txHash = typeof input.txHash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(input.txHash.trim())
    ? input.txHash.trim()
    : null

  const [conflict] = await db
    .select({ id: creatorVaults.id })
    .from(creatorVaults)
    .where(
      and(
        eq(creatorVaults.chain, row.chain),
        eq(creatorVaults.status, 'deployed'),
        sql`lower(${creatorVaults.contractAddress}) = ${contractAddress.toLowerCase()}`,
      ),
    )
    .limit(1)
  if (conflict) {
    throw new ContractsError(409, 'contract_already_registered', 'That contract address is already registered to another deployed vault.')
  }

  const client = vaultChainClient()
  if (client.verifyDeployedVault) {
    const check = await client.verifyDeployedVault(row, contractAddress)
    if (!check.ok) {
      throw new ContractsError(
        409,
        'contract_verification_failed',
        check.reason ?? 'Deployed contract bytecode or immutable parameters could not be verified on-chain.',
      )
    }
  } else {
    const hasCode = await client.verifyContractCode(row.chain, contractAddress)
    if (!hasCode) {
      throw new ContractsError(
        409,
        'contract_not_found_onchain',
        'No deployed bytecode was found at that address yet. Wait a few seconds for confirmation and try again.',
      )
    }
  }

  const now = new Date()
  const updated = await db.transaction(async (tx) => {
    // Serialize registrations of the same (chain, contractAddress) so two drafts cannot both claim one on-chain vault
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`vault-deploy:${row.chain}:${contractAddress.toLowerCase()}`}))`)
    const [existingDeployed] = await tx
      .select({ id: creatorVaults.id })
      .from(creatorVaults)
      .where(
        and(
          eq(creatorVaults.chain, row.chain),
          eq(creatorVaults.status, 'deployed'),
          sql`lower(${creatorVaults.contractAddress}) = ${contractAddress.toLowerCase()}`,
        ),
      )
      .limit(1)
    if (existingDeployed) {
      throw new ContractsError(409, 'contract_already_registered', 'That contract address is already registered to another deployed vault.')
    }
    const [u] = await tx
      .update(creatorVaults)
      .set({
        status: 'deployed',
        contractAddress,
        deployTxHash: txHash,
        deployedAt: now,
        updatedAt: now,
      })
      .where(and(eq(creatorVaults.id, row.id), eq(creatorVaults.ownerId, ownerId), eq(creatorVaults.status, 'draft')))
      .returning()
    if (!u) {
      throw new ContractsError(409, 'already_deployed', 'This contract vault is already deployed.')
    }
    return u
  })

  return formatVault(updated, ownerId, true)
}

export async function listCreatorVaultsForUser(userId: string): Promise<{
  created: CreatorVaultView[]
  participating: CreatorVaultView[]
}> {
  if (!isUuid(userId)) return { created: [], participating: [] }
  const knownWallets = await getUserKnownWalletsLower(userId)

  const [createdRows, participatingRows] = await Promise.all([
    db
      .select()
      .from(creatorVaults)
      .where(eq(creatorVaults.ownerId, userId))
      .orderBy(desc(creatorVaults.createdAt)),
    knownWallets.length > 0
      ? db
          .select()
          .from(creatorVaults)
          .where(
            and(
              ne(creatorVaults.ownerId, userId),
              eq(creatorVaults.status, 'deployed'),
              sql`${creatorVaults.participantWallets} ?| array[${sql.join(knownWallets.map((w) => sql`${w}`), sql`, `)}]::text[]`,
            ),
          )
          .orderBy(desc(creatorVaults.createdAt))
      : Promise.resolve([]),
  ])

  return {
    created: await Promise.all(createdRows.map((r) => formatVault(r, userId, false))),
    participating: await Promise.all(participatingRows.map((r) => formatVault(r, userId, false))),
  }
}

export async function getCreatorVaultForUser(vaultId: string, userId: string): Promise<CreatorVaultView> {
  if (!isUuid(vaultId) || !isUuid(userId)) {
    throw new ContractsError(404, 'vault_not_found', 'Contract vault not found.')
  }
  const [row] = await db.select().from(creatorVaults).where(eq(creatorVaults.id, vaultId)).limit(1)
  if (!row) throw new ContractsError(404, 'vault_not_found', 'Contract vault not found.')

  const knownWallets = new Set(await getUserKnownWalletsLower(userId))
  const isOwner = row.ownerId === userId
  const isParticipant =
    row.status === 'deployed' &&
    Array.isArray(row.participantWallets) &&
    row.participantWallets.some((w) => knownWallets.has(w.toLowerCase()))
  if (!isOwner && !isParticipant) {
    throw new ContractsError(404, 'vault_not_found', 'Contract vault not found.')
  }
  return formatVault(row, userId, true)
}

export async function getCreatorVaultChainStateForUser(vaultId: string, userId: string): Promise<VaultOnChainState> {
  const view = await getCreatorVaultForUser(vaultId, userId)
  if (view.status !== 'deployed' || !view.contractAddress) {
    throw new ContractsError(409, 'not_deployed', 'This contract is not deployed on-chain yet.')
  }
  const [row] = await db.select().from(creatorVaults).where(eq(creatorVaults.id, vaultId)).limit(1)
  return vaultChainClient().readVaultState(row!)
}

export async function deleteDraftCreatorVault(vaultId: string, ownerId: string): Promise<void> {
  if (!isUuid(vaultId) || !isUuid(ownerId)) {
    throw new ContractsError(404, 'vault_not_found', 'Contract vault not found.')
  }
  const deleted = await db
    .delete(creatorVaults)
    .where(and(eq(creatorVaults.id, vaultId), eq(creatorVaults.ownerId, ownerId), eq(creatorVaults.status, 'draft')))
    .returning({ id: creatorVaults.id })
  if (deleted.length === 0) {
    const [row] = await db
      .select({ status: creatorVaults.status })
      .from(creatorVaults)
      .where(and(eq(creatorVaults.id, vaultId), eq(creatorVaults.ownerId, ownerId)))
      .limit(1)
    if (!row) throw new ContractsError(404, 'vault_not_found', 'Contract vault not found.')
    throw new ContractsError(409, 'cannot_delete_deployed', 'Deployed on-chain contracts cannot be deleted.')
  }
}

/** Encodes action calldata (fund, awardWinners, swapAndForward, resolveDispute) cleanly on the server. */
export async function encodeVaultActionForUser(
  vaultId: string,
  userId: string,
  body: Record<string, unknown>,
): Promise<{
  to: string
  chain: SplitChain
  chainId: number
  data: string
  value: string
  approveTx?: { to: string; data: string; value: string }
}> {
  const view = await getCreatorVaultForUser(vaultId, userId)
  if (view.status !== 'deployed' || !view.contractAddress) {
    throw new ContractsError(409, 'not_deployed', 'Contract must be deployed first.')
  }
  const action = String(body.action || '')

  if (action === 'fund') {
    const parsed = parsePositiveTokenAmount(body.amount, view.tokenDecimals, view.tokenSymbol)
    const iface =
      view.kind === 'vesting'
        ? streamIface
        : view.kind === 'prize_pool'
          ? prizeIface
          : view.kind === 'milestone_escrow'
            ? escrowIface
            : (() => { throw new ContractsError(400, 'unsupported_action', 'This contract does not use fund().') })()
    const isNative = view.tokenAddress === ZeroAddress
    return {
      to: view.contractAddress,
      chain: view.chain,
      chainId: view.chainId,
      data: iface.encodeFunctionData('fund', [parsed.wei]),
      value: isNative ? `0x${parsed.wei.toString(16)}` : '0x0',
      ...(isNative
        ? {}
        : {
            approveTx: {
              to: view.tokenAddress,
              data: erc20ApproveIface.encodeFunctionData('approve', [view.contractAddress, parsed.wei]),
              value: '0x0',
            },
          }),
    }
  }

  if (action === 'awardWinners' && view.kind === 'prize_pool') {
    const rawWinners = Array.isArray(body.winners) ? body.winners : []
    if (rawWinners.length < 1 || rawWinners.length > 50) {
      throw new ContractsError(400, 'invalid_winners', 'Provide between 1 and 50 winner entries.')
    }
    const addrs: string[] = []
    const amts: bigint[] = []
    for (let i = 0; i < rawWinners.length; i++) {
      const w = rawWinners[i] as { address?: unknown; amount?: unknown }
      addrs.push(requireEthAddr(w?.address, `Winner #${i + 1}`))
      amts.push(parsePositiveTokenAmount(w?.amount, view.tokenDecimals, view.tokenSymbol).wei)
    }
    return {
      to: view.contractAddress,
      chain: view.chain,
      chainId: view.chainId,
      data: prizeIface.encodeFunctionData('awardWinners', [addrs, amts]),
      value: '0x0',
    }
  }

  if (action === 'swapAndForward' && view.kind === 'auto_swap') {
    const inputToken =
      body.inputToken === ZeroAddress || body.inputToken === 'native'
        ? ZeroAddress
        : requireEthAddr(body.inputToken, 'Input token')
    const rawPoolFee = body.poolFee === undefined || body.poolFee === null || body.poolFee === ''
      ? 0
      : parseFiniteNumber(body.poolFee)
    if (rawPoolFee === null || ![0, 100, 500, 3000, 10000].includes(rawPoolFee)) {
      throw new ContractsError(400, 'invalid_fee_tier', 'Pool fee tier must be 0 (default), 100, 500, 3000, or 10000.')
    }
    const minOut = parsePositiveTokenAmount(body.minAmountOut, view.tokenDecimals, view.tokenSymbol).wei
    return {
      to: view.contractAddress,
      chain: view.chain,
      chainId: view.chainId,
      data: swapIface.encodeFunctionData('swapAndForward', [inputToken, rawPoolFee, minOut]),
      value: '0x0',
    }
  }

  if (action === 'resolveDispute' && view.kind === 'milestone_escrow') {
    const parseOptionalAmount = (raw: unknown): bigint => {
      if (raw === undefined || raw === null) return 0n
      if (typeof raw === 'string' && (raw.trim() === '' || /^0(?:\.0+)?$/.test(raw.trim()))) return 0n
      if (typeof raw === 'number' && raw === 0) return 0n
      return parsePositiveTokenAmount(raw, view.tokenDecimals, view.tokenSymbol).wei
    }
    const provAmt = parseOptionalAmount(body.providerAmount)
    const cliAmt = parseOptionalAmount(body.clientAmount)
    if (provAmt === 0n && cliAmt === 0n) {
      throw new ContractsError(400, 'invalid_resolution_amounts', 'At least one of providerAmount or clientAmount must be greater than 0.')
    }
    return {
      to: view.contractAddress,
      chain: view.chain,
      chainId: view.chainId,
      data: escrowIface.encodeFunctionData('resolveDispute', [provAmt, cliAmt]),
      value: '0x0',
    }
  }

  throw new ContractsError(400, 'unsupported_action', `Unsupported action "${action}" for ${view.kind}.`)
}

/** Public (unauthenticated) verification read for Event Prize Pools and shared vaults (/contracts/vault?t=<token>). */
export async function getPublicCreatorVault(token: string): Promise<{
  vault: CreatorVaultView
  chainState: VaultOnChainState | null
}> {
  const clean = token.trim()
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(clean)) {
    throw new ContractsError(404, 'vault_not_found', 'Verification link is invalid or unavailable.')
  }
  const [row] = await db.select().from(creatorVaults).where(eq(creatorVaults.shareToken, clean)).limit(1)
  if (!row || row.status !== 'deployed') {
    throw new ContractsError(404, 'vault_not_found', 'Verification link is invalid or unavailable.')
  }

  const vault = await formatVault(row, null, true)
  const chainState = row.status === 'deployed' && row.contractAddress ? await vaultChainClient().readVaultState(row) : null
  return { vault, chainState }
}

/** Lists deployed verifiable Prize Pools linked to a specific Virvi event (publicly readable on /events & /whats-on). */
export async function listPublicPrizePoolsForEvent(eventId: string): Promise<
  Array<{ vault: CreatorVaultView; chainState: VaultOnChainState | null }>
> {
  if (!isUuid(eventId.trim())) return []
  const rows = await db
    .select()
    .from(creatorVaults)
    .where(and(eq(creatorVaults.linkedEventId, eventId.trim()), eq(creatorVaults.kind, 'prize_pool'), eq(creatorVaults.status, 'deployed')))
    .orderBy(desc(creatorVaults.deployedAt))

  return Promise.all(
    rows.map(async (row) => ({
      vault: await formatVault(row, null, false),
      chainState: row.contractAddress ? await vaultChainClient().readVaultState(row) : null,
    })),
  )
}
