import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import { Contract, Interface, getAddress } from 'ethers'
import { db } from '../db/connection.js'
import { beatClaims, beatContracts, beats } from '../db/schema.js'
import { BeatError } from './errors.js'
import { assertBeatHost, type BeatCaller } from './service.js'
import { getCustomBeatProvider, type CustomBeatChain } from './custom-contracts.js'

const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/
const MAX_TX_HASHES = 50
const MAX_ONCHAIN_SCAN = 200

const RECONCILE_ABI = [
  'function exists(uint256 id) view returns (bool)',
  'function minted(uint256 id, address account) view returns (bool)',
  'function balanceOf(address account, uint256 id) view returns (uint256)',
  'function balanceOf(address owner) view returns (uint256)',
  'event BeatCreated(uint256 indexed id, bool tradeable)',
  'event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)',
  'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)',
] as const

const reconcileIface = new Interface(RECONCILE_ABI)

export interface ReconcileIndependentResult {
  beatId: string
  contractAddress: string
  chain: string
  reconciled: number
  alreadyMinted: number
  stillPending: number
  createdOnChain: boolean
  verifiedTxHashes: string[]
  unmatchedTxHashes: Array<{ txHash: string; reason: string }>
}

/**
 * LIV-251: Reconciles BEAT tokens issued independently by the organizer during a Virvi outage.
 * Never trusts client-supplied status or recipient lists — verifies every transaction receipt
 * and/or live contract ownership state directly on-chain before marking claims as `minted`.
 */
export async function reconcileIndependentBeatMints(
  caller: BeatCaller,
  beatId: string,
  rawBody: Record<string, unknown>,
): Promise<ReconcileIndependentResult> {
  await assertBeatHost(caller, beatId)

  const beat = await db.query.beats.findFirst({ where: eq(beats.id, beatId) })
  if (!beat) throw new BeatError(404, 'not_found', 'BEAT not found.')
  if (beat.status === 'draft' || beat.status === 'cancelled') {
    throw new BeatError(409, 'invalid_beat_status', 'Only paid, live or ended BEATs can be reconciled.')
  }

  const customContract = beat.customContractId
    ? await db.query.beatContracts.findFirst({ where: eq(beatContracts.id, beat.customContractId) })
    : null

  const contractAddress = customContract?.address ?? beat.contractAddress
  if (!contractAddress) {
    throw new BeatError(409, 'no_contract', 'This BEAT does not have a contract address configured yet.')
  }
  const chain: CustomBeatChain = (customContract?.chain ?? beat.chain) as CustomBeatChain
  const standard = customContract?.standard ?? 'erc1155'
  const hasMintedGuard =
    customContract?.capabilities?.hasOnChainMintedGuard ??
    (!customContract || customContract.origin === 'virvi_branded')

  const tokenIdStr =
    beat.externalTokenId ??
    customContract?.defaultTokenId ??
    (beat.tokenId !== null && beat.tokenId !== undefined ? String(beat.tokenId) : null)
  const tokenIdBigInt = tokenIdStr !== null && /^\d+$/.test(tokenIdStr) ? BigInt(tokenIdStr) : null

  // Collect tx hashes from either `txHashes` or a `virvi-mint` receipt object
  const txHashSet = new Set<string>()
  const receiptObj = rawBody.receipt && typeof rawBody.receipt === 'object' ? (rawBody.receipt as Record<string, unknown>) : null
  if (receiptObj) {
    if (typeof receiptObj.beatId === 'string' && receiptObj.beatId !== beat.id) {
      throw new BeatError(400, 'receipt_beat_mismatch', 'That receipt belongs to a different BEAT.')
    }
    if (Array.isArray(receiptObj.transactions)) {
      for (const tx of receiptObj.transactions) {
        if (tx && typeof tx === 'object' && typeof (tx as Record<string, unknown>).txHash === 'string') {
          const h = String((tx as Record<string, unknown>).txHash).trim()
          if (TX_HASH_RE.test(h)) txHashSet.add(h.toLowerCase())
        }
      }
    }
  }
  if (Array.isArray(rawBody.txHashes)) {
    for (const raw of rawBody.txHashes) {
      if (typeof raw !== 'string') continue
      const h = raw.trim()
      if (!TX_HASH_RE.test(h)) {
        throw new BeatError(400, 'invalid_tx_hash', `Invalid transaction hash: ${h}`)
      }
      txHashSet.add(h.toLowerCase())
    }
  }
  if (txHashSet.size > MAX_TX_HASHES) {
    throw new BeatError(400, 'too_many_tx_hashes', `At most ${MAX_TX_HASHES} transaction hashes can be verified per request.`)
  }

  const checkOnChain = rawBody.checkOnChain === true || txHashSet.size === 0
  const provider = getCustomBeatProvider(chain)
  const contractLower = contractAddress.toLowerCase()

  const verifiedTxHashes: string[] = []
  const unmatchedTxHashes: Array<{ txHash: string; reason: string }> = []
  const mintProofByWallet = new Map<string, { txHash: string; mintedAt: Date }>()
  let createdTxHash: string | null = null
  let createdAt: Date | null = null

  const blockTimeCache = new Map<number, Date>()
  const blockTimestamp = async (blockNumber: number): Promise<Date> => {
    const cached = blockTimeCache.get(blockNumber)
    if (cached) return cached
    const blk = await provider.getBlock(blockNumber).catch(() => null)
    const d = blk?.timestamp ? new Date(Number(blk.timestamp) * 1000) : new Date()
    blockTimeCache.set(blockNumber, d)
    return d
  }

  for (const txHash of txHashSet) {
    const txReceipt = await provider.getTransactionReceipt(txHash).catch(() => null)
    if (!txReceipt) {
      unmatchedTxHashes.push({ txHash, reason: 'not_found' })
      continue
    }
    if (txReceipt.status !== 1) {
      unmatchedTxHashes.push({ txHash, reason: 'reverted' })
      continue
    }

    let matchedAny = false
    const blockTime = await blockTimestamp(Number(txReceipt.blockNumber))
    for (const log of txReceipt.logs ?? []) {
      if (String(log.address ?? '').toLowerCase() !== contractLower) continue
      try {
        const parsed = reconcileIface.parseLog({ topics: [...log.topics], data: log.data })
        if (!parsed) continue
        if (parsed.name === 'BeatCreated') {
          if (tokenIdBigInt === null || BigInt(parsed.args.id) === tokenIdBigInt) {
            createdTxHash = txReceipt.hash
            createdAt = blockTime
            matchedAny = true
          }
        } else if (parsed.name === 'TransferSingle') {
          if (tokenIdBigInt === null || BigInt(parsed.args.id) === tokenIdBigInt) {
            const toLower = getAddress(String(parsed.args.to)).toLowerCase()
            if (!mintProofByWallet.has(toLower)) {
              mintProofByWallet.set(toLower, { txHash: txReceipt.hash, mintedAt: blockTime })
            }
            matchedAny = true
          }
        } else if (parsed.name === 'Transfer' && log.topics.length === 4) {
          const toLower = getAddress(String(parsed.args.to)).toLowerCase()
          if (!mintProofByWallet.has(toLower)) {
            mintProofByWallet.set(toLower, { txHash: txReceipt.hash, mintedAt: blockTime })
          }
          matchedAny = true
        }
      } catch {
        // Ignore unrelated logs on the same contract
      }
    }

    if (matchedAny) verifiedTxHashes.push(txReceipt.hash)
    else unmatchedTxHashes.push({ txHash, reason: 'no_matching_contract_events' })
  }

  // Record on-chain BEAT creation if observed offline
  let createdOnChain = Boolean(beat.createdOnChainAt)
  if (!createdOnChain && createdTxHash) {
    await db
      .update(beats)
      .set({
        contractAddress: beat.contractAddress ?? contractAddress,
        createdOnChainTx: beat.createdOnChainTx ?? createdTxHash,
        createdOnChainAt: createdAt ?? new Date(),
        updatedAt: new Date(),
      })
      .where(eq(beats.id, beat.id))
    createdOnChain = true
  } else if (!createdOnChain && checkOnChain && hasMintedGuard && tokenIdBigInt !== null) {
    const reader = new Contract(contractAddress, RECONCILE_ABI, provider)
    const existsNow = await reader.exists(tokenIdBigInt).catch(() => false)
    if (existsNow) {
      await db
        .update(beats)
        .set({
          contractAddress: beat.contractAddress ?? contractAddress,
          createdOnChainAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(beats.id, beat.id))
      createdOnChain = true
    }
  }

  // Load all non-deleted claims with a wallet for this BEAT
  const claims = await db
    .select()
    .from(beatClaims)
    .where(and(eq(beatClaims.beatId, beat.id), eq(beatClaims.deleteRequested, false), isNotNull(beatClaims.wallet)))

  let reconciled = 0
  let alreadyMinted = 0
  let scanned = 0
  const reader = checkOnChain ? new Contract(contractAddress, RECONCILE_ABI, provider) : null
  const now = new Date()

  for (const claim of claims) {
    if (!claim.wallet) continue
    if (claim.status === 'minted') {
      alreadyMinted++
      continue
    }
    if (claim.status !== 'claimed' && claim.status !== 'minting' && claim.status !== 'failed') {
      continue
    }

    const walletLower = claim.wallet.toLowerCase()
    const proof = mintProofByWallet.get(walletLower)
    if (proof) {
      await db
        .update(beatClaims)
        .set({
          status: 'minted',
          mintTx: proof.txHash,
          mintedAt: proof.mintedAt,
          failReason: null,
        })
        .where(and(eq(beatClaims.id, claim.id), inArray(beatClaims.status, ['claimed', 'minting', 'failed'])))
      reconciled++
      continue
    }

    if (reader && scanned < MAX_ONCHAIN_SCAN) {
      scanned++
      let holdsOnChain = false
      if (hasMintedGuard && tokenIdBigInt !== null) {
        holdsOnChain = await reader.minted(tokenIdBigInt, claim.wallet).catch(() => false)
      } else if (standard === 'erc1155' && tokenIdBigInt !== null) {
        const bal: bigint = await reader['balanceOf(address,uint256)'](claim.wallet, tokenIdBigInt).catch(() => 0n)
        holdsOnChain = bal > 0n
      } else if (standard === 'erc721') {
        const bal: bigint = await reader['balanceOf(address)'](claim.wallet).catch(() => 0n)
        holdsOnChain = bal > 0n
      }
      if (holdsOnChain) {
        await db
          .update(beatClaims)
          .set({
            status: 'minted',
            mintedAt: now,
            failReason: null,
          })
          .where(and(eq(beatClaims.id, claim.id), inArray(beatClaims.status, ['claimed', 'minting', 'failed'])))
        reconciled++
      }
    }
  }

  const remaining = await db
    .select({ id: beatClaims.id })
    .from(beatClaims)
    .where(
      and(
        eq(beatClaims.beatId, beat.id),
        eq(beatClaims.deleteRequested, false),
        inArray(beatClaims.status, ['claimed', 'minting', 'failed']),
      ),
    )

  return {
    beatId: beat.id,
    contractAddress,
    chain,
    reconciled,
    alreadyMinted,
    stillPending: remaining.length,
    createdOnChain,
    verifiedTxHashes,
    unmatchedTxHashes,
  }
}
