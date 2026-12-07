import { and, asc, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import {
  identities,
  identityBindings,
  splitContractRecipients,
  splitContractShares,
  splitContracts,
  userAuthMethods,
} from '../db/schema.js'
import { withLock } from '../errors/jobs.js'
import { notify } from '../notifications/notifications.js'
import { contractsChainClient } from './chain-client.js'
import { SPLIT_CHAIN_META, explorerTxUrl, type SplitChain } from './chains.js'
import {
  buildSplitV2Params,
  encodePushDistribute,
  encodeRecoverNonWaterfallFunds,
  encodeWaterfallFunds,
  formatTokenUnits,
} from './validation.js'

/**
 * Revenue-share contract watcher & Auto-Distribute sweeper (LIV-275 + Auto-Distribute):
 *
 * Runs every 60s under a Postgres advisory lock:
 * 1. Reads live waiting balances (native POL/ETH + ERC-20 MANA/USDC/WETH) on deployed splits & waterfalls.
 * 2. Detects newly received funds vs `last_known_balances` and sends debounced in-app notifications (`contract_payment`)
 *    to every beneficiary wallet owner (linked wallet or Virvi Proof Ethereum binding) and shared collaborator.
 * 3. For contracts with `auto_distribute = true`, automatically executes permissionless `waterfallFunds()`,
 *    `recoverNonWaterfallFunds()`, and/or `PushSplit.distribute()` once balances clear the per-token dust floor
 *    (so micro-dust never wastes gas) and notifies beneficiaries (`contract_distributed`).
 */

export const CONTRACT_SWEEP_EVERY_MS = 60_000
const CONTRACTS_PER_TICK = 25
const MAX_FAILURE_BACKOFF_MS = 60 * 60_000

/** Round-robin sweep timestamp per contract so quiet contracts never starve contracts #26+. */
const lastCheckedMs = new Map<string, number>()
/** Exponential backoff for contracts whose auto-distribute execution keeps reverting or hitting gas caps. */
const failureBackoff = new Map<string, { failures: number; nextRetryAtMs: number }>()

export function resetAutoDistributeStateForTest(): void {
  lastCheckedMs.clear()
  failureBackoff.clear()
}

/** Minimum waiting balance required before Virvi auto-distributes, preventing dust spam from burning gas. */
export const AUTO_DISTRIBUTE_DUST_FLOORS_WEI: Record<string, bigint> = {
  USDC: 1_000_000n, // $1.00 (6 decimals)
  MANA: 1_000_000_000_000_000_000n, // 1 MANA (18 decimals)
  POL: 1_000_000_000_000_000_000n, // 1 POL (18 decimals)
  MATIC: 1_000_000_000_000_000_000n,
  ETH: 500_000_000_000_000n, // 0.0005 ETH
  WETH: 500_000_000_000_000n, // 0.0005 WETH
}

export function dustFloorWeiFor(symbol: string, decimals: number): bigint {
  const key = symbol.toUpperCase()
  if (key in AUTO_DISTRIBUTE_DUST_FLOORS_WEI) return AUTO_DISTRIBUTE_DUST_FLOORS_WEI[key]
  if (decimals <= 6) return 10n ** BigInt(Math.max(0, decimals))
  return 10n ** BigInt(decimals)
}

/**
 * Minimum incoming balance delta required before sending a `contract_payment` notification.
 * Filters out 0xSplits v2's intentional 1-wei post-distribution storage dust and sub-display micro-dust
 * that would otherwise format as "received 0 MANA".
 */
export const NOTIFICATION_DUST_FLOORS_WEI: Record<string, bigint> = {
  USDC: 10_000n, // $0.01 (6 decimals)
  MANA: 1_000_000_000_000_000n, // 0.001 MANA (18 decimals)
  POL: 1_000_000_000_000_000n, // 0.001 POL (18 decimals)
  MATIC: 1_000_000_000_000_000n,
  ETH: 10_000_000_000_000n, // 0.00001 ETH (18 decimals)
  WETH: 10_000_000_000_000n, // 0.00001 WETH (18 decimals)
}

export function notificationDustFloorWeiFor(symbol: string, decimals: number): bigint {
  const key = symbol.toUpperCase()
  if (key in NOTIFICATION_DUST_FLOORS_WEI) return NOTIFICATION_DUST_FLOORS_WEI[key]
  const safeDecimals = Number.isInteger(decimals) && decimals >= 0 && decimals <= 36 ? decimals : 18
  const minDisplayShift = Math.max(0, safeDecimals - Math.min(6, safeDecimals))
  return 10n ** BigInt(minDisplayShift)
}

export interface ContractSweepResult {
  checked: number
  paymentsNotified: number
  distributionsSent: number
  errors: number
}

interface TargetUserShare {
  userId: string
  shareBps: number | null
  isPaybackRecipient: boolean
}

/** Resolves all Virvi users to notify for a contract: owner, matched beneficiary wallets, payback wallet, and shared collaborators. */
async function resolveContractAudience(
  contract: typeof splitContracts.$inferSelect,
  recipients: Array<typeof splitContractRecipients.$inferSelect>,
): Promise<TargetUserShare[]> {
  const walletSet = new Set<string>(recipients.map((r) => r.addressLower))
  const paybackWallets = new Set<string>()
  if (contract.paybackRecipientLower) {
    walletSet.add(contract.paybackRecipientLower)
    paybackWallets.add(contract.paybackRecipientLower)
  }
  if (Array.isArray(contract.waterfallTranches)) {
    for (const t of contract.waterfallTranches) {
      if (t?.addressLower) {
        walletSet.add(t.addressLower)
        paybackWallets.add(t.addressLower)
      }
    }
  }
  if (contract.controllerAddressLower) {
    walletSet.add(contract.controllerAddressLower)
  }
  const wallets = [...walletSet]

  const [authMatches, bindingMatches, shareRows] = await Promise.all([
    wallets.length > 0
      ? db
          .select({ userId: userAuthMethods.userId, identifier: userAuthMethods.identifier })
          .from(userAuthMethods)
          .where(
            and(
              eq(userAuthMethods.type, 'wallet'),
              sql`${userAuthMethods.metadata}->>'verified' = 'true'`,
              sql`lower(${userAuthMethods.identifier}) in (${sql.join(wallets.map((w) => sql`${w}`), sql`, `)})`,
            ),
          )
      : Promise.resolve([]),
    wallets.length > 0
      ? db
          .select({ ownerUserId: identities.ownerUserId, externalId: identityBindings.externalId })
          .from(identityBindings)
          .innerJoin(identities, eq(identities.id, identityBindings.identityId))
          .where(
            and(
              eq(identityBindings.kind, 'ethereum'),
              eq(identityBindings.status, 'active'),
              eq(identities.status, 'active'),
              sql`lower(${identityBindings.externalId}) in (${sql.join(wallets.map((w) => sql`${w}`), sql`, `)})`,
            ),
          )
      : Promise.resolve([]),
    db
      .select({ userId: splitContractShares.userId })
      .from(splitContractShares)
      .where(eq(splitContractShares.contractId, contract.id)),
  ])

  const bpsByAddr = new Map(recipients.map((r) => [r.addressLower, r.percentBps] as const))
  const byUser = new Map<string, TargetUserShare>()

  const upsert = (userId: string, addrLower?: string) => {
    const existing = byUser.get(userId) ?? { userId, shareBps: null, isPaybackRecipient: false }
    if (addrLower) {
      const bps = bpsByAddr.get(addrLower)
      if (bps !== undefined) existing.shareBps = (existing.shareBps ?? 0) + bps
      if (paybackWallets.has(addrLower)) existing.isPaybackRecipient = true
    }
    byUser.set(userId, existing)
  }

  upsert(contract.ownerId)
  for (const s of shareRows) upsert(s.userId)
  for (const m of authMatches) upsert(m.userId, m.identifier.toLowerCase())
  for (const b of bindingMatches) upsert(b.ownerUserId, b.externalId.toLowerCase())

  return [...byUser.values()]
}

async function sendContractNotifications(
  kind: 'contract_payment' | 'contract_distributed',
  contract: typeof splitContracts.$inferSelect,
  audience: TargetUserShare[],
  info: {
    tokenSymbol: string
    tokenDecimals: number
    amountWei: bigint
    txHash?: string | null
  },
): Promise<number> {
  const chainLabel = SPLIT_CHAIN_META[contract.chain]?.label ?? contract.chain
  const formattedAmount = formatTokenUnits(info.amountWei, info.tokenDecimals)
  // Never emit a notification whose displayed amount is zero (e.g. 1-wei Splits v2 residual dust).
  if (info.amountWei <= 0n || formattedAmount === '0') return 0
  const txUrl = info.txHash ? explorerTxUrl(contract.chain, info.txHash) : null
  let sent = 0

  for (const target of audience) {
    const rawShare =
      target.shareBps && target.shareBps > 0 ? (info.amountWei * BigInt(target.shareBps)) / 10_000n : 0n
    const formattedShare = rawShare > 0n ? formatTokenUnits(rawShare, info.tokenDecimals) : null
    const estimatedShare = formattedShare && formattedShare !== '0' ? formattedShare : null
    try {
      await notify(
        target.userId,
        kind,
        {
          contractId: contract.id,
          contractName: contract.name,
          chain: contract.chain,
          chainLabel,
          tokenSymbol: info.tokenSymbol,
          amount: formattedAmount,
          estimatedShare,
          isPaybackRecipient: target.isPaybackRecipient,
          txHash: info.txHash ?? null,
          txUrl,
          eventCount: 1,
        },
        {
          groupKey: `${kind}:${contract.id}:${info.tokenSymbol.toUpperCase()}`,
          merge: (old, next) => ({
            ...next,
            eventCount: (Number(old.eventCount) || 1) + 1,
          }),
        },
      )
      sent++
    } catch (err) {
      console.error(`[contracts] notify ${kind} failed for contract ${contract.id}:`, err instanceof Error ? err.message : err)
    }
  }
  return sent
}

/** Runs one sweep pass across deployed contracts (safe to invoke directly in tests). */
export async function runContractAutoDistributeTick(now = new Date()): Promise<ContractSweepResult> {
  const out = await withLock('contracts-auto-distribute', () => sweepContracts(now))
  return out ?? { checked: 0, paymentsNotified: 0, distributionsSent: 0, errors: 0 }
}

async function sweepContracts(now: Date): Promise<ContractSweepResult> {
  const result: ContractSweepResult = { checked: 0, paymentsNotified: 0, distributionsSent: 0, errors: 0 }
  const client = contractsChainClient()

  const allDeployed = await db
    .select()
    .from(splitContracts)
    .where(and(eq(splitContracts.status, 'deployed'), isNotNull(splitContracts.contractAddress)))
    .orderBy(desc(splitContracts.autoDistribute), asc(splitContracts.updatedAt))

  if (allDeployed.length === 0) {
    lastCheckedMs.clear()
    failureBackoff.clear()
    return result
  }

  // Prune stale contract IDs so in-memory sweep maps stay bounded to live deployed contracts
  const liveDeployedIds = new Set(allDeployed.map((c) => c.id))
  for (const id of lastCheckedMs.keys()) {
    if (!liveDeployedIds.has(id)) lastCheckedMs.delete(id)
  }
  for (const id of failureBackoff.keys()) {
    if (!liveDeployedIds.has(id)) failureBackoff.delete(id)
  }

  // Fair round-robin selection: prioritize contracts checked least recently so quiet contracts never starve #26+
  const deployed = [...allDeployed]
    .sort((a, b) => {
      const ta = lastCheckedMs.get(a.id) ?? 0
      const tb = lastCheckedMs.get(b.id) ?? 0
      if (ta !== tb) return ta - tb
      return Number(Boolean(b.autoDistribute)) - Number(Boolean(a.autoDistribute))
    })
    .slice(0, CONTRACTS_PER_TICK)

  const allRecipients = await db
    .select()
    .from(splitContractRecipients)
    .where(inArray(splitContractRecipients.contractId, deployed.map((c) => c.id)))
    .orderBy(asc(splitContractRecipients.position))

  const recByContract = new Map<string, Array<typeof splitContractRecipients.$inferSelect>>()
  for (const r of allRecipients) {
    const list = recByContract.get(r.contractId) ?? []
    list.push(r)
    recByContract.set(r.contractId, list)
  }

  for (const contract of deployed) {
    lastCheckedMs.set(contract.id, now.getTime())
    const recipients = recByContract.get(contract.id) ?? []
    if (!contract.contractAddress || recipients.length === 0) continue
    result.checked++

    const prevBalances: Record<string, string> = { ...(contract.lastKnownBalances ?? {}) }
    const nextBalances: Record<string, string> = { ...prevBalances }
    let balancesDirty = false
    let audienceCache: TargetUserShare[] | null = null
    const getAudience = async () => {
      if (!audienceCache) audienceCache = await resolveContractAudience(contract, recipients)
      return audienceCache
    }

    const backoff = failureBackoff.get(contract.id)
    const inBackoff = Boolean(backoff && now.getTime() < backoff.nextRetryAtMs)
    const canExecute = Boolean(contract.autoDistribute && !inBackoff && client.isDeployerConfigured() && client.executeContractCall)
    let latestTx: string | null = null
    let latestErr: string | null = null

    try {
      // 1. Waterfall Stage (if Waterfall contract)
      if (contract.kind === 'waterfall' && contract.waterfallAddress && contract.paybackTokenAddress && client.getWaterfallState) {
        const wf = await client.getWaterfallState(contract.chain as SplitChain, {
          waterfallAddress: contract.waterfallAddress,
          paybackTokenAddress: contract.paybackTokenAddress,
          paybackTokenSymbol: contract.paybackTokenSymbol ?? 'MANA',
          paybackTokenDecimals: contract.paybackTokenDecimals ?? 18,
          thresholdWei: BigInt(contract.paybackAmountWei ?? '0'),
        })

        const wfKey = `wf:${wf.paybackTokenAddress.toLowerCase()}`
        const curWfWei = BigInt(wf.waitingPaybackWei)
        const prevWfWei = BigInt(prevBalances[wfKey] ?? '0')
        const wfNotifyFloor = notificationDustFloorWeiFor(wf.paybackTokenSymbol, wf.paybackTokenDecimals)
        if (!wf.waitingReadFailed) {
          const delta = curWfWei > prevWfWei ? curWfWei - prevWfWei : 0n
          if (delta >= wfNotifyFloor) {
            result.paymentsNotified += await sendContractNotifications('contract_payment', contract, await getAudience(), {
              tokenSymbol: wf.paybackTokenSymbol,
              tokenDecimals: wf.paybackTokenDecimals,
              amountWei: delta,
            })
          }
          // Only advance the watermark when balance dropped (e.g. manual distribution) or cleared the notification floor,
          // so sub-display dust never spams and RPC hiccups never reset lastKnownBalances to 0.
          if ((curWfWei < prevWfWei || delta >= wfNotifyFloor) && curWfWei.toString() !== (prevBalances[wfKey] ?? '0')) {
            nextBalances[wfKey] = curWfWei.toString()
            balancesDirty = true
          }
        }

        // Auto-execute waterfallFunds() if balance clears dust floor
        if (!wf.waitingReadFailed && canExecute && wf.hasWaitingPayback && curWfWei >= dustFloorWeiFor(wf.paybackTokenSymbol, wf.paybackTokenDecimals)) {
          try {
            const exec = await client.executeContractCall!(contract.chain as SplitChain, contract.waterfallAddress, encodeWaterfallFunds())
            latestTx = exec.txHash
            result.distributionsSent++
            nextBalances[wfKey] = '0'
            balancesDirty = true
            result.paymentsNotified += await sendContractNotifications('contract_distributed', contract, await getAudience(), {
              tokenSymbol: wf.paybackTokenSymbol,
              tokenDecimals: wf.paybackTokenDecimals,
              amountWei: curWfWei,
              txHash: exec.txHash,
            })
          } catch (err) {
            latestErr = err instanceof Error ? err.message : String(err)
            result.errors++
          }
        }

        // Auto-recover non-payback tokens on Waterfall to downstream split
        for (const nb of wf.nonPaybackBalances) {
          const nbWei = BigInt(nb.balanceWei)
          if (canExecute && nbWei >= dustFloorWeiFor(nb.symbol, nb.decimals)) {
            try {
              const exec = await client.executeContractCall!(
                contract.chain as SplitChain,
                contract.waterfallAddress,
                encodeRecoverNonWaterfallFunds(nb.waterfallTokenArg, contract.contractAddress),
              )
              latestTx = exec.txHash
              result.distributionsSent++
            } catch (err) {
              latestErr = err instanceof Error ? err.message : String(err)
              result.errors++
            }
          }
        }
      }

      // 2. PushSplit Balances (both plain Split and downstream Split of a Waterfall)
      const splitBalances = await client.getSplitBalances(contract.chain as SplitChain, contract.contractAddress)
      const splitTuple = buildSplitV2Params(recipients, contract.distributionIncentive)
      const distributor = client.deployerAddress() ?? recipients[0].address

      for (const bal of splitBalances) {
        // Never overwrite lastKnownBalances with 0 on a transient RPC failure (which would re-notify on the next tick).
        if (bal.readFailed) continue
        const key = `sp:${bal.address.toLowerCase()}`
        const curWei = BigInt(bal.totalBalanceWei)
        const prevWei = BigInt(prevBalances[key] ?? '0')
        const notifyFloor = notificationDustFloorWeiFor(bal.symbol, bal.decimals)
        const delta = curWei > prevWei ? curWei - prevWei : 0n

        if (delta >= notifyFloor) {
          result.paymentsNotified += await sendContractNotifications('contract_payment', contract, await getAudience(), {
            tokenSymbol: bal.symbol,
            tokenDecimals: bal.decimals,
            amountWei: delta,
          })
        }
        if ((curWei < prevWei || delta >= notifyFloor) && curWei.toString() !== (prevBalances[key] ?? '0')) {
          nextBalances[key] = curWei.toString()
          balancesDirty = true
        }

        if (canExecute && bal.hasBalance && curWei >= dustFloorWeiFor(bal.symbol, bal.decimals)) {
          try {
            const calldata = encodePushDistribute(splitTuple, bal.address, distributor)
            const exec = await client.executeContractCall!(contract.chain as SplitChain, contract.contractAddress, calldata)
            latestTx = exec.txHash
            result.distributionsSent++
            nextBalances[key] = '0'
            balancesDirty = true
            result.paymentsNotified += await sendContractNotifications('contract_distributed', contract, await getAudience(), {
              tokenSymbol: bal.symbol,
              tokenDecimals: bal.decimals,
              amountWei: curWei,
              txHash: exec.txHash,
            })
          } catch (err) {
            latestErr = err instanceof Error ? err.message : String(err)
            result.errors++
          }
        }
      }

      if (latestTx) {
        failureBackoff.delete(contract.id)
      } else if (latestErr !== null) {
        const prevFails = failureBackoff.get(contract.id)?.failures ?? 0
        const nextFails = prevFails + 1
        const waitMs = Math.min(MAX_FAILURE_BACKOFF_MS, 5 * 60_000 * 2 ** (nextFails - 1))
        failureBackoff.set(contract.id, { failures: nextFails, nextRetryAtMs: now.getTime() + waitMs })
      }

      if (balancesDirty || latestTx || latestErr !== null) {
        await db
          .update(splitContracts)
          .set({
            ...(balancesDirty ? { lastKnownBalances: nextBalances } : {}),
            ...(latestTx
              ? { lastAutoDistributeAt: now, lastAutoDistributeTx: latestTx, lastAutoDistributeError: null }
              : latestErr !== null
                ? { lastAutoDistributeError: latestErr.slice(0, 400) }
                : {}),
            updatedAt: now,
          })
          .where(eq(splitContracts.id, contract.id))
      }
    } catch (err) {
      result.errors++
      console.error(`[contracts] sweep failed for ${contract.id}:`, err instanceof Error ? err.message : err)
    }
  }

  return result
}

/** Starts the background watcher for incoming contract payments (LIV-275) & Auto-Distribute. Returns a stopper. */
export function startContractJobs(): () => void {
  let running = false
  const run = async () => {
    if (running) return
    running = true
    try {
      await runContractAutoDistributeTick(new Date())
    } catch (err) {
      console.error('[contracts] auto-distribute sweep failed:', err instanceof Error ? err.message : err)
    } finally {
      running = false
    }
  }
  const every = setInterval(run, CONTRACT_SWEEP_EVERY_MS)
  every.unref()
  const first = setTimeout(run, 45_000)
  first.unref()
  return () => {
    clearInterval(every)
    clearTimeout(first)
  }
}
