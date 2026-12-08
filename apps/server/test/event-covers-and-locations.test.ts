import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { db } from '../src/db/connection.js'
import {
  arSpaces,
  dclWorldDestinations,
  eventSceneLinks,
  events,
  hyperfyWorlds,
  mediaAssets,
  streamingServers,
} from '../src/db/schema.js'
import { setEventCoverStorage } from '../src/events/cover.js'
import { clearPublicEventsCache } from '../src/routes/public-events.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

const H = 3_600_000

describe('LIV-289: Event cover pictures, extensible world registry & multi-location events', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let host: TestUser
  let other: TestUser
  let admin: TestUser
  const stored = new Map<string, { data: Buffer; contentType: string }>()
  const deletedKeys: string[] = []

  beforeEach(async () => {
    await resetDb()
    clearPublicEventsCache()
    stored.clear()
    deletedKeys.length = 0
    setEventCoverStorage({
      upload: async (key, data, contentType) => {
        stored.set(key, { data, contentType })
        return `https://cdn.virvi.test/${key}`
      },
      delete: async (key) => {
        deletedKeys.push(key)
        stored.delete(key)
      },
      getPublicUrl: (key) => `https://cdn.virvi.test/${key}`,
    })
    app = await testApp()
    host = await createUser({ name: 'Host Mia' })
    other = await createUser({ name: 'Other Sam' })
    admin = await createUser({ name: 'Admin Kai', role: 'admin' })
  })

  afterEach(async () => {
    setEventCoverStorage(null)
    await app.close()
  })

  const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })

  it('seeds built-in worlds and supports self-service custom worlds + admin verification', async () => {
    const pub = await app.inject({ method: 'GET', url: '/api/platforms' })
    expect(pub.statusCode).toBe(200)
    const slugs = new Set(pub.json().platforms.map((p: any) => p.slug))
    for (const expected of [
      'decentraland', 'hyperfy', 'virvi-ar', 'vrchat', 'secondlife', 'spatial',
      'voxels', 'somnium-space', 'mona', 'oncyber', 'roblox', 'the-sandbox',
      'rec-room', 'horizon-worlds', 'cluster', 'resonite', 'gather', 'twitch', 'youtube-live',
    ]) {
      expect(slugs.has(expected)).toBe(true)
    }

    // Rejects insecure/private URLs
    const bad = await app.inject({
      method: 'POST',
      url: '/api/platforms',
      headers: as(host),
      payload: { name: 'Bad World', homepageUrl: 'http://127.0.0.1:8080' },
    })
    expect(bad.statusCode).toBe(400)

    // Creator can add a custom world and sees it immediately
    const created = await app.inject({
      method: 'POST',
      url: '/api/platforms',
      headers: as(host),
      payload: {
        name: 'HyperRealm XR',
        homepageUrl: 'https://example.com',
        category: 'webxr',
        joinHint: 'https://example.com/room/...',
      },
    })
    expect(created.statusCode).toBe(201)
    const custom = created.json().platform
    expect(custom.verified).toBe(false)
    expect(custom.slug).toBe('hyperrealm-xr')

    // Host sees it; another user does not yet
    const hostList = (await app.inject({ method: 'GET', url: '/api/platforms', headers: as(host) })).json().platforms
    expect(hostList.some((p: any) => p.id === custom.id)).toBe(true)
    const otherList = (await app.inject({ method: 'GET', url: '/api/platforms', headers: as(other) })).json().platforms
    expect(otherList.some((p: any) => p.id === custom.id)).toBe(false)

    // Non-admin cannot verify
    const forbidden = await app.inject({
      method: 'PATCH',
      url: `/api/platforms/${custom.id}`,
      headers: as(other),
      payload: { verified: true },
    })
    expect(forbidden.statusCode).toBe(403)

    // Admin verifies it -> now visible globally
    const verified = await app.inject({
      method: 'PATCH',
      url: `/api/platforms/${custom.id}`,
      headers: as(admin),
      payload: { verified: true },
    })
    expect(verified.statusCode).toBe(200)
    expect(verified.json().platform.verified).toBe(true)

    const pubAfter = (await app.inject({ method: 'GET', url: '/api/platforms' })).json().platforms
    expect(pubAfter.some((p: any) => p.id === custom.id)).toBe(true)
  })

  it('uploads a 2:1 (1340x670) cover picture, validates magic bytes, picks from My Library, and cleans up on delete', async () => {
    const [ev] = await db.insert(events).values({
      ownerId: host.id,
      name: 'Cover Art Showcase',
      startTime: new Date(Date.now() + 2 * H),
      endTime: new Date(Date.now() + 4 * H),
    }).returning()

    // Rejects bogus bytes
    const fake = await app.inject({
      method: 'POST',
      url: `/api/events/${ev.id}/image`,
      headers: as(host),
      payload: { data: Buffer.from('not an image').toString('base64') },
    })
    expect(fake.statusCode).toBe(415)

    // Rejects too-small image
    const tinyBuf = await sharp({ create: { width: 120, height: 60, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer()
    const tiny = await app.inject({
      method: 'POST',
      url: `/api/events/${ev.id}/image`,
      headers: as(host),
      payload: { data: tinyBuf.toString('base64') },
    })
    expect(tiny.statusCode).toBe(400)

    // Uploads valid 1600x900 JPEG -> normalized cleanly to Decentraland 2:1 1340x670
    const goodBuf = await sharp({ create: { width: 1600, height: 900, channels: 3, background: { r: 80, g: 40, b: 140 } } }).jpeg().toBuffer()
    const up = await app.inject({
      method: 'POST',
      url: `/api/events/${ev.id}/image`,
      headers: as(host),
      payload: { data: goodBuf.toString('base64') },
    })
    expect(up.statusCode).toBe(200)
    const updated = up.json().event
    expect(updated.imageWidth).toBe(1340)
    expect(updated.imageHeight).toBe(670)
    expect(updated.imageUrl).toMatch(/^https:\/\/cdn\.virvi\.test\/events\/.+\/cover-[0-9a-f]{16}\.jpg$/)
    expect(updated.imageKey).toBeTruthy()
    const firstKey = updated.imageKey as string
    expect(stored.has(firstKey)).toBe(true)

    // Picking from My Library replaces cover and cleans up old R2 key without touching library asset
    const [asset] = await db.insert(mediaAssets).values({
      ownerId: host.id,
      filename: 'poster.png',
      contentType: 'image/png',
      sizeBytes: 12345,
      storageKey: 'library/poster.png',
      publicUrl: 'https://cdn.virvi.test/library/poster.png',
      status: 'ready',
    }).returning()

    const libPick = await app.inject({
      method: 'POST',
      url: `/api/events/${ev.id}/image`,
      headers: as(host),
      payload: { mediaAssetId: asset.id },
    })
    expect(libPick.statusCode).toBe(200)
    expect(libPick.json().event.imageUrl).toBe('https://cdn.virvi.test/library/poster.png')
    expect(libPick.json().event.imageKey).toBeNull()
    expect(deletedKeys).toContain(firstKey)

    // Deleting cover clears fields and does NOT delete the library storage key
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/events/${ev.id}/image`,
      headers: as(host),
    })
    expect(del.statusCode).toBe(200)
    expect(del.json().event.imageUrl).toBeNull()
    expect(deletedKeys).not.toContain('library/poster.png')
  })

  it('supports decoupled & multi-location events (no linked scene required), DCL calendar prep with image, and What’s On filtering', async () => {
    const [ev] = await db.insert(events).values({
      ownerId: host.id,
      name: 'Simulcast Festival',
      description: 'Live across Decentraland, Spatial, and Twitch.',
      startTime: new Date(Date.now() + 2 * H),
      endTime: new Date(Date.now() + 5 * H),
      listedPublic: true,
      imageUrl: 'https://cdn.virvi.test/events/fest/cover-1340x670.jpg',
    }).returning()

    // Save multiple explicit locations without ANY linked Virvi scene
    const save = await app.inject({
      method: 'PUT',
      url: `/api/events/${ev.id}/locations`,
      headers: as(host),
      payload: {
        locations: [
          { platformSlug: 'decentraland', label: 'Main Plaza', metadata: { kind: 'parcels', x: 10, y: -20 }, isPrimary: true },
          { platformSlug: 'spatial', label: 'Gallery Hall', joinUrl: 'https://www.spatial.io/s/gallery-hall' },
          { platformSlug: 'twitch', label: 'Live Broadcast', joinUrl: 'https://www.twitch.tv/virvi' },
        ],
      },
    })
    expect(save.statusCode).toBe(200)
    const bundle = save.json()
    expect(bundle.derived).toEqual([])
    expect(bundle.explicit).toHaveLength(3)
    expect(bundle.explicit[0]).toMatchObject({
      platformSlug: 'decentraland',
      platformName: 'Decentraland',
      label: 'Main Plaza',
      joinUrl: 'https://decentraland.org/play/?position=10%2C-20',
      isPrimary: true,
    })

    // Decentraland calendar publishing works from explicit Decentraland location AND includes the cover image
    const prep = await app.inject({
      method: 'GET',
      url: `/api/events/${ev.id}/decentraland`,
      headers: as(host),
    })
    expect(prep.statusCode).toBe(200)
    expect(prep.json().problems).toEqual([])
    expect(prep.json().listing).toMatchObject({
      name: 'Simulcast Festival',
      x: 10,
      y: -20,
      image: 'https://cdn.virvi.test/events/fest/cover-1340x670.jpg',
    })

    // Public What's On returns imageUrl, all 3 locations, and filters by ANY world slug (e.g. spatial or twitch)
    clearPublicEventsCache()
    const board = (await app.inject({ method: 'GET', url: '/api/public/events' })).json()
    expect(board.events).toHaveLength(1)
    expect(board.events[0].imageUrl).toBe('https://cdn.virvi.test/events/fest/cover-1340x670.jpg')
    expect(board.events[0].locations).toHaveLength(3)
    expect(board.platforms).toMatchObject({ decentraland: 1, spatial: 1, twitch: 1 })
    expect(board.platformNames).toMatchObject({ decentraland: 'Decentraland', spatial: 'Spatial', twitch: 'Twitch' })

    const filteredSpatial = (await app.inject({ method: 'GET', url: '/api/public/events?platform=spatial' })).json()
    expect(filteredSpatial.events).toHaveLength(1)
    expect(filteredSpatial.events[0].id).toBe(ev.id)
  })

  it('auto-derives locations from linked Virvi scenes (DCL Worlds, Hyperfy, AR Spaces, Streams) and allows hiding individual derived locations', async () => {
    const { scene } = await createScene(host, 'Neon Club')
    const [ev] = await db.insert(events).values({
      ownerId: host.id,
      name: 'Hybrid Venue Night',
      startTime: new Date(Date.now() + 2 * H),
      endTime: new Date(Date.now() + 4 * H),
    }).returning()
    await db.insert(eventSceneLinks).values({ eventId: ev.id, sceneId: scene.id })

    await db.insert(dclWorldDestinations).values({
      sceneId: scene.id,
      ownerUserId: host.id,
      ownerWallet: '0x0000000000000000000000000000000000000001',
      kind: 'world',
      worldName: 'neonclub.dcl.eth',
      base: '0,0',
      parcels: ['0,0'],
      mode: 'virvi',
    })
    await db.insert(hyperfyWorlds).values({
      sceneId: scene.id,
      ownerId: host.id,
      name: 'Neon Hyperfy',
      kind: 'hosted',
      keyHash: 'hash-neon-hf',
      keyPrefix: 'virviw_neon',
      slug: 'neon-hf',
      address: 'neon.virvi.world',
      status: 'running',
    })
    await db.insert(arSpaces).values({
      sceneId: scene.id,
      name: 'Neon IRL Stage',
      place: 'Austin, TX',
      lat: 30.2672,
      lng: -97.7431,
      published: true,
    })
    await db.insert(streamingServers).values({
      ownerId: host.id,
      sceneId: scene.id,
      name: 'Main Stream',
      status: 'live',
      hlsPlaylistUrl: 'https://cdn.virvi.test/streams/main/playlist.m3u8',
    })

    const res = await app.inject({
      method: 'GET',
      url: `/api/events/${ev.id}`,
      headers: as(host),
    })
    expect(res.statusCode).toBe(200)
    const derived = res.json().locations.derived
    expect(derived).toHaveLength(4)
    expect(derived.map((d: any) => d.platformSlug)).toEqual(['decentraland', 'hyperfy', 'virvi-ar', 'custom-web'])
    expect(derived[0]).toMatchObject({
      sceneName: 'Neon Club',
      label: 'neonclub.dcl.eth',
      joinUrl: 'https://decentraland.org/play/?realm=neonclub.dcl.eth',
      hidden: false,
    })

    // Hide the stream derived location
    const streamKey = derived[3].sourceKey
    const hide = await app.inject({
      method: 'PUT',
      url: `/api/events/${ev.id}/locations`,
      headers: as(host),
      payload: { hiddenDerived: [streamKey] },
    })
    expect(hide.statusCode).toBe(200)
    expect(hide.json().derived.find((d: any) => d.sourceKey === streamKey).hidden).toBe(true)
  })

  it('serves verified platforms publicly on GET /api/public/platforms for signed-out event submission (LIV-292)', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/public/platforms' })
    expect(res.statusCode).toBe(200)
    const platforms = res.json().platforms as Array<{ slug: string; verified: boolean }>
    expect(platforms.length).toBeGreaterThanOrEqual(40)
    expect(platforms.every((p) => p.verified)).toBe(true)
    expect(platforms.some((p) => p.slug === 'decentraland')).toBe(true)
    expect(platforms.some((p) => p.slug === 'resonite')).toBe(true)
  })
})
