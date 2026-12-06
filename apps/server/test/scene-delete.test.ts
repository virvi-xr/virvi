import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { eq, inArray } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import {
  arSpaces, eventSceneLinks, events, hyperfyWorlds, organizations, orgMembers, sceneCollaborators, sceneElementInstances, sceneElements,
  apiKeys, eventGiveawayLinks, giveaways, mediaAssets, sceneLibrary, sceneRemovals, users, scenePresets, sceneRoles, scenes, streamingServers,
} from '../src/db/schema.js'
import type { HostingDeps } from '../src/hyperfy/hosting.js'
import { hardDeleteScene, purgeDeletedScenes, PURGE_AFTER_DAYS, restoreScene } from '../src/scenes/deleted.js'
import { hashWorldKey } from '../src/hyperfy/worlds.js'
import { resetDb } from './helpers/db.js'
import { createElement, createInstance, createScene, createUser, randomWallet, testApp, tokenFor, type TestUser } from './helpers/factories.js'

// Fly, the worlds database and the bucket are faked: nothing here reaches Fly.
const fake = vi.hoisted(() => ({ deps: {} as Partial<HostingDeps>, destroyed: [] as string[], fail: false }))
vi.mock('../src/hyperfy/hosting.js', async (orig) => {
  const m = await orig<typeof import('../src/hyperfy/hosting.js')>()
  return {
    ...m,
    destroyHostedWorld: (id: string) => m.destroyHostedWorld(id, fake.deps),
    destroyHostedWorldsFor: (scope: Parameters<typeof m.destroyHostedWorldsFor>[0]) => m.destroyHostedWorldsFor(scope, fake.deps),
  }
})

function installFakes() {
  fake.destroyed = []
  fake.deps = {
    fly: {
      async deleteApp(name: string) {
        if (fake.fail) throw new Error('fly down')
        fake.destroyed.push(`deleteApp ${name}`)
      },
    } as unknown as HostingDeps['fly'],
    async dropWorldDatabase(slug: string) { fake.destroyed.push(`dropWorldDatabase ${slug}`) },
    async deleteWorldFiles(slug: string) { fake.destroyed.push(`deleteWorldFiles ${slug}`); return 0 },
    log: { info() {}, warn() {}, error() {} },
  }
}

const DAY = 24 * 3600_000

describe('deleting a scene (LIV-83)', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let owner: TestUser
  beforeEach(async () => {
    await resetDb()
    fake.fail = false
    installFakes()
    app = await testApp()
    owner = await createUser({ name: 'Owner' })
  })
  afterEach(() => app.close())

  const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })
  const call = (u: TestUser, method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url, headers: as(u), ...(payload !== undefined ? { payload: payload as object } : {}) })
  const sceneRow = async (id: string) => (await db.select().from(scenes).where(eq(scenes.id, id)))[0]

  async function richScene() {
    const { scene, preset } = await createScene(owner, 'Gallery')
    const element = await createElement(preset.id, { type: 'image', name: 'Poster', properties: { src: 'https://cdn.example/p.png' } })
    const instance = await createInstance(element.id)
    const editor = await createUser()
    await db.insert(sceneCollaborators).values({ sceneId: scene.id, userId: editor.id, role: 'editor' })
    const [event] = await db.insert(events).values({ ownerId: owner.id, name: 'Opening', startTime: new Date(Date.now() + 2 * DAY), endTime: new Date(Date.now() + 2 * DAY + 3600_000) }).returning()
    await db.insert(eventSceneLinks).values({ eventId: event.id, sceneId: scene.id })
    const [space] = await db.insert(arSpaces).values({ sceneId: scene.id, name: 'Lobby', published: true }).returning()
    return { scene, preset, element, instance, editor, event, space }
  }

  it('hides the scene from the list, its routes, the Hyperfy feed and AR feeds; the dialog lists upcoming events', async () => {
    const s = await richScene()
    const plan = await call(owner, 'GET', `/api/scenes/${s.scene.id}/delete-plan`)
    expect(plan.statusCode, plan.body).toBe(200)
    expect(plan.json().upcomingEvents).toEqual([expect.objectContaining({ name: 'Opening', kind: 'event' })])

    const key = 'virviw_feedkey_0123456789'
    await db.insert(hyperfyWorlds).values({ sceneId: s.scene.id, ownerId: owner.id, name: 'Mine', keyHash: hashWorldKey(key), keyPrefix: key.slice(0, 12) })
    const feed = () => app.inject({ method: 'GET', url: '/api/hyperfy/feed', headers: { authorization: `Bearer ${key}` } })
    expect((await feed()).statusCode).toBe(200)

    const del = await call(owner, 'DELETE', `/api/scenes/${s.scene.id}`)
    expect(del.statusCode, del.body).toBe(200)
    expect(del.json().scene).toMatchObject({ id: s.scene.id, name: 'Gallery' })
    expect(new Date(del.json().scene.purgeAt).getTime() - new Date(del.json().scene.deletedAt).getTime()).toBe(PURGE_AFTER_DAYS * DAY)

    expect((await call(owner, 'GET', '/api/scenes')).json().scenes).toEqual([])
    expect((await call(s.editor, 'GET', '/api/scenes')).json().scenes).toEqual([])
    for (const [method, url, body] of [
      ['GET', `/api/scenes/${s.scene.id}`],
      ['PUT', `/api/scenes/${s.scene.id}`, { name: 'x' }],
      ['GET', `/api/scenes/${s.scene.id}/collaborators`],
      ['GET', `/api/scenes/${s.scene.id}/delete-plan`],
      ['DELETE', `/api/scenes/${s.scene.id}`],
      ['PUT', `/api/elements/${s.element.id}`, { name: 'x' }],
      ['PUT', `/api/instances/${s.instance.id}`, { position: { x: 0, y: 0, z: 0 } }],
      ['POST', `/api/presets/${s.preset.id}/elements`, { type: 'image', name: 'x' }],
    ] as const) {
      const res = await call(owner, method, url, body)
      expect(res.statusCode, `${method} ${url}`).toBe(404)
      expect(res.json()).toEqual({ error: 'Scene not found' })
    }
    // Signed out, a route still answers 401: no hint the id is a deleted scene
    expect((await app.inject({ method: 'GET', url: `/api/scenes/${s.scene.id}` })).statusCode).toBe(401)
    expect((await feed()).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: `/api/ar/spaces/${s.space.id}/feed` })).statusCode).toBe(404)
    // A platform admin gets nothing either
    const admin = await createUser({ role: 'admin' })
    expect((await call(admin, 'GET', `/api/scenes/${s.scene.id}`)).statusCode).toBe(404)
  })

  it('restore brings back every child row; a taken name gets " (restored)"', async () => {
    const s = await richScene()
    const count = async () => ({
      presets: (await db.select().from(scenePresets).where(eq(scenePresets.sceneId, s.scene.id))).length,
      elements: (await db.select().from(sceneElements).where(eq(sceneElements.presetId, s.preset.id))).length,
      instances: (await db.select().from(sceneElementInstances).where(eq(sceneElementInstances.elementId, s.element.id))).length,
      collaborators: (await db.select().from(sceneCollaborators).where(eq(sceneCollaborators.sceneId, s.scene.id))).length,
      events: (await db.select().from(eventSceneLinks).where(eq(eventSceneLinks.sceneId, s.scene.id))).length,
      spaces: (await db.select().from(arSpaces).where(eq(arSpaces.sceneId, s.scene.id))).length,
    })
    const before = await count()
    expect((await call(owner, 'DELETE', `/api/scenes/${s.scene.id}`)).statusCode).toBe(200)
    await createScene(owner, 'Gallery') // the name is taken meanwhile

    const listed = (await call(owner, 'GET', '/api/scenes/deleted')).json().scenes
    expect(listed).toEqual([expect.objectContaining({ id: s.scene.id, name: 'Gallery', removals: [] })])
    expect(new Date(listed[0].purgeAt).getTime()).toBeGreaterThan(Date.now() + 29 * DAY)

    const res = await call(owner, 'POST', `/api/scenes/${s.scene.id}/restore`)
    expect(res.statusCode, res.body).toBe(200)
    expect(res.json().scene).toMatchObject({ id: s.scene.id, name: 'Gallery (restored)', deletedAt: null })
    expect(await count()).toEqual(before)
    expect((await call(owner, 'GET', `/api/scenes/${s.scene.id}`)).statusCode).toBe(200)
    expect((await call(owner, 'GET', '/api/scenes/deleted')).json().scenes).toEqual([])
    // Restoring twice: it isn't deleted any more
    expect((await call(owner, 'POST', `/api/scenes/${s.scene.id}/restore`)).statusCode).toBe(409)
  })

  it('co-hosts, editors and strangers get 403 deleting a live scene and 404 restoring a deleted one', async () => {
    const s = await richScene()
    const cohost = await createUser({ wallet: randomWallet() })
    await db.insert(sceneRoles).values({ sceneId: s.scene.id, walletAddress: cohost.wallet!, role: 'cohost', grantedByUserId: owner.id })
    const stranger = await createUser()
    for (const u of [cohost, s.editor]) {
      expect((await call(u, 'DELETE', `/api/scenes/${s.scene.id}`)).statusCode).toBe(403)
      expect((await call(u, 'GET', `/api/scenes/${s.scene.id}/delete-plan`)).statusCode).toBe(403)
    }
    // Someone with no access at all can't tell the scene exists
    expect((await call(stranger, 'DELETE', `/api/scenes/${s.scene.id}`)).statusCode).toBe(404)
    expect((await call(stranger, 'GET', `/api/scenes/${s.scene.id}/delete-plan`)).statusCode).toBe(404)
    expect((await call(stranger, 'POST', `/api/scenes/${s.scene.id}/restore`)).statusCode).toBe(404)
    expect((await call(owner, 'DELETE', `/api/scenes/${s.scene.id}`)).statusCode).toBe(200)
    for (const u of [cohost, s.editor, stranger]) {
      expect((await call(u, 'POST', `/api/scenes/${s.scene.id}/restore`)).statusCode).toBe(404)
      expect((await call(u, 'POST', `/api/scenes/${s.scene.id}/purge`, { name: 'Gallery' })).statusCode).toBe(404)
      expect((await call(u, 'GET', '/api/scenes/deleted')).json().scenes).toEqual([])
    }
    expect((await sceneRow(s.scene.id)).deletedAt).not.toBeNull()
  })

  it("an org admin can delete and restore an org scene, but not another member's personal scene", async () => {
    const admin = await createUser({ name: 'Admin' })
    const member = await createUser()
    const [org] = await db.insert(organizations).values({ name: 'Org', slug: `org-${Date.now()}`, billingOwnerId: owner.id }).returning()
    await db.insert(orgMembers).values([
      { orgId: org.id, userId: owner.id, role: 'owner' }, { orgId: org.id, userId: admin.id, role: 'admin' }, { orgId: org.id, userId: member.id, role: 'member' },
    ])
    const orgScene = (await createScene(owner, 'Org scene')).scene
    await db.update(scenes).set({ orgId: org.id }).where(eq(scenes.id, orgScene.id))
    const personal = (await createScene(owner, 'Personal')).scene

    // Neither has any access to these scenes: 404, as for a scene that doesn't exist
    expect((await call(member, 'DELETE', `/api/scenes/${orgScene.id}`)).statusCode).toBe(404)
    expect((await call(admin, 'DELETE', `/api/scenes/${personal.id}`)).statusCode).toBe(404)
    expect((await call(admin, 'DELETE', `/api/scenes/${orgScene.id}`)).statusCode).toBe(200)
    expect((await sceneRow(orgScene.id)).deletedBy).toBe(admin.id)
    expect((await call(admin, 'GET', '/api/scenes/deleted')).json().scenes.map((s: { id: string }) => s.id)).toEqual([orgScene.id])
    const restored = await call(admin, 'POST', `/api/scenes/${orgScene.id}/restore`)
    expect(restored.statusCode, restored.body).toBe(200)
    // Still the owner's org scene
    expect(await sceneRow(orgScene.id)).toMatchObject({ ownerId: owner.id, orgId: org.id, deletedAt: null })
  })

  it("deleting an organization soft-deletes its scenes; its admins then can restore one, which becomes the restorer's own", async () => {
    const platformAdmin = await createUser({ role: 'admin' })
    const orgAdmin = await createUser({ name: 'Org admin' })
    const member = await createUser()
    const [org] = await db.insert(organizations).values({ name: 'Org', slug: `org-${Date.now()}`, billingOwnerId: owner.id }).returning()
    await db.insert(orgMembers).values([
      { orgId: org.id, userId: owner.id, role: 'owner' }, { orgId: org.id, userId: orgAdmin.id, role: 'admin' }, { orgId: org.id, userId: member.id, role: 'member' },
    ])
    const { scene } = await createScene(owner, 'Org scene')
    await db.update(scenes).set({ orgId: org.id }).where(eq(scenes.id, scene.id))
    const [world] = await db.insert(hyperfyWorlds).values({
      sceneId: scene.id, ownerId: owner.id, name: 'Hosted', kind: 'hosted', keyHash: 'org-hash', keyPrefix: 'virviw_org', slug: 'org-world', flyApp: 'vlm-w-org-world', status: 'running',
    }).returning()
    // What the org owns for the scene: an event linked to it, media in its library, its streaming server
    const [event] = await db.insert(events).values({ ownerId: owner.id, orgId: org.id, name: 'Org night' }).returning()
    await db.insert(eventSceneLinks).values({ eventId: event.id, sceneId: scene.id })
    const [media] = await db.insert(mediaAssets).values({ ownerId: owner.id, orgId: org.id, filename: 'logo.png', contentType: 'image/png', sizeBytes: 1, storageKey: 'media/o/logo.png', publicUrl: 'https://cdn.example/logo.png' }).returning()
    await db.insert(sceneLibrary).values({ sceneId: scene.id, mediaAssetId: media.id, addedBy: owner.id })
    const [stream] = await db.insert(streamingServers).values({ ownerId: owner.id, orgId: org.id, name: 'Org stage', sceneId: scene.id }).returning()
    // An org event linked to no scene isn't the restorer's
    const [other] = await db.insert(events).values({ ownerId: owner.id, orgId: org.id, name: 'Unlinked' }).returning()

    expect((await call(platformAdmin, 'DELETE', `/api/admin/orgs/${org.id}`)).statusCode).toBe(204)
    // The org is kept, hidden: nothing of its cascades away
    const [orgRow] = await db.select().from(organizations).where(eq(organizations.id, org.id))
    expect(orgRow.deletedAt).not.toBeNull()
    expect((await call(orgAdmin, 'GET', '/api/orgs')).json().organizations).toEqual([])
    expect((await call(platformAdmin, 'GET', '/api/admin/orgs')).json().organizations).toEqual([])
    expect((await call(platformAdmin, 'DELETE', `/api/admin/orgs/${org.id}`)).statusCode).toBe(404)
    const row = await sceneRow(scene.id)
    expect(row).toMatchObject({ orgId: null, deletedOrgId: org.id })
    expect(row.deletedAt).not.toBeNull()
    expect([...row.restorerIds!].sort()).toEqual([owner.id, orgAdmin.id].sort())
    // The hosted world stays up until the purge
    expect(fake.destroyed).toEqual([])
    expect((await db.select().from(hyperfyWorlds).where(eq(hyperfyWorlds.id, world.id)))).toHaveLength(1)

    expect((await call(member, 'POST', `/api/scenes/${scene.id}/restore`)).statusCode).toBe(404)
    expect((await call(orgAdmin, 'GET', '/api/scenes/deleted')).json().scenes).toEqual([expect.objectContaining({ id: scene.id, orgDeleted: true })])
    const res = await call(orgAdmin, 'POST', `/api/scenes/${scene.id}/restore`)
    expect(res.statusCode, res.body).toBe(200)
    expect(await sceneRow(scene.id)).toMatchObject({ ownerId: orgAdmin.id, orgId: null, deletedAt: null, restorerIds: null, deletedOrgId: null })
    expect((await call(orgAdmin, 'GET', '/api/scenes')).json().scenes.map((s: { id: string }) => s.id)).toEqual([scene.id])
    // What the org owned for the scene came with it
    expect((await db.select().from(events).where(eq(events.id, event.id)))[0]).toMatchObject({ ownerId: orgAdmin.id, orgId: null })
    expect(await db.select().from(eventSceneLinks).where(eq(eventSceneLinks.sceneId, scene.id))).toHaveLength(1)
    expect((await db.select().from(mediaAssets).where(eq(mediaAssets.id, media.id)))[0]).toMatchObject({ ownerId: orgAdmin.id, orgId: null })
    expect(await db.select().from(sceneLibrary).where(eq(sceneLibrary.sceneId, scene.id))).toHaveLength(1)
    expect((await db.select().from(streamingServers).where(eq(streamingServers.id, stream.id)))[0]).toMatchObject({ ownerId: orgAdmin.id, orgId: null, sceneId: scene.id })
    expect((await db.select().from(hyperfyWorlds).where(eq(hyperfyWorlds.id, world.id)))[0].ownerId).toBe(orgAdmin.id)
    expect((await db.select().from(events).where(eq(events.id, other.id)))[0].orgId).toBe(org.id)
    // No scene left deleted for the org: the purge removes it, with what's left of its own
    await purgeDeletedScenes(new Date())
    expect(await db.select().from(organizations).where(eq(organizations.id, org.id))).toEqual([])
    expect(await db.select().from(events).where(eq(events.id, other.id))).toEqual([])
    expect((await db.select().from(events).where(eq(events.id, event.id)))).toHaveLength(1)
  })

  it('the purge hard-deletes scenes past 30 days and destroys a hosted world left running; younger ones stay', async () => {
    const old = (await createScene(owner, 'Old')).scene
    const young = (await createScene(owner, 'Young')).scene
    await db.insert(hyperfyWorlds).values({
      sceneId: old.id, ownerId: owner.id, name: 'Hosted', kind: 'hosted', keyHash: 'old-hash', keyPrefix: 'virviw_old', slug: 'old-world', flyApp: 'vlm-w-old-world', status: 'running',
    })
    await db.update(scenes).set({ deletedAt: new Date(Date.now() - 31 * DAY) }).where(eq(scenes.id, old.id))
    await db.update(scenes).set({ deletedAt: new Date(Date.now() - 29 * DAY) }).where(eq(scenes.id, young.id))

    fake.fail = true
    expect(await purgeDeletedScenes(new Date())).toEqual({ purged: 0, failed: 1 })
    expect(await sceneRow(old.id)).toBeDefined()
    fake.fail = false
    expect(await purgeDeletedScenes(new Date())).toEqual({ purged: 1, failed: 0 })
    expect(fake.destroyed).toEqual(['deleteApp vlm-w-old-world', 'dropWorldDatabase old-world', 'deleteWorldFiles old-world'])
    expect(await sceneRow(old.id)).toBeUndefined()
    expect(await sceneRow(young.id)).toBeDefined()
  })

  it('"Delete forever now" needs the scene\'s name, then removes it for good', async () => {
    const { scene } = await createScene(owner, 'Gone')
    expect((await call(owner, 'POST', `/api/scenes/${scene.id}/purge`, { name: 'Gone' })).statusCode).toBe(409) // not deleted yet
    expect((await call(owner, 'DELETE', `/api/scenes/${scene.id}`)).statusCode).toBe(200)
    expect((await call(owner, 'POST', `/api/scenes/${scene.id}/purge`, { name: 'gone' })).statusCode).toBe(400)
    expect((await call(owner, 'POST', `/api/scenes/${scene.id}/purge`, { name: 'Gone' })).statusCode).toBe(204)
    expect(await sceneRow(scene.id)).toBeUndefined()
  })

  it('a purge never takes a scene restored meanwhile, and a restore waits out a purge under way', async () => {
    const { scene } = await createScene(owner, 'Race')
    await db.insert(hyperfyWorlds).values({
      sceneId: scene.id, ownerId: owner.id, name: 'Hosted', kind: 'hosted', keyHash: 'race-hash', keyPrefix: 'virviw_race', slug: 'race-world', flyApp: 'vlm-w-race-world', status: 'running',
    })
    const longAgo = new Date(Date.now() - 31 * DAY)
    await db.update(scenes).set({ deletedAt: longAgo }).where(eq(scenes.id, scene.id))
    // The sweep picked it, then the owner restored it before the sweep reached it
    await restoreScene(scene.id, owner.id)
    expect(await hardDeleteScene(scene.id, { cutoff: new Date(Date.now() - 30 * DAY) })).toBe(false)
    expect(fake.destroyed).toEqual([])
    expect((await sceneRow(scene.id)).deletedAt).toBeNull()

    // Deleted again just now: the sweep's cutoff doesn't reach it
    await db.update(scenes).set({ deletedAt: new Date() }).where(eq(scenes.id, scene.id))
    expect(await hardDeleteScene(scene.id, { cutoff: new Date(Date.now() - 30 * DAY) })).toBe(false)

    // A restore pressed while the purge destroys the hosted world is refused, and the purge finishes
    let during: number | undefined
    const deleteApp = fake.deps.fly!.deleteApp
    fake.deps.fly = { ...fake.deps.fly!, deleteApp: async (name: string) => {
      during = (await call(owner, 'POST', `/api/scenes/${scene.id}/restore`)).statusCode
      await deleteApp(name)
    } } as HostingDeps['fly']
    const purge = await call(owner, 'POST', `/api/scenes/${scene.id}/purge`, { name: 'Race' })
    expect(purge.statusCode).toBe(204)
    expect(during).toBe(409)
    expect(await sceneRow(scene.id)).toBeUndefined()
  })

  it('restoring clears the removals of that delete, so a later delete starts afresh', async () => {
    const { scene } = await createScene(owner, 'Again')
    expect((await call(owner, 'DELETE', `/api/scenes/${scene.id}`)).statusCode).toBe(200)
    await db.insert(sceneRemovals).values({ sceneId: scene.id, kind: 'dcl_world', targetId: scene.id, label: 'Remove the scene from x.dcl.eth', status: 'failed' })
    expect((await call(owner, 'POST', `/api/scenes/${scene.id}/restore`)).statusCode).toBe(200)
    expect(await db.select().from(sceneRemovals)).toEqual([])
  })

  it("an org's owners and admins see its scenes in their list, marked, with Delete; members don't", async () => {
    const admin = await createUser()
    const member = await createUser()
    const [org] = await db.insert(organizations).values({ name: 'Studio Co', slug: `org-${Date.now()}`, billingOwnerId: owner.id }).returning()
    await db.insert(orgMembers).values([{ orgId: org.id, userId: owner.id, role: 'owner' }, { orgId: org.id, userId: admin.id, role: 'admin' }, { orgId: org.id, userId: member.id, role: 'member' }])
    const { scene } = await createScene(owner, 'Org scene')
    await db.update(scenes).set({ orgId: org.id }).where(eq(scenes.id, scene.id))
    expect((await call(admin, 'GET', '/api/scenes')).json().scenes).toEqual([expect.objectContaining({ id: scene.id, relationship: 'org_admin', canDelete: true, orgName: 'Studio Co' })])
    expect((await call(member, 'GET', '/api/scenes')).json().scenes).toEqual([])
    expect((await call(owner, 'GET', '/api/scenes')).json().scenes).toEqual([expect.objectContaining({ id: scene.id, relationship: 'owner', canDelete: true })])
    // Listing isn't access: the admin can't open it
    expect((await call(admin, 'GET', `/api/scenes/${scene.id}`)).statusCode).toBe(403)
    expect((await call(owner, 'GET', `/api/scenes/${scene.id}`)).json().scene.canDelete).toBe(true)
  })
  it("a restore takes only what the scene alone used; what scenes shared stays the org's until its purge hands it to who still uses it", async () => {
    const platformAdmin = await createUser({ role: 'admin' })
    const orgAdmin = await createUser()
    const [org] = await db.insert(organizations).values({ name: 'Shared Co', slug: `org-${Date.now()}`, billingOwnerId: owner.id }).returning()
    await db.insert(orgMembers).values([{ orgId: org.id, userId: owner.id, role: 'owner' }, { orgId: org.id, userId: orgAdmin.id, role: 'admin' }])
    await db.update(users).set({ activeOrgId: org.id }).where(eq(users.id, orgAdmin.id))
    const a = (await createScene(owner, 'A')).scene
    const b = (await createScene(owner, 'B')).scene
    await db.update(scenes).set({ orgId: org.id }).where(inArray(scenes.id, [a.id, b.id]))
    const [shared] = await db.insert(events).values({ ownerId: owner.id, orgId: org.id, name: 'Both' }).returning()
    const [onlyA] = await db.insert(events).values({ ownerId: owner.id, orgId: org.id, name: 'Only A' }).returning()
    await db.insert(eventSceneLinks).values([{ eventId: shared.id, sceneId: a.id }, { eventId: shared.id, sceneId: b.id }, { eventId: onlyA.id, sceneId: a.id }])
    const [prize] = await db.insert(giveaways).values({ ownerId: owner.id, orgId: org.id, name: 'Prize' }).returning()
    await db.insert(eventGiveawayLinks).values([{ eventId: shared.id, giveawayId: prize.id }, { eventId: onlyA.id, giveawayId: prize.id }])
    const [media] = await db.insert(mediaAssets).values({ ownerId: owner.id, orgId: org.id, filename: 'm.png', contentType: 'image/png', sizeBytes: 1, storageKey: 'media/o/m.png', publicUrl: 'https://cdn.example/m.png' }).returning()
    await db.insert(sceneLibrary).values([{ sceneId: a.id, mediaAssetId: media.id }, { sceneId: b.id, mediaAssetId: media.id }])

    expect((await call(platformAdmin, 'DELETE', `/api/admin/orgs/${org.id}`)).statusCode).toBe(204)
    expect((await db.select().from(users).where(eq(users.id, orgAdmin.id)))[0].activeOrgId).toBeNull()
    expect((await call(orgAdmin, 'POST', `/api/scenes/${a.id}/restore`)).statusCode).toBe(200)
    const ev = async (id: string) => (await db.select().from(events).where(eq(events.id, id)))[0]
    expect(await ev(onlyA.id)).toMatchObject({ ownerId: orgAdmin.id, orgId: null })
    expect(await ev(shared.id)).toMatchObject({ orgId: org.id })
    expect((await db.select().from(giveaways).where(eq(giveaways.id, prize.id)))[0].orgId).toBe(org.id)
    expect((await db.select().from(mediaAssets).where(eq(mediaAssets.id, media.id)))[0].orgId).toBe(org.id)

    // B goes for good; then the org does, and what A still uses stays instead of going away with it
    await db.update(scenes).set({ deletedAt: new Date(Date.now() - 31 * DAY) }).where(eq(scenes.id, b.id))
    await purgeDeletedScenes(new Date())
    expect(await db.select().from(organizations).where(eq(organizations.id, org.id))).toEqual([])
    // ... to the org member who made them (not to whoever owns the scene using them)
    expect(await ev(shared.id)).toMatchObject({ ownerId: owner.id, orgId: null })
    expect((await db.select().from(giveaways).where(eq(giveaways.id, prize.id)))[0]).toMatchObject({ orgId: null, ownerId: owner.id })
    expect((await db.select().from(mediaAssets).where(eq(mediaAssets.id, media.id)))[0]).toMatchObject({ ownerId: owner.id, orgId: null })
    expect(await db.select().from(sceneLibrary).where(eq(sceneLibrary.sceneId, a.id))).toHaveLength(1)
  })

  it("a new API key doesn't take a deleted organization from the session", async () => {
    const [org] = await db.insert(organizations).values({ name: 'Gone Co', slug: `org-${Date.now()}`, billingOwnerId: owner.id, deletedAt: new Date() }).returning()
    const res = await app.inject({ method: 'POST', url: '/api/keys', headers: { authorization: `Bearer ${tokenFor(owner, { orgId: org.id })}` }, payload: { name: 'k' } })
    expect(res.statusCode, res.body).toBe(201)
    expect((await db.select().from(apiKeys).where(eq(apiKeys.id, res.json().id)))[0].orgId).toBeNull()
  })

  it('a purge claim left by a crash stops blocking a restore once it is stale; a running removal does block it', async () => {
    const { scene } = await createScene(owner, 'Stale')
    await db.update(scenes).set({ deletedAt: new Date(), purgingAt: new Date() }).where(eq(scenes.id, scene.id))
    expect((await call(owner, 'POST', `/api/scenes/${scene.id}/restore`)).json().error).toBe('purging')
    await db.update(scenes).set({ purgingAt: new Date(Date.now() - 31 * 60_000) }).where(eq(scenes.id, scene.id))
    const [removal] = await db.insert(sceneRemovals).values({ sceneId: scene.id, kind: 'hosted_world', targetId: scene.id, label: 'Shut down x', status: 'pending' }).returning()
    const blocked = await call(owner, 'POST', `/api/scenes/${scene.id}/restore`)
    expect(blocked.statusCode).toBe(409)
    expect(blocked.json().error).toBe('removal_running')
    // An interrupted one (stale) no longer blocks
    await db.update(sceneRemovals).set({ updatedAt: new Date(Date.now() - 6 * 60_000) }).where(eq(sceneRemovals.id, removal.id))
    const ok = await call(owner, 'POST', `/api/scenes/${scene.id}/restore`)
    expect(ok.statusCode, ok.body).toBe(200)
    expect(await sceneRow(scene.id)).toMatchObject({ deletedAt: null, purgingAt: null })
  })
  it("at the org's purge, its event and media in an outsider's scene go back to the member who made them, never to the outsider", async () => {
    const platformAdmin = await createUser({ role: 'admin' })
    const outsider = await createUser()
    const [org] = await db.insert(organizations).values({ name: 'Lend Co', slug: `org-${Date.now()}`, billingOwnerId: owner.id }).returning()
    await db.insert(orgMembers).values({ orgId: org.id, userId: owner.id, role: 'owner' })
    const theirs = (await createScene(outsider, 'Outsider scene')).scene
    const [event] = await db.insert(events).values({ ownerId: owner.id, orgId: org.id, name: 'Org night' }).returning()
    await db.insert(eventSceneLinks).values({ eventId: event.id, sceneId: theirs.id })
    const [media] = await db.insert(mediaAssets).values({ ownerId: owner.id, orgId: org.id, filename: 'o.png', contentType: 'image/png', sizeBytes: 1, storageKey: 'media/o/o.png', publicUrl: 'https://cdn.example/o.png' }).returning()
    await db.insert(sceneLibrary).values({ sceneId: theirs.id, mediaAssetId: media.id })
    const [unused] = await db.insert(events).values({ ownerId: owner.id, orgId: org.id, name: 'Unused' }).returning()

    expect((await call(platformAdmin, 'DELETE', `/api/admin/orgs/${org.id}`)).statusCode).toBe(204)
    await purgeDeletedScenes(new Date())
    expect(await db.select().from(organizations).where(eq(organizations.id, org.id))).toEqual([])
    expect((await db.select().from(events).where(eq(events.id, event.id)))[0]).toMatchObject({ ownerId: owner.id, orgId: null })
    expect((await db.select().from(mediaAssets).where(eq(mediaAssets.id, media.id)))[0]).toMatchObject({ ownerId: owner.id, orgId: null })
    expect(await db.select().from(eventSceneLinks).where(eq(eventSceneLinks.sceneId, theirs.id))).toHaveLength(1)
    expect(await db.select().from(events).where(eq(events.id, unused.id))).toEqual([])
  })

  it('refuses deletion management for a demoted admin with a stale admin actor/token and handles non-UUIDs', async () => {
    const { mayManageDeletion, sceneForDeletion, softDeleteScene, restoreScene, hardDeleteScene } = await import('../src/scenes/deleted.js')
    const { users } = await import('../src/db/schema.js')
    const admin = await createUser({ role: 'admin' })
    const adminJwt = tokenFor(admin)
    const { scene } = await createScene(owner, 'Protected')

    await db.update(users).set({ role: 'creator' }).where(eq(users.id, admin.id))
    expect(await mayManageDeletion({ userId: admin.id, role: 'admin', verified: true, wallet: null, orgId: null }, scene)).toBe(false)
    expect((await app.inject({ method: 'DELETE', url: `/api/scenes/${scene.id}`, headers: { authorization: `Bearer ${adminJwt}` } })).statusCode).toBe(404)

    expect(await sceneForDeletion('not-a-uuid')).toBeNull()
    expect(await softDeleteScene('not-a-uuid', owner.id)).toBe(false)
    expect(await restoreScene('not-a-uuid', owner.id)).toBeNull()
    expect(await hardDeleteScene('not-a-uuid')).toBe(false)
  })
})
