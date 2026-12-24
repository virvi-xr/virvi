import { afterEach, describe, expect, it, vi } from 'vitest'
import { startDclCastRelay } from '../src/dcl-cast-relay.js'

const runtime = vi.hoisted(() => ({ getRealm: vi.fn() }))
vi.mock('~system/Runtime', () => runtime)

const setupId = '2e59827f-9dbd-4b04-8209-c53a52f770f6'
const endpoint = 'https://api.virvi.io/api/dcl/cast-relay/' + setupId + '/park'
const cast = 'https://comms-gatekeeper.decentraland.org/cast/generate-stream-link'
const world = 'auroracity.dcl.eth'
const realm = { isPreview: false, realmName: world, baseUrl: 'https://gateway.decentraland.org/worlds-content-server/world/' + world }
const key = 'only-for-testing'
const expiry = Date.parse('2026-07-02T03:00:00.000Z')
const grant = { streamingKey: key, expiresAt: new Date(expiry).toISOString(), streamLink: 'ignored', expiresInDays: 4 }
const ok = (data: unknown) => ({ status: 200, body: JSON.stringify(data) })
const off = { status: 204, body: '' }
const flush = async () => { await vi.dynamicImportSettled(); await new Promise<void>(resolve => setImmediate(resolve)) }

function fixture() {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.parse('2026-07-02T02:00:00.000Z'))
  runtime.getRealm.mockResolvedValue({ realmInfo: { ...realm } })
  const player = { isGuest: false, walletAddress: '0x' + '1'.repeat(40) }
  const part = { id: 'park', source: 'gardens', setupId }
  const host = { state: 'on', role: 'host', editAreas: null }
  const user = { id: 'host-id', role: 'user' }
  let tick = () => {}
  let changed = (_: string) => {}
  const virvi: any = {
    connectionState: 'connected', sceneId: 'resort', editingStatus: host, user, httpClient: {},
    binding: { sceneId: 'resort', worldPart: part },
    onStateChange(cb: typeof changed) { changed = cb; return () => {} },
  }
  const request = vi.fn().mockImplementation(async (url, opts) =>
    url === cast ? ok(grant) : opts.method === 'GET' ? ok({ pair: true }) : off)
  const adapter = {
    getPlatformUser: vi.fn(async () => ({ id: player.walletAddress, ...player })),
    registerSystem: vi.fn((system) => { tick = system }),
    unregisterSystem: vi.fn(() => { tick = () => {} }),
    signedOnlyRequest: request,
  }
  const start = (config = {}, discovered?: string) =>
    startDclCastRelay(virvi, adapter, discovered ? config : { sceneId: 'resort', ...config }, discovered)
  return {
    virvi, adapter, player, part, request, start,
    state(value: string) { virvi.connectionState = value; changed(value) },
    async run(ms = 0) { vi.setSystemTime(Date.now() + ms); tick(); await flush() },
  }
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('Cast relay pairing on a loaded World scene', () => {
  it('passes only the server-issued key and exact original expiry by signed POST, even without a HUD', async () => {
    const f = fixture()
    f.start({ enableHud: false })
    f.start()
    await f.run()
    expect(f.request.mock.calls).toEqual([
      [endpoint, { method: 'GET', body: '' }],
      [cast, { method: 'GET', body: '' }],
      [endpoint, { method: 'POST', body: JSON.stringify({ key, expiresAt: expiry }) }],
    ])
    expect(f.adapter.registerSystem).toHaveBeenCalledTimes(1)
    await f.run(59_999)
    expect(f.request).toHaveBeenCalledTimes(3)
    f.request.mockResolvedValue(off)
    await f.run(1)
    await f.run(60_000)
    expect(f.request).toHaveBeenCalledTimes(5)
    expect(f.request.mock.calls.slice(3).map(([url]) => url)).toEqual([endpoint, endpoint])
  })

  it('includes the source and hosts confirmed by setup discovery, waiting for connection', async () => {
    const f = fixture()
    f.virvi.editingStatus = null
    f.part.id = f.part.source
    runtime.getRealm.mockResolvedValue({ realmInfo: { ...realm, baseUrl: 'https://worlds-content-server.decentraland.org/world/' + world + '/' } })
    f.start({}, 'resort')
    f.state('connecting')
    await f.run()
    expect(f.request).not.toHaveBeenCalled()
    f.state('connected')
    await f.run()
    expect(f.request.mock.calls[2][0]).toBe(endpoint.replace('/park', '/gardens'))
    f.state('idle')
    await f.run(60_000)
    expect(f.adapter.unregisterSystem).toHaveBeenCalledTimes(1)
    expect(f.request).toHaveBeenCalledTimes(3)
  })

  it.each([off, { status: 403, body: '{"pair":true}' }, ok({ pair: false }), ok({ pair: 'true' }), { status: 200, body: '{' }])(
    'requires explicit affirmative permission from the production server', async response => {
      const f = fixture()
      f.request.mockResolvedValueOnce(response)
      f.start()
      await f.run()
      expect(f.request).toHaveBeenCalledTimes(1)
    })

  it.each([{ apiUrl: 'http://api.virvi.io' }, { apiUrl: 'https://api.virvi.io.evil' }, { wssUrl: 'wss://other.io' }, { env: 'staging' }])(
    'disables pairing on custom or nonproduction endpoints', async config => {
      const f = fixture()
      f.start(config)
      await f.run()
      expect(f.request).not.toHaveBeenCalled()
    })

  it.each([{ isPreview: true }, { baseUrl: 'https://worlds-content-server.decentraland.zone' },
    { baseUrl: 'https://worlds-content-server.decentraland.org.evil' }, { realmName: 'other.dcl.eth' }])(
    'rejects preview, test and untrusted realms', async override => {
      const f = fixture()
      runtime.getRealm.mockResolvedValue({ realmInfo: { ...realm, ...override } })
      f.start()
      await f.run()
      expect(f.request).not.toHaveBeenCalled()
    })

  it.each(['cohost', 'restricted', 'preview', 'trial', 'guest', 'unbound', 'mismatch', 'path'])('rejects %s', async reason => {
    const f = fixture()
    if (reason === 'cohost') f.virvi.editingStatus.role = 'cohost'
    if (reason === 'restricted') f.virvi.editingStatus.editAreas = [{}]
    if (reason === 'preview') f.virvi.editingStatus.preview = {}
    if (reason === 'trial') f.virvi.user.isTrial = true
    if (reason === 'guest') f.player.isGuest = true
    if (reason === 'unbound') f.virvi.binding.worldPart = null
    if (reason === 'mismatch') f.virvi.sceneId = 'other'
    if (reason === 'path') f.part.id = '../injected'
    f.start()
    await f.run()
    expect(f.request).not.toHaveBeenCalled()
  })

  it.each([{ status: 403, body: '' }, { status: 409, body: '' }, ok({ ...grant, expiresAt: '2025-01-01T00:00:00.000Z' }),
    ok({ ...grant, expiresAt: '2030-01-01T00:00:00.000Z' }), ok({ ...grant, expiresAt: 'invalid' }), ok({ ...grant, streamingKey: 'https://evil.xyz' })])(
    'discards denied, expired and malformed Cast responses', async reply => {
      const f = fixture()
      f.request.mockResolvedValueOnce(ok({ pair: true })).mockResolvedValueOnce(reply)
      f.start()
      await f.run()
      expect(f.request).toHaveBeenCalledTimes(2)
    })

  it.each(['reconnect', 'new role', 'new wallet', 'new binding', 'preview', 'server'])('discards in-flight grants on %s', async change => {
    const f = fixture()
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    f.request.mockResolvedValueOnce(ok({ pair: true })).mockImplementationOnce(async () => { await pending; return ok(grant) })
    f.start()
    await f.run()
    await f.run(120_000)
    expect(f.request).toHaveBeenCalledTimes(2)
    if (change === 'reconnect') { f.state('error'); f.state('connected') }
    if (change === 'new role') f.virvi.editingStatus.role = 'viewer'
    if (change === 'new wallet') f.player.walletAddress = '0x' + '2'.repeat(40)
    if (change === 'new binding') f.part.id = 'mountain'
    if (change === 'preview') runtime.getRealm.mockResolvedValue({ realmInfo: { ...realm, isPreview: true } })
    if (change === 'server') f.virvi.httpClient = {}
    release()
    await flush()
    expect(f.request).toHaveBeenCalledTimes(2)
  })

  it('silently retries after a signed transport failure', async () => {
    const f = fixture()
    const log = vi.spyOn(console, 'log')
    const error = vi.spyOn(console, 'error')
    f.request.mockRejectedValueOnce(new Error(key))
    f.start()
    await f.run()
    expect(f.request).toHaveBeenCalledTimes(1)
    await f.run(60_000)
    expect(f.request).toHaveBeenCalledTimes(4)
    expect(log).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })
})
