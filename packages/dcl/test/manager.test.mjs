import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isOwnBeacon, startManager } from '../src/manager.ts'

/** Fakes for everything the manager touches; `calls` records the order of the interesting ones. */
function fakes(over = {}) {
  const calls = []
  const beacons = []
  let hud = true
  const virvi = {
    sceneId: 's1',
    storage: { videos: { configs: {} }, images: { configs: {} }, models: { configs: {} }, sounds: { configs: {} }, widgets: { configs: {} } },
    recordAction: (n) => calls.push(`record:${n}`),
    sendMessage: (id, d) => calls.push(`send:${id}:${JSON.stringify(d)}`),
    claimGiveaway: async (id) => { calls.push(`claim:${id}`) },
    httpClient: { activatePreset: async (id) => { calls.push(`preset:${id}`) } },
    destroy: async () => { calls.push('destroy') },
  }
  const deps = {
    registry: { active: null },
    createVirvi: async (config) => { calls.push('createVirvi'); deps.lastConfig = config; return virvi },
    placeDeployedModels: async () => { calls.push('placeDeployedModels'); return 0 },
    setHudVisible: (v) => { hud = v },
    isHudVisible: () => hud,
    beacon: (host, o) => { beacons.push({ host, ...o }) },
    log: (m) => calls.push(`log:${m}`),
    ...over,
  }
  return { deps, calls, beacons, virvi, hud: () => hud }
}

const opts = (o = {}) => ({ sceneId: '', env: 'prod', serverUrl: '', enableHud: true, enableAnalytics: true, showBeacon: false, ...o })
const settle = () => new Promise((r) => setTimeout(r, 0))

test('second start reuses the first', async () => {
  const f = fakes()
  const a = startManager(1, opts(), f.deps)
  const b = startManager(2, opts(), f.deps)
  await settle()
  assert.equal(a, b)
  assert.equal(f.calls.filter((c) => c === 'createVirvi').length, 1)
  assert.equal(a.isConnected(), true)
  assert.ok(f.calls.some((c) => c.startsWith('log:') && c.includes('already')))
})

test('a manager in a scene whose code already started Virvi uses that Virvi (createVirvi hands it back)', async () => {
  const f = fakes()
  const m = startManager(1, opts(), f.deps)
  await settle()
  assert.equal(m.isConnected(), true)
  assert.equal(m.getVirvi(), f.virvi)
})

test('its own beacon is recognised however Creator Hub wrote the path', () => {
  const src = 'assets/asset-packs/virvi_manager/beacon.glb'
  assert.equal(isOwnBeacon(src, src), true)
  assert.equal(isOwnBeacon('./assets/asset-packs/virvi_manager/beacon.glb', src), true)
  assert.equal(isOwnBeacon('Assets\\Asset-Packs\\virvi_manager\\Beacon.glb', src), true)
  assert.equal(isOwnBeacon('assets/custom/virvi_manager/beacon.glb', 'assets/custom/Virvi Manager/beacon.glb'), false)
  assert.equal(isOwnBeacon('models/chair.glb', src), false)
  assert.equal(isOwnBeacon('assets/other_item/beacon.glb', src), false)
  assert.equal(isOwnBeacon(undefined, src), false)
})

test('beacon hides only its own child', () => {
  const f = fakes()
  startManager(7, opts({ showBeacon: false, beaconSrc: 'x/beacon.glb' }), f.deps)
  assert.deepEqual(f.beacons, [{ host: 7, src: 'x/beacon.glb', visible: false }])
})

test('map models placed before connect, and a failure there still connects', async () => {
  const f = fakes()
  startManager(1, opts(), f.deps)
  await settle()
  assert.deepEqual(f.calls.filter((c) => c === 'placeDeployedModels' || c === 'createVirvi'), ['placeDeployedModels', 'createVirvi'])

  const g = fakes({ placeDeployedModels: async () => { throw new Error('no file') } })
  const m = startManager(1, opts(), g.deps)
  await settle()
  assert.equal(m.isConnected(), true)
})

test('settings reach createVirvi', async () => {
  const f = fakes()
  startManager(1, opts({ env: 'Staging', serverUrl: 'https://a.example', wssUrl: 'wss://b.example', debug: true, hudIconSrc: 'x/hud-v.png', distribution: 'item', enableAnalytics: false }), f.deps)
  await settle()
  assert.deepEqual(f.deps.lastConfig, {
    env: 'staging', enableHud: true, analytics: false, apiUrl: 'https://a.example', wssUrl: 'wss://b.example', debug: true,
    hudIconSrc: 'x/hud-v.png', distribution: 'item',
  })
})

test('an unknown env is logged and runs against prod', async () => {
  const f = fakes()
  startManager(1, opts({ env: 'prd' }), f.deps)
  await settle()
  assert.equal(f.deps.lastConfig.env, 'prod')
  assert.ok(f.calls.includes('log:[Virvi] Unknown env "prd", using prod.'))
})

test('the Creator Hub actions do what they say', async () => {
  const f = fakes()
  const m = startManager(1, opts(), f.deps)
  await settle()
  m.toggleHud()
  assert.equal(f.hud(), false)
  m.toggleHud(true)
  assert.equal(f.hud(), true)
  await m.claimGiveaway('g1')
  await m.switchPreset('p1')
  m.sendMessage('hello', { a: 1 })
  m.recordAction('door')
  assert.ok(f.calls.includes('claim:g1'))
  assert.ok(f.calls.includes('preset:p1'))
  assert.ok(f.calls.includes('send:hello:{"a":1}'))
  assert.ok(f.calls.includes('record:door'))
  await m.disconnect()
  assert.equal(m.isConnected(), false)
  assert.ok(f.calls.includes('destroy'))
  await m.connect()
  assert.equal(m.isConnected(), true)
  assert.equal(f.calls.filter((c) => c === 'createVirvi').length, 2)
})

test('actions before connecting are harmless', async () => {
  const f = fakes({ createVirvi: () => new Promise(() => {}) })
  const m = startManager(1, opts(), f.deps)
  await m.claimGiveaway('g1')
  await m.switchPreset('p1')
  m.sendMessage('x')
  m.recordAction('y')
  assert.equal(f.calls.some((c) => /^(claim|preset|send|record):/.test(c)), false)
})
