import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { eventExternalLinks, eventSceneLinks, events, externalEvents, notifications, sceneDeployments } from '../src/db/schema.js'
import { setDclPost, signedHeaders, type DclListing } from '../src/external-events/publish.js'
import { notifyChangedListings } from '../src/external-events/links.js'
import { DCL_EVENTS_URL, setEventFetch } from '../src/external-events/sources.js'
import { syncExternalEvents } from '../src/external-events/sync.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

/** LIV-90 part 3: publish a Virvi event to Decentraland's calendar, signed by the user's wallet, forwarded by Virvi. */
const H = 3_600_000
const SIGNED = { 'x-identity-auth-chain-0': '{"type":"SIGNER"}', 'x-identity-auth-chain-1': '{"type":"ECDSA_EPHEMERAL"}', 'x-identity-timestamp': '1700000000000', 'x-identity-metadata': '{}' }

describe('publishing to Decentraland', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let me: TestUser
  const posted: Array<{ body: DclListing; headers: Record<string, string> }> = []
  let answer: { status: number; body: unknown } = { status: 201, body: { ok: true, data: { id: '11111111-2222-3333-4444-555555555555' } } }
  beforeEach(async () => {
    await resetDb()
    app = await testApp()
    me = await createUser()
    posted.length = 0
    answer = { status: 201, body: { ok: true, data: { id: '11111111-2222-3333-4444-555555555555' } } }
    setDclPost(async (body, headers) => { posted.push({ body, headers }); return answer })
  })
  afterEach(async () => { setDclPost(null); setEventFetch(null); await app.close() })
  const as = { authorization: '' }
  async function eventWithScene(target: Record<string, unknown> | null, over: Partial<typeof events.$inferInsert> = {}) {
    const { scene } = await createScene(me)
    const [ev] = await db.insert(events).values({ ownerId: me.id, name: 'Late show', description: 'Music', startTime: new Date(Date.now() + 2 * H), endTime: new Date(Date.now() + 4 * H), ...over }).returning()
    await db.insert(eventSceneLinks).values({ eventId: ev.id, sceneId: scene.id })
    if (target) await db.insert(sceneDeployments).values({ sceneId: scene.id, platform: 'decentraland', status: 'deployed', deploymentType: target.world ? 'world' : 'parcel', target })
    return ev
  }
  const prep = async (id: string) => (await app.inject({ method: 'GET', url: `/api/events/${id}/decentraland`, headers: { authorization: `Bearer ${tokenFor(me)}` } })).json()
  const publish = (id: string, headers: unknown = SIGNED) => app.inject({ method: 'POST', url: `/api/events/${id}/decentraland`, headers: { authorization: `Bearer ${tokenFor(me)}` }, payload: { headers } })

  it('prepares the listing from the event and its scene: a parcel, or a World', async () => {
    const parcel = await eventWithScene({ parcels: ['52,-20', '52,-19'] })
    const p = await prep(parcel.id)
    expect(p.problems).toEqual([])
    expect(p.listing).toMatchObject({ name: 'Late show', description: 'Music', x: 52, y: -20, duration: 2 * H })
    expect(p.where).toBe('52,-20')
    const world = await eventWithScene({ world: 'virvi.dcl.eth', parcels: ['0,0'] })
    expect((await prep(world.id)).listing).toMatchObject({ x: 0, y: 0, world: true, server: 'virvi.dcl.eth' })
  })

  it('says what stops it: no deployed scene, over 24 hours, already over', async () => {
    expect((await prep((await eventWithScene(null)).id)).problems[0]).toMatch(/deployed to Decentraland/)
    expect((await prep((await eventWithScene({ parcels: ['1,1'] }, { endTime: new Date(Date.now() + 30 * H) })).id)).problems[0]).toMatch(/24 hours/)
    expect((await prep((await eventWithScene({ parcels: ['1,1'] }, { startTime: new Date(Date.now() - 5 * H), endTime: new Date(Date.now() - 4 * H) })).id)).problems[0]).toMatch(/already ended/)
    const blocked = await eventWithScene(null)
    expect((await publish(blocked.id)).json().error).toBe('not_ready')
    expect(posted).toEqual([])
  })

  it("forwards only the signature headers, with Virvi's own body, then waits for approval; approval needs no notice", async () => {
    const ev = await eventWithScene({ parcels: ['52,-20'] })
    const res = await publish(ev.id, { ...SIGNED, cookie: 'secret', authorization: 'Bearer x' })
    expect(res.statusCode, res.body).toBe(201)
    expect(res.json().published).toMatchObject({ status: 'pending', url: 'https://decentraland.org/events/event/?id=11111111-2222-3333-4444-555555555555' })
    expect(Object.keys(posted[0].headers).sort()).toEqual(Object.keys(SIGNED).sort())
    expect(posted[0].body).toMatchObject({ name: 'Late show', x: 52, y: -20 })
    expect((await prep(ev.id)).problems).toEqual(["It's already on Decentraland's calendar."])
    // Not on Discover while it waits; the sync turns it active once Decentraland lists it, quietly
    const [row] = await db.select().from(externalEvents)
    expect(row.status).toBe('pending')
    setEventFetch(async (url) => {
      if (url !== DCL_EVENTS_URL) throw new Error('no')
      return JSON.stringify({ ok: true, data: [{ id: row.externalId, name: 'Late show', approved: true, next_start_at: row.startsAt.toISOString(), next_finish_at: row.endsAt!.toISOString(), x: 52, y: -20 }] })
    })
    await syncExternalEvents()
    expect((await db.select().from(externalEvents))[0].status).toBe('active')
    expect(await notifyChangedListings()).toBe(0)
    expect((await db.select().from(eventExternalLinks))[0]).toMatchObject({ relation: 'published', seenStatus: 'active' })
    expect(await db.select().from(notifications)).toEqual([])
  })

  it("turns Decentraland's refusals into steps a host can take", async () => {
    const ev = await eventWithScene({ parcels: ['52,-20'] })
    answer = { status: 404, body: { ok: false, error: 'Not found profile for 0xabc' } }
    expect((await publish(ev.id)).json().error).toBe('dcl_no_profile')
    answer = { status: 401, body: { ok: false } }
    expect((await publish(ev.id)).json().error).toBe('dcl_signature')
    expect((await publish(ev.id, { 'x-identity-auth-chain-0': 'x' })).json().error).toBe('bad_signature')
    expect(await db.select().from(externalEvents)).toEqual([])
    expect(signedHeaders({ ...SIGNED, 'X-Identity-Timestamp': '1' })['x-identity-timestamp']).toBe('1')
    expect(() => signedHeaders({ ...SIGNED, 'x-identity-timestamp': '1\r\nX-Injected: 1' })).toThrow()
    void as
    void eq
  })
})
