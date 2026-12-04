import { AbiCoder, ZeroAddress, getAddress, keccak256 } from 'ethers'
import { pushSplitFactoryInterface, pushSplitWalletInterface } from './chains.js'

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

/** Encodes PushSplitFactoryV2.2.createSplitDeterministic with owner = ZeroAddress (immutable forever). */
export function encodeCreateImmutablePushSplit(
  split: SplitV2Tuple,
  creatorAddress: string,
  salt: string,
): string {
  return pushSplitFactoryInterface.encodeFunctionData('createSplitDeterministic', [
    [split.recipients, split.allocations, split.totalAllocation, split.distributionIncentive],
    ZeroAddress,
    getAddress(creatorAddress),
    salt,
  ])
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

/** Formats a raw uint256 balance into a human-readable decimal string without precision loss. */
export function formatTokenUnits(raw: bigint, decimals: number, maxFraction = 6): string {
  if (raw === 0n) return '0'
  const neg = raw < 0n
  const abs = neg ? -raw : raw
  const base = 10n ** BigInt(decimals)
  const whole = abs / base
  const rem = abs % base
  if (rem === 0n) return `${neg ? '-' : ''}${whole.toString()}`
  const fracStr = rem.toString().padStart(decimals, '0').slice(0, maxFraction).replace(/0+$/, '')
  return fracStr ? `${neg ? '-' : ''}${whole.toString()}.${fracStr}` : `${neg ? '-' : ''}${whole.toString()}`
}
