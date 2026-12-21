import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import {
  VENUE_SCOPES,
  OUTSIDE_AREA,
  insideEditAreas,
  outsideAreaMessage,
  type EditArea,
  type BookingWindow,
  type VenueAccessMessage,
  type VenueRole,
  type VenueRules,
  type VenueScope,
} from '@virvixr/shared'
import { db } from '../db/connection.js'
import { accessGrants, bookings, sceneCollaborators, sceneRoles, scenes, venues } from '../db/schema.js'
import type { Actor } from './actor.js'
import { sceneRoleAccess } from './scene-roles.js'

export type SceneScope = VenueScope | 'scene.edit' | 'scene.admin' | 'analytics.view' | 'roles.manage' | 'events.run'
export type AccessLevel = 'admin' | 'owner' | 'cohost' | 'editor' | 'tenant' | 'viewer' | 'grant' | 'none'

export interface BookingAccess {
  bookingId: string
  grantId: string
  role: VenueRole
  bookingPresetId: string | null
  window: BookingWindow
  validUntil: Date
  rentableElementIds: Set<string>
}

export interface SceneAccess {
  level: AccessLevel
  scopes: Set<SceneScope>
  booking: BookingAccess | null
  /**
   * A tenant's areas (LIV-32): an editor limited to part of the scene. A tenant has no scopes, so every scope check
   * refuses them; only the item and copy routes let them in, for what lies inside an area (tenantMay*).
   */
  areas?: EditArea[]
}

const ALL_SCOPES: SceneScope[] = [...VENUE_SCOPES, 'scene.edit', 'scene.admin', 'analytics.view', 'roles.manage', 'events.run']
const EDITOR_SCOPES: SceneScope[] = [...VENUE_SCOPES.filter((s) => s !== 'crew'), 'scene.edit', 'analytics.view', 'events.run']
const NONE: SceneAccess = { level: 'none', scopes: new Set(), booking: null }

const full = (level: 'admin' | 'owner' | 'cohost'): SceneAccess => ({ level, scopes: new Set(ALL_SCOPES), booking: null })

/** Everything a scene allows, including role management. Co-hosts included; see isHostAccess for host-only actions. */
export function isFullAccess(access: SceneAccess) {
  return access.level === 'admin' || access.level === 'owner' || access.level === 'cohost'
}

/** Host-only actions: transfer host, delete the scene, delete analytics data. */
export function isHostAccess(access: SceneAccess) {
  return access.level === 'admin' || access.level === 'owner'
}

/** The edit role this access gives (host, co-host or editor), or null for anything less. Pairing and preview approvals use it. */
export function roleForAccess(a: SceneAccess): 'host' | 'cohost' | 'editor' | null {
  if (a.level === 'admin' || a.level === 'owner') return 'host'
  if (a.level === 'cohost') return 'cohost'
  if (a.level === 'editor') return 'editor'
  if (a.level === 'grant' && (a.booking?.role === 'host' || a.booking?.role === 'cohost')) return a.booking.role
  return null
}

export function hasScope(access: SceneAccess, scope: SceneScope) {
  return access.scopes.has(scope)
}

const SCENE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const minutes = (n: number) => n * 60_000

export function liveWindowStart(b: { startsAt: Date }, rules: VenueRules) {
  return new Date(b.startsAt.getTime() - minutes(rules.setupLeadMinutes))
}

export function liveWindowEnd(b: { endsAt: Date }, rules: VenueRules) {
  return new Date(b.endsAt.getTime() + minutes(rules.graceMinutes))
}

export function bookingWindowAt(b: { startsAt: Date; endsAt: Date }, rules: VenueRules, at: Date): BookingWindow | null {
  if (at < liveWindowStart(b, rules)) return 'setup'
  if (at < liveWindowEnd(b, rules)) return 'live'
  return null
}

/** Use the same verified identity, booking status and grant lifetime for scene and booking-specific access. */
export function activeGrantWhere(actor: Actor, at: Date) {
  if (!actor.userId || !actor.verified || actor.trial) return sql`false`
  const subject = actor.wallet
    ? or(eq(accessGrants.userId, actor.userId), eq(accessGrants.walletAddress, actor.wallet))
    : eq(accessGrants.userId, actor.userId)
  return and(
    isNull(accessGrants.revokedAt),
    lte(accessGrants.validFrom, at),
    gt(accessGrants.validUntil, at),
    inArray(bookings.status, ['confirmed', 'live']),
    subject,
  )
}

export function accessFromGrant(row: {
  grant: typeof accessGrants.$inferSelect
  booking: typeof bookings.$inferSelect
  venue: typeof venues.$inferSelect
}, at: Date): SceneAccess {
  const window = bookingWindowAt(row.booking, row.venue.rules, at)
  if (!window) return NONE
  return {
    level: 'grant',
    scopes: new Set(row.grant.scopes),
    booking: {
      bookingId: row.booking.id,
      grantId: row.grant.id,
      role: row.grant.role,
      bookingPresetId: row.booking.bookingPresetId,
      window,
      validUntil: row.grant.validUntil,
      rentableElementIds: new Set(row.venue.rentableElementIds),
    },
  }
}

/**
 * What `actor` may do in the scene. A deleted scene (LIV-83) gives no access to anyone, admins included: only the
 * delete routes' own check (scenes/deleted.ts mayManageDeletion) reaches it, to restore or purge it.
 */
export async function getSceneAccess(actor: Actor, sceneId: string, at = new Date()): Promise<SceneAccess> {
  // A trial owns its own scenes and nothing else: no admin, collaborator, role or grant paths.
  if (actor.trial) {
    if (!actor.userId) return NONE
    const own = await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId), columns: { ownerId: true, deletedAt: true } })
    return own?.ownerId === actor.userId && !own.deletedAt ? full('owner') : NONE
  }
  if (!actor.userId || !actor.verified) return NONE
  if (actor.role === 'admin') {
    // Not a scene id: as before, the route's own lookup answers (no query on a malformed uuid)
    if (!SCENE_UUID.test(sceneId)) return full('admin')
    const s = await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId), columns: { deletedAt: true } })
    return s?.deletedAt ? NONE : full('admin')
  }

  const scene = await db.query.scenes.findFirst({ where: eq(scenes.id, sceneId) })
  if (!scene || scene.deletedAt) return NONE
  if (scene.ownerId === actor.userId) return full('owner')

  const collab = await db.query.sceneCollaborators.findFirst({
    where: and(eq(sceneCollaborators.sceneId, sceneId), eq(sceneCollaborators.userId, actor.userId)),
  })
  // The strongest of the person's collaborator invite and wallet role: a co-host who is also an account editor is a co-host
  const { role, tenant, areas } = await sceneRoleAccess(sceneId, actor)
  if (role === 'cohost') return full('cohost')
  if (collab?.role === 'editor' || role === 'editor') return { level: 'editor', scopes: new Set(EDITOR_SCOPES), booking: null }
  // A tenant (LIV-32): stronger than a booking grant or viewing; a malformed stored area limits them to nothing
  if (tenant) return { level: 'tenant', scopes: new Set(), booking: null, areas }

  // Prefer a booking that is live, then the soonest one.
  const [row] = await db
    .select({ grant: accessGrants, booking: bookings, venue: venues })
    .from(accessGrants)
    .innerJoin(bookings, eq(accessGrants.bookingId, bookings.id))
    .innerJoin(venues, eq(bookings.venueId, venues.id))
    .where(and(eq(accessGrants.sceneId, sceneId), activeGrantWhere(actor, at)))
    .orderBy(desc(sql`(${bookings.status} = 'live')`), asc(bookings.startsAt))
    .limit(1)

  if (row) {
    const access = accessFromGrant(row, at)
    if (access.booking) return access
  }

  if (collab || role === 'viewer') return { level: 'viewer', scopes: new Set<SceneScope>(['analytics.view']), booking: null }
  return NONE
}

/** The actor's active grant for one specific booking, or null. */
export async function getBookingGrant(actor: Actor, bookingId: string, at = new Date()) {
  const [row] = await db
    .select({ grant: accessGrants })
    .from(accessGrants)
    .innerJoin(bookings, eq(accessGrants.bookingId, bookings.id))
    .where(and(eq(accessGrants.bookingId, bookingId), activeGrantWhere(actor, at)))
    .limit(1)
  return row?.grant ?? null
}

export async function can(actor: Actor, sceneId: string, scope: SceneScope, at = new Date()) {
  const access = await getSceneAccess(actor, sceneId, at)
  if (!access.scopes.has(scope)) return { ok: false, target: null } as const
  if (access.level !== 'grant') return { ok: true, target: 'live' } as const
  return {
    ok: true,
    target: access.booking!.window === 'live' ? 'live' : 'bookingPreset',
    bookingId: access.booking!.bookingId,
  } as const
}

const PLAYLIST_KEYS = new Set(['playlist', 'playlistIndex'])
const GRANT_FIELD_KEYS = new Set(['enabled'])

/**
 * Scopes a grant holder needs for this change, or null if grant holders may never make it. Giveaway kiosks
 * (`claim_point`) have no venue scope: a kiosk links a giveaway, which only the scene's editors place.
 */
export function scopesForElementChange(type: string, propertyKeys: string[], fieldKeys: string[]): VenueScope[] | null {
  if (fieldKeys.some((k) => !GRANT_FIELD_KEYS.has(k))) return null
  const base: VenueScope | null =
    type === 'video' || type === 'image' || type === 'nft' || type === 'ad_space' ? 'screens' : type === 'sound' ? 'audio' : null
  if (!base) return null
  const needed = new Set<VenueScope>()
  for (const k of propertyKeys) needed.add(type === 'video' && PLAYLIST_KEYS.has(k) ? 'playlist' : base)
  if (fieldKeys.length || needed.size === 0) needed.add(base)
  return [...needed]
}

export function canWriteElement(
  access: SceneAccess,
  element: { id: string; presetId: string; clonedFromId: string | null; type: string },
  change: { propertyKeys: string[]; fieldKeys: string[] },
): boolean {
  if (isFullAccess(access) || access.level === 'editor') return true
  if (access.level !== 'grant' || !access.booking) return false
  if (element.presetId !== access.booking.bookingPresetId) return false
  const rentable = access.booking.rentableElementIds
  if (!rentable.has(element.id) && !(element.clonedFromId && rentable.has(element.clonedFromId))) return false
  const needed = scopesForElementChange(element.type, change.propertyKeys, change.fieldKeys)
  return !!needed && needed.every((s) => access.scopes.has(s))
}

export function diffKeys(before: Record<string, unknown> | null | undefined, after: Record<string, unknown>): string[] {
  const prev = before ?? {}
  const keys = new Set([...Object.keys(prev), ...Object.keys(after)])
  return [...keys].filter((k) => JSON.stringify(prev[k]) !== JSON.stringify(after[k]))
}

export function toVenueAccessMessage(access: SceneAccess): VenueAccessMessage {
  if (access.level !== 'grant' || !access.booking) {
    return { bookingId: null, role: null, scopes: [], window: null, validUntil: null }
  }
  return {
    bookingId: access.booking.bookingId,
    role: access.booking.role,
    scopes: [...access.scopes].filter((s): s is VenueScope => !s.startsWith('scene.')),
    window: access.booking.window,
    validUntil: access.booking.validUntil.toISOString(),
  }
}

/** Attach wallet-only grants to the user who just proved that wallet. */
export async function linkWalletGrants(userId: string, wallet: string): Promise<number> {
  const rows = await db
    .update(accessGrants)
    .set({ userId })
    .where(and(eq(accessGrants.walletAddress, wallet.toLowerCase()), isNull(accessGrants.userId)))
    .returning({ id: accessGrants.id })
  const roles = await db
    .update(sceneRoles)
    .set({ userId })
    .where(and(eq(sceneRoles.walletAddress, wallet.toLowerCase()), isNull(sceneRoles.userId), isNull(sceneRoles.revokedAt)))
    .returning({ id: sceneRoles.id })
  return rows.length + roles.length
}

// ── tenants (LIV-32) ────────────────────────────────────────────────────────

type Pos = { x?: unknown; z?: unknown } | null | undefined

/** A tenant may place or move a copy to this position: top-level (no parent: a child's position is relative) and inside an area. */
export function tenantMayPlace(access: SceneAccess, position: unknown, parentInstanceId?: unknown): boolean {
  return access.level === 'tenant' && !parentInstanceId && insideEditAreas(access.areas ?? [], position as Pos)
}

/**
 * A tenant may change or delete an item when it has copies and every one is a top-level copy inside an area. An item
 * with no copies is anyone's, so it is refused (a tenant places what they create straight away).
 */
export function tenantMayChangeItem(access: SceneAccess, instances: Array<{ position: unknown; parentInstanceId: string | null }>): boolean {
  return access.level === 'tenant' && instances.length > 0 && instances.every((i) => tenantMayPlace(access, i.position, i.parentInstanceId))
}

/** The 403 for a tenant's edit outside their area, with the reason. */
export const outsideAreaReply = (access: SceneAccess) => ({ error: OUTSIDE_AREA, message: outsideAreaMessage(access.areas ?? []) })
