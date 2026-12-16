/**
 * Virvi City Zoned Buildings, Server-Enforced Zone Rules, Tenant Leases & Non-Destructive Archives (LIV-19).
 *
 * Builds directly on `scene_roles.area` + `EditArea` boundary enforcement (LIV-32):
 * - Scene owners/admins define zoned buildings (`storefront`, `music_venue`, `club`, `gallery`, `studio`, `office`),
 *   each with a 3D floor boundary (`EditArea`), per-zone rules (e.g. audio disallowed in storefronts),
 *   and free-claim or Stripe Checkout monthly rental pricing.
 * - Active tenants receive a scoped `scene_roles` (`role: 'editor'`, `area: building.area`) automatically so they
 *   can furnish inside their building via the dashboard or in-world HUD without ever touching outside it.
 * - Zone rules (`allowAudio`, `allowVideo`, `allowModels`, `allowImages`, `maxItems`) are enforced server-side
 *   on both REST and WebSocket writes.
 * - When a lease expires or is released, placed items inside the building are archived to `city_tenant_archives`
 *   (never lost), removed from the live building, and the building returns to the available pool.
 */

import { and, asc, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm'
import { checkEditArea, insideEditArea, type EditArea } from '@virvixr/shared'
import { db } from '../db/connection.js'
import {
  cityBuildingLeases,
  cityBuildings,
  cityTenantArchives,
  sceneElementInstances,
  sceneElements,
  scenePresets,
  sceneRoles,
  scenes,
  users,
} from '../db/schema.js'
import { config } from '../config.js'
import { isUuid } from '../auth/scene-from.js'
import type { SceneAccess } from '../auth/permissions.js'
import { getStripe, STRIPE_SAAS_TAX_CODE } from '../integrations/stripe.js'
import { recordCreatorEarning } from '../payouts/service.js'
import { verifiedWalletsOf } from '../analytics/claims.js'
import { uniqueViolation } from '../beats/errors.js'

export const CITY_ZONES = ['storefront', 'music_venue', 'club', 'gallery', 'studio', 'office'] as const
export type CityZone = (typeof CITY_ZONES)[number]

export interface CityZoneRules {
  allowAudio: boolean
  allowVideo: boolean
  allowModels: boolean
  allowImages: boolean
  maxItems: number
}

export const CITY_ZONE_DEFAULT_RULES: Record<CityZone, CityZoneRules> = {
  storefront: { allowAudio: false, allowVideo: true, allowModels: true, allowImages: true, maxItems: 40 },
  gallery: { allowAudio: false, allowVideo: true, allowModels: true, allowImages: true, maxItems: 50 },
  music_venue: { allowAudio: true, allowVideo: true, allowModels: true, allowImages: true, maxItems: 80 },
  club: { allowAudio: true, allowVideo: true, allowModels: true, allowImages: true, maxItems: 80 },
  studio: { allowAudio: true, allowVideo: true, allowModels: true, allowImages: true, maxItems: 40 },
  office: { allowAudio: false, allowVideo: true, allowModels: true, allowImages: true, maxItems: 30 },
}

export const MIN_CITY_RENTAL_CENTS = 100 // $1.00
export const MAX_CITY_RENTAL_CENTS = 1_000_000 // $10,000.00
export const MIN_LEASE_DAYS = 7
export const MAX_LEASE_DAYS = 365
const DAY_MS = 24 * 60 * 60 * 1000

export class CityBuildingError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export function isCityZone(v: unknown): v is CityZone {
  return typeof v === 'string' && CITY_ZONES.includes(v as CityZone)
}

export function normalizeZoneRules(zone: CityZone, raw?: unknown): CityZoneRules {
  const d = CITY_ZONE_DEFAULT_RULES[zone]
  if (!raw || typeof raw !== 'object') return { ...d }
  const r = raw as Record<string, unknown>
  const maxItemsRaw = typeof r.maxItems === 'number' ? Math.round(r.maxItems) : d.maxItems
  return {
    allowAudio: typeof r.allowAudio === 'boolean' ? r.allowAudio : d.allowAudio,
    allowVideo: typeof r.allowVideo === 'boolean' ? r.allowVideo : d.allowVideo,
    allowModels: typeof r.allowModels === 'boolean' ? r.allowModels : d.allowModels,
    allowImages: typeof r.allowImages === 'boolean' ? r.allowImages : d.allowImages,
    maxItems: Math.max(5, Math.min(250, Number.isFinite(maxItemsRaw) ? maxItemsRaw : d.maxItems)),
  }
}

function slugifyBuilding(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return base || 'building'
}

function areasMatch(a: EditArea, b: EditArea): boolean {
  return (
    a.minX === b.minX &&
    a.maxX === b.maxX &&
    a.minZ === b.minZ &&
    a.maxZ === b.maxZ &&
    (a.minY ?? null) === (b.minY ?? null) &&
    (a.maxY ?? null) === (b.maxY ?? null)
  )
}

function zoneLabel(zone: CityZone): string {
  return zone.replace(/_/g, ' ')
}

function elementAllowedByRules(elementType: string, rules: CityZoneRules, zone: CityZone): string | null {
  if (elementType === 'sound' && !rules.allowAudio) {
    return `Audio is not allowed in ${zoneLabel(zone)} zones.`
  }
  if (elementType === 'video' && !rules.allowVideo) {
    return `Video screens are not allowed in ${zoneLabel(zone)} zones.`
  }
  if (elementType === 'model' && !rules.allowModels) {
    return `3D models are not allowed in ${zoneLabel(zone)} zones.`
  }
  if (elementType === 'image' && !rules.allowImages) {
    return `Images are not allowed in ${zoneLabel(zone)} zones.`
  }
  return null
}

/**
 * Enforces Virvi City per-zone rules (e.g. no audio in storefronts, item count cap) for tenants.
 * Returns `{ ok: true }` if no active city building lease governs the tenant's area, keeping
 * regular manual `scene_roles` tenant areas (LIV-32) completely unaffected.
 */
export async function checkTenantZoneRule(
  sceneId: string,
  elementType: string,
  position: { x?: unknown; z?: unknown } | null | undefined,
  access: SceneAccess,
): Promise<{ ok: true } | { ok: false; code: 'zone_rule_violation'; message: string }> {
  if (access.level !== 'tenant' || !access.areas?.length) return { ok: true }

  const activeBuildings = await db
    .select({
      buildingId: cityBuildings.id,
      zone: cityBuildings.zone,
      area: cityBuildings.area,
      zoneRules: cityBuildings.zoneRules,
    })
    .from(cityBuildingLeases)
    .innerJoin(cityBuildings, eq(cityBuildings.id, cityBuildingLeases.buildingId))
    .where(and(eq(cityBuildingLeases.sceneId, sceneId), eq(cityBuildingLeases.status, 'active')))

  const matching = activeBuildings.filter((b) => access.areas!.some((a) => areasMatch(a, b.area)))
  if (!matching.length) return { ok: true }

  if (position) {
    const target = matching.find((b) => insideEditArea(b.area, position))
    if (!target) return { ok: true }
    const violation = elementAllowedByRules(elementType, target.zoneRules, target.zone)
    if (violation) return { ok: false, code: 'zone_rule_violation', message: violation }

    // Count existing top-level instances inside this building to enforce maxItems
    const [scene] = await db
      .select({ activePresetId: scenes.activePresetId })
      .from(scenes)
      .where(eq(scenes.id, sceneId))
      .limit(1)
    if (scene?.activePresetId) {
      const existing = await db
        .select({ position: sceneElementInstances.position })
        .from(sceneElementInstances)
        .innerJoin(sceneElements, eq(sceneElements.id, sceneElementInstances.elementId))
        .where(and(eq(sceneElements.presetId, scene.activePresetId), isNull(sceneElementInstances.parentInstanceId)))
      const insideCount = existing.filter((row) => insideEditArea(target.area, row.position as any)).length
      if (insideCount >= target.zoneRules.maxItems) {
        return {
          ok: false,
          code: 'zone_rule_violation',
          message: `This ${zoneLabel(target.zone)} building is limited to ${target.zoneRules.maxItems} placed items.`,
        }
      }
    }
    return { ok: true }
  }

  // Element creation without a position yet: allow if at least one leased building permits this element type
  const allowedAnywhere = matching.some((b) => elementAllowedByRules(elementType, b.zoneRules, b.zone) === null)
  if (!allowedAnywhere) {
    const first = matching[0]
    return {
      ok: false,
      code: 'zone_rule_violation',
      message: elementAllowedByRules(elementType, first.zoneRules, first.zone)!,
    }
  }
  return { ok: true }
}

// ── Building Catalog & Owner CRUD ────────────────────────────────────────────

export interface PublicCityBuilding {
  id: string
  sceneId: string
  sceneName: string
  name: string
  slug: string
  description: string | null
  zone: CityZone
  area: EditArea
  widthM: number
  depthM: number
  zoneRules: CityZoneRules
  monthlyPriceCents: number | null
  leaseTermDays: number
  status: 'available' | 'leased' | 'maintenance'
  leasedUntil: string | null
}

/** Public catalog of listed Virvi City buildings (no private tenant PII). */
export async function listPublicCityBuildings(filters?: { zone?: string; sceneId?: string }): Promise<PublicCityBuilding[]> {
  const conds = [eq(cityBuildings.isListed, true), isNull(scenes.deletedAt)]
  if (filters?.zone && isCityZone(filters.zone)) conds.push(eq(cityBuildings.zone, filters.zone))
  if (filters?.sceneId && isUuid(filters.sceneId)) conds.push(eq(cityBuildings.sceneId, filters.sceneId))

  const rows = await db
    .select({
      building: cityBuildings,
      sceneName: scenes.name,
    })
    .from(cityBuildings)
    .innerJoin(scenes, eq(scenes.id, cityBuildings.sceneId))
    .where(and(...conds))
    .orderBy(asc(scenes.name), asc(cityBuildings.name))
    .limit(200)

  const ids = rows.map((r) => r.building.id)
  const activeLeases = ids.length
    ? await db
        .select({ buildingId: cityBuildingLeases.buildingId, endsAt: cityBuildingLeases.endsAt })
        .from(cityBuildingLeases)
        .where(and(inArray(cityBuildingLeases.buildingId, ids), eq(cityBuildingLeases.status, 'active')))
    : []
  const endsByBuilding = new Map(activeLeases.map((l) => [l.buildingId, l.endsAt.toISOString()]))

  return rows.map(({ building, sceneName }) => ({
    id: building.id,
    sceneId: building.sceneId,
    sceneName,
    name: building.name,
    slug: building.slug,
    description: building.description,
    zone: building.zone,
    area: building.area,
    widthM: Math.round((building.area.maxX - building.area.minX) * 10) / 10,
    depthM: Math.round((building.area.maxZ - building.area.minZ) * 10) / 10,
    zoneRules: building.zoneRules,
    monthlyPriceCents: building.monthlyPriceCents,
    leaseTermDays: building.leaseTermDays,
    status: building.status,
    leasedUntil: endsByBuilding.get(building.id) ?? null,
  }))
}

export async function listSceneCityBuildings(sceneId: string) {
  if (!isUuid(sceneId)) throw new CityBuildingError(404, 'scene_not_found', 'Scene not found.')
  const rows = await db
    .select()
    .from(cityBuildings)
    .where(eq(cityBuildings.sceneId, sceneId))
    .orderBy(asc(cityBuildings.name))
  return rows
}

export interface CreateCityBuildingInput {
  name?: unknown
  slug?: unknown
  description?: unknown
  zone?: unknown
  area?: unknown
  zoneRules?: unknown
  monthlyPriceCents?: unknown
  leaseTermDays?: unknown
  isListed?: unknown
}

export async function createCityBuilding(sceneId: string, createdBy: string, raw: CreateCityBuildingInput) {
  if (!isUuid(sceneId)) throw new CityBuildingError(404, 'scene_not_found', 'Scene not found.')
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (!name || name.length > 100) {
    throw new CityBuildingError(400, 'invalid_name', 'Building name is required (max 100 characters).')
  }
  if (!isCityZone(raw.zone)) {
    throw new CityBuildingError(400, 'invalid_zone', `zone must be one of: ${CITY_ZONES.join(', ')}.`)
  }
  const areaCheck = checkEditArea(raw.area)
  if (!areaCheck.ok) {
    throw new CityBuildingError(400, 'invalid_area', areaCheck.error)
  }

  let monthlyPriceCents: number | null = null
  if (raw.monthlyPriceCents !== undefined && raw.monthlyPriceCents !== null && raw.monthlyPriceCents !== '' && raw.monthlyPriceCents !== 0) {
    const p = Number(raw.monthlyPriceCents)
    if (!Number.isInteger(p) || p < MIN_CITY_RENTAL_CENTS || p > MAX_CITY_RENTAL_CENTS) {
      throw new CityBuildingError(
        400,
        'invalid_price',
        `monthlyPriceCents must be null (free) or between ${MIN_CITY_RENTAL_CENTS} and ${MAX_CITY_RENTAL_CENTS}.`,
      )
    }
    monthlyPriceCents = p
  }

  const leaseTermDays =
    raw.leaseTermDays === undefined
      ? 30
      : Math.round(Number(raw.leaseTermDays))
  if (!Number.isInteger(leaseTermDays) || leaseTermDays < MIN_LEASE_DAYS || leaseTermDays > MAX_LEASE_DAYS) {
    throw new CityBuildingError(
      400,
      'invalid_lease_term',
      `leaseTermDays must be between ${MIN_LEASE_DAYS} and ${MAX_LEASE_DAYS}.`,
    )
  }

  const slug = typeof raw.slug === 'string' && raw.slug.trim() ? slugifyBuilding(raw.slug) : slugifyBuilding(name)
  const description = typeof raw.description === 'string' ? raw.description.trim().slice(0, 600) || null : null
  const zoneRules = normalizeZoneRules(raw.zone, raw.zoneRules)
  const isListed = typeof raw.isListed === 'boolean' ? raw.isListed : true

  try {
    const [row] = await db
      .insert(cityBuildings)
      .values({
        sceneId,
        name,
        slug,
        description,
        zone: raw.zone,
        area: areaCheck.value,
        zoneRules,
        monthlyPriceCents,
        leaseTermDays,
        isListed,
        createdBy,
      })
      .returning()
    return row
  } catch (err: any) {
    if (uniqueViolation(err) !== null) {
      throw new CityBuildingError(409, 'slug_taken', 'A building with that slug already exists in this city scene.')
    }
    throw err
  }
}

export async function updateCityBuilding(buildingId: string, raw: Partial<CreateCityBuildingInput> & { status?: unknown }) {
  if (!isUuid(buildingId)) throw new CityBuildingError(404, 'building_not_found', 'Building not found.')
  const [existing] = await db.select().from(cityBuildings).where(eq(cityBuildings.id, buildingId)).limit(1)
  if (!existing) throw new CityBuildingError(404, 'building_not_found', 'Building not found.')

  const patch: Partial<typeof cityBuildings.$inferInsert> = { updatedAt: new Date() }
  if (raw.name !== undefined) {
    if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.trim().length > 100) {
      throw new CityBuildingError(400, 'invalid_name', 'Building name must be 1–100 characters.')
    }
    patch.name = raw.name.trim()
  }
  if (raw.description !== undefined) {
    patch.description = typeof raw.description === 'string' ? raw.description.trim().slice(0, 600) || null : null
  }
  const nextZone: CityZone = raw.zone !== undefined ? (isCityZone(raw.zone) ? raw.zone : (() => { throw new CityBuildingError(400, 'invalid_zone', 'Invalid zone.') })()) : existing.zone
  if (raw.zone !== undefined) patch.zone = nextZone
  if (raw.zoneRules !== undefined || raw.zone !== undefined) {
    patch.zoneRules = normalizeZoneRules(nextZone, raw.zoneRules ?? existing.zoneRules)
  }
  if (raw.area !== undefined) {
    const check = checkEditArea(raw.area)
    if (!check.ok) throw new CityBuildingError(400, 'invalid_area', check.error)
    patch.area = check.value
  }
  if (raw.monthlyPriceCents !== undefined) {
    if (raw.monthlyPriceCents === null || raw.monthlyPriceCents === '' || raw.monthlyPriceCents === 0) {
      patch.monthlyPriceCents = null
    } else {
      const p = Number(raw.monthlyPriceCents)
      if (!Number.isInteger(p) || p < MIN_CITY_RENTAL_CENTS || p > MAX_CITY_RENTAL_CENTS) {
        throw new CityBuildingError(400, 'invalid_price', 'Invalid monthlyPriceCents.')
      }
      patch.monthlyPriceCents = p
    }
  }
  if (raw.leaseTermDays !== undefined) {
    const d = Math.round(Number(raw.leaseTermDays))
    if (!Number.isInteger(d) || d < MIN_LEASE_DAYS || d > MAX_LEASE_DAYS) {
      throw new CityBuildingError(400, 'invalid_lease_term', 'Invalid leaseTermDays.')
    }
    patch.leaseTermDays = d
  }
  if (typeof raw.isListed === 'boolean') patch.isListed = raw.isListed
  if (raw.status === 'available' || raw.status === 'maintenance') {
    if (existing.status === 'leased') {
      throw new CityBuildingError(409, 'building_leased', 'Release the active lease before changing building status.')
    }
    patch.status = raw.status
  }

  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(cityBuildings).set(patch).where(eq(cityBuildings.id, buildingId)).returning()
    if (patch.area) {
      // Keep any active tenant's scoped scene_roles.area in lockstep with the reconfigured building boundary.
      const activeLeases = await tx
        .select({ sceneRoleId: cityBuildingLeases.sceneRoleId })
        .from(cityBuildingLeases)
        .where(and(eq(cityBuildingLeases.buildingId, buildingId), eq(cityBuildingLeases.status, 'active')))
      const roleIds = activeLeases
        .map((l) => l.sceneRoleId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
      if (roleIds.length > 0) {
        await tx.update(sceneRoles).set({ area: patch.area }).where(inArray(sceneRoles.id, roleIds))
      }
    }
    return row
  })
  return updated
}

export async function deleteCityBuilding(buildingId: string) {
  if (!isUuid(buildingId)) throw new CityBuildingError(404, 'building_not_found', 'Building not found.')
  const [existing] = await db.select().from(cityBuildings).where(eq(cityBuildings.id, buildingId)).limit(1)
  if (!existing) throw new CityBuildingError(404, 'building_not_found', 'Building not found.')
  if (existing.status === 'leased') {
    throw new CityBuildingError(409, 'building_leased', 'Release the active tenant lease before deleting this building.')
  }
  await db.delete(cityBuildings).where(eq(cityBuildings.id, buildingId))
  return { ok: true }
}

// ── Tenant Claiming, Paid Leases, Renewal & Archive ──────────────────────────

async function grantTenantSceneRole(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  opts: { sceneId: string; userId: string; wallet: string | null; area: EditArea; grantedByUserId: string | null },
) {
  // scene_roles.walletAddress is NOT NULL; use verified wallet if available, otherwise deterministic account placeholder
  const walletAddr = (opts.wallet || `user:${opts.userId}`).toLowerCase()
  const [role] = await tx
    .insert(sceneRoles)
    .values({
      sceneId: opts.sceneId,
      walletAddress: walletAddr,
      userId: opts.userId,
      role: 'editor',
      area: opts.area,
      grantedByUserId: opts.grantedByUserId,
    })
    .returning()
  return role
}

/**
 * Claims a free Virvi City building immediately OR starts a Stripe Checkout session for a paid rental.
 */
export async function startCityBuildingLease(buildingId: string, tenantUserId: string, now = new Date()) {
  if (!isUuid(buildingId)) throw new CityBuildingError(404, 'building_not_found', 'Building not found.')

  const [tenantRow, tenantWallets] = await Promise.all([
    db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(eq(users.id, tenantUserId))
      .limit(1)
      .then((r) => r[0]),
    verifiedWalletsOf(tenantUserId),
  ])
  if (!tenantRow) throw new CityBuildingError(404, 'user_not_found', 'Account not found.')
  const tenant = { ...tenantRow, wallet: tenantWallets[0] ?? null }

  const [bRow] = await db
    .select({ building: cityBuildings, sceneOwnerId: scenes.ownerId, sceneName: scenes.name })
    .from(cityBuildings)
    .innerJoin(scenes, eq(scenes.id, cityBuildings.sceneId))
    .where(and(eq(cityBuildings.id, buildingId), isNull(scenes.deletedAt)))
    .limit(1)

  if (!bRow || !bRow.building.isListed) {
    throw new CityBuildingError(404, 'building_not_found', 'Building not found.')
  }
  if (bRow.building.status !== 'available') {
    throw new CityBuildingError(409, 'building_unavailable', 'This building is not currently available.')
  }

  const building = bRow.building
  const startsAt = now
  const endsAt = new Date(now.getTime() + building.leaseTermDays * DAY_MS)

  // Free claim -> activate immediately inside a single atomic transaction
  if (!building.monthlyPriceCents || building.monthlyPriceCents <= 0) {
    const activated = await db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(cityBuildings)
        .where(eq(cityBuildings.id, building.id))
        .for('update')
      if (!locked || locked.status !== 'available') {
        throw new CityBuildingError(409, 'building_unavailable', 'This building was just claimed by someone else.')
      }

      const role = await grantTenantSceneRole(tx, {
        sceneId: locked.sceneId,
        userId: tenant.id,
        wallet: tenant.wallet,
        area: locked.area,
        grantedByUserId: bRow.sceneOwnerId,
      })

      const [lease] = await tx
        .insert(cityBuildingLeases)
        .values({
          buildingId: locked.id,
          sceneId: locked.sceneId,
          tenantUserId: tenant.id,
          tenantWallet: tenant.wallet?.toLowerCase() ?? null,
          sceneRoleId: role.id,
          status: 'active',
          priceCents: 0,
          currency: 'usd',
          startsAt,
          endsAt,
          createdAt: now,
          updatedAt: now,
        })
        .returning()

      await tx
        .update(cityBuildings)
        .set({ status: 'leased', updatedAt: now })
        .where(eq(cityBuildings.id, locked.id))

      return lease
    })

    return {
      mode: 'claimed' as const,
      lease: activated,
    }
  }

  // Paid rental -> Stripe Checkout
  let stripe: any
  try {
    stripe = await getStripe()
  } catch {
    throw new CityBuildingError(
      503,
      'checkout_not_configured',
      'Card checkout is not enabled on this server yet.',
    )
  }

  const [pendingLease] = await db
    .insert(cityBuildingLeases)
    .values({
      buildingId: building.id,
      sceneId: building.sceneId,
      tenantUserId: tenant.id,
      tenantWallet: tenant.wallet?.toLowerCase() ?? null,
      status: 'pending_payment',
      priceCents: building.monthlyPriceCents,
      currency: 'usd',
      startsAt,
      endsAt,
      createdAt: now,
      updatedAt: now,
    })
    .returning()

  const webBase = config.webAppUrl.replace(/\/$/, '')
  const returnBase = `${webBase}/virvi-cities?building=${encodeURIComponent(building.id)}`

  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    payment_method_types: ['card'],
    ...(tenant.email ? { customer_email: tenant.email } : {}),
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: building.monthlyPriceCents,
          product_data: {
            name: `Virvi City Rental: ${building.name}`.slice(0, 120),
            description: `${building.leaseTermDays}-day ${zoneLabel(building.zone)} lease in ${bRow.sceneName}`.slice(0, 200),
            tax_code: STRIPE_SAAS_TAX_CODE,
          },
        },
      },
    ],
    metadata: {
      kind: 'city_lease',
      leaseId: pendingLease.id,
      buildingId: building.id,
      tenantUserId: tenant.id,
    },
    success_url: `${returnBase}&leased=1`,
    cancel_url: `${returnBase}&cancelled=1`,
  })

  await db
    .update(cityBuildingLeases)
    .set({ stripeSessionId: String(session.id), updatedAt: new Date() })
    .where(eq(cityBuildingLeases.id, pendingLease.id))

  return {
    mode: 'checkout' as const,
    leaseId: pendingLease.id,
    url: String(session.url),
    priceCents: building.monthlyPriceCents,
    currency: 'usd',
  }
}

/** Renews an active tenant lease by `building.leaseTermDays` (free instant or Stripe Checkout). */
export async function renewCityLease(leaseId: string, tenantUserId: string, now = new Date()) {
  if (!isUuid(leaseId)) throw new CityBuildingError(404, 'lease_not_found', 'Lease not found.')

  const [row] = await db
    .select({
      lease: cityBuildingLeases,
      building: cityBuildings,
      sceneName: scenes.name,
    })
    .from(cityBuildingLeases)
    .innerJoin(cityBuildings, eq(cityBuildings.id, cityBuildingLeases.buildingId))
    .innerJoin(scenes, eq(scenes.id, cityBuildings.sceneId))
    .where(and(eq(cityBuildingLeases.id, leaseId), eq(cityBuildingLeases.tenantUserId, tenantUserId)))
    .limit(1)

  if (!row || row.lease.status !== 'active') {
    throw new CityBuildingError(404, 'lease_not_found', 'Active lease not found.')
  }

  const baseEnd = Math.max(now.getTime(), row.lease.endsAt.getTime())
  const nextEndsAt = new Date(baseEnd + row.building.leaseTermDays * DAY_MS)

  if (!row.building.monthlyPriceCents || row.building.monthlyPriceCents <= 0) {
    const [updated] = await db
      .update(cityBuildingLeases)
      .set({
        endsAt: nextEndsAt,
        renewedCount: sql`${cityBuildingLeases.renewedCount} + 1`,
        updatedAt: now,
      })
      .where(eq(cityBuildingLeases.id, row.lease.id))
      .returning()
    return { mode: 'renewed' as const, lease: updated }
  }

  let stripe: any
  try {
    stripe = await getStripe()
  } catch {
    throw new CityBuildingError(
      503,
      'checkout_not_configured',
      'Card checkout is not enabled on this server yet.',
    )
  }

  const [tenant] = await db.select({ email: users.email }).from(users).where(eq(users.id, tenantUserId)).limit(1)
  const webBase = config.webAppUrl.replace(/\/$/, '')
  const returnBase = `${webBase}/virvi-cities?lease=${encodeURIComponent(row.lease.id)}`

  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    payment_method_types: ['card'],
    ...(tenant?.email ? { customer_email: tenant.email } : {}),
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: row.building.monthlyPriceCents,
          product_data: {
            name: `Virvi City Renewal: ${row.building.name}`.slice(0, 120),
            description: `+${row.building.leaseTermDays} days in ${row.sceneName}`.slice(0, 200),
            tax_code: STRIPE_SAAS_TAX_CODE,
          },
        },
      },
    ],
    metadata: {
      kind: 'city_lease_renewal',
      leaseId: row.lease.id,
      buildingId: row.building.id,
      tenantUserId,
      renewalTermDays: String(row.building.leaseTermDays),
      renewalPriceCents: String(row.building.monthlyPriceCents),
    },
    success_url: `${returnBase}&renewed=1`,
    cancel_url: `${returnBase}&cancelled=1`,
  })

  return {
    mode: 'checkout' as const,
    leaseId: row.lease.id,
    url: String(session.url),
    priceCents: row.building.monthlyPriceCents,
    currency: 'usd',
  }
}

/**
 * Stripe webhook handler for `city_lease` and `city_lease_renewal` checkout sessions.
 */
export async function handleCityLeaseCheckoutSession(event: any): Promise<boolean> {
  if (event?.type !== 'checkout.session.completed') return false
  const session = event?.data?.object
  const kind = session?.metadata?.kind
  if (kind !== 'city_lease' && kind !== 'city_lease_renewal') return false

  const leaseId = session.metadata?.leaseId
  if (!isUuid(leaseId)) return true
  if (session.payment_status && session.payment_status !== 'paid') return true

  const now = new Date()
  const paymentIntentId =
    typeof session.payment_intent === 'string'
      ? session.payment_intent
      : typeof session.payment_intent?.id === 'string'
        ? session.payment_intent.id
        : null

  let earningToRecord: { ownerUserId: string; grossCents: number; referenceId: string; description: string } | null = null

  if (kind === 'city_lease') {
    await db.transaction(async (tx) => {
      const [lease] = await tx
        .select()
        .from(cityBuildingLeases)
        .where(eq(cityBuildingLeases.id, leaseId))
        .for('update')
      if (!lease || lease.status !== 'pending_payment') return

      const [building] = await tx
        .select()
        .from(cityBuildings)
        .where(eq(cityBuildings.id, lease.buildingId))
        .for('update')
      if (!building || building.status !== 'available') {
        await tx
          .update(cityBuildingLeases)
          .set({ status: 'cancelled', updatedAt: now })
          .where(eq(cityBuildingLeases.id, lease.id))
        return
      }

      const [scene] = await tx
        .select({ ownerId: scenes.ownerId, name: scenes.name })
        .from(scenes)
        .where(eq(scenes.id, building.sceneId))
        .limit(1)

      const role = await grantTenantSceneRole(tx, {
        sceneId: building.sceneId,
        userId: lease.tenantUserId,
        wallet: lease.tenantWallet,
        area: building.area,
        grantedByUserId: scene?.ownerId ?? null,
      })

      await tx
        .update(cityBuildingLeases)
        .set({
          status: 'active',
          sceneRoleId: role.id,
          stripeSessionId: typeof session.id === 'string' ? session.id : lease.stripeSessionId,
          stripePaymentIntentId: paymentIntentId ?? lease.stripePaymentIntentId,
          startsAt: now,
          endsAt: new Date(now.getTime() + building.leaseTermDays * DAY_MS),
          updatedAt: now,
        })
        .where(eq(cityBuildingLeases.id, lease.id))

      await tx
        .update(cityBuildings)
        .set({ status: 'leased', updatedAt: now })
        .where(eq(cityBuildings.id, building.id))

      if (scene?.ownerId && lease.priceCents > 0 && scene.ownerId !== lease.tenantUserId) {
        earningToRecord = {
          ownerUserId: scene.ownerId,
          grossCents: lease.priceCents,
          referenceId: lease.id,
          description: `Virvi City lease: ${building.name}`,
        }
      }
    })
  } else {
    // city_lease_renewal
    const termDays = Math.max(MIN_LEASE_DAYS, Math.min(MAX_LEASE_DAYS, Number(session.metadata?.renewalTermDays) || 30))
    const priceCents = Math.max(0, Math.round(Number(session.metadata?.renewalPriceCents) || 0))
    const sessionRef = typeof session.id === 'string' ? session.id : `${leaseId}:${now.getTime()}`

    await db.transaction(async (tx) => {
      const [lease] = await tx
        .select()
        .from(cityBuildingLeases)
        .where(eq(cityBuildingLeases.id, leaseId))
        .for('update')
      if (!lease || lease.status !== 'active') return
      if (lease.stripeSessionId === sessionRef) return // idempotent replay guard

      const baseEnd = Math.max(now.getTime(), lease.endsAt.getTime())
      await tx
        .update(cityBuildingLeases)
        .set({
          endsAt: new Date(baseEnd + termDays * DAY_MS),
          renewedCount: lease.renewedCount + 1,
          stripeSessionId: sessionRef,
          updatedAt: now,
        })
        .where(eq(cityBuildingLeases.id, lease.id))

      const [building] = await tx
        .select({ name: cityBuildings.name, sceneId: cityBuildings.sceneId })
        .from(cityBuildings)
        .where(eq(cityBuildings.id, lease.buildingId))
        .limit(1)
      const [scene] = building
        ? await tx.select({ ownerId: scenes.ownerId }).from(scenes).where(eq(scenes.id, building.sceneId)).limit(1)
        : []

      if (scene?.ownerId && priceCents > 0 && scene.ownerId !== lease.tenantUserId) {
        earningToRecord = {
          ownerUserId: scene.ownerId,
          grossCents: priceCents,
          referenceId: `renewal:${sessionRef}`,
          description: `Virvi City lease renewal: ${building?.name ?? 'Building'}`,
        }
      }
    })
  }

  if (earningToRecord) {
    const e = earningToRecord as { ownerUserId: string; grossCents: number; referenceId: string; description: string }
    await recordCreatorEarning(
      {
        userId: e.ownerUserId,
        source: 'city_lease',
        referenceType: 'city_building_lease',
        referenceId: e.referenceId,
        grossCents: e.grossCents,
        description: e.description,
      },
      now,
    )
  }

  return true
}

/**
 * Releases or expires an active lease NON-DESTRUCTIVELY:
 * 1. Snapshots every top-level item placed inside `building.area` into `city_tenant_archives`.
 * 2. Removes those live instances (and now-unreferenced elements) from the building so the next tenant gets a clean shell.
 * 3. Revokes the tenant's scoped `scene_roles` entry.
 * 4. Returns the building to `'available'`.
 */
export async function releaseOrExpireCityLease(
  leaseId: string,
  reason: 'released' | 'expired',
  now = new Date(),
) {
  if (!isUuid(leaseId)) throw new CityBuildingError(404, 'lease_not_found', 'Lease not found.')

  return db.transaction(async (tx) => {
    const [lease] = await tx
      .select()
      .from(cityBuildingLeases)
      .where(eq(cityBuildingLeases.id, leaseId))
      .for('update')

    if (!lease) throw new CityBuildingError(404, 'lease_not_found', 'Lease not found.')
    if (lease.status !== 'active') {
      return { lease, archive: null, archivedItems: 0 }
    }

    const [building] = await tx
      .select()
      .from(cityBuildings)
      .where(eq(cityBuildings.id, lease.buildingId))
      .for('update')
    if (!building) throw new CityBuildingError(404, 'building_not_found', 'Building not found.')

    // Find all top-level instances inside this building's boundary across presets of this scene
    const presetRows = await tx
      .select({ id: scenePresets.id })
      .from(scenePresets)
      .where(eq(scenePresets.sceneId, building.sceneId))
    const presetIds = presetRows.map((p) => p.id)

    let archivedItemsList: Array<{
      type: string
      name: string
      enabled: boolean
      customId: string | null
      customRendering: boolean
      clickEvent: unknown
      properties: unknown
      instances: Array<{
        enabled: boolean
        customId: string | null
        customRendering: boolean
        position: { x: number; y: number; z: number } | null
        rotation: { x: number; y: number; z: number } | null
        scale: { x: number; y: number; z: number } | null
        clickEvent: unknown
        withCollisions: boolean
        properties: unknown
      }>
    }> = []

    const instanceIdsToDelete: string[] = []
    const touchedElementIds = new Set<string>()

    if (presetIds.length > 0) {
      const elements = await tx
        .select()
        .from(sceneElements)
        .where(and(inArray(sceneElements.presetId, presetIds), isNull(sceneElements.clonedFromId)))

      const elementIds = elements.map((e) => e.id)
      const instances = elementIds.length
        ? await tx
            .select()
            .from(sceneElementInstances)
            .where(and(inArray(sceneElementInstances.elementId, elementIds), isNull(sceneElementInstances.parentInstanceId)))
        : []

      const byElement = new Map<string, (typeof instances)[number][]>()
      for (const inst of instances) {
        if (!insideEditArea(building.area, inst.position as any)) continue
        instanceIdsToDelete.push(inst.id)
        touchedElementIds.add(inst.elementId)
        const list = byElement.get(inst.elementId) ?? []
        list.push(inst)
        byElement.set(inst.elementId, list)
      }

      for (const el of elements) {
        const elInsts = byElement.get(el.id)
        if (!elInsts?.length) continue
        archivedItemsList.push({
          type: el.type,
          name: el.name,
          enabled: el.enabled,
          customId: el.customId,
          customRendering: el.customRendering,
          clickEvent: el.clickEvent,
          properties: el.properties,
          instances: elInsts.map((inst) => ({
            enabled: inst.enabled,
            customId: inst.customId,
            customRendering: inst.customRendering,
            position: (inst.position as any) ?? null,
            rotation: (inst.rotation as any) ?? null,
            scale: (inst.scale as any) ?? null,
            clickEvent: inst.clickEvent,
            withCollisions: inst.withCollisions,
            properties: inst.properties,
          })),
        })
      }
    }

    const totalInstances = instanceIdsToDelete.length
    let archive: typeof cityTenantArchives.$inferSelect | null = null

    if (archivedItemsList.length > 0) {
      const [createdArchive] = await tx
        .insert(cityTenantArchives)
        .values({
          tenantUserId: lease.tenantUserId,
          leaseId: lease.id,
          buildingId: building.id,
          sceneId: building.sceneId,
          buildingName: building.name,
          zone: building.zone,
          sourceArea: building.area,
          items: archivedItemsList,
          itemCount: totalInstances,
          createdAt: now,
        })
        .returning()
      archive = createdArchive
    }

    // Remove the tenant's live instances from the building so it returns clean to the pool
    if (instanceIdsToDelete.length > 0) {
      await tx
        .delete(sceneElementInstances)
        .where(inArray(sceneElementInstances.id, instanceIdsToDelete))

      // Clean up elements that now have zero remaining instances
      const touchedIds = [...touchedElementIds]
      const stillReferenced = await tx
        .select({ elementId: sceneElementInstances.elementId })
        .from(sceneElementInstances)
        .where(inArray(sceneElementInstances.elementId, touchedIds))
      const keepIds = new Set(stillReferenced.map((r) => r.elementId))
      const orphanedElementIds = touchedIds.filter((id) => !keepIds.has(id))
      if (orphanedElementIds.length > 0) {
        await tx.delete(sceneElements).where(inArray(sceneElements.id, orphanedElementIds))
      }
    }

    // Revoke tenant's scoped scene role
    if (lease.sceneRoleId) {
      await tx
        .update(sceneRoles)
        .set({ revokedAt: now })
        .where(and(eq(sceneRoles.id, lease.sceneRoleId), isNull(sceneRoles.revokedAt)))
    }

    const [updatedLease] = await tx
      .update(cityBuildingLeases)
      .set({ status: reason, releasedAt: now, updatedAt: now })
      .where(eq(cityBuildingLeases.id, lease.id))
      .returning()

    await tx
      .update(cityBuildings)
      .set({ status: 'available', updatedAt: now })
      .where(eq(cityBuildings.id, building.id))

    return { lease: updatedLease, archive, archivedItems: totalInstances }
  })
}

/** Periodic sweep: expires all active city leases whose `endsAt <= now`, archiving their items cleanly. */
export async function expireEndedCityLeases(now = new Date()): Promise<{ expired: number; archivedItems: number }> {
  const ended = await db
    .select({ id: cityBuildingLeases.id })
    .from(cityBuildingLeases)
    .where(and(eq(cityBuildingLeases.status, 'active'), lte(cityBuildingLeases.endsAt, now)))
    .limit(100)

  let expired = 0
  let archivedItems = 0
  for (const row of ended) {
    const res = await releaseOrExpireCityLease(row.id, 'expired', now)
    if (res.lease.status === 'expired') {
      expired += 1
      archivedItems += res.archivedItems
    }
  }
  return { expired, archivedItems }
}

/** Lists the signed-in user's active & past city leases along with their saved tenant item archives. */
export async function listMyCityLeases(tenantUserId: string) {
  const [leaseRows, archives] = await Promise.all([
    db
      .select({
        lease: cityBuildingLeases,
        building: cityBuildings,
        sceneName: scenes.name,
      })
      .from(cityBuildingLeases)
      .innerJoin(cityBuildings, eq(cityBuildings.id, cityBuildingLeases.buildingId))
      .innerJoin(scenes, eq(scenes.id, cityBuildings.sceneId))
      .where(eq(cityBuildingLeases.tenantUserId, tenantUserId))
      .orderBy(desc(cityBuildingLeases.createdAt))
      .limit(100),
    db
      .select()
      .from(cityTenantArchives)
      .where(eq(cityTenantArchives.tenantUserId, tenantUserId))
      .orderBy(desc(cityTenantArchives.createdAt))
      .limit(100),
  ])

  return {
    leases: leaseRows.map(({ lease, building, sceneName }) => ({
      id: lease.id,
      buildingId: building.id,
      sceneId: building.sceneId,
      sceneName,
      buildingName: building.name,
      zone: building.zone,
      area: building.area,
      zoneRules: building.zoneRules,
      monthlyPriceCents: building.monthlyPriceCents,
      leaseTermDays: building.leaseTermDays,
      status: lease.status,
      priceCents: lease.priceCents,
      startsAt: lease.startsAt.toISOString(),
      endsAt: lease.endsAt.toISOString(),
      renewedCount: lease.renewedCount,
      releasedAt: lease.releasedAt?.toISOString() ?? null,
    })),
    archives: archives.map((a) => ({
      id: a.id,
      buildingName: a.buildingName,
      zone: a.zone,
      itemCount: a.itemCount,
      restoredAt: a.restoredAt?.toISOString() ?? null,
      createdAt: a.createdAt.toISOString(),
    })),
  }
}

function clampPositionToArea(
  pos: { x: number; y: number; z: number } | null,
  sourceArea: EditArea,
  targetArea: EditArea,
): { x: number; y: number; z: number } {
  const srcCx = (sourceArea.minX + sourceArea.maxX) / 2
  const srcCz = (sourceArea.minZ + sourceArea.maxZ) / 2
  const dstCx = (targetArea.minX + targetArea.maxX) / 2
  const dstCz = (targetArea.minZ + targetArea.maxZ) / 2

  const rawX = pos ? pos.x - srcCx + dstCx : dstCx
  const rawZ = pos ? pos.z - srcCz + dstCz : dstCz
  const srcFloor = typeof sourceArea.minY === 'number' ? sourceArea.minY : 0
  const dstFloor = typeof targetArea.minY === 'number' ? targetArea.minY : 0
  const rawY = pos && Number.isFinite(pos.y) ? pos.y - srcFloor + dstFloor : dstFloor
  const clampedY =
    typeof targetArea.minY === 'number' && typeof targetArea.maxY === 'number'
      ? Math.min(targetArea.maxY, Math.max(targetArea.minY, rawY))
      : rawY

  return {
    x: Math.round(Math.min(targetArea.maxX, Math.max(targetArea.minX, rawX)) * 100) / 100,
    y: Math.round(clampedY * 100) / 100,
    z: Math.round(Math.min(targetArea.maxZ, Math.max(targetArea.minZ, rawZ)) * 100) / 100,
  }
}

/**
 * Restores a tenant's saved archive into one of their currently active leased buildings,
 * re-centering positions cleanly inside the target building's EditArea and honoring target zoneRules.
 */
export async function restoreCityArchive(leaseId: string, archiveId: string, tenantUserId: string, now = new Date()) {
  if (!isUuid(leaseId) || !isUuid(archiveId)) {
    throw new CityBuildingError(404, 'not_found', 'Lease or archive not found.')
  }

  return db.transaction(async (tx) => {
    const [leaseRow] = await tx
      .select({ lease: cityBuildingLeases, building: cityBuildings, activePresetId: scenes.activePresetId })
      .from(cityBuildingLeases)
      .innerJoin(cityBuildings, eq(cityBuildings.id, cityBuildingLeases.buildingId))
      .innerJoin(scenes, eq(scenes.id, cityBuildings.sceneId))
      .where(and(eq(cityBuildingLeases.id, leaseId), eq(cityBuildingLeases.tenantUserId, tenantUserId)))
      .limit(1)

    if (!leaseRow || leaseRow.lease.status !== 'active') {
      throw new CityBuildingError(404, 'lease_not_found', 'Active lease not found.')
    }
    if (!leaseRow.activePresetId) {
      throw new CityBuildingError(409, 'no_active_preset', 'Target city scene has no active preset.')
    }

    const [archive] = await tx
      .select()
      .from(cityTenantArchives)
      .where(and(eq(cityTenantArchives.id, archiveId), eq(cityTenantArchives.tenantUserId, tenantUserId)))
      .limit(1)
    if (!archive) {
      throw new CityBuildingError(404, 'archive_not_found', 'Saved archive not found.')
    }

    const existingInsts = await tx
      .select({ position: sceneElementInstances.position })
      .from(sceneElementInstances)
      .innerJoin(sceneElements, eq(sceneElements.id, sceneElementInstances.elementId))
      .where(and(eq(sceneElements.presetId, leaseRow.activePresetId), isNull(sceneElementInstances.parentInstanceId)))
    let remainingCapacity = Math.max(
      0,
      leaseRow.building.zoneRules.maxItems - existingInsts.filter((r) => insideEditArea(leaseRow.building.area, r.position as any)).length,
    )

    let restoredCount = 0
    let skippedCount = 0

    for (const item of archive.items ?? []) {
      const ruleErr = elementAllowedByRules(item.type, leaseRow.building.zoneRules, leaseRow.building.zone)
      if (ruleErr || remainingCapacity <= 0) {
        skippedCount += item.instances.length
        continue
      }

      const toRestore = item.instances.slice(0, remainingCapacity)
      skippedCount += item.instances.length - toRestore.length
      if (!toRestore.length) continue

      const [newEl] = await tx
        .insert(sceneElements)
        .values({
          presetId: leaseRow.activePresetId,
          type: item.type as typeof sceneElements.$inferInsert['type'],
          name: item.name,
          enabled: item.enabled,
          customId: item.customId,
          customRendering: item.customRendering,
          clickEvent: item.clickEvent,
          properties: item.properties,
        })
        .returning()

      await tx.insert(sceneElementInstances).values(
        toRestore.map((inst) => ({
          elementId: newEl.id,
          enabled: inst.enabled,
          customId: inst.customId,
          customRendering: inst.customRendering,
          position: clampPositionToArea(inst.position, archive.sourceArea, leaseRow.building.area),
          rotation: inst.rotation,
          scale: inst.scale,
          clickEvent: inst.clickEvent,
          withCollisions: inst.withCollisions,
          properties: inst.properties,
        })),
      )

      restoredCount += toRestore.length
      remainingCapacity -= toRestore.length
    }

    await tx
      .update(cityTenantArchives)
      .set({ restoredAt: now })
      .where(eq(cityTenantArchives.id, archive.id))

    return { restoredCount, skippedCount }
  })
}
