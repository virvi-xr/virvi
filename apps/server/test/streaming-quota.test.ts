import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { notifications, streamHourCredits, streamingServers, streamingSessions, subscriptions, users } from '../src/db/schema.js'
import { config } from '../src/config.js'
import {
  LIVE_STREAM_GRACE_MINUTES,
  canAuthorizeStream,
  grantStreamPackMinutes,
  settleEndedStreamSession,
  streamingQuotaStatus,
  sweepLiveStreamingQuotas,
} from '../src/streaming/quota.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'
import { noteSuspension, resetSuspensions } from '../src/auth/suspensions.js'

const WEBHOOK_KEY = 'test-streaming-quota-secret'

async function makeStream(ownerId: string, streamKey: string, status: 'ready' | 'live' | 'offline' = 'ready') {
  const [row] = await db.insert(streamingServers).values({
    ownerId,
    name: `Stream ${streamKey}`,
    status,
    streamKey,
    playbackId: `pb_${streamKey}`,
    rtmpUrl: `rtmp://ingest.virvi.io/live/${streamKey}`,
    hlsPlaylistUrl: `https://live.virvi.io/streams/pb_${streamKey}/playlist.m3u8`,
  }).returning()
  return row
}

describe('streaming hours & concurrency enforcement (LIV-176)', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  const prevUnlocked = config.allFeaturesUnlocked
  const prevMax = process.env.STREAMING_MAX_CONCURRENT

  beforeEach(async () => {
    await resetDb()
    resetSuspensions()
    ;(config as any).allFeaturesUnlocked = false
    process.env.STREAMING_WEBHOOK_KEY = WEBHOOK_KEY
    process.env.STREAMING_MAX_CONCURRENT = '2'
    app = await testApp()
  })

  afterEach(async () => {
    ;(config as any).allFeaturesUnlocked = prevUnlocked
    delete process.env.STREAMING_WEBHOOK_KEY
    if (prevMax === undefined) delete process.env.STREAMING_MAX_CONCURRENT
    else process.env.STREAMING_MAX_CONCURRENT = prevMax
    await app.close()
  })

  it('refuses free users on /api/streaming/authorize in cloud mode with upgrade_required', async () => {
    const freeUser = await createUser()
    await makeStream(freeUser.id, 'free_k1')

    const res = await app.inject({
      method: 'POST',
      url: '/api/streaming/authorize',
      headers: { 'x-webhook-key': WEBHOOK_KEY },
      payload: { streamKey: 'free_k1' },
    })
    expect(res.statusCode).toBe(403)
    expect(res.json()).toMatchObject({
      error: 'upgrade_required',
      requiredAddon: 'addon_streaming',
    })
  })

  it('enforces per-billing-period streaming minutes and ignores sessions from earlier periods', async () => {
    const creator = await createUser()
    const periodStart = new Date('2026-12-01T00:00:00Z')
    await db.insert(subscriptions).values({
      userId: creator.id,
      tier: 'creator', // 1000 minutes
      status: 'active',
      stripeSubscriptionId: 'sub_stream_1',
      currentPeriodStart: periodStart,
    })
    const server = await makeStream(creator.id, 'creator_k1')

    // Old session before periodStart (2000 min) must NOT count
    await db.insert(streamingSessions).values({
      serverId: server.id,
      startedAt: new Date('2026-11-15T00:00:00Z'),
      endedAt: new Date('2026-11-16T09:20:00Z'),
      durationSeconds: 2000 * 60,
    })

    // 850 min in current period -> allowed with warning80
    await db.insert(streamingSessions).values({
      serverId: server.id,
      startedAt: new Date('2026-12-02T10:00:00Z'),
      endedAt: new Date('2026-12-03T00:10:00Z'),
      durationSeconds: 850 * 60,
    })

    const now = new Date('2026-12-05T12:00:00Z')
    const okDecision = await canAuthorizeStream(creator.id, server.id, now)
    expect(okDecision).toEqual({ ok: true, warning80: true, remainingMinutes: 150 })

    // GET /api/streaming/quota reports exact usage
    const qRes = await app.inject({
      method: 'GET',
      url: '/api/streaming/quota',
      headers: { authorization: `Bearer ${tokenFor(creator)}` },
    })
    expect(qRes.statusCode).toBe(200)
    expect(qRes.json()).toMatchObject({
      unlimited: false,
      streamingAllowed: true,
      limitMinutes: 1000,
      usedMinutes: 850,
      remainingMinutes: 150,
      pctUsed: 85,
    })

    // Another 150 min exhausts the 1000-min allowance -> 403 stream_hours_exhausted
    await db.insert(streamingSessions).values({
      serverId: server.id,
      startedAt: new Date('2026-12-04T10:00:00Z'),
      endedAt: new Date('2026-12-04T12:30:00Z'),
      durationSeconds: 150 * 60,
    })

    const refused = await app.inject({
      method: 'POST',
      url: '/api/streaming/authorize',
      headers: { 'x-webhook-key': WEBHOOK_KEY },
      payload: { streamKey: 'creator_k1' },
    })
    expect(refused.statusCode).toBe(403)
    expect(refused.json()).toMatchObject({
      error: 'stream_hours_exhausted',
      usedMinutes: 1000,
      limitMinutes: 1000,
    })
  })

  it('enforces global concurrent stream cap while allowing reconnects of already-live streams and admin bypass', async () => {
    const u1 = await createUser()
    const u2 = await createUser()
    const u3 = await createUser()
    const admin = await createUser({ role: 'admin' })
    for (const u of [u1, u2, u3]) {
      await db.insert(subscriptions).values({
        userId: u.id,
        tier: 'studio',
        status: 'active',
        stripeSubscriptionId: `sub_${u.id}`,
      })
    }

    const s1 = await makeStream(u1.id, 'live_1', 'live')
    await makeStream(u2.id, 'live_2', 'live')
    await makeStream(u3.id, 'ready_3', 'ready')
    await makeStream(admin.id, 'admin_k', 'ready')

    // 2 streams are already live (cap = 2): third stream is refused with concurrency_limit
    const refused = await app.inject({
      method: 'POST',
      url: '/api/streaming/authorize',
      headers: { 'x-webhook-key': WEBHOOK_KEY },
      payload: { streamKey: 'ready_3' },
    })
    expect(refused.statusCode).toBe(403)
    expect(refused.json()).toMatchObject({
      error: 'concurrency_limit',
      liveConcurrent: 2,
      maxConcurrent: 2,
    })

    // Reconnecting an already-live stream (s1) is allowed (only 1 *other* live stream)
    const reconnect = await app.inject({
      method: 'POST',
      url: '/api/streaming/authorize',
      headers: { 'x-webhook-key': WEBHOOK_KEY },
      payload: { streamKey: s1.streamKey },
    })
    expect(reconnect.statusCode).toBe(200)
    expect(reconnect.json()).toEqual({ ok: true, playbackId: s1.playbackId })

    // Admins always bypass
    const adminRes = await app.inject({
      method: 'POST',
      url: '/api/streaming/authorize',
      headers: { 'x-webhook-key': WEBHOOK_KEY },
      payload: { streamKey: 'admin_k' },
    })
    expect(adminRes.statusCode).toBe(200)

    // Self-hosted mode unlocks everything
    ;(config as any).allFeaturesUnlocked = true
    expect((await streamingQuotaStatus(u3.id)).unlimited).toBe(true)
    const selfHostedRes = await app.inject({
      method: 'POST',
      url: '/api/streaming/authorize',
      headers: { 'x-webhook-key': WEBHOOK_KEY },
      payload: { streamKey: 'ready_3' },
    })
    expect(selfHostedRes.statusCode).toBe(200)
  })

  it('carries over stream_hour_credits pack balance past period allowance, deducts overage, and sends deduplicated 80%/100% notices', async () => {
    const creator = await createUser()
    const periodStart = new Date('2026-12-01T00:00:00Z')
    await db.insert(subscriptions).values({
      userId: creator.id,
      tier: 'creator', // 1000 minutes
      status: 'active',
      stripeSubscriptionId: 'sub_pack_1',
      currentPeriodStart: periodStart,
    })
    const server = await makeStream(creator.id, 'pack_k1')

    // 850 min used -> settling sends one 80% warning notice (deduplicated on repeat)
    await db.insert(streamingSessions).values({
      serverId: server.id,
      startedAt: new Date('2026-12-02T10:00:00Z'),
      endedAt: new Date('2026-12-03T00:10:00Z'),
      durationSeconds: 850 * 60,
    })
    const now = new Date('2026-12-05T12:00:00Z')
    await settleEndedStreamSession(creator.id, 850 * 60, now)
    await settleEndedStreamSession(creator.id, 10 * 60, now)
    const after80 = await db.select().from(notifications).where(eq(notifications.userId, creator.id))
    expect(after80.filter((n) => n.kind === 'streaming_meter_warning')).toHaveLength(1)

    // Add 120 min pack balance and push period usage to 1050 min (50 min overage)
    expect(await grantStreamPackMinutes(creator.id, 120)).toBe(120)
    await db.insert(streamingSessions).values({
      serverId: server.id,
      startedAt: new Date('2026-12-05T08:00:00Z'),
      endedAt: new Date('2026-12-05T11:20:00Z'),
      durationSeconds: 200 * 60,
    })

    // Still authorized because packMinutes = 120 > 0
    const authRes = await app.inject({
      method: 'POST',
      url: '/api/streaming/authorize',
      headers: { 'x-webhook-key': WEBHOOK_KEY },
      payload: { streamKey: 'pack_k1' },
    })
    expect(authRes.statusCode).toBe(200)

    // Settling deducts the 50 min overage from stream_hour_credits (120 -> 70)
    await settleEndedStreamSession(creator.id, 200 * 60, now)
    const [bal] = await db.select().from(streamHourCredits).where(eq(streamHourCredits.userId, creator.id))
    expect(bal.balanceMinutes).toBe(70)

    // Exhaust the remaining 70 pack min -> settling sends 100% notice
    await db.insert(streamingSessions).values({
      serverId: server.id,
      startedAt: new Date('2026-12-05T11:30:00Z'),
      endedAt: new Date('2026-12-05T12:40:00Z'),
      durationSeconds: 70 * 60,
    })
    await settleEndedStreamSession(creator.id, 70 * 60, now)
    const [bal2] = await db.select().from(streamHourCredits).where(eq(streamHourCredits.userId, creator.id))
    expect(bal2.balanceMinutes).toBe(0)
    const after100 = await db.select().from(notifications).where(eq(notifications.userId, creator.id))
    expect(after100.filter((n) => n.kind === 'streaming_meter_exhausted')).toHaveLength(1)
  })

  it('warns live streams in-flight at 80% and grants a grace-period notice at 100% without double-notifying', async () => {
    const creator = await createUser()
    const periodStart = new Date('2026-12-01T00:00:00Z')
    await db.insert(subscriptions).values({
      userId: creator.id,
      tier: 'creator', // 1000 min
      status: 'active',
      stripeSubscriptionId: 'sub_live_sweep_1',
      currentPeriodStart: periodStart,
    })
    const server = await makeStream(creator.id, 'live_sweep_k', 'live')

    // Completed 750 min earlier, plus currently live for 70 min (820 min total = 82%)
    await db.insert(streamingSessions).values([
      {
        serverId: server.id,
        startedAt: new Date('2026-12-02T00:00:00Z'),
        endedAt: new Date('2026-12-02T12:30:00Z'),
        durationSeconds: 750 * 60,
      },
      {
        serverId: server.id,
        startedAt: new Date('2026-12-05T10:00:00Z'),
        endedAt: null,
        durationSeconds: null,
      },
    ])

    expect(await sweepLiveStreamingQuotas(new Date('2026-12-05T11:10:00Z'))).toBe(1)
    expect(await sweepLiveStreamingQuotas(new Date('2026-12-05T11:15:00Z'))).toBe(1)
    const after80 = await db.select().from(notifications).where(eq(notifications.userId, creator.id))
    expect(after80.filter((n) => n.kind === 'streaming_meter_warning')).toHaveLength(1)

    // 4h15m into the live session -> 750 + 255 = 1005 min (>= 1000 min): grace-period 100% notice
    expect(await sweepLiveStreamingQuotas(new Date('2026-12-05T14:15:00Z'))).toBe(1)
    const after100 = await db.select().from(notifications).where(eq(notifications.userId, creator.id))
    const exhausted = after100.filter((n) => n.kind === 'streaming_meter_exhausted')
    expect(exhausted).toHaveLength(1)
    expect((exhausted[0].data as Record<string, unknown>).liveGraceMinutes).toBe(LIVE_STREAM_GRACE_MINUTES)
  })

  it('refuses suspended stream owners on authorize and prevents concurrent duplicate offline webhooks from double-settling credits', async () => {
    const creator = await createUser()
    await db.insert(subscriptions).values({
      userId: creator.id,
      tier: 'creator',
      status: 'active',
      stripeSubscriptionId: 'sub_stream_sec_1',
      currentPeriodStart: new Date(Date.now() - 86_400_000),
    })
    const server = await makeStream(creator.id, 'sec_k1', 'live')
    // Already used 1000 min + bought 100 pack min
    await db.insert(streamingSessions).values([
      {
        serverId: server.id,
        startedAt: new Date(Date.now() - 20 * 3600_000),
        endedAt: new Date(Date.now() - 3 * 3600_000),
        durationSeconds: 1000 * 60,
      },
      {
        serverId: server.id,
        startedAt: new Date(Date.now() - 30 * 60_000), // 30-min live session
        endedAt: null,
        durationSeconds: null,
      },
    ])
    await grantStreamPackMinutes(creator.id, 100)

    // Two simultaneous offline webhooks must only deduct 30 min ONCE (leaving 70, NOT 40)
    const [w1, w2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/streaming/webhook',
        headers: { 'x-webhook-key': WEBHOOK_KEY },
        payload: { streamKey: 'sec_k1', status: 'offline' },
      }),
      app.inject({
        method: 'POST',
        url: '/api/streaming/webhook',
        headers: { 'x-webhook-key': WEBHOOK_KEY },
        payload: { streamKey: 'sec_k1', status: 'offline' },
      }),
    ])
    expect(w1.statusCode).toBe(200)
    expect(w2.statusCode).toBe(200)
    const [bal] = await db.select().from(streamHourCredits).where(eq(streamHourCredits.userId, creator.id))
    expect(bal.balanceMinutes).toBe(70)

    // Suspended owner is immediately refused on /api/streaming/authorize
    await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, creator.id))
    noteSuspension(creator.id, true)
    const refused = await app.inject({
      method: 'POST',
      url: '/api/streaming/authorize',
      headers: { 'x-webhook-key': WEBHOOK_KEY },
      payload: { streamKey: 'sec_k1' },
    })
    expect(refused.statusCode).toBe(403)
    expect(refused.json().error).toBe('account_suspended')
  })
})
