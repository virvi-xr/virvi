import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { openMicSessions, openMicSlots, sceneElements, scenes } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { createElement, createScene, createUser, randomWallet, testApp, tokenFor } from './helpers/factories.js'
import { addGrant, createBooking, createVenue } from '../src/venues/service.js'
import { issueApiKey } from '../src/oauth/keys.js'

const H = 3_600_000
const as = (u: any) => ({ authorization: `Bearer ${tokenFor(u)}` })

describe('LIV-288: Open Mic for Venues & Scenes', () => {
  let app: Awaited<ReturnType<typeof testApp>>

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
  })

  afterEach(() => app.close())

  it('creates recurring Open Mic series, enforces advance sign-up windows & set lengths, promotes waitlist on cancel, and protects secrets', async () => {
    const owner = await createUser({ displayName: 'Host Maya' })
    const p1 = await createUser({ displayName: 'Performer One' })
    const p2 = await createUser({ displayName: 'Performer Two' })
    const p3 = await createUser({ displayName: 'Performer Three' })
    const { scene, preset } = await createScene(owner, 'Acoustic Loft')
    const stageScreen = await createElement(preset.id, { type: 'video', name: 'Main Stage' })

    // 1. Create a weekly series starting 48h out with signups opening 24h before (so closed right now!)
    const futureRes = await app.inject({
      method: 'POST',
      url: `/api/scenes/${scene.id}/open-mic/series`,
      headers: as(owner),
      payload: {
        title: 'Thursday Open Mic',
        frequency: 'weekly',
        startsAt: new Date(Date.now() + 48 * H).toISOString(),
        durationMinutes: 120,
        signupOpensHoursBefore: 24,
        minSetMinutes: 3,
        maxSetMinutes: 15,
        maxSlots: 2,
        targetElementId: stageScreen.id,
      },
    })
    expect(futureRes.statusCode).toBe(201)
    expect(futureRes.json().sessions).toHaveLength(4)
    const futureSessionId = futureRes.json().sessions[0].id

    // Early sign-up is rejected before signupOpensAt
    const tooEarly = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${futureSessionId}/signup`,
      headers: as(p1),
      payload: { stageName: 'Early Bird', requestedMinutes: 10 },
    })
    expect(tooEarly.statusCode).toBe(400)
    expect(tooEarly.json().error).toBe('signup_closed')

    // 2. Create an open session starting in 20 minutes (inside soundcheck window & signups open!)
    const liveRes = await app.inject({
      method: 'POST',
      url: `/api/scenes/${scene.id}/open-mic/series`,
      headers: as(owner),
      payload: {
        title: 'Tonight Open Mic',
        frequency: 'once',
        startsAt: new Date(Date.now() + 20 * 60_000).toISOString(),
        durationMinutes: 90,
        signupOpensHoursBefore: 24,
        minSetMinutes: 5,
        maxSetMinutes: 15,
        maxSlots: 2,
        targetElementId: stageScreen.id,
      },
    })
    expect(liveRes.statusCode).toBe(201)
    const sessionId = liveRes.json().sessions[0].id

    // Set length exceeding maxSetMinutes is rejected
    const tooLong = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/signup`,
      headers: as(p1),
      payload: { stageName: 'DJ One', requestedMinutes: 25 },
    })
    expect(tooLong.statusCode).toBe(400)

    // p1 and p2 fill maxSlots=2; p3 lands on waitlist
    const s1 = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/signup`,
      headers: as(p1),
      payload: { stageName: 'DJ One', setTitle: 'Modular Intro', requestedMinutes: 8 },
    })
    expect(s1.statusCode).toBe(201)
    expect(s1.json().slot.status).toBe('queued')

    // Duplicate sign-up by p1 is refused
    const dup = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/signup`,
      headers: as(p1),
      payload: { stageName: 'DJ One Again', requestedMinutes: 8 },
    })
    expect(dup.statusCode).toBe(409)

    const s2 = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/signup`,
      headers: as(p2),
      payload: { stageName: 'Synth Two', requestedMinutes: 12 },
    })
    expect(s2.statusCode).toBe(201)
    expect(s2.json().slot.status).toBe('queued')

    const s3 = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/signup`,
      headers: as(p3),
      payload: { stageName: 'Vocal Three', requestedMinutes: 6 },
    })
    expect(s3.statusCode).toBe(201)
    expect(s3.json().slot.status).toBe('waitlist')

    // Public lineup NEVER leaks stream keys, playback IDs, or user IDs
    const pub = await app.inject({ method: 'GET', url: `/api/open-mic/sessions/${sessionId}/public` })
    expect(pub.statusCode).toBe(200)
    expect(pub.json().lineup).toHaveLength(3)
    for (const item of pub.json().lineup) {
      expect(item).not.toHaveProperty('streamKey')
      expect(item).not.toHaveProperty('playbackId')
      expect(item).not.toHaveProperty('userId')
    }

    // p2 cancels -> p3 is automatically promoted from waitlist to queued!
    const drop = await app.inject({
      method: 'DELETE',
      url: `/api/open-mic/sessions/${sessionId}/my-slot`,
      headers: as(p2),
    })
    expect(drop.statusCode).toBe(200)
    expect(drop.json().promotedSlotId).toBe(s3.json().slot.id)

    const [p3Row] = await db.select().from(openMicSlots).where(eq(openMicSlots.id, s3.json().slot.id))
    expect(p3Row.status).toBe('queued')
  })

  it('supports multi-key RTMP soundcheck auth, sound crew role comms & cues, live stage switching, countdown controls, and API key blocking', async () => {
    const owner = await createUser({ displayName: 'Venue Owner' })
    const soundTechWallet = randomWallet()
    const soundTech = await createUser({ displayName: 'Audio Sam', wallet: soundTechWallet })
    const p1 = await createUser({ displayName: 'Guitar Ada' })
    const p2 = await createUser({ displayName: 'Beatbox Ben' })
    const { scene, preset } = await createScene(owner, 'Soundstage')
    const stageScreen = await createElement(preset.id, { type: 'video', name: 'Stage Screen' })

    // Give Audio Sam the new `sound` venue crew role via an active booking grant
    const venue = await createVenue({ sceneId: scene.id, name: 'Soundstage', slug: 'soundstage-om', rentableElementIds: [stageScreen.id] })
    const { booking } = await createBooking({
      venueId: venue.id,
      renterUserId: owner.id,
      title: 'Open Mic Night',
      startsAt: new Date(Date.now() + 10 * 60_000),
      endsAt: new Date(Date.now() + 2 * H),
      createdByUserId: owner.id,
    })
    const soundGrant = await addGrant({
      bookingId: booking.id,
      walletAddress: soundTechWallet,
      role: 'sound',
      grantedByUserId: owner.id,
    })
    expect(soundGrant.role).toBe('sound')
    expect(soundGrant.scopes).toContain('audio')

    // Create open mic session
    const created = await app.inject({
      method: 'POST',
      url: `/api/scenes/${scene.id}/open-mic/series`,
      headers: as(owner),
      payload: {
        title: 'Friday Live Open Mic',
        frequency: 'once',
        startsAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        signupOpensHoursBefore: 24,
        maxSetMinutes: 15,
        targetElementId: stageScreen.id,
      },
    })
    expect(created.statusCode).toBe(201)
    const sessionId = created.json().sessions[0].id

    // Performers sign up
    const s1 = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/signup`,
      headers: as(p1),
      payload: { stageName: 'Guitar Ada', setTitle: 'Acoustic Set', requestedMinutes: 10 },
    })
    const slot1Id = s1.json().slot.id
    const s2 = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/signup`,
      headers: as(p2),
      payload: { stageName: 'Beatbox Ben', requestedMinutes: 5 },
    })
    const slot2Id = s2.json().slot.id

    // API keys cannot access backstage or crew endpoints
    const { rawKey } = await issueApiKey({ userId: owner.id, orgId: null, name: 'Bot', access: 'full', sceneIds: [] })
    const keyRefused = await app.inject({
      method: 'GET',
      url: `/api/open-mic/sessions/${sessionId}/console`,
      headers: { authorization: `Bearer ${rawKey}` },
    })
    expect(keyRefused.statusCode).toBe(403)

    // Performer 1 opens Backstage -> receives private stream key + preview HLS URL with private, no-store
    const bs1 = await app.inject({
      method: 'GET',
      url: `/api/open-mic/sessions/${sessionId}/backstage`,
      headers: as(p1),
    })
    expect(bs1.statusCode).toBe(200)
    expect(bs1.headers['cache-control']).toBe('private, no-store')
    const p1StreamKey = bs1.json().mySlot.streaming.streamKey as string
    expect(p1StreamKey).toMatch(/^om_[0-9a-f]{32}$/)
    expect(bs1.json().mySlot.streaming.previewPlaylistUrl).toContain('/playlist.m3u8')

    // Multi-key streaming server authorizes p1's stream key & reports ingest testing via webhook
    const authRes = await app.inject({
      method: 'POST',
      url: '/api/streaming/authorize',
      payload: { streamKey: p1StreamKey },
    })
    expect(authRes.statusCode).toBe(200)
    expect(authRes.json().playbackId).toMatch(/^omp_/)

    const whLive = await app.inject({
      method: 'POST',
      url: '/api/streaming/webhook',
      payload: { streamKey: p1StreamKey, status: 'live' },
    })
    expect(whLive.statusCode).toBe(200)

    // Sound tech (`sound` role!) opens Crew Console, sees p1 testing, marks Soundcheck Passed, and sends a 1-click cue directly to p1
    const crewConsole = await app.inject({
      method: 'GET',
      url: `/api/open-mic/sessions/${sessionId}/console`,
      headers: as(soundTech),
    })
    expect(crewConsole.statusCode).toBe(200)
    expect(crewConsole.json().crewRole).toBe('sound')
    const slot1Console = crewConsole.json().slots.find((s: any) => s.id === slot1Id)
    expect(slot1Console.ingestStatus).toBe('testing')

    const passSc = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/slots/${slot1Id}/soundcheck`,
      headers: as(soundTech),
      payload: { passed: true, moveOnDeck: true },
    })
    expect(passSc.statusCode).toBe(200)
    expect(passSc.json().slot.soundcheckPassed).toBe(true)

    const cueRes = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/messages`,
      headers: as(soundTech),
      payload: { slotId: slot1Id, kind: 'cue', cueCode: 'audio_good' },
    })
    expect(cueRes.statusCode).toBe(201)
    expect(cueRes.json().message.kind).toBe('cue')

    // Performer 1 sees their direct cue; Performer 2 MUST NOT see Performer 1's private cue!
    const bs1Msgs = (await app.inject({ method: 'GET', url: `/api/open-mic/sessions/${sessionId}/backstage`, headers: as(p1) })).json().messages
    expect(bs1Msgs).toHaveLength(1)
    expect(bs1Msgs[0].cueCode).toBe('audio_good')

    const bs2Msgs = (await app.inject({ method: 'GET', url: `/api/open-mic/sessions/${sessionId}/backstage`, headers: as(p2) })).json().messages
    expect(bs2Msgs).toHaveLength(0)

    // Performer cannot send stage cues (403), but CAN reply with chat
    const performerCue = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/messages`,
      headers: as(p1),
      payload: { kind: 'cue', cueCode: 'wrap_up' },
    })
    expect(performerCue.statusCode).toBe(403)
    expect(performerCue.json().error).toBe('crew_only')
    const performerChat = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/messages`,
      headers: as(p1),
      payload: { kind: 'chat', body: 'Thanks Sam, ready whenever you are!' },
    })
    expect(performerChat.statusCode).toBe(201)
    expect(performerChat.json().message.senderRole).toBe('performer')

    // Sound tech cuts Performer 1 LIVE -> switches target stage screen HLS URL + starts countdown!
    const goLive1 = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/slots/${slot1Id}/go-live`,
      headers: as(soundTech),
    })
    expect(goLive1.statusCode).toBe(200)
    expect(goLive1.json().slot.status).toBe('live')
    expect(goLive1.json().slot.liveEndsAt).toBeTruthy()

    const [updatedScreen] = await db.select().from(sceneElements).where(eq(sceneElements.id, stageScreen.id))
    expect((updatedScreen.properties as any).src).toContain('/playlist.m3u8')

    // Sound tech extends live set (+5 min), pauses, resumes
    const beforeEnd = Date.parse(goLive1.json().slot.liveEndsAt)
    const ext = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/timer`,
      headers: as(soundTech),
      payload: { action: 'extend', minutes: 5 },
    })
    expect(ext.statusCode).toBe(200)
    expect(Date.parse(ext.json().liveEndsAt)).toBeGreaterThanOrEqual(beforeEnd + 5 * 60_000 - 1000)

    const paused = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/timer`,
      headers: as(soundTech),
      payload: { action: 'pause' },
    })
    expect(paused.statusCode).toBe(200)
    expect(paused.json().pausedRemainingSeconds).toBeGreaterThan(0)

    // Cut Performer 2 LIVE -> Performer 1 is completed and their old streamKey is revoked!
    const goLive2 = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/slots/${slot2Id}/go-live`,
      headers: as(soundTech),
    })
    expect(goLive2.statusCode).toBe(200)

    const revokedAuth = await app.inject({
      method: 'POST',
      url: '/api/streaming/authorize',
      payload: { streamKey: p1StreamKey },
    })
    expect(revokedAuth.statusCode).toBe(403)
  })

  it('hardens targetElementId against cross-scene IDOR, gates stream keys on approval, and cleans up live slots on skip/end', async () => {
    const ownerA = await createUser({ displayName: 'Owner A' })
    const ownerB = await createUser({ displayName: 'Owner B' })
    const performer = await createUser({ displayName: 'Performer Z' })
    const { scene: sceneA } = await createScene(ownerA, 'Venue A')
    const { preset: presetB } = await createScene(ownerB, 'Venue B')
    const foreignScreen = await createElement(presetB.id, { type: 'video', name: 'Foreign Stage' })

    // Even if Scene A has no activePresetId, binding a video screen from Scene B MUST fail (400)
    await db.update(scenes).set({ activePresetId: null }).where(eq(scenes.id, sceneA.id))
    const idorRes = await app.inject({
      method: 'POST',
      url: `/api/scenes/${sceneA.id}/open-mic/series`,
      headers: as(ownerA),
      payload: {
        title: 'Cross-Scene Attempt',
        startsAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        targetElementId: foreignScreen.id,
      },
    })
    expect(idorRes.statusCode).toBe(400)
    expect(idorRes.json().error).toBe('invalid_target_element')

    // Approval-gated session: unapproved performer must NOT receive a stream key until approved
    const created = await app.inject({
      method: 'POST',
      url: `/api/scenes/${sceneA.id}/open-mic/series`,
      headers: as(ownerA),
      payload: {
        title: 'Curated Open Mic',
        startsAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        requireApproval: true,
      },
    })
    expect(created.statusCode).toBe(201)
    const sessionId = created.json().sessions[0].id

    const signup = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/signup`,
      headers: as(performer),
      payload: { stageName: 'Performer Z', requestedMinutes: 10 },
    })
    expect(signup.statusCode).toBe(201)
    const slotId = signup.json().slot.id
    expect(signup.json().slot.approved).toBe(false)

    const bsPending = await app.inject({
      method: 'GET',
      url: `/api/open-mic/sessions/${sessionId}/backstage`,
      headers: as(performer),
    })
    expect(bsPending.statusCode).toBe(200)
    expect(bsPending.json().mySlot.streaming).toBeNull()

    // Approve slot -> stream key is minted and RTMP auth succeeds
    const approve = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/slots/${slotId}/status`,
      headers: as(ownerA),
      payload: { approved: true },
    })
    expect(approve.statusCode).toBe(200)
    const bsApproved = await app.inject({
      method: 'GET',
      url: `/api/open-mic/sessions/${sessionId}/backstage`,
      headers: as(performer),
    })
    const key = bsApproved.json().mySlot.streaming?.streamKey as string
    expect(key).toMatch(/^om_/)

    // Go live, then end the session -> live slot transitions to completed, activeSlot clears, key revoked
    const live = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/slots/${slotId}/go-live`,
      headers: as(ownerA),
    })
    expect(live.statusCode).toBe(200)

    const ended = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/status`,
      headers: as(ownerA),
      payload: { status: 'ended' },
    })
    expect(ended.statusCode).toBe(200)

    const pubAfter = await app.inject({ method: 'GET', url: `/api/open-mic/sessions/${sessionId}/public` })
    expect(pubAfter.json().activeSlot).toBeNull()
    expect(pubAfter.json().lineup[0].status).toBe('completed')

    const [sessRow] = await db.select().from(openMicSessions).where(eq(openMicSessions.id, sessionId))
    expect(sessRow.activeSlotId).toBeNull()

    const authAfterEnd = await app.inject({
      method: 'POST',
      url: '/api/streaming/authorize',
      payload: { streamKey: key },
    })
    expect(authAfterEnd.statusCode).toBe(403)
  })
})
