import { randomBytes } from 'node:crypto'
import { ZeroAddress, getAddress } from 'ethers'
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import QRCode from 'qrcode'
import { db } from '../db/connection.js'
import {
  identities,
  identityBindings,
  splitContractPayments,
  splitContractRecipients,
  splitContractShares,
  splitContracts,
  userAuthMethods,
  users,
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
  encodeUpdateSplit,
  encodeWaterfallFunds,
  formatBpsAsPercent,
  formatTokenUnits,
  validateControllerConfig,
  validateSplitRecipients,
  validateWaterfallConfig,
  type NormalizedControllerConfig,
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

export interface WaterfallTrancheMetadataView {
  position: number
  address: string
  inputLabel: string
  resolvedSource: 'address' | 'dcl' | 'ens'
  amountWei: string
  amountDisplay: string
  cumulativeThresholdWei: string
  cumulativeThresholdDisplay: string
}

export interface WaterfallTrancheProgressView extends WaterfallTrancheMetadataView {
  paidWei: string
  formattedPaid: string
  remainingWei: string
  formattedRemaining: string
  progressPercent: number
  status: 'paid' | 'in_progress' | 'waiting'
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
  tranches: WaterfallTrancheMetadataView[]
}

export interface ContractShareLinkView {
  enabled: boolean
  /** Populated only for the contract owner so they can copy/rotate/revoke it. */
  token: string | null
  role: 'viewer' | 'distributor' | null
  enabledAt: string | null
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
  isMutable: boolean
  controllerAddress: string | null
  controllerInputLabel: string
  controllerResolvedSource: 'address' | 'dcl' | 'ens'
  isController: boolean
  shareLink: ContractShareLinkView
  deployTxHash: string | null
  deployBlockNumber: number | null
  deployError: string | null
  deployedAt: string | null
  createdAt: string
  explorerAddressUrl: string | null
  explorerTxUrl: string | null
  role: 'owner' | 'recipient' | 'both' | 'shared'
  shareRole: 'viewer' | 'distributor' | null
  canDistribute: boolean
  canManageShares: boolean
  myShareBps: number | null
  mySharePercent: string | null
  isPaybackRecipient: boolean
  recipientsCount: number
  recipients: SplitRecipientView[]
  waterfall: WaterfallMetadataView | null
  autoDistribute: boolean
  lastAutoDistributeAt: string | null
  lastAutoDistributeTx: string | null
  lastAutoDistributeTxUrl: string | null
  lastAutoDistributeError: string | null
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
        trancheProgress: WaterfallTrancheProgressView[]
        nonPaybackBalances: Array<
          WaterfallNonPaybackBalance & {
            recoverCalldata: string
          }
        >
      })
    | null
  history: SplitHistoryEvent[]
}

/** Synthesizes the ordered list of waterfall tranches for both multi-tranche and legacy single-tranche rows. */
function normalizedTranchesForRow(row: typeof splitContracts.$inferSelect): WaterfallTrancheMetadataView[] {
  if (row.kind !== 'waterfall') return []
  const stored = Array.isArray(row.waterfallTranches) ? row.waterfallTranches : []
  if (stored.length > 0) {
    return stored.map((t, idx) => ({
      position: typeof t.position === 'number' ? t.position : idx,
      address: t.address,
      inputLabel: t.inputLabel ?? '',
      resolvedSource: t.resolvedSource === 'dcl' || t.resolvedSource === 'ens' ? t.resolvedSource : 'address',
      amountWei: t.amountWei,
      amountDisplay: t.amountDisplay,
      cumulativeThresholdWei: t.cumulativeThresholdWei,
      cumulativeThresholdDisplay: t.cumulativeThresholdDisplay,
    }))
  }
  if (!row.paybackRecipient) return []
  const wei = row.paybackAmountWei ?? '0'
  const disp = row.paybackAmountDisplay ?? '0'
  return [
    {
      position: 0,
      address: row.paybackRecipient,
      inputLabel: row.paybackInputLabel ?? '',
      resolvedSource: row.paybackResolvedSource ?? 'address',
      amountWei: wei,
      amountDisplay: disp,
      cumulativeThresholdWei: wei,
      cumulativeThresholdDisplay: disp,
    },
  ]
}

function computeTrancheProgress(
  tranches: readonly WaterfallTrancheMetadataView[],
  distributedFundsWei: bigint,
  decimals: number,
): WaterfallTrancheProgressView[] {
  let prevCum = 0n
  return tranches.map((t) => {
    const cum = BigInt(t.cumulativeThresholdWei)
    const size = cum > prevCum ? cum - prevCum : BigInt(t.amountWei)
    const paidWei =
      distributedFundsWei <= prevCum
        ? 0n
        : distributedFundsWei >= cum
          ? size
          : distributedFundsWei - prevCum
    const remainingWei = size > paidWei ? size - paidWei : 0n
    const progressPercent = size > 0n ? Number((paidWei * 10_000n) / size) / 100 : 100
    const status: 'paid' | 'in_progress' | 'waiting' =
      paidWei >= size && size > 0n ? 'paid' : paidWei > 0n || distributedFundsWei === prevCum ? 'in_progress' : 'waiting'
    prevCum = cum
    return {
      ...t,
      paidWei: paidWei.toString(),
      formattedPaid: formatTokenUnits(paidWei, decimals),
      remainingWei: remainingWei.toString(),
      formattedRemaining: formatTokenUnits(remainingWei, decimals),
      progressPercent,
      status,
    }
  })
}

/** Finds all lowercased Ethereum wallet addresses verified for a Virvi account (linked wallets in user_auth_methods + Virvi Proof Ethereum bindings). */
export async function getUserKnownWalletsLower(userId: string): Promise<string[]> {
  const wallets = new Set<string>()
  const walletAuthRows = await db
    .select({ identifier: userAuthMethods.identifier, metadata: userAuthMethods.metadata })
    .from(userAuthMethods)
    .where(and(eq(userAuthMethods.userId, userId), eq(userAuthMethods.type, 'wallet')))
  for (const row of walletAuthRows) {
    if ((row.metadata as { verified?: boolean } | null)?.verified !== true) continue
    if (row.identifier && /^0x[0-9a-fA-F]{40}$/.test(row.identifier)) {
      wallets.add(row.identifier.toLowerCase())
    }
  }

  const userIdentities = await db
    .select({ id: identities.id })
    .from(identities)
    .where(and(eq(identities.ownerUserId, userId), eq(identities.status, 'active')))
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
  shareRole: 'viewer' | 'distributor' | null = null,
): SplitContractSummary {
  const meta = SPLIT_CHAIN_META[row.chain]
  const isOwner = row.ownerId === viewerUserId
  const matchedRec = recipients.find((r) => viewerWalletsLower.has(r.addressLower))
  const tranches = normalizedTranchesForRow(row)
  const isPaybackRecipient = Boolean(
    row.kind === 'waterfall' &&
      ((row.paybackRecipientLower && viewerWalletsLower.has(row.paybackRecipientLower)) ||
        tranches.some((t) => viewerWalletsLower.has(t.address.toLowerCase()))),
  )
  const isController = Boolean(
    row.isMutable && row.controllerAddressLower && viewerWalletsLower.has(row.controllerAddressLower),
  )
  const isRecipient = Boolean(matchedRec) || isPaybackRecipient
  const role: 'owner' | 'recipient' | 'both' | 'shared' =
    isOwner && isRecipient ? 'both' : isOwner ? 'owner' : isRecipient ? 'recipient' : 'shared'
  const canDistribute = isOwner || isController || (row.status === 'deployed' && isRecipient) || shareRole === 'distributor'
  const canManageShares = isOwner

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
        tranches,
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
    isMutable: Boolean(row.isMutable),
    controllerAddress: row.isMutable ? row.controllerAddress : null,
    controllerInputLabel: row.isMutable ? row.controllerInputLabel : '',
    controllerResolvedSource: row.isMutable ? row.controllerResolvedSource : 'address',
    isController,
    shareLink: {
      enabled: Boolean(row.shareToken),
      token: isOwner ? (row.shareToken ?? null) : null,
      role: row.shareToken ? (row.shareRole ?? 'viewer') : null,
      enabledAt: row.shareEnabledAt ? row.shareEnabledAt.toISOString() : null,
    },
    deployTxHash: row.deployTxHash,
    deployBlockNumber: row.deployBlockNumber,
    deployError: row.deployError,
    deployedAt: row.deployedAt ? row.deployedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    explorerAddressUrl: row.contractAddress ? explorerAddressUrl(row.chain, row.contractAddress) : null,
    explorerTxUrl: row.deployTxHash ? explorerTxUrl(row.chain, row.deployTxHash) : null,
    role,
    shareRole,
    canDistribute,
    canManageShares,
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
    autoDistribute: Boolean(row.autoDistribute),
    lastAutoDistributeAt: row.lastAutoDistributeAt ? row.lastAutoDistributeAt.toISOString() : null,
    lastAutoDistributeTx: row.lastAutoDistributeTx ?? null,
    lastAutoDistributeTxUrl: row.lastAutoDistributeTx ? explorerTxUrl(row.chain, row.lastAutoDistributeTx) : null,
    lastAutoDistributeError: row.lastAutoDistributeError ?? null,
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
  autoDistribute?: unknown
  isMutable?: unknown
  controller?: unknown
}

export async function createDraftSplit(ownerId: string, input: CreateDraftSplitInput, isAdmin: boolean): Promise<SplitContractDetail> {
  const kind: 'split' | 'waterfall' = input.kind === undefined || input.kind === 'split'
    ? 'split'
    : input.kind === 'waterfall'
      ? 'waterfall'
      : (() => { throw new ContractsError(400, 'invalid_kind', 'Contract kind must be split or waterfall.') })()

  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (name.length < 2 || name.length > 120 || /[\x00-\x1f\x7f]/.test(name)) {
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

  const isMutable = input.isMutable === true
  let controller: NormalizedControllerConfig | null = null
  if (isMutable) {
    controller = validateControllerConfig(input.controller)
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
        waterfallTranches: wf
          ? wf.tranches.map((t) => ({
              position: t.position,
              address: t.address,
              addressLower: t.addressLower,
              inputLabel: t.inputLabel,
              resolvedSource: t.resolvedSource,
              amountWei: t.amountWei.toString(),
              amountDisplay: t.amountDisplay,
              cumulativeThresholdWei: t.cumulativeThresholdWei.toString(),
              cumulativeThresholdDisplay: t.cumulativeThresholdDisplay,
            }))
          : [],
        isMutable,
        controllerAddress: controller?.address ?? null,
        controllerAddressLower: controller?.addressLower ?? null,
        controllerInputLabel: controller?.inputLabel ?? '',
        controllerResolvedSource: controller?.resolvedSource ?? 'address',
        autoDistribute: input.autoDistribute === true,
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
  shareRole: 'viewer' | 'distributor' | null = null,
): Promise<SplitContractDetail> {
  const summary = formatSummary(contract, recipients, viewerUserId, viewerWalletsLower, shareRole)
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
  sharedWithMe: SplitContractSummary[]
  knownWallets: string[]
}> {
  const knownWallets = await getUserKnownWalletsLower(userId)
  const walletSet = new Set(knownWallets)

  const [ownedRows, myShareRows] = await Promise.all([
    db
      .select()
      .from(splitContracts)
      .where(eq(splitContracts.ownerId, userId))
      .orderBy(desc(splitContracts.createdAt)),
    db
      .select()
      .from(splitContractShares)
      .where(eq(splitContractShares.userId, userId))
      .orderBy(desc(splitContractShares.createdAt)),
  ])

  const shareRoleByContract = new Map<string, 'viewer' | 'distributor'>()
  for (const s of myShareRows) shareRoleByContract.set(s.contractId, s.role)

  let recipientContractIds: string[] = []
  if (knownWallets.length > 0) {
    const [matchedSplitRecs, matchedPayback, matchedControllers, matchedTrancheRows] = await Promise.all([
      db
        .select({ contractId: splitContractRecipients.contractId })
        .from(splitContractRecipients)
        .where(inArray(splitContractRecipients.addressLower, knownWallets)),
      db
        .select({ contractId: splitContracts.id })
        .from(splitContracts)
        .where(inArray(splitContracts.paybackRecipientLower, knownWallets)),
      db
        .select({ contractId: splitContracts.id })
        .from(splitContracts)
        .where(inArray(splitContracts.controllerAddressLower, knownWallets)),
      db
        .select({ id: splitContracts.id, waterfallTranches: splitContracts.waterfallTranches })
        .from(splitContracts)
        .where(eq(splitContracts.kind, 'waterfall')),
    ])
    const matchedMultiTranches = matchedTrancheRows
      .filter((r) => Array.isArray(r.waterfallTranches) && r.waterfallTranches.some((t) => walletSet.has((t.addressLower || t.address || '').toLowerCase())))
      .map((r) => r.id)
    recipientContractIds = [
      ...new Set([
        ...matchedSplitRecs.map((m) => m.contractId),
        ...matchedPayback.map((m) => m.contractId),
        ...matchedControllers.map((m) => m.contractId),
        ...matchedMultiTranches,
      ]),
    ]
  }

  const ownedIds = new Set(ownedRows.map((r) => r.id))
  const extraRecIds = recipientContractIds.filter((id) => !ownedIds.has(id))
  const extraShareIds = myShareRows.map((s) => s.contractId).filter((id) => !ownedIds.has(id))

  const [receivingRows, sharedRows] = await Promise.all([
    extraRecIds.length > 0
      ? db
          .select()
          .from(splitContracts)
          .where(and(inArray(splitContracts.id, extraRecIds), eq(splitContracts.status, 'deployed')))
          .orderBy(desc(splitContracts.deployedAt), desc(splitContracts.createdAt))
      : Promise.resolve([]),
    extraShareIds.length > 0
      ? db
          .select()
          .from(splitContracts)
          .where(inArray(splitContracts.id, extraShareIds))
          .orderBy(desc(splitContracts.createdAt))
      : Promise.resolve([]),
  ])

  const allIds = [...new Set([...ownedRows.map((r) => r.id), ...receivingRows.map((r) => r.id), ...sharedRows.map((r) => r.id)])]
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
    formatSummary(row, recByContract.get(row.id) ?? [], userId, walletSet, null),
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
    formatSummary(row, recByContract.get(row.id) ?? [], userId, walletSet, shareRoleByContract.get(row.id) ?? null),
  )

  const sharedWithMe = sharedRows.map((row) =>
    formatSummary(row, recByContract.get(row.id) ?? [], userId, walletSet, shareRoleByContract.get(row.id) ?? 'viewer'),
  )

  return { created, receiving, sharedWithMe, knownWallets }
}

/** Loads a contract detail if the viewer is the owner, the waterfall payback recipient, a listed split recipient, OR explicitly shared (otherwise 404). */
export async function getContractDetailForUser(contractId: string, userId: string): Promise<SplitContractDetail> {
  const [contract] = await db
    .select()
    .from(splitContracts)
    .where(eq(splitContracts.id, contractId))
    .limit(1)

  if (!contract) {
    throw new ContractsError(404, 'contract_not_found', 'Split contract not found.')
  }

  const [recipients, shareRows] = await Promise.all([
    db
      .select()
      .from(splitContractRecipients)
      .where(eq(splitContractRecipients.contractId, contract.id))
      .orderBy(asc(splitContractRecipients.position)),
    db
      .select()
      .from(splitContractShares)
      .where(and(eq(splitContractShares.contractId, contract.id), eq(splitContractShares.userId, userId)))
      .limit(1),
  ])

  const shareRole = shareRows[0]?.role ?? null
  const knownWallets = new Set(await getUserKnownWalletsLower(userId))
  const isOwner = contract.ownerId === userId
  const contractTranches = normalizedTranchesForRow(contract)
  const isController = Boolean(
    contract.isMutable && contract.controllerAddressLower && knownWallets.has(contract.controllerAddressLower),
  )
  const isRecipient =
    contract.status === 'deployed' &&
    (Boolean(contract.paybackRecipientLower && knownWallets.has(contract.paybackRecipientLower)) ||
      contractTranches.some((t) => knownWallets.has(t.address.toLowerCase())) ||
      recipients.some((r) => knownWallets.has(r.addressLower)))

  if (!isOwner && !isRecipient && !isController && !shareRole) {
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

  return buildDetail(contract, recipients, userId, knownWallets, hasPaidPayment, shareRole)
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
  let effectiveDistributor = detail.recipients[0].address
  if (distributorAddress && /^0x[0-9a-fA-F]{40}$/.test(distributorAddress.trim())) {
    try {
      effectiveDistributor = getAddress(distributorAddress.trim())
    } catch {
      throw new ContractsError(400, 'invalid_distributor', 'Distributor address has an invalid checksum.')
    }
  }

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
        trancheProgress: computeTrancheProgress(
          detail.waterfall?.tranches ?? [],
          BigInt(wfState.distributedFundsWei),
          wfState.paybackTokenDecimals,
        ),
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
  await db.transaction(async (tx) => {
    const [contract] = await tx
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

    const [paid] = await tx
      .select({ id: splitContractPayments.id })
      .from(splitContractPayments)
      .where(and(eq(splitContractPayments.contractId, contract.id), eq(splitContractPayments.status, 'paid')))
      .limit(1)
    if (paid) {
      throw new ContractsError(409, 'cannot_delete_paid', 'A paid split contract cannot be deleted — retry deployment instead.')
    }

    const deleted = await tx
      .delete(splitContracts)
      .where(
        and(
          eq(splitContracts.id, contract.id),
          eq(splitContracts.ownerId, userId),
          inArray(splitContracts.status, ['draft', 'failed']),
        ),
      )
      .returning({ id: splitContracts.id })
    if (deleted.length === 0) {
      throw new ContractsError(409, 'cannot_delete_active', 'Deployed or in-progress split contracts cannot be deleted.')
    }
  })
}

// ── Collaborator Sharing & Beneficiary Wallet Recommendations ────────────────

export interface ContractShareView {
  id: string
  userId: string
  displayName: string
  proofHandle: string | null
  avatarUrl: string | null
  role: 'viewer' | 'distributor'
  matchedWallet: string | null
  createdAt: string
}

export interface ContractShareRecommendation {
  userId: string
  displayName: string
  proofHandle: string | null
  avatarUrl: string | null
  matchedWallet: string
  recipientLabel: string
  sharePercentDisplay: string | null
  isPaybackRecipient: boolean
  alreadyShared: boolean
}

const ETH_ADDR_RE = /^0x[0-9a-fA-F]{40}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function loadUserSummaries(userIds: string[]) {
  const unique = [...new Set(userIds)]
  if (unique.length === 0) {
    return new Map<string, { displayName: string; proofHandle: string | null; avatarUrl: string | null }>()
  }
  const [userRows, idRows] = await Promise.all([
    db.select({ id: users.id, displayName: users.displayName }).from(users).where(inArray(users.id, unique)),
    db
      .select({
        ownerUserId: identities.ownerUserId,
        handle: identities.handle,
        displayName: identities.displayName,
        avatarUrl: identities.avatarUrl,
      })
      .from(identities)
      .where(and(inArray(identities.ownerUserId, unique), eq(identities.status, 'active')))
      .orderBy(asc(identities.createdAt)),
  ])
  const idByUser = new Map<string, { handle: string; displayName: string; avatarUrl: string | null }>()
  for (const r of idRows) {
    if (!idByUser.has(r.ownerUserId)) idByUser.set(r.ownerUserId, { handle: r.handle, displayName: r.displayName, avatarUrl: r.avatarUrl })
  }
  const out = new Map<string, { displayName: string; proofHandle: string | null; avatarUrl: string | null }>()
  for (const u of userRows) {
    const idInfo = idByUser.get(u.id)
    out.set(u.id, {
      displayName: idInfo?.displayName || u.displayName || (idInfo ? `@${idInfo.handle}` : 'Virvi Member'),
      proofHandle: idInfo?.handle ?? null,
      avatarUrl: idInfo?.avatarUrl ?? null,
    })
  }
  return out
}

/**
 * Matches beneficiary wallet addresses against Virvi user wallets and active Virvi Proof Ethereum bindings
 * to recommend collaborators who can be granted access to contract details & distribution controls.
 */
export async function recommendCollaboratorsForWallets(
  wallets: Array<{
    address: string
    inputLabel?: string
    percentBps?: number | null
    isPaybackRecipient?: boolean
  }>,
  opts: { excludeUserIds?: Set<string>; alreadySharedUserIds?: Set<string>; includePrivateAuthWallets?: boolean } = {},
): Promise<ContractShareRecommendation[]> {
  const valid = wallets.filter((w) => ETH_ADDR_RE.test(w.address.trim()))
  if (valid.length === 0) return []

  const byAddrLower = new Map<string, (typeof valid)[number]>()
  for (const w of valid) {
    const low = w.address.trim().toLowerCase()
    if (!byAddrLower.has(low)) byAddrLower.set(low, w)
  }
  const addrList = [...byAddrLower.keys()]

  // Only expose public Virvi Proof Ethereum bindings by default so arbitrary wallet queries
  // cannot enumerate private wallet logins (user_auth_methods).
  const [authMatches, bindingMatches] = await Promise.all([
    opts.includePrivateAuthWallets
      ? db
          .select({ userId: userAuthMethods.userId, identifier: userAuthMethods.identifier })
          .from(userAuthMethods)
          .innerJoin(users, eq(users.id, userAuthMethods.userId))
          .where(
            and(
              eq(userAuthMethods.type, 'wallet'),
              sql`${userAuthMethods.metadata}->>'verified' = 'true'`,
              isNull(users.suspendedAt),
              sql`lower(${userAuthMethods.identifier}) in (${sql.join(addrList.map((a) => sql`${a}`), sql`, `)})`,
            ),
          )
      : Promise.resolve([]),
    db
      .select({ ownerUserId: identities.ownerUserId, externalId: identityBindings.externalId })
      .from(identityBindings)
      .innerJoin(identities, eq(identities.id, identityBindings.identityId))
      .innerJoin(users, eq(users.id, identities.ownerUserId))
      .where(
        and(
          eq(identityBindings.kind, 'ethereum'),
          eq(identityBindings.status, 'active'),
          eq(identities.status, 'active'),
          isNull(users.suspendedAt),
          sql`lower(${identityBindings.externalId}) in (${sql.join(addrList.map((a) => sql`${a}`), sql`, `)})`,
        ),
      ),
  ])

  const exclude = opts.excludeUserIds ?? new Set<string>()
  const shared = opts.alreadySharedUserIds ?? new Set<string>()
  const matchedByUser = new Map<string, string>()

  for (const m of bindingMatches) {
    if (exclude.has(m.ownerUserId)) continue
    if (!matchedByUser.has(m.ownerUserId)) matchedByUser.set(m.ownerUserId, m.externalId.toLowerCase())
  }
  for (const m of authMatches) {
    if (exclude.has(m.userId)) continue
    if (!matchedByUser.has(m.userId)) matchedByUser.set(m.userId, m.identifier.toLowerCase())
  }

  const userIds = [...matchedByUser.keys()]
  if (userIds.length === 0) return []

  const profiles = await loadUserSummaries(userIds)
  const recs: ContractShareRecommendation[] = []
  for (const uid of userIds) {
    const addrLower = matchedByUser.get(uid)!
    const meta = byAddrLower.get(addrLower)
    if (!meta) continue
    const profile = profiles.get(uid)
    if (!profile) continue
    recs.push({
      userId: uid,
      displayName: profile.displayName,
      proofHandle: profile.proofHandle,
      avatarUrl: profile.avatarUrl,
      matchedWallet: meta.address,
      recipientLabel: meta.inputLabel || meta.address,
      sharePercentDisplay: typeof meta.percentBps === 'number' ? formatBpsAsPercent(meta.percentBps) : null,
      isPaybackRecipient: Boolean(meta.isPaybackRecipient),
      alreadyShared: shared.has(uid),
    })
  }
  return recs
}

export async function listContractSharesForUser(
  contractId: string,
  viewerUserId: string,
): Promise<{
  canManage: boolean
  shares: ContractShareView[]
  recommendations: ContractShareRecommendation[]
}> {
  const detail = await getContractDetailForUser(contractId, viewerUserId)
  const shareRows = await db
    .select()
    .from(splitContractShares)
    .where(eq(splitContractShares.contractId, contractId))
    .orderBy(asc(splitContractShares.createdAt))

  const profiles = await loadUserSummaries(shareRows.map((s) => s.userId))
  const shares: ContractShareView[] = shareRows.map((s) => {
    const p = profiles.get(s.userId)
    return {
      id: s.id,
      userId: s.userId,
      displayName: p?.displayName ?? 'Virvi Member',
      proofHandle: p?.proofHandle ?? null,
      avatarUrl: p?.avatarUrl ?? null,
      role: s.role,
      matchedWallet: s.matchedWallet,
      createdAt: s.createdAt.toISOString(),
    }
  })

  if (!detail.canManageShares) {
    return { canManage: false, shares, recommendations: [] }
  }

  const [contractRow] = await db
    .select({ ownerId: splitContracts.ownerId })
    .from(splitContracts)
    .where(eq(splitContracts.id, contractId))
    .limit(1)

  const walletsToCheck: Array<{ address: string; inputLabel?: string; percentBps?: number | null; isPaybackRecipient?: boolean }> = [
    ...detail.recipients.map((r) => ({
      address: r.address,
      inputLabel: r.inputLabel,
      percentBps: r.percentBps,
      isPaybackRecipient: false,
    })),
  ]
  if (detail.waterfall?.tranches && detail.waterfall.tranches.length > 0) {
    for (const t of detail.waterfall.tranches) {
      walletsToCheck.push({
        address: t.address,
        inputLabel: t.inputLabel,
        percentBps: null,
        isPaybackRecipient: true,
      })
    }
  } else if (detail.waterfall?.paybackRecipient) {
    walletsToCheck.push({
      address: detail.waterfall.paybackRecipient,
      inputLabel: detail.waterfall.paybackInputLabel,
      percentBps: null,
      isPaybackRecipient: true,
    })
  }

  const recommendations = await recommendCollaboratorsForWallets(walletsToCheck, {
    excludeUserIds: new Set(contractRow ? [contractRow.ownerId] : [viewerUserId]),
    alreadySharedUserIds: new Set(shareRows.map((s) => s.userId)),
  })

  return { canManage: true, shares, recommendations }
}

async function resolveCollaboratorUserId(input: {
  userId?: unknown
  identifier?: unknown
}): Promise<{ userId: string; matchedWallet: string | null }> {
  if (typeof input.userId === 'string' && UUID_RE.test(input.userId.trim())) {
    const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, input.userId.trim())).limit(1)
    if (!u) throw new ContractsError(404, 'user_not_found', 'That Virvi user could not be found.')
    return { userId: u.id, matchedWallet: null }
  }

  const raw = typeof input.identifier === 'string' ? input.identifier.trim() : ''
  if (!raw) {
    throw new ContractsError(400, 'collaborator_required', 'Enter a Virvi Proof @handle, wallet address (0x…), or email.')
  }

  // 1. Wallet address
  if (ETH_ADDR_RE.test(raw)) {
    const low = raw.toLowerCase()
    const [binding] = await db
      .select({ ownerUserId: identities.ownerUserId })
      .from(identityBindings)
      .innerJoin(identities, eq(identities.id, identityBindings.identityId))
      .innerJoin(users, eq(users.id, identities.ownerUserId))
      .where(
        and(
          eq(identityBindings.kind, 'ethereum'),
          eq(identityBindings.status, 'active'),
          eq(identities.status, 'active'),
          isNull(users.suspendedAt),
          sql`lower(${identityBindings.externalId}) = ${low}`,
        ),
      )
      .limit(1)
    if (binding) return { userId: binding.ownerUserId, matchedWallet: raw }

    const [auth] = await db
      .select({ userId: userAuthMethods.userId })
      .from(userAuthMethods)
      .innerJoin(users, eq(users.id, userAuthMethods.userId))
      .where(
        and(
          eq(userAuthMethods.type, 'wallet'),
          sql`${userAuthMethods.metadata}->>'verified' = 'true'`,
          isNull(users.suspendedAt),
          sql`lower(${userAuthMethods.identifier}) = ${low}`,
        ),
      )
      .limit(1)
    if (auth) return { userId: auth.userId, matchedWallet: raw }

    throw new ContractsError(404, 'user_not_found', 'No Virvi account is linked to that wallet address yet.')
  }

  // 2. Email
  if (raw.includes('@') && !raw.startsWith('@')) {
    const [u] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(sql`lower(${users.email}) = ${raw.toLowerCase()}`, isNull(users.suspendedAt)))
      .limit(1)
    if (!u) throw new ContractsError(404, 'user_not_found', 'No Virvi account found for that email address.')
    return { userId: u.id, matchedWallet: null }
  }

  // 3. Virvi Proof @handle
  const handleClean = raw.replace(/^@+/, '').toLowerCase()
  const [ident] = await db
    .select({ ownerUserId: identities.ownerUserId })
    .from(identities)
    .innerJoin(users, eq(users.id, identities.ownerUserId))
    .where(and(sql`lower(${identities.handle}) = ${handleClean}`, eq(identities.status, 'active'), isNull(users.suspendedAt)))
    .limit(1)
  if (ident) return { userId: ident.ownerUserId, matchedWallet: null }

  throw new ContractsError(404, 'user_not_found', `No Virvi Proof profile found for "@${handleClean}".`)
}

export async function addContractShareForUser(
  contractId: string,
  ownerUserId: string,
  input: { userId?: unknown; identifier?: unknown; role?: unknown; matchedWallet?: unknown },
): Promise<ContractShareView> {
  const [contract] = await db
    .select({ id: splitContracts.id, ownerId: splitContracts.ownerId })
    .from(splitContracts)
    .where(eq(splitContracts.id, contractId))
    .limit(1)
  if (!contract || contract.ownerId !== ownerUserId) {
    throw new ContractsError(404, 'contract_not_found', 'Only the contract owner can manage shared access.')
  }

  const role: 'viewer' | 'distributor' = input.role === 'viewer' ? 'viewer' : 'distributor'
  const resolved = await resolveCollaboratorUserId(input)
  if (resolved.userId === ownerUserId) {
    throw new ContractsError(400, 'cannot_share_with_self', 'You already own this contract.')
  }

  const matchedWallet =
    typeof input.matchedWallet === 'string' && ETH_ADDR_RE.test(input.matchedWallet.trim())
      ? input.matchedWallet.trim()
      : resolved.matchedWallet

  const [row] = await db
    .insert(splitContractShares)
    .values({
      contractId: contract.id,
      userId: resolved.userId,
      role,
      grantedByUserId: ownerUserId,
      matchedWallet,
    })
    .onConflictDoUpdate({
      target: [splitContractShares.contractId, splitContractShares.userId],
      set: { role, ...(matchedWallet ? { matchedWallet } : {}) },
    })
    .returning()

  const profiles = await loadUserSummaries([row.userId])
  const p = profiles.get(row.userId)
  return {
    id: row.id,
    userId: row.userId,
    displayName: p?.displayName ?? 'Virvi Member',
    proofHandle: p?.proofHandle ?? null,
    avatarUrl: p?.avatarUrl ?? null,
    role: row.role,
    matchedWallet: row.matchedWallet,
    createdAt: row.createdAt.toISOString(),
  }
}

export async function removeContractShareForUser(
  contractId: string,
  ownerUserId: string,
  targetUserId: string,
): Promise<void> {
  const [contract] = await db
    .select({ id: splitContracts.id, ownerId: splitContracts.ownerId })
    .from(splitContracts)
    .where(eq(splitContracts.id, contractId))
    .limit(1)
  if (!contract || contract.ownerId !== ownerUserId) {
    throw new ContractsError(404, 'contract_not_found', 'Only the contract owner can revoke shared access.')
  }
  await db
    .delete(splitContractShares)
    .where(and(eq(splitContractShares.contractId, contract.id), eq(splitContractShares.userId, targetUserId)))
}

/** Owner-only update for runtime settings (e.g., enabling/disabling Virvi Auto-Distribute). */
export async function updateContractSettingsForUser(
  contractId: string,
  ownerUserId: string,
  input: { autoDistribute?: unknown },
): Promise<SplitContractDetail> {
  const [contract] = await db
    .select()
    .from(splitContracts)
    .where(and(eq(splitContracts.id, contractId), eq(splitContracts.ownerId, ownerUserId)))
    .limit(1)
  if (!contract) {
    throw new ContractsError(404, 'contract_not_found', 'Only the contract owner can update contract settings.')
  }
  if (typeof input.autoDistribute !== 'boolean') {
    throw new ContractsError(400, 'invalid_settings', 'autoDistribute must be true or false.')
  }
  await db
    .update(splitContracts)
    .set({
      autoDistribute: input.autoDistribute,
      ...(input.autoDistribute ? { lastAutoDistributeError: null } : {}),
      updatedAt: new Date(),
    })
    .where(eq(splitContracts.id, contract.id))

  return getContractDetailForUser(contract.id, ownerUserId)
}

// ── Mutable / Multisig Studio Split Updates ──────────────────────────────────

export interface PreparedSplitUpdate {
  to: string
  chain: SplitChain
  chainId: number
  controllerAddress: string
  calldata: string
  splitHash: string
  recipients: Array<{
    position: number
    address: string
    inputLabel: string
    resolvedSource: 'address' | 'dcl' | 'ens'
    percentBps: number
    percentDisplay: string
  }>
}

/** Validates new recipients and encodes PushSplit.updateSplit(newSplit) calldata for the controller wallet / Safe multisig. */
export async function prepareMutableSplitUpdateForUser(
  contractId: string,
  userId: string,
  rawRecipients: unknown,
): Promise<PreparedSplitUpdate> {
  const detail = await getContractDetailForUser(contractId, userId)
  if (!detail.isMutable || !detail.controllerAddress) {
    throw new ContractsError(
      400,
      'split_is_immutable',
      'This split is immutable (owner = 0x0). Its recipients and shares are locked forever on-chain.',
    )
  }
  if (detail.status !== 'deployed' || !detail.contractAddress) {
    throw new ContractsError(409, 'not_deployed', 'This split contract must be deployed before updating on-chain.')
  }
  if (detail.role !== 'owner' && detail.role !== 'both' && !detail.isController) {
    throw new ContractsError(403, 'controller_required', 'Only the contract owner or controller can prepare a split update.')
  }

  const normalized = validateSplitRecipients(rawRecipients as RawRecipientInput[])
  const splitTuple = buildSplitV2Params(normalized, detail.distributionIncentive)
  const splitHash = computeSplitHash(splitTuple)
  const calldata = encodeUpdateSplit(splitTuple)

  return {
    to: detail.contractAddress,
    chain: detail.chain,
    chainId: detail.chainId,
    controllerAddress: detail.controllerAddress,
    calldata,
    splitHash,
    recipients: normalized.map((r) => ({
      position: r.position,
      address: r.address,
      inputLabel: r.inputLabel,
      resolvedSource: r.resolvedSource,
      percentBps: r.percentBps,
      percentDisplay: formatBpsAsPercent(r.percentBps),
    })),
  }
}

/**
 * Verifies the live on-chain PushSplit.splitHash() matches the submitted recipients before updating Postgres.
 * Guarantees Virvi's stored recipient table can never diverge from the live smart contract.
 */
export async function syncMutableSplitUpdateForUser(
  contractId: string,
  userId: string,
  rawRecipients: unknown,
): Promise<SplitContractDetail> {
  const detail = await getContractDetailForUser(contractId, userId)
  if (!detail.isMutable || !detail.controllerAddress) {
    throw new ContractsError(400, 'split_is_immutable', 'This split is immutable and cannot be updated.')
  }
  if (detail.status !== 'deployed' || !detail.contractAddress) {
    throw new ContractsError(409, 'not_deployed', 'This split contract is not deployed on-chain yet.')
  }
  if (detail.role !== 'owner' && detail.role !== 'both' && !detail.isController) {
    throw new ContractsError(403, 'controller_required', 'Only the contract owner or controller can sync a split update.')
  }

  const normalized = validateSplitRecipients(rawRecipients as RawRecipientInput[])
  const splitTuple = buildSplitV2Params(normalized, detail.distributionIncentive)
  const expectedHash = computeSplitHash(splitTuple)

  const readHash = contractsChainClient().readOnChainSplitHash
  if (!readHash) {
    throw new ContractsError(503, 'chain_read_unavailable', 'On-chain split verification is unavailable.')
  }
  const onChain = await readHash(detail.chain, detail.contractAddress)
  if (onChain.splitHash.toLowerCase() !== expectedHash.toLowerCase()) {
    throw new ContractsError(
      409,
      'onchain_hash_mismatch',
      'The on-chain split hash does not match these recipients yet. Wait for your updateSplit transaction to confirm, then try again.',
      { expectedHash, onChainHash: onChain.splitHash },
    )
  }

  const now = new Date()
  await db.transaction(async (tx) => {
    await tx.delete(splitContractRecipients).where(eq(splitContractRecipients.contractId, detail.id))
    await tx.insert(splitContractRecipients).values(
      normalized.map((r) => ({
        contractId: detail.id,
        position: r.position,
        address: r.address,
        addressLower: r.addressLower,
        inputLabel: r.inputLabel,
        resolvedSource: r.resolvedSource,
        percentBps: r.percentBps,
      })),
    )
    await tx
      .update(splitContracts)
      .set({
        splitHash: expectedHash,
        ...(onChain.owner && onChain.owner !== ZeroAddress
          ? { controllerAddress: onChain.owner, controllerAddressLower: onChain.owner.toLowerCase() }
          : { isMutable: false, controllerAddress: null, controllerAddressLower: null }),
        updatedAt: now,
      })
      .where(eq(splitContracts.id, detail.id))
  })

  return getContractDetailForUser(detail.id, userId)
}

// ── Revocable Public Share Links (/contracts/share?t=<token>) ────────────────

const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/

export async function enableContractShareLinkForUser(
  contractId: string,
  ownerUserId: string,
  input: { role?: unknown; rotate?: unknown },
): Promise<ContractShareLinkView> {
  const [contract] = await db
    .select()
    .from(splitContracts)
    .where(and(eq(splitContracts.id, contractId), eq(splitContracts.ownerId, ownerUserId)))
    .limit(1)
  if (!contract) {
    throw new ContractsError(404, 'contract_not_found', 'Only the contract owner can manage the public share link.')
  }
  const role: 'viewer' | 'distributor' = input.role === 'distributor' ? 'distributor' : 'viewer'
  const token = !contract.shareToken || input.rotate === true
    ? randomBytes(24).toString('base64url')
    : contract.shareToken
  const now = new Date()

  await db
    .update(splitContracts)
    .set({
      shareToken: token,
      shareRole: role,
      shareEnabledAt: now,
      updatedAt: now,
    })
    .where(eq(splitContracts.id, contract.id))

  return {
    enabled: true,
    token,
    role,
    enabledAt: now.toISOString(),
  }
}

export async function revokeContractShareLinkForUser(
  contractId: string,
  ownerUserId: string,
): Promise<void> {
  const [contract] = await db
    .select({ id: splitContracts.id })
    .from(splitContracts)
    .where(and(eq(splitContracts.id, contractId), eq(splitContracts.ownerId, ownerUserId)))
    .limit(1)
  if (!contract) {
    throw new ContractsError(404, 'contract_not_found', 'Only the contract owner can revoke the public share link.')
  }
  await db
    .update(splitContracts)
    .set({
      shareToken: null,
      shareRole: null,
      shareEnabledAt: null,
      updatedAt: new Date(),
    })
    .where(eq(splitContracts.id, contract.id))
}

export interface PublicSharedContractView {
  shareRole: 'viewer' | 'distributor'
  contract: SplitContractDetail
  chainState: SplitChainStateView | null
}

/** Public (unauthenticated) read for a revocable share link; omits owner-private token & strips distribute calldata when view-only. */
export async function getPublicSharedContract(
  rawToken: string,
  customTokenAddress?: string | null,
  distributorAddress?: string | null,
): Promise<PublicSharedContractView> {
  const token = rawToken.trim()
  if (!SHARE_TOKEN_RE.test(token)) {
    throw new ContractsError(404, 'share_link_not_found', 'This contract share link is invalid or has been revoked.')
  }
  const [row] = await db
    .select({ contract: splitContracts })
    .from(splitContracts)
    .innerJoin(users, eq(users.id, splitContracts.ownerId))
    .where(and(eq(splitContracts.shareToken, token), isNull(users.suspendedAt)))
    .limit(1)
  const contract = row?.contract
  if (!contract) {
    throw new ContractsError(404, 'share_link_not_found', 'This contract share link is invalid or has been revoked.')
  }
  const shareRole: 'viewer' | 'distributor' = contract.shareRole === 'distributor' ? 'distributor' : 'viewer'
  const recipients = await db
    .select()
    .from(splitContractRecipients)
    .where(eq(splitContractRecipients.contractId, contract.id))
    .orderBy(asc(splitContractRecipients.position))

  const detail = await buildDetail(contract, recipients, '__public__', new Set(), false, shareRole)
  let chainState: SplitChainStateView | null = null

  if (detail.status === 'deployed' && detail.contractAddress) {
    const splitTuple = buildSplitV2Params(detail.recipients, detail.distributionIncentive)
    let effectiveDistributor = detail.recipients[0].address
    if (distributorAddress && /^0x[0-9a-fA-F]{40}$/.test(distributorAddress.trim())) {
      try {
        effectiveDistributor = getAddress(distributorAddress.trim())
      } catch {
        throw new ContractsError(400, 'invalid_distributor', 'Distributor address has an invalid checksum.')
      }
    }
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

    const allowDistribute = shareRole === 'distributor'
    const combinedHistory = [...wfHistory, ...splitHistory]
      .sort((a, b) => b.blockNumber - a.blockNumber)
      .slice(0, 60)

    chainState = {
      kind: detail.kind,
      contractAddress: detail.contractAddress,
      primaryAddress: detail.primaryAddress ?? detail.contractAddress,
      chain: detail.chain,
      chainId: detail.chainId,
      balances: balances.map((b) => ({
        ...b,
        distributeCalldata: allowDistribute ? encodePushDistribute(splitTuple, b.address, effectiveDistributor) : '',
      })),
      waterfall: wfState
        ? {
            ...wfState,
            distributeCalldata: allowDistribute ? encodeWaterfallFunds() : '',
            trancheProgress: computeTrancheProgress(
              detail.waterfall?.tranches ?? [],
              BigInt(wfState.distributedFundsWei),
              wfState.paybackTokenDecimals,
            ),
            nonPaybackBalances: wfState.nonPaybackBalances.map((nb) => ({
              ...nb,
              recoverCalldata: allowDistribute ? encodeRecoverNonWaterfallFunds(nb.waterfallTokenArg, detail.contractAddress!) : '',
            })),
          }
        : null,
      history: combinedHistory,
    }
  }

  return {
    shareRole,
    contract: {
      ...detail,
      shareLink: { enabled: true, token: null, role: shareRole, enabledAt: detail.shareLink.enabledAt },
    },
    chainState,
  }
}
