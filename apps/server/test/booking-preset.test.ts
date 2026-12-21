import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { DCL_STREAM_SRC } from '@virvixr/shared'
import { db } from '../src/db/connection.js'
import { accessGrants, sceneElements, scenes, streamingServers } from '../src/db/schema.js'
import { runLifecycleSweep } from '../src/venues/lifecycle.js'
import { addGrant, cancelBooking, createBooking, createVenue, revokeGrant } from '../src/venues/service.js'
import { joinScene, startGameServer } from './helpers/game-server.js'
import { resetDb } from './helpers/db.js'
import { createElement, createScene, createUser, randomWallet, testApp, tokenFor } from './helpers/factories.js'

const hour = 3_600_000
const feed = 'https://media.example/show.m3u8'
const poster = 'https://media.example/art.png'
const headers = (user: Awaited<ReturnType<typeof createUser>>) => ({ authorization: `Bearer ${tokenFor(user)}` })
const path = (id: string) => `/api/venues/bookings/${id}/preset`

async function seed(images = true) {
  const owner = await createUser()
  const host = await createUser()
  const { scene, preset } = await createScene(owner)
  const screen = await createElement(preset.id, { properties: { liveSrc: feed, playlist: ['hold.mp4'], volume: 0.5 } })
  // Some older venues have nested properties. The editor should agree with the scene's serializer.
  const image = await createElement(preset.id, { type: 'image', name: 'Poster', properties: { properties: { textureSrc: poster }, alpha: 1 } })
  const sound = await createElement(preset.id, { type: 'sound', name: 'Sound' })
  const venue = await createVenue({
    sceneId: scene.id, name: 'Gardens', slug: 'gardens',
    rentableElementIds: [screen.id, sound.id, ...(images ? [image.id] : [])],
  })
  const book = async (hours: number) => {
    const start = Date.now() + hours * hour
    const { booking } = await createBooking({
      venueId: venue.id, renterUserId: host.id, title: 'Party', createdByUserId: host.id,
      startsAt: new Date(start), endsAt: new Date(start + 2 * hour),
    })
    return booking
  }
  const booking = await book(0.5)
  const active = async () => (await db.query.scenes.findFirst({ where: eq(scenes.id, scene.id) }))!.activePresetId
  return { owner, host, scene, preset, screen, image, sound, booking, book, active }
}

async function copy(presetId: string, original: string) {
  return (await db.query.sceneElements.findFirst({
    where: and(eq(sceneElements.presetId, presetId), eq(sceneElements.clonedFromId, original)),
  }))!
}

describe('Booking preset editor', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => {
    await resetDb()
    app = await testApp()
  })
  afterEach(() => app.close())
  const get = (user: Parameters<typeof headers>[0], id: string) =>
    app.inject({ method: 'GET', url: path(id), headers: headers(user) })
  const save = (user: Parameters<typeof headers>[0], id: string, elementId: string, payload: object) =>
    app.inject({ method: 'PATCH', url: `${path(id)}/${elementId}`, headers: headers(user), payload })

  it('stages a second booking while the first is live without changing the first or the owner preset', async () => {
    const s = await seed()
    const later = await s.book(24)
    await runLifecycleSweep()
    const current = (await get(s.host, s.booking.id)).json().preset
    expect(current).toMatchObject({ active: true, id: s.booking.bookingPresetId })
    const res = await get(s.host, later.id)
    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toContain('no-store')
    const { preset } = res.json()
    expect(preset).toMatchObject({
      active: false, id: later.bookingPresetId, title: 'Party', venueName: 'Gardens',
      liveFrom: new Date(later.startsAt.getTime() - hour).toISOString(),
      liveUntil: new Date(later.endsAt.getTime() + hour / 4).toISOString(),
    })
    const [video, image] = preset.elements
    expect(preset.elements).toEqual([
      { id: expect.any(String), type: 'video', name: 'Main Screen', liveSrc: feed, enableLiveStream: false },
      { id: expect.any(String), type: 'image', name: 'Poster', textureSrc: poster },
    ])
    const result = await save(s.host, later.id, video.id, { liveSrc: DCL_STREAM_SRC, enableLiveStream: true })
    expect(result.json().element).toEqual({ ...video, liveSrc: DCL_STREAM_SRC, enableLiveStream: true })
    const next = 'https://media.example/next.png'
    expect((await save(s.host, later.id, image.id, { textureSrc: next })).json().element).toEqual({ ...image, textureSrc: next })
    expect((await copy(preset.id, s.screen.id)).properties).toEqual({ ...s.screen.properties!, liveSrc: DCL_STREAM_SRC, enableLiveStream: true })
    expect((await copy(preset.id, s.image.id)).properties).toEqual({ textureSrc: next, alpha: 1 })
    for (const id of [s.screen.id, current.elements[0].id]) {
      expect((await save(s.host, later.id, id, { enableLiveStream: true })).statusCode).toBe(404)
    }
    expect((await get(s.host, s.booking.id)).json().preset).toEqual(current)
    expect(await s.active()).toBe(s.booking.bookingPresetId)
    expect((await db.query.sceneElements.findFirst({ where: eq(sceneElements.id, s.screen.id) }))!.properties).toEqual(s.screen.properties)
    expect((await db.query.sceneElements.findFirst({ where: eq(sceneElements.id, s.image.id) }))!.properties).toEqual(s.image.properties)
  })

  it('keeps an approved screen editable through setup, then restores the default and closes access after grace', async () => {
    const s = await seed(false)
    const url = 'https://media.example/second.m3u8'
    const { preset } = (await get(s.host, s.booking.id)).json()
    expect(preset.elements).toHaveLength(1)
    const id = preset.elements[0].id
    const locked = await copy(preset.id, s.image.id)
    expect((await save(s.host, s.booking.id, locked.id, { textureSrc: poster })).statusCode).toBe(404)
    expect((await save(s.host, s.booking.id, id, { liveSrc: url })).statusCode).toBe(200)
    expect(await s.active()).toBe(s.preset.id)
    await runLifecycleSweep()
    expect(await s.active()).toBe(preset.id)
    expect((await save(s.host, s.booking.id, id, { enableLiveStream: true })).json().element).toMatchObject({ liveSrc: url, enableLiveStream: true })
    await runLifecycleSweep(s.booking.endsAt)
    expect(await s.active()).toBe(preset.id)
    await runLifecycleSweep(new Date(preset.liveUntil))
    expect(await s.active()).toBe(s.preset.id)
    expect((await get(s.host, s.booking.id)).statusCode).toBe(403)
    expect((await save(s.host, s.booking.id, id, { liveSrc: feed })).statusCode).toBe(403)
  })

  it('checks the current screen grant on each request, even for owners or linked crew', async () => {
    const s = await seed()
    const user = await createUser({ wallet: randomWallet() })
    const grant = await addGrant({ bookingId: s.booking.id, grantedByUserId: s.host.id, walletAddress: user.wallet, role: 'vj', scopes: ['audio'] })
    const video = await copy(s.booking.bookingPresetId!, s.screen.id)
    for (const caller of [s.owner, user, await createUser()]) {
      expect((await get(caller, s.booking.id)).statusCode).toBe(403)
      expect((await save(caller, s.booking.id, video.id, { enableLiveStream: true })).statusCode).toBe(403)
    }
    await db.update(accessGrants).set({ scopes: ['screens'] }).where(eq(accessGrants.id, grant.id))
    expect((await save(user, s.booking.id, video.id, { enableLiveStream: true })).statusCode).toBe(200)
    await revokeGrant(grant.id)
    expect((await save(user, s.booking.id, video.id, { enableLiveStream: false })).statusCode).toBe(403)
    await cancelBooking(s.booking.id)
    expect((await get(s.host, s.booking.id)).statusCode).toBe(403)
  })

  it('only sends changes to visitors once the booking is on stage, then swaps back on cancellation', async () => {
    const s = await seed()
    const gs = await startGameServer()
    try {
      const visitor = await joinScene(gs.url, s.scene.id, tokenFor(await createUser()))
      await visitor.waitFor('scene_preset_update')
      const [video, image] = (await get(s.host, s.booking.id)).json().preset.elements
      const textureSrc = 'https://media.example/show.jpg'
      expect((await save(s.host, s.booking.id, image.id, { textureSrc })).statusCode).toBe(200)
      await visitor.expectNone('scene_preset_update')
      await runLifecycleSweep()
      const live = await visitor.waitFor('scene_change_preset')
      expect(live.scenePreset.images).toContainEqual(expect.objectContaining({ sk: image.id, textureSrc }))
      expect((await save(s.host, s.booking.id, video.id, { enableLiveStream: true })).statusCode).toBe(200)
      expect(await visitor.waitFor('scene_preset_update')).toMatchObject({
        element: 'video', elementData: { sk: video.id, enableLiveStream: true, liveSrc: feed, isLive: true },
      })
      // A switch from a manual source must not force a managed stream on while it is offline.
      const managed = 'https://media.example/virvi.m3u8'
      const [stream] = await db.insert(streamingServers).values({
        ownerId: s.host.id, name: 'Host feed', status: 'ready', hlsPlaylistUrl: managed,
      }).returning()
      expect((await save(s.host, s.booking.id, video.id, { liveSrc: managed })).statusCode).toBe(200)
      const offline = await visitor.waitFor('scene_preset_update')
      expect(offline.elementData.liveSrc).toBe(managed)
      expect(offline.elementData.isLive).not.toBe(true)
      await db.update(streamingServers).set({ status: 'live' }).where(eq(streamingServers.id, stream.id))
      expect((await save(s.host, s.booking.id, video.id, { enableLiveStream: true })).statusCode).toBe(200)
      expect((await visitor.waitFor('scene_preset_update')).elementData.isLive).toBe(true)
      await cancelBooking(s.booking.id)
      const restored = await visitor.waitFor('scene_change_preset')
      expect(restored.scenePreset.images).toMatchObject([{ sk: s.image.id, textureSrc: poster }])
    } finally {
      await gs.stop()
    }
  })

  it('rejects mixed fields, malformed media, and a deleted scene', async () => {
    const s = await seed()
    const b = s.booking
    const { preset } = (await get(s.host, b.id)).json()
    const [video, image] = preset.elements
    for (const payload of [
      {}, { liveSrc: feed, enabled: false }, { enableLiveStream: 'yes' }, { isLive: true }, { playlist: [] }, { textureSrc: poster },
      { liveSrc: 'http://media.example/show' }, { liveSrc: 'https://user:password@media.example/' }, { liveSrc: 'bad' },
    ]) expect((await save(s.host, b.id, video.id, payload)).statusCode).toBe(400)
    for (const payload of [{ liveSrc: feed }, { textureSrc: DCL_STREAM_SRC }, { textureSrc: '' }]) {
      expect((await save(s.host, b.id, image.id, payload)).statusCode).toBe(400)
    }
    expect((await get(s.host, b.id)).json().preset).toEqual(preset)
    await db.update(scenes).set({ deletedAt: new Date() }).where(eq(scenes.id, s.scene.id))
    expect((await get(s.host, b.id)).statusCode).toBe(403)
    // The route's :elementId also goes through the global deleted-scene guard.
    expect((await save(s.host, b.id, image.id, { textureSrc: poster })).statusCode).toBe(404)
  })
})
