import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { events, eventSceneLinks, hyperfyPairings, hyperfyWorlds, openMicSeries, openMicSessions, openMicSlots, sceneElements, scenes, users } from '../src/db/schema.js'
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

  it('supports in-world Decentraland & Hyperfy HUD scene passes, public active snapshot, and cross-scene isolation', async () => {
    const host = await createUser({ name: 'HUD Host', wallet: randomWallet() })
    const performer = await createUser({ name: 'HUD Performer', wallet: randomWallet() })
    const { scene: sceneA } = await createScene(host, 'Stage A')
    const { scene: sceneB } = await createScene(host, 'Stage B')

    const dclHostPass = { authorization: `Bearer ${tokenFor(host, { kind: 'scene', sceneId: sceneA.id })}` }
    const dclOtherScenePass = { authorization: `Bearer ${tokenFor(host, { kind: 'scene', sceneId: sceneB.id })}` }
    const dclPerformerPass = { authorization: `Bearer ${tokenFor(performer, { kind: 'scene', sceneId: sceneA.id })}` }
    const studioPass = { authorization: `Bearer ${tokenFor(host, { kind: 'scene', via: 'studio', sceneId: null })}` }

    // Create a live Hyperfy pairing bound to sceneA so a Hyperfy HUD pass is genuinely verified
    const [world] = await db.insert(hyperfyWorlds).values({
      sceneId: sceneA.id,
      ownerId: host.id,
      name: 'Hyperfy Club',
      keyHash: 'h_openmic_test_' + crypto.randomUUID(),
      keyPrefix: 'h_om',
    }).returning()
    const [pairing] = await db.insert(hyperfyPairings).values({
      worldId: world.id,
      userId: host.id,
      secretHash: 'test-secret-hash',
      status: 'claimed',
      codeExpiresAt: new Date(Date.now() + H),
      expiresAt: new Date(Date.now() + 24 * H),
    }).returning()
    const hyperfyHostPass = {
      authorization: `Bearer ${tokenFor(host, { kind: 'scene', sceneId: sceneA.id, via: 'hyperfy', pairingId: pairing.id, worldId: world.id })}`,
    }

    // Before any session exists, public active endpoint returns { openMic: null }
    const emptyActive = await app.inject({ method: 'GET', url: `/api/scenes/${sceneA.id}/open-mic/active` })
    expect(emptyActive.statusCode).toBe(200)
    expect(emptyActive.json()).toEqual({ openMic: null })

    // Studio passes and API keys are rejected (403)
    const studioDenied = await app.inject({ method: 'GET', url: `/api/scenes/${sceneA.id}/open-mic`, headers: studioPass })
    expect(studioDenied.statusCode).toBe(403)
    const { rawKey } = await issueApiKey({ userId: host.id, orgId: null, name: 'Open Mic Test Key', access: 'full', sceneIds: [] })
    const keyDenied = await app.inject({ method: 'GET', url: `/api/scenes/${sceneA.id}/open-mic`, headers: { authorization: `Bearer ${rawKey}` } })
    expect(keyDenied.statusCode).toBe(403)

    // Cross-scene pass (bound to sceneB) is rejected on sceneA
    const crossList = await app.inject({ method: 'GET', url: `/api/scenes/${sceneA.id}/open-mic`, headers: dclOtherScenePass })
    expect(crossList.statusCode).toBe(403)

    // Host starts an Open Mic session straight from the Decentraland HUD scene pass
    const created = await app.inject({
      method: 'POST',
      url: `/api/scenes/${sceneA.id}/open-mic/series`,
      headers: dclHostPass,
      payload: {
        title: 'In-World Open Mic',
        frequency: 'once',
        startsAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        durationMinutes: 120,
        maxSetMinutes: 10,
        minSetMinutes: 3,
        defaultSetMinutes: 5,
        signupClosesAtStart: false,
        requireApproval: false,
        occurrenceCount: 1,
      },
    })
    expect(created.statusCode).toBe(201)
    const sessionId = created.json().sessions[0].id as string

    // Hyperfy HUD pass can list sessions and open soundcheck
    const hyperfyList = await app.inject({ method: 'GET', url: `/api/scenes/${sceneA.id}/open-mic`, headers: hyperfyHostPass })
    expect(hyperfyList.statusCode).toBe(200)
    expect(hyperfyList.json().sessions).toHaveLength(1)

    const openSc = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/status`,
      headers: hyperfyHostPass,
      payload: { status: 'soundcheck' },
    })
    expect(openSc.statusCode).toBe(200)

    // Cross-scene pass cannot access session console or status
    const crossConsole = await app.inject({
      method: 'GET',
      url: `/api/open-mic/sessions/${sessionId}/console`,
      headers: dclOtherScenePass,
    })
    expect(crossConsole.statusCode).toBe(403)

    // Performer signs up from the Decentraland in-world Open Mic card (scene pass)
    const signup = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/signup`,
      headers: dclPerformerPass,
      payload: { stageName: 'DJ Orbit', setTitle: 'Synth Jam', requestedMinutes: 5 },
    })
    expect(signup.statusCode).toBe(201)
    const slotId = signup.json().slot.id as string

    // Performer can read their backstage pass and send chat, but CANNOT open crew console (403)
    const performerConsole = await app.inject({
      method: 'GET',
      url: `/api/open-mic/sessions/${sessionId}/console`,
      headers: dclPerformerPass,
    })
    expect(performerConsole.statusCode).toBe(403)

    const backstage = await app.inject({
      method: 'GET',
      url: `/api/open-mic/sessions/${sessionId}/backstage`,
      headers: dclPerformerPass,
    })
    expect(backstage.statusCode).toBe(200)
    expect(backstage.json().mySlot.stageName).toBe('DJ Orbit')

    // Hyperfy HUD crew marks soundcheck passed, sends cue, cuts live, and extends timer
    const scPass = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/slots/${slotId}/soundcheck`,
      headers: hyperfyHostPass,
      payload: { passed: true },
    })
    expect(scPass.statusCode).toBe(200)

    const cue = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/messages`,
      headers: hyperfyHostPass,
      payload: { slotId, kind: 'cue', cueCode: 'audio_good' },
    })
    expect(cue.statusCode).toBe(201)

    const goLive = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/slots/${slotId}/go-live`,
      headers: dclHostPass,
    })
    expect(goLive.statusCode).toBe(200)

    const extend = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/timer`,
      headers: hyperfyHostPass,
      payload: { action: 'extend', minutes: 2 },
    })
    expect(extend.statusCode).toBe(200)

    // Public active endpoint returns live slot, lineup, and serverNow — never leaking streamKey or walletAddress
    const active = await app.inject({ method: 'GET', url: `/api/scenes/${sceneA.id}/open-mic/active` })
    expect(active.statusCode).toBe(200)
    const snap = active.json().openMic
    expect(snap).toBeTruthy()
    expect(snap.session.id).toBe(sessionId)
    expect(snap.liveSlot?.stageName).toBe('DJ Orbit')
    expect(snap.liveSlot?.liveEndsAt).toBeTruthy()
    expect(snap.serverNow).toBeTruthy()
    expect(JSON.stringify(snap)).not.toContain('om_')
    expect(JSON.stringify(snap)).not.toContain(performer.wallet!)
  })

  it('hides public Open Mic views and blocks signups when the scene is deleted or its owner is suspended', async () => {
    const owner = await createUser({ displayName: 'Venue Host' })
    const performer = await createUser({ displayName: 'New Artist' })
    const { scene } = await createScene(owner, 'Soundstage')

    const created = await app.inject({
      method: 'POST',
      url: `/api/scenes/${scene.id}/open-mic/series`,
      headers: as(owner),
      payload: {
        title: 'Friday Jam',
        startsAt: new Date(Date.now() + 30 * 60_000).toISOString(),
        durationMinutes: 120,
        signupOpensHoursBefore: 24,
        frequency: 'once',
      },
    })
    expect(created.statusCode).toBe(201)
    const sessionId = created.json().sessions[0].id as string

    // Active before suspension
    expect((await app.inject({ method: 'GET', url: `/api/open-mic/sessions/${sessionId}/public` })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}/open-mic/active` })).json().openMic).toBeTruthy()

    // Owner suspended -> public session 404, active snapshot null, signup 404
    await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, owner.id))
    expect((await app.inject({ method: 'GET', url: `/api/open-mic/sessions/${sessionId}/public` })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}/open-mic/active` })).json().openMic).toBeNull()
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/open-mic/sessions/${sessionId}/signup`,
          headers: as(performer),
          payload: { stageName: 'New Artist', requestedMinutes: 10 },
        })
      ).statusCode,
    ).toBe(404)

    // Unsuspend owner, soft-delete scene -> still hidden and signup blocked
    await db.update(users).set({ suspendedAt: null }).where(eq(users.id, owner.id))
    await db.update(scenes).set({ deletedAt: new Date() }).where(eq(scenes.id, scene.id))
    expect((await app.inject({ method: 'GET', url: `/api/open-mic/sessions/${sessionId}/public` })).statusCode).toBe(404)
    const deletedActive = await app.inject({ method: 'GET', url: `/api/scenes/${scene.id}/open-mic/active` })
    expect(deletedActive.statusCode === 404 || deletedActive.json().openMic === null).toBe(true)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/open-mic/sessions/${sessionId}/signup`,
          headers: as(performer),
          payload: { stageName: 'New Artist', requestedMinutes: 10 },
        })
      ).statusCode,
    ).toBe(404)
  })

  it('deletes an Open Mic series together with its sessions and auto-created calendar events, and cleans up event on single-session cancel', async () => {
    const owner = await createUser({ displayName: 'The Silt Host' })
    const stranger = await createUser({ displayName: 'Random Visitor' })
    const { scene } = await createScene(owner, 'The Silt')

    // Create two weekly series on the same scene (reproducing the dual-series situation)
    const dupRes = await app.inject({
      method: 'POST',
      url: `/api/scenes/${scene.id}/open-mic/series`,
      headers: as(owner),
      payload: {
        title: 'The Silt Open Mic',
        frequency: 'weekly',
        startsAt: new Date(Date.now() + 24 * H).toISOString(),
        durationMinutes: 120,
      },
    })
    expect(dupRes.statusCode).toBe(201)
    const dupSeriesId = dupRes.json().series.id as string
    const dupEventIds = (dupRes.json().sessions as Array<{ eventId: string }>).map((s) => s.eventId)
    expect(dupEventIds).toHaveLength(4)

    const keepRes = await app.inject({
      method: 'POST',
      url: `/api/scenes/${scene.id}/open-mic/series`,
      headers: as(owner),
      payload: {
        title: 'Open Mic @ The Silt',
        description: 'Anything welcome!',
        frequency: 'weekly',
        startsAt: new Date(Date.now() + 72 * H).toISOString(),
        durationMinutes: 120,
      },
    })
    expect(keepRes.statusCode).toBe(201)
    const keepSeriesId = keepRes.json().series.id as string
    const keepSessions = keepRes.json().sessions as Array<{ id: string; eventId: string }>
    expect(keepSessions).toHaveLength(4)

    // Stranger cannot delete the series
    const forbidden = await app.inject({
      method: 'DELETE',
      url: `/api/open-mic/series/${dupSeriesId}`,
      headers: as(stranger),
    })
    expect(forbidden.statusCode).toBe(403)

    // Owner deletes the duplicate series -> removes its 4 sessions and 4 auto-created events, leaving keepSeries intact
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/open-mic/series/${dupSeriesId}`,
      headers: as(owner),
    })
    expect(delRes.statusCode).toBe(200)
    expect(delRes.json()).toEqual({
      deleted: true,
      seriesId: dupSeriesId,
      deletedSessions: 4,
      deletedEvents: 4,
    })

    const remainingSeries = await db.select().from(openMicSeries).where(eq(openMicSeries.sceneId, scene.id))
    expect(remainingSeries.map((s) => s.id)).toEqual([keepSeriesId])
    const remainingSessions = await db.select().from(openMicSessions).where(eq(openMicSessions.sceneId, scene.id))
    expect(remainingSessions).toHaveLength(4)
    const remainingLinks = await db.select().from(eventSceneLinks).where(eq(eventSceneLinks.sceneId, scene.id))
    expect(remainingLinks).toHaveLength(4)
    const allEvents = await db.select().from(events)
    expect(allEvents.map((e) => e.id).sort()).toEqual(keepSessions.map((s) => s.eventId).sort())

    // Cancelling one occurrence in the kept series cleans up its linked calendar event without touching the other 3
    const cancelRes = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${keepSessions[0].id}/status`,
      headers: as(owner),
      payload: { status: 'cancelled' },
    })
    expect(cancelRes.statusCode).toBe(200)
    expect(cancelRes.json().session.status).toBe('cancelled')
    expect(cancelRes.json().session.eventId).toBeNull()

    const eventsAfterCancel = await db.select().from(events)
    expect(eventsAfterCancel).toHaveLength(3)
    expect(eventsAfterCancel.some((e) => e.id === keepSessions[0].eventId)).toBe(false)
  })

  it('LIV-305: supports host-marshalled vs self-service Open Mic nights with turn enforcement, auto-advance, overrun recovery, and host override', async () => {
    const owner = await createUser({ name: 'Venue Host' })
    const p1 = await createUser({ name: 'Artist One' })
    const p2 = await createUser({ name: 'Artist Two' })
    const p3 = await createUser({ name: 'Artist Three' })
    const { scene, preset } = await createScene(owner, 'Indie Stage')
    const screen = await createElement(preset.id, { type: 'video', name: 'Main Stage' })

    // 1. Default series is host_marshalled -> performers cannot self-start or self-end
    const hostedRes = await app.inject({
      method: 'POST',
      url: `/api/scenes/${scene.id}/open-mic/series`,
      headers: as(owner),
      payload: {
        title: 'Hosted Open Mic',
        frequency: 'once',
        startsAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        durationMinutes: 120,
        targetElementId: screen.id,
      },
    })
    expect(hostedRes.statusCode).toBe(201)
    expect(hostedRes.json().series.controlMode).toBe('host_marshalled')
    const seriesId = hostedRes.json().series.id as string
    const sessionId = hostedRes.json().sessions[0].id as string

    // Sign up 3 performers
    for (const [u, name] of [[p1, 'Artist One'], [p2, 'Artist Two'], [p3, 'Artist Three']] as const) {
      const s = await app.inject({
        method: 'POST',
        url: `/api/open-mic/sessions/${sessionId}/signup`,
        headers: as(u),
        payload: { stageName: name, requestedMinutes: 10 },
      })
      expect(s.statusCode).toBe(201)
    }

    // In host_marshalled mode, self-start is refused
    const blockedHost = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/my-slot/start`,
      headers: as(p1),
    })
    expect(blockedHost.statusCode).toBe(403)
    expect(blockedHost.json().error).toBe('host_controlled')

    // 2. Owner switches series to self_service with 30s overrun grace -> propagates to active session
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/open-mic/series/${seriesId}`,
      headers: as(owner),
      payload: { controlMode: 'self_service', autoAdvanceGraceSeconds: 30 },
    })
    expect(patchRes.statusCode).toBe(200)
    expect(patchRes.json().series.controlMode).toBe('self_service')

    // Backstage flags accurately report eligibility
    const p1Back = await app.inject({ method: 'GET', url: `/api/open-mic/sessions/${sessionId}/backstage`, headers: as(p1) })
    expect(p1Back.statusCode).toBe(200)
    expect(p1Back.json().session.controlMode).toBe('self_service')
    expect(p1Back.json().mySlot.canSelfStart).toBe(true)
    expect(p1Back.json().mySlot.canSelfEnd).toBe(false)

    const p2Back = await app.inject({ method: 'GET', url: `/api/open-mic/sessions/${sessionId}/backstage`, headers: as(p2) })
    expect(p2Back.json().mySlot.canSelfStart).toBe(false)
    expect(p2Back.json().mySlot.selfStartBlockedReason).toBe('not_your_turn')

    // Performer 2 cannot jump the line ahead of Performer 1
    const jumpRes = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/my-slot/start`,
      headers: as(p2),
    })
    expect(jumpRes.statusCode).toBe(409)
    expect(jumpRes.json().error).toBe('not_your_turn')

    // 3. Performer 1 starts their own set -> switches stage screen & starts countdown
    const start1 = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/my-slot/start`,
      headers: as(p1),
    })
    expect(start1.statusCode).toBe(200)
    expect(start1.json().slot.status).toBe('live')
    const [stageAfter1] = await db.select().from(sceneElements).where(eq(sceneElements.id, screen.id))
    expect(String((stageAfter1.properties as any).liveSrc)).toContain('/playlist.m3u8')

    // Performer 2 cannot hijack or end Performer 1's live set
    const hijack = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/my-slot/start`,
      headers: as(p2),
    })
    expect(hijack.statusCode).toBe(409)
    expect(hijack.json().error).toBe('stage_occupied')

    const endOther = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/my-slot/end`,
      headers: as(p2),
    })
    expect(endOther.statusCode).toBe(403)
    expect(endOther.json().error).toBe('not_live_performer')

    // 4. Performer 1 ends their own set -> completes slot, revokes key, promotes Performer 2 to on_deck
    const end1 = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/my-slot/end`,
      headers: as(p1),
    })
    expect(end1.statusCode).toBe(200)
    expect(end1.json().slot.status).toBe('completed')
    expect(end1.json().nextUpSlotId).toBeTruthy()

    // Performer 2 now sees canSelfStart=true and goes live
    const start2 = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/my-slot/start`,
      headers: as(p2),
    })
    expect(start2.statusCode).toBe(200)
    expect(start2.json().slot.status).toBe('live')
    const p2SlotId = start2.json().slot.id as string

    // 5. Overrun recovery: simulate Performer 2 going past liveEndsAt + 30s grace -> Performer 3 can take stage seamlessly
    await db
      .update(openMicSlots)
      .set({ liveEndsAt: new Date(Date.now() - 60_000) })
      .where(eq(openMicSlots.id, p2SlotId))

    const start3 = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/my-slot/start`,
      headers: as(p3),
    })
    expect(start3.statusCode).toBe(200)
    expect(start3.json().slot.status).toBe('live')

    const [p2Done] = await db.select().from(openMicSlots).where(eq(openMicSlots.id, p2SlotId))
    expect(p2Done.status).toBe('completed')
    expect(p2Done.streamKey).toBeNull()

    // 6. Host override still works in self_service mode (host ends Performer 3's set)
    const hostEnd = await app.inject({
      method: 'POST',
      url: `/api/open-mic/sessions/${sessionId}/timer`,
      headers: as(owner),
      payload: { action: 'end_set' },
    })
    expect(hostEnd.statusCode).toBe(200)
    expect(hostEnd.json().status).toBe('completed')
  })
})
