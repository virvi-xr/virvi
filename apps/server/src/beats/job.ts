import { JsonRpcProvider, Network, Transaction } from 'ethers'
import { notifyBeatsMinted } from '../notifications/notifications.js'
import { logSafe } from '../errors/log-safe.js'
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, notInArray, or, sql } from 'drizzle-orm'
import {
  BEAT_FINAL_FAIL_REASONS,
  BEAT_CHAINS, BEAT_CHAIN_INFO, BEAT_CLAIM_GRACE_MS, BEAT_FEE_BUMP_PERCENT, BEAT_JOB_EVERY_MS, BEAT_MAX_BATCH,
  BEAT_REPRICE_AFTER_MS, BEAT_SEND_MAX_ATTEMPTS, type BeatChain,
} from '@virvixr/shared'
import { config } from '../config.js'
import { db } from '../db/connection.js'
import { beatClaims, beatContracts, beatHoldings, beatMintBatches, beatPayments, beats } from '../db/schema.js'
import {
  BRANDED_MINT_BATCH_SIZE,
  batchMintOnBrandedBeatContract,
  closeEventOnCustomBeatContract,
  createEventOnCustomBeatContract,
  dispenseFromCustomBeatContract,
} from './custom-contracts.js'
import { withLock } from '../errors/jobs.js'
import { recordJobFailure } from '../errors/record.js'
import { BEAT_GAS_PER_RECIPIENT } from './abi.js'
import {
  BeatRevert, BeatRpcError, beatChainClient, beatInterface, beatMaxFeeWei, beatMinGasWei,
  type BeatCall, type BeatChainClient, type BeatFees, type BeatLog, type BeatSigned,
} from './chain.js'
import { beatContractOf, beatRetired, creatableOnContractSql, onContractSql } from './contract.js'
import { BeatError } from './errors.js'
import { indexBeatHoldings, rpcLogReader } from './holdings.js'
import { lockBeat } from './lock.js'
import { sweepBeatPayments } from './payments.js'
import { UNLINKED_CLAIM } from './retention.js'
import { watchReissues } from './reissue.js'

/**
 * The BEAT minting job (LIV-11): every BEAT_JOB_EVERY_MS, on one instance (session advisory lock 'beat-minter', so no
 * transaction stays open while it waits on a chain), it moves BEAT statuses on and turns paid BEATs and claimed
 * attendances into transactions on each chain that has a client.
 *
 * Per chain, at most one transaction is open (`sending` or `sent`). Each tick reconciles it first (receipt with the
 * chain's confirmations, a nonce taken by a hash we lost, a crash before the broadcast, a reprice after
 * BEAT_REPRICE_AFTER_MS), and only sends the next one (create, then mint, then close) once nothing is open and the
 * minter has gas. A batch is written with its signed raw tx before it is broadcast, so a crash never loses a nonce.
 *
 * Logs carry BEAT ids, batch ids and counts only: never wallets or display names.
 */

type Batch = typeof beatMintBatches.$inferSelect
/**
 * Why a chain's minting is paused:
 * - low_gas: the minter's POL is under the floor (beatMinGasWei) or can't pay for the next batch;
 * - no_client: no contract or minter key for the chain;
 * - id_conflict: a token id we create already exists on chain and isn't ours (stays until an admin clears it);
 * - misconfigured: the RPC is another chain, the contract address has no code, or the minter lacks MINTER_ROLE
 *   (checked every tick before anything is reconciled or sent, so nothing is ever marked minted against it);
 * - high_fees: the network's fees are above the ceiling (beatMaxFeeWei), so nothing is signed until they fall;
 * - rpc_down: BEAT_RPC_FAILS_BEFORE_PAUSE chain passes in a row failed on the RPC.
 */
export type BeatPauseReason = 'low_gas' | 'no_client' | 'id_conflict' | 'misconfigured' | 'high_fees' | 'rpc_down' | null
/** sent: new transactions broadcast; confirmed: batches confirmed; failed: batches and claims that became failed;
 * paused: the chains paused after the tick (any BeatPauseReason). */
export type BeatTickResult = { sent: number; confirmed: number; failed: number; paused: BeatChain[] }

// ── In-memory state (reset on restart) ───────────────────────────────────────

const pauses = new Map<BeatChain, BeatPauseReason>()
/** Ruling 5: wallets (lower case) of a batch whose estimate reverted, to be sent one at a time. Per BEAT. */
const singles = new Map<string, Set<string>>()
/** BEATs already reported as unable to go live (their create payment isn't paid), so it's reported once. */
const reportedNotPaid = new Set<string>()
/** BEATs whose create estimate reverted (other than BeatExists), already reported once. */
const reportedCreateRevert = new Set<string>()

/** Chains whose node refused a transaction this tick for insufficient funds, or whose balance can't pay for the next
 * batch: they stay paused for low gas even when the balance is above BEAT_MIN_GAS_POL. Cleared at each chain pass. */
const shortOfFunds = new Set<BeatChain>()
/** Chains whose fees were above the ceiling this tick. Cleared at each chain pass. */
const tooDear = new Set<BeatChain>()
/** Chains already reported as misconfigured (reported again only after a pass finds them fine). */
const reportedMisconfigured = new Set<BeatChain>()
/** Consecutive chain passes that failed on the RPC, per chain. */
const rpcFails = new Map<BeatChain, number>()
/** Chains whose broadcast found the RPC unreachable this pass (counts toward rpc_down). */
const rpcTrouble = new Set<BeatChain>()
/** `<chain>:<code>` broadcast refusals already reported, until a broadcast on that chain is accepted. */
const reportedRefusals = new Set<string>()
/** Chains whose pass failed for a reason other than the RPC, already reported. */
const reportedJobErrors = new Set<BeatChain>()
export const beatJobTestHooks: {
  afterInsert?: (batchId: string) => Promise<void>
  /** Runs after a plan is signed and before its batch is recorded (tests interleave other writers here). */
  beforeInsert?: (plan: { kind: 'create' | 'mint' | 'close'; beatId: string }) => Promise<void>
} = {}

/** Tests: forget the in-memory pauses, batch caps and single-wallet flags. */
export function resetBeatJobState(): void {
  pauses.clear()
  singles.clear()
  tooDear.clear()
  reportedMisconfigured.clear()
  rpcFails.clear()
  rpcTrouble.clear()
  reportedRefusals.clear()
  reportedJobErrors.clear()
  reportedNotPaid.clear()
  reportedCreateRevert.clear()
  shortOfFunds.clear()
}

/** Whether a chain's minting is paused, and why. Set each tick; `id_conflict` stays until restart or clearBeatPause. */
export function beatPaused(chain: BeatChain): { paused: boolean; reason: BeatPauseReason } {
  const reason = pauses.get(chain) ?? null
  return { paused: reason !== null, reason }
}

/** The admin action that lifts a pause (an `id_conflict` once it has been looked into). */
export function clearBeatPause(chain: BeatChain): void {
  pauses.delete(chain)
}

/** How many of a chain's newest signed batches the top-up estimate looks at. */
const COST_SAMPLE = 50

/**
 * What one full BEAT_MAX_BATCH mint batch would cost, worked out from the signed batches stored in beat_mint_batches
 * (so it holds across restarts, on every instance, and while a low-gas pause stops all signing): the gas limit of the
 * largest of the chain's recent mint batches, scaled up per wallet (an upper bound, since its fixed overhead is scaled
 * too), at the highest max fee per gas of that batch and the newest signing of any kind (a reprice re-signs in place).
 * Null when no signed mint batch is stored (the retention scrub clears raw txs after 30 days).
 */
export async function beatBatchCostWei(chain: BeatChain): Promise<bigint | null> {
  const rows = await db.select({ kind: beatMintBatches.kind, rawTx: beatMintBatches.rawTx, wallets: beatMintBatches.wallets })
    .from(beatMintBatches).where(and(eq(beatMintBatches.chain, chain), isNotNull(beatMintBatches.rawTx)))
    .orderBy(sql`${beatMintBatches.createdAt} desc`, sql`${beatMintBatches.nonce} desc`).limit(COST_SAMPLE)
  let mint: { gasLimit: bigint; fee: bigint; wallets: number } | null = null
  let newestFee: bigint | null = null
  for (const r of rows) {
    const t = Transaction.from(r.rawTx!)
    const fee = t.maxFeePerGas ?? 0n
    newestFee ??= fee
    const n = r.kind === 'mint' ? r.wallets?.length ?? 0 : 0
    if (n > 0 && n > (mint?.wallets ?? 0)) mint = { gasLimit: t.gasLimit, fee, wallets: n }
  }
  if (!mint || newestFee === null) return null
  const fee = mint.fee > newestFee ? mint.fee : newestFee
  const n = BigInt(mint.wallets)
  return ((mint.gasLimit * BigInt(BEAT_MAX_BATCH) + n - 1n) / n) * fee
}

const setPause = (chain: BeatChain, reason: BeatPauseReason) => {
  if (pauses.get(chain) === 'id_conflict' && reason !== 'id_conflict') return
  if (reason) pauses.set(chain, reason)
  else pauses.delete(chain)
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const lc = (s: string) => s.toLowerCase()

/** A loggable error message. Drizzle's "Failed query" messages list the parameters (wallets), so those log the cause. */
export function safeErr(err: unknown): string {
  return logSafe(safeErrText(err))
}

function safeErrText(err: unknown): string {
  if (err instanceof BeatRpcError || err instanceof BeatRevert) return err.message
  if (err instanceof Error) {
    if (/^Failed query/.test(err.message)) {
      const cause = (err as { cause?: { message?: string; code?: string } }).cause
      return `query failed${cause?.code ? ` (${cause.code})` : ''}${cause?.message ? `: ${cause.message}` : ''}`
    }
    return err.message
  }
  return String(err)
}

const rpcCode = (err: unknown) => (err instanceof BeatRpcError ? err.code : 'UNKNOWN_ERROR')
/** The node refused for lack of POL (chain.ts turns ethers' code and the node's "insufficient funds" message into this). */
const noFunds = (err: unknown) => rpcCode(err) === 'INSUFFICIENT_FUNDS'

/** Pauses the chain for low gas until a later tick finds enough POL. Nothing is counted against any batch or claim. */
function shortOf(chain: BeatChain): void {
  shortOfFunds.add(chain)
  setPause(chain, 'low_gas')
}

/** Pauses the chain for high fees: nothing is signed this tick; the next one looks again. */
function feesTooHigh(chain: BeatChain): void {
  if (!tooDear.has(chain)) console.warn(`[beats] ${chain} fees are above the ceiling; waiting`)
  tooDear.add(chain)
  setPause(chain, 'high_fees')
}

const minBig = (a: bigint, b: bigint) => (a < b ? a : b)
const maxBig = (a: bigint, b: bigint) => (a > b ? a : b)

/**
 * The fees to sign a new transaction with: the node's (with the client's tip floor and 2 × base fee + tip headroom),
 * capped at the ceiling. Null when even the base fee plus the tip is above the ceiling: a tx signed at the cap couldn't
 * be included, so the chain waits (money I1).
 */
async function cappedFees(client: BeatChainClient): Promise<BeatFees | null> {
  const cap = beatMaxFeeWei(client.chain)
  const f = await client.feeData()
  const floor = f.baseFeePerGas !== null ? f.baseFeePerGas + f.maxPriorityFeePerGas : f.maxFeePerGas
  if (floor > cap) return null
  return { maxFeePerGas: minBig(f.maxFeePerGas, cap), maxPriorityFeePerGas: minBig(f.maxPriorityFeePerGas, cap) }
}

/**
 * Claim failure reasons that are final for that wallet, so they never hold a BEAT open: the contract skipped or the
 * wallet's receiver hook refused it (`receiver_rejected`, `ERC1155InvalidReceiver`), or the BEAT is already closed on
 * chain (`BeatClosedError`), or an admin gave up on it so the BEAT can close (`given_up`). Every other reason
 * (send_failed, reverted, InsufficientGas, unknown, ...) can succeed on an admin's retry, so a BEAT with such a claim
 * isn't closed.
 */
export { BEAT_FINAL_FAIL_REASONS }
/** The reason an admin's give-up writes; retryFailedClaims leaves these claims failed. */
export const BEAT_GIVEN_UP = 'given_up'

/** A claim that failed for a reason an admin's retry could still mint (not in BEAT_FINAL_FAIL_REASONS). */
export const retryableFailed = and(
  eq(beatClaims.status, 'failed'),
  sql`coalesce(${beatClaims.failReason}, '') not in (${sql.join(BEAT_FINAL_FAIL_REASONS.map((x) => sql`${x}`), sql`, `)})`,
)!

function decodeCall(data: string): BeatCall {
  const tx = beatInterface.parseTransaction({ data })
  switch (tx?.name) {
    case 'createBeat': return { kind: 'create', tokenId: tx.args[0], tradeable: tx.args[1] }
    case 'mintTo': return { kind: 'mint', tokenId: tx.args[0], wallets: [...tx.args[1]] }
    case 'closeBeat': return { kind: 'close', tokenId: tx.args[0] }
  }
  throw new Error('BEAT batch holds an unknown call')
}

function fail(job: string, message: string, owner: string | null): void {
  console.error(`[beats] ${message}`)
  recordJobFailure(job, new Error(message), { owner })
}

/** Deletes the batch's delete-requested claims that aren't minted, and unlinks the minted ones (the wallet stays: it is
 * public on chain). Run whenever a batch settles. */
async function settleDeletes(tx: Pick<typeof db, 'update' | 'delete'>, batchId: string): Promise<void> {
  await tx.delete(beatClaims).where(and(eq(beatClaims.batchId, batchId), eq(beatClaims.deleteRequested, true), sql`${beatClaims.status} <> 'minted'`))
  await tx.update(beatClaims).set(UNLINKED_CLAIM)
    .where(and(eq(beatClaims.batchId, batchId), eq(beatClaims.deleteRequested, true), eq(beatClaims.status, 'minted')))
}

async function freeze(tx: Pick<typeof db, 'update'>, beatId: string, now: Date): Promise<void> {
  await tx.update(beats).set({ frozenAt: now }).where(and(eq(beats.id, beatId), isNull(beats.frozenAt)))
}

// ── Statuses ─────────────────────────────────────────────────────────────────

/**
 * paid → live at starts_at, under the BEAT's lock (so it serialises with cancel and refunds), and only while its create
 * payment is paid: a BEAT whose payment was refunded stays paid and is reported once. live → ended at ends_at.
 */
async function advanceStatuses(now: Date): Promise<void> {
  const due = await db.select({ id: beats.id }).from(beats).where(and(eq(beats.status, 'paid'), lte(beats.startsAt, now)))
  for (const { id } of due) {
    const outcome = await db.transaction(async (tx) => {
      await lockBeat(tx, id)
      const [row] = await tx.select().from(beats).where(eq(beats.id, id)).for('update')
      if (!row || row.status !== 'paid' || row.startsAt > now) return 'skip'
      const [pay] = row.paymentId ? await tx.select({ status: beatPayments.status }).from(beatPayments).where(eq(beatPayments.id, row.paymentId)) : []
      if (pay?.status !== 'paid') return 'not_paid'
      await tx.update(beats).set({ status: 'live', updatedAt: now }).where(and(eq(beats.id, id), eq(beats.status, 'paid')))
      return 'live'
    })
    if (outcome === 'live') console.log(`[beats] BEAT ${id} is live`)
    if (outcome === 'not_paid' && !reportedNotPaid.has(id)) {
      reportedNotPaid.add(id)
      fail('beat_go_live', `BEAT ${id} can't go live: its create payment isn't paid`, id)
    }
  }
  const ended = await db.update(beats).set({ status: 'ended', updatedAt: now })
    .where(and(eq(beats.status, 'live'), lte(beats.endsAt, now))).returning({ id: beats.id })
  for (const { id } of ended) console.log(`[beats] BEAT ${id} ended`)
}

// ── The tick ─────────────────────────────────────────────────────────────────

/** One pass of the job. On an instance that doesn't win the lock it does nothing and returns zeros. */
export async function runBeatTick(now = new Date()): Promise<BeatTickResult> {
  const out = await withLock('beat-minter', () => tick(now))
  return out ?? { sent: 0, confirmed: 0, failed: 0, paused: [] }
}

async function tick(now: Date): Promise<BeatTickResult> {
  const r: BeatTickResult = { sent: 0, confirmed: 0, failed: 0, paused: [] }
  try {
    await advanceStatuses(now)
  } catch (err) {
    console.error('[beats] status pass failed:', safeErr(err))
  }
  // Retries art copies still missing (copyBeatImage reports its own failures, with a backoff)
  try {
    await sweepBeatPayments(now)
  } catch (err) {
    console.error('[beats] payment sweep failed:', safeErr(err))
  }
  for (const chain of BEAT_CHAINS) {
    const client = beatChainClient(chain)
    if (!client) setPause(chain, 'no_client')
    else {
      rpcTrouble.delete(chain)
      let rpcErr: unknown = null
      try {
        await runChain(client, now, r)
        reportedJobErrors.delete(chain)
        if (rpcTrouble.has(chain)) rpcErr = new BeatRpcError('broadcast', 'NETWORK_ERROR', true)
      } catch (err) {
        console.error(`[beats] ${chain} pass failed:`, safeErr(err))
        // M-6: only the RPC's failures count toward rpc_down; anything else (the database, a bug) is reported as is
        if (err instanceof BeatRpcError) rpcErr = err
        else if (!reportedJobErrors.has(chain)) {
          reportedJobErrors.add(chain)
          fail('beat_job', `BEAT ${chain} pass failed: ${safeErr(err)}`, null)
        }
      }
      if (rpcErr) {
        // Money I3: an RPC that keeps failing pauses the chain once, with a job failure, rather than stalling silently
        const n = (rpcFails.get(chain) ?? 0) + 1
        rpcFails.set(chain, n)
        if (n >= config.beats.rpcFailsBeforePause && pauses.get(chain) !== 'rpc_down') {
          setPause(chain, 'rpc_down')
          if (pauses.get(chain) === 'rpc_down') fail('beat_rpc', `BEAT ${chain} RPC failed ${n} passes in a row (${safeErr(rpcErr)}); minting is paused`, null)
        }
      } else {
        rpcFails.delete(chain)
        if (pauses.get(chain) === 'rpc_down') pauses.delete(chain)
      }
    }
    if (beatPaused(chain).paused) r.paused.push(chain)
  }
  try {
    await runCustomBeatDispense(now, r)
  } catch (err) {
    console.error('[beats] custom contract dispense pass failed:', safeErr(err))
  }
  return r
}

const CUSTOM_DISPENSE_PER_TICK = 10
/** Postgres `bigint` (int8) upper bound: skip beatHoldings upsert for 256-bit external token IDs instead of rolling back minted claims. */
const MAX_PG_BIGINT = (1n << 63n) - 1n

function parsePgBigIntTokenId(raw: string | null | undefined): bigint | null {
  if (!raw || !/^\d+$/.test(raw) || raw.length > 19) return null
  try {
    const id = BigInt(raw)
    return id <= MAX_PG_BIGINT ? id : null
  } catch {
    return null
  }
}

/**
 * LIV-247 Phase 2: Creates BEAT ids on customer-owned `VirviBrandedBeat` contracts and dispenses claimed
 * tokens for both branded and imported external ERC-1155 / ERC-721 contracts using capability compensation
 * (pre-flight `balanceOf` dedupe, single-recipient `estimateGas` receiver isolation, and vault transfer).
 */
export async function runCustomBeatDispense(now: Date, r: BeatTickResult): Promise<void> {
  // Avoid nonce collisions with the shared VirviBeat minter when both use the same hot key on a chain:
  // skip custom sends on any chain that currently has an in-flight shared batch.
  const busyChains = new Set<string>(
    (
      await db
        .selectDistinct({ chain: beatMintBatches.chain })
        .from(beatMintBatches)
        .where(inArray(beatMintBatches.status, ['sending', 'sent']))
    ).map((x) => x.chain),
  )

  // 1. Ensure token IDs exist on customer-owned VirviBrandedBeat contracts
  const toCreate = await db
    .select({ beat: beats, contract: beatContracts })
    .from(beats)
    .innerJoin(beatContracts, eq(beatContracts.id, beats.customContractId))
    .innerJoin(beatPayments, eq(beatPayments.id, beats.paymentId))
    .where(and(
      isNotNull(beats.customContractId),
      isNull(beats.createdOnChainTx),
      isNull(beats.createdOnChainAt),
      isNotNull(beats.tokenId),
      inArray(beats.status, ['live', 'ended']),
      eq(beatPayments.status, 'paid'),
      eq(beatContracts.origin, 'virvi_branded'),
      eq(beatContracts.delegationVerified, true),
    ))
    .orderBy(asc(beats.createdAt))
    .limit(5)

  for (const { beat, contract } of toCreate) {
    if (busyChains.has(contract.chain)) continue
    try {
      const created = await createEventOnCustomBeatContract(contract, beat.tokenId!, beat.tradeable)
      await db
        .update(beats)
        .set({
          createdOnChainTx: created.txHash ?? null,
          createdOnChainAt: now,
          frozenAt: beat.frozenAt ?? now,
          updatedAt: now,
        })
        .where(eq(beats.id, beat.id))
      if (!created.alreadyExists) {
        r.sent++
        r.confirmed++
      }
      console.log(`[beats] custom branded BEAT ${beat.id} created on ${contract.chain} (${contract.address})`)
    } catch (err) {
      console.error(`[beats] custom branded BEAT ${beat.id} create failed:`, safeErr(err))
    }
  }

  // 2A. Batch-mint ready claims on customer-owned VirviBrandedBeat contracts (up to 50 recipients per tx)
  const brandedCandidates = await db
    .select({ claim: beatClaims, beat: beats, contract: beatContracts })
    .from(beatClaims)
    .innerJoin(beats, eq(beats.id, beatClaims.beatId))
    .innerJoin(beatContracts, eq(beatContracts.id, beats.customContractId))
    .where(and(
      isNotNull(beats.customContractId),
      inArray(beats.status, ['live', 'ended']),
      isNotNull(beats.createdOnChainAt),
      isNull(beats.closedOnChainAt),
      eq(beatClaims.status, 'claimed'),
      isNotNull(beatClaims.wallet),
      notHeld(now),
      eq(beatContracts.origin, 'virvi_branded'),
      eq(beatContracts.distributionMode, 'delegated_mint'),
      eq(beatContracts.delegationVerified, true),
    ))
    .orderBy(asc(beatClaims.claimedAt), asc(beatClaims.id))
    .limit(BRANDED_MINT_BATCH_SIZE * 4)

  const brandedGroups = new Map<
    string,
    { beat: typeof beats.$inferSelect; contract: typeof beatContracts.$inferSelect; claims: (typeof beatClaims.$inferSelect)[] }
  >()
  for (const row of brandedCandidates) {
    if (busyChains.has(row.contract.chain)) continue
    let grp = brandedGroups.get(row.beat.id)
    if (!grp) {
      if (brandedGroups.size >= 5) continue
      grp = { beat: row.beat, contract: row.contract, claims: [] }
      brandedGroups.set(row.beat.id, grp)
    }
    if (grp.claims.length < BRANDED_MINT_BATCH_SIZE) {
      grp.claims.push(row.claim)
    }
  }

  for (const { beat, contract, claims } of brandedGroups.values()) {
    const targetTokenId =
      beat.externalTokenId ??
      contract.defaultTokenId ??
      (beat.tokenId !== null ? String(beat.tokenId) : null)
    if (!targetTokenId) continue

    const claimIds = claims.map((c) => c.id)
    const lockedRows = await db
      .update(beatClaims)
      .set({ status: 'minting', failReason: null })
      .where(and(inArray(beatClaims.id, claimIds), eq(beatClaims.status, 'claimed')))
      .returning({ id: beatClaims.id })
    if (!lockedRows.length) continue

    const lockedIds = new Set(lockedRows.map((x) => x.id))
    const lockedClaims = claims.filter((c) => lockedIds.has(c.id))
    const wallets = lockedClaims.map((c) => c.wallet!)

    try {
      const res = await batchMintOnBrandedBeatContract(contract, targetTokenId, wallets)
      const mintedClaimIds: string[] = []
      let skippedCount = 0

      await db.transaction(async (tx) => {
        const contractLower = lc(contract.address)
        const holdingTokenId = parsePgBigIntTokenId(targetTokenId)

        for (const claim of lockedClaims) {
          const wLower = lc(claim.wallet!)
          if (res.skipped.has(wLower)) {
            await tx
              .update(beatClaims)
              .set({ status: 'failed', failReason: 'receiver_rejected' })
              .where(eq(beatClaims.id, claim.id))
            skippedCount++
            continue
          }

          const wasAlready = res.alreadyMinted.has(wLower)
          await tx
            .update(beatClaims)
            .set({
              status: 'minted',
              mintedAt: now,
              mintTx: res.txHash,
              failReason: null,
            })
            .where(eq(beatClaims.id, claim.id))
          if (!wasAlready) mintedClaimIds.push(claim.id)

          if (holdingTokenId !== null) {
            await tx
              .insert(beatHoldings)
              .values({
                chain: contract.chain as BeatChain,
                contract: contractLower,
                tokenId: holdingTokenId,
                wallet: wLower,
                balance: '1',
                updatedBlock: res.blockNumber,
              })
              .onConflictDoUpdate({
                target: [beatHoldings.chain, beatHoldings.contract, beatHoldings.tokenId, beatHoldings.wallet],
                set: {
                  balance: wasAlready
                    ? sql`greatest(${beatHoldings.balance}, 1)`
                    : sql`${beatHoldings.balance} + 1`,
                  updatedBlock: res.blockNumber,
                },
              })
          }
        }
        await freeze(tx, beat.id, now)
      })

      r.sent++
      r.confirmed++
      r.failed += skippedCount
      if (mintedClaimIds.length > 0) {
        await notifyBeatsMinted(mintedClaimIds).catch(() => {})
      }
      console.log(
        `[beats] branded batch mint for BEAT ${beat.id} on ${contract.chain}: ${mintedClaimIds.length} minted, ${skippedCount} skipped`,
      )
    } catch (err) {
      const code = (err as { code?: string })?.code
      const isRevert = code === 'dispense_reverted' || code === 'unsupported_mint_signature'
      await db
        .update(beatClaims)
        .set(isRevert ? { status: 'failed', failReason: code ?? 'reverted' } : { status: 'claimed', failReason: null })
        .where(and(inArray(beatClaims.id, lockedClaims.map((c) => c.id)), eq(beatClaims.status, 'minting')))
      if (isRevert) r.failed += lockedClaims.length
      console.error(`[beats] branded batch mint failed for BEAT ${beat.id}:`, safeErr(err))
    }
  }

  // 2B. Single-recipient dispense for external imported ERC-1155/ERC-721 contracts & vault transfers
  const pending = await db
    .select({ claim: beatClaims, beat: beats, contract: beatContracts })
    .from(beatClaims)
    .innerJoin(beats, eq(beats.id, beatClaims.beatId))
    .innerJoin(beatContracts, eq(beatContracts.id, beats.customContractId))
    .where(and(
      isNotNull(beats.customContractId),
      inArray(beats.status, ['live', 'ended']),
      eq(beatClaims.status, 'claimed'),
      isNotNull(beatClaims.wallet),
      notHeld(now),
      eq(beatContracts.delegationVerified, true),
      or(
        eq(beatContracts.origin, 'external_imported'),
        and(eq(beatContracts.origin, 'virvi_branded'), eq(beatContracts.distributionMode, 'vault_transfer'), isNotNull(beats.createdOnChainAt)),
      ),
    ))
    .orderBy(asc(beatClaims.claimedAt), asc(beatClaims.id))
    .limit(CUSTOM_DISPENSE_PER_TICK)

  for (const { claim, beat, contract } of pending) {
    if (busyChains.has(contract.chain)) continue
    const locked = await db
      .update(beatClaims)
      .set({ status: 'minting', failReason: null })
      .where(and(eq(beatClaims.id, claim.id), eq(beatClaims.status, 'claimed')))
      .returning({ id: beatClaims.id })
    if (!locked.length) continue

    const targetTokenId =
      beat.externalTokenId ??
      contract.defaultTokenId ??
      (beat.tokenId !== null ? String(beat.tokenId) : null)

    try {
      const res = await dispenseFromCustomBeatContract(contract, {
        toWallet: claim.wallet!,
        tokenId: targetTokenId,
      })

      if (res.status === 'skipped_receiver') {
        await db
          .update(beatClaims)
          .set({ status: 'failed', failReason: 'receiver_rejected' })
          .where(eq(beatClaims.id, claim.id))
        r.failed++
        continue
      }

      await db.transaction(async (tx) => {
        await tx
          .update(beatClaims)
          .set({
            status: 'minted',
            mintedAt: now,
            ...(res.txHash ? { mintTx: res.txHash } : {}),
            failReason: null,
          })
          .where(eq(beatClaims.id, claim.id))
        await freeze(tx, beat.id, now)

        const holdingTokenId = parsePgBigIntTokenId(res.mintedTokenId ?? targetTokenId)
        if (holdingTokenId !== null) {
          const walletLower = lc(claim.wallet!)
          const contractLower = lc(contract.address)
          await tx
            .insert(beatHoldings)
            .values({
              chain: contract.chain as BeatChain,
              contract: contractLower,
              tokenId: holdingTokenId,
              wallet: walletLower,
              balance: '1',
              updatedBlock: res.blockNumber ?? 0,
            })
            .onConflictDoUpdate({
              target: [beatHoldings.chain, beatHoldings.contract, beatHoldings.tokenId, beatHoldings.wallet],
              set: {
                balance:
                  res.status === 'already_held'
                    ? sql`greatest(${beatHoldings.balance}, 1)`
                    : sql`${beatHoldings.balance} + 1`,
                updatedBlock: res.blockNumber ?? 0,
              },
            })
        }
      })

      if (res.status === 'minted') {
        r.sent++
        r.confirmed++
        await notifyBeatsMinted([claim.id]).catch(() => {})
      } else {
        r.confirmed++
      }
    } catch (err) {
      const code = (err as { code?: string })?.code
      const isRevert =
        code === 'dispense_reverted' ||
        code === 'unsupported_mint_signature' ||
        code === 'vault_wallet_required' ||
        code === 'gas_limit_exceeded' ||
        code === 'invalid_recipient' ||
        code === 'invalid_token_id'
      await db
        .update(beatClaims)
        .set(isRevert ? { status: 'failed', failReason: code ?? 'reverted' } : { status: 'claimed', failReason: null })
        .where(and(eq(beatClaims.id, claim.id), eq(beatClaims.status, 'minting')))
      if (isRevert) r.failed++
      console.error(`[beats] custom dispense failed for BEAT ${beat.id}:`, safeErr(err))
    }
  }

  // 3. Close finished or cancelled BEATs on customer-owned VirviBrandedBeat contracts (same grace/claim guard as VirviBeat)
  const toClose = await db
    .select({ beat: beats, contract: beatContracts })
    .from(beats)
    .innerJoin(beatContracts, eq(beatContracts.id, beats.customContractId))
    .where(and(
      isNotNull(beats.customContractId),
      isNotNull(beats.createdOnChainAt),
      isNull(beats.closedOnChainAt),
      isNotNull(beats.tokenId),
      eq(beatContracts.origin, 'virvi_branded'),
      eq(beatContracts.delegationVerified, true),
      or(
        and(
          eq(beats.status, 'ended'),
          lte(beats.endsAt, new Date(now.getTime() - BEAT_CLAIM_GRACE_MS)),
          sql`not ${holdsClose}`,
        ),
        eq(beats.status, 'cancelled'),
      ),
    ))
    .orderBy(asc(beats.endsAt))
    .limit(5)

  for (const { beat, contract } of toClose) {
    if (busyChains.has(contract.chain)) continue
    try {
      const closed = await closeEventOnCustomBeatContract(contract, beat.tokenId!)
      await db
        .update(beats)
        .set({ closedOnChainAt: now, updatedAt: now })
        .where(eq(beats.id, beat.id))
      if (!closed.alreadyClosed) {
        r.sent++
        r.confirmed++
      }
      console.log(`[beats] custom branded BEAT ${beat.id} closed on ${contract.chain} (${contract.address})`)
    } catch (err) {
      console.error(`[beats] custom branded BEAT ${beat.id} close failed:`, safeErr(err))
    }
  }
}

/** What is wrong with the chain's set-up for reading (money C1), or null: the RPC's chain id, code at the contract. */
async function readProblem(client: BeatChainClient): Promise<string | null> {
  const want = BEAT_CHAIN_INFO[client.chain].chainId
  const got = await client.chainId()
  if (got !== want) return `the RPC answers for chain ${got}, not ${want}`
  if (!(await client.contractHasCode())) return 'the contract address has no code on this chain'
  return null
}

async function runChain(client: BeatChainClient, now: Date, r: BeatTickResult): Promise<void> {
  const chain = client.chain
  if (pauses.get(chain) === 'no_client') pauses.delete(chain)
  shortOfFunds.delete(chain)
  tooDear.delete(chain)
  const misconfigured = (problem: string) => {
    setPause(chain, 'misconfigured')
    if (!reportedMisconfigured.has(chain)) {
      reportedMisconfigured.add(chain)
      fail('beat_setup', `BEAT ${chain} is misconfigured: ${problem}. Minting is paused.`, null)
    }
  }
  // Before anything is read, reconciled or sent: a wrong RPC or address would "confirm" calls that did nothing
  const problem = await readProblem(client)
  if (problem) return misconfigured(problem)
  // Reissues the admin Safe sent (reissue.ts): independent of minting, so neither a pause, low gas nor a minter without
  // its role holds it up (M-3: after the mainnet switch the Amoy minter has no role, and Amoy reissues still finish)
  try {
    await watchReissues(client, now)
  } catch (err) {
    console.error(`[beats] ${chain} reissue watch failed:`, safeErr(err))
  }
  if (!(await client.minterHasRole())) return misconfigured(`the minter ${client.minterAddress} doesn't hold MINTER_ROLE`)
  reportedMisconfigured.delete(chain)
  if (pauses.get(chain) === 'misconfigured') pauses.delete(chain)
  const [open] = await db.select().from(beatMintBatches)
    .where(and(eq(beatMintBatches.chain, chain), inArray(beatMintBatches.status, ['sending', 'sent'])))
    .orderBy(asc(beatMintBatches.nonce)).limit(1)
  const settled = open ? await reconcile(client, open, now, r) : true
  const balance = await client.balanceWei()
  const low = shortOfFunds.has(chain) || balance < beatMinGasWei(chain)
  setPause(chain, low ? 'low_gas' : tooDear.has(chain) ? 'high_fees' : null)
  if (!settled || low || pauses.get(chain) === 'id_conflict') return
  await sendNext(client, now, r, balance)
}

// ── Reconciling the open transaction ─────────────────────────────────────────

/** Moves the open batch on. True once it is settled (confirmed or failed), so the chain is free for the next send. */
async function reconcile(client: BeatChainClient, b: Batch, now: Date, r: BeatTickResult): Promise<boolean> {
  const need = BEAT_CHAIN_INFO[b.chain].confirmations
  for (const hash of [...b.txHashes].reverse()) {
    const rc = await client.receipt(hash)
    if (!rc) continue
    // Depth counts the blocks after the inclusion block (as studioMana does), so it is one block stricter than the
    // constant read as ethers' confirmations(): Amoy waits for 6 blocks including the inclusion one, Polygon for 31
    if ((await client.latestBlock()) - rc.blockNumber < need) return false
    if (rc.ok) await confirmBatch(client, b, hash, rc.logs, now, r)
    else await revertedBatch(client, b, now, r)
    return true
  }
  if ((await client.nonce('latest')) > b.nonce) {
    await unminedBatch(client, b, now, r, { lastError: 'replaced', unminted: 'claimed' })
    return true
  }
  // The retention scrub cleared the raw tx of a batch open for 30 days: it can only settle by a receipt or its nonce
  if (!b.rawTx) return false
  if (b.status === 'sending') {
    if (b.nextAttemptAt && b.nextAttemptAt > now) return false
    return (await broadcastBatch(client, b, b.rawTx, now, r)) === 'gave_up'
  }
  if (b.sentAt && now.getTime() - b.sentAt.getTime() >= BEAT_REPRICE_AFTER_MS) {
    return (await reprice(client, b, now, r)) === 'gave_up'
  }
  return false
}


/**
 * Broadcasts a batch's raw tx and marks it sent. NONCE_EXPIRED (the nonce is used: the next tick reconciles it) and
 * REPLACEMENT_UNDERPRICED (an earlier signing of this nonce is still pending) count as sent. INSUFFICIENT_FUNDS pauses
 * the chain for low gas and counts nothing. Any other failure leaves it `sending` with a backoff of 2^attempts minutes;
 * at BEAT_SEND_MAX_ATTEMPTS it gives up.
 */
async function broadcastBatch(client: BeatChainClient, b: Batch, raw: string, now: Date, r: BeatTickResult): Promise<'sent' | 'retry' | 'gave_up'> {
  let code: string | null = null
  try {
    await client.broadcast(raw)
  } catch (err) {
    code = rpcCode(err)
    const down = err instanceof BeatRpcError && err.down
    // An unreachable RPC counts toward rpc_down like a failed read (the pass itself goes on)
    if (down) rpcTrouble.add(b.chain)
    if (noFunds(err)) {
      // Not the batch's fault: it stays `sending` with its nonce and claims, uncounted, and goes again once there's gas
      shortOf(b.chain)
      await db.update(beatMintBatches).set({ lastError: code, nextAttemptAt: null }).where(eq(beatMintBatches.id, b.id))
      console.warn(`[beats] batch ${b.id} refused for insufficient funds; ${b.chain} paused for low gas`)
      return 'retry'
    }
    if (code !== 'NONCE_EXPIRED' && code !== 'REPLACEMENT_UNDERPRICED') {
      const attempts = b.attempts + 1
      // Never accepted by any broadcast: no node has it, and reconcile checked its nonce isn't used
      const neverSent = b.sentAt === null && b.txHashes.length <= 1
      // Money I3: a batch never broadcast because the RPC is down isn't failed; it keeps waiting on the capped backoff
      // (the rpc_down pause reports the outage). A refusal for any other reason gives it up, its claims back to
      // `claimed`: the tx never left, so they simply go in a later batch
      if (attempts >= BEAT_SEND_MAX_ATTEMPTS && neverSent && !down) {
        await db.update(beatMintBatches).set({ attempts }).where(eq(beatMintBatches.id, b.id))
        // Unsent: the next transaction takes its nonce again
        await unminedBatch(client, b, now, r, { lastError: `unsent:${code}`, unminted: 'claimed' })
        // A refusal that repeats (the same batch re-planned and refused again) is reported once, until a broadcast works
        const key = `${b.chain}:${code}`
        if (!reportedRefusals.has(key)) {
          reportedRefusals.add(key)
          fail(`beat_${b.kind}`, `BEAT ${b.kind} batch ${b.id} (BEAT ${b.beatId}) not sent after ${attempts} attempts: the node refused it (${code}). Its claims are planned again; check the RPC (a tx fee cap, say).`, b.beatId)
        } else console.warn(`[beats] batch ${b.id} refused again (${code}); already reported`)
        return 'gave_up'
      }
      // A batch never sent while the RPC is down waits (rpc_down reports the outage). One that was broadcast before may
      // still be pending somewhere, so it stays open and keeps its nonce: it's reported once at the max, keeps being
      // rebroadcast (backoff capped), and settles by a receipt or the nonce check
      if (attempts === BEAT_SEND_MAX_ATTEMPTS && !neverSent) {
        fail(`beat_${b.kind}`, `BEAT ${b.kind} batch ${b.id} (BEAT ${b.beatId}) not rebroadcast after ${attempts} attempts (${code}); it stays open at nonce ${b.nonce}`, b.beatId)
      }
      const wait = 2 ** Math.min(attempts, BEAT_SEND_MAX_ATTEMPTS) * 60_000
      await db.update(beatMintBatches).set({
        attempts, lastError: code, nextAttemptAt: new Date(now.getTime() + wait),
      }).where(eq(beatMintBatches.id, b.id))
      console.warn(`[beats] batch ${b.id} broadcast failed (${code}), attempt ${attempts}`)
      return 'retry'
    }
  }
  // Accepted: a fresh failure budget for any later rebroadcast or reprice, and refusals may be reported again
  for (const k of reportedRefusals) if (k.startsWith(`${b.chain}:`)) reportedRefusals.delete(k)
  await db.update(beatMintBatches).set({ status: 'sent', sentAt: now, attempts: 0, nextAttemptAt: null, ...(code ? { lastError: code } : {}) })
    .where(eq(beatMintBatches.id, b.id))
  return 'sent'
}

/**
 * Re-signs the same nonce with fees raised by BEAT_FEE_BUMP_PERCENT (and at least the node's), keeping the gas limit,
 * never above the fee ceiling (money I1). When the network's base fee plus tip is above the ceiling it waits (high_fees);
 * when the ceiling leaves no room for a valid replacement (10% over the old fees) it keeps waiting on the one it sent.
 */
async function reprice(client: BeatChainClient, b: Batch, now: Date, r: BeatTickResult): Promise<'sent' | 'retry' | 'gave_up'> {
  const old = Transaction.from(b.rawTx!)
  const call = decodeCall(old.data)
  const bump = (x: bigint) => (x * BigInt(100 + BEAT_FEE_BUMP_PERCENT) + 99n) / 100n
  const node = await cappedFees(client)
  if (!node) { feesTooHigh(b.chain); return 'retry' }
  const cap = beatMaxFeeWei(b.chain)
  const oldTip = old.maxPriorityFeePerGas ?? 0n
  const oldMax = old.maxFeePerGas ?? 0n
  const tip = minBig(maxBig(bump(oldTip), node.maxPriorityFeePerGas), cap)
  const maxFee = minBig(maxBig(maxBig(bump(oldMax), node.maxFeePerGas), tip), cap)
  // A node takes a replacement only at 10% over both old fees
  if (maxFee * 10n < oldMax * 11n || tip * 10n < oldTip * 11n) return 'retry'
  const signed: BeatSigned = await client.sign(call, b.nonce, { maxFeePerGas: maxFee, maxPriorityFeePerGas: tip }, old.gasLimit)
  // Recorded before the broadcast, so a crash after it never loses the hash
  const [next] = await db.update(beatMintBatches).set({
    rawTx: signed.raw, txHash: signed.hash, txHashes: sql`array_append(${beatMintBatches.txHashes}, ${signed.hash})`,
    status: 'sending', nextAttemptAt: null,
  }).where(eq(beatMintBatches.id, b.id)).returning()
  console.log(`[beats] batch ${b.id} repriced at nonce ${b.nonce}`)
  return broadcastBatch(client, next, signed.raw, now, r)
}

/** A receipt with enough confirmations: the batch is confirmed and its claims minted, or skipped by the contract. */
async function confirmBatch(client: BeatChainClient, b: Batch, hash: string, logs: BeatLog[], now: Date, r: BeatTickResult): Promise<void> {
  let minted = 0
  let skipped = 0
  let mintedIds: string[] = []
  await db.transaction(async (tx) => {
    await tx.update(beatMintBatches).set({ status: 'confirmed', txHash: hash, confirmedAt: now }).where(eq(beatMintBatches.id, b.id))
    if (!b.beatId) return
    if (b.kind === 'create') {
      await tx.update(beats).set({ createdOnChainTx: hash, createdOnChainAt: now }).where(eq(beats.id, b.beatId))
      return
    }
    if (b.kind === 'close') {
      await tx.update(beats).set({ closedOnChainAt: now }).where(eq(beats.id, b.beatId))
      return
    }
    await lockBeat(tx, b.beatId)
    const rejected = new Set(client.skippedIn(logs).map(lc))
    const rows = await tx.select({ id: beatClaims.id, wallet: beatClaims.wallet }).from(beatClaims)
      .where(and(eq(beatClaims.batchId, b.id), eq(beatClaims.status, 'minting')))
    const skip = rows.filter((c) => rejected.has(lc(c.wallet!))).map((c) => c.id)
    const ok = rows.filter((c) => !rejected.has(lc(c.wallet!))).map((c) => c.id)
    if (skip.length) await tx.update(beatClaims).set({ status: 'failed', failReason: 'receiver_rejected' }).where(inArray(beatClaims.id, skip))
    if (ok.length) {
      await tx.update(beatClaims).set({ status: 'minted', mintTx: hash, mintedAt: now, failReason: null }).where(inArray(beatClaims.id, ok))
      await freeze(tx, b.beatId, now)
    }
    // A mint went through: a batch size halved after a revert grows back (doubling, up to BEAT_MAX_BATCH)
    await tx.update(beats).set({ maxBatch: sql`case when ${beats.maxBatch} * 2 >= ${BEAT_MAX_BATCH} then null else ${beats.maxBatch} * 2 end` })
      .where(and(eq(beats.id, b.beatId), isNotNull(beats.maxBatch)))
    await settleDeletes(tx, b.id)
    minted = ok.length
    skipped = skip.length
    mintedIds = ok
  })
  // LIV-30: each visitor hears their BEAT arrived (after the commit; never throws)
  await notifyBeatsMinted(mintedIds)
  r.confirmed++
  r.failed += skipped
  console.log(`[beats] batch ${b.id} (${b.kind}, BEAT ${b.beatId}) confirmed${b.kind === 'mint' ? `: ${minted} minted, ${skipped} skipped` : ''}`)
}

/**
 * A receipt that reverted. The receipt doesn't say why, so:
 * - a mint of several wallets goes back to `claimed` and the BEAT's next batches take at most half as many (ruling 4:
 *   InsufficientGas splits; any other cause is found by the smaller batch's estimate);
 * - a mint of one wallet fails that claim, with the reason a fresh estimate gives (or 'reverted');
 * - a create whose id now exists on chain was beaten to it: the chain pauses with id_conflict;
 * - anything else is failed and reported, and the next tick tries again.
 */
async function revertedBatch(client: BeatChainClient, b: Batch, now: Date, r: BeatTickResult): Promise<void> {
  const wallets = b.wallets ?? []
  if (b.kind === 'mint' && b.beatId && wallets.length > 1) {
    const beatId = b.beatId
    // Attacker I1: wallets that gained code since the plan explain a revert; then the size stays and the next plan (whose
    // estimate counts their code) takes them. Only an unexplained revert halves the BEAT's batch size (kept in the DB)
    const codeNow = await countCode(client, wallets)
    const explained = b.codeCount !== null && codeNow > b.codeCount
    const half = Math.max(1, Math.floor(wallets.length / 2))
    await db.transaction(async (tx) => {
      await tx.update(beatMintBatches).set({ status: 'failed', lastError: explained ? 'reverted:code_changed' : 'reverted' }).where(eq(beatMintBatches.id, b.id))
      await tx.update(beatClaims).set({ status: 'claimed' }).where(and(eq(beatClaims.batchId, b.id), eq(beatClaims.status, 'minting')))
      if (!explained) {
        await tx.update(beats).set({ maxBatch: sql`least(coalesce(${beats.maxBatch}, ${BEAT_MAX_BATCH}), ${half})` }).where(eq(beats.id, beatId))
      }
      await settleDeletes(tx, b.id)
    })
    console.warn(explained
      ? `[beats] batch ${b.id} (BEAT ${beatId}) reverted; ${codeNow - (b.codeCount ?? 0)} wallets gained code since the plan, so ${wallets.length} claims retry at the same size`
      : `[beats] batch ${b.id} (BEAT ${beatId}) reverted; ${wallets.length} claims retry in batches of ${half}`)
    r.failed++
    return
  }
  if (b.kind === 'mint') {
    let reason = 'reverted'
    try {
      if (b.rawTx) await client.estimate(decodeCall(Transaction.from(b.rawTx).data))
    } catch (err) {
      if (err instanceof BeatRevert) reason = err.name
    }
    await db.transaction(async (tx) => {
      await tx.update(beatMintBatches).set({ status: 'failed', lastError: `reverted:${reason}` }).where(eq(beatMintBatches.id, b.id))
      await tx.update(beatClaims).set({ status: 'failed', failReason: reason }).where(and(eq(beatClaims.batchId, b.id), eq(beatClaims.status, 'minting')))
      await settleDeletes(tx, b.id)
    })
    console.warn(`[beats] batch ${b.id} (BEAT ${b.beatId}) reverted (${reason}); its claim failed`)
    r.failed += 2 // the batch and its claim
    return
  }
  await db.update(beatMintBatches).set({ status: 'failed', lastError: 'reverted' }).where(eq(beatMintBatches.id, b.id))
  r.failed++
  if (b.kind === 'create' && (await client.exists(BigInt(b.tokenId)))) {
    // Money M3: an earlier create of ours (its receipt lost on a lagging node) explains BeatExists; only anyone else's
    // is a conflict
    const mine = b.beatId ? await ourCreate(b.beatId) : null
    if (mine) {
      await db.update(beats).set({ createdOnChainTx: createdTxOf(mine), createdOnChainAt: now }).where(eq(beats.id, b.beatId!))
      console.warn(`[beats] BEAT ${b.beatId} create reverted, but it already exists on chain from batch ${mine.id}`)
      return
    }
    pauses.set(b.chain, 'id_conflict')
    fail('beat_create', `BEAT ${b.beatId} create reverted: token id ${b.tokenId} on ${b.chain} already exists. Minting is paused.`, b.beatId)
    return
  }
  fail(`beat_${b.kind}`, `BEAT ${b.kind} batch ${b.id} (BEAT ${b.beatId}) reverted on chain`, b.beatId)
}

/**
 * A batch that will never get a receipt of ours: its nonce was used by another transaction (`replaced`), or it was
 * never sent (`unsent:*`). The chain says what happened: each wallet's isMinted (minted ones are marked minted, the rest
 * go to `unminted`), the id's existence for a create.
 */
async function unminedBatch(
  client: BeatChainClient, b: Batch, now: Date, r: BeatTickResult, o: { lastError: string; unminted: 'claimed' | 'failed' },
): Promise<void> {
  const tokenId = BigInt(b.tokenId)
  if (b.kind === 'mint' && b.beatId) {
    const beatId = b.beatId
    const rows = await db.select({ id: beatClaims.id, wallet: beatClaims.wallet }).from(beatClaims)
      .where(and(eq(beatClaims.batchId, b.id), eq(beatClaims.status, 'minting')))
    const done: string[] = []
    const rest: string[] = []
    for (const c of rows) (await client.isMinted(tokenId, c.wallet!) ? done : rest).push(c.id)
    await db.transaction(async (tx) => {
      await tx.update(beatMintBatches).set({ status: 'failed', lastError: o.lastError }).where(eq(beatMintBatches.id, b.id))
      if (done.length) {
        await lockBeat(tx, beatId)
        await tx.update(beatClaims).set({ status: 'minted', mintedAt: now, failReason: null }).where(inArray(beatClaims.id, done))
        await freeze(tx, beatId, now)
      }
      if (rest.length) {
        await tx.update(beatClaims).set(o.unminted === 'failed' ? { status: 'failed', failReason: 'send_failed' } : { status: 'claimed' })
          .where(inArray(beatClaims.id, rest))
      }
      await settleDeletes(tx, b.id)
    })
    await notifyBeatsMinted(done)
    r.failed++
    if (o.unminted === 'failed') r.failed += rest.length
    console.warn(`[beats] batch ${b.id} (BEAT ${beatId}) ${o.lastError}: ${done.length} minted, ${rest.length} ${o.unminted}`)
    return
  }
  // Only a replaced nonce can have carried our create; an unsent one never left us, so an existing id there is someone
  // else's and the next create's estimate reports it as a conflict
  const created = b.kind === 'create' && b.beatId && o.lastError === 'replaced' ? await client.exists(tokenId) : false
  await db.transaction(async (tx) => {
    await tx.update(beatMintBatches).set({ status: 'failed', lastError: o.lastError }).where(eq(beatMintBatches.id, b.id))
    // Our create landed under a hash whose receipt we can't see: the newest one we signed stands for it
    if (created) await tx.update(beats).set({ createdOnChainTx: b.txHashes.at(-1) ?? b.txHash, createdOnChainAt: now }).where(eq(beats.id, b.beatId!))
  })
  r.failed++
  console.warn(`[beats] batch ${b.id} (${b.kind}, BEAT ${b.beatId}) ${o.lastError}${created ? '; the BEAT exists on chain' : ''}`)
}

// ── Sending the next transaction ─────────────────────────────────────────────

type Plan =
  | { kind: 'create'; beatId: string; call: BeatCall; codeCount: 0 }
  | { kind: 'close'; beatId: string; call: BeatCall; codeCount: 0 }
  | { kind: 'mint'; beatId: string; call: BeatCall & { kind: 'mint' }; claimIds: string[]; codeCount: number; single: boolean; code: boolean[] }

/** A plain mint's gas per wallet when a plan has no plain wallet to measure it by (above the contract's ~52k). */
const PLAIN_GAS_PER_WALLET = 60_000n
const PLAIN_GAS_BASE = 80_000n

/**
 * The gas limit of a plan (attacker I1; fix round I-4): every wallet budgeted once, as a plain mint plus the receiver
 * budget (RECEIVER_GAS × 64/63 + GUARD_RESERVE), so any wallet may have code by the time it mines and only ever skips
 * itself. A plan with wallets that have code isn't budgeted by its own estimate, which already holds their hooks' gas:
 * its plain wallets are estimated alone, and the code wallets counted at that per-wallet cost. 10% headroom on the
 * plain part. A plain-subset estimate that reverts (the full one passed, so this is rare) is handled as the plan's own
 * estimate revert (ruling 5: one wallet at a time).
 */
async function gasLimitOf(client: BeatChainClient, plan: Plan, estimate: bigint): Promise<bigint> {
  if (plan.kind !== 'mint') return estimate * 110n / 100n
  const n = BigInt(plan.call.wallets.length)
  let plain = estimate
  if (plan.codeCount > 0) {
    const plainWallets = plan.call.wallets.filter((_, i) => !plan.code[i])
    if (plainWallets.length) {
      const est = await client.estimate({ kind: 'mint', tokenId: plan.call.tokenId, wallets: plainWallets })
      plain = est + BigInt(plan.codeCount) * (est / BigInt(plainWallets.length))
    } else {
      plain = PLAIN_GAS_BASE + n * PLAIN_GAS_PER_WALLET
    }
  }
  return plain * 110n / 100n + BEAT_GAS_PER_RECIPIENT * n
}

/** The plan cut to its first `k` wallets. */
function shrink(plan: Plan & { kind: 'mint' }, k: number): Plan & { kind: 'mint' } {
  const code = plan.code.slice(0, k)
  return {
    ...plan, claimIds: plan.claimIds.slice(0, k), code, codeCount: code.filter(Boolean).length, single: k === 1,
    call: { ...plan.call, wallets: plan.call.wallets.slice(0, k) },
  }
}

/** How many tries a tick makes at finding something that estimates; a failed estimate costs nothing on chain. */
const PLANS_PER_TICK = 50
/** How many plans found stale at insert (a claim locked by delete-my-data, say) a tick re-plans before it ends. */
const STALE_PLANS_PER_TICK = 3

async function sendNext(client: BeatChainClient, now: Date, r: BeatTickResult, balance: bigint): Promise<void> {
  const skip = new Set<string>()
  let stale = 0
  for (let i = 0; i < PLANS_PER_TICK; i++) {
    const plan = await nextPlan(client, skip, now)
    if (!plan) return
    const out = await trySend(client, plan, skip, now, r, balance)
    if (out === 'stop') return
    if (out === 'stale' && ++stale >= STALE_PLANS_PER_TICK) return
  }
}

/** Host review (service.claimHeld): a held BEAT's claim waits until a Send made after it was claimed, or until the
 * claim grace runs out. A Send covers only the claims made up to it (fix round M-4). */
const notHeld = (now: Date) => sql`not (${beats.holdMints}
  and ${beats.endsAt} > ${new Date(now.getTime() - BEAT_CLAIM_GRACE_MS).toISOString()}::timestamptz
  and (${beats.mintsReleasedAt} is null or ${beatClaims.claimedAt} > ${beats.mintsReleasedAt}))`

/** The claims that keep a BEAT from being closed: pending ones, ones waiting for a wallet (they never lapse), and failed ones an admin's retry could still mint. */
const holdsClose = sql`exists (select 1 from beat_claims c where c.beat_id = ${beats.id} and (c.status in ('claimed', 'minting', 'waiting')
  or (c.status = 'failed' and coalesce(c.fail_reason, '') not in (${sql.join(BEAT_FINAL_FAIL_REASONS.map((x) => sql`${x}`), sql`, `)}))))`

/**
 * Priority:
 * (a) a create for the oldest BEAT not yet on chain that is live (it went live at starts_at, so its name, description,
 *     art and tradeable are locked: standards I1, I2) with its art frozen, or ended with claims still to mint or still
 *     inside its claim grace (one that ended before its create could go out, say while the minter was out of gas);
 * (b) a mint, round-robin across BEATs (attacker I2): the BEAT with claimed claims whose last mint went out longest ago (or
 *     never), then by its oldest claim, so one BEAT's backlog can't hold up the others;
 * (c) a close for an ended BEAT past its grace with no claim pending or retryable (BEAT_FINAL_FAIL_REASONS);
 * (d) a close for a cancelled BEAT that exists on chain, so nothing can be minted into it.
 */
async function nextPlan(client: BeatChainClient, skip: Set<string>, now: Date): Promise<Plan | null> {
  const chain = client.chain
  const notSkipped = (col: typeof beats.id) => (skip.size ? notInArray(col, [...skip]) : undefined)

  const [create] = await db.select({ id: beats.id, tokenId: beats.tokenId, tradeable: beats.tradeable }).from(beats)
    .innerJoin(beatPayments, eq(beatPayments.id, beats.paymentId))
    .where(and(
      eq(beats.chain, chain), isNull(beats.createdOnChainTx), isNotNull(beats.tokenId), isNotNull(beats.imageUrl), creatableOnContractSql(chain),
      or(
        eq(beats.status, 'live'),
        and(eq(beats.status, 'ended'), or(
          gt(beats.endsAt, new Date(now.getTime() - BEAT_CLAIM_GRACE_MS)),
          sql`exists (select 1 from beat_claims c where c.beat_id = ${beats.id} and c.status in ('claimed', 'minting', 'failed'))`,
        )),
      ),
      eq(beatPayments.status, 'paid'), notSkipped(beats.id),
    )).orderBy(asc(beats.createdAt)).limit(1)
  if (create) return { kind: 'create', beatId: create.id, codeCount: 0, call: { kind: 'create', tokenId: BigInt(create.tokenId!), tradeable: create.tradeable } }

  const lastMint = sql`(select max(m.created_at) from beat_mint_batches m where m.beat_id = ${beats.id} and m.kind = 'mint')`
  const [next] = await db.select({ beatId: beats.id, tokenId: beats.tokenId, maxBatch: beats.maxBatch }).from(beatClaims)
    .innerJoin(beats, eq(beats.id, beatClaims.beatId))
    .where(and(
      eq(beats.chain, chain), inArray(beats.status, ['live', 'ended']), isNotNull(beats.createdOnChainTx), isNull(beats.closedOnChainAt),
      onContractSql(chain), eq(beatClaims.status, 'claimed'), notSkipped(beats.id), notHeld(now), isNotNull(beats.imageUrl),
    ))
    .groupBy(beats.id, beats.tokenId, beats.maxBatch)
    .orderBy(sql`${lastMint} asc nulls first`, sql`min(${beatClaims.claimedAt}) asc`, asc(beats.id)).limit(1)
  if (next) return mintPlan(client, next.beatId, BigInt(next.tokenId!), next.maxBatch, now)

  const [close] = await db.select({ id: beats.id, tokenId: beats.tokenId }).from(beats)
    .where(and(
      eq(beats.chain, chain), eq(beats.status, 'ended'), lte(beats.endsAt, new Date(now.getTime() - BEAT_CLAIM_GRACE_MS)),
      isNotNull(beats.createdOnChainTx), isNull(beats.closedOnChainAt), onContractSql(chain), notSkipped(beats.id), sql`not ${holdsClose}`,
    )).orderBy(asc(beats.endsAt)).limit(1)
  if (close) return { kind: 'close', beatId: close.id, codeCount: 0, call: { kind: 'close', tokenId: BigInt(close.tokenId!) } }

  // Nothing is minted into a cancelled BEAT, so its claims don't hold it open
  const [cancelled] = await db.select({ id: beats.id, tokenId: beats.tokenId }).from(beats)
    .where(and(
      eq(beats.chain, chain), eq(beats.status, 'cancelled'), isNotNull(beats.createdOnChainTx), isNull(beats.closedOnChainAt),
      isNotNull(beats.tokenId), onContractSql(chain), notSkipped(beats.id),
    )).orderBy(asc(beats.updatedAt)).limit(1)
  if (cancelled) return { kind: 'close', beatId: cancelled.id, codeCount: 0, call: { kind: 'close', tokenId: BigInt(cancelled.tokenId!) } }
  return null
}

/**
 * Up to BEAT_MAX_BATCH claimed claims (or the BEAT's stored max_batch after a revert) in claim order, wallets with code
 * and without together (attacker I2): every recipient is budgeted as if it had code, so a receiver hook can only skip
 * itself. The plan counts the wallets with code now, so a later revert can tell whether more gained code. Wallets
 * flagged by ruling 5 (their batch's estimate reverted) go first, one at a time.
 */
async function mintPlan(client: BeatChainClient, beatId: string, tokenId: bigint, maxBatch: number | null, now: Date): Promise<Plan | null> {
  const ready = and(eq(beatClaims.beatId, beatId), eq(beatClaims.status, 'claimed'), notHeld(now))
  const flagged = singles.get(beatId)
  if (flagged?.size) {
    const rows = await db.select({ id: beatClaims.id, wallet: beatClaims.wallet }).from(beatClaims)
      .innerJoin(beats, eq(beats.id, beatClaims.beatId))
      .where(and(ready, inArray(sql`lower(${beatClaims.wallet})`, [...flagged])))
      .orderBy(asc(beatClaims.claimedAt), asc(beatClaims.id)).limit(1)
    if (rows.length) {
      const c = rows[0]
      flagged.delete(lc(c.wallet!))
      return {
        ...(await (async () => { const has = await client.codeAt(c.wallet!); return { codeCount: has ? 1 : 0, code: [has] } })()),
        kind: 'mint', beatId, single: true, claimIds: [c.id],
        call: { kind: 'mint', tokenId, wallets: [c.wallet!] },
      }
    }
    singles.delete(beatId)
  }
  const limit = Math.max(1, Math.min(BEAT_MAX_BATCH, maxBatch ?? BEAT_MAX_BATCH))
  const rows = await db.select({ id: beatClaims.id, wallet: beatClaims.wallet }).from(beatClaims)
    .innerJoin(beats, eq(beats.id, beatClaims.beatId))
    .where(ready)
    .orderBy(asc(beatClaims.claimedAt), asc(beatClaims.id)).limit(limit)
  if (!rows.length) return null
  const wallets = rows.map((c) => c.wallet!)
  const code = await codeFlags(client, wallets)
  return {
    kind: 'mint', beatId, single: rows.length === 1, claimIds: rows.map((c) => c.id), codeCount: code.filter(Boolean).length, code,
    call: { kind: 'mint', tokenId, wallets },
  }
}

/**
 * Estimates, signs, records and broadcasts one plan. 'stop' once a transaction is open (or the chain paused); 'stale'
 * when the plan's BEAT or claims changed before it was recorded. A batch the balance can't pay for (gas limit × max fee)
 * is never recorded or sent: the chain pauses for low gas and its claims stay claimed.
 */
async function trySend(
  client: BeatChainClient, planIn: Plan, skip: Set<string>, now: Date, r: BeatTickResult, balance: bigint,
): Promise<'stop' | 'next' | 'stale'> {
  let plan = planIn
  const fees = await cappedFees(client)
  if (!fees) { feesTooHigh(client.chain); return 'stop' }
  let gasLimit: bigint
  // Fix round I-4 (money M8): a mint the balance can't cover (gas limit × max fee) shrinks to the most wallets that fit
  for (let round = 0; ; round++) {
    let estimate: bigint
    try {
      estimate = await client.estimate(plan.call)
      gasLimit = await gasLimitOf(client, plan, estimate)
    } catch (err) {
      if (noFunds(err)) { shortOf(client.chain); return 'stop' }
      if (!(err instanceof BeatRevert)) throw err
      return estimateReverted(client, plan, err.name, skip, now, r)
    }
    const cost = gasLimit * fees.maxFeePerGas
    if (cost <= balance) break
    if (plan.kind !== 'mint' || plan.call.wallets.length === 1 || round >= 4) {
      shortOf(client.chain)
      console.warn(`[beats] ${client.chain} minter can't pay for the next ${plan.kind} batch; paused for low gas`)
      return 'stop'
    }
    // Roughly linear in the wallets: aim at 90% of the balance, and at least one fewer than now
    const n = plan.call.wallets.length
    const k = Math.max(1, Math.min(n - 1, Number((BigInt(n) * balance * 9n) / (cost * 10n))))
    plan = shrink(plan, k)
  }
  if (plan !== planIn) console.warn(`[beats] ${client.chain}: the balance covers ${plan.kind === 'mint' ? plan.call.wallets.length : 0} wallets of the next batch; sending those`)
  const nonce = await nextNonce(client)
  let signed: BeatSigned
  try {
    signed = await client.sign(plan.call, nonce, fees, gasLimit)
  } catch (err) {
    if (noFunds(err)) { shortOf(client.chain); return 'stop' }
    throw err
  }
  await beatJobTestHooks.beforeInsert?.({ kind: plan.kind, beatId: plan.beatId })
  const batch = await insertBatch(client.chain, plan, signed, nonce, now)
  if (!batch) {
    // The BEAT or its claims changed since they were read: read again. A create that's no longer due is skipped; a
    // close isn't, since what held it (a retried claim, say) is planned ahead of it
    if (plan.kind === 'create') skip.add(plan.beatId)
    return 'stale'
  }
  await beatJobTestHooks.afterInsert?.(batch.id)
  const sent = await broadcastBatch(client, batch, signed.raw, now, r)
  if (sent === 'sent') r.sent++
  const count = plan.kind === 'mint' ? `, ${plan.claimIds.length} claims` : ''
  console.log(`[beats] batch ${batch.id} (${plan.kind}, BEAT ${plan.beatId}${count}) at nonce ${nonce}: ${sent}`)
  return 'stop'
}

/** An earlier create batch of ours for this BEAT whose nonce could have carried it: confirmed, sent, or replaced (never
 * unsent or reverted on chain). */
async function ourCreate(beatId: string): Promise<Batch | null> {
  const [mine] = await db.select().from(beatMintBatches)
    .where(and(
      eq(beatMintBatches.beatId, beatId), eq(beatMintBatches.kind, 'create'),
      sql`(${beatMintBatches.status} in ('confirmed', 'sent') or (${beatMintBatches.status} = 'failed' and ${beatMintBatches.lastError} = 'replaced'))`,
    )).orderBy(asc(beatMintBatches.createdAt)).limit(1)
  return mine ?? null
}
const createdTxOf = (b: Batch) => (b.status === 'confirmed' ? b.txHash ?? b.txHashes.at(-1) : b.txHashes.at(-1) ?? b.txHash) ?? null

/** Which of these wallets have code now (20 lookups at a time). */
async function codeFlags(client: BeatChainClient, wallets: string[]): Promise<boolean[]> {
  const out: boolean[] = []
  for (let i = 0; i < wallets.length; i += 20) out.push(...await Promise.all(wallets.slice(i, i + 20).map((w) => client.codeAt(w))))
  return out
}
const countCode = async (client: BeatChainClient, wallets: string[]) => (await codeFlags(client, wallets)).filter(Boolean).length

async function estimateReverted(
  client: BeatChainClient, plan: Plan, name: string, skip: Set<string>, now: Date, r: BeatTickResult,
): Promise<'stop' | 'next'> {
  if (plan.kind === 'create') {
    if (name === 'BeatExists') {
      // Ours when an earlier create of ours for this BEAT went out (its receipt was lost); anyone else's is a conflict
      // Only a batch whose nonce could have carried our create counts: confirmed, sent, or replaced (never unsent or
      // reverted on chain)
      const mine = await ourCreate(plan.beatId)
      if (mine) {
        await db.update(beats).set({ createdOnChainTx: createdTxOf(mine), createdOnChainAt: now }).where(eq(beats.id, plan.beatId))
        console.warn(`[beats] BEAT ${plan.beatId} already exists on chain from batch ${mine.id}`)
        return 'next'
      }
      pauses.set(client.chain, 'id_conflict')
      fail('beat_create', `BEAT ${plan.beatId}: token id ${plan.call.tokenId} on ${client.chain} already exists. Minting is paused.`, plan.beatId)
      return 'stop'
    }
    skip.add(plan.beatId)
    if (!reportedCreateRevert.has(plan.beatId)) {
      reportedCreateRevert.add(plan.beatId)
      fail('beat_create', `BEAT ${plan.beatId} create estimate reverted (${name})`, plan.beatId)
    } else console.warn(`[beats] BEAT ${plan.beatId} create estimate reverted (${name})`)
    return 'next'
  }
  if (plan.kind === 'close') {
    skip.add(plan.beatId)
    if (name === 'BeatClosedError') {
      await db.update(beats).set({ closedOnChainAt: now }).where(eq(beats.id, plan.beatId))
      return 'next'
    }
    fail('beat_close', `BEAT ${plan.beatId} close estimate reverted (${name})`, plan.beatId)
    return 'next'
  }
  if (plan.single) {
    await db.update(beatClaims).set({ status: 'failed', failReason: name })
      .where(and(eq(beatClaims.id, plan.claimIds[0]), eq(beatClaims.status, 'claimed')))
    r.failed++
    console.warn(`[beats] BEAT ${plan.beatId}: a claim failed at estimate (${name})`)
    return 'next'
  }
  // Ruling 5: one of these wallets makes the batch revert; send them one at a time to find it
  const set = singles.get(plan.beatId) ?? new Set<string>()
  for (const w of plan.call.wallets) set.add(lc(w))
  singles.set(plan.beatId, set)
  console.warn(`[beats] BEAT ${plan.beatId}: a batch of ${plan.call.wallets.length} failed at estimate (${name}); sending them one at a time`)
  return 'next'
}

/** max(the chain's pending nonce, the last used nonce + 1). A batch that gave up unsent never used its nonce. */
async function nextNonce(client: BeatChainClient): Promise<number> {
  const pending = await client.nonce('pending')
  const [row] = await db.select({ n: sql<string | null>`max(${beatMintBatches.nonce})::text` }).from(beatMintBatches).where(and(
    eq(beatMintBatches.chain, client.chain),
    sql`not (${beatMintBatches.status} = 'failed' and coalesce(${beatMintBatches.lastError}, '') like 'unsent:%')`,
  ))
  const last = row?.n == null ? -1 : Number(row.n)
  return Math.max(pending, last + 1)
}

/**
 * Records the batch (`sending`, with its signed raw tx and hash) and sets its claims `minting`, in one transaction,
 * before anything is broadcast. Null when the plan is stale: a claim is no longer claimed (or is locked by a delete), a
 * create's BEAT is no longer due (taken under the BEAT's lock, so it serialises with cancel), or a close is now held by
 * a claim (under the BEAT's lock, so it serialises with retryFailedClaims).
 */
async function insertBatch(chain: BeatChain, plan: Plan, signed: BeatSigned, nonce: number, now: Date): Promise<Batch | null> {
  return db.transaction(async (tx) => {
    if (plan.kind === 'create') {
      await lockBeat(tx, plan.beatId)
      // Under the lock, as an image edit: the art the plan saw may have been replaced since
      const [row] = await tx.select({
        status: beats.status, created: beats.createdOnChainTx, pay: beatPayments.status, art: beats.imageUrl, contract: beats.contractAddress,
      }).from(beats).leftJoin(beatPayments, eq(beatPayments.id, beats.paymentId)).where(eq(beats.id, plan.beatId))
      // An ended BEAT may still be created (its claims wait on it); the plan checked it still has claims or grace left
      if (!row || !(row.status === 'live' || row.status === 'ended') || row.created || row.pay !== 'paid' || !row.art) return null
      // I-2: the BEAT is bound to the contract its create is planned for (a BEAT planned for another one is retired)
      const contract = beatContractOf(chain)
      if (!contract || (row.contract && lc(row.contract) !== lc(contract))) return null
      if (!row.contract) await tx.update(beats).set({ contractAddress: contract }).where(eq(beats.id, plan.beatId))
    }
    if (plan.kind === 'close') {
      // Under the BEAT's lock, as retryFailedClaims: a retry that landed after the plan was read holds the close
      await lockBeat(tx, plan.beatId)
      const [held] = await tx.select({ id: beats.id }).from(beats).where(and(eq(beats.id, plan.beatId), holdsClose))
      if (held) return null
    }
    if (plan.kind === 'mint') {
      const got = await tx.select({ id: beatClaims.id }).from(beatClaims)
        .where(and(inArray(beatClaims.id, plan.claimIds), eq(beatClaims.status, 'claimed'))).for('update', { skipLocked: true })
      if (got.length !== plan.claimIds.length) return null
    }
    // A batch that gave up unsent may hold this nonce; the chain never saw it, so the new one takes its place
    await tx.delete(beatMintBatches).where(and(eq(beatMintBatches.chain, chain), eq(beatMintBatches.nonce, nonce), eq(beatMintBatches.status, 'failed')))
    const [batch] = await tx.insert(beatMintBatches).values({
      chain, kind: plan.kind, beatId: plan.beatId, tokenId: Number(plan.call.tokenId),
      wallets: plan.kind === 'mint' ? plan.call.wallets : null, codeCount: plan.kind === 'mint' ? plan.codeCount : null,
      nonce, txHash: signed.hash, rawTx: signed.raw, txHashes: [signed.hash], status: 'sending', createdAt: now,
    }).returning()
    if (plan.kind === 'mint') {
      await tx.update(beatClaims).set({ status: 'minting', batchId: batch.id, failReason: null }).where(inArray(beatClaims.id, plan.claimIds))
    }
    return batch
  })
}

// ── Admin and start-up ───────────────────────────────────────────────────────

/**
 * The admin's retry: failed claims (of one BEAT, or all) go back to `claimed` without their fail reason. Claims of a
 * BEAT already closed on chain (or whose close is in flight) can never be minted, so they stay failed and are counted
 * in `skippedClosed`.
 */
export async function retryFailedClaims(beatId?: string): Promise<{ retried: number; skippedClosed: number }> {
  // Given-up claims stay failed: the admin chose to let the BEAT close without them
  const notGivenUp = sql`coalesce(${beatClaims.failReason}, '') <> ${BEAT_GIVEN_UP}`
  const scope = (id: string) => and(eq(beatClaims.status, 'failed'), eq(beatClaims.beatId, id), notGivenUp)
  const ids = await db.selectDistinct({ id: beatClaims.beatId }).from(beatClaims)
    .where(and(eq(beatClaims.status, 'failed'), notGivenUp, beatId ? eq(beatClaims.beatId, beatId) : undefined))
  let retried = 0
  let skippedClosed = 0
  for (const { id } of ids) {
    // Under the BEAT's lock, as a close's insert: either the close is recorded first (and this sees it in flight), or
    // these claims are back to claimed first (and the close's insert sees them and waits)
    await db.transaction(async (tx) => {
      await lockBeat(tx, id)
      // A retired BEAT (on a replaced contract, I-2) is never retried: like a closed one, its claims stay failed
      const [b] = await tx.select({ chain: beats.chain, contractAddress: beats.contractAddress }).from(beats).where(eq(beats.id, id))
      const [shut] = b && beatRetired(b) ? [{ id }] : await tx.select({ id: beats.id }).from(beats).where(and(eq(beats.id, id), or(
        isNotNull(beats.closedOnChainAt),
        sql`exists (select 1 from beat_mint_batches m where m.beat_id = ${beats.id} and m.kind = 'close' and m.status in ('sending', 'sent'))`,
      )))
      if (shut) {
        const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(beatClaims).where(scope(id))
        skippedClosed += n?.n ?? 0
        return
      }
      const rows = await tx.update(beatClaims).set({ status: 'claimed', failReason: null }).where(scope(id)).returning({ id: beatClaims.id })
      retried += rows.length
    })
  }
  return { retried, skippedClosed }
}

/**
 * The admin's give-up: an ended BEAT past its claim grace that is held open by claims failed for a retryable reason gets
 * those claims marked `given_up` (final), so the next tick closes it. Under the BEAT's lock, as retry and a close's
 * insert. 404 for an unknown BEAT, 409 `too_early` unless it has ended and its grace is over.
 */
export async function giveUpFailedClaims(beatId: string, now: Date): Promise<{ givenUp: number }> {
  return db.transaction(async (tx) => {
    await lockBeat(tx, beatId)
    const [row] = await tx.select({ status: beats.status, endsAt: beats.endsAt, chain: beats.chain, contractAddress: beats.contractAddress }).from(beats).where(eq(beats.id, beatId))
    if (!row) throw new BeatError(404, 'not_found', 'BEAT not found.')
    if (beatRetired(row)) throw new BeatError(409, 'retired', "This BEAT is on an earlier contract, so Virvi no longer sends or closes it.")
    if (row.status !== 'ended' || row.endsAt.getTime() + BEAT_CLAIM_GRACE_MS > now.getTime()) {
      throw new BeatError(409, 'too_early', 'Only a BEAT that ended and is past its claim grace can be closed this way.')
    }
    const rows = await tx.update(beatClaims).set({ failReason: BEAT_GIVEN_UP })
      .where(and(eq(beatClaims.beatId, beatId), retryableFailed)).returning({ id: beatClaims.id })
    console.log(`[beats] BEAT ${beatId}: an admin gave up on ${rows.length} failed claims`)
    return { givenUp: rows.length }
  })
}

let holdingsProvider: { chain: BeatChain; url: string; provider: JsonRpcProvider } | null = null
let baseHoldingsProvider: { url: string; provider: JsonRpcProvider } | null = null
/** Brings the holdings index up to date for the configured chain + any Base custom contracts (LIV-247). */
async function runHoldingsIndex(): Promise<void> {
  const chain = config.beats.chain
  const url = config.beats.rpc[chain]
  if (!config.beats.enabled || !url) return
  if (!holdingsProvider || holdingsProvider.chain !== chain || holdingsProvider.url !== url) {
    const network = new Network(chain, BEAT_CHAIN_INFO[chain].chainId)
    holdingsProvider = { chain, url, provider: new JsonRpcProvider(url, network, { staticNetwork: network, cacheTimeout: -1 }) }
  }
  await indexBeatHoldings(chain, rpcLogReader(holdingsProvider.provider))

  // Also index customer-owned / imported attendance token contracts deployed on Base when on mainnet
  if (chain === 'polygon') {
    const baseUrl = config.contracts.rpc.base
    if (baseUrl) {
      if (!baseHoldingsProvider || baseHoldingsProvider.url !== baseUrl) {
        const net = new Network('base', 8453)
        baseHoldingsProvider = { url: baseUrl, provider: new JsonRpcProvider(baseUrl, net, { staticNetwork: net, cacheTimeout: -1 }) }
      }
      await indexBeatHoldings('base', rpcLogReader(baseHoldingsProvider.provider)).catch((err) => {
        console.error('[beats] base custom holdings index failed:', safeErr(err))
      })
    }
  }
}

/** Runs the tick every BEAT_JOB_EVERY_MS (the first 30 s after boot). Returns a stopper. */
export function startBeatJobs(): () => void {
  let running = false
  const run = async () => {
    if (running) return
    running = true
    try {
      await runBeatTick(new Date())
    } catch (err) {
      console.error('[beats] minting tick failed:', safeErr(err))
    }
    try {
      await runHoldingsIndex()
    } catch (err) {
      console.error('[beats] holdings index failed:', safeErr(err))
    } finally {
      running = false
    }
  }
  const every = setInterval(run, BEAT_JOB_EVERY_MS)
  every.unref()
  const first = setTimeout(run, 30_000)
  first.unref()
  return () => { clearInterval(every); clearTimeout(first) }
}
