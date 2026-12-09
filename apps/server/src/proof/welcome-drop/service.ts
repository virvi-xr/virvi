import { and, desc, eq, inArray, ne, or, sql } from 'drizzle-orm'
import { getAddress, Wallet } from 'ethers'
import { isVirviAdmin } from '../../auth/admin.js'
import { config, type ProofDropConfig } from '../../config.js'
import { db } from '../../db/connection.js'
import {
  identities,
  identityBindings,
  proofWelcomeDropEntries,
  proofWelcomeDropIdentifiers,
  users,
} from '../../db/schema.js'
import {
  analyzeAccountBindings,
  defaultIdentifiersIo,
  type BindingRecord,
  type IdentifiersExternalIo,
  type WelcomeDropQualifyingKind,
} from './identifiers.js'
import {
  checkOlderWalletEligibility,
  defaultOlderWalletIo,
  type OlderWalletExternalIo,
} from './older-wallet.js'
import {
  deriveWelcomeDropAccountRef,
  welcomeDropChainClient,
  welcomeDropExplorerBaseUrl,
  welcomeDropExplorerTxUrl,
  type WelcomeDropChainClient,
  type WelcomeDropContractState,
} from './chain.js'

export type WelcomeDropEntryRow = typeof proofWelcomeDropEntries.$inferSelect
export type WelcomeDropIdentifierRow = typeof proofWelcomeDropIdentifiers.$inferSelect

export interface WelcomeDropServiceDeps {
  cfg?: ProofDropConfig
  now?: () => Date
  identifiersIo?: IdentifiersExternalIo
  olderWalletIo?: OlderWalletExternalIo
  chainClient?: WelcomeDropChainClient | null
  gasKey?: string | null
  tankMinWei?: bigint
}

interface CachedContractState {
  key: string
  expiresAt: number
  state: WelcomeDropContractState
}

const CONTRACT_STATE_CACHE_MS = 15_000
let cachedContractState: CachedContractState | null = null

export function clearWelcomeDropStateCache(): void {
  cachedContractState = null
}

async function readCachedContractState(
  cfg: ProofDropConfig,
  deps: WelcomeDropServiceDeps,
): Promise<{ state: WelcomeDropContractState | null; rpcError: string | null }> {
  if (!cfg.contractAddress) return { state: null, rpcError: null }
  const cacheKey = `${cfg.chain}:${cfg.contractAddress.toLowerCase()}`
  const nowMs = (deps.now ? deps.now() : new Date()).getTime()
  if (deps.chainClient === undefined && cachedContractState && cachedContractState.key === cacheKey && cachedContractState.expiresAt > nowMs) {
    return { state: cachedContractState.state, rpcError: null }
  }
  const client = deps.chainClient === undefined ? welcomeDropChainClient(cfg.chain) : deps.chainClient
  if (!client) return { state: null, rpcError: null }
  try {
    const state = await client.readContractState(cfg.contractAddress)
    if (deps.chainClient === undefined) {
      cachedContractState = { key: cacheKey, expiresAt: nowMs + CONTRACT_STATE_CACHE_MS, state }
    }
    return { state, rpcError: null }
  } catch (err) {
    return { state: null, rpcError: err instanceof Error ? err.message : 'rpc_error' }
  }
}

async function loadUserBindings(userId: string): Promise<BindingRecord[]> {
  const rows = await db
    .select({
      id: identityBindings.id,
      identityId: identityBindings.identityId,
      kind: identityBindings.kind,
      externalId: identityBindings.externalId,
      displayLabel: identityBindings.displayLabel,
      status: identityBindings.status,
      verifiedAt: identityBindings.verifiedAt,
      createdAt: identityBindings.createdAt,
    })
    .from(identityBindings)
    .innerJoin(identities, eq(identities.id, identityBindings.identityId))
    .where(eq(identities.ownerUserId, userId))
  return rows
}

export type EvaluateWelcomeDropResult =
  | { outcome: 'disabled' }
  | { outcome: 'excluded' }
  | { outcome: 'paused' }
  | { outcome: 'pool_full' }
  | { outcome: 'missing_wallet' }
  | { outcome: 'missing_second_proof' }
  | { outcome: 'retry_pending'; reason: string }
  | { outcome: 'identifier_already_used' }
  | { outcome: 'already_entered'; entry: WelcomeDropEntryRow }
  | { outcome: 'queued'; entry: WelcomeDropEntryRow }

/**
 * Evaluates a Virvi user account for the Virvi Proof Welcome Drop.
 * - If the account already has an entry (any status, including `paid` or `blocked`), records any
 *   newly verified identifiers against that entry so they are permanently used up.
 * - Otherwise checks all eligibility rules, acquires a Postgres transaction advisory lock for
 *   slot-cap atomicity, verifies zero identifier collisions, and creates a `queued` entry.
 */
export async function evaluateAccountForWelcomeDrop(
  userId: string,
  deps: WelcomeDropServiceDeps = {},
): Promise<EvaluateWelcomeDropResult> {
  const cfg = deps.cfg ?? config.proofDrop
  if (!cfg.enabled || !cfg.contractAddress || !cfg.signerKey) {
    return { outcome: 'disabled' }
  }
  const now = deps.now ? deps.now() : new Date()
  const contractLower = cfg.contractAddress.toLowerCase()

  // Check if account already has an entry for this (chain, contract)
  const [existing] = await db
    .select()
    .from(proofWelcomeDropEntries)
    .where(
      and(
        eq(proofWelcomeDropEntries.chain, cfg.chain),
        eq(proofWelcomeDropEntries.contractAddress, contractLower),
        eq(proofWelcomeDropEntries.userId, userId),
      ),
    )
    .limit(1)

  const bindings = await loadUserBindings(userId)
  const analysis = await analyzeAccountBindings(bindings, now, deps.identifiersIo ?? defaultIdentifiersIo)

  if (existing) {
    // Record any newly linked external identifiers against this existing entry (never fail on conflict)
    if (analysis.usedIdentifiers.length > 0) {
      await db
        .insert(proofWelcomeDropIdentifiers)
        .values(
          analysis.usedIdentifiers.map((item) => ({
            chain: cfg.chain,
            contractAddress: contractLower,
            entryId: existing.id,
            userId,
            kind: item.kind,
            identifier: item.identifier,
            displayLabel: item.displayLabel,
          })),
        )
        .onConflictDoNothing()
    }
    return { outcome: 'already_entered', entry: existing }
  }

  // Exclusions: Virvi admins & explicit exclude list
  if (cfg.excludeUserIds.includes(userId) || (await isVirviAdmin(userId))) {
    return { outcome: 'excluded' }
  }

  if (!analysis.earliestWallet) {
    return { outcome: 'missing_wallet' }
  }

  // Determine qualifying second proof
  let qualifying: { kind: WelcomeDropQualifyingKind; identifier: string } | null = analysis.qualifyingSecondProof
    ? { kind: analysis.qualifyingSecondProof.kind, identifier: analysis.qualifyingSecondProof.identifier }
    : null

  if (!qualifying) {
    const older = await checkOlderWalletEligibility(analysis.activeWallets, {
      apiKey: cfg.etherscanApiKey,
      now,
      io: deps.olderWalletIo ?? defaultOlderWalletIo,
    })
    if (older.status === 'qualified') {
      qualifying = { kind: 'older_wallet', identifier: older.walletLower }
    } else if (older.status === 'retry') {
      return { outcome: 'retry_pending', reason: older.reason }
    } else if (analysis.retryableLookupPending) {
      return { outcome: 'retry_pending', reason: 'github_lookup_retry' }
    } else {
      return { outcome: 'missing_second_proof' }
    }
  }

  // Check on-chain drop open status (paused / claimsLeft) before reserving a slot
  const { state: chainState } = await readCachedContractState(cfg, deps)
  if (chainState?.paused) {
    return { outcome: 'paused' }
  }
  if (chainState && chainState.claimsLeft <= 0) {
    return { outcome: 'pool_full' }
  }

  const effectiveMaxClaims = chainState ? Math.min(cfg.maxClaims, chainState.maxClaims) : cfg.maxClaims
  const earliestWallet = analysis.earliestWallet
  const accountRef = deriveWelcomeDropAccountRef({
    userId,
    chain: cfg.chain,
    contractAddress: contractLower,
    secret: cfg.accountRefSecret ?? cfg.signerKey,
  })

  // Atomic reservation: advisory lock + re-check slot count + re-check identifier collisions + insert
  const lockKey = `proof-welcome-drop:${cfg.chain}:${contractLower}`
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`)

    const [dupUser] = await tx
      .select()
      .from(proofWelcomeDropEntries)
      .where(
        and(
          eq(proofWelcomeDropEntries.chain, cfg.chain),
          eq(proofWelcomeDropEntries.contractAddress, contractLower),
          eq(proofWelcomeDropEntries.userId, userId),
        ),
      )
      .limit(1)
    if (dupUser) {
      return { outcome: 'already_entered' as const, entry: dupUser }
    }

    // Count active (non-blocked) slots in DB
    const [slotRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(proofWelcomeDropEntries)
      .where(
        and(
          eq(proofWelcomeDropEntries.chain, cfg.chain),
          eq(proofWelcomeDropEntries.contractAddress, contractLower),
          ne(proofWelcomeDropEntries.status, 'blocked'),
        ),
      )
    const activeSlots = slotRow?.count ?? 0
    if (activeSlots >= effectiveMaxClaims) {
      return { outcome: 'pool_full' as const }
    }

    // Check wallet uniqueness across entries (even blocked ones)
    const [dupWallet] = await tx
      .select({ id: proofWelcomeDropEntries.id })
      .from(proofWelcomeDropEntries)
      .where(
        and(
          eq(proofWelcomeDropEntries.chain, cfg.chain),
          eq(proofWelcomeDropEntries.contractAddress, contractLower),
          eq(proofWelcomeDropEntries.walletAddress, earliestWallet.addressLower),
        ),
      )
      .limit(1)
    if (dupWallet) {
      return { outcome: 'identifier_already_used' as const }
    }

    // Check NONE of the account's identifiers have been used up by another account
    if (analysis.usedIdentifiers.length > 0) {
      const checks = analysis.usedIdentifiers.map((item) =>
        and(eq(proofWelcomeDropIdentifiers.kind, item.kind), eq(proofWelcomeDropIdentifiers.identifier, item.identifier)),
      )
      const [collision] = await tx
        .select({ id: proofWelcomeDropIdentifiers.id })
        .from(proofWelcomeDropIdentifiers)
        .where(
          and(
            eq(proofWelcomeDropIdentifiers.chain, cfg.chain),
            eq(proofWelcomeDropIdentifiers.contractAddress, contractLower),
            or(...checks),
          ),
        )
        .limit(1)
      if (collision) {
        return { outcome: 'identifier_already_used' as const }
      }
    }

    const [entry] = await tx
      .insert(proofWelcomeDropEntries)
      .values({
        chain: cfg.chain,
        contractAddress: contractLower,
        userId,
        identityId: earliestWallet.identityId,
        walletAddress: earliestWallet.addressLower,
        accountRef,
        qualifyingKind: qualifying.kind,
        qualifyingIdentifier: qualifying.identifier,
        status: 'queued',
        createdAt: now,
        updatedAt: now,
      })
      .returning()

    if (analysis.usedIdentifiers.length > 0) {
      await tx.insert(proofWelcomeDropIdentifiers).values(
        analysis.usedIdentifiers.map((item) => ({
          chain: cfg.chain,
          contractAddress: contractLower,
          entryId: entry.id,
          userId,
          kind: item.kind,
          identifier: item.identifier,
          displayLabel: item.displayLabel,
          createdAt: now,
        })),
      )
    }

    return { outcome: 'queued' as const, entry }
  })
}

/**
 * Fire-and-forget hook invoked immediately after a Virvi Proof external binding is verified.
 * Never throws; logs errors safely without interrupting the binding ceremony.
 */
export function onProofBindingVerified(userId: string): void {
  if (!config.proofDrop.enabled) return
  void evaluateAccountForWelcomeDrop(userId).catch((err) => {
    console.warn('[proof-welcome-drop] post-binding evaluation failed:', err instanceof Error ? err.message : String(err))
  })
}

export interface UserWelcomeDropStatusResponse {
  enabled: boolean
  chain?: 'polygon' | 'polygon-amoy'
  contractAddress?: string
  explorerBaseUrl?: string
  amountMana?: number
  maxClaims?: number
  slotsClaimed?: number
  slotsRemaining?: number
  paused?: boolean
  olderWalletEnabled?: boolean
  excluded?: boolean
  identifierCollision?: boolean
  entry?: {
    id: string
    status: 'queued' | 'sent' | 'paid' | 'failed' | 'blocked'
    walletAddress: string
    qualifyingKind: WelcomeDropQualifyingKind
    txHash: string | null
    explorerUrl: string | null
    paidAt: string | null
    createdAt: string
  } | null
  checklist?: {
    hasVerifiedWallet: boolean
    walletAddress: string | null
    hasSecondProof: boolean
    github: { linked: boolean; qualified: boolean; tooNew: boolean; retryPending: boolean }
    discord: { linked: boolean; qualified: boolean; tooNew: boolean }
    domain: { linked: boolean; qualified: boolean; privateSuffixRejected: boolean }
  } | null
}

/**
 * Returns Welcome Drop pool summary and (when authenticated) the caller's qualification
 * checklist and payout status for display on the Virvi Proof page.
 */
export async function getUserWelcomeDropStatus(
  userId: string | null,
  deps: WelcomeDropServiceDeps = {},
): Promise<UserWelcomeDropStatusResponse> {
  const cfg = deps.cfg ?? config.proofDrop
  if (!cfg.enabled || !cfg.contractAddress || !cfg.signerKey) {
    return { enabled: false }
  }
  const now = deps.now ? deps.now() : new Date()
  const contractLower = cfg.contractAddress.toLowerCase()
  const explorerBaseUrl = welcomeDropExplorerBaseUrl(cfg.chain)

  const [[slotCounts], chainRes] = await Promise.all([
    db
      .select({
        active: sql<number>`count(*) filter (where ${proofWelcomeDropEntries.status} <> 'blocked')::int`,
      })
      .from(proofWelcomeDropEntries)
      .where(
        and(
          eq(proofWelcomeDropEntries.chain, cfg.chain),
          eq(proofWelcomeDropEntries.contractAddress, contractLower),
        ),
      ),
    readCachedContractState(cfg, deps),
  ])

  const maxClaims = chainRes.state ? Math.min(cfg.maxClaims, chainRes.state.maxClaims) : cfg.maxClaims
  const slotsClaimed = Math.min(maxClaims, Math.max(slotCounts?.active ?? 0, chainRes.state?.claimsPaid ?? 0))
  const slotsRemaining = Math.max(0, maxClaims - slotsClaimed)

  if (!userId) {
    return {
      enabled: true,
      chain: cfg.chain,
      contractAddress: getAddress(cfg.contractAddress),
      explorerBaseUrl,
      amountMana: cfg.amountMana,
      maxClaims,
      slotsClaimed,
      slotsRemaining,
      paused: chainRes.state?.paused ?? false,
      olderWalletEnabled: Boolean(cfg.etherscanApiKey),
      entry: null,
      checklist: null,
    }
  }

  const [entry] = await db
    .select()
    .from(proofWelcomeDropEntries)
    .where(
      and(
        eq(proofWelcomeDropEntries.chain, cfg.chain),
        eq(proofWelcomeDropEntries.contractAddress, contractLower),
        eq(proofWelcomeDropEntries.userId, userId),
      ),
    )
    .limit(1)

  const excluded = !entry && (cfg.excludeUserIds.includes(userId) || (await isVirviAdmin(userId)))

  let checklist: UserWelcomeDropStatusResponse['checklist'] = null
  let identifierCollision = false

  if (!entry && !excluded) {
    const bindings = await loadUserBindings(userId)
    const analysis = await analyzeAccountBindings(bindings, now, deps.identifiersIo ?? defaultIdentifiersIo)
    checklist = {
      hasVerifiedWallet: analysis.progress.hasVerifiedWallet,
      walletAddress: analysis.progress.walletAddress,
      hasSecondProof: Boolean(analysis.qualifyingSecondProof),
      github: analysis.progress.github,
      discord: analysis.progress.discord,
      domain: analysis.progress.domain,
    }
    if (analysis.usedIdentifiers.length > 0) {
      const checks = analysis.usedIdentifiers.map((item) =>
        and(eq(proofWelcomeDropIdentifiers.kind, item.kind), eq(proofWelcomeDropIdentifiers.identifier, item.identifier)),
      )
      const [collision] = await db
        .select({ id: proofWelcomeDropIdentifiers.id })
        .from(proofWelcomeDropIdentifiers)
        .where(
          and(
            eq(proofWelcomeDropIdentifiers.chain, cfg.chain),
            eq(proofWelcomeDropIdentifiers.contractAddress, contractLower),
            ne(proofWelcomeDropIdentifiers.userId, userId),
            or(...checks),
          ),
        )
        .limit(1)
      identifierCollision = Boolean(collision)
    }
  }

  return {
    enabled: true,
    chain: cfg.chain,
    contractAddress: getAddress(cfg.contractAddress),
    explorerBaseUrl,
    amountMana: cfg.amountMana,
    maxClaims,
    slotsClaimed,
    slotsRemaining,
    paused: chainRes.state?.paused ?? false,
    olderWalletEnabled: Boolean(cfg.etherscanApiKey),
    excluded,
    identifierCollision,
    entry: entry
      ? {
          id: entry.id,
          status: entry.status,
          walletAddress: getAddress(entry.walletAddress),
          qualifyingKind: entry.qualifyingKind,
          txHash: entry.txHash,
          explorerUrl: entry.txHash ? welcomeDropExplorerTxUrl(cfg.chain, entry.txHash) : null,
          paidAt: entry.paidAt ? entry.paidAt.toISOString() : null,
          createdAt: entry.createdAt.toISOString(),
        }
      : null,
    checklist,
  }
}

export interface AdminWelcomeDropOverview {
  configured: boolean
  enabled: boolean
  enabledFlag: boolean
  chain: 'polygon' | 'polygon-amoy'
  contractAddress: string | null
  explorerBaseUrl: string
  amountMana: number
  maxClaims: number
  olderWalletEnabled: boolean
  counts: {
    queued: number
    sent: number
    paid: number
    failed: number
    blocked: number
    activeSlots: number
    slotsRemaining: number
  }
  contract: {
    claimsPaid: number
    claimsLeft: number
    maxClaims: number
    paused: boolean
    signer: string
    configuredSignerMatches: boolean
  } | null
  contractRpcError: string | null
  gasTank: {
    configured: boolean
    address: string | null
    balanceWei: string | null
    minWei: string
    low: boolean
  }
  entries: Array<{
    id: string
    userId: string
    userEmail: string | null
    userDisplayName: string | null
    walletAddress: string
    qualifyingKind: WelcomeDropQualifyingKind
    qualifyingIdentifier: string
    status: 'queued' | 'sent' | 'paid' | 'failed' | 'blocked'
    txHash: string | null
    explorerUrl: string | null
    attempts: number
    lastError: string | null
    blockedReason: string | null
    blockedAt: string | null
    paidAt: string | null
    createdAt: string
    identifiers: Array<{ kind: string; identifier: string; displayLabel: string | null }>
  }>
}

export async function listAdminWelcomeDrop(deps: WelcomeDropServiceDeps = {}): Promise<AdminWelcomeDropOverview> {
  const cfg = deps.cfg ?? config.proofDrop
  const gasKey = deps.gasKey !== undefined ? deps.gasKey : config.giveaways.gasKey
  const tankMinWei = deps.tankMinWei ?? config.giveaways.tankMinWeiByChain[cfg.chain]
  const explorerBaseUrl = welcomeDropExplorerBaseUrl(cfg.chain)
  const contractLower = cfg.contractAddress?.toLowerCase() ?? null

  const gasTankAddress = gasKey ? new Wallet(gasKey).address : null
  let gasTankBalanceWei: bigint | null = null
  const client = deps.chainClient === undefined ? (cfg.contractAddress ? welcomeDropChainClient(cfg.chain) : null) : deps.chainClient

  const [chainRes, balanceRes] = await Promise.all([
    cfg.contractAddress ? readCachedContractState(cfg, deps) : Promise.resolve({ state: null, rpcError: null }),
    client && gasTankAddress
      ? client.balanceWei(gasTankAddress).catch(() => null)
      : Promise.resolve(null),
  ])
  gasTankBalanceWei = balanceRes

  const configuredSignerAddress = cfg.signerKey ? new Wallet(cfg.signerKey).address : null

  const rawEntries = contractLower
    ? await db
        .select({
          entry: proofWelcomeDropEntries,
          userEmail: users.email,
          userDisplayName: users.displayName,
        })
        .from(proofWelcomeDropEntries)
        .leftJoin(users, eq(users.id, proofWelcomeDropEntries.userId))
        .where(
          and(
            eq(proofWelcomeDropEntries.chain, cfg.chain),
            eq(proofWelcomeDropEntries.contractAddress, contractLower),
          ),
        )
        .orderBy(desc(proofWelcomeDropEntries.createdAt))
    : []

  const entryIds = rawEntries.map((r) => r.entry.id)
  const identRows = entryIds.length
    ? await db
        .select()
        .from(proofWelcomeDropIdentifiers)
        .where(inArray(proofWelcomeDropIdentifiers.entryId, entryIds))
    : []

  const identsByEntry = new Map<string, Array<{ kind: string; identifier: string; displayLabel: string | null }>>()
  for (const row of identRows) {
    const arr = identsByEntry.get(row.entryId) ?? []
    arr.push({ kind: row.kind, identifier: row.identifier, displayLabel: row.displayLabel })
    identsByEntry.set(row.entryId, arr)
  }

  const counts = { queued: 0, sent: 0, paid: 0, failed: 0, blocked: 0, activeSlots: 0, slotsRemaining: cfg.maxClaims }
  for (const r of rawEntries) {
    counts[r.entry.status] += 1
  }
  counts.activeSlots = counts.queued + counts.sent + counts.paid + counts.failed
  const effectiveMax = chainRes.state ? Math.min(cfg.maxClaims, chainRes.state.maxClaims) : cfg.maxClaims
  counts.slotsRemaining = Math.max(0, effectiveMax - Math.max(counts.activeSlots, chainRes.state?.claimsPaid ?? 0))

  return {
    configured: Boolean(cfg.contractAddress && cfg.signerKey),
    enabled: cfg.enabled,
    enabledFlag: cfg.enabledFlag,
    chain: cfg.chain,
    contractAddress: cfg.contractAddress ? getAddress(cfg.contractAddress) : null,
    explorerBaseUrl,
    amountMana: cfg.amountMana,
    maxClaims: effectiveMax,
    olderWalletEnabled: Boolean(cfg.etherscanApiKey),
    counts,
    contract: chainRes.state
      ? {
          claimsPaid: chainRes.state.claimsPaid,
          claimsLeft: chainRes.state.claimsLeft,
          maxClaims: chainRes.state.maxClaims,
          paused: chainRes.state.paused,
          signer: chainRes.state.signer,
          configuredSignerMatches:
            Boolean(configuredSignerAddress) &&
            chainRes.state.signer.toLowerCase() === configuredSignerAddress!.toLowerCase(),
        }
      : null,
    contractRpcError: chainRes.rpcError,
    gasTank: {
      configured: Boolean(gasTankAddress),
      address: gasTankAddress,
      balanceWei: gasTankBalanceWei !== null ? gasTankBalanceWei.toString() : null,
      minWei: tankMinWei.toString(),
      low: gasTankBalanceWei !== null ? gasTankBalanceWei < tankMinWei : !gasTankAddress,
    },
    entries: rawEntries.map(({ entry, userEmail, userDisplayName }) => ({
      id: entry.id,
      userId: entry.userId,
      userEmail: userEmail ?? null,
      userDisplayName: userDisplayName ?? null,
      walletAddress: getAddress(entry.walletAddress),
      qualifyingKind: entry.qualifyingKind,
      qualifyingIdentifier: entry.qualifyingIdentifier,
      status: entry.status,
      txHash: entry.txHash,
      explorerUrl: entry.txHash ? welcomeDropExplorerTxUrl(cfg.chain, entry.txHash) : null,
      attempts: entry.attempts,
      lastError: entry.lastError,
      blockedReason: entry.blockedReason,
      blockedAt: entry.blockedAt ? entry.blockedAt.toISOString() : null,
      paidAt: entry.paidAt ? entry.paidAt.toISOString() : null,
      createdAt: entry.createdAt.toISOString(),
      identifiers: identsByEntry.get(entry.id) ?? [],
    })),
  }
}

export type BlockEntryResult =
  | { ok: true; entry: WelcomeDropEntryRow }
  | { ok: false; code: 'not_found' | 'already_dispatched'; message: string }

/**
 * Permanently blocks an unpaid Welcome Drop entry.
 * All identifiers associated with this entry remain in `proof_welcome_drop_identifiers` so
 * neither the account nor any of its identifiers can re-qualify, while its slot returns to the pool.
 */
export async function blockAdminWelcomeDropEntry(params: {
  entryId: string
  adminUserId: string
  reason?: string | null
  now?: Date
}): Promise<BlockEntryResult> {
  const now = params.now ?? new Date()
  const cleanReason = typeof params.reason === 'string' ? params.reason.trim().slice(0, 300) || null : null

  return db.transaction(async (tx) => {
    const [entry] = await tx
      .select()
      .from(proofWelcomeDropEntries)
      .where(eq(proofWelcomeDropEntries.id, params.entryId))
      .for('update')
      .limit(1)

    if (!entry) {
      return { ok: false as const, code: 'not_found' as const, message: 'Welcome drop entry not found' }
    }
    if (entry.status === 'blocked') {
      return { ok: true as const, entry }
    }
    if (entry.status === 'paid' || entry.status === 'sent') {
      return {
        ok: false as const,
        code: 'already_dispatched' as const,
        message: 'Cannot block an entry that has already been sent or paid on-chain',
      }
    }

    const [updated] = await tx
      .update(proofWelcomeDropEntries)
      .set({
        status: 'blocked',
        blockedAt: now,
        blockedByUserId: params.adminUserId,
        blockedReason: cleanReason,
        nextRetryAt: null,
        updatedAt: now,
      })
      .where(eq(proofWelcomeDropEntries.id, entry.id))
      .returning()

    return { ok: true as const, entry: updated }
  })
}
