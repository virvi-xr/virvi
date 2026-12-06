import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { eventExternalLinks, eventSceneLinks, events, externalEvents, hyperfyWorlds, sceneDeployments, scenes, users } from '../src/db/schema.js'
import { clearPublicEventsCache, withEventMeta } from '../src/routes/public-events.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

/** LIV-244: Virvi's own events on What's on, when their owners list them. */
const H = 3_600_000
describe("Virvi events on What's on", () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let me: TestUser
  beforeEach(async () => { await resetDb(); clearPublicEventsCache(); app = await testApp(); me = await createUser({ name: 'DJ Ana' }) })
  afterEach(async () => { await app.close() })
  const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })
  const board = async () => { clearPublicEventsCache(); return (await app.inject({ method: 'GET', url: '/api/public/events' })).json() }
  async function event(name: string, place: 'dcl' | 'world' | 'hosted' | 'self' | 'none', over: Partial<typeof events.$inferInsert> = {}) {
    const { scene } = await createScene(me)
    const [ev] = await db.insert(events).values({ ownerId: me.id, name, startTime: new Date(Date.now() + 2 * H), endTime: new Date(Date.now() + 4 * H), ...over }).returning()
    await db.insert(eventSceneLinks).values({ eventId: ev.id, sceneId: scene.id })
    if (place === 'dcl') await db.insert(sceneDeployments).values({ sceneId: scene.id, platform: 'decentraland', status: 'deployed', deploymentType: 'parcel', target: { parcels: ['52,-20'] } })
    if (place === 'world') await db.insert(sceneDeployments).values({ sceneId: scene.id, platform: 'decentraland', status: 'deployed', deploymentType: 'world', target: { world: 'virvi.dcl.eth', parcels: ['0,0'] } })
    if (place === 'hosted') await db.insert(hyperfyWorlds).values({ sceneId: scene.id, ownerId: me.id, name: 'Club World', kind: 'hosted', keyHash: `h-${name}`, keyPrefix: 'virviw_h', slug: 'club', address: 'club.virvi.world' })
    if (place === 'self') await db.insert(hyperfyWorlds).values({ sceneId: scene.id, ownerId: me.id, name: 'My Own World', keyHash: `s-${name}`, keyPrefix: 'virviw_s' })
    return ev
  }
  const listing = (id: string, payload?: Record<string, unknown>) => app.inject({ method: payload ? 'PUT' : 'GET', url: `/api/events/${id}/listing`, headers: as(me), ...(payload ? { payload } : {}) })

  it('is off until the owner lists it; then it shows with where it is and Go there', async () => {
    const dcl = await event('Parcel party', 'dcl')
    const world = await event('World party', 'world')
    const hosted = await event('Hosted night', 'hosted')
    expect((await board()).events).toEqual([])
    for (const e of [dcl, world, hosted]) expect((await listing(e.id, { listed: true })).json()).toMatchObject({ listed: true, problems: [], publicUrl: `/whats-on/${e.id}/` })
    const got = (await board()).events
    expect(got.map((e: any) => [e.title, e.platform, e.location, e.url, e.source, e.organiser])).toEqual([
      ['Parcel party', 'decentraland', '52,-20', 'https://decentraland.org/jump/?position=52%2C-20', 'Virvi', 'DJ Ana'],
      ['World party', 'decentraland', 'virvi.dcl.eth', 'https://decentraland.org/jump/?realm=virvi.dcl.eth', 'Virvi', 'DJ Ana'],
      ['Hosted night', 'hyperfy', 'Club World', 'https://club.virvi.world/', 'Virvi', 'DJ Ana'],
    ])
    expect((await board()).platforms).toEqual({ decentraland: 2, hyperfy: 1 })
    // Its own page works too
    expect((await app.inject({ method: 'GET', url: `/api/public/events/${hosted.id}` })).json().event.title).toBe('Hosted night')
  })

  it("a self-run Hyperfy world needs its address; a bad address is refused; others can't list your event", async () => {
    const self = await event('Own world night', 'self')
    const l = (await listing(self.id, { listed: true })).json()
    expect(l.place.platform).toBe('hyperfy')
    expect(l.problems[0]).toMatch(/Hyperfy world's address/)
    expect(l.publicUrl).toBeNull()
    expect((await board()).events).toEqual([])
    expect((await listing(self.id, { goUrl: 'http://insecure.example' })).json().error).toBe('bad_url')
    expect((await listing(self.id, { goUrl: 'https://myworld.example.com' })).json()).toMatchObject({ problems: [], place: { url: 'https://myworld.example.com' } })
    expect((await board()).events.map((e: any) => [e.platform, e.url])).toEqual([['hyperfy', 'https://myworld.example.com']])
    const other = await createUser()
    expect((await app.inject({ method: 'PUT', url: `/api/events/${self.id}/listing`, headers: as(other), payload: { listed: false } })).statusCode).toBe(403)
    // Unlisting takes it off
    await listing(self.id, { listed: false })
    expect((await board()).events).toEqual([])
    expect((await app.inject({ method: 'GET', url: `/api/public/events/${self.id}` })).statusCode).toBe(404)
  })

  it('leaves out ones with nowhere to go, over or without a start, and ones already on Decentraland from Virvi', async () => {
    const none = await event('Nowhere', 'none')
    const over = await event('Done', 'dcl', { startTime: new Date(Date.now() - 5 * H), endTime: new Date(Date.now() - 4 * H) })
    const pub = await event('Published', 'dcl')
    for (const e of [none, over, pub]) await listing(e.id, { listed: true })
    expect((await listing(none.id)).json().problems[0]).toMatch(/Link a scene/)
    expect((await listing(over.id)).json().problems).toContain('The event is over.')
    const [l] = await db.insert(externalEvents).values({ sourceKey: 'decentraland', platform: 'decentraland', externalId: 'dcl-1', title: 'Published', startsAt: pub.startTime!, endsAt: pub.endTime, status: 'active', url: 'https://decentraland.org/events/event/?id=dcl-1' }).returning()
    await db.insert(eventExternalLinks).values({ eventId: pub.id, externalEventId: l.id, relation: 'published', seenStartsAt: pub.startTime! })
    const got = (await board()).events
    expect(got.map((e: any) => [e.title, e.source])).toEqual([['Published', 'Decentraland events']])
  })

  it('withEventMeta preserves literal $ sequences and rejects credentialed og:image URLs', () => {
    const html = '<!doctype html><html><head><title>old</title></head><body>BODY_MARKER</body></html>'
    const out = withEventMeta(
      html,
      {
        id: '00000000-0000-4000-8000-000000000001',
        platform: 'decentraland',
        title: "Party $' $& $`",
        description: "Desc $' here",
        startsAt: '2026-12-06T20:00:00.000Z',
        endsAt: null,
        imageUrl: 'https://user:pass@evil.example/a.png',
        location: null,
        url: null,
        organiser: null,
        categories: [],
        attendees: null,
        source: 'Virvi',
      },
      'https://virvi.io/whats-on/00000000-0000-4000-8000-000000000001/',
    )
    expect(out.match(/BODY_MARKER/g)).toHaveLength(1)
    expect(out).toContain("<title>Party $' $&amp; $` · What's on</title>")
    expect(out).toContain('<meta property="og:image" content="https://virvi.io/og.png"/>')
  })

  it('excludes soft-deleted Hyperfy scenes from placeOfEvent and blocks demoted admins from editing listings', async () => {
    const { scene } = await createScene(me)
    const [ev] = await db.insert(events).values({ ownerId: me.id, name: 'Deleted Hyperfy', startTime: new Date(Date.now() + 2 * H), endTime: new Date(Date.now() + 4 * H) }).returning()
    await db.insert(eventSceneLinks).values({ eventId: ev.id, sceneId: scene.id })
    await db.insert(hyperfyWorlds).values({ sceneId: scene.id, ownerId: me.id, name: 'Gone World', kind: 'hosted', keyHash: 'h-gone', keyPrefix: 'virviw_g', slug: 'gone', address: 'gone.virvi.world' })
    await db.update(scenes).set({ deletedAt: new Date() }).where(eq(scenes.id, scene.id))

    const res = await listing(ev.id)
    expect(res.json().place).toEqual({ platform: 'other', location: null, url: null })

    const exAdmin = await createUser({ role: 'admin' })
    const staleJwt = tokenFor(exAdmin)
    await db.update(users).set({ role: 'viewer' }).where(eq(users.id, exAdmin.id))
    expect((await app.inject({ method: 'PUT', url: `/api/events/${ev.id}/listing`, headers: { authorization: `Bearer ${staleJwt}` }, payload: { listed: true } })).statusCode).toBe(403)
  })
})
