import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { eventFeeds, externalEvents } from '../src/db/schema.js'
import { readFileSync } from 'node:fs'
import { DCL_EVENTS_URL, SL_DETAIL_URL, SL_EVENTS_URL, icalTime, normaliseDecentraland, parseIcal, parseSecondLife, parseSecondLifeDetail, setEventFetch, slDays, slurlOf } from '../src/external-events/sources.js'
import { syncExternalEvents } from '../src/external-events/sync.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

/** LIV-90 part 1: Discover lists upcoming events from Decentraland and iCal feeds. */
const H = 3_600_000
const T0 = Date.now()
const iso = (ms: number) => new Date(T0 + ms).toISOString()
const dclEvent = (over: Record<string, unknown> = {}) => ({
  id: 'e1', name: 'Mountain Rush', description: 'Climb', image: 'https://events-assets.example/p.webp', approved: true, rejected: false,
  start_at: iso(-48 * H), finish_at: iso(48 * H), next_start_at: iso(2 * H), next_finish_at: iso(4 * H),
  x: -22, y: 104, scene_name: 'Mega City', world: false, server: null, url: 'https://decentraland.org/jump/events?position=-22%2C104',
  user_name: 'sebga', total_attendees: 3, categories: ['sports'], deleted_at: null, ...over,
})
const ICS = [
  'BEGIN:VCALENDAR', 'VERSION:2.0',
  'BEGIN:VEVENT', 'UID:a@x', `DTSTART:${new Date(Date.now() + 3 * H).toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`, 'SUMMARY:Club night\\, VRChat',
  'DESCRIPTION:Line one\\nLine', '  two', 'URL:https://vrchat.com/home/world/wrld_1', 'LOCATION:The Club', 'ORGANIZER;CN="DJ Ana":mailto:a@x', 'CATEGORIES:music,dance', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:b@x', 'DTSTART;TZID=Europe/London:20261201T200000', 'DTEND;TZID=Europe/London:20261201T220000', 'SUMMARY:London set', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:c@x', 'DTSTART;VALUE=DATE:20261202', 'SUMMARY:All day', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:d@x', 'DTSTART:20261203T200000Z', 'STATUS:CANCELLED', 'SUMMARY:Off', 'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n')

describe('sources', () => {
  it('Decentraland: approved ones, the next occurrence, a jump link; rejected and deleted ones left out', () => {
    const got = normaliseDecentraland({ ok: true, data: [dclEvent(), dclEvent({ id: 'e2', approved: false }), dclEvent({ id: 'e3', rejected: true }), dclEvent({ id: 'e4', deleted_at: iso(0) }), dclEvent({ id: 'w', world: true, server: 'virvi.dcl.eth', x: null, y: null })] })
    expect(got.map((e) => e.externalId)).toEqual(['e1', 'w'])
    expect(got[0]).toMatchObject({ title: 'Mountain Rush', location: 'Mega City (-22,104)', organiser: 'sebga', attendees: 3, categories: ['sports'], url: 'https://decentraland.org/jump/events?position=-22%2C104' })
    expect(got[0].startsAt.toISOString()).toBe(dclEvent().next_start_at)
    expect(got[1].location).toBe('virvi.dcl.eth')
    expect(normaliseDecentraland({ nope: 1 })).toEqual([])
  })

  it('iCal: UTC, local zones and all-day times, folded lines, escapes, organiser; cancelled ones left out', () => {
    const got = parseIcal(ICS)
    expect(got.map((e) => e.externalId)).toEqual(['a@x', 'b@x', 'c@x'])
    expect(got[0]).toMatchObject({ title: 'Club night, VRChat', description: 'Line one\nLine two', location: 'The Club', organiser: 'DJ Ana', categories: ['music', 'dance'], url: 'https://vrchat.com/home/world/wrld_1' })
    expect(got[1].startsAt.toISOString()).toBe('2026-12-01T20:00:00.000Z') // London is UTC in December
    expect(got[1].endsAt?.toISOString()).toBe('2026-12-01T22:00:00.000Z')
    expect(got[2].startsAt.toISOString()).toBe('2026-12-02T00:00:00.000Z')
    expect(icalTime('20260701T200000', { TZID: 'America/New_York' })?.toISOString()).toBe('2026-07-02T00:00:00.000Z')
    expect(icalTime('nonsense', {})).toBeNull()
  })

  it("Second Life: the public list's rows, in SL time, with the region as an https SLurl", () => {
    const html = readFileSync(new URL('./fixtures/secondlife-events.html', import.meta.url), 'utf8')
    const got = parseSecondLife(html, '2026-11-30')
    expect(got).toHaveLength(7)
    expect(got[0]).toMatchObject({ externalId: '9508092', title: 'THE BOYS ARE BACK IN TOWN , DJ ROBBIE AND JP 2 AM TO 4 A.M.', location: "JP's Place", categories: ['Live DJ'] })
    expect(got[0].startsAt.toISOString()).toBe('2026-11-30T10:00:00.000Z') // 2 AM Pacific (PST)
    expect(got[0].endsAt!.getTime() - got[0].startsAt.getTime()).toBe(H)
    expect(got[0].url).toMatch(/^https:\/\/maps\.secondlife\.com\/secondlife\//)
    expect(got.find((e) => e.externalId === '9512342')?.url).toBe('https://maps.secondlife.com/secondlife/Luo/227/92/39')
    expect(slurlOf('secondlife:///app/region/House%20of%20Prayer/88/102/36')).toBe('https://maps.secondlife.com/secondlife/House%20of%20Prayer/88/102/36')
    expect(slurlOf('javascript:alert(1)')).toBeNull()
    // A December list's January rows are next year
    const jan = parseSecondLife('<tr data-event-id="1" data-category-id="30"><td class="event_date">01/01 12:30 AM</td><td><a class="event-link" data-event-id="1" href="#">New Year</td></tr>', '2026-12-31')
    expect(jan[0].startsAt.toISOString()).toBe('2027-01-01T08:30:00.000Z')
    // A row listed under the next day's date stays in its own year
    expect(parseSecondLife('<tr data-event-id="2"><td class="event_date">11/30 11:00 PM</td><td><a class="event-link" href="#">Late</td></tr>', '2026-12-01')[0].startsAt.toISOString()).toBe('2026-12-01T07:00:00.000Z')
    // An event's details: its picture, length, host and description
    const d = parseSecondLifeDetail(readFileSync(new URL('./fixtures/secondlife-event.html', import.meta.url), 'utf8'))
    expect(d).toMatchObject({ imageUrl: 'https://picture-service.secondlife.com/d4ffaf07-4f1f-37f1-b608-93e6cf5899f0/256x192.jpg', lengthMs: 2 * H, organiser: 'JP Kärling' })
    expect(d.description).toMatch(/^2 am to 4 am\. Come join DJ Robbie[\s\S]*Muddy's Music Cafe/)
    expect(parseSecondLifeDetail('<div class="quiet">11/30 02:00 AM<br>1 hour 30 minutes at <a>x</a></div>').lengthMs).toBe(90 * 60_000)
    expect(parseSecondLifeDetail('<div class="event-image"><img src="https://evil.example/x.jpg"></div>').imageUrl).toBeNull()
    expect(slDays(new Date('2026-11-30T05:00:00Z'))).toEqual(['2026-11-29', '2026-11-30', '2026-12-01'])
  })
})

describe('sync and Discover', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let dcl: unknown
  let sl: string | Error
  const detailReads: string[] = []
  const feeds = new Map<string, string | Error>()
  beforeEach(async () => {
    await resetDb()
    app = await testApp()
    dcl = { ok: true, data: [dclEvent()] }
    sl = '<table id="event-results"></table>'
    detailReads.length = 0
    feeds.clear()
    setEventFetch(async (url) => {
      if (url === DCL_EVENTS_URL) {
        if (dcl instanceof Error) throw dcl
        return JSON.stringify(dcl)
      }
      if (url.startsWith(SL_DETAIL_URL)) {
        detailReads.push(url.slice(SL_DETAIL_URL.length))
        return readFileSync(new URL('./fixtures/secondlife-event.html', import.meta.url), 'utf8')
      }
      if (url.startsWith(SL_EVENTS_URL)) {
        if (sl instanceof Error) throw sl
        return sl
      }
      const f = feeds.get(url)
      if (f instanceof Error) throw f
      if (f === undefined) throw new Error('HTTP 404')
      return f
    })
  })
  afterEach(async () => { setEventFetch(null); await app.close() })
  const as = (u: { id: string }) => ({ authorization: `Bearer ${tokenFor(u as any)}` })
  const discover = async (u: { id: string }, q = '') => (await app.inject({ method: 'GET', url: `/api/external-events${q}`, headers: as(u) })).json().events

  it('syncs Decentraland, marks an event gone from it as cancelled, and keeps its events when it fails', async () => {
    const me = await createUser()
    await syncExternalEvents()
    expect((await discover(me)).map((e: any) => [e.title, e.platform, e.source])).toEqual([['Mountain Rush', 'decentraland', 'Decentraland events']])
    dcl = new Error('HTTP 503')
    expect((await syncExternalEvents()).failed).toEqual(['decentraland'])
    expect(await discover(me)).toHaveLength(1)
    dcl = { ok: true, data: [] }
    await syncExternalEvents()
    expect(await discover(me)).toEqual([])
    expect((await db.select().from(externalEvents))[0].status).toBe('cancelled')
  })

  it('a calendar someone adds is synced at once and shows only for them, until an admin shares it', async () => {
    const me = await createUser()
    const other = await createUser()
    const admin = await createUser({ role: 'admin' })
    feeds.set('https://cal.example/club.ics', ICS)
    const bad = await app.inject({ method: 'POST', url: '/api/event-feeds', headers: as(me), payload: { url: 'https://cal.example/missing.ics', name: 'Missing' } })
    expect(bad.json().error).toBe('unreadable')
    expect(await db.select().from(eventFeeds)).toHaveLength(0)
    expect((await app.inject({ method: 'POST', url: '/api/event-feeds', headers: as(me), payload: { url: 'http://cal.example/x.ics', name: 'X' } })).json().error).toBe('bad_url')
    const add = await app.inject({ method: 'POST', url: '/api/event-feeds', headers: as(me), payload: { url: 'webcal://cal.example/club.ics', name: 'Club', platform: 'vrchat' } })
    expect(add.statusCode, add.body).toBe(201)
    expect(add.json().feed.url).toBe('https://cal.example/club.ics')
    const mine = await discover(me, '?platform=vrchat')
    expect(mine.map((e: any) => e.title)).toContain('Club night, VRChat')
    expect(mine[0].source).toBe('Club')
    expect(await discover(other, '?platform=vrchat')).toEqual([])
    const id = add.json().feed.id
    expect((await app.inject({ method: 'PATCH', url: `/api/event-feeds/${id}`, headers: as(me), payload: { public: true } })).statusCode).toBe(403)
    expect((await app.inject({ method: 'PATCH', url: `/api/event-feeds/${id}`, headers: as(admin), payload: { public: true } })).statusCode).toBe(200)
    expect((await discover(other, '?platform=vrchat')).length).toBeGreaterThan(0)
    // Others see a shared calendar's name, not its link; they can't delete it
    const theirs = (await app.inject({ method: 'GET', url: '/api/event-feeds', headers: as(other) })).json().feeds
    expect(theirs).toEqual([expect.objectContaining({ name: 'Club', mine: false, url: null })])
    expect((await app.inject({ method: 'DELETE', url: `/api/event-feeds/${id}`, headers: as(other) })).statusCode).toBe(404)
    expect((await app.inject({ method: 'DELETE', url: `/api/event-feeds/${id}`, headers: as(me) })).statusCode).toBe(204)
    expect(await db.select().from(externalEvents).where(eq(externalEvents.sourceKey, `feed:${id}`))).toHaveLength(0)
  })

  it('filters by search, platform and live now; a failing calendar records why and others still sync', async () => {
    const me = await createUser()
    dcl = { ok: true, data: [dclEvent(), dclEvent({ id: 'now', name: 'Happening', next_start_at: iso(-H), next_finish_at: iso(H) })] }
    feeds.set('https://cal.example/a.ics', ICS)
    await app.inject({ method: 'POST', url: '/api/event-feeds', headers: as(me), payload: { url: 'https://cal.example/a.ics', name: 'A' } })
    feeds.set('https://cal.example/a.ics', new Error('HTTP 500'))
    const r = await syncExternalEvents()
    expect(r.ok).toEqual(['decentraland', 'secondlife'])
    expect((await db.select().from(eventFeeds))[0].lastError).toBe('HTTP 500')
    expect((await discover(me, '?q=mountain')).map((e: any) => e.title)).toEqual(['Mountain Rush'])
    expect((await discover(me, '?live=true')).map((e: any) => e.title)).toEqual(['Happening'])
    expect((await discover(me, '?platform=decentraland')).every((e: any) => e.platform === 'decentraland')).toBe(true)
  })

  it('Second Life events show for everyone, and Discover says which platforms have any', async () => {
    const me = await createUser()
    const soon = new Date(Date.now() + 3 * H)
    const hm = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: true }).format(soon).replace(',', '').replace(/\s+/g, ' ')
    sl = `<tr data-event-id="77" data-category-id="20"><td class="event_date">${hm}</td><td><a class="event-link" data-event-id="77" href="#">Jazz &amp; Blues</td><td><a href="secondlife:///app/region/Cellar/10/20/30">The Cellar</a></td></tr>`
    const r = await syncExternalEvents()
    expect(r.failed).toEqual([])
    const all = await app.inject({ method: 'GET', url: '/api/external-events', headers: as(me) })
    expect(all.json().platforms).toEqual({ decentraland: 1, secondlife: 1 })
    const got = await discover(me, '?platform=secondlife')
    expect(got.map((e: any) => [e.title, e.source, e.url])).toEqual([['Jazz & Blues', 'Second Life events', 'https://maps.secondlife.com/secondlife/Cellar/10/20/30']])
    // Platform counts ignore the filters, so the page can still offer the others
    expect((await app.inject({ method: 'GET', url: '/api/external-events?platform=vrchat', headers: as(me) })).json().platforms).toEqual({ decentraland: 1, secondlife: 1 })
    // Details are read once, then kept: the picture, real length and host
    expect(detailReads).toEqual(['77'])
    const [row] = await db.select().from(externalEvents).where(eq(externalEvents.sourceKey, 'secondlife'))
    expect(row).toMatchObject({ imageUrl: 'https://picture-service.secondlife.com/d4ffaf07-4f1f-37f1-b608-93e6cf5899f0/256x192.jpg', organiser: 'JP Kärling' })
    expect(row.endsAt!.getTime() - row.startsAt.getTime()).toBe(2 * H)
    await syncExternalEvents()
    expect(detailReads).toEqual(['77'])
    expect((await db.select().from(externalEvents).where(eq(externalEvents.sourceKey, 'secondlife')))[0].imageUrl).toBe(row.imageUrl)
    // Gone from the list: cancelled; failing: kept
    sl = new Error('HTTP 500')
    expect((await syncExternalEvents()).failed).toEqual(['secondlife'])
    expect(await discover(me, '?platform=secondlife')).toHaveLength(1)
  })

  it('escapes SQL LIKE wildcards in search, rejects credentialed/control-char feed URLs, and sends private no-store', async () => {
    const me = await createUser()
    await syncExternalEvents()
    const wildcard = await app.inject({ method: 'GET', url: '/api/external-events?q=%25', headers: as(me) })
    expect(wildcard.statusCode).toBe(200)
    expect(wildcard.headers['cache-control']).toBe('private, no-store')
    expect(wildcard.json().events).toEqual([])
    const feedsRes = await app.inject({ method: 'GET', url: '/api/event-feeds', headers: as(me) })
    expect(feedsRes.headers['cache-control']).toBe('private, no-store')
    expect((await app.inject({ method: 'POST', url: '/api/event-feeds', headers: as(me), payload: { url: 'https://user:pass@cal.example/a.ics', name: 'Bad' } })).statusCode).toBe(400)
    expect((await app.inject({ method: 'POST', url: '/api/event-feeds', headers: as(me), payload: { url: 'https://cal.example/a\x07.ics', name: 'Bad2' } })).statusCode).toBe(400)
    expect(slurlOf('secondlife:///app/region/..%2Fevil/1/2/3')).toBeNull()
    expect(slurlOf('secondlife:///app/region/../1/2/3')).toBeNull()
    expect(slurlOf('secondlife:///app/region/Region?x=1/1/2/3')).toBeNull()
    expect(slurlOf('secondlife:///app/region/Region\x07/1/2/3')).toBeNull()
    const protoIcs = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', '__PROTO__:evil', 'CONSTRUCTOR;__PROTO__=1:x', 'UID:p1', 'DTSTART:20261202T100000Z', 'SUMMARY:Safe', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
    expect(parseIcal(protoIcs).map((e) => e.title)).toEqual(['Safe'])
    feeds.set('https://cal.example/ctrl.ics', ICS)
    const ctrlFeed = await app.inject({ method: 'POST', url: '/api/event-feeds', headers: as(me), payload: { url: 'https://cal.example/ctrl.ics', name: 'Clean\x00\x07Name' } })
    expect(ctrlFeed.statusCode).toBe(201)
    expect(ctrlFeed.json().feed.name).toBe('CleanName')
  })
})
