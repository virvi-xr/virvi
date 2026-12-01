import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { beatClaims, beats, beatScenes, beatTrackingGaps, systemFlags } from '../src/db/schema.js'
import { clearBeatLive, markBeatLive } from '../src/beats/live.js'
import { checkInBeat } from '../src/beats/visitor.js'
import { BRIDGE_SLACK_MS, GAP_AFTER_MS, resetTrackingWatch, watchBeatTracking } from '../src/beats/tracking.js'
import { setBeatPlatformCheckForTests } from '../src/beats/platform-checks.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, randomWallet, testApp, tokenFor, type TestUser } from './helpers/factories.js'

const M = 60_000
const S = 1_000

/** LIV-252: stretches of a BEAT no Virvi server watched are recorded, shown to the host, and bridged for those here on both sides. */
describe('BEAT tracking gaps', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let host: TestUser
  let sceneId: string
  const prevBeats = config.beats
  /** The BEAT's start; tests move "now" from here. */
  const T0 = new Date('2026-12-05T19:00:00Z')
  const t = (ms: number) => new Date(T0.getTime() + ms)

  beforeEach(async () => {
    await resetDb()
    resetTrackingWatch()
    ;(config as any).beats = { ...config.beats, enabled: true, chain: 'polygon' }
    setBeatPlatformCheckForTests('decentraland', async () => true)
    app = await testApp()
    host = await createUser({ wallet: randomWallet() })
    sceneId = (await createScene(host, 'Hall')).scene.id
    // Virvi has been watching since well before these BEATs
    await db.insert(systemFlags).values({ key: 'beat_tracking_since', setAt: t(-24 * 60 * M) })
  })
  afterEach(async () => {
    ;(config as any).beats = prevBeats
    setBeatPlatformCheckForTests('decentraland', undefined)
    await app.close()
  })

  let tokenSeq = 900
  async function seed(over: Partial<typeof beats.$inferInsert> = {}) {
    const [b] = await db.insert(beats).values({
      chain: 'polygon', ownerUserId: host.id, name: 'Opening night', description: '', imageUrl: 'https://cdn.example/b.png',
      tokenId: tokenSeq++, status: 'live', minPresentSeconds: 3600, supplyCap: 100, startsAt: T0, endsAt: t(120 * M), ...over,
    }).returning()
    await db.insert(beatScenes).values({ beatId: b.id, sceneId })
    return b
  }
  const gaps = async (beatId: string) => (await db.select().from(beatTrackingGaps).where(eq(beatTrackingGaps.beatId, beatId)))
    .map((g) => [g.startedAt.getTime() - T0.getTime(), g.endedAt.getTime() - T0.getTime()])

  it('records a stretch no server watched, once, and none while watched every half minute', async () => {
    const b = await seed()
    for (let i = 0; i <= 10; i++) await watchBeatTracking(t(i * 30 * S))
    expect(await gaps(b.id)).toEqual([])
    // Down from 5:00 to 12:00, then two servers both notice
    await watchBeatTracking(t(12 * M))
    await watchBeatTracking(t(12 * M))
    expect(await gaps(b.id)).toEqual([[5 * M, 12 * M]])
    // A short hiccup (a minute) isn't a gap
    await watchBeatTracking(t(13 * M))
    expect(await gaps(b.id)).toHaveLength(1)
  })

  it("records a gap that runs past the end, never one from before the BEAT or from before Virvi watched, and not for a draft", async () => {
    const b = await seed({ endsAt: t(30 * M) })
    await watchBeatTracking(t(0))
    await watchBeatTracking(t(10 * M))
    expect(await gaps(b.id)).toEqual([[0, 10 * M]])
    // Watched until 20:00, then down until well after the end: the gap stops at the end, and the BEAT is done being watched
    for (let s = 10 * 60 + 30; s <= 20 * 60; s += 30) await watchBeatTracking(t(s * S))
    await watchBeatTracking(t(50 * M))
    await watchBeatTracking(t(60 * M))
    expect(await gaps(b.id)).toEqual([[0, 10 * M], [20 * M, 30 * M]])

    // Virvi only started watching (this deploy) an hour into a BEAT already on: no gap from before that
    await db.update(systemFlags).set({ setAt: t(60 * M) })
    resetTrackingWatch()
    const old = await seed({ startsAt: t(-60 * M), endsAt: t(120 * M) })
    await watchBeatTracking(t(60 * M + 10 * S))
    expect(await gaps(old.id)).toEqual([])
    const draft = await seed({ status: 'draft', startsAt: t(-60 * M) })
    await watchBeatTracking(t(70 * M))
    expect(await gaps(draft.id)).toEqual([])
  })

  async function present(b: { id: string }, lastSeenAt: Date, seconds: number) {
    const u = await createUser({ wallet: randomWallet() })
    await db.insert(beatClaims).values({ beatId: b.id, userId: u.id, wallet: u.wallet, consentVersion: 1, status: 'present', lastSeenAt, secondsPresent: seconds })
    return u
  }
  const claimOf = async (beatId: string, userId: string) => (await db.select().from(beatClaims).where(and(eq(beatClaims.beatId, beatId), eq(beatClaims.userId, userId))))[0]
  const checkIn = (b: { id: string }, u: TestUser, at: Date) => checkInBeat(sceneId, b.id, { userId: u.id, platform: 'decentraland', ip: '127.0.0.1' }, at)

  it('carries the outage across for a visitor here just before it and back just after, and says so', async () => {
    const b = await seed()
    for (let s = 0; s <= 5 * 60; s += 30) await watchBeatTracking(t(s * S))
    await watchBeatTracking(t(15 * M)) // gap 5:00 to 15:00
    const u = await present(b, t(4 * M + 50 * S), 290)
    await markBeatLive(sceneId, u.id, t(15 * M + 20 * S).getTime()) // their connection came back
    await checkIn(b, u, t(15 * M + 50 * S))
    const c = await claimOf(b.id, u.id)
    // 4:50 → 15:20 carried across (630 s), and 30 s since the reconnect counted as usual
    expect(c.secondsBridged).toBe(630)
    expect(c.secondsPresent).toBe(290 + 630 + 30)
    // Only once: the next check-in counts as normal
    await checkIn(b, u, t(16 * M + 20 * S))
    expect((await claimOf(b.id, u.id)).secondsBridged).toBe(630)

    // The host sees the gap on the BEAT and the bridged time on the claimant
    const as = { authorization: `Bearer ${tokenFor(host)}` }
    const beat = (await app.inject({ method: 'GET', url: `/api/beats/${b.id}`, headers: as })).json()
    expect(beat.trackingGaps).toEqual([{ startedAt: t(5 * M).toISOString(), endedAt: t(15 * M).toISOString() }])
    const claimants = (await app.inject({ method: 'GET', url: `/api/beats/${b.id}/claimants`, headers: as })).json()
    expect(claimants.find((k: any) => k.wallet === u.wallet)?.bridgedSeconds).toBe(630)
  })

  it("carries nothing for someone who left well before the outage, came back long after, or wasn't live", async () => {
    const b = await seed()
    for (let s = 0; s <= 30 * 60; s += 30) await watchBeatTracking(t(s * S))
    await watchBeatTracking(t(40 * M)) // gap 30:00 to 40:00
    const leftEarly = await present(b, t(30 * M - BRIDGE_SLACK_MS - 60 * S), 0)
    await markBeatLive(sceneId, leftEarly.id, t(40 * M).getTime())
    await checkIn(b, leftEarly, t(40 * M + 30 * S))
    expect((await claimOf(b.id, leftEarly.id)).secondsBridged).toBe(0)

    const backLate = await present(b, t(30 * M - 10 * S), 0)
    await markBeatLive(sceneId, backLate.id, t(40 * M + BRIDGE_SLACK_MS + 60 * S).getTime())
    await checkIn(b, backLate, t(40 * M + BRIDGE_SLACK_MS + 90 * S))
    expect((await claimOf(b.id, backLate.id)).secondsBridged).toBe(0)

    const notLive = await present(b, t(30 * M - 10 * S), 0)
    await clearBeatLive(sceneId, notLive.id)
    await checkIn(b, notLive, t(40 * M + 30 * S))
    expect((await claimOf(b.id, notLive.id)).secondsBridged).toBe(0)
    expect(GAP_AFTER_MS).toBeLessThan(10 * M)
  })
})
