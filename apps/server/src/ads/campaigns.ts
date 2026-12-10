/**
 * Self-serve Ad Campaign Buying, Public Inventory, Stripe Checkout & Buyer Reports (LIV-25 Step 3).
 *
 * - Public inventory (`getPublicAdInventory`): returns live network traffic counts, per-venue CPMs,
 *   and individual ad spaces with traffic-derived specific-space CPM & weekly rental quotes (zero private owner info).
 * - Server-locked pricing (`quoteAdCampaign`): never trusts client prices; locks CPM/rental rates
 *   from `computeAdPricingOverview()` at checkout creation.
 * - Stripe Checkout (`createAdCampaignCheckout` + `handleAdCampaignCheckoutSession`): creates a
 *   pending `ads` + `ad_creatives` + `ad_placements` + `ad_campaigns` record, collects payment via
 *   Stripe card checkout, and transitions paid campaigns into the Step 2 ad review queue (`pending_review`).
 * - Buyer management (`listBuyerCampaigns`, `setBuyerCampaignPaused`): returns live 4-level delivery
 *   metrics (`adReport(adId)`) and owner-scoped pause/resume controls.
 */

import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm'
import {
  AD_OWNER_SHARE,
  AD_SHAPES,
  AD_VENUE_TYPES,
  type AdAudience,
  type AdContent,
  type AdFormats,
  type AdReport,
  type AdShape,
  type AdVenueType,
} from '@virvixr/shared'
import { db } from '../db/connection.js'
import {
  adCampaigns,
  adCreatives,
  adPlacements,
  ads,
  mediaAssets,
  sceneElements,
  scenePresets,
  scenes,
  users,
} from '../db/schema.js'
import { config } from '../config.js'
import { isUuid } from '../auth/scene-from.js'
import { getStripe, STRIPE_SAAS_TAX_CODE } from '../integrations/stripe.js'
import { computeAdPricingOverview } from './pricing.js'
import { adReport } from './report.js'
import { spaceFor } from './select.js'
import { spaceContentFor } from './content.js'

export type AdCampaignBuyKind = 'network' | 'specific_spaces' | 'weekly_rental'
export type AdCampaignStatus = 'pending_payment' | 'pending_review' | 'active' | 'paused' | 'completed' | 'refunded'

export const MIN_CAMPAIGN_BUDGET_CENTS = 2_500 // $25.00
export const MAX_CAMPAIGN_BUDGET_CENTS = 5_000_000 // $50,000.00
export const MAX_CAMPAIGN_NAME = 120
export const MAX_CAMPAIGN_URL = 2_048
export const MAX_CAMPAIGN_CREATIVES = 8
export const MAX_SPECIFIC_SPACES = 50
export const MAX_RENTAL_SPACES = 10
export const MAX_RENTAL_WEEKS = 12

const PRIVATE_HOST_RE =
  /^(localhost|.*\.local|.*\.internal|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+|0\.0\.0\.0|\[::1\]|\[fc[0-9a-f]{2}:.*\]|\[fd[0-9a-f]{2}:.*\]|\[fe80:.*\])$/i

export class AdCampaignError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export interface PublicAdInventorySpace {
  elementId: string
  sceneName: string
  elementName: string
  venueType: AdVenueType
  shape: AdShape
  formats: AdFormats
  content: AdContent
  specificCpmCents: number
  weeklyRentalCents: number | null
  rentalEligible: boolean
  weeklyOnScreenViews: number
}

export interface PublicAdInventoryVenue {
  venueType: AdVenueType
  label: string
  networkCpmCents: number
  spaceCount: number
  weeklyOnScreenViews: number
}

export interface PublicAdInventory {
  computedAt: string
  startingNetworkCpmCents: number
  floorCpmCents: number
  ownerShare: number
  minBudgetCents: number
  maxBudgetCents: number
  minRentalWeeks: number
  maxRentalWeeks: number
  totalSpaces: number
  totalWeeklyOnScreenViews: number
  shapesAvailable: AdShape[]
  venues: PublicAdInventoryVenue[]
  spaces: PublicAdInventorySpace[]
}

export interface BuyerAdCampaignCreative {
  id: string
  shape: AdShape
  kind: 'image' | 'video'
  url: string
}

export interface BuyerAdCampaign {
  id: string
  adId: string
  name: string
  clickUrl: string
  buyKind: AdCampaignBuyKind
  venueTypes: AdVenueType[]
  targetElementIds: string[]
  placementCount: number
  audience: AdAudience
  budgetCents: number
  cpmCents: number
  estimatedViews: number
  rentalWeeks: number | null
  status: AdCampaignStatus
  adStatus: 'active' | 'paused'
  reviewStatus: 'pending' | 'approved' | 'rejected'
  rejectReason: string | null
  startsAt: string | null
  endsAt: string | null
  paidAt: string | null
  createdAt: string
  creatives: BuyerAdCampaignCreative[]
  deliveredViews: number
  spentEstimateCents: number
  report: AdReport
}

export interface CreateAdCampaignInput {
  name?: unknown
  clickUrl?: unknown
  buyKind?: unknown
  venueTypes?: unknown
  targetElementIds?: unknown
  audience?: unknown
  budgetCents?: unknown
  rentalWeeks?: unknown
  startsAt?: unknown
  endsAt?: unknown
  creatives?: unknown
}

function isSafePublicHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_CAMPAIGN_URL || /[\u0000-\u001f\u007f]/.test(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false
    const host = parsed.hostname.toLowerCase()
    if (!host || PRIVATE_HOST_RE.test(host)) return false
    return true
  } catch {
    return false
  }
}

function parseOptionalIsoDate(raw: unknown, field: string): Date | null {
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw !== 'string') {
    throw new AdCampaignError(400, `invalid_${field}`, `${field} must be a valid ISO timestamp.`)
  }
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) {
    throw new AdCampaignError(400, `invalid_${field}`, `${field} must be a valid ISO timestamp.`)
  }
  return d
}

/** Public live inventory & rate card for `/advertise` (no private scene-owner data). */
export async function getPublicAdInventory(now = new Date()): Promise<PublicAdInventory> {
  const overview = await computeAdPricingOverview(now)
  const elementIds = overview.spaces.map((s) => s.elementId)

  const [elementRows, contentByElement] = elementIds.length
    ? await Promise.all([
        db
          .select({ id: sceneElements.id, type: sceneElements.type, properties: sceneElements.properties })
          .from(sceneElements)
          .where(inArray(sceneElements.id, elementIds)),
        spaceContentFor(elementIds),
      ])
    : [[], new Map<string, AdContent>()]

  const metaById = new Map(
    elementRows
      .map((el) => {
        const sp = spaceFor(el)
        return sp ? ([el.id, sp] as const) : null
      })
      .filter((entry): entry is readonly [string, { shape: AdShape; formats: AdFormats }] => entry !== null),
  )

  const spaces: PublicAdInventorySpace[] = []
  const shapesSet = new Set<AdShape>()
  const venueStats = new Map<AdVenueType, { spaceCount: number; weeklyOnScreenViews: number }>()

  for (const s of overview.spaces) {
    const meta = metaById.get(s.elementId)
    if (!meta) continue
    shapesSet.add(meta.shape)
    const weeklyViews = Math.round(s.traffic.weeklyOnScreenViews)
    spaces.push({
      elementId: s.elementId,
      sceneName: s.sceneName,
      elementName: s.elementName,
      venueType: s.venueType,
      shape: meta.shape,
      formats: meta.formats,
      content: contentByElement.get(s.elementId) ?? 'family',
      specificCpmCents: s.specificCpmCents,
      weeklyRentalCents: s.weeklyRentalCents,
      rentalEligible: s.rentalEligible,
      weeklyOnScreenViews: weeklyViews,
    })
    const current = venueStats.get(s.venueType) ?? { spaceCount: 0, weeklyOnScreenViews: 0 }
    current.spaceCount += 1
    current.weeklyOnScreenViews += weeklyViews
    venueStats.set(s.venueType, current)
  }

  const venues: PublicAdInventoryVenue[] = overview.venueRates.map((vr) => {
    const stats = venueStats.get(vr.venueType) ?? { spaceCount: 0, weeklyOnScreenViews: 0 }
    return {
      venueType: vr.venueType,
      label: vr.label,
      networkCpmCents: vr.networkCpmCents,
      spaceCount: stats.spaceCount,
      weeklyOnScreenViews: stats.weeklyOnScreenViews,
    }
  })

  const totalWeeklyOnScreenViews = spaces.reduce((sum, sp) => sum + sp.weeklyOnScreenViews, 0)
  const shapesAvailable = AD_SHAPES.filter((shape) => shapesSet.has(shape))

  return {
    computedAt: overview.computedAt,
    startingNetworkCpmCents: overview.config.startingNetworkCpmCents,
    floorCpmCents: overview.config.floorCpmCents,
    ownerShare: AD_OWNER_SHARE,
    minBudgetCents: MIN_CAMPAIGN_BUDGET_CENTS,
    maxBudgetCents: MAX_CAMPAIGN_BUDGET_CENTS,
    minRentalWeeks: overview.config.minRentalWeeks,
    maxRentalWeeks: MAX_RENTAL_WEEKS,
    totalSpaces: spaces.length,
    totalWeeklyOnScreenViews,
    shapesAvailable: shapesAvailable.length ? [...shapesAvailable] : ['16:9', '1:1', '9:16', '2:5'],
    venues,
    spaces,
  }
}

interface ValidatedCreative {
  shape: AdShape
  kind: 'image' | 'video'
  url: string
  mediaAssetId: string | null
}

async function validateCreatives(raw: unknown, buyerUserId: string): Promise<ValidatedCreative[]> {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_CAMPAIGN_CREATIVES) {
    throw new AdCampaignError(
      400,
      'invalid_creatives',
      `Provide between 1 and ${MAX_CAMPAIGN_CREATIVES} creatives.`,
    )
  }

  const results: ValidatedCreative[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      throw new AdCampaignError(400, 'invalid_creatives', 'Each creative must be an object.')
    }
    const c = item as Record<string, unknown>
    if (typeof c.shape !== 'string' || !AD_SHAPES.includes(c.shape as AdShape)) {
      throw new AdCampaignError(400, 'invalid_shape', `Creative shape must be one of: ${AD_SHAPES.join(', ')}.`)
    }
    if (c.kind !== 'image' && c.kind !== 'video') {
      throw new AdCampaignError(400, 'invalid_kind', 'Creative kind must be image or video.')
    }

    let url = ''
    let mediaAssetId: string | null = null
    if (typeof c.mediaAssetId === 'string' && c.mediaAssetId.trim()) {
      const id = c.mediaAssetId.trim()
      if (!isUuid(id)) {
        throw new AdCampaignError(400, 'invalid_media_asset', 'Invalid mediaAssetId.')
      }
      const [asset] = await db
        .select({ id: mediaAssets.id, publicUrl: mediaAssets.publicUrl, ownerId: mediaAssets.ownerId })
        .from(mediaAssets)
        .where(eq(mediaAssets.id, id))
        .limit(1)
      if (!asset || asset.ownerId !== buyerUserId || !asset.publicUrl) {
        throw new AdCampaignError(404, 'media_asset_not_found', 'Referenced media asset was not found.')
      }
      url = asset.publicUrl
      mediaAssetId = asset.id
    } else {
      if (!isSafePublicHttpsUrl(c.url)) {
        throw new AdCampaignError(
          400,
          'invalid_creative_url',
          'Each creative must use a valid public HTTPS URL.',
        )
      }
      url = c.url.trim()
    }

    results.push({ shape: c.shape as AdShape, kind: c.kind, url, mediaAssetId })
  }

  return results
}

function weightedAverageCpm(entries: Array<{ cpmCents: number; weight: number }>, floor: number): number {
  if (!entries.length) return floor
  const totalWeight = entries.reduce((sum, e) => sum + Math.max(0, e.weight), 0)
  if (totalWeight > 0) {
    const weighted = entries.reduce((sum, e) => sum + e.cpmCents * Math.max(0, e.weight), 0) / totalWeight
    return Math.max(floor, Math.round(weighted))
  }
  const simple = entries.reduce((sum, e) => sum + e.cpmCents, 0) / entries.length
  return Math.max(floor, Math.round(simple))
}

/**
 * Validates buyer input, computes an authoritative server-side price quote, creates the pending
 * campaign + ad + creatives + placements, and returns a Stripe Checkout URL.
 */
export async function createAdCampaignCheckout(buyerUserId: string, raw: CreateAdCampaignInput) {
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (!name || name.length > MAX_CAMPAIGN_NAME) {
    throw new AdCampaignError(400, 'invalid_name', `Campaign name is required (max ${MAX_CAMPAIGN_NAME} characters).`)
  }
  if (!isSafePublicHttpsUrl(raw.clickUrl)) {
    throw new AdCampaignError(400, 'invalid_click_url', 'Destination link must be a valid public HTTPS URL.')
  }
  const clickUrl = raw.clickUrl.trim()

  const buyKind = raw.buyKind
  if (buyKind !== 'network' && buyKind !== 'specific_spaces' && buyKind !== 'weekly_rental') {
    throw new AdCampaignError(400, 'invalid_buy_kind', 'buyKind must be network, specific_spaces, or weekly_rental.')
  }

  const audience: AdAudience = raw.audience === 'mature' ? 'mature' : 'family'
  if (raw.audience !== undefined && raw.audience !== 'family' && raw.audience !== 'mature') {
    throw new AdCampaignError(400, 'invalid_audience', 'audience must be family or mature.')
  }

  let startsAt = parseOptionalIsoDate(raw.startsAt, 'startsAt')
  let endsAt = parseOptionalIsoDate(raw.endsAt, 'endsAt')
  if (startsAt && endsAt && endsAt.getTime() <= startsAt.getTime()) {
    throw new AdCampaignError(400, 'invalid_schedule', 'endsAt must be after startsAt.')
  }

  const creatives = await validateCreatives(raw.creatives, buyerUserId)

  let stripe: any
  try {
    stripe = await getStripe()
  } catch {
    throw new AdCampaignError(
      503,
      'checkout_not_configured',
      'Card checkout is not enabled on this server yet.',
    )
  }

  const now = new Date()
  const overview = await computeAdPricingOverview(now)
  const spaceById = new Map(overview.spaces.map((s) => [s.elementId, s]))
  const venueRateByType = new Map(overview.venueRates.map((v) => [v.venueType, v]))

  let venueTypes: AdVenueType[] = []
  let targetElementIds: string[] = []
  let placementElementIds: string[] = []
  let cpmCents = overview.config.startingNetworkCpmCents
  let budgetCents = 0
  let estimatedViews = 0
  let rentalWeeks: number | null = null

  if (buyKind === 'network') {
    if (raw.venueTypes !== undefined) {
      if (!Array.isArray(raw.venueTypes)) {
        throw new AdCampaignError(400, 'invalid_venue_types', 'venueTypes must be an array.')
      }
      const unique = new Set<AdVenueType>()
      for (const vt of raw.venueTypes) {
        if (typeof vt !== 'string' || !AD_VENUE_TYPES.includes(vt as AdVenueType)) {
          throw new AdCampaignError(400, 'invalid_venue_types', `Unknown venue type: ${String(vt)}.`)
        }
        unique.add(vt as AdVenueType)
      }
      venueTypes = [...unique]
    }

    const rawBudget = Number(raw.budgetCents)
    if (!Number.isInteger(rawBudget) || rawBudget < MIN_CAMPAIGN_BUDGET_CENTS || rawBudget > MAX_CAMPAIGN_BUDGET_CENTS) {
      throw new AdCampaignError(
        400,
        'invalid_budget',
        `Campaign budget must be between $${(MIN_CAMPAIGN_BUDGET_CENTS / 100).toFixed(2)} and $${(MAX_CAMPAIGN_BUDGET_CENTS / 100).toFixed(2)}.`,
      )
    }
    budgetCents = rawBudget

    const matchingSpaces = venueTypes.length
      ? overview.spaces.filter((s) => venueTypes.includes(s.venueType))
      : overview.spaces
    placementElementIds = matchingSpaces.map((s) => s.elementId)

    const selectedVenueTypes = venueTypes.length ? venueTypes : [...AD_VENUE_TYPES]
    const entries = selectedVenueTypes.map((vt) => {
      const rate = venueRateByType.get(vt)?.networkCpmCents ?? overview.config.startingNetworkCpmCents
      const views = matchingSpaces
        .filter((s) => s.venueType === vt)
        .reduce((sum, s) => sum + s.traffic.weeklyOnScreenViews, 0)
      return { cpmCents: rate, weight: views }
    })
    cpmCents = weightedAverageCpm(entries, overview.config.floorCpmCents)
    estimatedViews = Math.max(1_000, Math.round((budgetCents / cpmCents) * 1_000))
  } else if (buyKind === 'specific_spaces') {
    if (!Array.isArray(raw.targetElementIds) || raw.targetElementIds.length === 0 || raw.targetElementIds.length > MAX_SPECIFIC_SPACES) {
      throw new AdCampaignError(
        400,
        'invalid_spaces',
        `Select between 1 and ${MAX_SPECIFIC_SPACES} ad spaces.`,
      )
    }
    const uniqueIds = [...new Set(raw.targetElementIds.map((id) => String(id).trim()))]
    const selected = uniqueIds.map((id) => {
      const sp = isUuid(id) ? spaceById.get(id) : undefined
      if (!sp) {
        throw new AdCampaignError(400, 'space_not_found', `Ad space ${id} is not available.`)
      }
      return sp
    })

    const rawBudget = Number(raw.budgetCents)
    if (!Number.isInteger(rawBudget) || rawBudget < MIN_CAMPAIGN_BUDGET_CENTS || rawBudget > MAX_CAMPAIGN_BUDGET_CENTS) {
      throw new AdCampaignError(
        400,
        'invalid_budget',
        `Campaign budget must be between $${(MIN_CAMPAIGN_BUDGET_CENTS / 100).toFixed(2)} and $${(MAX_CAMPAIGN_BUDGET_CENTS / 100).toFixed(2)}.`,
      )
    }

    targetElementIds = uniqueIds
    placementElementIds = uniqueIds
    venueTypes = [...new Set(selected.map((s) => s.venueType))]
    cpmCents = weightedAverageCpm(
      selected.map((s) => ({ cpmCents: s.specificCpmCents, weight: s.traffic.weeklyOnScreenViews })),
      overview.config.floorCpmCents,
    )
    budgetCents = rawBudget
    estimatedViews = Math.max(1_000, Math.round((budgetCents / cpmCents) * 1_000))
  } else {
    // weekly_rental
    if (!Array.isArray(raw.targetElementIds) || raw.targetElementIds.length === 0 || raw.targetElementIds.length > MAX_RENTAL_SPACES) {
      throw new AdCampaignError(
        400,
        'invalid_spaces',
        `Select between 1 and ${MAX_RENTAL_SPACES} eligible ad spaces for weekly rental.`,
      )
    }
    const weeks = Number(raw.rentalWeeks)
    if (!Number.isInteger(weeks) || weeks < overview.config.minRentalWeeks || weeks > MAX_RENTAL_WEEKS) {
      throw new AdCampaignError(
        400,
        'invalid_rental_weeks',
        `Weekly rentals must be between ${overview.config.minRentalWeeks} and ${MAX_RENTAL_WEEKS} weeks.`,
      )
    }
    const uniqueIds = [...new Set(raw.targetElementIds.map((id) => String(id).trim()))]
    const selected = uniqueIds.map((id) => {
      const sp = isUuid(id) ? spaceById.get(id) : undefined
      if (!sp) {
        throw new AdCampaignError(400, 'space_not_found', `Ad space ${id} is not available.`)
      }
      if (!sp.rentalEligible || !sp.weeklyRentalCents || sp.weeklyRentalCents <= 0) {
        throw new AdCampaignError(
          400,
          'space_not_rental_eligible',
          `${sp.sceneName} — ${sp.elementName} is not eligible for weekly exclusive rental yet.`,
        )
      }
      return sp
    })

    const computedBudget = selected.reduce((sum, s) => sum + (s.weeklyRentalCents ?? 0), 0) * weeks
    if (computedBudget < MIN_CAMPAIGN_BUDGET_CENTS || computedBudget > MAX_CAMPAIGN_BUDGET_CENTS) {
      throw new AdCampaignError(
        400,
        'invalid_budget',
        `Rental total must be between $${(MIN_CAMPAIGN_BUDGET_CENTS / 100).toFixed(2)} and $${(MAX_CAMPAIGN_BUDGET_CENTS / 100).toFixed(2)}.`,
      )
    }

    rentalWeeks = weeks
    targetElementIds = uniqueIds
    placementElementIds = uniqueIds
    venueTypes = [...new Set(selected.map((s) => s.venueType))]
    budgetCents = computedBudget
    cpmCents = weightedAverageCpm(
      selected.map((s) => ({ cpmCents: s.specificCpmCents, weight: s.traffic.weeklyOnScreenViews })),
      overview.config.floorCpmCents,
    )
    estimatedViews = Math.max(
      1_000,
      Math.round(selected.reduce((sum, s) => sum + s.traffic.weeklyOnScreenViews, 0) * weeks),
    )

    if (!startsAt) startsAt = now
    if (!endsAt) endsAt = new Date(startsAt.getTime() + weeks * 7 * 24 * 60 * 60 * 1000)
  }

  const [buyer] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, buyerUserId))
    .limit(1)

  const created = await db.transaction(async (tx) => {
    const [ad] = await tx
      .insert(ads)
      .values({
        name,
        kind: 'partner',
        clickUrl,
        status: 'paused', // Activated after payment completes; still gated by reviewStatus='approved'
        reviewStatus: 'pending',
        audience,
        cpmCents,
        startsAt,
        endsAt,
        createdBy: buyerUserId,
        createdAt: now,
        updatedAt: now,
      })
      .returning()

    await tx.insert(adCreatives).values(
      creatives.map((c) => ({
        adId: ad.id,
        shape: c.shape,
        kind: c.kind,
        mediaAssetId: c.mediaAssetId,
        url: c.url,
        createdAt: now,
      })),
    )

    if (placementElementIds.length > 0) {
      await tx
        .insert(adPlacements)
        .values(placementElementIds.map((elementId) => ({ adId: ad.id, elementId })))
        .onConflictDoNothing()
    }

    const [campaign] = await tx
      .insert(adCampaigns)
      .values({
        buyerUserId,
        adId: ad.id,
        buyKind,
        venueTypes,
        targetElementIds,
        audience,
        budgetCents,
        cpmCents,
        estimatedViews,
        rentalWeeks,
        status: 'pending_payment',
        createdAt: now,
        updatedAt: now,
      })
      .returning()

    return { ad, campaign }
  })

  const webBase = config.webAppUrl.replace(/\/$/, '')
  const advertiseUrl = `${webBase}/advertise?campaign=${encodeURIComponent(created.campaign.id)}`
  const buyDescription =
    buyKind === 'weekly_rental'
      ? `Virvi Ads weekly exclusive rental (${rentalWeeks}w · ${placementElementIds.length} space${placementElementIds.length === 1 ? '' : 's'})`
      : buyKind === 'specific_spaces'
        ? `Virvi Ads specific spaces (${placementElementIds.length} space${placementElementIds.length === 1 ? '' : 's'} · $${(cpmCents / 100).toFixed(2)} CPM)`
        : `Virvi Ads network campaign ($${(cpmCents / 100).toFixed(2)} CPM · est. ${estimatedViews.toLocaleString('en-US')} views)`

  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    payment_method_types: ['card'],
    ...(buyer?.email ? { customer_email: buyer.email } : {}),
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: budgetCents,
          product_data: {
            name: `Ad Campaign: ${name}`.slice(0, 120),
            description: buyDescription.slice(0, 200),
            tax_code: STRIPE_SAAS_TAX_CODE,
          },
        },
      },
    ],
    metadata: {
      kind: 'ad_campaign',
      campaignId: created.campaign.id,
      adId: created.ad.id,
      buyerId: buyerUserId,
    },
    success_url: `${advertiseUrl}&paid=1`,
    cancel_url: `${advertiseUrl}&cancelled=1`,
  })

  await db
    .update(adCampaigns)
    .set({ stripeSessionId: String(session.id), updatedAt: new Date() })
    .where(eq(adCampaigns.id, created.campaign.id))

  return {
    campaignId: created.campaign.id,
    adId: created.ad.id,
    url: String(session.url),
    budgetCents,
    cpmCents,
    estimatedViews,
    currency: 'usd',
  }
}

/**
 * Stripe webhook handler for `checkout.session.completed` on ad campaign purchases.
 * Returns `true` if this event belonged to an ad campaign checkout (handled), `false` otherwise.
 */
export async function handleAdCampaignCheckoutSession(event: any): Promise<boolean> {
  if (event?.type !== 'checkout.session.completed') return false
  const session = event?.data?.object
  if (session?.metadata?.kind !== 'ad_campaign') return false

  const campaignId = session.metadata?.campaignId
  if (!isUuid(campaignId)) return true
  if (session.payment_status && session.payment_status !== 'paid') return true

  const now = new Date()
  const paymentIntentId =
    typeof session.payment_intent === 'string'
      ? session.payment_intent
      : typeof session.payment_intent?.id === 'string'
        ? session.payment_intent.id
        : null

  await db.transaction(async (tx) => {
    const [campaign] = await tx
      .select()
      .from(adCampaigns)
      .where(eq(adCampaigns.id, campaignId))
      .for('update')

    if (!campaign || campaign.status !== 'pending_payment') return

    const [ad] = await tx
      .select({ id: ads.id, reviewStatus: ads.reviewStatus })
      .from(ads)
      .where(eq(ads.id, campaign.adId))
      .limit(1)

    const nextStatus: AdCampaignStatus = ad?.reviewStatus === 'approved' ? 'active' : 'pending_review'

    await tx
      .update(adCampaigns)
      .set({
        status: nextStatus,
        stripeSessionId: typeof session.id === 'string' ? session.id : campaign.stripeSessionId,
        stripePaymentIntentId: paymentIntentId ?? campaign.stripePaymentIntentId,
        paidAt: now,
        updatedAt: now,
      })
      .where(eq(adCampaigns.id, campaign.id))

    // Activate the underlying ad record; it will only begin serving once reviewStatus === 'approved'
    await tx
      .update(ads)
      .set({ status: 'active', updatedAt: now })
      .where(eq(ads.id, campaign.adId))
  })

  return true
}

async function hydrateBuyerCampaigns(rows: Array<{ campaign: typeof adCampaigns.$inferSelect; ad: typeof ads.$inferSelect }>): Promise<BuyerAdCampaign[]> {
  if (!rows.length) return []
  const adIds = rows.map((r) => r.ad.id)

  const [creativeRows, placementRows, reports] = await Promise.all([
    db.select().from(adCreatives).where(inArray(adCreatives.adId, adIds)).orderBy(asc(adCreatives.createdAt)),
    db.select({ adId: adPlacements.adId, elementId: adPlacements.elementId }).from(adPlacements).where(inArray(adPlacements.adId, adIds)),
    Promise.all(adIds.map((id) => adReport(id))),
  ])

  const reportByAdId = new Map(adIds.map((id, idx) => [id, reports[idx]]))

  return rows.map(({ campaign, ad }) => {
    const report = reportByAdId.get(ad.id)!
    const deliveredViews = report.totals.screen
    const spentEstimateCents = Math.min(
      campaign.budgetCents,
      Math.round((deliveredViews / 1_000) * campaign.cpmCents),
    )

    return {
      id: campaign.id,
      adId: ad.id,
      name: ad.name,
      clickUrl: ad.clickUrl,
      buyKind: campaign.buyKind,
      venueTypes: (campaign.venueTypes ?? []) as AdVenueType[],
      targetElementIds: campaign.targetElementIds ?? [],
      placementCount: placementRows.filter((p) => p.adId === ad.id).length,
      audience: campaign.audience,
      budgetCents: campaign.budgetCents,
      cpmCents: campaign.cpmCents,
      estimatedViews: campaign.estimatedViews,
      rentalWeeks: campaign.rentalWeeks,
      status: campaign.status,
      adStatus: ad.status,
      reviewStatus: ad.reviewStatus,
      rejectReason: ad.rejectReason,
      startsAt: ad.startsAt?.toISOString() ?? null,
      endsAt: ad.endsAt?.toISOString() ?? null,
      paidAt: campaign.paidAt?.toISOString() ?? null,
      createdAt: campaign.createdAt.toISOString(),
      creatives: creativeRows
        .filter((c) => c.adId === ad.id)
        .map((c) => ({ id: c.id, shape: c.shape as AdShape, kind: c.kind, url: c.url })),
      deliveredViews,
      spentEstimateCents,
      report,
    }
  })
}

/** Lists the signed-in advertiser's campaigns with live 4-level delivery reports. */
export async function listBuyerCampaigns(buyerUserId: string): Promise<BuyerAdCampaign[]> {
  const rows = await db
    .select({ campaign: adCampaigns, ad: ads })
    .from(adCampaigns)
    .innerJoin(ads, eq(ads.id, adCampaigns.adId))
    .where(eq(adCampaigns.buyerUserId, buyerUserId))
    .orderBy(desc(adCampaigns.createdAt))
    .limit(100)

  return hydrateBuyerCampaigns(rows)
}

/** Owner-scoped pause or resume of an advertiser's campaign. */
export async function setBuyerCampaignPaused(
  campaignId: string,
  buyerUserId: string,
  paused: boolean,
): Promise<BuyerAdCampaign> {
  if (!isUuid(campaignId)) {
    throw new AdCampaignError(404, 'campaign_not_found', 'Campaign not found.')
  }

  const now = new Date()
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ campaign: adCampaigns, ad: ads })
      .from(adCampaigns)
      .innerJoin(ads, eq(ads.id, adCampaigns.adId))
      .where(and(eq(adCampaigns.id, campaignId), eq(adCampaigns.buyerUserId, buyerUserId)))
      .limit(1)

    if (!row) {
      throw new AdCampaignError(404, 'campaign_not_found', 'Campaign not found.')
    }

    if (row.campaign.status === 'pending_payment' || row.campaign.status === 'completed' || row.campaign.status === 'refunded') {
      throw new AdCampaignError(
        409,
        'campaign_not_toggleable',
        'Only paid campaigns can be paused or resumed.',
      )
    }

    if (!paused && row.ad.reviewStatus === 'rejected') {
      throw new AdCampaignError(
        409,
        'campaign_rejected',
        'Rejected campaigns cannot be resumed.',
      )
    }

    const nextCampaignStatus: AdCampaignStatus = paused
      ? 'paused'
      : row.ad.reviewStatus === 'approved'
        ? 'active'
        : 'pending_review'
    const nextAdStatus: 'active' | 'paused' = paused ? 'paused' : 'active'

    const [nextCampaign] = await tx
      .update(adCampaigns)
      .set({ status: nextCampaignStatus, updatedAt: now })
      .where(eq(adCampaigns.id, row.campaign.id))
      .returning()

    const [nextAd] = await tx
      .update(ads)
      .set({ status: nextAdStatus, updatedAt: now })
      .where(eq(ads.id, row.ad.id))
      .returning()

    return { campaign: nextCampaign, ad: nextAd }
  })

  return (await hydrateBuyerCampaigns([updated]))[0]
}
