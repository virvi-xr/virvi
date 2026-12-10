/**
 * Virvi authentication for hosted Hyperfy worlds (LIV-306).
 *
 * Flow:
 *   1. Visitor opens `https://<world>/virvi-auth/login`. The world server generates a PKCE verifier/challenge +
 *      state (stored in an HttpOnly SameSite=Lax cookie) and redirects to `${VIRVI_WEB_URL}/auth/world-login`.
 *   2. `/auth/world-login` validates the target world & redirect_uri via `GET /api/hyperfy/auth/world`, ensures
 *      the user is signed into Virvi, and calls `POST /api/hyperfy/auth/authorize` to mint a 60-second single-use
 *      authorization code bound to `(worldId, redirectOrigin, codeChallenge)`.
 *   3. The world's Node server exchanges the code server-to-server via `POST /api/hyperfy/auth/exchange` using
 *      `VIRVI_WORLD_KEY` + `VIRVI_WORLD_SECRET` (kept in the isolated worker thread, never exposed to app scripts)
 *      along with the PKCE `codeVerifier`.
 *   4. On reconnect, the world server calls `POST /api/hyperfy/auth/session` to refresh live scene role (`admin`,
 *      `builder`, or `visitor`), suspension status, and live `authPolicy` (`open` | `virvi_required`).
 *   5. When a signed-in Virvi user has edit access (`admin` | `builder`), we also upsert an active hosted pairing
 *      for `(worldId, userId, hyperfyPlayerId)` so the in-world Virvi HUD unlocks automatically via `virviVouch`
 *      with zero manual pairing code.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { and, eq, gt, isNull, lt } from 'drizzle-orm'
import type { HyperfyWorldAuthPolicy, HyperfyWorldRole } from '@virvixr/shared'
import { db } from '../db/connection.js'
import { hyperfyAuthCodes, hyperfyPairings, hyperfyWorlds, scenes, users } from '../db/schema.js'
import { sha256 } from '../auth/hash.js'
import { getSceneAccess } from '../auth/permissions.js'
import { freshSuspensions, isSuspended } from '../auth/suspensions.js'
import { verifiedWalletsOf } from '../analytics/claims.js'
import type { HyperfyWorldRow } from './worlds.js'

export const WORLD_AUTH_CODE_TTL_MS = 60_000
export const WORLD_AUTH_CODE_PREFIX = 'virvi_wc_'
export const HYPERFY_CALLBACK_PATH = '/virvi-auth/callback'

export const HYPERFY_ROLE_RANK: Record<HyperfyWorldRole, number> = {
  visitor: 0,
  builder: 1,
  admin: 2,
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/i
const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/
const STATE_RE = /^[A-Za-z0-9._~-]{1,256}$/
const LOCALHOST_ADDR_RE = /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i

export function parseWorldAuthPolicy(value: unknown): HyperfyWorldAuthPolicy | null {
  if (value === 'open' || value === 'virvi_required') return value
  return null
}

export function worldAuthPolicyOf(world: Pick<HyperfyWorldRow, 'authPolicy'>): HyperfyWorldAuthPolicy {
  return world.authPolicy === 'virvi_required' ? 'virvi_required' : 'open'
}

export function validateCodeChallenge(challenge: unknown): string | null {
  if (typeof challenge !== 'string' || !PKCE_CHALLENGE_RE.test(challenge)) return null
  return challenge
}

export function validateCodeVerifier(verifier: unknown): string | null {
  if (typeof verifier !== 'string' || !PKCE_VERIFIER_RE.test(verifier)) return null
  return verifier
}

export function validateAuthState(state: unknown): string | null {
  if (state === undefined || state === null || state === '') return null
  if (typeof state !== 'string' || !STATE_RE.test(state)) return null
  return state
}

export function pkceS256(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url')
}

export function verifyPkceS256(verifier: string, expectedChallenge: string): boolean {
  const actual = Buffer.from(pkceS256(verifier), 'ascii')
  const expected = Buffer.from(expectedChallenge, 'ascii')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

/**
 * Allowed callback origins for a hosted world's configured address.
 * Production worlds strictly require `https://<address>`. Localhost addresses (dev/test) allow http or https.
 */
export function allowedOriginsForAddress(address: string | null): string[] {
  if (!address) return []
  const cleaned = address.trim().toLowerCase()
  if (!cleaned || /[\s/\\@?#]/.test(cleaned)) return []
  if (LOCALHOST_ADDR_RE.test(cleaned)) {
    return [`http://${cleaned}`, `https://${cleaned}`]
  }
  return [`https://${cleaned}`]
}

/**
 * Strictly validates `redirectUri` against a hosted world's address:
 * - Origin must match `allowedOriginsForAddress(world.address)`
 * - Path must be `/virvi-auth/callback`
 * - No embedded credentials, no fragment, no query string (we append `code` and `state` ourselves)
 */
export function validateRedirectUriForWorld(
  world: Pick<HyperfyWorldRow, 'address'>,
  rawUri: unknown,
): { uri: string; origin: string } | null {
  if (typeof rawUri !== 'string' || rawUri.length === 0 || rawUri.length > 512) return null
  let parsed: URL
  try {
    parsed = new URL(rawUri)
  } catch {
    return null
  }
  if (parsed.username || parsed.password || parsed.hash || parsed.search) return null
  if (parsed.pathname !== HYPERFY_CALLBACK_PATH) return null
  const allowed = allowedOriginsForAddress(world.address)
  const origin = parsed.origin.toLowerCase()
  if (!allowed.includes(origin)) return null
  return { uri: `${origin}${HYPERFY_CALLBACK_PATH}`, origin }
}

export interface ResolvedAuthWorld {
  world: HyperfyWorldRow
  sceneName: string
}

/** Looks up a live hosted world by UUID or slug for the Sign in with Virvi flow. */
export async function resolveWorldForAuth(worldParam: unknown): Promise<ResolvedAuthWorld | null> {
  if (typeof worldParam !== 'string') return null
  const key = worldParam.trim()
  if (!key) return null

  const condition = UUID_RE.test(key)
    ? eq(hyperfyWorlds.id, key)
    : SLUG_RE.test(key)
      ? eq(hyperfyWorlds.slug, key.toLowerCase())
      : null
  if (!condition) return null

  const [row] = await db
    .select({
      world: hyperfyWorlds,
      sceneName: scenes.name,
      sceneOwnerId: scenes.ownerId,
    })
    .from(hyperfyWorlds)
    .innerJoin(scenes, eq(scenes.id, hyperfyWorlds.sceneId))
    .where(and(condition, eq(hyperfyWorlds.kind, 'hosted'), eq(hyperfyWorlds.status, 'running')))
    .limit(1)

  if (!row || !row.world.address || row.world.purgedAt) return null
  await freshSuspensions()
  if (isSuspended(row.world.ownerId) || isSuspended(row.sceneOwnerId)) return null
  return { world: row.world, sceneName: row.sceneName }
}

export interface HyperfyResolvedRole {
  role: HyperfyWorldRole
  rank: number
  canEditHud: boolean
}

/**
 * Computes a Virvi user's live Hyperfy world role from scene permissions:
 *   - scene owner or platform admin -> admin (rank 2, canEditHud)
 *   - cohost, editor, or active venue booking host/cohost -> builder (rank 1, canEditHud)
 *   - everyone else -> visitor (rank 0)
 */
export async function computeHyperfyWorldRole(
  userId: string,
  sceneId: string,
  isPlatformAdmin: boolean,
  now = new Date(),
): Promise<HyperfyResolvedRole> {
  const wallets = await verifiedWalletsOf(userId)
  const access = await getSceneAccess(
    {
      userId,
      wallet: wallets[0] ?? null,
      verified: true,
      role: isPlatformAdmin ? 'admin' : 'creator',
    },
    sceneId,
    now,
  )

  if (access.level === 'admin' || access.level === 'owner') {
    return { role: 'admin', rank: HYPERFY_ROLE_RANK.admin, canEditHud: true }
  }
  if (
    access.level === 'cohost' ||
    access.level === 'editor' ||
    (access.level === 'grant' && (access.booking?.role === 'host' || access.booking?.role === 'cohost'))
  ) {
    return { role: 'builder', rank: HYPERFY_ROLE_RANK.builder, canEditHud: true }
  }
  return { role: 'visitor', rank: HYPERFY_ROLE_RANK.visitor, canEditHud: false }
}

/**
 * Ensures a signed-in Virvi user with edit access has an active claimed hosted HUD pairing
 * for `(worldId, hyperfyPlayerId)`, so `app.virviVouch` automatically unlocks the HUD without
 * asking for a manual pairing code.
 */
async function ensureHostedHudPairing(
  worldId: string,
  userId: string,
  hyperfyPlayerId: string,
  displayName: string,
  now: Date,
): Promise<void> {
  const existing = await db
    .select({ id: hyperfyPairings.id, userId: hyperfyPairings.userId })
    .from(hyperfyPairings)
    .where(
      and(
        eq(hyperfyPairings.worldId, worldId),
        eq(hyperfyPairings.hyperfyPlayerId, hyperfyPlayerId),
        eq(hyperfyPairings.status, 'claimed'),
      ),
    )
    .limit(1)

  if (existing.length > 0 && existing[0].userId === userId) {
    await db
      .update(hyperfyPairings)
      .set({ lastUsedAt: now, playerName: displayName.slice(0, 64) })
      .where(eq(hyperfyPairings.id, existing[0].id))
    return
  }

  // If this playerId was previously paired to another user, revoke the stale pairing first.
  if (existing.length > 0) {
    await db
      .update(hyperfyPairings)
      .set({ status: 'revoked' })
      .where(eq(hyperfyPairings.id, existing[0].id))
  }

  await db.insert(hyperfyPairings).values({
    worldId,
    userId,
    codeHash: null,
    secretHash: null,
    hyperfyPlayerId,
    playerName: displayName.slice(0, 64),
    status: 'claimed',
    codeExpiresAt: now,
    expiresAt: null,
    lastUsedAt: now,
    createdAt: now,
  })
}

export async function createWorldAuthCode(input: {
  world: HyperfyWorldRow
  userId: string
  codeChallenge: string
  redirectUri: string
  state?: string | null
  now?: Date
}): Promise<{ code: string; redirectUrl: string; expiresAt: Date }> {
  const now = input.now ?? new Date()
  const validatedRedirect = validateRedirectUriForWorld(input.world, input.redirectUri)
  if (!validatedRedirect) {
    throw new Error('invalid_redirect_uri')
  }
  const challenge = validateCodeChallenge(input.codeChallenge)
  if (!challenge) {
    throw new Error('invalid_code_challenge')
  }
  const state = input.state === undefined || input.state === null || input.state === ''
    ? null
    : validateAuthState(input.state)
  if (input.state !== undefined && input.state !== null && input.state !== '' && !state) {
    throw new Error('invalid_state')
  }

  await freshSuspensions()
  if (isSuspended(input.userId)) {
    throw new Error('account_suspended')
  }

  const code = `${WORLD_AUTH_CODE_PREFIX}${randomBytes(32).toString('base64url')}`
  const expiresAt = new Date(now.getTime() + WORLD_AUTH_CODE_TTL_MS)

  // Opportunistically prune stale expired auth codes (> 1 hour old) so the table stays bounded.
  const pruneBefore = new Date(now.getTime() - 3_600_000)
  await db.delete(hyperfyAuthCodes).where(lt(hyperfyAuthCodes.expiresAt, pruneBefore))

  await db.insert(hyperfyAuthCodes).values({
    worldId: input.world.id,
    userId: input.userId,
    codeHash: sha256(code),
    codeChallenge: challenge,
    redirectOrigin: validatedRedirect.origin,
    expiresAt,
    createdAt: now,
  })

  const callback = new URL(validatedRedirect.uri)
  callback.searchParams.set('code', code)
  if (state) callback.searchParams.set('state', state)

  return { code, redirectUrl: callback.toString(), expiresAt }
}

export type ExchangeWorldAuthResult =
  | {
      ok: true
      virviUserId: string
      displayName: string
      role: HyperfyWorldRole
      rank: number
      canEditHud: boolean
      authPolicy: HyperfyWorldAuthPolicy
    }
  | {
      ok: false
      error: 'invalid_code' | 'invalid_verifier' | 'origin_mismatch' | 'account_suspended'
    }

export async function exchangeWorldAuthCode(input: {
  world: HyperfyWorldRow
  code: string
  codeVerifier: string
  redirectOrigin: string
  hyperfyPlayerId?: string | null
  now?: Date
}): Promise<ExchangeWorldAuthResult> {
  const now = input.now ?? new Date()
  const verifier = validateCodeVerifier(input.codeVerifier)
  if (!verifier) return { ok: false, error: 'invalid_verifier' }
  if (!input.code.startsWith(WORLD_AUTH_CODE_PREFIX) || input.code.length > 128) {
    return { ok: false, error: 'invalid_code' }
  }

  const normalizedOrigin = input.redirectOrigin.trim().toLowerCase()
  const allowedOrigins = allowedOriginsForAddress(input.world.address)
  if (!allowedOrigins.includes(normalizedOrigin)) {
    return { ok: false, error: 'origin_mismatch' }
  }

  // Atomically consume the single-use code only if unused, unexpired, and bound to this world & origin.
  const [consumed] = await db
    .update(hyperfyAuthCodes)
    .set({ usedAt: now })
    .where(
      and(
        eq(hyperfyAuthCodes.codeHash, sha256(input.code)),
        eq(hyperfyAuthCodes.worldId, input.world.id),
        eq(hyperfyAuthCodes.redirectOrigin, normalizedOrigin),
        isNull(hyperfyAuthCodes.usedAt),
        gt(hyperfyAuthCodes.expiresAt, now),
      ),
    )
    .returning()

  if (!consumed) {
    return { ok: false, error: 'invalid_code' }
  }

  // Verify PKCE S256 challenge after atomic consumption (a bad verifier still burns the code to stop brute-force).
  if (!verifyPkceS256(verifier, consumed.codeChallenge)) {
    return { ok: false, error: 'invalid_verifier' }
  }

  await freshSuspensions()
  const user = await db.query.users.findFirst({ where: eq(users.id, consumed.userId) })
  if (!user || user.suspendedAt || isSuspended(user.id)) {
    return { ok: false, error: 'account_suspended' }
  }

  const resolved = await computeHyperfyWorldRole(user.id, input.world.sceneId, user.role === 'admin', now)

  if (resolved.canEditHud && input.hyperfyPlayerId && input.hyperfyPlayerId.trim()) {
    await ensureHostedHudPairing(
      input.world.id,
      user.id,
      input.hyperfyPlayerId.trim().slice(0, 128),
      user.displayName,
      now,
    )
  }

  return {
    ok: true,
    virviUserId: user.id,
    displayName: user.displayName,
    role: resolved.role,
    rank: resolved.rank,
    canEditHud: resolved.canEditHud,
    authPolicy: worldAuthPolicyOf(input.world),
  }
}

export type VerifyWorldSessionResult =
  | {
      valid: true
      authPolicy: HyperfyWorldAuthPolicy
      virviUserId?: string
      displayName?: string
      role?: HyperfyWorldRole
      rank?: number
      canEditHud?: boolean
    }
  | {
      valid: false
      reason: 'not_found' | 'suspended'
      authPolicy: HyperfyWorldAuthPolicy
    }

/**
 * Re-verifies a Virvi user's live role and suspension status on Hyperfy WebSocket reconnect,
 * or returns the world's live `authPolicy` when called without `virviUserId` (for guest entry checks).
 */
export async function verifyWorldSession(input: {
  world: HyperfyWorldRow
  virviUserId?: string | null
  hyperfyPlayerId?: string | null
  now?: Date
}): Promise<VerifyWorldSessionResult> {
  const now = input.now ?? new Date()
  const authPolicy = worldAuthPolicyOf(input.world)

  if (!input.virviUserId) {
    return { valid: true, authPolicy }
  }
  if (!UUID_RE.test(input.virviUserId)) {
    return { valid: false, reason: 'not_found', authPolicy }
  }

  await freshSuspensions()
  const user = await db.query.users.findFirst({ where: eq(users.id, input.virviUserId) })
  if (!user) {
    return { valid: false, reason: 'not_found', authPolicy }
  }
  if (user.suspendedAt || isSuspended(user.id)) {
    return { valid: false, reason: 'suspended', authPolicy }
  }

  const resolved = await computeHyperfyWorldRole(user.id, input.world.sceneId, user.role === 'admin', now)

  if (resolved.canEditHud && input.hyperfyPlayerId && input.hyperfyPlayerId.trim()) {
    await ensureHostedHudPairing(
      input.world.id,
      user.id,
      input.hyperfyPlayerId.trim().slice(0, 128),
      user.displayName,
      now,
    )
  }

  return {
    valid: true,
    authPolicy,
    virviUserId: user.id,
    displayName: user.displayName,
    role: resolved.role,
    rank: resolved.rank,
    canEditHud: resolved.canEditHud,
  }
}
