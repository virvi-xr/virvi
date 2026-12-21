/**
 * Access control & privacy boundaries for Decentraland Item Holders Lookup (LIV-327).
 *
 * Confirmed policy:
 * - Any signed-in Virvi dashboard account may inspect public Polygon v2 item holders & history.
 * - Guest, trial, scene-pass, and API-key sessions are rejected (`403 account_required`).
 * - CSV exports and creator-only actions require a verified linked wallet matching the on-chain
 *   collection `creator` or `managers` (`403 creator_wallet_required`).
 * - Public Virvi Proof handles are attached ONLY when an active, non-archived Ethereum binding
 *   exists on an active Virvi Proof identity. No private Virvi user data (emails, user IDs,
 *   unlinked wallets) is ever returned.
 */

import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import { isEvmNftNetwork, type DclItemAccessRole, type HoldersNetwork } from '@virvixr/shared'
import { verifiedWalletsOf } from '../analytics/claims.js'
import { db } from '../db/connection.js'
import { identities, identityBindings } from '../db/schema.js'
import type { AuthUser } from '../middleware/auth.js'
import { normalizeAddress } from './reconcile.js'

export interface PublicProofHandleInfo {
  handle: string
  displayName: string
}

export interface CreatorAccessResult {
  canExport: boolean
  accessRole: DclItemAccessRole
  verifiedWallets: string[]
}

/**
 * Returns true only for full signed-in Virvi dashboard accounts (rejects guests, trial sessions,
 * scene/world/AR/preview passes, and API keys).
 */
export function isDashboardAccountSession(user: AuthUser | undefined): boolean {
  if (!user?.id) return false
  if (
    user.guest ||
    user.kind === 'scene' ||
    user.kind === 'trial' ||
    user.trial ||
    user.via ||
    user.viaApiKey ||
    user.readOnlyKey
  ) {
    return false
  }
  return true
}

/**
 * Checks whether any of the signed-in user's verified, non-blocked wallets matches the
 * collection's on-chain `creator` or `managers` list.
 *
 * For generic EVM NFT collections (`network !== 'MATIC'`), CSV export and allowlist snapshot
 * creation are enabled for all signed-in dashboard accounts so creators can gate wearable drops
 * or giveaways using any ERC-721 / ERC-1155 pass (including OpenSea/Thirdweb/Manifold/Safe or
 * partner community collections). Decentraland Polygon v2 (`network === 'MATIC'`) retains strict
 * on-chain creator/manager gating.
 */
export async function resolveCreatorAccess(
  userId: string,
  collection: { creator: string | null; managers: ReadonlyArray<string>; network?: HoldersNetwork | string },
): Promise<CreatorAccessResult> {
  const isGenericNft = isEvmNftNetwork(collection.network)
  const verifiedWallets = (await verifiedWalletsOf(userId))
    .map((w) => normalizeAddress(w))
    .filter((w): w is string => w !== null)

  if (verifiedWallets.length === 0) {
    return { canExport: isGenericNft, accessRole: 'viewer', verifiedWallets: [] }
  }

  const walletSet = new Set(verifiedWallets)
  const creator = normalizeAddress(collection.creator)
  if (creator && walletSet.has(creator)) {
    return { canExport: true, accessRole: 'creator', verifiedWallets }
  }

  for (const m of collection.managers) {
    const normalized = normalizeAddress(m)
    if (normalized && walletSet.has(normalized)) {
      return { canExport: true, accessRole: 'manager', verifiedWallets }
    }
  }

  return { canExport: isGenericNft, accessRole: 'viewer', verifiedWallets }
}

const PROOF_LOOKUP_CHUNK_SIZE = 500

/**
 * Resolves PUBLIC Virvi Proof handles for a batch of wallet addresses.
 *
 * Privacy guarantee:
 * - Only queries `identity_bindings` with `kind = 'ethereum'`, `status = 'active'`, `archived_at IS NULL`
 *   joined to `identities` with `status = 'active'`.
 * - Revoked, compromised, disputed, archived, locked, and retired bindings are excluded.
 * - Never queries `users` or `user_auth_methods`; never exposes emails, private linked wallets, or user IDs.
 */
export async function resolvePublicProofHandles(
  wallets: ReadonlyArray<string>,
): Promise<Map<string, PublicProofHandleInfo>> {
  const unique = [
    ...new Set(wallets.map((w) => normalizeAddress(w)).filter((w): w is string => w !== null)),
  ]
  const out = new Map<string, PublicProofHandleInfo>()
  if (unique.length === 0) return out

  for (let i = 0; i < unique.length; i += PROOF_LOOKUP_CHUNK_SIZE) {
    const chunk = unique.slice(i, i + PROOF_LOOKUP_CHUNK_SIZE)
    const rows = await db
      .select({
        wallet: identityBindings.externalId,
        handle: identities.handle,
        displayName: identities.displayName,
      })
      .from(identityBindings)
      .innerJoin(identities, eq(identityBindings.identityId, identities.id))
      .where(
        and(
          eq(identityBindings.kind, 'ethereum'),
          inArray(identityBindings.externalId, chunk),
          eq(identityBindings.status, 'active'),
          isNull(identityBindings.archivedAt),
          eq(identities.status, 'active'),
        ),
      )
      .orderBy(asc(identityBindings.verifiedAt), asc(identityBindings.id))

    for (const row of rows) {
      const w = normalizeAddress(row.wallet)
      if (!w || out.has(w)) continue
      out.set(w, {
        handle: row.handle,
        displayName: row.displayName,
      })
    }
  }

  return out
}
