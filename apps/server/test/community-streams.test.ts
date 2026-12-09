import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { COMMUNITY_CONSENT_VERSION, outsideStreamProblem, ratingAllowed } from '@virvixr/shared'
import { db } from '../src/db/connection.js'
import { communityStreams, moderationActions, notifications, streamingServers, users } from '../src/db/schema.js'
import { setHlsProbe } from '../src/streaming/community.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

/** LIV-163: community streams, shared by creators, reviewed by support, browsed by venues. */
describe('outside stream links', () => {
  it('take an https HLS playlist and turn away pages Decentraland can\'t play', () => {
    expect(outsideStreamProblem('https://cdn.example/live/index.m3u8')).toBeNull()
    expect(outsideStreamProblem('http://cdn.example/live.m3u8')).toMatch(/https/)
    expect(outsideStreamProblem('https://www.twitch.tv/somebody')).toMatch(/restream to Virvi/)
    expect(outsideStreamProblem('https://youtu.be/abc')).toMatch(/Twitch, YouTube/)
    expect(outsideStreamProblem('https://cdn.example/live.mp4')).toMatch(/\.m3u8/)
    expect(outsideStreamProblem('nope')).toMatch(/isn't a link/)
    expect(ratingAllowed('teen', 'mature')).toBe(true)
    expect(ratingAllowed('mature', 'teen')).toBe(false)
  })
})

describe('community streams', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let creator: TestUser, admin: TestUser, venue: TestUser, serverId: string
  const probed: string[] = []
  beforeEach(async () => {
    await resetDb()
    probed.length = 0
    setHlsProbe(async (url) => { probed.push(url); return !url.includes('dead') })
    app = await testApp()
    creator = await createUser({ name: 'Sinful' })
    admin = await createUser({ role: 'admin' })
    venue = await createUser()
    const [s] = await db.insert(streamingServers).values({ ownerId: creator.id, name: 'Main', status: 'live', hlsPlaylistUrl: 'https://cdn.virvi.io/streams/x/playlist.m3u8' }).returning()
    serverId = s.id
  })
  afterEach(async () => { setHlsProbe(null); await app.close() })
  const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })
  const submit = (body: Record<string, unknown>, u = creator) => app.inject({ method: 'POST', url: '/api/community-streams', headers: as(u), payload: { consentVersion: COMMUNITY_CONSENT_VERSION, rating: 'teen', name: 'Late show', ...body } })
  const review = (id: string, action: string, note?: string, u = admin) => app.inject({ method: 'POST', url: `/api/admin/community-streams/${id}/review`, headers: as(u), payload: { action, note } })
  const browse = async (u = venue) => (await app.inject({ method: 'GET', url: '/api/community-streams', headers: as(u) })).json().streams

  it('a Virvi stream is submitted, waits for review, then venues see it live, never its link', async () => {
    const res = await submit({ kind: 'virvi', streamingServerId: serverId, description: 'Weeknights', schedule: 'Mon-Fri 9pm UTC' })
    expect(res.statusCode, res.body).toBe(201)
    const id = res.json().stream.id
    expect(res.json().stream.status).toBe('pending')
    expect(await browse()).toEqual([])
    const queue = (await app.inject({ method: 'GET', url: '/api/admin/community-streams', headers: as(admin) })).json().queue
    expect(queue.map((q: any) => [q.id, q.streamUrl])).toEqual([[id, 'https://cdn.virvi.io/streams/x/playlist.m3u8']])
    expect((await review(id, 'approve')).statusCode).toBe(200)
    const list = await browse()
    expect(list).toEqual([{ id, name: 'Late show', description: 'Weeknights', thumbnailUrl: null, rating: 'teen', schedule: 'Mon-Fri 9pm UTC', live: true, creator: 'Sinful' }])
    expect(JSON.stringify(list)).not.toContain('m3u8')
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, creator.id))
    expect(n).toMatchObject({ kind: 'community_stream', data: { streamName: 'Late show', action: 'approve', edit: false } })
    expect((await db.select().from(moderationActions))[0]).toMatchObject({ targetType: 'community_stream', action: 'community_stream_approve' })
  })

  it('an outside link is tried once; a dead one or a Twitch page is refused; someone else\'s Virvi stream is not found', async () => {
    expect((await submit({ kind: 'outside', url: 'https://cdn.example/live/index.m3u8' })).statusCode).toBe(201)
    expect(probed).toEqual(['https://cdn.example/live/index.m3u8'])
    expect((await submit({ kind: 'outside', url: 'https://cdn.example/dead.m3u8' })).json().error).toBe('unplayable')
    expect((await submit({ kind: 'outside', url: 'https://twitch.tv/x' })).json().error).toBe('bad_url')
    expect((await submit({ kind: 'virvi', streamingServerId: serverId }, venue)).statusCode).toBe(404)
    expect((await submit({ kind: 'virvi', streamingServerId: serverId, consentVersion: 0 })).json().error).toBe('bad_consent')
    expect((await submit({ kind: 'virvi', streamingServerId: serverId, rating: 'nsfw' })).json().error).toBe('bad_rating')
    expect((await submit({ kind: 'virvi', streamingServerId: serverId, name: ' ' })).statusCode).toBe(400)
  })

  it('an approved stream\'s edit waits for review while the approved version stays live', async () => {
    const id = (await submit({ kind: 'virvi', streamingServerId: serverId })).json().stream.id
    await review(id, 'approve')
    const edit = await app.inject({ method: 'PATCH', url: `/api/community-streams/${id}`, headers: as(creator), payload: { name: 'Renamed', rating: 'mature' } })
    expect(edit.json().stream).toMatchObject({ status: 'approved', name: 'Late show', pendingChanges: { name: 'Renamed', rating: 'mature' } })
    expect((await browse())[0].name).toBe('Late show')
    // Turned down: the approved version stays, the edit goes
    expect((await review(id, 'reject')).json().error).toBe('note_required')
    await review(id, 'reject', 'Rating too high for the description')
    expect((await browse())[0]).toMatchObject({ name: 'Late show', rating: 'teen' })
    // Sent again and approved: it applies
    await app.inject({ method: 'PATCH', url: `/api/community-streams/${id}`, headers: as(creator), payload: { name: 'Renamed' } })
    await review(id, 'approve')
    expect((await browse())[0].name).toBe('Renamed')
    const notes = await db.select().from(notifications).where(eq(notifications.userId, creator.id))
    expect(notes.map((n) => [(n.data as any).action, (n.data as any).edit])).toEqual(expect.arrayContaining([['reject', true], ['approve', true]]))
  })

  it('changes requested, suspended and withdrawn streams aren\'t shown; others can\'t edit or review', async () => {
    const id = (await submit({ kind: 'virvi', streamingServerId: serverId })).json().stream.id
    expect((await review(id, 'approve', undefined, venue)).statusCode).toBe(403)
    expect((await app.inject({ method: 'PATCH', url: `/api/community-streams/${id}`, headers: as(venue), payload: { name: 'Mine now' } })).statusCode).toBe(404)
    await review(id, 'changes', 'Add a thumbnail')
    expect((await app.inject({ method: 'GET', url: '/api/community-streams/mine', headers: as(creator) })).json().streams[0]).toMatchObject({ status: 'changes_requested', reviewNote: 'Add a thumbnail', live: true })
    // Editing a sent-back stream puts it back in the queue
    const back = await app.inject({ method: 'PATCH', url: `/api/community-streams/${id}`, headers: as(creator), payload: { thumbnailUrl: 'https://cdn.example/t.png' } })
    expect(back.json().stream.status).toBe('pending')
    await review(id, 'approve')
    expect(await browse()).toHaveLength(1)
    await review(id, 'suspend', 'Off-topic content')
    expect(await browse()).toHaveLength(0)
    expect((await app.inject({ method: 'PATCH', url: `/api/community-streams/${id}`, headers: as(creator), payload: { name: 'x' } })).json().error).toBe('not_editable')
    const [row] = await db.select().from(communityStreams)
    expect(row.status).toBe('suspended')
    const other = (await submit({ kind: 'virvi', streamingServerId: serverId })).json().stream.id
    await review(other, 'approve')
    expect((await app.inject({ method: 'POST', url: `/api/community-streams/${other}/withdraw`, headers: as(creator) })).json().stream.status).toBe('withdrawn')
    expect(await browse()).toHaveLength(0)
    expect((await review(other, 'approve')).json().error).toBe('withdrawn')
  })

  it('rejects API keys on user community-stream management routes and sets private, no-store', async () => {
    const id = (await submit({ kind: 'virvi', streamingServerId: serverId })).json().stream.id
    const listRes = await app.inject({ method: 'GET', url: '/api/community-streams', headers: as(creator) })
    expect(listRes.statusCode).toBe(200)
    expect(listRes.headers['cache-control']).toBe('private, no-store')

    const apiHeaders = { authorization: `Bearer ${tokenFor(creator, { viaApiKey: true })}` }
    expect((await app.inject({ method: 'GET', url: '/api/community-streams/mine', headers: apiHeaders })).statusCode).toBe(403)
    expect((await app.inject({ method: 'POST', url: '/api/community-streams', headers: apiHeaders, payload: { name: 'Leak' } })).statusCode).toBe(403)
    expect((await app.inject({ method: 'PATCH', url: `/api/community-streams/${id}`, headers: apiHeaders, payload: { name: 'Leak' } })).statusCode).toBe(403)
    expect((await app.inject({ method: 'POST', url: `/api/community-streams/${id}/withdraw`, headers: apiHeaders })).statusCode).toBe(403)
  })

  it('hides approved community streams from browsing while their creator is suspended', async () => {
    const id = (await submit({ kind: 'virvi', streamingServerId: serverId })).json().stream.id
    await review(id, 'approve')
    expect((await browse()).map((s: any) => s.id)).toEqual([id])

    await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, creator.id))
    expect(await browse()).toEqual([])

    await db.update(users).set({ suspendedAt: null }).where(eq(users.id, creator.id))
    expect((await browse()).map((s: any) => s.id)).toEqual([id])
  })
})
