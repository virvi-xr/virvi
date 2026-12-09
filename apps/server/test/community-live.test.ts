import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { COMMUNITY_CONSENT_VERSION } from '@virvixr/shared'
import { db } from '../src/db/connection.js'
import { analyticsScenes, analyticsSessions, communityStreams, hyperfyPairings, hyperfyWorlds, locationSetups, users } from '../src/db/schema.js'
import { issueHyperfyPass } from '../src/auth/scene-pass.js'
import { checkOutside, readPlaylist, setPlaylistFetch, sweepOutsideStreams, UNREACHABLE_DAYS } from '../src/streaming/community-live.js'
import { setHlsProbe } from '../src/streaming/community.js'
import { sceneSnapshot } from '../src/hyperfy/snapshot.js'
import { resetDb } from './helpers/db.js'
import { createElement, createScene, createUser, testApp, tokenFor } from './helpers/factories.js'

/** LIV-163 part 3: outside streams' liveness, the venue's rating limit, and where a creator's stream is shown. */
const media = (seq: number, last = `seg${seq}.ts`, ended = false) => `#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:${seq}\n#EXTINF:4,\n${last}\n${ended ? '#EXT-X-ENDLIST\n' : ''}`
const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nlow/index.m3u8\n'

describe('reading playlists', () => {
  afterEach(() => setPlaylistFetch(null))
  it('a media playlist says where it is up to; a master points at its first variant; an ended one is not live', async () => {
    expect(readPlaylist(media(7))).toEqual({ ended: false, variant: null, seq: '7:seg7.ts' })
    expect(readPlaylist(master)).toEqual({ ended: false, variant: 'low/index.m3u8', seq: null })
    expect(readPlaylist(media(7, 'x.ts', true)).ended).toBe(true)
    const asked: string[] = []
    setPlaylistFetch(async (url) => { asked.push(url); return url.endsWith('master.m3u8') ? master : media(9) })
    expect(await checkOutside('https://cdn.example/live/master.m3u8', null)).toEqual({ ok: true, live: true, seq: '9:seg9.ts' })
    expect(asked).toEqual(['https://cdn.example/live/master.m3u8', 'https://cdn.example/live/low/index.m3u8'])
    // The same place as last time: stalled, not live
    expect((await checkOutside('https://cdn.example/live/master.m3u8', '9:seg9.ts')).live).toBe(false)
    setPlaylistFetch(async () => null)
    expect(await checkOutside('https://x/a.m3u8', null)).toEqual({ ok: false, live: false, seq: null })
  })
})

describe('outside streams, rating limits and where streams are shown', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); app = await testApp(); setHlsProbe(async () => true) })
  afterEach(async () => { setPlaylistFetch(null); setHlsProbe(null); await app.close() })

  async function outside(ownerId: string, over: Partial<typeof communityStreams.$inferInsert> = {}) {
    return (await db.insert(communityStreams).values({ ownerId, kind: 'outside', url: 'https://cdn.example/live.m3u8', name: 'Outside', rating: 'all', status: 'approved', consentVersion: COMMUNITY_CONSENT_VERSION, consentedAt: new Date(), ...over }).returning())[0]
  }

  it('the sweep marks an outside stream live while its playlist moves on, and plays it on screens that list it', async () => {
    const creator = await createUser()
    const host = await createUser()
    const s = await outside(creator.id)
    const { scene, preset } = await createScene(host)
    await createElement(preset.id, { type: 'video', name: 'Screen', properties: { enableLiveStream: true, liveSrc: '', offType: 1, fallbackStreams: [s.id] } })
    let seq = 1
    setPlaylistFetch(async () => media(seq))
    const t0 = new Date(Date.now() - 120_000)
    expect(await sweepOutsideStreams(t0)).toEqual([s.id])
    let row = (await db.select().from(communityStreams))[0]
    expect(row).toMatchObject({ outsideLive: true, outsideSeq: '1:seg1.ts' })
    expect(row.outsideLiveSince?.getTime()).toBe(t0.getTime())
    const shown = async () => ((await sceneSnapshot(scene.id))!.scene as any).videos[0]
    expect(await shown()).toMatchObject({ isLive: true, liveSrc: 'https://cdn.example/live.m3u8', streamSource: { kind: 'community', id: s.id } })
    // Next check, no new segments: it stalled, so it's off (and screens move down after the hold)
    expect(await sweepOutsideStreams(new Date(Date.now() - 60_000))).toEqual([s.id])
    row = (await db.select().from(communityStreams))[0]
    expect(row.outsideLive).toBe(false)
    expect((await shown()).isLive).toBe(false)
    seq = 2
    expect(await sweepOutsideStreams()).toEqual([s.id])
  })

  it('one unreachable for 30 days is reported once, and the report clears when it answers', async () => {
    const creator = await createUser()
    const s = await outside(creator.id, { outsideLastOkAt: new Date(Date.now() - (UNREACHABLE_DAYS + 1) * 86_400_000) })
    setPlaylistFetch(async () => null)
    await sweepOutsideStreams()
    const first = (await db.select().from(communityStreams).where(eq(communityStreams.id, s.id)))[0].unreachableReportedAt
    expect(first).not.toBeNull()
    await sweepOutsideStreams()
    expect((await db.select().from(communityStreams).where(eq(communityStreams.id, s.id)))[0].unreachableReportedAt?.getTime()).toBe(first!.getTime())
    setPlaylistFetch(async () => media(1))
    await sweepOutsideStreams()
    expect((await db.select().from(communityStreams).where(eq(communityStreams.id, s.id)))[0].unreachableReportedAt).toBeNull()
  })

  it("a scene's rating limit keeps higher-rated streams off its screens and out of its browse list", async () => {
    const creator = await createUser()
    const host = await createUser()
    const mature = await outside(creator.id, { name: 'Late', rating: 'mature', outsideLive: true, outsideLiveSince: new Date(Date.now() - 600_000) })
    const teen = await outside(creator.id, { name: 'Teen', rating: 'teen', url: 'https://cdn.example/teen.m3u8', outsideLive: true, outsideLiveSince: new Date(Date.now() - 600_000) })
    const { scene, preset } = await createScene(host)
    await createElement(preset.id, { type: 'video', name: 'Screen', properties: { enableLiveStream: true, liveSrc: '', offType: 1, fallbackStreams: [mature.id, teen.id] } })
    const shown = async () => ((await sceneSnapshot(scene.id))!.scene as any).videos[0]
    // The default (Everyone) shows neither
    expect((await shown()).isLive).toBe(false)
    const as = { authorization: `Bearer ${tokenFor(host)}` }
    expect((await app.inject({ method: 'PUT', url: `/api/scenes/${scene.id}`, headers: as, payload: { communityMaxRating: 'adults' } })).json().error).toBe('bad_rating')
    expect((await app.inject({ method: 'PUT', url: `/api/scenes/${scene.id}`, headers: as, payload: { communityMaxRating: 'teen' } })).json().scene.communityMaxRating).toBe('teen')
    expect(await shown()).toMatchObject({ isLive: true, liveSrc: 'https://cdn.example/teen.m3u8' })
    await app.inject({ method: 'PUT', url: `/api/scenes/${scene.id}`, headers: as, payload: { communityMaxRating: 'mature' } })
    expect((await shown()).liveSrc).toBe('https://cdn.example/live.m3u8')
    const list = async (q: string) => (await app.inject({ method: 'GET', url: `/api/community-streams${q}`, headers: as })).json().streams.map((s: any) => s.name)
    expect(await list('?maxRating=teen')).toEqual(['Teen'])
    expect((await list('')).sort()).toEqual(['Late', 'Teen'])
    // The creator sees where it's listed
    const mine = (await app.inject({ method: 'GET', url: '/api/community-streams/mine', headers: { authorization: `Bearer ${tokenFor(creator)}` } })).json().streams
    expect(mine.find((s: any) => s.name === 'Teen').shownIn).toEqual([scene.name])
    expect(mine.find((s: any) => s.name === 'Teen').live).toBe(true)
  })

  it("the in-world HUD's scene pass lists the community streams its scene allows (LIV-163)", async () => {
    const creator = await createUser()
    const host = await createUser()
    await outside(creator.id, { name: 'Late', rating: 'mature' })
    await outside(creator.id, { name: 'Teen', rating: 'teen', url: 'https://cdn.example/teen.m3u8' })
    const { scene } = await createScene(host)
    const hud = { authorization: `Bearer ${tokenFor(host, { kind: 'scene', sceneId: scene.id, locationId: null, orgId: null })}` }
    const list = async () => (await app.inject({ method: 'GET', url: '/api/community-streams?maxRating=mature', headers: hud })).json().streams.map((s: any) => s.name)
    // A pass gets its scene's limit, whatever it asks for
    expect(await list()).toEqual([])
    await app.inject({ method: 'PUT', url: `/api/scenes/${scene.id}`, headers: { authorization: `Bearer ${tokenFor(host)}` }, payload: { communityMaxRating: 'teen' } })
    expect(await list()).toEqual(['Teen'])
    // A Hyperfy world's HUD pass gets the same
    const [world] = await db.insert(hyperfyWorlds).values({ sceneId: scene.id, ownerId: host.id, name: 'W', keyHash: 'cs-world-hash', keyPrefix: 'virviw_c' }).returning()
    const [pairing] = await db.insert(hyperfyPairings).values({
      worldId: world.id, userId: host.id, secretHash: 'cs-secret-hash', status: 'claimed', codeExpiresAt: new Date(Date.now() + 3600_000), expiresAt: new Date(Date.now() + 3600_000),
    }).returning()
    const hy = { authorization: `Bearer ${issueHyperfyPass(app, host, null, { id: pairing.id, worldId: world.id, sceneId: scene.id }).pass}` }
    expect((await app.inject({ method: 'GET', url: '/api/community-streams', headers: hy })).json().streams.map((s: any) => s.name)).toEqual(['Teen'])
    // Writes still refuse a pass
    expect((await app.inject({ method: 'POST', url: '/api/community-streams', headers: hud, payload: {} })).statusCode).toBe(403)
  })

  it('a creator sees roughly how many people are watching their stream, in the venues playing it now', async () => {
    const creator = await createUser()
    const host = await createUser()
    const playing = await outside(creator.id, { name: 'Late', outsideLive: true, outsideLiveSince: new Date(Date.now() - 600_000) })
    const { scene, preset } = await createScene(host)
    await createElement(preset.id, { type: 'video', name: 'Screen', properties: { enableLiveStream: true, liveSrc: '', offType: 1, fallbackStreams: [playing.id] } })
    const [loc] = await db.insert(analyticsScenes).values({ kind: 'world', locationKey: `w:${scene.id}`, realm: 'main', salt: 'a'.repeat(64) }).returning()
    await db.insert(locationSetups).values({ analyticsSceneId: loc.id, virviSceneId: scene.id })
    const session = (seenAgo: number) => ({ id: crypto.randomUUID(), sceneId: loc.id, visitorHash: crypto.randomUUID(), startedAt: new Date(Date.now() - 3_600_000), lastSeenAt: new Date(Date.now() - seenAgo) })
    await db.insert(analyticsSessions).values([session(5_000), session(20_000), session(600_000)])
    const mine = async () => (await app.inject({ method: 'GET', url: '/api/community-streams/mine', headers: { authorization: `Bearer ${tokenFor(creator)}` } })).json().streams[0]
    expect((await mine()).watching).toEqual({ venues: 1, people: 2 })
    // Off air: nobody is watching it anywhere
    await db.update(communityStreams).set({ outsideLive: false, outsideDownSince: new Date(Date.now() - 600_000) })
    expect((await mine()).watching).toEqual({ venues: 0, people: 0 })
  })

  it('skips suspended creators when resolving screen fallbacks and sweeping outside streams', async () => {
    const suspendedCreator = await createUser()
    const activeCreator = await createUser()
    const host = await createUser()
    const bad = await outside(suspendedCreator.id, { name: 'Suspended Stream', url: 'https://cdn.example/suspended.m3u8', outsideLive: true, outsideLiveSince: new Date(Date.now() - 600_000) })
    const good = await outside(activeCreator.id, { name: 'Active Stream', url: 'https://cdn.example/active.m3u8', outsideLive: true, outsideLiveSince: new Date(Date.now() - 600_000) })
    const { scene, preset } = await createScene(host)
    await createElement(preset.id, { type: 'video', name: 'Screen', properties: { enableLiveStream: true, liveSrc: '', offType: 1, fallbackStreams: [bad.id, good.id] } })
    const shown = async () => ((await sceneSnapshot(scene.id))!.scene as any).videos[0]

    expect(await shown()).toMatchObject({ isLive: true, liveSrc: 'https://cdn.example/suspended.m3u8', streamSource: { kind: 'community', id: bad.id } })

    await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, suspendedCreator.id))
    expect(await shown()).toMatchObject({ isLive: true, liveSrc: 'https://cdn.example/active.m3u8', streamSource: { kind: 'community', id: good.id } })

    const fetched: string[] = []
    setPlaylistFetch(async (url) => { fetched.push(url); return media(99) })
    await sweepOutsideStreams()
    expect(fetched).toEqual(['https://cdn.example/active.m3u8'])
  })
})
