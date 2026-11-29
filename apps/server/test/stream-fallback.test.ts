import { describe, it, expect, beforeEach } from 'vitest'
import { db } from '../src/db/connection.js'
import { communityStreams, streamingServers, streamingSessions } from '../src/db/schema.js'
import { sceneSnapshot } from '../src/hyperfy/snapshot.js'
import { touchScenesWithFallback } from '../src/streaming/fallback.js'
import { resetDb } from './helpers/db.js'
import { createElement, createScene, createUser } from './helpers/factories.js'

/** LIV-163 part 2: a screen plays its own stream, else the first live community stream it lists, with grace times. */
const S = 1000
const ago = (ms: number) => new Date(Date.now() - ms)

describe('screen fallback streams', () => {
  beforeEach(async () => { await resetDb() })

  async function setup() {
    const host = await createUser()
    const creator = await createUser()
    const { scene, preset } = await createScene(host)
    const server = async (name: string, status: 'live' | 'offline', since: number | null, endedAgo?: number) => {
      const [s] = await db.insert(streamingServers).values({ ownerId: creator.id, name, status, hlsPlaylistUrl: `https://cdn.virvi.io/streams/${name}/playlist.m3u8` }).returning()
      if (since !== null) await db.insert(streamingSessions).values({ serverId: s.id, startedAt: ago(since), endedAt: endedAgo === undefined ? null : ago(endedAgo) })
      return s
    }
    const community = async (name: string, serverId: string, status: 'approved' | 'pending' | 'suspended' = 'approved') =>
      (await db.insert(communityStreams).values({ ownerId: creator.id, kind: 'virvi', streamingServerId: serverId, name, rating: 'all', status, consentVersion: 1, consentedAt: new Date() }).returning())[0]
    const screen = async (props: Record<string, unknown>) => createElement(preset.id, { type: 'video', name: 'Screen', properties: { offType: 1, offImageSrc: 'https://x/off.png', ...props } })
    const shown = async () => ((await sceneSnapshot(scene.id))!.scene as any).videos.find((v: any) => v.name === 'Screen')
    return { scene, server, community, screen, shown }
  }

  it('plays the first listed community stream that has been live long enough; a fresh one waits', async () => {
    const { server, community, screen, shown } = await setup()
    const fresh = await community('Fresh', (await server('fresh', 'live', 5 * S)).id)
    const steady = await community('Steady', (await server('steady', 'live', 120 * S)).id)
    await screen({ enableLiveStream: true, liveSrc: '', fallbackStreams: [fresh.id, steady.id] })
    expect(await shown()).toMatchObject({ isLive: true, liveSrc: 'https://cdn.virvi.io/streams/steady/playlist.m3u8', streamSource: { kind: 'community', id: steady.id, name: 'Steady' } })
  })

  it('its own live stream wins; a dropped own stream is kept a moment, then the fallback plays', async () => {
    const { server, community, screen, shown } = await setup()
    const steady = await community('Steady', (await server('steady', 'live', 120 * S)).id)
    const own = await server('own', 'live', 10 * S)
    const el = await screen({ enableLiveStream: true, liveSrc: own.hlsPlaylistUrl, fallbackStreams: [steady.id] })
    expect(await shown()).toMatchObject({ isLive: true, liveSrc: own.hlsPlaylistUrl })
    expect((await shown()).streamSource).toBeUndefined()
    // Dropped 5 s ago: kept
    await db.update(streamingServers).set({ status: 'offline' }).where((await import('drizzle-orm')).eq(streamingServers.id, own.id))
    await db.update(streamingSessions).set({ endedAt: ago(5 * S) }).where((await import('drizzle-orm')).eq(streamingSessions.serverId, own.id))
    expect(await shown()).toMatchObject({ isLive: true, liveSrc: own.hlsPlaylistUrl })
    // Dropped 60 s ago: the community stream
    await db.update(streamingSessions).set({ endedAt: ago(60 * S) }).where((await import('drizzle-orm')).eq(streamingSessions.serverId, own.id))
    expect(await shown()).toMatchObject({ isLive: true, liveSrc: steady.hlsPlaylistUrl ?? 'https://cdn.virvi.io/streams/steady/playlist.m3u8' })
    expect(el.id).toBeTruthy()
  })

  it('skips streams that are not approved or not live, and leaves screens with live streaming off alone', async () => {
    const { server, community, screen, shown } = await setup()
    const pending = await community('Pending', (await server('p', 'live', 120 * S)).id, 'pending')
    const suspended = await community('Suspended', (await server('s', 'live', 120 * S)).id, 'suspended')
    const off = await community('Off', (await server('o', 'offline', 600 * S, 300 * S)).id)
    await screen({ enableLiveStream: true, liveSrc: '', fallbackStreams: [pending.id, suspended.id, off.id, 'not-a-uuid'] })
    expect(await shown()).toMatchObject({ isLive: false, offImageSrc: 'https://x/off.png' })
    await resetDb()
    const s2 = await setup()
    const steady = await s2.community('Steady', (await s2.server('steady', 'live', 120 * S)).id)
    await s2.screen({ enableLiveStream: false, fallbackStreams: [steady.id] })
    const v = await s2.shown()
    expect(v.isLive).not.toBe(true)
    expect(v.streamSource).toBeUndefined()
  })

  it('a stream going live or off touches the scenes whose screens list it', async () => {
    const { scene, server, community, screen } = await setup()
    const srv = await server('steady', 'live', 120 * S)
    const steady = await community('Steady', srv.id)
    await screen({ enableLiveStream: true, fallbackStreams: [steady.id] })
    expect(await touchScenesWithFallback(srv.id)).toEqual([scene.id])
    expect(await touchScenesWithFallback((await server('other', 'live', 1)).id)).toEqual([])
  })
})
