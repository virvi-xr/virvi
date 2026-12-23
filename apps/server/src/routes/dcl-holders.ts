/**
 * REST API & CSV export routes for Decentraland Item Holders & Buyers Lookup
 * (LIV-327, LIV-328, LIV-330).
 *
 * Access policy:
 * - Signed-in Virvi dashboard account required on every route (guests, trial, scene passes, and
 *   API keys receive `403 account_required`).
 * - Any signed-in Virvi user may inspect Polygon v2 holders, chronological purchase/mint history,
 *   resolve a Marketplace URL/URN, and trigger a rate-limited manual refresh.
 * - CSV export (`GET /api/dcl/items/:contractAddress/:itemId/export.csv`) requires a verified
 *   linked wallet matching the collection's on-chain `creator` or `managers` (`403 creator_wallet_required`).
 * - Every response sets `Cache-Control: private, no-store`.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import {
  getHoldersNetworkInfo,
  HOLDERS_COLLECTION_ITEM_ID,
  normalizeHoldersNetwork,
  parseNftLookupInput,
  type DclCreatorCollectionsResponse,
  type DclHistoryHoldingFilter,
  type DclHistoryResponse,
  type DclHoldersResponse,
  type DclHoldersSort,
  type DclItemRefreshResponse,
  type HoldersNetwork,
} from '@virvixr/shared'
import { renderHolderSnapshotOgCardPng } from '../og/cards.js'
import { verifiedWalletsOf } from '../analytics/claims.js'
import { authenticate } from '../middleware/auth.js'
import {
  isDashboardAccountSession,
  resolveCreatorAccess,
  resolvePublicProofHandles,
} from '../dcl-holders/access.js'
import {
  buildExportFilename,
  serializeHistoryCsv,
  serializeHoldersCsv,
} from '../dcl-holders/csv.js'
import {
  buildItemSummaryDto,
  clampLimit,
  clampPage,
  filterHistoryEvents,
  filterHolders,
  paginateList,
  parseBoolFlag,
  parseIsoDateBound,
  parsePositiveInt,
} from '../dcl-holders/query.js'
import { DECIMAL_UINT_RE, normalizeAddress } from '../dcl-holders/reconcile.js'
import {
  DclHoldersError,
  fetchCreatorPolygonItems,
  syncDclItem,
} from '../dcl-holders/sync.js'
import {
  checkPublicSnapshotEligibility,
  createHolderSnapshot,
  getPublicSnapshot,
  listCreatorSnapshots,
  revokeCreatorSnapshot,
  updateCreatorSnapshot,
} from '../dcl-holders/snapshots.js'

const VALID_SORTS = new Set<DclHoldersSort>(['quantity_desc', 'earliest_asc', 'latest_desc'])
const VALID_HOLDING = new Set<DclHistoryHoldingFilter>(['all', 'holding', 'sold'])

function requireDashboardAccount(request: FastifyRequest, reply: FastifyReply): boolean {
  reply.header('Cache-Control', 'private, no-store')
  if (!isDashboardAccountSession(request.user)) {
    reply.status(403).send({
      error: 'account_required',
      message: 'Sign in with a Virvi account to use Item Holders.',
    })
    return false
  }
  return true
}

function parseItemParams(
  params: { contractAddress?: string; itemId?: string },
  rawNetwork: unknown,
  reply: FastifyReply,
): { network: HoldersNetwork; contractAddress: string; itemId: string } | null {
  let network: HoldersNetwork = 'MATIC'
  if (rawNetwork !== undefined && rawNetwork !== null && rawNetwork !== '') {
    const parsedNet = typeof rawNetwork === 'string' ? normalizeHoldersNetwork(rawNetwork) : null
    if (!parsedNet) {
      reply.status(400).send({
        error: 'invalid_network',
        message: 'Unsupported network. Use MATIC, POLYGON, ETHEREUM, BASE, ARBITRUM, or OPTIMISM.',
      })
      return null
    }
    network = parsedNet
  }
  const contractAddress = normalizeAddress(params.contractAddress)
  const itemId = String(params.itemId ?? '').trim()
  const validItemId =
    network === 'MATIC'
      ? DECIMAL_UINT_RE.test(itemId)
      : itemId === HOLDERS_COLLECTION_ITEM_ID || DECIMAL_UINT_RE.test(itemId)
  if (!contractAddress || !validItemId) {
    reply.status(400).send({
      error: 'invalid_item_id',
      message:
        network === 'MATIC'
          ? 'Invalid Decentraland Polygon contract address or item ID.'
          : 'Invalid NFT contract address or token ID.',
    })
    return null
  }
  return { network, contractAddress, itemId }
}

function handleHoldersError(err: unknown, request: FastifyRequest, reply: FastifyReply) {
  if (err instanceof DclHoldersError) {
    if (err.status === 429 && typeof err.extra?.retryAfterSeconds === 'number') {
      reply.header('Retry-After', String(err.extra.retryAfterSeconds))
    }
    return reply.status(err.status).send({
      error: err.code,
      message: err.message,
      ...(err.extra ?? {}),
    })
  }
  request.log.error(err, 'dcl-holders route error')
  return reply.status(502).send({
    error: 'upstream_error',
    message: 'Unable to load Decentraland item data right now. Please try again shortly.',
  })
}

function parseHistoryQuery(
  q: Record<string, unknown>,
  reply: FastifyReply,
): {
  from: Date | null
  to: Date | null
  firstN: number | null
  holding: DclHistoryHoldingFilter
  includeFreeMints: boolean
  includeSecondary: boolean
  dedupeBuyers: boolean
  search: string
  page: number
  limit: number
} | null {
  let from: Date | null = null
  if (q.from !== undefined && q.from !== '') {
    from = parseIsoDateBound(q.from, false)
    if (!from) {
      reply.status(400).send({ error: 'invalid_date', message: 'Invalid "from" date filter.' })
      return null
    }
  }
  let to: Date | null = null
  if (q.to !== undefined && q.to !== '') {
    to = parseIsoDateBound(q.to, true)
    if (!to) {
      reply.status(400).send({ error: 'invalid_date', message: 'Invalid "to" date filter.' })
      return null
    }
  }
  if (from && to && from.getTime() > to.getTime()) {
    reply.status(400).send({ error: 'invalid_date_range', message: '"from" date must be before "to" date.' })
    return null
  }

  let firstN: number | null = null
  if (q.firstN !== undefined && q.firstN !== '') {
    firstN = parsePositiveInt(q.firstN, 100_000)
    if (firstN === null) {
      reply.status(400).send({ error: 'invalid_first_n', message: '"firstN" must be a positive integer.' })
      return null
    }
  }

  const holdingRaw = typeof q.holding === 'string' && q.holding.trim() ? q.holding.trim() : 'all'
  if (!VALID_HOLDING.has(holdingRaw as DclHistoryHoldingFilter)) {
    reply.status(400).send({ error: 'invalid_holding_filter', message: '"holding" must be all, holding, or sold.' })
    return null
  }

  return {
    from,
    to,
    firstN,
    holding: holdingRaw as DclHistoryHoldingFilter,
    // Confirmed product defaults: include all mints (free/airdrop + paid) and unique buyer wallets
    includeFreeMints: parseBoolFlag(q.includeFreeMints, true),
    includeSecondary: parseBoolFlag(q.includeSecondary, false),
    dedupeBuyers: parseBoolFlag(q.dedupeBuyers, true),
    search: typeof q.search === 'string' ? q.search.slice(0, 120) : '',
    page: clampPage(q.page),
    limit: clampLimit(q.limit),
  }
}

export default async function dclHoldersRoutes(app: FastifyInstance) {
  /**
   * GET /api/dcl/creator/collections
   * Lists Polygon v2 collections and items created or managed by the signed-in user's verified wallets.
   */
  app.get(
    '/api/dcl/creator/collections',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      if (!requireDashboardAccount(request, reply)) return
      try {
        const verifiedWallets = (await verifiedWalletsOf(request.user.id))
          .map((w) => normalizeAddress(w))
          .filter((w): w is string => w !== null)

        const items = verifiedWallets.length > 0
          ? await fetchCreatorPolygonItems(verifiedWallets, { includeManaged: true })
          : []

        const body: DclCreatorCollectionsResponse = {
          hasVerifiedWallet: verifiedWallets.length > 0,
          verifiedWallets,
          items: items.map((item) => ({
            ...item,
            category: item.category === 'wearable' || item.category === 'emote' ? item.category : null,
          })),
        }
        return reply.send(body)
      } catch (err) {
        return handleHoldersError(err, request, reply)
      }
    },
  )

  /**
   * GET /api/dcl/items/resolve?url=... (or ?input=...&network=...&tokenId=...)
   * Parses a Decentraland Marketplace URL / Polygon v2 URN, OpenSea URL, block explorer URL,
   * or EVM NFT contract address (with optional chain & tokenId).
   */
  app.get<{ Querystring: { url?: string; input?: string; network?: string; tokenId?: string } }>(
    '/api/dcl/items/resolve',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      if (!requireDashboardAccount(request, reply)) return
      const raw = request.query.input ?? request.query.url ?? ''
      const preferredNetwork = request.query.network ? normalizeHoldersNetwork(request.query.network) : null
      if (request.query.network && !preferredNetwork) {
        return reply.status(400).send({
          error: 'invalid_network',
          message: 'Unsupported network.',
        })
      }
      const parsed = parseNftLookupInput(raw, {
        preferredNetwork,
        tokenIdOverride: request.query.tokenId,
      })
      if (!parsed) {
        return reply.status(400).send({
          error: 'invalid_item_url',
          message:
            'Enter a valid Decentraland Marketplace URL/URN, OpenSea URL, block explorer link, or 0x NFT contract address.',
        })
      }
      return reply.send(parsed)
    },
  )

  /**
   * GET /api/dcl/items/:contractAddress/:itemId/holders
   * Returns current holders (DCL name + public Virvi Proof handle) and quantity held.
   */
  app.get<{
    Params: { contractAddress: string; itemId: string }
    Querystring: { network?: string; search?: string; minQuantity?: string; sort?: string; page?: string; limit?: string }
  }>(
    '/api/dcl/items/:contractAddress/:itemId/holders',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      if (!requireDashboardAccount(request, reply)) return
      const parsed = parseItemParams(request.params, request.query.network, reply)
      if (!parsed) return

      const q = request.query
      const sortRaw = typeof q.sort === 'string' && q.sort.trim() ? q.sort.trim() : 'quantity_desc'
      if (!VALID_SORTS.has(sortRaw as DclHoldersSort)) {
        return reply.status(400).send({ error: 'invalid_sort', message: 'Invalid sort option.' })
      }
      let minQuantity = 1
      if (q.minQuantity !== undefined && q.minQuantity !== '') {
        const parsedMin = parsePositiveInt(q.minQuantity, 100_000)
        if (parsedMin === null) {
          return reply.status(400).send({ error: 'invalid_min_quantity', message: '"minQuantity" must be a positive integer.' })
        }
        minQuantity = parsedMin
      }

      try {
        const result = await syncDclItem(parsed.contractAddress, parsed.itemId, {
          network: parsed.network,
          allowAsync: true,
        })
        const [access, proofMap] = await Promise.all([
          resolveCreatorAccess(request.user.id, {
            creator: result.summary.creator,
            managers: result.summary.managers,
            network: parsed.network,
          }),
          resolvePublicProofHandles(result.holders.map((h) => h.wallet)),
        ])

        if (result.syncStatus === 'syncing' && result.retryAfterSeconds) {
          reply.header('Retry-After', String(result.retryAfterSeconds))
        }

        const filtered = filterHolders(result.holders, proofMap, {
          search: typeof q.search === 'string' ? q.search.slice(0, 120) : '',
          minQuantity,
          sort: sortRaw as DclHoldersSort,
        })
        const paged = paginateList(filtered, clampPage(q.page), clampLimit(q.limit))

        const body: DclHoldersResponse = {
          syncStatus: result.syncStatus,
          stale: result.stale,
          ...(result.retryAfterSeconds ? { retryAfterSeconds: result.retryAfterSeconds } : {}),
          summary: buildItemSummaryDto(result, access),
          total: paged.total,
          page: paged.page,
          limit: paged.limit,
          totalPages: paged.totalPages,
          holders: paged.items,
        }
        return reply.send(body)
      } catch (err) {
        return handleHoldersError(err, request, reply)
      }
    },
  )

  /**
   * GET /api/dcl/items/:contractAddress/:itemId/history
   * Returns chronological purchase & mint history with deterministic First N ranking.
   */
  app.get<{
    Params: { contractAddress: string; itemId: string }
    Querystring: Record<string, unknown>
  }>(
    '/api/dcl/items/:contractAddress/:itemId/history',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      if (!requireDashboardAccount(request, reply)) return
      const parsed = parseItemParams(request.params, request.query.network, reply)
      if (!parsed) return

      const filters = parseHistoryQuery(request.query, reply)
      if (!filters) return

      try {
        const result = await syncDclItem(parsed.contractAddress, parsed.itemId, {
          network: parsed.network,
          allowAsync: true,
        })
        const [access, proofMap] = await Promise.all([
          resolveCreatorAccess(request.user.id, {
            creator: result.summary.creator,
            managers: result.summary.managers,
            network: parsed.network,
          }),
          resolvePublicProofHandles(result.events.map((e) => e.buyer)),
        ])

        if (result.syncStatus === 'syncing' && result.retryAfterSeconds) {
          reply.header('Retry-After', String(result.retryAfterSeconds))
        }

        const { rows, totalBeforeFirstN } = filterHistoryEvents(result.events, proofMap, filters)
        const paged = paginateList(rows, filters.page, filters.limit)

        const body: DclHistoryResponse = {
          syncStatus: result.syncStatus,
          stale: result.stale,
          ...(result.retryAfterSeconds ? { retryAfterSeconds: result.retryAfterSeconds } : {}),
          summary: buildItemSummaryDto(result, access),
          total: paged.total,
          totalBeforeFirstN,
          page: paged.page,
          limit: paged.limit,
          totalPages: paged.totalPages,
          events: paged.items,
        }
        return reply.send(body)
      } catch (err) {
        return handleHoldersError(err, request, reply)
      }
    },
  )

  /**
   * POST /api/dcl/items/:contractAddress/:itemId/refresh
   * Triggers a manual re-sync subject to per-item cooldown (`429 refresh_cooldown`).
   */
  app.post<{
    Params: { contractAddress: string; itemId: string }
    Querystring: { network?: string }
    Body: { network?: string } | null
  }>(
    '/api/dcl/items/:contractAddress/:itemId/refresh',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      if (!requireDashboardAccount(request, reply)) return
      const rawNet = request.query?.network ?? (request.body && typeof request.body === 'object' ? request.body.network : undefined)
      const parsed = parseItemParams(request.params, rawNet, reply)
      if (!parsed) return

      try {
        const result = await syncDclItem(parsed.contractAddress, parsed.itemId, {
          network: parsed.network,
          force: true,
          allowAsync: true,
        })
        const access = await resolveCreatorAccess(request.user.id, {
          creator: result.summary.creator,
          managers: result.summary.managers,
          network: parsed.network,
        })

        if (result.syncStatus === 'syncing' && result.retryAfterSeconds) {
          reply.header('Retry-After', String(result.retryAfterSeconds))
        }

        const body: DclItemRefreshResponse = {
          syncStatus: result.syncStatus,
          stale: result.stale,
          ...(result.retryAfterSeconds ? { retryAfterSeconds: result.retryAfterSeconds } : {}),
          summary: buildItemSummaryDto(result, access),
        }
        return reply.send(body)
      } catch (err) {
        return handleHoldersError(err, request, reply)
      }
    },
  )

  /**
   * GET /api/dcl/items/:contractAddress/:itemId/export.csv
   * Creator/manager-only filtered CSV export with formula-injection neutralization and audit logging.
   */
  app.get<{
    Params: { contractAddress: string; itemId: string }
    Querystring: Record<string, unknown>
  }>(
    '/api/dcl/items/:contractAddress/:itemId/export.csv',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 15, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      if (!requireDashboardAccount(request, reply)) return
      const parsed = parseItemParams(request.params, request.query.network, reply)
      if (!parsed) return

      const q = request.query
      const viewRaw = typeof q.view === 'string' && q.view.trim() ? q.view.trim() : 'holders'
      if (viewRaw !== 'holders' && viewRaw !== 'history') {
        return reply.status(400).send({ error: 'invalid_view', message: '"view" must be holders or history.' })
      }

      let historyFilters: ReturnType<typeof parseHistoryQuery> = null
      let holdersSort: DclHoldersSort = 'quantity_desc'
      let minQuantity = 1

      if (viewRaw === 'history') {
        historyFilters = parseHistoryQuery(q, reply)
        if (!historyFilters) return
      } else {
        const sortRaw = typeof q.sort === 'string' && q.sort.trim() ? q.sort.trim() : 'quantity_desc'
        if (!VALID_SORTS.has(sortRaw as DclHoldersSort)) {
          return reply.status(400).send({ error: 'invalid_sort', message: 'Invalid sort option.' })
        }
        holdersSort = sortRaw as DclHoldersSort
        if (q.minQuantity !== undefined && q.minQuantity !== '') {
          const parsedMin = parsePositiveInt(q.minQuantity, 100_000)
          if (parsedMin === null) {
            return reply.status(400).send({ error: 'invalid_min_quantity', message: '"minQuantity" must be a positive integer.' })
          }
          minQuantity = parsedMin
        }
      }

      try {
        const result = await syncDclItem(parsed.contractAddress, parsed.itemId, {
          network: parsed.network,
          allowAsync: true,
        })
        const access = await resolveCreatorAccess(request.user.id, {
          creator: result.summary.creator,
          managers: result.summary.managers,
          network: parsed.network,
        })

        // Confirmed policy: CSV export is gated to verified on-chain creator or managers
        if (!access.canExport) {
          return reply.status(403).send({
            error: 'creator_wallet_required',
            message: 'Link and verify the Decentraland collection creator or manager wallet in Account Settings to export CSVs.',
          })
        }

        if (result.syncStatus === 'syncing') {
          if (result.retryAfterSeconds) reply.header('Retry-After', String(result.retryAfterSeconds))
          return reply.status(202).send({
            error: 'sync_in_progress',
            message: 'This item is still syncing. Please retry once the sync finishes.',
            retryAfterSeconds: result.retryAfterSeconds ?? 5,
          })
        }

        let csvPayload: { csv: string; rowCount: number }
        if (viewRaw === 'holders') {
          const proofMap = await resolvePublicProofHandles(result.holders.map((h) => h.wallet))
          const filtered = filterHolders(result.holders, proofMap, {
            search: typeof q.search === 'string' ? q.search.slice(0, 120) : '',
            minQuantity,
            sort: holdersSort,
          })
          csvPayload = serializeHoldersCsv(filtered)
        } else {
          const proofMap = await resolvePublicProofHandles(result.events.map((e) => e.buyer))
          const { rows } = filterHistoryEvents(result.events, proofMap, historyFilters!)
          csvPayload = serializeHistoryCsv(rows)
        }

        const filename = buildExportFilename({
          itemName: result.summary.itemName,
          contractAddress: parsed.contractAddress,
          itemId: parsed.itemId,
          view: viewRaw,
          firstN: historyFilters?.firstN ?? null,
        })

        request.log.info(
          {
            audit: 'dcl_item_holders_csv_export',
            userId: request.user.id,
            contractAddress: parsed.contractAddress,
            itemId: parsed.itemId,
            view: viewRaw,
            rowCount: csvPayload.rowCount,
            accessRole: access.accessRole,
          },
          'dcl item holders CSV exported',
        )

        return reply
          .header('Cache-Control', 'private, no-store')
          .header('X-Content-Type-Options', 'nosniff')
          .header('Content-Disposition', `attachment; filename="${filename}"`)
          .type('text/csv; charset=utf-8')
          .send(csvPayload.csv)
      } catch (err) {
        return handleHoldersError(err, request, reply)
      }
    },
  )

  // ── Phase 2 (LIV-332): Allowlist Snapshots & Shareable Eligibility Page ──

  /**
   * POST /api/dcl/items/:contractAddress/:itemId/snapshots
   * Freezes the filtered holders/buyers list into an immutable snapshot (creator/manager only).
   */
  app.post<{
    Params: { contractAddress: string; itemId: string }
    Querystring: { network?: string }
    Body: Record<string, unknown>
  }>(
    '/api/dcl/items/:contractAddress/:itemId/snapshots',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 15, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      if (!requireDashboardAccount(request, reply)) return
      const b = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
      const parsed = parseItemParams(request.params, b.network ?? request.query?.network, reply)
      if (!parsed) return
      const viewRaw = typeof b.view === 'string' && b.view.trim() ? b.view.trim() : 'history'
      if (viewRaw !== 'holders' && viewRaw !== 'history') {
        return reply.status(400).send({ error: 'invalid_view', message: '"view" must be holders or history.' })
      }
      const publicMode = b.publicMode === 'list' ? 'list' : 'checker'
      const isPublic = b.isPublic === true
      const title = typeof b.title === 'string' ? b.title : undefined

      let holdersFilters: { search?: string; minQuantity?: number; sort?: DclHoldersSort } | undefined
      let historyFilters: ReturnType<typeof parseHistoryQuery> = null

      if (viewRaw === 'history') {
        historyFilters = parseHistoryQuery(b, reply)
        if (!historyFilters) return
      } else {
        const sortRaw = typeof b.sort === 'string' && b.sort.trim() ? b.sort.trim() : 'quantity_desc'
        if (!VALID_SORTS.has(sortRaw as DclHoldersSort)) {
          return reply.status(400).send({ error: 'invalid_sort', message: 'Invalid sort option.' })
        }
        let minQuantity = 1
        if (b.minQuantity !== undefined && b.minQuantity !== '') {
          const parsedMin = parsePositiveInt(b.minQuantity, 100_000)
          if (parsedMin === null) {
            return reply.status(400).send({ error: 'invalid_min_quantity', message: '"minQuantity" must be a positive integer.' })
          }
          minQuantity = parsedMin
        }
        holdersFilters = {
          search: typeof b.search === 'string' ? b.search.slice(0, 120) : '',
          minQuantity,
          sort: sortRaw as DclHoldersSort,
        }
      }

      const filterSummary =
        viewRaw === 'history' && historyFilters
          ? {
              firstN: historyFilters.firstN,
              holding: historyFilters.holding,
              from: typeof b.from === 'string' && b.from.trim() ? b.from.trim() : null,
              to: typeof b.to === 'string' && b.to.trim() ? b.to.trim() : null,
              includeFreeMints: historyFilters.includeFreeMints,
              includeSecondary: historyFilters.includeSecondary,
              dedupeBuyers: historyFilters.dedupeBuyers,
              ...(historyFilters.search ? { search: historyFilters.search } : {}),
            }
          : {
              minQuantity: holdersFilters?.minQuantity ?? 1,
              sort: holdersFilters?.sort ?? 'quantity_desc',
              ...(holdersFilters?.search ? { search: holdersFilters.search } : {}),
            }

      try {
        const snapshot = await createHolderSnapshot(request.user.id, parsed.contractAddress, parsed.itemId, {
          network: parsed.network,
          view: viewRaw,
          title,
          isPublic,
          publicMode,
          holdersFilters,
          historyFilters: historyFilters ?? undefined,
          filterSummary,
        })
        return reply.status(201).send({ snapshot })
      } catch (err) {
        return handleHoldersError(err, request, reply)
      }
    },
  )

  /**
   * GET /api/dcl/snapshots
   * Lists the signed-in creator's active (non-revoked) allowlist snapshots.
   */
  app.get<{ Querystring: { network?: string; contractAddress?: string; itemId?: string } }>(
    '/api/dcl/snapshots',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      if (!requireDashboardAccount(request, reply)) return
      try {
        const snapshots = await listCreatorSnapshots(request.user.id, {
          network: request.query.network,
          contractAddress: request.query.contractAddress,
          itemId: request.query.itemId,
        })
        return reply.send({ snapshots })
      } catch (err) {
        return handleHoldersError(err, request, reply)
      }
    },
  )

  /**
   * PATCH /api/dcl/snapshots/:snapshotId
   * Toggle public eligibility link on/off, switch `checker`/`list` mode, rename, or rotate slug.
   */
  app.patch<{ Params: { snapshotId: string }; Body: Record<string, unknown> }>(
    '/api/dcl/snapshots/:snapshotId',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      if (!requireDashboardAccount(request, reply)) return
      const b = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
      if (b.publicMode !== undefined && b.publicMode !== 'checker' && b.publicMode !== 'list') {
        return reply.status(400).send({ error: 'invalid_public_mode', message: '"publicMode" must be checker or list.' })
      }
      try {
        const snapshot = await updateCreatorSnapshot(request.user.id, request.params.snapshotId, {
          title: typeof b.title === 'string' ? b.title : undefined,
          isPublic: typeof b.isPublic === 'boolean' ? b.isPublic : undefined,
          publicMode: b.publicMode === 'list' || b.publicMode === 'checker' ? b.publicMode : undefined,
          rotateSlug: b.rotateSlug === true,
        })
        return reply.send({ snapshot })
      } catch (err) {
        return handleHoldersError(err, request, reply)
      }
    },
  )

  /**
   * DELETE /api/dcl/snapshots/:snapshotId
   * Revokes a snapshot and immediately shuts down its public eligibility link.
   */
  app.delete<{ Params: { snapshotId: string } }>(
    '/api/dcl/snapshots/:snapshotId',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 15, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      if (!requireDashboardAccount(request, reply)) return
      try {
        const res = await revokeCreatorSnapshot(request.user.id, request.params.snapshotId)
        return reply.send(res)
      } catch (err) {
        return handleHoldersError(err, request, reply)
      }
    },
  )

  /**
   * GET /api/public/dcl-holders/:slug
   * Public read-only eligibility snapshot metadata (and opt-in shortened list if `publicMode === 'list'`).
   * Unauthenticated, strictly rate-limited, returns 404 when private or revoked.
   */
  app.get<{ Params: { slug: string } }>(
    '/api/public/dcl-holders/:slug',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      try {
        const snap = await getPublicSnapshot(request.params.slug)
        if (!snap) {
          return reply.status(404).send({
            error: 'snapshot_not_found',
            message: 'This eligibility page is not available or has been turned off by the creator.',
          })
        }
        return reply.send({ snapshot: snap })
      } catch (err) {
        return handleHoldersError(err, request, reply)
      }
    },
  )

  /**
   * GET /api/public/dcl-holders/:slug/check?wallet=0x...
   * Privacy-preserving single-wallet eligibility lookup (rate-limited).
   */
  app.get<{ Params: { slug: string }; Querystring: { wallet?: string } }>(
    '/api/public/dcl-holders/:slug/check',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      try {
        const result = await checkPublicSnapshotEligibility(request.params.slug, request.query.wallet ?? '')
        if (!result) {
          return reply.status(404).send({
            error: 'snapshot_not_found',
            message: 'This eligibility page is not available or has been turned off by the creator.',
          })
        }
        return reply.send(result)
      } catch (err) {
        return handleHoldersError(err, request, reply)
      }
    },
  )

  /**
   * GET /api/public/dcl-holders/:slug/og.png
   * Renders a 1200x630 social preview card for a public eligibility snapshot (returns 404 if private/revoked).
   * Never reveals private wallet addresses or purchase prices.
   */
  app.get<{ Params: { slug: string } }>(
    '/api/public/dcl-holders/:slug/og.png',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request, reply) => {
      try {
        const snap = await getPublicSnapshot(request.params.slug)
        if (!snap) {
          return reply.status(404).send({ error: 'snapshot_not_found', message: 'Eligibility page not found.' })
        }
        const netInfo = getHoldersNetworkInfo(snap.network)
        const itemLabel =
          snap.itemName ??
          snap.collectionName ??
          (snap.itemId === HOLDERS_COLLECTION_ITEM_ID
            ? `${snap.contractAddress.slice(0, 6)}…${snap.contractAddress.slice(-4)}`
            : `Item #${snap.itemId}`)
        const png = await renderHolderSnapshotOgCardPng({
          title: snap.title,
          networkLabel: netInfo.shortLabel,
          itemLabel,
          collectionName: snap.collectionName,
          walletCount: snap.walletCount,
          slug: snap.slug,
        })
        return reply
          .header('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600')
          .type('image/png')
          .send(png)
      } catch (err) {
        return handleHoldersError(err, request, reply)
      }
    },
  )
}
