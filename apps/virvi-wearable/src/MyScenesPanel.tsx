import ReactEcs, { Label, UiEntity } from '@dcl/sdk/react-ecs'
import { Color4 } from '@dcl/sdk/math'
import type { RemoteSceneRow } from '@virvixr/shared'

export interface MyScenesPanelProps {
  scenes: RemoteSceneRow[]
  loaded: boolean
  stale: boolean
  activeSceneId: string | null
  inSceneHudLocked: boolean
  collapsed: boolean
  onToggleCollapse: () => void
  onOpenScene: (sceneId: string) => void
  onTeleport: (row: RemoteSceneRow) => void
}

const C = {
  bg: Color4.create(0.08, 0.09, 0.13, 0.92),
  card: Color4.create(0.13, 0.15, 0.21, 0.95),
  cardActive: Color4.create(0.18, 0.24, 0.38, 0.95),
  accent: Color4.create(0.24, 0.51, 0.96, 1),
  btn: Color4.create(0.22, 0.25, 0.33, 1),
  btnDisabled: Color4.create(0.16, 0.18, 0.23, 0.6),
  text: Color4.create(0.95, 0.96, 0.98, 1),
  dim: Color4.create(0.65, 0.7, 0.78, 1),
  warn: Color4.create(0.98, 0.75, 0.24, 1),
  live: Color4.create(0.95, 0.28, 0.28, 1),
}

/**
 * Top-left My Scenes panel rendered by the Virvi Smart Wearable (LIV-192).
 * Stays visible everywhere (even when standing in a scene whose own HUD is active)
 * and never overlaps the top-right scene HUD.
 */
export function MyScenesPanel(props: MyScenesPanelProps) {
  const { scenes, loaded, stale, activeSceneId, inSceneHudLocked, collapsed } = props

  return (
    <UiEntity
      uiTransform={{
        positionType: 'absolute',
        position: { left: 12, top: 62 },
        width: collapsed ? 156 : 316,
        flexDirection: 'column',
        padding: 8,
      }}
      uiBackground={{ color: C.bg }}
    >
      <UiEntity
        uiTransform={{
          width: '100%',
          height: 26,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <Label
          value={stale ? 'My Scenes (stale)' : 'My Scenes'}
          fontSize={12}
          color={stale ? C.warn : C.text}
          textAlign="middle-left"
        />
        <UiEntity
          uiTransform={{ width: 52, height: 22, alignItems: 'center', justifyContent: 'center' }}
          uiBackground={{ color: C.btn }}
          onMouseDown={props.onToggleCollapse}
        >
          <Label value={collapsed ? 'Expand' : 'Hide'} fontSize={10} color={C.text} />
        </UiEntity>
      </UiEntity>

      {!collapsed && (
        <UiEntity uiTransform={{ width: '100%', flexDirection: 'column', margin: { top: 6 } }}>
          {stale && (
            <Label
              value="Virvi unreachable — retrying"
              fontSize={10}
              color={C.warn}
              textAlign="middle-left"
              uiTransform={{ width: '100%', height: 18, margin: { bottom: 4 } }}
            />
          )}

          {!loaded && scenes.length === 0 ? (
            <Label value="Loading your Virvi scenes…" fontSize={11} color={C.dim} uiTransform={{ height: 24 }} />
          ) : scenes.length === 0 ? (
            <Label
              value="No Virvi scenes yet — set one up from its in-world HUD or virvi.io"
              fontSize={10}
              color={C.dim}
              textAlign="top-left"
              uiTransform={{ width: '100%', height: 32 }}
            />
          ) : (
            scenes.slice(0, 8).map((row) => {
              const isSelected = activeSceneId === row.sceneId
              const canOpen = !inSceneHudLocked && row.role !== 'viewer'
              const canGo = Boolean(row.world || row.baseParcel)
              const statsLine = `Now ${row.visitorsNow} · Today ${row.todayVisitors} · Peak ${row.todayPeak}`
              const presetLine = row.activePreset ? row.activePreset.name : 'No preset'

              return (
                <UiEntity
                  key={row.sceneId}
                  uiTransform={{
                    width: '100%',
                    flexDirection: 'column',
                    padding: 6,
                    margin: { bottom: 4 },
                  }}
                  uiBackground={{ color: isSelected ? C.cardActive : C.card }}
                >
                  <UiEntity
                    uiTransform={{
                      width: '100%',
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <Label value={row.name} fontSize={11} color={C.text} textAlign="middle-left" uiTransform={{ maxWidth: 168 }} />
                    <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
                      {row.streamLive && (
                        <Label value="● LIVE" fontSize={10} color={C.live} uiTransform={{ margin: { right: 6 } }} />
                      )}
                      <UiEntity
                        uiTransform={{ width: 44, height: 22, alignItems: 'center', justifyContent: 'center', margin: { right: 4 } }}
                        uiBackground={{ color: canOpen ? (isSelected ? C.accent : C.btn) : C.btnDisabled }}
                        onMouseDown={() => { if (canOpen) props.onOpenScene(row.sceneId) }}
                      >
                        <Label value={row.role === 'viewer' ? 'Stats' : 'Open'} fontSize={10} color={canOpen ? C.text : C.dim} />
                      </UiEntity>
                      {canGo && (
                        <UiEntity
                          uiTransform={{ width: 32, height: 22, alignItems: 'center', justifyContent: 'center' }}
                          uiBackground={{ color: C.btn }}
                          onMouseDown={() => props.onTeleport(row)}
                        >
                          <Label value="Go" fontSize={10} color={C.text} />
                        </UiEntity>
                      )}
                    </UiEntity>
                  </UiEntity>
                  <Label value={statsLine} fontSize={10} color={C.dim} textAlign="middle-left" uiTransform={{ height: 15 }} />
                  <Label value={`${presetLine} · ${row.role}`} fontSize={10} color={C.dim} textAlign="middle-left" uiTransform={{ height: 15 }} />
                </UiEntity>
              )
            })
          )}
        </UiEntity>
      )}
    </UiEntity>
  )
}
