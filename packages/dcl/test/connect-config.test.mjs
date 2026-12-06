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

import { normaliseEnv } from '../src/connect-config.ts'

test('env normalisation', () => {
  assert.deepEqual(normaliseEnv('Staging'), { env: 'staging', warning: null })
  assert.deepEqual(normaliseEnv('production'), { env: 'prod', warning: null })
  assert.deepEqual(normaliseEnv(' dev '), { env: 'dev', warning: null })
  assert.deepEqual(normaliseEnv(''), { env: 'prod', warning: null })
  assert.deepEqual(normaliseEnv('prd'), { env: 'prod', warning: '[Virvi] Unknown env "prd", using prod.' })
})

test('split websocket host', () => {
  const c = smartItemConfig({ ...base, serverUrl: 'https://a.example', wssUrl: 'wss://b.example', enableAnalytics: true })
  assert.equal(c.apiUrl, 'https://a.example')
  assert.equal(c.wssUrl, 'wss://b.example')
})

test('virvi.io is blank', () => {
  for (const serverUrl of ['https://virvi.io', 'https://virvi.io/', ' https://virvi.io ']) {
    assert.equal('apiUrl' in smartItemConfig({ ...base, serverUrl, enableAnalytics: true }), false)
  }
})

test('debug passes through', () => {
  assert.equal(smartItemConfig({ ...base, enableAnalytics: true, debug: true }).debug, true)
  assert.equal('debug' in smartItemConfig({ ...base, enableAnalytics: true }), false)
})

test('uppercase HTTPS server derives wssUrl properly', () => {
  const c = smartItemConfig({ ...base, serverUrl: 'HTTPS://my.server', enableAnalytics: true })
  assert.equal(c.wssUrl, 'wss://my.server')
})
