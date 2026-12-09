import { and, asc, eq, isNull, lte, or, sql } from 'drizzle-orm'
import { getAddress, Wallet } from 'ethers'
import { config, type ProofDropChain, type ProofDropConfig } from '../../config.js'
import { db } from '../../db/connection.js'
import { identities, identityBindings, proofWelcomeDropEntries } from '../../db/schema.js'
import { withLock } from '../../errors/jobs.js'
import { notify } from '../../notifications/notifications.js'
import {
  signWelcomeDropClaim,
  welcomeDropChainClient,
  welcomeDropExplorerTxUrl,
  WelcomeDropRpcError,
  type WelcomeDropChainClient,
} from './chain.js'
import {
  evaluateAccountForWelcomeDrop,
  type WelcomeDropServiceDeps,
} from './service.js'

/**
 * Virvi Proof Welcome Drop sweep & payout worker (LIV-294).
 *
 * Runs under a Postgres advisory lock ('proof-welcome-drop-job') on one instance at a time:
 * 1. Reconciles any `sent` transaction (rebroadcasts exact saved `rawTx` if still pending, waits
 *    for confirmations, marks `paid` and sends a bell notice with Polygonscan link).
 *    NEVER signs a second claim for an account that already has a `sent` claim.
 * 2. Sweeps accounts with active Ethereum bindings that don't yet have an entry (catches missed
 *    hook evaluations and retries transient GitHub/Etherscan lookups).
 * 3. Processes at most ONE `queued` entry at a time from the shared Polygon giveaway gas tank,
 *    guarding on `tankMinWeiByChain[chain]`, contract `paused` / `claimsLeft`, and persisting
 *    `status = 'sent'`, `txHash`, `txNonce`, and `rawTx` BEFORE broadcasting.
 */

const CONFIRMATIONS: Record<ProofDropChain, number> = {
  polygon: 3,
  'polygon-amoy': 1,
}

const CLAIM_SIGNATURE_TTL_SECONDS = 3600
const SWEEP_BATCH_LIMIT = 25
const BASE_BACKOFF_MS = 60_000
const MAX_BACKOFF_MS = 30 * 60_000

export interface WelcomeDropJobDeps extends WelcomeDropServiceDeps {
  chainClient?: WelcomeDropChainClient
  gasKey?: string | null
  tankMinWei?: bigint
  notifyPaid?: (
    userId: string,
    payload: { amountMana: number; walletAddress: string; txHash: string; chain: ProofDropChain; explorerUrl: string },
  ) => Promise<void>
}

export interface WelcomeDropPassStats {
  reconciled: number
  paid: number
  sweptCandidates: number
  newlyQueued: number
  dispatched: number
  skippedReason?: string
}

function backoffDate(attempts: number, now: Date): Date {
  const exp = Math.min(Math.max(0, attempts - 1), 6)
  const delay = Math.min(BASE_BACKOFF_MS * 2 ** exp, MAX_BACKOFF_MS)
  return new Date(now.getTime() + delay)
}

async function defaultNotifyPaid(
  userId: string,
  payload: { amountMana: number; walletAddress: string; txHash: string; chain: ProofDropChain; explorerUrl: string },
): Promise<void> {
  await notify(userId, 'proof_welcome_drop_paid', payload)
}

async function markPaidAndNotify(
  entry: typeof proofWelcomeDropEntries.$inferSelect,
  cfg: ProofDropConfig,
  txHash: string,
  now: Date,
  notifyPaid: NonNullable<WelcomeDropJobDeps['notifyPaid']>,
): Promise<void> {
  const [updated] = await db
    .update(proofWelcomeDropEntries)
    .set({
      status: 'paid',
      txHash,
      rawTx: null,
      lastError: null,
      nextRetryAt: null,
      paidAt: now,
      updatedAt: now,
    })
    .where(and(eq(proofWelcomeDropEntries.id, entry.id), eq(proofWelcomeDropEntries.status, entry.status)))
    .returning()

  if (!updated) return

  const walletChecksum = getAddress(entry.walletAddress)
  const explorerUrl = welcomeDropExplorerTxUrl(cfg.chain, txHash)
  try {
    await notifyPaid(entry.userId, {
      amountMana: cfg.amountMana,
      walletAddress: walletChecksum,
      txHash,
      chain: cfg.chain,
      explorerUrl,
    })
  } catch (err) {
    console.warn('[proof-welcome-drop] failed to deliver paid notification:', err instanceof Error ? err.message : String(err))
  }
}

export async function runProofWelcomeDropPass(deps: WelcomeDropJobDeps = {}): Promise<WelcomeDropPassStats> {
  const cfg = deps.cfg ?? config.proofDrop
  const stats: WelcomeDropPassStats = {
    reconciled: 0,
    paid: 0,
    sweptCandidates: 0,
    newlyQueued: 0,
    dispatched: 0,
  }

  if (!cfg.enabled || !cfg.contractAddress || !cfg.signerKey) {
    stats.skippedReason = 'disabled'
    return stats
  }

  const gasKey = deps.gasKey !== undefined ? deps.gasKey : config.giveaways.gasKey
  const tankMinWei = deps.tankMinWei ?? config.giveaways.tankMinWeiByChain[cfg.chain]
  const client = deps.chainClient ?? welcomeDropChainClient(cfg.chain)
  const now = deps.now ? deps.now() : new Date()
  const notifyPaid = deps.notifyPaid ?? defaultNotifyPaid
  const contractLower = cfg.contractAddress.toLowerCase()
  const requiredConfs = CONFIRMATIONS[cfg.chain]

  // ── 1. Reconcile any in-flight `sent` entries ──────────────────────────────
  const sentEntries = await db
    .select()
    .from(proofWelcomeDropEntries)
    .where(
      and(
        eq(proofWelcomeDropEntries.chain, cfg.chain),
        eq(proofWelcomeDropEntries.contractAddress, contractLower),
        eq(proofWelcomeDropEntries.status, 'sent'),
      ),
    )
    .orderBy(asc(proofWelcomeDropEntries.createdAt))

  let latestBlock: number | null = null
  for (const entry of sentEntries) {
    stats.reconciled += 1
    try {
      if (entry.txHash) {
        const receipt = await client.receipt(entry.txHash)
        if (receipt) {
          if (latestBlock === null) latestBlock = await client.latestBlock()
          if (!receipt.ok) {
            // Check whether on-chain claim already succeeded via another path
            const claimed = await client.hasClaimed(cfg.contractAddress, entry.walletAddress, entry.accountRef)
            if (claimed.walletClaimed || claimed.accountClaimed) {
              await markPaidAndNotify(entry, cfg, entry.txHash, now, notifyPaid)
              stats.paid += 1
            } else {
              await db
                .update(proofWelcomeDropEntries)
                .set({
                  status: 'failed',
                  rawTx: null,
                  lastError: 'claim_tx_reverted',
                  updatedAt: now,
                })
                .where(eq(proofWelcomeDropEntries.id, entry.id))
            }
            continue
          }
          if (latestBlock - receipt.blockNumber + 1 >= requiredConfs) {
            await markPaidAndNotify(entry, cfg, entry.txHash, now, notifyPaid)
            stats.paid += 1
            continue
          }
          // Confirmed in a recent block, waiting for final confirmations
          continue
        }
      }

      // No receipt yet: if we have the exact saved rawTx, safely rebroadcast it (never re-sign!)
      if (entry.rawTx) {
        try {
          await client.broadcast(entry.rawTx)
        } catch (err) {
          const msg = err instanceof WelcomeDropRpcError ? err.message : err instanceof Error ? err.message : 'broadcast_error'
          await db
            .update(proofWelcomeDropEntries)
            .set({ lastError: msg.slice(0, 240), updatedAt: now })
            .where(eq(proofWelcomeDropEntries.id, entry.id))
        }
      }
    } catch (err) {
      const msg = err instanceof WelcomeDropRpcError ? err.message : err instanceof Error ? err.message : 'reconcile_error'
      console.warn('[proof-welcome-drop] reconcile error:', msg)
    }
  }

  // ── 2. Eligibility sweep for accounts with active Ethereum bindings ────────
  const candidates = await db.execute<{ user_id: string }>(sql`
    SELECT DISTINCT i.owner_user_id AS user_id
    FROM identities i
    INNER JOIN identity_bindings b ON b.identity_id = i.id
    WHERE b.kind = 'ethereum'
      AND b.status = 'active'
      AND NOT EXISTS (
        SELECT 1 FROM proof_welcome_drop_entries e
        WHERE e.chain = ${cfg.chain}
          AND e.contract_address = ${contractLower}
          AND e.user_id = i.owner_user_id
      )
    LIMIT ${SWEEP_BATCH_LIMIT}
  `)

  const candidateRows = Array.isArray(candidates)
    ? candidates
    : ((candidates as { rows?: Array<{ user_id: string }> }).rows ?? [])

  for (const row of candidateRows) {
    stats.sweptCandidates += 1
    try {
      const res = await evaluateAccountForWelcomeDrop(row.user_id, {
        ...deps,
        cfg,
        chainClient: client,
      })
      if (res.outcome === 'queued') {
        stats.newlyQueued += 1
      } else if (res.outcome === 'pool_full' || res.outcome === 'paused') {
        break
      }
    } catch (err) {
      console.warn('[proof-welcome-drop] sweep evaluation failed:', err instanceof Error ? err.message : String(err))
    }
  }

  // ── 3. Dispatch ONE queued entry sequentially from gas tank ────────────────
  // Never send a new transaction while any entry is still `sent` (strict sequential nonces)
  const [stillInFlight] = await db
    .select({ id: proofWelcomeDropEntries.id })
    .from(proofWelcomeDropEntries)
    .where(
      and(
        eq(proofWelcomeDropEntries.chain, cfg.chain),
        eq(proofWelcomeDropEntries.contractAddress, contractLower),
        eq(proofWelcomeDropEntries.status, 'sent'),
      ),
    )
    .limit(1)
  if (stillInFlight) {
    stats.skippedReason = 'tx_in_flight'
    return stats
  }

  const [nextQueued] = await db
    .select()
    .from(proofWelcomeDropEntries)
    .where(
      and(
        eq(proofWelcomeDropEntries.chain, cfg.chain),
        eq(proofWelcomeDropEntries.contractAddress, contractLower),
        eq(proofWelcomeDropEntries.status, 'queued'),
        or(isNull(proofWelcomeDropEntries.nextRetryAt), lte(proofWelcomeDropEntries.nextRetryAt, now)),
      ),
    )
    .orderBy(asc(proofWelcomeDropEntries.createdAt))
    .limit(1)

  if (!nextQueued) {
    return stats
  }

  if (!gasKey) {
    stats.skippedReason = 'no_gas_tank_key'
    return stats
  }

  const gasSigner = new Wallet(gasKey)

  try {
    const [contractState, tankBalance, alreadyClaimed] = await Promise.all([
      client.readContractState(cfg.contractAddress),
      client.balanceWei(gasSigner.address),
      client.hasClaimed(cfg.contractAddress, nextQueued.walletAddress, nextQueued.accountRef),
    ])

    if (alreadyClaimed.walletClaimed || alreadyClaimed.accountClaimed) {
      await markPaidAndNotify(nextQueued, cfg, nextQueued.txHash || '0x' + '0'.repeat(64), now, notifyPaid)
      stats.paid += 1
      return stats
    }

    if (contractState.paused) {
      stats.skippedReason = 'contract_paused'
      return stats
    }
    if (contractState.claimsLeft <= 0) {
      stats.skippedReason = 'contract_pool_empty'
      return stats
    }
    if (tankBalance < tankMinWei) {
      console.warn(`[proof-welcome-drop] gas tank balance below floor on ${cfg.chain}; skipping payout`)
      stats.skippedReason = 'gas_tank_low'
      return stats
    }

    const nonce = await client.nonce(gasSigner.address, 'pending')
    const deadline = Math.floor(now.getTime() / 1000) + CLAIM_SIGNATURE_TTL_SECONDS
    const signature = await signWelcomeDropClaim({
      signerKey: cfg.signerKey,
      chain: cfg.chain,
      contractAddress: cfg.contractAddress,
      wallet: nextQueued.walletAddress,
      accountRef: nextQueued.accountRef,
      deadline,
    })

    const signed = await client.signClaimTx({
      gasSigner,
      contractAddress: cfg.contractAddress,
      wallet: nextQueued.walletAddress,
      accountRef: nextQueued.accountRef,
      deadline,
      signature,
      nonce,
    })

    // Persist `sent` + `txHash` + `rawTx` BEFORE broadcasting so a crash never double-signs!
    const [markedSent] = await db
      .update(proofWelcomeDropEntries)
      .set({
        status: 'sent',
        txHash: signed.hash,
        txNonce: nonce,
        rawTx: signed.raw,
        claimDeadline: deadline,
        attempts: nextQueued.attempts + 1,
        nextRetryAt: null,
        lastError: null,
        updatedAt: now,
      })
      .where(and(eq(proofWelcomeDropEntries.id, nextQueued.id), eq(proofWelcomeDropEntries.status, 'queued')))
      .returning()

    if (!markedSent) {
      // Blocked or modified concurrently before we could claim it
      return stats
    }

    try {
      await client.broadcast(signed.raw)
      stats.dispatched += 1
    } catch (err) {
      // Keep status = 'sent' with saved rawTx so next pass reconciles/rebroadcasts exact same tx without re-signing!
      const msg = err instanceof WelcomeDropRpcError ? err.message : err instanceof Error ? err.message : 'broadcast_error'
      await db
        .update(proofWelcomeDropEntries)
        .set({ lastError: msg.slice(0, 240), updatedAt: now })
        .where(eq(proofWelcomeDropEntries.id, nextQueued.id))
    }
  } catch (err) {
    // Failed BEFORE signing/marking sent (e.g. estimateGas / nonce / RPC hiccup) -> retry with backoff
    const msg = err instanceof WelcomeDropRpcError ? err.message : err instanceof Error ? err.message : 'dispatch_error'
    const attempts = nextQueued.attempts + 1
    await db
      .update(proofWelcomeDropEntries)
      .set({
        attempts,
        nextRetryAt: backoffDate(attempts, now),
        lastError: msg.slice(0, 240),
        updatedAt: now,
      })
      .where(and(eq(proofWelcomeDropEntries.id, nextQueued.id), eq(proofWelcomeDropEntries.status, 'queued')))
  }

  return stats
}

let timer: NodeJS.Timeout | null = null

export function startProofWelcomeDropJobs(): void {
  if (!config.proofDrop.enabled || timer) return
  const tick = () => {
    void withLock('proof-welcome-drop-job', async () => {
      await runProofWelcomeDropPass()
    }).catch((err) => {
      console.warn('[proof-welcome-drop] job pass failed:', err instanceof Error ? err.message : String(err))
    })
  }
  // Initial pass shortly after boot, then on interval
  setTimeout(tick, 15_000).unref()
  timer = setInterval(tick, config.proofDrop.jobEveryMs)
  timer.unref()
}

export function stopProofWelcomeDropJobs(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}
