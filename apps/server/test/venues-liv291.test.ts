import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import {
  arFloors,
  arMarkers,
  arSpaces,
  dclWorldDestinations,
  hyperfyWorlds,
  sceneCollaborators,
  sceneDeployments,
  scenePresets,
  sceneRoles,
  scenes,
  venues,
} from '../src/db/schema.js'
import { linkWorldLocation, unlinkLocationSetup } from '../src/setup/setups.js'
import { livePlacesForScene } from '../src/venues/places.js'
import { resetDb } from './helpers/db.js'
import { createElement, createScene, createUser, randomWallet, testApp, tokenFor } from './helpers/factories.js'

const H = 3_600_000
const as = (u: any) => ({ authorization: `Bearer ${tokenFor(u)}` })

describe('LIV-291: Scene Venue tab, live places read, listing gate, owner-only access, and safety checks', () => {
  let app: Awaited<ReturnType<typeof testApp>>

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
  })

  afterEach(() => app.close())

  it('reads every live place across DCL Worlds, Genesis City parcels, Hyperfy, and published AR while excluding ended/unpublished/failing places', async () => {
    const owner = await createUser()
    const { scene } = await createScene(owner, 'Multi-World Arena')

    // 1. Live DCL World + Live Genesis City parcels + Failing DCL destinations (must be excluded)
    await db.insert(dclWorldDestinations).values([
      {
        sceneId: scene.id,
        ownerUserId: owner.id,
        ownerWallet: '0x0000000000000000000000000000000000000011',
        kind: 'world',
        worldName: 'arena.dcl.eth',
        base: '0,0',
        parcels: ['0,0'],
        mode: 'virvi',
        status: 'ok',
      },
      {
        sceneId: scene.id,
        ownerUserId: owner.id,
        ownerWallet: '0x0000000000000000000000000000000000000011',
        kind: 'parcels',
        worldName: null,
        base: '12,-4',
        parcels: ['12,-4', '12,-3'],
        mode: 'virvi',
        status: 'ok',
      },
      {
        sceneId: scene.id,
        ownerUserId: owner.id,
        ownerWallet: '0x0000000000000000000000000000000000000011',
        kind: 'world',
        worldName: 'broken.dcl.eth',
        base: '0,0',
        parcels: ['0,0'],
        mode: 'virvi',
        status: 'unreachable',
      },
      {
        sceneId: scene.id,
        ownerUserId: owner.id,
        ownerWallet: '0x0000000000000000000000000000000000000011',
        kind: 'world',
        worldName: 'heavy.dcl.eth',
        base: '0,0',
        parcels: ['0,0'],
        mode: 'virvi',
        status: 'over_budget',
      },
    ])

    // 2. Running Hyperfy world + ended/failed/provisioning Hyperfy worlds (excluded)
    await db.insert(hyperfyWorlds).values([
      {
        sceneId: scene.id,
        ownerId: owner.id,
        name: 'Arena Live',
        kind: 'hosted',
        keyHash: 'hash_running_1',
        keyPrefix: 'vw_run000001',
        slug: 'arena-live',
        address: 'arena.virvi.world',
        status: 'running',
      },
      {
        sceneId: scene.id,
        ownerId: owner.id,
        name: 'Arena Ended',
        kind: 'hosted',
        keyHash: 'hash_ended_1',
        keyPrefix: 'vw_end000001',
        slug: 'arena-ended',
        address: 'ended.virvi.world',
        status: 'ended',
        endedAt: new Date(),
      },
      {
        sceneId: scene.id,
        ownerId: owner.id,
        name: 'Arena Failed',
        kind: 'hosted',
        keyHash: 'hash_failed_1',
        keyPrefix: 'vw_fai000001',
        slug: 'arena-failed',
        address: 'failed.virvi.world',
        status: 'failed',
      },
      {
        sceneId: scene.id,
        ownerId: owner.id,
        name: 'Arena Provisioning',
        kind: 'hosted',
        keyHash: 'hash_prov_1',
        keyPrefix: 'vw_pro000001',
        slug: 'arena-prov',
        address: 'prov.virvi.world',
        status: 'provisioning',
      },
    ])

    // 3. Published AR space with marker + unpublished AR space (excluded)
    const [pubSpace] = await db
      .insert(arSpaces)
      .values({ sceneId: scene.id, name: 'Main Hall', place: 'Downtown Gallery', published: true })
      .returning()
    const [floor] = await db.insert(arFloors).values({ spaceId: pubSpace.id, name: 'Ground', heightM: 0, sortOrder: 0 }).returning()
    await db.insert(arMarkers).values({ floorId: floor.id, ringId: 1001, code: 'ARENA1' })
    await db.insert(arSpaces).values({ sceneId: scene.id, name: 'Secret Draft', place: 'Backroom', published: false })

    const places = await livePlacesForScene(scene.id)
    expect(places).toHaveLength(4)

    const byKind = Object.fromEntries(places.map((p) => [p.kind, p]))
    expect(byKind.dcl_world).toMatchObject({
      label: 'arena.dcl.eth',
      url: 'https://decentraland.org/play/?realm=arena.dcl.eth',
    })
    expect(byKind.dcl_parcels).toMatchObject({
      label: '12,-4',
      detail: '2 parcels',
      url: 'https://decentraland.org/play/?position=12%2C-4',
    })
    expect(byKind.hyperfy).toMatchObject({
      label: 'arena.virvi.world',
      url: 'https://arena.virvi.world/',
    })
    expect(byKind.ar).toMatchObject({
      label: 'Downtown Gallery',
      detail: 'Main Hall',
    })
    expect(byKind.ar.url).toMatch(/\/s\/ARENA1$/)

    // Verify /api/public/venues returns the exact same places once created & listed
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/venues',
      headers: as(owner),
      payload: { sceneId: scene.id, name: 'Arena Venue', slug: 'arena-venue', isListed: true },
    })
    expect(createRes.statusCode).toBe(201)

    const pub = await app.inject({ method: 'GET', url: '/api/public/venues' })
    expect(pub.statusCode).toBe(200)
    expect(pub.json().venues).toHaveLength(1)
    expect(pub.json().venues[0].places).toEqual(places)
    expect(pub.json().venues[0].platforms.sort()).toEqual(['ar', 'decentraland', 'hyperfy'])
  })

  it('lets a live SDK World appear in Venue settings and on the public booking page until unlinked', async () => {
    const owner = await createUser()
    const { scene } = await createScene(owner, 'SDK City')
    const link = { world: 'sdkcity.dcl.eth', virviSceneId: scene.id, hostUserId: owner.id, title: scene.name }
    await linkWorldLocation({ ...link, entityId: null })
    expect(await livePlacesForScene(scene.id)).toEqual([])

    const setup = await linkWorldLocation({ ...link, entityId: 'sdk-entity', base: '2,3' })
    const places = [{
      kind: 'dcl_world', label: link.world, detail: '2,3',
      url: 'https://decentraland.org/play/?realm=sdkcity.dcl.eth',
    }]
    const settings = await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}/venue`, headers: as(owner) })
    expect(settings.json().places).toEqual(places)
    const created = await app.inject({
      method: 'POST', url: '/api/venues', headers: as(owner),
      payload: { sceneId: scene.id, name: 'SDK Gardens', slug: 'sdk-gardens', isListed: true },
    })
    expect(created.statusCode).toBe(201)
    const page = await app.inject({ method: 'GET', url: '/api/public/venues/by-slug/sdk-gardens' })
    expect(page.json().venue).toMatchObject({ platforms: ['decentraland'], places })

    await unlinkLocationSetup(setup.id, scene.id)
    expect(await livePlacesForScene(scene.id)).toEqual([])
  })

  it('does not duplicate managed Worlds or revive failed or disconnected destinations via their setups', async () => {
    const owner = await createUser()
    const { scene } = await createScene(owner, 'Managed World')
    const link = { world: 'managed.dcl.eth', virviSceneId: scene.id, hostUserId: owner.id, title: scene.name, entityId: 'managed-entity' }
    await linkWorldLocation(link)
    const [dest] = await db.insert(dclWorldDestinations).values({
      sceneId: scene.id, ownerUserId: owner.id, ownerWallet: randomWallet(), kind: 'world',
      worldName: link.world, base: '0,0', parcels: ['0,0'], mode: 'virvi', status: 'ok',
    }).returning()
    expect(await livePlacesForScene(scene.id)).toHaveLength(1)
    await db.update(dclWorldDestinations).set({ status: 'unreachable' }).where(eq(dclWorldDestinations.id, dest.id))
    expect(await livePlacesForScene(scene.id)).toEqual([])
    await db.insert(sceneDeployments).values({
      sceneId: scene.id, platform: 'decentraland', status: 'deployed', deploymentType: 'world',
      target: { world: link.world }, catalystEntityId: link.entityId, destinationId: dest.id,
    })
    await db.delete(dclWorldDestinations).where(eq(dclWorldDestinations.id, dest.id))
    expect(await livePlacesForScene(scene.id)).toEqual([])
  })

  it('refuses to list a venue with no live places (both on create and on update), while allowing unlisted creation', async () => {
    const owner = await createUser()
    const { scene } = await createScene(owner, 'Draft Room')

    // Refuses isListed: true on create when there are no live places
    const badCreate = await app.inject({
      method: 'POST',
      url: '/api/venues',
      headers: as(owner),
      payload: { sceneId: scene.id, name: 'Draft Room', slug: 'draft-room', isListed: true },
    })
    expect(badCreate.statusCode).toBe(400)
    expect(badCreate.json().error).toMatch(/not live anywhere/i)

    // Unlisted creation succeeds
    const okCreate = await app.inject({
      method: 'POST',
      url: '/api/venues',
      headers: as(owner),
      payload: { sceneId: scene.id, name: 'Draft Room', slug: 'draft-room', isListed: false },
    })
    expect(okCreate.statusCode).toBe(201)
    const venueId = okCreate.json().venue.id

    // Refuses PATCH isListed: true while still having 0 live places
    const badPatch = await app.inject({
      method: 'PATCH',
      url: `/api/venues/${venueId}`,
      headers: as(owner),
      payload: { isListed: true },
    })
    expect(badPatch.statusCode).toBe(400)

    // Once a published AR space exists, listing succeeds
    await db.insert(arSpaces).values({ sceneId: scene.id, name: 'Gallery', place: 'Studio 4', published: true })
    const okPatch = await app.inject({
      method: 'PATCH',
      url: `/api/venues/${venueId}`,
      headers: as(owner),
      payload: { isListed: true },
    })
    expect(okPatch.statusCode).toBe(200)
    expect(okPatch.json().venue.isListed).toBe(true)
  })

  it('restricts the Venue tab endpoint and venue mutations strictly to scene owners and site admins', async () => {
    const owner = await createUser()
    const admin = await createUser({ role: 'admin' })
    const editor = await createUser()
    const cohost = await createUser()
    const stranger = await createUser()
    const { scene, preset } = await createScene(owner, 'Owner Only Club')
    const screen = await createElement(preset.id, { type: 'video', name: 'Stage Screen' })
    await createElement(preset.id, { type: 'model', name: 'Static Wall' })

    await db.insert(sceneCollaborators).values({ sceneId: scene.id, userId: editor.id, role: 'editor' })
    await db.insert(sceneRoles).values({
      sceneId: scene.id,
      userId: cohost.id,
      walletAddress: randomWallet(),
      role: 'cohost',
      grantedBy: owner.id,
    })

    // GET /api/scenes/:sceneId reports canManageVenue accurately
    const ownerScene = await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}`, headers: as(owner) })
    expect(ownerScene.json().scene.canManageVenue).toBe(true)
    const editorScene = await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}`, headers: as(editor) })
    expect(editorScene.json().scene.canManageVenue).toBe(false)
    const cohostScene = await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}`, headers: as(cohost) })
    expect(cohostScene.json().scene.canManageVenue).toBe(false)

    // GET /api/scenes/:sceneId/venue: owner & admin allowed; editor, cohost, stranger refused with 403
    const ownerGet = await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}/venue`, headers: as(owner) })
    expect(ownerGet.statusCode).toBe(200)
    expect(ownerGet.json().venue).toBeNull()
    expect(ownerGet.json().defaultPreset).toMatchObject({ id: preset.id })
    expect(ownerGet.json().rentableCandidates).toEqual([{ id: screen.id, name: 'Stage Screen', type: 'video' }])

    expect((await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}/venue`, headers: as(admin) })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}/venue`, headers: as(editor) })).statusCode).toBe(403)
    expect((await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}/venue`, headers: as(cohost) })).statusCode).toBe(403)
    expect((await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}/venue`, headers: as(stranger) })).statusCode).toBe(403)

    // Co-host and editor cannot create a venue
    for (const user of [editor, cohost, stranger]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/venues',
        headers: as(user),
        payload: { sceneId: scene.id, name: 'Hijack', slug: 'hijack' },
      })
      expect(res.statusCode).toBe(403)
    }

    // Owner creates venue; co-host cannot PATCH it
    const created = await app.inject({
      method: 'POST',
      url: '/api/venues',
      headers: as(owner),
      payload: { sceneId: scene.id, name: 'Owner Club', slug: 'owner-club', rentableElementIds: [screen.id] },
    })
    expect(created.statusCode).toBe(201)
    const venueId = created.json().venue.id

    expect(
      (await app.inject({ method: 'PATCH', url: `/api/venues/${venueId}`, headers: as(cohost), payload: { name: 'Stolen' } })).statusCode,
    ).toBe(403)
    expect(
      (await app.inject({ method: 'PATCH', url: `/api/venues/${venueId}`, headers: as(editor), payload: { name: 'Stolen' } })).statusCode,
    ).toBe(403)
  })

  it('blocks deleting the venue default preset and blocks removing or deleting rentable items while a booking depends on them', async () => {
    const admin = await createUser({ role: 'admin' })
    const { scene, preset } = await createScene(admin, 'Safety Hall')
    const screenA = await createElement(preset.id, { type: 'video', name: 'Main Screen' })
    const posterB = await createElement(preset.id, { type: 'image', name: 'Lobby Poster' })

    const created = await app.inject({
      method: 'POST',
      url: '/api/venues',
      headers: as(admin),
      payload: {
        sceneId: scene.id,
        name: 'Safety Hall',
        slug: 'safety-hall',
        rentableElementIds: [screenA.id],
      },
    })
    expect(created.statusCode).toBe(201)
    const venueId = created.json().venue.id

    // 1. Default preset safety check: even after switching active preset to a second preset, deleting default preset is blocked
    const [secondPreset] = await db.insert(scenePresets).values({ sceneId: scene.id, name: 'Alternate' }).returning()
    await db.update(scenes).set({ activePresetId: secondPreset.id }).where(eq(scenes.id, scene.id))

    const delPreset = await app.inject({
      method: 'DELETE',
      url: `/api/presets/${preset.id}`,
      headers: as(admin),
    })
    expect(delPreset.statusCode).toBe(409)
    expect(delPreset.json().error).toBe('preset_venue_default')

    // 2. Book the venue -> removing screenA from rentableElementIds OR deleting screenA is blocked with 409
    const startsAt = new Date(Date.now() + 12 * H).toISOString()
    const endsAt = new Date(Date.now() + 14 * H).toISOString()
    const booked = await app.inject({
      method: 'POST',
      url: `/api/venues/${venueId}/bookings`,
      headers: as(admin),
      payload: { renterWallet: randomWallet(), title: 'Keynote', startsAt, endsAt },
    })
    expect(booked.statusCode).toBe(201)
    const bookingId = booked.json().booking.id

    // Adding posterB is allowed
    const addOk = await app.inject({
      method: 'PATCH',
      url: `/api/venues/${venueId}`,
      headers: as(admin),
      payload: { rentableElementIds: [screenA.id, posterB.id] },
    })
    expect(addOk.statusCode).toBe(200)

    // Removing screenA while Keynote booking is active/upcoming is blocked
    const removeBlocked = await app.inject({
      method: 'PATCH',
      url: `/api/venues/${venueId}`,
      headers: as(admin),
      payload: { rentableElementIds: [posterB.id] },
    })
    expect(removeBlocked.statusCode).toBe(409)
    expect(removeBlocked.json().error).toMatch(/booking depends on them/i)

    // Deleting screenA via /api/elements/:id is also blocked while booking exists
    const delElBlocked = await app.inject({
      method: 'DELETE',
      url: `/api/elements/${screenA.id}`,
      headers: as(admin),
    })
    expect(delElBlocked.statusCode).toBe(409)
    expect(delElBlocked.json().error).toBe('element_in_use_by_booking')

    // Cancel booking -> now deleting screenA succeeds and prunes it from venues.rentableElementIds
    const canceled = await app.inject({
      method: 'POST',
      url: `/api/venues/bookings/${bookingId}/cancel`,
      headers: as(admin),
    })
    expect(canceled.statusCode).toBe(200)

    const delElOk = await app.inject({
      method: 'DELETE',
      url: `/api/elements/${screenA.id}`,
      headers: as(admin),
    })
    expect(delElOk.statusCode).toBe(204)

    const [afterVenue] = await db.select().from(venues).where(eq(venues.id, venueId))
    expect(afterVenue.rentableElementIds).toEqual([posterB.id])
  })
})
