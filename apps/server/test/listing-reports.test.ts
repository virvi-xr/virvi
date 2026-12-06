import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { eventSceneLinks, events, externalEvents, listingReports, moderationActions, notifications, sceneDeployments } from '../src/db/schema.js'
import { clearPublicEventsCache } from '../src/routes/public-events.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

const H = 3_600_000

/** LIV-34: reporting a What's on listing, and a site admin hiding it or dismissing the report. */
describe("What's on reports", () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); clearPublicEventsCache(); app = await testApp() })
  afterEach(async () => { await app.close() })
  const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })
  const board = async () => { clearPublicEventsCache(); return ((await app.inject({ method: 'GET', url: '/api/public/events' })).json().events as Array<{ id: string }>).map((e) => e.id) }
  const report = (id: string, payload: Record<string, unknown>, ip = '203.0.113.7') =>
    app.inject({ method: 'POST', url: `/api/public/events/${id}/report`, payload, remoteAddress: ip })

  async function dclEvent(title = 'Party') {
    const [e] = await db.insert(externalEvents).values({ sourceKey: 'decentraland', platform: 'decentraland', externalId: Math.random().toString(36), title, description: '', startsAt: new Date(Date.now() + 2 * H), endsAt: new Date(Date.now() + 3 * H), status: 'active', lastSeenAt: new Date() }).returning()
    return e
  }

  it('anyone can report a listing, once per network while it is open, with a reason', async () => {
    const e = await dclEvent()
    expect((await report(e.id, { reason: 'nope' })).json().error).toBe('bad_reason')
    expect((await report(e.id, { reason: 'other' })).json().error).toBe('details_needed')
    expect((await report(e.id, { reason: 'other', details: 'x'.repeat(1001) })).json().error).toBe('too_long')
    expect((await report(e.id, { reason: 'spam', details: 'Posted ten times' })).json()).toEqual({ reported: true })
    expect((await report(e.id, { reason: 'offensive' })).json()).toEqual({ reported: true }) // same network: thanks, nothing added
    await report(e.id, { reason: 'misleading' }, '198.51.100.9')
    const rows = await db.select().from(listingReports)
    expect(rows.map((r) => r.reason).sort()).toEqual(['misleading', 'spam'])
    expect(rows[0].reporterHash).not.toContain('203.0.113')
    expect((await report('00000000-0000-0000-0000-000000000000', { reason: 'spam' })).statusCode).toBe(404)
  })

  it('hiding takes it off What\'s on, answers every report of it, logs it, and can be undone', async () => {
    const admin = await createUser({ role: 'admin' })
    const e = await dclEvent('Scam giveaway')
    const other = await dclEvent('Fine party')
    await report(e.id, { reason: 'spam' })
    await report(e.id, { reason: 'misleading' }, '198.51.100.9')
    await report(other.id, { reason: 'spam' })
    const queue = (await app.inject({ method: 'GET', url: '/api/admin/listing-reports', headers: as(admin) })).json()
    expect(queue.reports).toHaveLength(3)
    const mine = queue.reports.find((r: any) => r.listingId === e.id)
    expect((await app.inject({ method: 'POST', url: `/api/admin/listing-reports/${mine.id}/hide`, headers: as(admin), payload: {} })).json().error).toBe('reason_required')
    expect((await app.inject({ method: 'POST', url: `/api/admin/listing-reports/${mine.id}/hide`, headers: as(admin), payload: { reason: 'Phishing link' } })).json()).toEqual({ hidden: true })
    expect(await board()).toEqual([other.id])
    expect((await app.inject({ method: 'GET', url: `/api/public/events/${e.id}` })).statusCode).toBe(404)
    expect((await report(e.id, { reason: 'spam' }, '192.0.2.1')).statusCode).toBe(404) // hidden: nothing left to report
    const after = (await app.inject({ method: 'GET', url: '/api/admin/listing-reports', headers: as(admin) })).json()
    expect(after.reports.map((r: any) => r.listingId)).toEqual([other.id])
    expect(after.hidden).toEqual([expect.objectContaining({ listingId: e.id, title: 'Scam giveaway', reason: 'Phishing link' })])
    // Dismissing the other one leaves it listed
    expect((await app.inject({ method: 'POST', url: `/api/admin/listing-reports/${after.reports[0].id}/dismiss`, headers: as(admin), payload: {} })).json()).toEqual({ dismissed: true })
    expect(await board()).toEqual([other.id])
    // Put back
    expect((await app.inject({ method: 'POST', url: `/api/admin/whats-on/${e.id}/unhide`, headers: as(admin), payload: {} })).json()).toEqual({ hidden: false })
    expect((await board()).sort()).toEqual([e.id, other.id].sort())
    const log = await db.select().from(moderationActions)
    expect(log.map((l) => `${l.targetType}:${l.action}`).sort()).toEqual(['listing:hidden', 'listing:restored', 'listing_report:dismissed'])
  })

  it("tells a Virvi event's owner why it was hidden", async () => {
    const admin = await createUser({ role: 'admin' })
    const owner = await createUser({ name: 'DJ Ana' })
    const { scene } = await createScene(owner)
    const [ev] = await db.insert(events).values({ ownerId: owner.id, name: 'My night', startTime: new Date(Date.now() + 2 * H), endTime: new Date(Date.now() + 4 * H), listedPublic: true }).returning()
    await db.insert(eventSceneLinks).values({ eventId: ev.id, sceneId: scene.id })
    await db.insert(sceneDeployments).values({ sceneId: scene.id, platform: 'decentraland', status: 'deployed', deploymentType: 'parcel', target: { parcels: ['52,-20'] } })
    expect(await board()).toEqual([ev.id])
    await report(ev.id, { reason: 'offensive' })
    const [r] = await db.select().from(listingReports)
    await app.inject({ method: 'POST', url: `/api/admin/listing-reports/${r.id}/hide`, headers: as(admin), payload: { reason: 'Hateful title' } })
    expect(await board()).toEqual([])
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, owner.id))
    expect(n).toMatchObject({ kind: 'listing_hidden', data: { eventId: ev.id, eventName: 'My night', reason: 'Hateful title' } })
    const [logged] = await db.select().from(moderationActions)
    expect(logged.ownerId).toBe(owner.id)
  })

  it('only site admins see and act on reports', async () => {
    const u = await createUser()
    const admin = await createUser({ role: 'admin' })
    expect((await app.inject({ method: 'GET', url: '/api/admin/listing-reports', headers: as(u) })).statusCode).toBe(403)
    expect((await app.inject({ method: 'GET', url: '/api/admin/listing-reports' })).statusCode).toBe(401)
    const ok = await app.inject({ method: 'GET', url: '/api/admin/listing-reports', headers: as(admin) })
    expect(ok.statusCode).toBe(200)
    expect(ok.headers['cache-control']).toBe('private, no-store')

    const e = await dclEvent('Check controls')
    expect((await report(e.id, { reason: 'other', details: 'bad\u0000details' })).statusCode).toBe(400)
  })
})
