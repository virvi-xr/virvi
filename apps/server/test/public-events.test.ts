import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { db } from '../src/db/connection.js'
import { eventFeeds, externalEvents } from '../src/db/schema.js'
import { clearPublicEventsCache, eventPreviewLine, withEventMeta, type PublicEvent } from '../src/routes/public-events.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp } from './helpers/factories.js'

/** LIV-244: What's on, the public side of Discover: public sources only, no sign-in. */
const H = 3_600_000
const at = (ms: number) => new Date(Date.now() + ms)

describe("What's on (public)", () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); clearPublicEventsCache(); app = await testApp() })
  afterEach(async () => { await app.close() })

  async function seed() {
    const me = await createUser()
    const [mine] = await db.insert(eventFeeds).values({ url: 'https://cal.example/mine.ics', name: 'Mine', platform: 'vrchat', addedBy: me.id }).returning()
    const [shared] = await db.insert(eventFeeds).values({ url: 'https://cal.example/club.ics', name: 'Club', platform: 'vrchat', addedBy: me.id, public: true }).returning()
    const row = (over: Partial<typeof externalEvents.$inferInsert>) => ({ sourceKey: 'decentraland', platform: 'decentraland', externalId: Math.random().toString(36), title: 'x', description: '', startsAt: at(2 * H), endsAt: at(3 * H), status: 'active' as const, lastSeenAt: new Date(), ...over })
    const rows = await db.insert(externalEvents).values([
      row({ title: 'DCL party', location: 'Mega City', attendees: 9 }),
      row({ title: 'Live jazz', sourceKey: 'secondlife', platform: 'secondlife', startsAt: at(-H / 2), endsAt: at(H / 2) }),
      row({ title: 'Shared club', sourceKey: `feed:${shared.id}`, platform: 'vrchat', feedId: shared.id }),
      row({ title: 'Private one', sourceKey: `feed:${mine.id}`, platform: 'vrchat', feedId: mine.id }),
      row({ title: 'Cancelled', status: 'cancelled' }),
      row({ title: 'Too far', startsAt: at(20 * 24 * H), endsAt: at(20 * 24 * H + H) }),
      row({ title: 'Over', startsAt: at(-5 * H), endsAt: at(-4 * H) }),
    ]).returning()
    return Object.fromEntries(rows.map((r) => [r.title, r]))
  }

  it('lists public sources only, with no sign-in, soonest first, and counts platforms', async () => {
    await seed()
    const res = await app.inject({ method: 'GET', url: '/api/public/events' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe('public, max-age=60')
    const body = res.json()
    expect(body.events.map((e: PublicEvent) => e.title)).toEqual(['Live jazz', 'DCL party', 'Shared club'])
    expect(body.platforms).toEqual({ secondlife: 1, decentraland: 1, vrchat: 1 })
    expect(body.events[2].source).toBe('Club')
    expect(body.events[0]).not.toHaveProperty('feedId')
    expect((await app.inject({ method: 'GET', url: '/api/public/events?platform=secondlife' })).json().events.map((e: PublicEvent) => e.title)).toEqual(['Live jazz'])
  })

  it("finds one public event; a private calendar's or a made-up id is not found", async () => {
    const r = await seed()
    expect((await app.inject({ method: 'GET', url: `/api/public/events/${r['DCL party'].id}` })).json().event).toMatchObject({ title: 'DCL party', location: 'Mega City', attendees: 9 })
    expect((await app.inject({ method: 'GET', url: `/api/public/events/${r['Private one'].id}` })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: '/api/public/events/not-an-id' })).statusCode).toBe(404)
  })

  it("puts the event's own title, description and image in the page for link previews, escaped", () => {
    const page = '<!DOCTYPE html><html><head><meta charSet="utf-8"/><title>What&#x27;s on</title><meta name="description" content="generic"/><meta property="og:title" content="Virvi"/><meta property="og:image" content="https://virvi.io/og.png"/><meta property="og:image:width" content="1200"/><meta name="twitter:image" content="https://virvi.io/og.png"/></head><body></body></html>'
    const e: PublicEvent = { id: 'a', platform: 'decentraland', title: 'Rock "n" <Roll>', description: 'Loud\nmusic', startsAt: '2026-12-05T20:00:00.000Z', endsAt: null, imageUrl: 'https://img.example/p.png', location: 'Mega City', url: null, organiser: null, categories: [], attendees: null, source: 'x' }
    const out = withEventMeta(page, e, 'https://virvi.io/whats-on/a/')
    expect(out.match(/<title>/g)).toHaveLength(1)
    expect(out).toContain('<title>Rock &quot;n&quot; &lt;Roll&gt; · What\'s on</title>')
    expect(out).toContain('<meta property="og:image" content="https://img.example/p.png"/>')
    expect(out).not.toContain('og:image:width')
    expect(out).not.toContain('content="generic"')
    expect(out.match(/og:title/g)).toHaveLength(1)
    expect(eventPreviewLine(e)).toBe('Sat, Dec 5, 20:00 UTC in Decentraland, at Mega City. Loud music')
  })
})
