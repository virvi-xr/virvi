import { describe, expect, it } from 'vitest'
import {
  COVER_CENTRED,
  EVENT_COVER_MAX_BYTES,
  coverCropRect,
  coverMaxZoom,
  coverOutputSize,
  coverPickedFileError,
  coverSourceTooSmall,
} from './event-cover'
import {
  buildDclPlayUrlFromInput,
  groupPlatformsByCategory,
  type MetaversePlatform,
} from './event-locations'
import { eventWorldBadges, filterEvents, listingWhere, woPlatform, type PublicEvent } from './whats-on'

describe('event-cover helpers (LIV-289)', () => {
  it('validates file type, size, and minimum dimensions', () => {
    expect(coverPickedFileError({ type: 'image/gif', size: 1000 })).toMatch(/PNG, JPEG, or WebP/)
    expect(coverPickedFileError({ type: 'image/png', size: EVENT_COVER_MAX_BYTES + 1 })).toMatch(/10 MB/)
    expect(coverPickedFileError({ type: 'image/webp', size: 500_000 })).toBeNull()
    expect(coverPickedFileError({ type: 'image/jpg', size: 500_000 })).toBeNull()
    expect(coverPickedFileError({ type: '', size: 500_000, name: 'poster.png' })).toBeNull()
    expect(coverPickedFileError({ type: '', size: 500_000, name: 'poster.bmp' })).toMatch(/PNG, JPEG, or WebP/)
    expect(coverSourceTooSmall(399, 200)).toBe(true)
    expect(coverSourceTooSmall(400, 199)).toBe(true)
    expect(coverSourceTooSmall(1340, 670)).toBe(false)
  })

  it('computes exact 2:1 crop rects and caps output at 1340x670', () => {
    const r = coverCropRect(2000, 2000, COVER_CENTRED)
    expect(r.sw).toBe(2000)
    expect(r.sh).toBe(1000)
    expect(r.sx).toBe(0)
    expect(r.sy).toBe(500)
    expect(coverOutputSize(r)).toEqual({ width: 1340, height: 670 })
    expect(coverMaxZoom(1340, 670)).toBeGreaterThan(1)
  })
})

describe('event-locations helpers (LIV-289)', () => {
  it('builds canonical Decentraland play URLs for parcels and Worlds', () => {
    expect(buildDclPlayUrlFromInput('parcels', '10, -20')).toEqual({
      joinUrl: 'https://decentraland.org/play/?position=10%2C-20',
      metadata: { kind: 'parcels', x: 10, y: -20 },
      label: '10,-20',
      error: null,
    })
    expect(buildDclPlayUrlFromInput('world', 'Club.DCL.ETH')).toEqual({
      joinUrl: 'https://decentraland.org/play/?realm=club.dcl.eth',
      metadata: { kind: 'world', worldName: 'club.dcl.eth' },
      label: 'club.dcl.eth',
      error: null,
    })
    expect(buildDclPlayUrlFromInput('parcels', 'not-coords').error).toBeTruthy()
    expect(buildDclPlayUrlFromInput('world', 'bad world').error).toBeTruthy()
  })

  it('groups and filters metaverse platforms by category and query', () => {
    const list: MetaversePlatform[] = [
      { id: '1', slug: 'decentraland', name: 'Decentraland', category: 'virvi', homepageUrl: 'https://decentraland.org', iconUrl: null, accentColor: '#ff2d55', joinUrlTemplate: null, joinHint: null, verified: true, createdByUserId: null, createdAt: '' },
      { id: '2', slug: 'spatial', name: 'Spatial', category: 'webxr', homepageUrl: 'https://spatial.io', iconUrl: null, accentColor: '#818cf8', joinUrlTemplate: null, joinHint: null, verified: true, createdByUserId: null, createdAt: '' },
      { id: '3', slug: 'twitch', name: 'Twitch', category: 'stream', homepageUrl: 'https://twitch.tv', iconUrl: null, accentColor: '#a855f7', joinUrlTemplate: null, joinHint: null, verified: true, createdByUserId: null, createdAt: '' },
    ]
    const all = groupPlatformsByCategory(list, '')
    expect(all.map((g) => g.category)).toEqual(['virvi', 'webxr', 'stream'])
    const onlySpatial = groupPlatformsByCategory(list, 'spat')
    expect(onlySpatial).toHaveLength(1)
    expect(onlySpatial[0].items[0].slug).toBe('spatial')
  })
})

describe('whats-on multi-location helpers (LIV-289)', () => {
  const sample: PublicEvent = {
    id: '1',
    platform: 'decentraland',
    platformName: 'Decentraland',
    title: 'Multi-World Night',
    description: '',
    startsAt: '2026-12-09T20:00:00.000Z',
    endsAt: '2026-12-09T22:00:00.000Z',
    imageUrl: 'https://cdn.virvi.test/cover.jpg',
    location: '10,-20',
    url: 'https://decentraland.org/play/?position=10%2C-20',
    locations: [
      { platform: 'decentraland', platformName: 'Decentraland', accentColor: '#ff2d55', label: '10,-20', url: 'https://decentraland.org/play/?position=10%2C-20' },
      { platform: 'twitch', platformName: 'Twitch', accentColor: '#a855f7', label: 'Virvi Live', url: 'https://twitch.tv/virvi' },
    ],
    organiser: 'DJ Mia',
    categories: [],
    attendees: null,
    source: 'Virvi',
  }

  it('produces unique multi-world badges and filters across all locations', () => {
    expect(eventWorldBadges(sample).map((b) => b.name)).toEqual(['Decentraland', 'Twitch'])
    expect(filterEvents([sample], { q: '', platform: 'twitch' })).toHaveLength(1)
    expect(filterEvents([sample], { q: 'virvi live', platform: '' })).toHaveLength(1)
    expect(woPlatform('custom-metaverse', 'Custom Metaverse').name).toBe('Custom Metaverse')
    expect(listingWhere({
      platform: 'decentraland',
      platformName: 'Decentraland',
      location: '10,-20',
      url: 'https://decentraland.org/play/?position=10%2C-20',
      locations: sample.locations,
    })).toContain('+1 more place')
  })
})
