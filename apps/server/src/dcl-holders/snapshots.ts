/**
 * Point-in-time Item Holders / Buyers Snapshots, Giveaway Allowlists & Shareable Eligibility Pages
 * (LIV-332).
 *
 * Privacy & security boundaries:
 * - Only verified collection creators & on-chain managers may freeze a snapshot (`403 creator_wallet_required`).
 * - Shareable eligibility pages are OFF by default (`isPublic = false`).
 * - Default public mode is `checker` (privacy-preserving: answers ONLY for the queried wallet, never lists other buyers).
 * - Opt-in `list` mode shows shortened wallets + public DCL names + active public Virvi Proof handles, NEVER purchase prices.
 * - Revoking a snapshot immediately disables its public page and excludes it from new giveaway attachments.
 */

import { randomBytes } from 'node:crypto'
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm'
import {
  HOLDERS_COLLECTION_ITEM_ID,
  normalizeHoldersNetwork,
  type DclHolderSnapshotDto,
  type DclHolderSnapshotFilterSummary,
  type DclHolderSnapshotPublicMode,
  type DclPublicEligibilityCheckResponse,
  type DclPublicSnapshotDto,
  type DclPublicSnapshotEntryDto,
  type GiveawayAllowlistSnapshotSummary,
  type HoldersNetwork,
} from '@virvixr/shared'
import { db } from '../db/connection.js'
import { dclItemHolderSnapshotEntries, dclItemHolderSnapshots } from '../db/schema.js'
import { resolveCreatorAccess, resolvePublicProofHandles } from './access.js'
import {
  filterHistoryEvents,
  filterHolders,
  type HistoryQueryParams,
  type HoldersQueryParams,
} from './query.js'
import { DECIMAL_UINT_RE, normalizeAddress } from './reconcile.js'
import { DclHoldersError, syncDclItem } from './sync.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SLUG_RE = /^[a-zA-Z0-9_-]{8,64}$/
const MAX_SNAPSHOT_ENTRIES = 50_000
const PUBLIC_LIST_MAX_ENTRIES = 500
const INSERT_CHUNK_SIZE = 500
const TITLE_MAX_LEN = 120

function newSlug(): string {
  return randomBytes(12).toString('base64url')
}

function cleanTitle(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback.slice(0, TITLE_MAX_LEN)
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  return (cleaned || fallback).slice(0, TITLE_MAX_LEN)
}

function shortWallet(addr: string): string {
  if (!addr || addr.length < 12) return addr
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`
}

type SnapshotRow = typeof dclItemHolderSnapshots.$inferSelect

function toCreatorDto(row: SnapshotRow): DclHolderSnapshotDto {
  return {
    id: row.id,
    slug: row.slug,
    publicPath: `/holders/${row.slug}`,
    title: row.title,
    network: row.network,
    contractAddress: row.contractAddress,
    itemId: row.itemId,
    itemName: row.itemName,
    collectionName: row.collectionName,
    thumbnail: row.thumbnail,
    view: row.view === 'history' ? 'history' : 'holders',
    filterSummary: (row.filterSummary ?? {}) as DclHolderSnapshotFilterSummary,
    walletCount: row.walletCount,
    isPublic: row.isPublic,
    publicMode: row.publicMode === 'list' ? 'list' : 'checker',
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    capturedAt: row.capturedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  }
}

export interface CreateSnapshotInput {
  network?: HoldersNetwork
  view: 'holders' | 'history'
  title?: string
  isPublic?: boolean
  publicMode?: DclHolderSnapshotPublicMode
  holdersFilters?: HoldersQueryParams
  historyFilters?: HistoryQueryParams
  filterSummary?: DclHolderSnapshotFilterSummary
}

/**
 * Freezes the active filtered holders or buyers list into an immutable snapshot.
 * Decentraland Polygon v2 (`MATIC`) requires a verified creator/manager wallet;
 * generic EVM NFT collections allow any signed-in Virvi dashboard user.
 */
export async function createHolderSnapshot(
  userId: string,
  rawContract: string,
  rawItemId: string,
  input: CreateSnapshotInput,
): Promise<DclHolderSnapshotDto> {
  const network: HoldersNetwork = normalizeHoldersNetwork(input.network) ?? 'MATIC'
  const contractAddress = normalizeAddress(rawContract)
  const itemId = String(rawItemId ?? '').trim()
  const validItemId =
    network === 'MATIC'
      ? DECIMAL_UINT_RE.test(itemId)
      : itemId === HOLDERS_COLLECTION_ITEM_ID || DECIMAL_UINT_RE.test(itemId)
  if (!contractAddress || !validItemId) {
    throw new DclHoldersError(400, 'invalid_item_id', 'Invalid contract address or item ID.')
  }

  const result = await syncDclItem(contractAddress, itemId, { network, allowAsync: true })
  const access = await resolveCreatorAccess(userId, {
    creator: result.summary.creator,
    managers: result.summary.managers,
    network,
  })
  if (!access.canExport) {
    throw new DclHoldersError(
      403,
      'creator_wallet_required',
      'Link and verify the Decentraland collection creator or manager wallet in Account Settings to create allowlist snapshots.',
    )
  }
  if (result.syncStatus === 'syncing') {
    throw new DclHoldersError(
      202,
      'sync_in_progress',
      'This item is still syncing. Try creating a snapshot once the sync finishes.',
      { retryAfterSeconds: result.retryAfterSeconds ?? 5 },
    )
  }

  interface EntryToInsert {
    wallet: string
    rank: number | null
    quantity: number | null
    dclName: string | null
    hasClaimedName: boolean
    proofHandle: string | null
    stillHolding: boolean | null
    occurredAt: Date | null
  }

  const entries: EntryToInsert[] = []
  const seenWallets = new Set<string>()

  if (input.view === 'holders') {
    const proofMap = await resolvePublicProofHandles(result.holders.map((h) => h.wallet))
    const filtered = filterHolders(result.holders, proofMap, input.holdersFilters ?? {})
    for (const h of filtered) {
      if (entries.length >= MAX_SNAPSHOT_ENTRIES) break
      const w = h.wallet.toLowerCase()
      if (seenWallets.has(w)) continue
      seenWallets.add(w)
      entries.push({
        wallet: w,
        rank: null,
        quantity: h.quantity,
        dclName: h.dclName,
        hasClaimedName: h.hasClaimedName,
        proofHandle: h.proofHandle,
        stillHolding: true,
        occurredAt: h.firstAcquiredAt ? new Date(h.firstAcquiredAt) : null,
      })
    }
  } else {
    const proofMap = await resolvePublicProofHandles(result.events.map((e) => e.buyer))
    const { rows } = filterHistoryEvents(result.events, proofMap, input.historyFilters ?? {})
    const dedupeBuyers = input.historyFilters?.dedupeBuyers ?? true
    for (const ev of rows) {
      if (entries.length >= MAX_SNAPSHOT_ENTRIES) break
      const w = ev.buyer.toLowerCase()
      if (seenWallets.has(w)) continue
      seenWallets.add(w)
      entries.push({
        wallet: w,
        rank: ev.rank,
        quantity: null,
        dclName: ev.dclName,
        hasClaimedName: ev.hasClaimedName,
        proofHandle: ev.proofHandle,
        stillHolding: dedupeBuyers ? ev.stillHoldingAny : ev.stillHoldingToken,
        occurredAt: ev.occurredAt ? new Date(ev.occurredAt) : null,
      })
    }
  }

  if (entries.length === 0) {
    throw new DclHoldersError(400, 'empty_snapshot', 'No wallets match the current filters to save.')
  }

  const itemLabel =
    result.summary.itemName ??
    result.summary.collectionName ??
    (itemId === HOLDERS_COLLECTION_ITEM_ID ? shortWallet(contractAddress) : `Item #${itemId}`)
  const defaultTitle =
    input.view === 'history' && input.historyFilters?.firstN
      ? `${itemLabel} — First ${input.historyFilters.firstN} buyers`
      : input.view === 'history'
        ? `${itemLabel} — Buyers snapshot`
        : `${itemLabel} — Holders snapshot`

  const title = cleanTitle(input.title, defaultTitle)
  const publicMode: DclHolderSnapshotPublicMode = input.publicMode === 'list' ? 'list' : 'checker'
  const isPublic = input.isPublic === true
  const now = new Date()

  const created = await db.transaction(async (tx) => {
    const [snap] = await tx
      .insert(dclItemHolderSnapshots)
      .values({
        creatorUserId: userId,
        slug: newSlug(),
        title,
        network,
        contractAddress,
        itemId,
        itemName: result.summary.itemName,
        collectionName: result.summary.collectionName,
        thumbnail: result.summary.thumbnail,
        view: input.view,
        filterSummary: (input.filterSummary ?? {}) as Record<string, unknown>,
        walletCount: entries.length,
        isPublic,
        publicMode,
        capturedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning()

    for (let i = 0; i < entries.length; i += INSERT_CHUNK_SIZE) {
      const chunk = entries.slice(i, i + INSERT_CHUNK_SIZE)
      await tx.insert(dclItemHolderSnapshotEntries).values(
        chunk.map((e) => ({
          snapshotId: snap.id,
          wallet: e.wallet,
          rank: e.rank,
          quantity: e.quantity,
          dclName: e.dclName,
          hasClaimedName: e.hasClaimedName,
          proofHandle: e.proofHandle,
          stillHolding: e.stillHolding,
          occurredAt: e.occurredAt,
        })),
      )
    }

    return snap
  })

  return toCreatorDto(created)
}

export async function listCreatorSnapshots(
  userId: string,
  filter: { network?: string; contractAddress?: string; itemId?: string } = {},
): Promise<DclHolderSnapshotDto[]> {
  const conds = [
    eq(dclItemHolderSnapshots.creatorUserId, userId),
    isNull(dclItemHolderSnapshots.revokedAt),
  ]
  if (filter.network) {
    const normNet = normalizeHoldersNetwork(filter.network)
    if (normNet) conds.push(eq(dclItemHolderSnapshots.network, normNet))
  }
  if (filter.contractAddress) {
    const normalized = normalizeAddress(filter.contractAddress)
    if (normalized) conds.push(eq(dclItemHolderSnapshots.contractAddress, normalized))
  }
  if (filter.itemId) {
    const trimmed = filter.itemId.trim()
    if (trimmed === HOLDERS_COLLECTION_ITEM_ID || DECIMAL_UINT_RE.test(trimmed)) {
      conds.push(eq(dclItemHolderSnapshots.itemId, trimmed))
    }
  }

  const rows = await db
    .select()
    .from(dclItemHolderSnapshots)
    .where(and(...conds))
    .orderBy(desc(dclItemHolderSnapshots.createdAt))
    .limit(100)

  return rows.map(toCreatorDto)
}

export async function updateCreatorSnapshot(
  userId: string,
  snapshotId: string,
  patch: {
    title?: string
    isPublic?: boolean
    publicMode?: DclHolderSnapshotPublicMode
    rotateSlug?: boolean
  },
): Promise<DclHolderSnapshotDto> {
  if (!UUID_RE.test(snapshotId)) {
    throw new DclHoldersError(404, 'snapshot_not_found', 'Snapshot not found.')
  }
  const [existing] = await db
    .select()
    .from(dclItemHolderSnapshots)
    .where(
      and(
        eq(dclItemHolderSnapshots.id, snapshotId),
        eq(dclItemHolderSnapshots.creatorUserId, userId),
        isNull(dclItemHolderSnapshots.revokedAt),
      ),
    )
    .limit(1)

  if (!existing) {
    throw new DclHoldersError(404, 'snapshot_not_found', 'Snapshot not found.')
  }

  const set: Partial<typeof dclItemHolderSnapshots.$inferInsert> = { updatedAt: new Date() }
  if (patch.title !== undefined) set.title = cleanTitle(patch.title, existing.title)
  if (typeof patch.isPublic === 'boolean') set.isPublic = patch.isPublic
  if (patch.publicMode === 'checker' || patch.publicMode === 'list') set.publicMode = patch.publicMode
  if (patch.rotateSlug === true) set.slug = newSlug()

  const [updated] = await db
    .update(dclItemHolderSnapshots)
    .set(set)
    .where(eq(dclItemHolderSnapshots.id, existing.id))
    .returning()

  return toCreatorDto(updated)
}

export async function revokeCreatorSnapshot(userId: string, snapshotId: string): Promise<{ revoked: true }> {
  if (!UUID_RE.test(snapshotId)) {
    throw new DclHoldersError(404, 'snapshot_not_found', 'Snapshot not found.')
  }
  const now = new Date()
  const updated = await db
    .update(dclItemHolderSnapshots)
    .set({ revokedAt: now, isPublic: false, updatedAt: now })
    .where(
      and(
        eq(dclItemHolderSnapshots.id, snapshotId),
        eq(dclItemHolderSnapshots.creatorUserId, userId),
        isNull(dclItemHolderSnapshots.revokedAt),
      ),
    )
    .returning({ id: dclItemHolderSnapshots.id })

  if (updated.length === 0) {
    throw new DclHoldersError(404, 'snapshot_not_found', 'Snapshot not found.')
  }
  return { revoked: true }
}

/**
 * Public read-only snapshot metadata for `/holders/:slug`.
 * Returns 404 when not found, revoked, or `isPublic = false`.
 * Only includes `entries` (shortened wallets + public names, NEVER prices) when `publicMode === 'list'`.
 */
export async function getPublicSnapshot(slug: string): Promise<DclPublicSnapshotDto | null> {
  if (!SLUG_RE.test(slug)) return null
  const [snap] = await db
    .select()
    .from(dclItemHolderSnapshots)
    .where(
      and(
        eq(dclItemHolderSnapshots.slug, slug),
        eq(dclItemHolderSnapshots.isPublic, true),
        isNull(dclItemHolderSnapshots.revokedAt),
      ),
    )
    .limit(1)

  if (!snap) return null

  const base: DclPublicSnapshotDto = {
    slug: snap.slug,
    title: snap.title,
    network: snap.network,
    contractAddress: snap.contractAddress,
    itemId: snap.itemId,
    itemName: snap.itemName,
    collectionName: snap.collectionName,
    thumbnail: snap.thumbnail,
    view: snap.view === 'history' ? 'history' : 'holders',
    filterSummary: (snap.filterSummary ?? {}) as DclHolderSnapshotFilterSummary,
    walletCount: snap.walletCount,
    publicMode: snap.publicMode === 'list' ? 'list' : 'checker',
    capturedAt: snap.capturedAt.toISOString(),
  }

  if (snap.publicMode === 'list') {
    const rows = await db
      .select({
        wallet: dclItemHolderSnapshotEntries.wallet,
        rank: dclItemHolderSnapshotEntries.rank,
        quantity: dclItemHolderSnapshotEntries.quantity,
        dclName: dclItemHolderSnapshotEntries.dclName,
        hasClaimedName: dclItemHolderSnapshotEntries.hasClaimedName,
        proofHandle: dclItemHolderSnapshotEntries.proofHandle,
        stillHolding: dclItemHolderSnapshotEntries.stillHolding,
      })
      .from(dclItemHolderSnapshotEntries)
      .where(eq(dclItemHolderSnapshotEntries.snapshotId, snap.id))
      .orderBy(
        asc(sql`coalesce(${dclItemHolderSnapshotEntries.rank}, 2147483647)`),
        desc(sql`coalesce(${dclItemHolderSnapshotEntries.quantity}, 0)`),
        asc(dclItemHolderSnapshotEntries.wallet),
      )
      .limit(PUBLIC_LIST_MAX_ENTRIES + 1)

    const truncated = rows.length > PUBLIC_LIST_MAX_ENTRIES
    const slice = truncated ? rows.slice(0, PUBLIC_LIST_MAX_ENTRIES) : rows
    base.entries = slice.map<DclPublicSnapshotEntryDto>((r) => ({
      rank: r.rank,
      quantity: r.quantity,
      walletShort: shortWallet(r.wallet),
      dclName: r.dclName,
      hasClaimedName: r.hasClaimedName,
      proofHandle: r.proofHandle,
      stillHolding: r.stillHolding,
    }))
    base.entriesTruncated = truncated
  }

  return base
}

/**
 * Privacy-preserving single-wallet eligibility check for `/holders/:slug`.
 * Never reveals other buyers' wallets or purchase prices.
 */
export async function checkPublicSnapshotEligibility(
  slug: string,
  rawWallet: string,
): Promise<DclPublicEligibilityCheckResponse | null> {
  if (!SLUG_RE.test(slug)) return null
  const wallet = normalizeAddress(rawWallet)
  if (!wallet) {
    throw new DclHoldersError(400, 'invalid_wallet', 'Enter a valid 0x Ethereum/Polygon wallet address.')
  }

  const [snap] = await db
    .select()
    .from(dclItemHolderSnapshots)
    .where(
      and(
        eq(dclItemHolderSnapshots.slug, slug),
        eq(dclItemHolderSnapshots.isPublic, true),
        isNull(dclItemHolderSnapshots.revokedAt),
      ),
    )
    .limit(1)

  if (!snap) return null

  const [entry] = await db
    .select()
    .from(dclItemHolderSnapshotEntries)
    .where(
      and(
        eq(dclItemHolderSnapshotEntries.snapshotId, snap.id),
        eq(dclItemHolderSnapshotEntries.wallet, wallet),
      ),
    )
    .limit(1)

  return {
    eligible: Boolean(entry),
    wallet,
    rank: entry?.rank ?? null,
    quantity: entry?.quantity ?? null,
    dclName: entry?.dclName ?? null,
    hasClaimedName: entry?.hasClaimedName ?? false,
    proofHandle: entry?.proofHandle ?? null,
    stillHolding: entry?.stillHolding ?? null,
    occurredAt: entry?.occurredAt ? entry.occurredAt.toISOString() : null,
    capturedAt: snap.capturedAt.toISOString(),
    walletCount: snap.walletCount,
  }
}

/**
 * Validates that a snapshot belongs to `ownerUserId` and is not revoked (used when attaching
 * an allowlist snapshot to a Virvi Giveaway / Reward Kiosk).
 */
export async function loadOwnedSnapshotSummary(
  ownerUserId: string,
  snapshotId: string,
): Promise<GiveawayAllowlistSnapshotSummary | null> {
  if (!UUID_RE.test(snapshotId)) return null
  const [snap] = await db
    .select({
      id: dclItemHolderSnapshots.id,
      title: dclItemHolderSnapshots.title,
      walletCount: dclItemHolderSnapshots.walletCount,
      capturedAt: dclItemHolderSnapshots.capturedAt,
    })
    .from(dclItemHolderSnapshots)
    .where(
      and(
        eq(dclItemHolderSnapshots.id, snapshotId),
        eq(dclItemHolderSnapshots.creatorUserId, ownerUserId),
        isNull(dclItemHolderSnapshots.revokedAt),
      ),
    )
    .limit(1)

  if (!snap) return null
  return {
    id: snap.id,
    title: snap.title,
    walletCount: snap.walletCount,
    capturedAt: snap.capturedAt.toISOString(),
  }
}

export async function loadSnapshotSummaryById(
  snapshotId: string | null | undefined,
): Promise<GiveawayAllowlistSnapshotSummary | null> {
  if (!snapshotId || !UUID_RE.test(snapshotId)) return null
  const [snap] = await db
    .select({
      id: dclItemHolderSnapshots.id,
      title: dclItemHolderSnapshots.title,
      walletCount: dclItemHolderSnapshots.walletCount,
      capturedAt: dclItemHolderSnapshots.capturedAt,
    })
    .from(dclItemHolderSnapshots)
    .where(eq(dclItemHolderSnapshots.id, snapshotId))
    .limit(1)

  if (!snap) return null
  return {
    id: snap.id,
    title: snap.title,
    walletCount: snap.walletCount,
    capturedAt: snap.capturedAt.toISOString(),
  }
}

/**
 * Fast indexed check used by Giveaways / Reward Kiosks (`visitor.ts`) to verify whether a
 * visitor's wallet is included in the attached allowlist snapshot.
 */
export async function isWalletOnSnapshotAllowlist(
  snapshotId: string,
  rawWallet: string,
): Promise<boolean> {
  const wallet = normalizeAddress(rawWallet)
  if (!wallet || !UUID_RE.test(snapshotId)) return false
  const [row] = await db
    .select({ id: dclItemHolderSnapshotEntries.id })
    .from(dclItemHolderSnapshotEntries)
    .where(
      and(
        eq(dclItemHolderSnapshotEntries.snapshotId, snapshotId),
        eq(dclItemHolderSnapshotEntries.wallet, wallet),
      ),
    )
    .limit(1)
  return Boolean(row)
}
