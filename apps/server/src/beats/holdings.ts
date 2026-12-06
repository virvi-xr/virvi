import { Interface, ZeroAddress, type JsonRpcProvider } from 'ethers'
import { and, eq, isNotNull, sql } from 'drizzle-orm'
import { BEAT_CHAIN_INFO, type BeatChain } from '@virvixr/shared'
import { db } from '../db/connection.js'
import { beatClaims, beatContracts, beatHoldings, beatIndexCursors, beats } from '../db/schema.js'
import { BEAT_REISSUED_TOPIC, beatInterface } from './chain.js'
import { isRangeRefused, smallerRange } from '../services/log-ranges.js'

/**
 * Who holds each BEAT (LIV-185): beat_holdings is built from the BEAT contract's ERC-1155 transfer logs, read in
 * chunks up to the chain's confirmations behind the head, so a reorg never needs undoing. Wallets and contracts are
 * stored lower case; the zero address is never a holder, and a balance of 0 has no row.
 */

export type BeatTransfer = { contract: string; tokenId: bigint; from: string; to: string; value: bigint; blockNumber: number }

/** A `Reissued` log: the contract keeps the old wallet's balance, so the old wallet's row is marked as replaced. */
export type BeatReissue = { kind: 'reissue'; contract: string; tokenId: bigint; from: string; to: string; blockNumber: number }
export type BeatEvent = BeatTransfer | BeatReissue

export interface BeatLogReader {
  latestBlock(): Promise<number>
  /** Transfers and reissues, in block and log order. */
  transfers(contract: string, fromBlock: number, toBlock: number): Promise<BeatEvent[]>
  /** The block a transaction is in, or null when it isn't found. */
  txBlock(hash: string): Promise<number | null>
}

export const INDEX_CHUNK_BLOCKS = 2000
export const MAX_CHUNKS_PER_RUN = 20
/** Postgres `bigint` (int8) upper bound; external ERC-721/1155 contracts can use 256-bit token IDs. */
const MAX_PG_BIGINT = (1n << 63n) - 1n

const SINGLE_TOPIC = beatInterface.getEvent('TransferSingle')!.topicHash
const BATCH_TOPIC = beatInterface.getEvent('TransferBatch')!.topicHash
const ERC721_TRANSFER_IFACE = new Interface(['event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)'])
const ERC721_TRANSFER_TOPIC = ERC721_TRANSFER_IFACE.getEvent('Transfer')!.topicHash

export function rpcLogReader(provider: JsonRpcProvider): BeatLogReader {
  return {
    latestBlock: () => provider.getBlockNumber(),
    async txBlock(hash) {
      return (await provider.getTransactionReceipt(hash))?.blockNumber ?? null
    },
    async transfers(contract, fromBlock, toBlock) {
      const logs = await provider.getLogs({
        address: contract,
        fromBlock,
        toBlock,
        topics: [[SINGLE_TOPIC, BATCH_TOPIC, BEAT_REISSUED_TOPIC, ERC721_TRANSFER_TOPIC]],
      })
      const out: BeatEvent[] = []
      for (const log of logs) {
        // ERC-721 Transfer has 4 indexed topics (sig + from + to + tokenId), distinguishing it from ERC-20 Transfer (3 topics)
        if (log.topics[0] === ERC721_TRANSFER_TOPIC && log.topics.length === 4) {
          let parsed721: ReturnType<Interface['parseLog']> = null
          try {
            parsed721 = ERC721_TRANSFER_IFACE.parseLog({ topics: [...log.topics], data: log.data })
          } catch {
            continue
          }
          if (parsed721) {
            out.push({
              contract: log.address.toLowerCase(),
              from: String(parsed721.args.from),
              to: String(parsed721.args.to),
              blockNumber: log.blockNumber,
              tokenId: BigInt(parsed721.args.tokenId),
              value: 1n,
            })
          }
          continue
        }
        let parsed: ReturnType<Interface['parseLog']> = null
        try {
          parsed = beatInterface.parseLog({ topics: [...log.topics], data: log.data })
        } catch {
          continue
        }
        if (!parsed) continue
        const base = { contract: log.address.toLowerCase(), from: String(parsed.args.from), to: String(parsed.args.to), blockNumber: log.blockNumber }
        if (parsed.name === 'Reissued') {
          out.push({ ...base, kind: 'reissue', tokenId: BigInt(parsed.args.id) })
        } else if (parsed.name === 'TransferSingle') {
          out.push({ ...base, tokenId: BigInt(parsed.args.id), value: BigInt(parsed.args.value) })
        } else if (parsed.name === 'TransferBatch') {
          const ids = parsed.args.ids as bigint[]
          const values = parsed.args[4] as bigint[]
          const count = Math.min(ids.length, values.length)
          for (let i = 0; i < count; i++) {
            out.push({ ...base, tokenId: BigInt(ids[i]), value: BigInt(values[i]) })
          }
        }
      }
      return out
    },
  }
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

async function applyIn(tx: Tx, chain: BeatChain, transfers: BeatEvent[]): Promise<void> {
  for (const t of transfers) {
    // External ERC-721/1155 contracts may use 256-bit token IDs that exceed Postgres signed int8; skip cleanly
    // instead of rolling back the whole block chunk and wedging the indexer cursor.
    if (t.tokenId < 0n || t.tokenId > MAX_PG_BIGINT) continue
    if ('kind' in t) {
      await tx.update(beatHoldings).set({ replacedBy: t.to.toLowerCase() })
        .where(and(eq(beatHoldings.chain, chain), eq(beatHoldings.contract, t.contract.toLowerCase()), eq(beatHoldings.tokenId, t.tokenId), eq(beatHoldings.wallet, t.from.toLowerCase())))
      continue
    }
    if (t.value <= 0n) continue
    const contract = t.contract.toLowerCase()
    const from = t.from.toLowerCase()
    const to = t.to.toLowerCase()
    if (from !== ZeroAddress) {
      await tx.update(beatHoldings)
        .set({ balance: sql`${beatHoldings.balance} - ${t.value.toString()}::numeric`, updatedBlock: t.blockNumber })
        .where(and(eq(beatHoldings.chain, chain), eq(beatHoldings.contract, contract), eq(beatHoldings.tokenId, t.tokenId), eq(beatHoldings.wallet, from)))
      await tx.delete(beatHoldings)
        .where(and(eq(beatHoldings.chain, chain), eq(beatHoldings.contract, contract), eq(beatHoldings.tokenId, t.tokenId), eq(beatHoldings.wallet, from), sql`${beatHoldings.balance} <= 0`))
    }
    if (to !== ZeroAddress) {
      await tx.insert(beatHoldings)
        .values({ chain, contract, tokenId: t.tokenId, wallet: to, balance: t.value.toString(), updatedBlock: t.blockNumber })
        .onConflictDoUpdate({
          target: [beatHoldings.chain, beatHoldings.contract, beatHoldings.tokenId, beatHoldings.wallet],
          set: { balance: sql`${beatHoldings.balance} + ${t.value.toString()}::numeric`, updatedBlock: t.blockNumber },
        })
    }
  }
}

/** Applies transfers in order, in one transaction. */
export async function applyTransfers(chain: BeatChain, transfers: BeatEvent[]): Promise<void> {
  await db.transaction((tx) => applyIn(tx, chain, transfers))
}

/**
 * Brings beat_holdings up to the chain's head minus its confirmations, for every contract that has a BEAT created on
 * chain. A contract's first run starts at the earliest block among its BEATs' create transactions (hashes that don't
 * resolve are ignored; skipped this round when none resolve, never read from block 0). Each chunk and its cursor move are one transaction.
 */
const CONFIRMATIONS_BY_CHAIN: Record<string, number> = {
  'polygon-amoy': BEAT_CHAIN_INFO['polygon-amoy'].confirmations,
  polygon: BEAT_CHAIN_INFO.polygon.confirmations,
  base: 10,
}

export async function indexBeatHoldings(chain: BeatChain | 'base', reader: BeatLogReader): Promise<{ contracts: number; transfers: number; toBlock: number | null }> {
  const contractExpr = sql<string>`lower(${beats.contractAddress})`
  const fromBeats = chain === 'base'
    ? []
    : (await db.selectDistinct({ contract: contractExpr })
        .from(beats)
        .where(and(eq(beats.chain, chain), isNotNull(beats.tokenId), isNotNull(beats.contractAddress)))).map((r) => r.contract)
  // Also include customer-owned branded & imported external contracts on this chain (LIV-247)
  const fromCustom = (await db.selectDistinct({ contract: beatContracts.addressLower })
    .from(beatContracts)
    .innerJoin(beats, eq(beats.customContractId, beatContracts.id))
    .where(eq(beatContracts.chain, chain))).map((r) => r.contract)
  const contracts = [...new Set([...fromBeats, ...fromCustom])]
  if (contracts.length === 0) return { contracts: 0, transfers: 0, toBlock: null }

  const safeHead = (await reader.latestBlock()) - (CONFIRMATIONS_BY_CHAIN[chain] ?? 10)
  let indexed = 0
  let failed = 0
  let lastErr: unknown = null
  let total = 0
  let lastTo: number | null = null

  for (const contract of contracts) {
    // One contract's failure (a bad create tx, an RPC error on its logs) is logged and leaves the others to run
    try {
      const r = await indexContract(chain, reader, contract, safeHead)
      if (!r) continue
      indexed++
      total += r.transfers
      if (r.toBlock !== null) lastTo = lastTo === null ? r.toBlock : Math.max(lastTo, r.toBlock)
    } catch (err) {
      failed++
      lastErr = err
      console.error(`[beats] ${chain} holdings index failed for ${contract}:`, err instanceof Error ? err.message : err)
    }
  }
  // Every contract failing is an outage, not one bad contract: the sweep should see it, with the real error
  if (failed > 0 && failed === contracts.length) throw lastErr
  return { contracts: indexed, transfers: total, toBlock: lastTo }
}

/** One contract's catch-up; null when it has no resolvable start block yet. */
async function indexContract(chain: BeatChain | 'base', reader: BeatLogReader, contract: string, safeHead: number): Promise<{ transfers: number; toBlock: number | null } | null> {
  let total = 0
  let lastTo: number | null = null
  const [cursor] = await db.select().from(beatIndexCursors).where(and(eq(beatIndexCursors.chain, chain as BeatChain), eq(beatIndexCursors.contract, contract)))
  let last: number
  if (cursor) {
    last = cursor.lastBlock
  } else {
    // Shared/branded contracts start at earliest created_on_chain_tx; imported external contracts start at earliest dispensed mint_tx.
    const creates = await db.select({ id: beats.id, tx: beats.createdOnChainTx }).from(beats)
      .where(and(isNotNull(beats.createdOnChainTx), sql`lower(${beats.contractAddress}) = ${contract}`))
    const dispensed = await db.select({ id: beatClaims.beatId, tx: beatClaims.mintTx }).from(beatClaims)
      .innerJoin(beats, eq(beats.id, beatClaims.beatId))
      .where(and(isNotNull(beatClaims.mintTx), sql`lower(${beats.contractAddress}) = ${contract}`))
      .limit(5)
    let block: number | null = null
    for (const c of [...creates, ...dispensed]) {
      const b = c.tx ? await reader.txBlock(c.tx) : null
      if (b === null) {
        console.warn(`[beats] ${chain} start tx for BEAT ${c.id} not found; ignoring it for the start block`)
        continue
      }
      block = block === null ? b : Math.min(block, b)
    }
    if (block === null) return null
    last = block - 1
  }
  // The range that last worked in this run, so a capped provider is asked for 2000 blocks once per run, not per chunk
  let size = INDEX_CHUNK_BLOCKS
  for (let chunk = 0; chunk < MAX_CHUNKS_PER_RUN; chunk++) {
    let toBlock = Math.min(last + size, safeHead)
    if (toBlock <= last) break
    let transfers: BeatEvent[]
    for (;;) {
      try {
        transfers = await reader.transfers(contract, last + 1, toBlock)
        break
      } catch (err) {
        const smaller = smallerRange(size)
        if (smaller === null || !isRangeRefused(err)) throw err
        size = smaller
        toBlock = Math.min(last + size, safeHead)
      }
    }
    // The cursor row is the lock: a run that finds it moved since it read it (another instance applied this chunk) stops.
    const moved = await db.transaction(async (tx) => {
      await tx.insert(beatIndexCursors).values({ chain: chain as BeatChain, contract, lastBlock: last }).onConflictDoNothing()
      const [row] = await tx.select().from(beatIndexCursors)
        .where(and(eq(beatIndexCursors.chain, chain as BeatChain), eq(beatIndexCursors.contract, contract))).for('update')
      if (row.lastBlock !== last) return true
      await applyIn(tx, chain as BeatChain, transfers)
      await tx.update(beatIndexCursors).set({ lastBlock: toBlock, updatedAt: sql`now()` })
        .where(and(eq(beatIndexCursors.chain, chain as BeatChain), eq(beatIndexCursors.contract, contract)))
      return false
    })
    if (moved) break
    total += transfers.length
    last = toBlock
    lastTo = toBlock
  }
  return { transfers: total, toBlock: lastTo }
}
