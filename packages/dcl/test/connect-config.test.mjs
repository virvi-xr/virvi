import { test } from 'node:test'
import assert from 'node:assert/strict'
import { smartItemConfig } from '../src/connect-config.ts'

const base = { sceneId: 's1', serverUrl: 'https://virvi.io', env: 'prod', enableHud: true }

test('the smart item turns visitor analytics off when its analytics setting is off', () => {
  assert.equal(smartItemConfig({ ...base, enableAnalytics: false }).analytics, false)
  assert.equal('analytics' in smartItemConfig({ ...base, enableAnalytics: true }), false)
})

test('the smart item passes scene, HUD and a custom server through', () => {
  assert.deepEqual(smartItemConfig({ ...base, serverUrl: 'https://my.server', enableAnalytics: true }), {
    env: 'prod', enableHud: true, sceneId: 's1', apiUrl: 'https://my.server', wssUrl: 'wss://my.server',
  })
  assert.equal('sceneId' in smartItemConfig({ ...base, sceneId: '', enableAnalytics: true }), false)
})
