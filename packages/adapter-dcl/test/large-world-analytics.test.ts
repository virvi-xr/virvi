import { afterEach, expect, it, vi } from 'vitest'
import { checkBatch, validateSceneRef } from '@virvixr/shared'
import type { AnalyticsConsent } from '@virvixr/core'
import type { DclAdapter } from '../src/DclAdapter.js'

const runtime = vi.hoisted(() => ({ realm: 'mountain.dcl.eth', parcels: [] as string[] }))
vi.mock('~system/Runtime', () => ({
  getRealm: async () => ({ realmInfo: { realmName: runtime.realm } }),
  getSceneInformation: async () => ({
    urn: 'urn:decentraland:entity:example',
    metadataJson: JSON.stringify({ scene: { base: '0,0', parcels: runtime.parcels } }),
  }),
}))
vi.mock('../src/consent/ConsentOverlay.js', () => ({ mountConsentOverlay: vi.fn() }))

import { DclAnalyticsProbe, sceneRefForApi, startVirviAnalytics, stopVirviAnalytics } from '../src/analytics.js'

afterEach(async () => {
  await stopVirviAnalytics()
  vi.restoreAllMocks()
})

it.each([400, 401, 5376])('keeps all %i World parcels locally and sends valid consent and ingest requests', async (count) => {
  runtime.parcels = Array.from({ length: count }, (_, i) => [i % 84, Math.floor(i / 84)].join(','))
  const [x, z] = runtime.parcels[count - 1].split(',').map(Number)
  vi.spyOn(DclAnalyticsProbe.prototype, 'getPlayerPose').mockReturnValue({
    position: { x: x * 16 + 1, y: 0, z: z * 16 + 1 }, headingDeg: 0,
  })
  const posts = new Map<string, string>()
  const adapter = {
    getPlatformUser: async () => ({ isGuest: true, id: 'guest-test' }),
    getEnvironment: async () => ({}),
    registerSystem: vi.fn(),
    signedRequest: async (url: string, init: { method: string; body: string }) => {
      if (init.method === 'POST') posts.set(new URL(url).pathname, init.body)
      return { status: 200, body: '{}' }
    },
  } as unknown as DclAdapter
  const collector = await startVirviAnalytics({ adapter })
  expect(collector).not.toBeNull()
  collector!.tick()
  expect(collector!.inside).toBe(true)
  expect(posts.size).toBe(0)
  await (collector!.consent as AnalyticsConsent).decide('accept')
  await stopVirviAnalytics()

  const consent = JSON.parse(posts.get('/api/analytics/consent')!)
  const batch = JSON.parse(posts.get('/api/ingest')!)
  expect(consent.scene).toMatchObject({ worldName: runtime.realm, baseParcel: '0,0', entityId: 'example' })
  expect(validateSceneRef(consent.scene)).not.toBeNull()
  expect(consent.scene.parcels).toEqual(count <= 400 ? runtime.parcels : undefined)
  expect(batch.scene).toEqual(consent.scene)
  expect(checkBatch(batch, Date.now())).toMatchObject({ ok: true })
})

it('leaves Genesis City parcel validation intact', () => {
  const parcels = Array.from({ length: 401 }, (_, i) => [i % 20, Math.floor(i / 20)].join(','))
  const land = { realm: 'main', isWorld: false, isPreview: false, baseParcel: '0,0', parcels }
  expect(sceneRefForApi(land)).toEqual(land)
  expect(validateSceneRef(sceneRefForApi(land))).toBeNull()
})
