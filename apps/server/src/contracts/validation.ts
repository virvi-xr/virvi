import { AbiCoder, ZeroAddress, getAddress, keccak256, parseUnits } from 'ethers'
import {
  SPLIT_CHAIN_META,
  findChainToken,
  pushSplitFactoryInterface,
  pushSplitWalletInterface,
  waterfallFactoryInterface,
  waterfallModuleInterface,
  waterfallTokenAddressFor,
  type SplitChain,
} from './chains.js'

/**
 * Pure validation, allocation math & 0xSplits v2.2 ABI encoding (LIV-164).
 *
 * Percentages are stored as integer basis points (1..10_000 = 0.01%..100.00%).
 * Multiplying each bps by 100 yields exact SplitV2Lib allocations summing to
 * PERCENTAGE_SCALE = 1_000_000 (1e6) with zero floating-point drift.
 */

export const MIN_SPLIT_RECIPIENTS = 2
export const MAX_SPLIT_RECIPIENTS = 50
export const TOTAL_PERCENT_BPS = 10_000
export const SPLIT_V2_PERCENTAGE_SCALE = 1_000_000n
export const BPS_TO_ALLOCATION_MULTIPLIER = 100n

export class ContractsError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'ContractsError'
  }
}

export interface NormalizedSplitRecipient {
  position: number
  address: string
  addressLower: string
  inputLabel: string
  resolvedSource: 'address' | 'dcl' | 'ens'
  percentBps: number
}

export interface SplitV2Tuple {
  recipients: string[]
  allocations: bigint[]
  totalAllocation: bigint
  distributionIncentive: number
}

/**
 * Parses a percentage input (number or string like "33.33" or 50) into exact integer basis points (1..9999).
 * Rejects more than 2 decimal places, <= 0, or >= 100.
 */
export function parsePercentToBps(raw: unknown): number {
  if (typeof raw !== 'number' && typeof raw !== 'string') {
    throw new ContractsError(400, 'invalid_percent', 'Each recipient share must be a percentage between 0.01% and 99.99%.')
  }
  const str = (typeof raw === 'number' ? raw.toFixed(4).replace(/\.?0+$/, '') : raw.trim().replace(/%$/, '').trim())
  if (!/^\d+(?:\.\d{1,2})?$/.test(str)) {
    throw new ContractsError(400, 'invalid_percent', `Invalid percentage "${String(raw)}". Use up to two decimal places (e.g. 33.33).`)
  }
  const [wholePart, fracPart = ''] = str.split('.')
  const whole = Number.parseInt(wholePart, 10)
  const frac = Number.parseInt(fracPart.padEnd(2, '0'), 10)
  const bps = whole * 100 + frac
  if (!Number.isSafeInteger(bps) || bps < 1 || bps >= TOTAL_PERCENT_BPS) {
    throw new ContractsError(400, 'invalid_percent', 'Each recipient share must be between 0.01% and 99.99%.')
  }
  return bps
}

export function formatBpsAsPercent(bps: number): string {
  return (bps / 100).toFixed(2)
}

export interface RawRecipientInput {
  address: unknown
  percent?: unknown
  percentBps?: unknown
  inputLabel?: unknown
  resolvedSource?: unknown
}

/**
 * Validates and normalizes 2..50 recipients whose percentages sum to exactly 100.00% (10_000 bps).
 */
export function validateSplitRecipients(inputs: unknown): NormalizedSplitRecipient[] {
  if (!Array.isArray(inputs)) {
    throw new ContractsError(400, 'invalid_recipients', 'Provide a list of 2 to 50 recipients.')
  }
  if (inputs.length < MIN_SPLIT_RECIPIENTS || inputs.length > MAX_SPLIT_RECIPIENTS) {
    throw new ContractsError(
      400,
      'invalid_recipient_count',
      `A split must have between ${MIN_SPLIT_RECIPIENTS} and ${MAX_SPLIT_RECIPIENTS} recipients.`,
    )
  }

  const seen = new Set<string>()
  const normalized: NormalizedSplitRecipient[] = []
  let totalBps = 0

  for (let i = 0; i < inputs.length; i++) {
    const item = inputs[i] as RawRecipientInput | null
    if (!item || typeof item !== 'object') {
      throw new ContractsError(400, 'invalid_recipients', `Recipient #${i + 1} is invalid.`)
    }
    if (typeof item.address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(item.address.trim())) {
      throw new ContractsError(
        400,
        'invalid_address',
        `Recipient #${i + 1} must be resolved to a valid 0x wallet address before deploying.`,
      )
    }
    let checksummed: string
    try {
      checksummed = getAddress(item.address.trim())
    } catch {
      throw new ContractsError(400, 'invalid_address', `Recipient #${i + 1} has an invalid wallet address.`)
    }
    if (checksummed === ZeroAddress) {
      throw new ContractsError(400, 'zero_address', `Recipient #${i + 1} cannot be the zero address.`)
    }
    const lower = checksummed.toLowerCase()
    if (seen.has(lower)) {
      throw new ContractsError(400, 'duplicate_recipient', `Wallet ${checksummed} is listed more than once. Combine their shares into one entry.`)
    }
    seen.add(lower)

    let percentBps: number
    if (typeof item.percentBps === 'number' && Number.isInteger(item.percentBps)) {
      if (item.percentBps < 1 || item.percentBps >= TOTAL_PERCENT_BPS) {
        throw new ContractsError(400, 'invalid_percent', `Recipient #${i + 1} share must be between 0.01% and 99.99%.`)
      }
      percentBps = item.percentBps
    } else {
      percentBps = parsePercentToBps(item.percent)
    }
    totalBps += percentBps

    const rawSource = item.resolvedSource
    const resolvedSource: 'address' | 'dcl' | 'ens' =
      rawSource === 'dcl' || rawSource === 'ens' ? rawSource : 'address'
    const inputLabel = typeof item.inputLabel === 'string' ? item.inputLabel.trim().slice(0, 120) : ''

    normalized.push({
      position: i,
      address: checksummed,
      addressLower: lower,
      inputLabel,
      resolvedSource,
      percentBps,
    })
  }

  if (totalBps !== TOTAL_PERCENT_BPS) {
    throw new ContractsError(
      400,
      'percent_sum_mismatch',
      `Recipient shares must add up to exactly 100.00% (currently ${formatBpsAsPercent(totalBps)}%).`,
      { totalBps },
    )
  }

  return normalized
}

/** Builds the canonical 0xSplits v2.2 Split struct from normalized recipients. */
export function buildSplitV2Params(
  recipients: readonly Pick<NormalizedSplitRecipient, 'address' | 'percentBps'>[],
  distributionIncentive = 0,
): SplitV2Tuple {
  return {
    recipients: recipients.map((r) => getAddress(r.address)),
    allocations: recipients.map((r) => BigInt(r.percentBps) * BPS_TO_ALLOCATION_MULTIPLIER),
    totalAllocation: SPLIT_V2_PERCENTAGE_SCALE,
    distributionIncentive,
  }
}

/** Computes keccak256(abi.encode(splitParams)) matching SplitV2Lib.getHash on-chain. */
export function computeSplitHash(split: SplitV2Tuple): string {
  const encoded = AbiCoder.defaultAbiCoder().encode(
    ['tuple(address[] recipients, uint256[] allocations, uint256 totalAllocation, uint16 distributionIncentive)'],
    [[split.recipients, split.allocations, split.totalAllocation, split.distributionIncentive]],
  )
  return keccak256(encoded)
}

/** Encodes PushSplitFactoryV2.2.createSplitDeterministic with a specified owner (ZeroAddress = immutable forever, non-zero = mutable controller / Safe). */
export function encodeCreatePushSplit(
  split: SplitV2Tuple,
  ownerAddress: string,
  creatorAddress: string,
  salt: string,
): string {
  const owner = ownerAddress === ZeroAddress ? ZeroAddress : getAddress(ownerAddress)
  return pushSplitFactoryInterface.encodeFunctionData('createSplitDeterministic', [
    [split.recipients, split.allocations, split.totalAllocation, split.distributionIncentive],
    owner,
    getAddress(creatorAddress),
    salt,
  ])
}

/** Encodes PushSplitFactoryV2.2.createSplitDeterministic with owner = ZeroAddress (immutable forever). */
export function encodeCreateImmutablePushSplit(
  split: SplitV2Tuple,
  creatorAddress: string,
  salt: string,
): string {
  return encodeCreatePushSplit(split, ZeroAddress, creatorAddress, salt)
}

/** Encodes PushSplit.distribute(split, token, distributor) for browser wallet or server payout calls. */
export function encodePushDistribute(
  split: SplitV2Tuple,
  tokenAddress: string,
  distributorAddress: string,
): string {
  return pushSplitWalletInterface.encodeFunctionData('distribute', [
    [split.recipients, split.allocations, split.totalAllocation, split.distributionIncentive],
    getAddress(tokenAddress),
    getAddress(distributorAddress),
  ])
}

/** Encodes PushSplit.updateSplit(newSplit) for the controller wallet / Safe multisig on a Mutable Studio Split. */
export function encodeUpdateSplit(split: SplitV2Tuple): string {
  return pushSplitWalletInterface.encodeFunctionData('updateSplit', [
    [split.recipients, split.allocations, split.totalAllocation, split.distributionIncentive],
  ])
}

export interface NormalizedControllerConfig {
  address: string
  addressLower: string
  inputLabel: string
  resolvedSource: 'address' | 'dcl' | 'ens'
}

/** Validates the controller wallet / Safe multisig address for a Mutable Studio Split. */
export function validateControllerConfig(raw: unknown): NormalizedControllerConfig {
  if (!raw || typeof raw !== 'object') {
    throw new ContractsError(
      400,
      'invalid_controller',
      'Provide a controller wallet or Safe multisig address for a mutable studio split.',
    )
  }
  const input = raw as { address?: unknown; inputLabel?: unknown; resolvedSource?: unknown }
  if (typeof input.address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(input.address.trim())) {
    throw new ContractsError(
      400,
      'invalid_controller_address',
      'Controller must be resolved to a valid 0x wallet or Safe multisig address before deploying.',
    )
  }
  let address: string
  try {
    address = getAddress(input.address.trim())
  } catch {
    throw new ContractsError(400, 'invalid_controller_address', 'Controller has an invalid wallet address.')
  }
  if (address === ZeroAddress) {
    throw new ContractsError(
      400,
      'zero_address',
      'Controller address cannot be the zero address — choose Immutable instead.',
    )
  }
  const rawSource = input.resolvedSource
  const resolvedSource: 'address' | 'dcl' | 'ens' =
    rawSource === 'dcl' || rawSource === 'ens' ? rawSource : 'address'
  const inputLabel = typeof input.inputLabel === 'string' ? input.inputLabel.trim().slice(0, 120) : ''
  return {
    address,
    addressLower: address.toLowerCase(),
    inputLabel,
    resolvedSource,
  }
}

/** Formats a raw uint256 balance into a human-readable decimal string without precision loss. */
export function formatTokenUnits(raw: bigint, decimals: number, maxFraction = 6): string {
  const safeDecimals = Number.isInteger(decimals) && decimals >= 0 && decimals <= 36 ? decimals : 18
  const safeMaxFrac = Number.isInteger(maxFraction) && maxFraction >= 0 && maxFraction <= safeDecimals ? maxFraction : Math.min(6, safeDecimals)
  if (raw === 0n) return '0'
  const neg = raw < 0n
  const abs = neg ? -raw : raw
  const base = 10n ** BigInt(safeDecimals)
  const whole = abs / base
  const rem = abs % base
  if (rem === 0n || safeMaxFrac === 0) return `${neg ? '-' : ''}${whole.toString()}`
  const fracStr = rem.toString().padStart(safeDecimals, '0').slice(0, safeMaxFrac).replace(/0+$/, '')
  return fracStr ? `${neg ? '-' : ''}${whole.toString()}.${fracStr}` : `${neg ? '-' : ''}${whole.toString()}`
}

// ── Pay-Back-Then-Split Waterfall Validation & Encoding (LIV-169) ────────────

const MAX_TOKEN_AMOUNT_WEI = 10n ** 30n

export const MAX_WATERFALL_TRANCHES = 10

export interface RawWaterfallTrancheInput {
  recipient?: unknown
  address?: unknown
  inputLabel?: unknown
  resolvedSource?: unknown
  amount?: unknown
}

export interface RawWaterfallInput {
  paybackRecipient?: unknown
  paybackInputLabel?: unknown
  paybackResolvedSource?: unknown
  paybackToken: unknown
  paybackAmount?: unknown
  /** Optional multi-tranche list (1..10 sequential payback tranches before residual split). */
  tranches?: unknown
}

export interface NormalizedWaterfallTranche {
  position: number
  address: string
  addressLower: string
  inputLabel: string
  resolvedSource: 'address' | 'dcl' | 'ens'
  amountWei: bigint
  amountDisplay: string
  cumulativeThresholdWei: bigint
  cumulativeThresholdDisplay: string
}

export interface NormalizedWaterfallConfig {
  /** First tranche recipient (kept for backward compatibility with single-tranche views). */
  paybackRecipient: string
  paybackRecipientLower: string
  paybackInputLabel: string
  paybackResolvedSource: 'address' | 'dcl' | 'ens'
  /** ZeroAddress for native POL/ETH (WaterfallModule convention), or checksummed ERC-20 address. */
  paybackTokenAddress: string
  paybackTokenSymbol: string
  paybackTokenDecimals: number
  /** Sum of all tranche amounts (final cumulative threshold before residual split). */
  paybackAmountWei: bigint
  paybackAmountDisplay: string
  /** Ordered 1..10 payback tranches with strictly increasing cumulative thresholds. */
  tranches: NormalizedWaterfallTranche[]
}

/**
 * Parses a positive decimal token amount into exact integer base units (wei) without float precision loss.
 */
export function parsePositiveTokenAmount(
  rawAmount: unknown,
  decimals: number,
  symbol: string,
): { wei: bigint; display: string } {
  if (typeof rawAmount !== 'string' && typeof rawAmount !== 'number') {
    throw new ContractsError(400, 'invalid_payback_amount', `Enter a positive pay-back amount in ${symbol}.`)
  }
  const str = (typeof rawAmount === 'number'
    ? (Number.isFinite(rawAmount) ? rawAmount.toString() : '')
    : rawAmount.trim().replace(/,/g, '')
  ).trim()

  if (!/^\d+(?:\.\d+)?$/.test(str)) {
    throw new ContractsError(
      400,
      'invalid_payback_amount',
      `Invalid pay-back amount "${String(rawAmount)}". Enter a positive number (e.g. 500 or 1250.5).`,
    )
  }

  const [, frac = ''] = str.split('.')
  if (frac.length > decimals) {
    throw new ContractsError(
      400,
      'invalid_payback_amount',
      `${symbol} supports at most ${decimals} decimal places.`,
    )
  }

  let wei: bigint
  try {
    wei = parseUnits(str, decimals)
  } catch {
    throw new ContractsError(400, 'invalid_payback_amount', `Could not parse pay-back amount "${str}" for ${symbol}.`)
  }

  if (wei <= 0n) {
    throw new ContractsError(400, 'invalid_payback_amount', `Pay-back amount must be greater than 0 ${symbol}.`)
  }
  if (wei > MAX_TOKEN_AMOUNT_WEI) {
    throw new ContractsError(400, 'invalid_payback_amount', `Pay-back amount is too large.`)
  }

  return { wei, display: formatTokenUnits(wei, decimals, decimals) }
}

/**
 * Validates the pay-back-first tranche(s) of a Waterfall contract (LIV-169 + Multi-Tranche Waterfalls).
 * Supports both legacy single-tranche input ({ paybackRecipient, paybackAmount }) and multi-tranche
 * arrays ({ tranches: [{ recipient, amount }, ...] }, 1..10 sequential tranches before the residual split).
 */
export function validateWaterfallConfig(chain: SplitChain, raw: unknown): NormalizedWaterfallConfig {
  if (!raw || typeof raw !== 'object') {
    throw new ContractsError(400, 'invalid_waterfall', 'Provide pay-back recipient, token, and amount for a waterfall contract.')
  }
  const input = raw as RawWaterfallInput

  if (typeof input.paybackToken !== 'string' || !input.paybackToken.trim()) {
    throw new ContractsError(400, 'invalid_payback_token', 'Select the token for the pay-back amount.')
  }
  const tokenInfo = findChainToken(chain, input.paybackToken)
  if (!tokenInfo) {
    const supported = SPLIT_CHAIN_META[chain].tokens.map((t) => t.symbol).join(', ')
    throw new ContractsError(
      400,
      'unsupported_payback_token',
      `Unsupported pay-back token "${input.paybackToken}" on ${SPLIT_CHAIN_META[chain].label}. Supported: ${supported}.`,
    )
  }

  let rawTranches: RawWaterfallTrancheInput[]
  if (Array.isArray(input.tranches) && input.tranches.length > 0) {
    if (input.tranches.length > MAX_WATERFALL_TRANCHES) {
      throw new ContractsError(
        400,
        'too_many_tranches',
        `A waterfall contract supports at most ${MAX_WATERFALL_TRANCHES} sequential payback tranches.`,
      )
    }
    rawTranches = input.tranches as RawWaterfallTrancheInput[]
  } else {
    rawTranches = [
      {
        recipient: input.paybackRecipient,
        inputLabel: input.paybackInputLabel,
        resolvedSource: input.paybackResolvedSource,
        amount: input.paybackAmount,
      },
    ]
  }

  const tranches: NormalizedWaterfallTranche[] = []
  let runningTotalWei = 0n

  for (let i = 0; i < rawTranches.length; i++) {
    const t = rawTranches[i]
    const rawAddr = typeof t?.recipient === 'string' ? t.recipient : typeof t?.address === 'string' ? t.address : ''
    if (!/^0x[0-9a-fA-F]{40}$/.test(rawAddr.trim())) {
      throw new ContractsError(
        400,
        'invalid_payback_recipient',
        rawTranches.length === 1
          ? 'Pay-back recipient must be resolved to a valid 0x wallet address before deploying.'
          : `Tranche #${i + 1} recipient must be resolved to a valid 0x wallet address before deploying.`,
      )
    }
    let checksummed: string
    try {
      checksummed = getAddress(rawAddr.trim())
    } catch {
      throw new ContractsError(400, 'invalid_payback_recipient', `Tranche #${i + 1} has an invalid wallet address.`)
    }
    if (checksummed === ZeroAddress) {
      throw new ContractsError(400, 'zero_address', 'Pay-back recipient cannot be the zero address.')
    }

    const parsedAmount = parsePositiveTokenAmount(t?.amount, tokenInfo.decimals, tokenInfo.symbol)
    runningTotalWei += parsedAmount.wei
    if (runningTotalWei > MAX_TOKEN_AMOUNT_WEI) {
      throw new ContractsError(400, 'invalid_payback_amount', 'Total waterfall payback amount is too large.')
    }

    const rawSource = t?.resolvedSource
    const resolvedSource: 'address' | 'dcl' | 'ens' =
      rawSource === 'dcl' || rawSource === 'ens' ? rawSource : 'address'
    const inputLabel = typeof t?.inputLabel === 'string' ? t.inputLabel.trim().slice(0, 120) : ''

    tranches.push({
      position: i,
      address: checksummed,
      addressLower: checksummed.toLowerCase(),
      inputLabel,
      resolvedSource,
      amountWei: parsedAmount.wei,
      amountDisplay: parsedAmount.display,
      cumulativeThresholdWei: runningTotalWei,
      cumulativeThresholdDisplay: formatTokenUnits(runningTotalWei, tokenInfo.decimals, tokenInfo.decimals),
    })
  }

  const first = tranches[0]
  return {
    paybackRecipient: first.address,
    paybackRecipientLower: first.addressLower,
    paybackInputLabel: first.inputLabel,
    paybackResolvedSource: first.resolvedSource,
    paybackTokenAddress: waterfallTokenAddressFor(tokenInfo),
    paybackTokenSymbol: tokenInfo.symbol,
    paybackTokenDecimals: tokenInfo.decimals,
    paybackAmountWei: runningTotalWei,
    paybackAmountDisplay: formatTokenUnits(runningTotalWei, tokenInfo.decimals, tokenInfo.decimals),
    tranches,
  }
}

/**
 * Encodes WaterfallModuleFactory.createWaterfallModule(token, nonWaterfallRecipient, [...trancheRecipients, splitAddress], [...cumulativeThresholds]).
 * Supports 1..10 sequential payback tranches with strictly increasing cumulative thresholds.
 */
export function encodeCreateWaterfallModule(params: {
  tokenAddress: string
  splitAddress: string
  paybackRecipient?: string
  thresholdWei?: bigint
  tranches?: ReadonlyArray<{ recipient: string; cumulativeThresholdWei: bigint }>
}): string {
  const split = getAddress(params.splitAddress)
  const token = params.tokenAddress === ZeroAddress ? ZeroAddress : getAddress(params.tokenAddress)
  const effectiveTranches =
    params.tranches && params.tranches.length > 0
      ? params.tranches
      : params.paybackRecipient && params.thresholdWei !== undefined
        ? [{ recipient: params.paybackRecipient, cumulativeThresholdWei: params.thresholdWei }]
        : (() => {
            throw new ContractsError(400, 'invalid_waterfall', 'Waterfall requires at least one payback tranche.')
          })()

  const recipients = [...effectiveTranches.map((t) => getAddress(t.recipient)), split]
  const thresholds = effectiveTranches.map((t) => t.cumulativeThresholdWei)

  return waterfallFactoryInterface.encodeFunctionData('createWaterfallModule', [
    token,
    split, // nonWaterfallRecipient: non-payback tokens always route to the downstream split
    recipients,
    thresholds,
  ])
}

/** Encodes permissionless WaterfallModule.waterfallFunds() — anyone can trigger distribution. */
export function encodeWaterfallFunds(): string {
  return waterfallModuleInterface.encodeFunctionData('waterfallFunds', [])
}

/** Encodes WaterfallModule.recoverNonWaterfallFunds(nonWaterfallToken, splitAddress) — forwards other tokens straight to the split. */
export function encodeRecoverNonWaterfallFunds(nonWaterfallTokenAddress: string, splitAddress: string): string {
  const tok = nonWaterfallTokenAddress === ZeroAddress ? ZeroAddress : getAddress(nonWaterfallTokenAddress)
  return waterfallModuleInterface.encodeFunctionData('recoverNonWaterfallFunds', [tok, getAddress(splitAddress)])
}
