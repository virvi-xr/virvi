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
import { contractsChainClient, type SplitHistoryEvent, type TokenBalanceView } from './chain-client.js'
import {
  PUSH_SPLIT_FACTORY_V2_2,
  SPLIT_CHAIN_META,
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
  formatBpsAsPercent,
  validateSplitRecipients,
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

export interface SplitContractSummary {
  id: string
  name: string
  description: string
  chain: SplitChain
  chainId: number
  chainLabel: string
  isTestnet: boolean
  protocol: string
  factoryAddress: string
  contractAddress: string | null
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
  recipientsCount: number
  recipients: SplitRecipientView[]
  quote: ReturnType<typeof splitDeployQuote>
}

export interface SplitContractDetail extends SplitContractSummary {
  qrCodeDataUrl: string | null
  splitsAppUrl: string | null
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
  contractAddress: string
  chain: SplitChain
  chainId: number
  balances: Array<
    TokenBalanceView & {
      distributeCalldata: string
    }
  >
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
  const isRecipient = Boolean(matchedRec)
  const role: 'owner' | 'recipient' | 'both' = isOwner && isRecipient ? 'both' : isOwner ? 'owner' : 'recipient'

  return {
    id: row.id,
    name: row.name,
    description: row.description,
    chain: row.chain,
    chainId: meta.chainId,
    chainLabel: meta.label,
    isTestnet: meta.testnet,
    protocol: row.protocol,
    factoryAddress: row.factoryAddress,
    contractAddress: row.contractAddress,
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
    quote: splitDeployQuote(row.chain),
  }
}

export interface CreateDraftSplitInput {
  name: unknown
  description?: unknown
  chain?: unknown
  recipients: unknown
}

export async function createDraftSplit(ownerId: string, input: CreateDraftSplitInput, isAdmin: boolean): Promise<SplitContractDetail> {
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (name.length < 2 || name.length > 120) {
    throw new ContractsError(400, 'invalid_name', 'Give your split contract a name (2 to 120 characters).')
  }
  const description = typeof input.description === 'string' ? input.description.trim().slice(0, 400) : ''
  const chain: SplitChain = input.chain === undefined ? 'polygon' : isSplitChain(input.chain)
    ? input.chain
    : (() => { throw new ContractsError(400, 'invalid_chain', 'Chain must be polygon, base, or base-sepolia.') })()

  if (SPLIT_CHAIN_META[chain].testnet && !isAdmin) {
    throw new ContractsError(403, 'admin_only_testnet', 'Testnet splits (Base Sepolia) are restricted to Virvi admins.')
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
        name,
        description,
        chain,
        protocol: '0xsplits-v2.2-push',
        factoryAddress: PUSH_SPLIT_FACTORY_V2_2,
        splitHash,
        salt,
        status: 'draft',
        distributionIncentive: 0,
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
  const qrCodeDataUrl = contract.contractAddress
    ? await QRCode.toDataURL(contract.contractAddress, {
        width: 240,
        margin: 2,
        color: { dark: '#0f172a', light: '#ffffff' },
      })
    : null
  const meta = SPLIT_CHAIN_META[contract.chain]
  const splitsAppUrl = contract.contractAddress
    ? `https://app.splits.org/accounts/${contract.contractAddress}/?chainId=${meta.chainId}`
    : null

  return {
    ...summary,
    qrCodeDataUrl,
    splitsAppUrl,
    canRetryDeploy: contract.ownerId === viewerUserId && contract.status === 'failed' && hasPaidPayment,
    canDelete: contract.ownerId === viewerUserId && (contract.status === 'draft' || (contract.status === 'failed' && !hasPaidPayment)),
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
    const matched = await db
      .select({ contractId: splitContractRecipients.contractId })
      .from(splitContractRecipients)
      .where(inArray(splitContractRecipients.addressLower, knownWallets))
    recipientContractIds = [...new Set(matched.map((m) => m.contractId))]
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

  // Receiving list includes both deployed splits created by others AND deployed splits owned by user where user is also a recipient
  const receivingCandidates = [
    ...receivingRows,
    ...ownedRows.filter((row) => row.status === 'deployed' && (recByContract.get(row.id) ?? []).some((r) => walletSet.has(r.addressLower))),
  ]
  const receiving = receivingCandidates.map((row) =>
    formatSummary(row, recByContract.get(row.id) ?? [], userId, walletSet),
  )

  return { created, receiving, knownWallets }
}

/** Loads a split contract detail if the viewer is either the owner OR a listed recipient (otherwise 404). */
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
  const isRecipient = contract.status === 'deployed' && recipients.some((r) => knownWallets.has(r.addressLower))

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

/** Reads live on-chain balances + history + exact PushSplit.distribute calldata for a deployed split. */
export async function getContractChainStateForUser(
  contractId: string,
  userId: string,
  customTokenAddress?: string | null,
  distributorAddress?: string | null,
): Promise<SplitChainStateView> {
  const detail = await getContractDetailForUser(contractId, userId)
  if (detail.status !== 'deployed' || !detail.contractAddress) {
    throw new ContractsError(409, 'not_deployed', 'This split contract is not deployed on-chain yet.')
  }

  const splitTuple = buildSplitV2Params(detail.recipients, detail.distributionIncentive)
  const effectiveDistributor =
    distributorAddress && /^0x[0-9a-fA-F]{40}$/.test(distributorAddress)
      ? distributorAddress
      : detail.recipients[0].address

  const [balances, history] = await Promise.all([
    contractsChainClient().getSplitBalances(detail.chain, detail.contractAddress, customTokenAddress),
    contractsChainClient().getSplitHistory(detail.chain, detail.contractAddress, detail.recipients, detail.deployBlockNumber),
  ])

  return {
    contractAddress: detail.contractAddress,
    chain: detail.chain,
    chainId: detail.chainId,
    balances: balances.map((b) => ({
      ...b,
      distributeCalldata: encodePushDistribute(splitTuple, b.address, effectiveDistributor),
    })),
    history,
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
