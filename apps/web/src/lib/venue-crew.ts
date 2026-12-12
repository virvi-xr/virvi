/**
 * Booking crew helpers (LIV-341): who a renter or co-host may add, and what they may hand out.
 * React-free so the rules test in Node. They mirror the server's checks in routes/venues.ts
 * (`crewAccess`, `assertGrantable`); the server still decides.
 */
import type { MessageKey } from '@/lib/i18n/messages'
import { VENUE_ROLES, VENUE_ROLE_SCOPES, VENUE_SCOPES, type VenueRole, type VenueScope } from '@virvixr/shared'

/** A crew member's access to one booking, as the grants API returns it. */
export interface BookingGrant {
  id: string
  bookingId: string
  walletAddress: string | null
  userId: string | null
  role: VenueRole
  scopes: VenueScope[]
  validFrom: string
  validUntil: string
}

/** The signed-in person's own access to the booking. */
export interface CrewCaller {
  grantId: string | null
  role: string
  scopes: readonly string[]
}

/** Each role's label. */
export const ROLE_KEYS: Record<VenueRole, MessageKey> = {
  host: 'crew.roleHost',
  cohost: 'crew.roleCohost',
  sound: 'crew.roleSound',
  vj: 'crew.roleVj',
  lighting: 'crew.roleLighting',
  performer: 'crew.rolePerformer',
  door: 'crew.roleDoor',
}

/** The message key for a role's label; null for a role this build doesn't know (show it as it is). */
export function roleKey(role: string): MessageKey | null {
  return Object.hasOwn(ROLE_KEYS, role) ? ROLE_KEYS[role as VenueRole] : null
}

/** Roles that can be given to crew. The host comes with the booking and can't be added. */
export const CREW_ROLES: VenueRole[] = VENUE_ROLES.filter((r) => r !== 'host')

/** Every permission, in the order the screen shows them. */
export const CREW_SCOPES: readonly VenueScope[] = VENUE_SCOPES

/** Permissions the server accepts but nothing checks yet: there are no lights or run-of-show to control. */
export const UNUSED_SCOPES: readonly VenueScope[] = ['lights.cue', 'lights.faders', 'schedule']

export function isWalletAddress(value: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(value.trim())
}

export function shortWallet(wallet: string | null): string {
  if (!wallet) return ''
  return wallet.length > 12 ? `${wallet.slice(0, 6)}…${wallet.slice(-4)}` : wallet
}

/** May the caller manage crew at all? */
export function canManageCrew(caller: CrewCaller): boolean {
  return caller.scopes.includes('crew')
}

/** May the caller hand out this permission? Only what they hold themselves, and only the host hands out `crew`. */
export function canGrantScope(caller: CrewCaller, scope: VenueScope): boolean {
  if (!caller.scopes.includes(scope)) return false
  return scope !== 'crew' || caller.role === 'host'
}

/** May the caller give this role with its usual permissions? (A co-host can't add another co-host: the role carries `crew`.) */
export function canGrantRole(caller: CrewCaller, role: VenueRole): boolean {
  return role !== 'host' && VENUE_ROLE_SCOPES[role].every((scope) => canGrantScope(caller, scope))
}

/** May the caller change or remove this crew member? Never the host, never themselves. */
export function canEditGrant(caller: CrewCaller, grant: Pick<BookingGrant, 'id' | 'role'>): boolean {
  return canManageCrew(caller) && grant.role !== 'host' && grant.id !== caller.grantId
}

/** The permission list with one switched on or off, kept in the screen's order. */
export function toggledScopes(current: readonly VenueScope[], scope: VenueScope): VenueScope[] {
  const next = new Set(current)
  if (next.has(scope)) next.delete(scope)
  else next.add(scope)
  return CREW_SCOPES.filter((s) => next.has(s))
}

/** Host first, then the order crew were added. */
export function sortedCrew<T extends Pick<BookingGrant, 'role' | 'validFrom'>>(grants: readonly T[]): T[] {
  return [...grants].sort((a, b) => (a.role === 'host' ? -1 : b.role === 'host' ? 1 : a.validFrom.localeCompare(b.validFrom)))
}
