import { describe, it, expect } from 'vitest'
import { DclStreamWatch, gatekeeperUrl, parseKeyTimes, streamerLive, STREAM_CHECK_S, STREAM_HEARTBEAT_S, KEY_CHECK_S } from '../src/dcl-stream-watch.js'

const flush = () => new Promise((r) => setTimeout(r, 0))

describe("Decentraland stream state (LIV-245)", () => {
  it("knows Decentraland's RTMP stream from people sharing a screen", () => {
    expect(streamerLive([{ identity: '0xabc' }, { identity: '1f0e-uuid-streamer' }])).toBe(true)
    expect(streamerLive([{ identity: '0xabc' }])).toBe(false)
    expect(streamerLive([{ identity: 'stream:show:73042418-4eef-4eef-a6cc-19373a751205' }])).toBe(true)
    expect(streamerLive([{ identity: 'stream:show:fake' }])).toBe(false)
    expect(streamerLive(null)).toBe(false)
  })
  it('reads the key times; picks the gatekeeper for the realm', () => {
    expect(parseKeyTimes('{"streaming_url":"rtmp://x","streaming_key":"secret","created_at":1000,"ends_at":5000}')).toEqual({ createdAt: 1000, endsAt: 5000 })
    expect(parseKeyTimes('{"created_at":5,"ends_at":1}')).toBeNull()
    expect(parseKeyTimes('nope')).toBeNull()
    expect(gatekeeperUrl('https://realm-provider.decentraland.org/main')).toBe('https://comms-gatekeeper.decentraland.org/scene-stream-access')
    expect(gatekeeperUrl('https://peer.decentraland.zone')).toBe('https://comms-gatekeeper.decentraland.zone/scene-stream-access')
    expect(gatekeeperUrl('https://evil.example/decentraland.zone')).toBe('https://comms-gatekeeper.decentraland.org/scene-stream-access')
    expect(gatekeeperUrl('https://peer.decentraland.zone.evil.example')).toBe('https://comms-gatekeeper.decentraland.org/scene-stream-access')
  })
  it('sends on a change and as a heartbeat while on; the key only for staff, and only its times', async () => {
    let streams: Array<{ identity: string }> = []
    let staff = false
    const sent: Array<[string, Record<string, unknown>]> = []
    const w = new DclStreamWatch({
      hasDclScreen: () => true,
      activeStreams: async () => streams,
      send: (t, m) => { sent.push([t, m]); return true },
      isStaff: () => staff,
      fetchKeyTimes: async () => ({ createdAt: 1, endsAt: 2 }),
    })
    w.tick(0); await flush()
    expect(sent).toEqual([['dcl_stream', { live: false }]])
    w.tick(STREAM_CHECK_S); await flush()
    expect(sent).toHaveLength(1) // no change
    streams = [{ identity: 'x-streamer' }]
    w.tick(STREAM_CHECK_S); await flush()
    expect(sent.at(-1)).toEqual(['dcl_stream', { live: true }])
    for (let t = 0; t < STREAM_HEARTBEAT_S; t += STREAM_CHECK_S) { w.tick(STREAM_CHECK_S); await flush() }
    expect(sent.filter(([, m]) => m.live === true).length).toBe(2)
    staff = true
    w.tick(KEY_CHECK_S); await flush()
    expect(sent.find(([t]) => t === 'dcl_stream_key')).toEqual(['dcl_stream_key', { createdAt: 1, endsAt: 2 }])
  })
  it('does nothing without a screen on the stream', async () => {
    const sent: unknown[] = []
    const w = new DclStreamWatch({ hasDclScreen: () => false, activeStreams: async () => [], send: (t, m) => { sent.push([t, m]); return true }, isStaff: () => true, fetchKeyTimes: async () => ({ createdAt: 1, endsAt: 2 }) })
    w.tick(KEY_CHECK_S); await flush()
    expect(sent).toEqual([])
  })
})
