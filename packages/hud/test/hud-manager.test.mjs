import assert from 'node:assert/strict'
import test from 'node:test'
import { HUDPanelType } from '@virvixr/shared'
import { HUDManager } from '../dist/HUDManager.js'
import { PanelRegistry } from '../dist/PanelRegistry.js'

test('PanelRegistry ignores unknown panel identifiers', () => {
  const reg = new PanelRegistry()
  reg.show('__proto__')
  reg.show('nonexistent_panel')
  assert.deepEqual(reg.getVisiblePanels(), [])
  reg.show(HUDPanelType.SCENE_LAYOUT)
  assert.deepEqual(reg.getVisiblePanels(), [HUDPanelType.SCENE_LAYOUT])
})

test('HUDManager ignores malformed Colyseus payloads and unknown panels without throwing', () => {
  const handlers = new Map()
  const shownPanels = []
  const notifications = []
  const renderer = {
    supportsPanel: () => true,
    showPanel: (panel, state) => shownPanels.push([panel, state]),
    hidePanel: () => {},
    showNotification: (n) => notifications.push(n),
    renderAssetGrid: () => {},
    renderBudgetMeter: () => {},
    renderWorldStatusGrid: () => {},
    showTransformGizmo: () => {},
    hideTransformGizmo: () => {},
    showUpgradePrompt: () => {},
  }
  const colyseus = {
    onMessage: (type, cb) => handlers.set(type, cb),
    send: () => {},
  }
  const hud = new HUDManager({
    renderer,
    http: {},
    colyseus,
    storage: { videos: { configs: {} }, images: { configs: {} }, models: { configs: {} }, sounds: { configs: {} } },
    budgetLimits: { maxFileSizeBytes: 1e7, maxTriangleCount: 1e5, maxTextureCount: 100, maxMaterialCount: 100, maxEntityCount: 200 },
  })
  hud.init()

  // Malformed payloads must not throw or pollute state
  for (const bad of [null, undefined, 'str', 123, []]) {
    handlers.get('command_center_status')(bad)
    handlers.get('scene_video_status')(bad)
    handlers.get('hud_state_update')(bad)
  }
  handlers.get('hud_state_update')({ panel: '__proto__', visible: true, state: { a: 1 } })
  handlers.get('hud_state_update')({ panel: HUDPanelType.SCENE_LAYOUT, visible: 'yes' })
  assert.equal(shownPanels.length, 0)

  // Non-string displayName falls back cleanly instead of "[object Object]"
  handlers.get('host_joined')({ displayName: { evil: true } })
  assert.equal(notifications.at(-1).title, 'Someone joined as host')

  // Valid hud_state_update works and drops non-object state
  handlers.get('hud_state_update')({ panel: HUDPanelType.SCENE_LAYOUT, visible: true, state: ['not-obj'] })
  assert.equal(shownPanels.length, 1)
  assert.equal(shownPanels[0][0], HUDPanelType.SCENE_LAYOUT)
  assert.equal(shownPanels[0][1].data, undefined)
})
