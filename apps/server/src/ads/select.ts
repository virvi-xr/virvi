import { asc, eq, inArray } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { ads, adCreatives, adPlacements, adSpaceApprovals, sceneElements } from '../db/schema.js'
import { VideoSourceType, AD_SHAPES, AD_CONTENT_DEFAULT } from '@virvixr/shared'
import type { AdItem, AdServeResponse, AdShape, AdFormats } from '@virvixr/shared'
import { isUnderActiveBooking } from './booking.js'
import { adAllowed, spaceContentFor, spaceHouseAllowedFor } from './content.js'

export type Space = { shape: AdShape; formats: AdFormats }

export function spaceFor(el: { type: string; properties: unknown }): Space | null {
  const p = (el.properties ?? {}) as Record<string, unknown>
  if (el.type === 'ad_space') {
    const shape = AD_SHAPES.includes(p.shape as AdShape) ? (p.shape as AdShape) : null
    if (!shape) return null
    const formats: AdFormats = p.formats === 'image' || p.formats === 'video' ? p.formats : 'both'
    return { shape, formats }
  }
  if (el.type === 'video' && (p.offType === VideoSourceType.ADS || p.offType === VideoSourceType.PLAYLIST_ADS)) {
    const shape = AD_SHAPES.includes(p.adShape as AdShape) ? (p.adShape as AdShape) : '16:9'
    return { shape, formats: 'both' }
  }
  return null
}

export async function selectAdsForElements(
  sceneId: string,
  elementIds: string[],
  now: Date,
  opts: { ignoreBooking?: boolean } = {},
): Promise<AdServeResponse['spaces']> {
  const result: AdServeResponse['spaces'] = {}
  if (!elementIds.length) return result

  const elements = await db.select().from(sceneElements).where(inArray(sceneElements.id, elementIds))
  const spaces = new Map<string, { el: (typeof elements)[number]; space: Space }>()
  for (const el of elements) {
    const space = spaceFor(el)
    if (space) spaces.set(el.id, { el, space })
  }
  if (!spaces.size) return result

  const lookupIds = new Set<string>()
  for (const { el } of spaces.values()) {
    lookupIds.add(el.id)
    if (el.clonedFromId) lookupIds.add(el.clonedFromId)
  }
  const placements = await db.select().from(adPlacements).where(inArray(adPlacements.elementId, [...lookupIds]))
  const [contentByElement, houseAllowedByElement] = await Promise.all([
    spaceContentFor([...spaces.keys()]),
    spaceHouseAllowedFor([...spaces.keys()]),
  ])
  const approvals = await db.select().from(adSpaceApprovals).where(inArray(adSpaceApprovals.elementId, [...lookupIds]))
  const decisionFor = (elementId: string, adId: string) =>
    approvals.find((a) => a.elementId === elementId && a.adId === adId)?.decision ?? null

  const rows = await db
    .select({
      adId: ads.id,
      adKind: ads.kind,
      clickUrl: ads.clickUrl,
      status: ads.status,
      reviewStatus: ads.reviewStatus,
      audience: ads.audience,
      startsAt: ads.startsAt,
      endsAt: ads.endsAt,
      creativeId: adCreatives.id,
      shape: adCreatives.shape,
      kind: adCreatives.kind,
      url: adCreatives.url,
    })
    .from(ads)
    .innerJoin(adCreatives, eq(adCreatives.adId, ads.id))
    .where(eq(ads.status, 'active'))
    .orderBy(asc(ads.id), asc(adCreatives.id))
  const live = rows.filter((r) => (!r.startsAt || r.startsAt <= now) && (!r.endsAt || now < r.endsAt))

  for (const [id, { el, space }] of spaces) {
    if (!opts.ignoreBooking && (await isUnderActiveBooking(sceneId, el, now))) {
      result[id] = { paused: true, ads: [] }
      continue
    }
    const content = contentByElement.get(id) ?? AD_CONTENT_DEFAULT
    const fits = live.filter(
      (r) =>
        r.shape === space.shape &&
        (space.formats === 'both' || r.kind === space.formats) &&
        adAllowed(
          content,
          r,
          // the element's own decision wins over its original's
          decisionFor(el.id, r.adId) ?? (el.clonedFromId ? decisionFor(el.clonedFromId, r.adId) : null),
        ),
    )
    const placed = new Set(
      placements.filter((p) => p.elementId === el.id || p.elementId === el.clonedFromId).map((p) => p.adId),
    )
    const partner = fits.filter((r) => r.adKind === 'partner' && placed.has(r.adId))
    const allowHouse = houseAllowedByElement.get(id) !== false
    const chosen = partner.length ? partner : allowHouse ? fits.filter((r) => r.adKind === 'house') : []
    const items: AdItem[] = chosen.map((r) => ({
      adId: r.adId,
      creativeId: r.creativeId,
      kind: r.kind,
      url: r.url,
      clickUrl: r.clickUrl,
      house: r.adKind === 'house',
    }))
    result[id] = { paused: false, ads: items }
  }
  return result
}
