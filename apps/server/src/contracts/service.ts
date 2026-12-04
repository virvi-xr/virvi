import { randomBytes } from 'node:crypto'
import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import QRCode from 'qrcode'
import { db } from '../db/connection.js'
import {
  identities,
  identityBindings,
  splitContractPayments,
  splitContractRecipients,
  splitContracts,
  userAuthMethods,
} from '../db/schema.js'
import {
  contractsChainClient,
  type SplitHistoryEvent,
  type TokenBalanceView,
  type WaterfallNonPaybackBalance,
  type WaterfallOnChainState,
} from './chain-client.js'
import {
  PUSH_SPLIT_FACTORY_V2_2,
  SPLIT_CHAIN_META,
  WATERFALL_MODULE_FACTORY,
  explorerAddressUrl,
  explorerTxUrl,
  isSplitChain,
  type SplitChain,
} from './chains.js'
import { splitDeployQuote } from './payments.js'
import {
  ContractsError,
  buildSplitV2Params,
  computeSplitHash,
  encodePushDistribute,
  encodeRecoverNonWaterfallFunds,
  encodeWaterfallFunds,
  formatBpsAsPercent,
  validateSplitRecipients,
  validateWaterfallConfig,
  type NormalizedWaterfallConfig,
  type RawRecipientInput,
} from './validation.js'

/**
 * Virvi Contracts & Revenue-Sharing Split service (LIV-164).
 */

export interface SplitRecipientView {
  id: string
  position: number
  address: string
  inputLabel: string
  resolvedSource: 'address' | 'dcl' | 'ens'
  percentBps: number
  percentDisplay: string
}

export interface WaterfallMetadataView {
  factoryAddress: string
  address: string | null
  txHash: string | null
  blockNumber: number | null
  explorerAddressUrl: string | null
  explorerTxUrl: string | null
  splitsAppUrl: string | null
  paybackRecipient: string
  paybackInputLabel: string
  paybackResolvedSource: 'address' | 'dcl' | 'ens'
  paybackTokenAddress: string
  paybackTokenSymbol: string
  paybackTokenDecimals: number
  paybackAmountWei: string
  paybackAmountDisplay: string
  isPaybackRecipient: boolean
}

export interface SplitContractSummary {
  id: string
  kind: 'split' | 'waterfall'
  name: string
  description: string
  chain: SplitChain
  chainId: number
  chainLabel: string
  isTestnet: boolean
  protocol: string
  factoryAddress: string
  contractAddress: string | null
  /** The address senders should pay: waterfallAddress for waterfalls, contractAddress for plain splits. */
  primaryAddress: string | null
  primaryExplorerUrl: string | null
  splitHash: string | null
  status: 'draft' | 'payment_pending' | 'deploying' | 'deployed' | 'failed'
  distributionIncentive: number
  deployTxHash: string | null
  deployBlockNumber: number | null
  deployError: string | null
  deployedAt: string | null
  createdAt: string
  explorerAddressUrl: string | null
  explorerTxUrl: string | null
  role: 'owner' | 'recipient' | 'both'
  myShareBps: number | null
  mySharePercent: string | null
  isPaybackRecipient: boolean
  recipientsCount: number
  recipients: SplitRecipientView[]
  waterfall: WaterfallMetadataView | null
  quote: ReturnType<typeof splitDeployQuote>
}

export interface SplitContractDetail extends SplitContractSummary {
  qrCodeDataUrl: string | null
  splitsAppUrl: string | null
  splitSplitsAppUrl: string | null
  canRetryDeploy: boolean
  canDelete: boolean
  splitParams: {
    recipients: string[]
    allocations: string[]
    totalAllocation: string
    distributionIncentive: number
  }
}

export interface SplitChainStateView {
  kind: 'split' | 'waterfall'
  contractAddress: string
  primaryAddress: string
  chain: SplitChain
  chainId: number
  balances: Array<
    TokenBalanceView & {
      distributeCalldata: string
    }
  >
  waterfall:
    | (Omit<WaterfallOnChainState, 'nonPaybackBalances'> & {
        distributeCalldata: string
        nonPaybackBalances: Array<
          WaterfallNonPaybackBalance & {
            recoverCalldata: string
          }
        >
      })
    | null
  history: SplitHistoryEvent[]
}

/** Finds all lowercased Ethereum wallet addresses verified for a Virvi account (linked wallets in user_auth_methods + Virvi Proof Ethereum bindings). */
export async function getUserKnownWalletsLower(userId: string): Promise<string[]> {
  const wallets = new Set<string>()
  const walletAuthRows = await db
    .select({ identifier: userAuthMethods.identifier })
    .from(userAuthMethods)
    .where(and(eq(userAuthMethods.userId, userId), eq(userAuthMethods.type, 'wallet')))
  for (const row of walletAuthRows) {
    if (row.identifier && /^0x[0-9a-fA-F]{40}$/.test(row.identifier)) {
      wallets.add(row.identifier.toLowerCase())
    }
  }

  const userIdentities = await db
    .select({ id: identities.id })
    .from(identities)
    .where(eq(identities.ownerUserId, userId))
  if (userIdentities.length > 0) {
    const bindings = await db
      .select({ externalId: identityBindings.externalId })
      .from(identityBindings)
      .where(
        and(
          inArray(identityBindings.identityId, userIdentities.map((i) => i.id)),
          eq(identityBindings.kind, 'ethereum'),
          eq(identityBindings.status, 'active'),
        ),
      )
    for (const b of bindings) {
      if (/^0x[0-9a-fA-F]{40}$/.test(b.externalId)) {
        wallets.add(b.externalId.toLowerCase())
      }
    }
  }
  return [...wallets]
}

function formatSummary(
  row: typeof splitContracts.$inferSelect,
  recipients: Array<typeof splitContractRecipients.$inferSelect>,
  viewerUserId: string,
  viewerWalletsLower: Set<string>,
): SplitContractSummary {
  const meta = SPLIT_CHAIN_META[row.chain]
  const isOwner = row.ownerId === viewerUserId
  const matchedRec = recipients.find((r) => viewerWalletsLower.has(r.addressLower))
  const isPaybackRecipient = Boolean(
    row.kind === 'waterfall' && row.paybackRecipientLower && viewerWalletsLower.has(row.paybackRecipientLower),
  )
  const isRecipient = Boolean(matchedRec) || isPaybackRecipient
  const role: 'owner' | 'recipient' | 'both' = isOwner && isRecipient ? 'both' : isOwner ? 'owner' : 'recipient'

  const isWaterfall = row.kind === 'waterfall'
  const primaryAddress = isWaterfall ? row.waterfallAddress : row.contractAddress
  const primaryExplorerUrl = primaryAddress ? explorerAddressUrl(row.chain, primaryAddress) : null

  const waterfall: WaterfallMetadataView | null = isWaterfall && row.paybackRecipient
    ? {
        factoryAddress: row.waterfallFactoryAddress ?? WATERFALL_MODULE_FACTORY,
        address: row.waterfallAddress,
        txHash: row.waterfallTxHash,
        blockNumber: row.waterfallBlockNumber,
        explorerAddressUrl: row.waterfallAddress ? explorerAddressUrl(row.chain, row.waterfallAddress) : null,
        explorerTxUrl: row.waterfallTxHash ? explorerTxUrl(row.chain, row.waterfallTxHash) : null,
        splitsAppUrl: row.waterfallAddress
          ? `https://app.splits.org/accounts/${row.waterfallAddress}/?chainId=${meta.chainId}`
          : null,
        paybackRecipient: row.paybackRecipient,
        paybackInputLabel: row.paybackInputLabel,
        paybackResolvedSource: row.paybackResolvedSource,
        paybackTokenAddress: row.paybackTokenAddress ?? '',
        paybackTokenSymbol: row.paybackTokenSymbol ?? '',
        paybackTokenDecimals: row.paybackTokenDecimals ?? 18,
        paybackAmountWei: row.paybackAmountWei ?? '0',
        paybackAmountDisplay: row.paybackAmountDisplay ?? '0',
        isPaybackRecipient,
      }
    : null

  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    description: row.description,
    chain: row.chain,
    chainId: meta.chainId,
    chainLabel: meta.label,
    isTestnet: meta.testnet,
    protocol: row.protocol,
    factoryAddress: row.factoryAddress,
    contractAddress: row.contractAddress,
    primaryAddress,
    primaryExplorerUrl,
    splitHash: row.splitHash,
    status: row.status,
    distributionIncentive: row.distributionIncentive,
    deployTxHash: row.deployTxHash,
    deployBlockNumber: row.deployBlockNumber,
    deployError: row.deployError,
    deployedAt: row.deployedAt ? row.deployedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    explorerAddressUrl: row.contractAddress ? explorerAddressUrl(row.chain, row.contractAddress) : null,
    explorerTxUrl: row.deployTxHash ? explorerTxUrl(row.chain, row.deployTxHash) : null,
    role,
    myShareBps: matchedRec ? matchedRec.percentBps : null,
    mySharePercent: matchedRec ? formatBpsAsPercent(matchedRec.percentBps) : null,
    isPaybackRecipient,
    recipientsCount: recipients.length,
    recipients: recipients.map((r) => ({
      id: r.id,
      position: r.position,
      address: r.address,
      inputLabel: r.inputLabel,
      resolvedSource: r.resolvedSource,
      percentBps: r.percentBps,
      percentDisplay: formatBpsAsPercent(r.percentBps),
    })),
    waterfall,
    quote: splitDeployQuote(row.chain, row.kind),
  }
}

export interface CreateDraftSplitInput {
  kind?: unknown
  name: unknown
  description?: unknown
  chain?: unknown
  recipients: unknown
  waterfall?: unknown
}

export async function createDraftSplit(ownerId: string, input: CreateDraftSplitInput, isAdmin: boolean): Promise<SplitContractDetail> {
  const kind: 'split' | 'waterfall' = input.kind === undefined || input.kind === 'split'
    ? 'split'
    : input.kind === 'waterfall'
      ? 'waterfall'
      : (() => { throw new ContractsError(400, 'invalid_kind', 'Contract kind must be split or waterfall.') })()

  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (name.length < 2 || name.length > 120) {
    throw new ContractsError(400, 'invalid_name', `Give your ${kind === 'waterfall' ? 'waterfall' : 'split'} contract a name (2 to 120 characters).`)
  }
  const description = typeof input.description === 'string' ? input.description.trim().slice(0, 400) : ''
  const chain: SplitChain = input.chain === undefined ? 'polygon' : isSplitChain(input.chain)
    ? input.chain
    : (() => { throw new ContractsError(400, 'invalid_chain', 'Chain must be polygon, base, or base-sepolia.') })()

  if (SPLIT_CHAIN_META[chain].testnet && !isAdmin) {
    throw new ContractsError(403, 'admin_only_testnet', 'Testnet contracts (Base Sepolia) are restricted to Virvi admins.')
  }

  let wf: NormalizedWaterfallConfig | null = null
  if (kind === 'waterfall') {
    wf = validateWaterfallConfig(chain, input.waterfall)
  }

  const normalized = validateSplitRecipients(input.recipients as RawRecipientInput[])
  const splitParams = buildSplitV2Params(normalized, 0)
  const splitHash = computeSplitHash(splitParams)
  const salt = `0x${randomBytes(32).toString('hex')}`

  const created = await db.transaction(async (tx) => {
    const [contract] = await tx
      .insert(splitContracts)
      .values({
        ownerId,
        kind,
        name,
        description,
        chain,
        protocol: kind === 'waterfall' ? '0xsplits-waterfall-v1+v2.2-push' : '0xsplits-v2.2-push',
        factoryAddress: PUSH_SPLIT_FACTORY_V2_2,
        splitHash,
        salt,
        status: 'draft',
        distributionIncentive: 0,
        waterfallFactoryAddress: wf ? WATERFALL_MODULE_FACTORY : null,
        paybackRecipient: wf?.paybackRecipient ?? null,
        paybackRecipientLower: wf?.paybackRecipientLower ?? null,
        paybackInputLabel: wf?.paybackInputLabel ?? '',
        paybackResolvedSource: wf?.paybackResolvedSource ?? 'address',
        paybackTokenAddress: wf?.paybackTokenAddress ?? null,
        paybackTokenSymbol: wf?.paybackTokenSymbol ?? null,
        paybackTokenDecimals: wf?.paybackTokenDecimals ?? null,
        paybackAmountWei: wf ? wf.paybackAmountWei.toString() : null,
        paybackAmountDisplay: wf?.paybackAmountDisplay ?? null,
      })
      .returning()

    const recipientRows = await tx
      .insert(splitContractRecipients)
      .values(
        normalized.map((r) => ({
          contractId: contract.id,
          position: r.position,
          address: r.address,
          addressLower: r.addressLower,
          inputLabel: r.inputLabel,
          resolvedSource: r.resolvedSource,
          percentBps: r.percentBps,
        })),
      )
      .returning()

    return { contract, recipientRows }
  })

  const viewerWallets = new Set(await getUserKnownWalletsLower(ownerId))
  return buildDetail(created.contract, created.recipientRows, ownerId, viewerWallets, false)
}

async function buildDetail(
  contract: typeof splitContracts.$inferSelect,
  recipients: Array<typeof splitContractRecipients.$inferSelect>,
  viewerUserId: string,
  viewerWalletsLower: Set<string>,
  hasPaidPayment: boolean,
): Promise<SplitContractDetail> {
  const summary = formatSummary(contract, recipients, viewerUserId, viewerWalletsLower)
  const splitTuple = buildSplitV2Params(recipients, contract.distributionIncentive)
  const qrTarget = summary.primaryAddress
  const qrCodeDataUrl = qrTarget
    ? await QRCode.toDataURL(qrTarget, {
        width: 240,
        margin: 2,
        color: { dark: '#0f172a', light: '#ffffff' },
      })
    : null
  const meta = SPLIT_CHAIN_META[contract.chain]
  const splitSplitsAppUrl = contract.contractAddress
    ? `https://app.splits.org/accounts/${contract.contractAddress}/?chainId=${meta.chainId}`
    : null
  const splitsAppUrl = summary.primaryAddress
    ? `https://app.splits.org/accounts/${summary.primaryAddress}/?chainId=${meta.chainId}`
    : null

  return {
    ...summary,
    qrCodeDataUrl,
    splitsAppUrl,
    splitSplitsAppUrl,
    canRetryDeploy: contract.ownerId === viewerUserId && contract.status === 'failed' && hasPaidPayment,
    canDelete: contract.ownerId === viewerUserId && (contract.status === 'draft' || (contract.status === 'failed' && !hasPaidPayment && !contract.contractAddress)),
    splitParams: {
      recipients: splitTuple.recipients,
      allocations: splitTuple.allocations.map((a) => a.toString()),
      totalAllocation: splitTuple.totalAllocation.toString(),
      distributionIncentive: splitTuple.distributionIncentive,
    },
  }
}

export async function listContractsForUser(userId: string): Promise<{
  created: SplitContractSummary[]
  receiving: SplitContractSummary[]
  knownWallets: string[]
}> {
  const knownWallets = await getUserKnownWalletsLower(userId)
  const walletSet = new Set(knownWallets)

  const ownedRows = await db
    .select()
    .from(splitContracts)
    .where(eq(splitContracts.ownerId, userId))
    .orderBy(desc(splitContracts.createdAt))

  let recipientContractIds: string[] = []
  if (knownWallets.length > 0) {
    const [matchedSplitRecs, matchedPayback] = await Promise.all([
      db
        .select({ contractId: splitContractRecipients.contractId })
        .from(splitContractRecipients)
        .where(inArray(splitContractRecipients.addressLower, knownWallets)),
      db
        .select({ contractId: splitContracts.id })
        .from(splitContracts)
        .where(inArray(splitContracts.paybackRecipientLower, knownWallets)),
    ])
    recipientContractIds = [
      ...new Set([
        ...matchedSplitRecs.map((m) => m.contractId),
        ...matchedPayback.map((m) => m.contractId),
      ]),
    ]
  }

  const ownedIds = new Set(ownedRows.map((r) => r.id))
  const extraIds = recipientContractIds.filter((id) => !ownedIds.has(id))
  const receivingRows = extraIds.length > 0
    ? await db
        .select()
        .from(splitContracts)
        .where(and(inArray(splitContracts.id, extraIds), eq(splitContracts.status, 'deployed')))
        .orderBy(desc(splitContracts.deployedAt), desc(splitContracts.createdAt))
    : []

  const allIds = [...ownedRows.map((r) => r.id), ...receivingRows.map((r) => r.id)]
  const allRecipients = allIds.length > 0
    ? await db
        .select()
        .from(splitContractRecipients)
        .where(inArray(splitContractRecipients.contractId, allIds))
        .orderBy(asc(splitContractRecipients.position))
    : []

  const recByContract = new Map<string, Array<typeof splitContractRecipients.$inferSelect>>()
  for (const r of allRecipients) {
    const list = recByContract.get(r.contractId) ?? []
    list.push(r)
    recByContract.set(r.contractId, list)
  }

  const created = ownedRows.map((row) =>
    formatSummary(row, recByContract.get(row.id) ?? [], userId, walletSet),
  )

  // Receiving list includes deployed contracts created by others AND deployed contracts owned by user where user is a split or payback recipient
  const receivingCandidates = [
    ...receivingRows,
    ...ownedRows.filter(
      (row) =>
        row.status === 'deployed' &&
        ((row.paybackRecipientLower && walletSet.has(row.paybackRecipientLower)) ||
          (recByContract.get(row.id) ?? []).some((r) => walletSet.has(r.addressLower))),
    ),
  ]
  const receiving = receivingCandidates.map((row) =>
    formatSummary(row, recByContract.get(row.id) ?? [], userId, walletSet),
  )

  return { created, receiving, knownWallets }
}

/** Loads a contract detail if the viewer is the owner, the waterfall payback recipient, OR a listed split recipient (otherwise 404). */
export async function getContractDetailForUser(contractId: string, userId: string): Promise<SplitContractDetail> {
  const [contract] = await db
    .select()
    .from(splitContracts)
    .where(eq(splitContracts.id, contractId))
    .limit(1)

  if (!contract) {
    throw new ContractsError(404, 'contract_not_found', 'Split contract not found.')
  }

  const recipients = await db
    .select()
    .from(splitContractRecipients)
    .where(eq(splitContractRecipients.contractId, contract.id))
    .orderBy(asc(splitContractRecipients.position))

  const knownWallets = new Set(await getUserKnownWalletsLower(userId))
  const isOwner = contract.ownerId === userId
  const isRecipient =
    contract.status === 'deployed' &&
    (Boolean(contract.paybackRecipientLower && knownWallets.has(contract.paybackRecipientLower)) ||
      recipients.some((r) => knownWallets.has(r.addressLower)))

  if (!isOwner && !isRecipient) {
    throw new ContractsError(404, 'contract_not_found', 'Split contract not found.')
  }

  let hasPaidPayment = false
  if (isOwner && contract.status === 'failed') {
    const [paid] = await db
      .select({ id: splitContractPayments.id })
      .from(splitContractPayments)
      .where(and(eq(splitContractPayments.contractId, contract.id), eq(splitContractPayments.status, 'paid')))
      .limit(1)
    hasPaidPayment = Boolean(paid)
  }

  return buildDetail(contract, recipients, userId, knownWallets, hasPaidPayment)
}

/** Reads live on-chain balances, waterfall progress, distribute/recover calldata, and combined history for a deployed contract. */
export async function getContractChainStateForUser(
  contractId: string,
  userId: string,
  customTokenAddress?: string | null,
  distributorAddress?: string | null,
): Promise<SplitChainStateView> {
  const detail = await getContractDetailForUser(contractId, userId)
  if (detail.status !== 'deployed' || !detail.contractAddress) {
    throw new ContractsError(409, 'not_deployed', 'This contract is not deployed on-chain yet.')
  }

  const splitTuple = buildSplitV2Params(detail.recipients, detail.distributionIncentive)
  const effectiveDistributor =
    distributorAddress && /^0x[0-9a-fA-F]{40}$/.test(distributorAddress)
      ? distributorAddress
      : detail.recipients[0].address

  const client = contractsChainClient()
  const isWaterfall = detail.kind === 'waterfall' && Boolean(detail.waterfall?.address)

  const [balances, splitHistory, wfState, wfHistory] = await Promise.all([
    client.getSplitBalances(detail.chain, detail.contractAddress, customTokenAddress),
    client.getSplitHistory(detail.chain, detail.contractAddress, detail.recipients, detail.deployBlockNumber),
    isWaterfall && client.getWaterfallState
      ? client.getWaterfallState(detail.chain, {
          waterfallAddress: detail.waterfall!.address!,
          paybackTokenAddress: detail.waterfall!.paybackTokenAddress,
          paybackTokenSymbol: detail.waterfall!.paybackTokenSymbol,
          paybackTokenDecimals: detail.waterfall!.paybackTokenDecimals,
          thresholdWei: BigInt(detail.waterfall!.paybackAmountWei),
          customTokenAddress,
        })
      : Promise.resolve(null),
    isWaterfall && client.getWaterfallHistory
      ? client.getWaterfallHistory(detail.chain, {
          waterfallAddress: detail.waterfall!.address!,
          paybackRecipient: detail.waterfall!.paybackRecipient,
          paybackInputLabel: detail.waterfall!.paybackInputLabel,
          splitAddress: detail.contractAddress,
          paybackTokenAddress: detail.waterfall!.paybackTokenAddress,
          paybackTokenSymbol: detail.waterfall!.paybackTokenSymbol,
          paybackTokenDecimals: detail.waterfall!.paybackTokenDecimals,
          deployBlockNumber: detail.waterfall!.blockNumber ?? detail.deployBlockNumber,
        })
      : Promise.resolve([]),
  ])

  const combinedHistory = [...wfHistory, ...splitHistory]
    .sort((a, b) => b.blockNumber - a.blockNumber)
    .slice(0, 60)

  const waterfallView = wfState
    ? {
        ...wfState,
        distributeCalldata: encodeWaterfallFunds(),
        nonPaybackBalances: wfState.nonPaybackBalances.map((nb) => ({
          ...nb,
          recoverCalldata: encodeRecoverNonWaterfallFunds(nb.waterfallTokenArg, detail.contractAddress!),
        })),
      }
    : null

  return {
    kind: detail.kind,
    contractAddress: detail.contractAddress,
    primaryAddress: detail.primaryAddress ?? detail.contractAddress,
    chain: detail.chain,
    chainId: detail.chainId,
    balances: balances.map((b) => ({
      ...b,
      distributeCalldata: encodePushDistribute(splitTuple, b.address, effectiveDistributor),
    })),
    waterfall: waterfallView,
    history: combinedHistory,
  }
}

export async function deleteDraftSplitForUser(contractId: string, userId: string): Promise<void> {
  const [contract] = await db
    .select()
    .from(splitContracts)
    .where(and(eq(splitContracts.id, contractId), eq(splitContracts.ownerId, userId)))
    .limit(1)

  if (!contract) {
    throw new ContractsError(404, 'contract_not_found', 'Split contract not found.')
  }
  if (contract.status === 'deployed' || contract.status === 'deploying' || contract.status === 'payment_pending') {
    throw new ContractsError(409, 'cannot_delete_active', 'Deployed or in-progress split contracts cannot be deleted.')
  }

  const [paid] = await db
    .select({ id: splitContractPayments.id })
    .from(splitContractPayments)
    .where(and(eq(splitContractPayments.contractId, contract.id), eq(splitContractPayments.status, 'paid')))
    .limit(1)
  if (paid) {
    throw new ContractsError(409, 'cannot_delete_paid', 'A paid split contract cannot be deleted — retry deployment instead.')
  }

  await db.delete(splitContracts).where(eq(splitContracts.id, contract.id))
}
