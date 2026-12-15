import { engine, Transform } from '@dcl/sdk/ecs'
import { getRealm } from '~system/Runtime'
import { changeRealm, teleportTo } from '~system/RestrictedActions'
import { ColyseusManager } from '@virvixr/client'
import type { HUDPanelType, RemoteSceneRow } from '@virvixr/shared'
import {
  applyInstanceTransformInput,
  DclHUDRenderer,
  decideHud,
  nudgeInstanceTransform,
  parcelOf,
  setSceneActionHandler,
  type RemoteInstanceTransform,
  type TransformAxis,
  type TransformField,
  type WearableLocation,
} from '@virvixr/adapter-dcl/hud'
import { DEFAULT_API_URL, DEFAULT_WSS_URL, WearableSession } from './session.js'
import { MyScenesPanel } from './MyScenesPanel.js'

const OVERVIEW_POLL_SEC = 10
const LOCATION_POLL_SEC = 1
const LEAVE_GRACE_SEC = 30
const PANEL_SAVE_DEBOUNCE_SEC = 2

const session = new WearableSession(DEFAULT_API_URL)
const renderer = new DclHUDRenderer()
const colyseus = new ColyseusManager()

let collapsed = false
let pickedSceneId: string | null = null
let activeSceneId: string | null = null
let activeRole: RemoteSceneRow['role'] | null = null
let inSceneHudLocked = false
let hiddenForSec = 0
let currentWhere: WearableLocation = { parcel: '0,0', realm: { isWorld: false, worldName: null } }
let cachedInstances = new Map<string, RemoteInstanceTransform[]>()
let pendingPanelSave: { sceneId: string; panel: string; waitSec: number } | null = null

async function readLocation(): Promise<WearableLocation> {
  const pos = Transform.getOrNull(engine.PlayerEntity)?.position
  const parcel = pos ? parcelOf(pos.x, pos.z) : currentWhere.parcel
  let isWorld = false
  let worldName: string | null = null
  try {
    const { realmInfo } = await getRealm({})
    if (realmInfo?.realmName && /\.dcl\.eth$/i.test(realmInfo.realmName)) {
      isWorld = true
      worldName = realmInfo.realmName
    }
  } catch {
    // Keep default Genesis City assumption if runtime omits realmInfo
  }
  return { parcel, realm: { isWorld, worldName } }
}

async function refreshLayout(sceneId: string): Promise<void> {
  try {
    const { scene } = await session.http.getScene(sceneId)
    const activePreset = (scene as any)?.presets?.find((p: any) => p.id === (scene as any).activePresetId) ?? (scene as any)?.presets?.[0]
    const elements = (activePreset?.elements ?? []).map((el: any) => ({
      id: el.id,
      name: el.name || 'Unnamed',
      type: el.type,
      enabled: el.enabled !== false,
      copies: Array.isArray(el.instances) ? el.instances.length : 0,
      click: el.clickEvent ?? null,
      frame: el.properties?.frame ?? null,
    }))
    cachedInstances = new Map()
    for (const el of activePreset?.elements ?? []) {
      cachedInstances.set(
        el.id,
        (el.instances ?? []).map((inst: any) => ({
          id: inst.id,
          position: inst.position ?? { x: 0, y: 0, z: 0 },
          rotation: inst.rotation ?? { x: 0, y: 0, z: 0 },
          scale: inst.scale ?? { x: 1, y: 1, z: 1 },
        })),
      )
    }
    renderer.setLayout(elements)
  } catch (err) {
    renderer.setEditMessage(err instanceof Error ? err.message : 'Could not load layout', true)
  }
}

async function connectRemoteScene(row: RemoteSceneRow): Promise<void> {
  if (activeSceneId === row.sceneId) return
  colyseus.leaveRoom()
  activeSceneId = row.sceneId
  activeRole = row.role
  hiddenForSec = 0

  renderer.setActive(true)
  renderer.setSceneRole(row.role)
  renderer.updateConnectionState('connecting', { sceneId: row.sceneId, sceneName: row.name })

  try {
    await session.ensureSignedIn()
    colyseus.connect(DEFAULT_WSS_URL)
    await colyseus.joinSceneRoom(row.sceneId, {
      sessionToken: session.http.auth.token,
      clientType: 'analytics',
      source: 'wearable',
      hud: true,
    })
    renderer.updateConnectionState('connected', { sceneId: row.sceneId, sceneName: row.name })
    if (row.lastPanel) {
      renderer.openPanel(row.lastPanel as HUDPanelType)
    }
    await refreshLayout(row.sceneId)
  } catch (err) {
    renderer.updateConnectionState('error', { error: err instanceof Error ? err.message : String(err) })
  }
}

async function reconcileHandOff(): Promise<void> {
  const decision = decideHud(session.state.scenes, currentWhere, pickedSceneId)
  inSceneHudLocked = decision.reason === 'in-scene-hud'

  if (!decision.showHud || !decision.sceneId) {
    renderer.setActive(false)
    return
  }

  hiddenForSec = 0
  const target = session.state.scenes.find((r) => r.sceneId === decision.sceneId)
  if (!target) return
  if (activeSceneId !== target.sceneId) {
    await connectRemoteScene(target)
  } else {
    renderer.setActive(true)
    renderer.setSceneRole(target.role)
  }
}

async function handleTeleport(row: RemoteSceneRow): Promise<void> {
  try {
    if (row.world) {
      await changeRealm({ realm: row.world })
      return
    }
    if (row.baseParcel) {
      const [xStr, yStr] = row.baseParcel.split(',')
      const x = Number(xStr)
      const y = Number(yStr)
      if (Number.isFinite(x) && Number.isFinite(y)) {
        await teleportTo({ worldCoordinates: { x, y } })
      }
    }
  } catch {
    // Player declined teleport or runtime blocked it — ignore silently
  }
}

function wireRemoteActions(): void {
  setSceneActionHandler(async (action: string, data?: any) => {
    if (!activeSceneId) return
    if (action === 'media_place') {
      renderer.setEditMessage('Place from inside the scene', true)
      return
    }
    if (activeRole === 'viewer') {
      renderer.setEditMessage('View-only role cannot edit this scene', true)
      return
    }
    if (action === 'layout_instances' && typeof data?.elementId === 'string') {
      await refreshLayout(activeSceneId)
      renderer.setRemoteInstances(data.elementId, cachedInstances.get(data.elementId) ?? [])
      return
    }
    if (action === 'layout_duplicate' && typeof data?.elementId === 'string') {
      try {
        await session.http.duplicateElement(data.elementId, { mode: 'instance' })
        await refreshLayout(activeSceneId)
        renderer.setEditMessage('Duplicated item')
      } catch (err) {
        renderer.setEditMessage(err instanceof Error ? err.message : 'Duplicate failed', true)
      }
      return
    }
    if (action === 'instance_nudge' || action === 'instance_update') {
      const instanceId = String(data?.instanceId ?? '')
      const field = data?.field as TransformField
      const axis = data?.axis as TransformAxis
      let found: RemoteInstanceTransform | null = null
      let ownerElementId: string | null = null
      for (const [elId, list] of cachedInstances.entries()) {
        const hit = list.find((i) => i.id === instanceId)
        if (hit) {
          found = hit
          ownerElementId = elId
          break
        }
      }
      if (!found || !ownerElementId) return
      const patch =
        action === 'instance_nudge'
          ? nudgeInstanceTransform(found, field, axis, Number(data?.delta ?? 0))
          : applyInstanceTransformInput(found, field, axis, String(data?.value ?? ''))
      if (!patch) return
      try {
        await session.http.updateInstance(instanceId, patch)
        Object.assign(found, patch)
        renderer.setRemoteInstances(ownerElementId, cachedInstances.get(ownerElementId) ?? [])
      } catch (err) {
        renderer.setEditMessage(err instanceof Error ? err.message : 'Transform update failed', true)
      }
    }
  })
}

export function main(): void {
  wireRemoteActions()
  renderer.setActive(false)
  renderer.init({
    mode: 'remote',
    onPanelChange: (panel) => {
      if (activeSceneId && panel) {
        pendingPanelSave = { sceneId: activeSceneId, panel, waitSec: PANEL_SAVE_DEBOUNCE_SEC }
      }
    },
    extra: () =>
      MyScenesPanel({
        scenes: session.state.scenes,
        loaded: session.state.loaded,
        stale: session.state.stale,
        activeSceneId,
        inSceneHudLocked,
        collapsed,
        onToggleCollapse: () => { collapsed = !collapsed },
        onOpenScene: (sceneId) => {
          pickedSceneId = sceneId
          void reconcileHandOff()
        },
        onTeleport: (row) => { void handleTeleport(row) },
      }),
  })

  let overviewTimer = OVERVIEW_POLL_SEC
  let locationTimer = LOCATION_POLL_SEC

  engine.addSystem((dt: number) => {
    overviewTimer += dt
    locationTimer += dt

    if (pendingPanelSave) {
      pendingPanelSave.waitSec -= dt
      if (pendingPanelSave.waitSec <= 0) {
        const { sceneId, panel } = pendingPanelSave
        pendingPanelSave = null
        void session.saveLastPanel(sceneId, panel)
      }
    }

    if (activeSceneId && inSceneHudLocked) {
      hiddenForSec += dt
      if (hiddenForSec >= LEAVE_GRACE_SEC) {
        colyseus.leaveRoom()
        activeSceneId = null
        hiddenForSec = 0
      }
    }

    if (overviewTimer >= OVERVIEW_POLL_SEC) {
      overviewTimer = 0
      void session.pollOverview().then(() => reconcileHandOff())
    }

    if (locationTimer >= LOCATION_POLL_SEC) {
      locationTimer = 0
      void readLocation().then((loc) => {
        currentWhere = loc
        void reconcileHandOff()
      })
    }
  })
}
