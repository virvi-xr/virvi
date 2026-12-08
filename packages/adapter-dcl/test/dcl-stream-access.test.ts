import { describe, expect, it, vi } from 'vitest'
import {
  castLinkUrl,
  createDclStreamAccessClient,
  formatKeyExpiry,
  parseCastLinks,
  parseStreamAccess,
  streamAccessError,
} from '../src/dcl-stream-access.js'

describe('Decentraland low-latency stream access & Cast client', () => {
  it('resolves Cast link URLs for .org and .zone realms safely', () => {
    expect(castLinkUrl('https://peer.decentraland.org')).toBe('https://comms-gatekeeper.decentraland.org/cast/generate-stream-link')
    expect(castLinkUrl('https://peer.decentraland.zone')).toBe('https://comms-gatekeeper.decentraland.zone/cast/generate-stream-link')
    expect(castLinkUrl('https://evil.example/decentraland.zone')).toBe('https://comms-gatekeeper.decentraland.org/cast/generate-stream-link')
  })

  it('parses snake_case and camelCase credentials and rejects invalid payloads', () => {
    const snake = parseStreamAccess(JSON.stringify({
      streaming_url: 'rtmps://live.decentraland.org/live',
      streaming_key: 'sk_live_abc123',
      created_at: 1000,
      ends_at: 5000,
    }))
    expect(snake).toEqual({
      streamingUrl: 'rtmps://live.decentraland.org/live',
      streamingKey: 'sk_live_abc123',
      createdAt: 1000,
      endsAt: 5000,
    })

    const camel = parseStreamAccess(JSON.stringify({
      streamingUrl: 'rtmps://live.decentraland.org/live',
      streamingKey: 'sk_live_xyz',
      createdAt: 1000,
      endsAt: 9000,
    }))
    expect(camel?.streamingKey).toBe('sk_live_xyz')

    expect(parseStreamAccess('{}')).toBeNull()
    expect(parseStreamAccess('not-json')).toBeNull()

    expect(parseCastLinks(JSON.stringify({
      stream_link: 'https://cast.decentraland.org/stream/1',
      watcher_link: 'https://cast.decentraland.org/watch/1',
    }))).toEqual({
      streamLink: 'https://cast.decentraland.org/stream/1',
      watcherLink: 'https://cast.decentraland.org/watch/1',
    })
  })

  it('formats remaining key lifetime clearly', () => {
    const now = 1_700_000_000_000
    expect(formatKeyExpiry(now - 1000, now)).toBe('Expired')
    expect(formatKeyExpiry(now + 45 * 60_000, now)).toBe('Expires in 45m')
    expect(formatKeyExpiry(now + (3 * 60 + 20) * 60_000, now)).toBe('Expires in 3h 20m')
    expect(formatKeyExpiry(now + (3 * 24 + 12) * 3_600_000, now)).toBe('Expires in 3d 12h')
  })

  it('calls GET, POST, PUT, DELETE on /scene-stream-access and GET on /cast/generate-stream-link', async () => {
    const calls: Array<{ url: string; method: string }> = []
    const payload = JSON.stringify({
      streaming_url: 'rtmps://rtmp.decentraland.org/app',
      streaming_key: 'live_key_1',
      created_at: 1000,
      ends_at: 2000,
    })
    const requester = {
      signedRequest: vi.fn(async (url: string, init: { method: string; body: string }) => {
        calls.push({ url, method: init.method })
        if (url.endsWith('/cast/generate-stream-link')) {
          return {
            status: 200,
            body: JSON.stringify({
              stream_link: 'https://cast.decentraland.org/s/1',
              watcher_link: 'https://cast.decentraland.org/w/1',
            }),
          }
        }
        if (init.method === 'GET') return { status: 404, body: '' }
        if (init.method === 'DELETE') return { status: 200, body: '' }
        return { status: 200, body: payload }
      }),
    }

    const client = createDclStreamAccessClient(requester, async () => 'https://worlds-content-server.decentraland.org/world/demo.dcl.eth')

    expect(await client.getAccess()).toBeNull()
    const generated = await client.generateAccess()
    expect(generated.streamingUrl).toBe('rtmps://rtmp.decentraland.org/app')
    expect(generated.streamingKey).toBe('live_key_1')

    const reset = await client.resetAccess()
    expect(reset.streamingKey).toBe('live_key_1')

    await client.revokeAccess()

    const cast = await client.getCastLinks()
    expect(cast.streamLink).toBe('https://cast.decentraland.org/s/1')
    expect(cast.watcherLink).toBe('https://cast.decentraland.org/w/1')

    expect(calls).toEqual([
      { url: 'https://comms-gatekeeper.decentraland.org/scene-stream-access', method: 'GET' },
      { url: 'https://comms-gatekeeper.decentraland.org/scene-stream-access', method: 'POST' },
      { url: 'https://comms-gatekeeper.decentraland.org/scene-stream-access', method: 'PUT' },
      { url: 'https://comms-gatekeeper.decentraland.org/scene-stream-access', method: 'DELETE' },
      { url: 'https://comms-gatekeeper.decentraland.org/cast/generate-stream-link', method: 'GET' },
    ])
  })

  it('surfaces clear error messages for unauthorized, conflict, and server failures', () => {
    expect(streamAccessError(401)).toContain('owner or admin')
    expect(streamAccessError(403)).toContain('owner or admin')
    expect(streamAccessError(409)).toContain('stop OBS')
    expect(streamAccessError(503, JSON.stringify({ error: 'LiveKit unavailable' }))).toBe('LiveKit unavailable')
  })
})
