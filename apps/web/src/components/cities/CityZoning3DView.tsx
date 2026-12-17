'use client'
// Interactive 3D Building & Rental Volume Viewer for Virvi City scenes.
// Renders the scene's actual placed 3D models (GLBs) alongside each zoned building's
// 3D editable volume (minX..maxX, minY..maxY, minZ..maxZ) in exact Decentraland coordinates.
// Client-only: load with `dynamic(() => import('./CityZoning3DView'), { ssr: false })`.
import { Component, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Canvas, useThree } from '@react-three/fiber'
import { OrbitControls, useGLTF } from '@react-three/drei'
import * as THREE from 'three'
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js'
import { useGltfAnimations } from '@/components/three/useGltfAnimations'
import type { EditArea } from '@virvixr/shared'
import type { CityZone, SceneCityBuildingRecord } from '@/lib/api'
import {
  CITY_ZONE_VISUALS,
  effectiveAreaY,
  type Scene3DElementPreview,
} from '@/lib/city-zoning'
import { MODEL_TURN, toThreeTransform, worldMatrices } from '@/lib/scene-transform'
import { hasWebGL } from '@/lib/webgl'
import { useI18n } from '@/lib/i18n/context'

export interface CityZoning3DViewProps {
  buildings: readonly SceneCityBuildingRecord[]
  sceneItems: readonly Scene3DElementPreview[]
  editingId: string | null
  draftArea: EditArea | null
  draftZone: CityZone
  draftHasOverlap: boolean
  onSelectBuilding: (b: SceneCityBuildingRecord) => void
  fallback2D: ReactNode
}

type CameraPreset = 'fit' | 'focus' | 'top'

class ErrorBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

function areaToBox(area: EditArea) {
  const { minY, maxY, bounded } = effectiveAreaY(area)
  const sx = Math.max(0.2, area.maxX - area.minX)
  const sy = Math.max(0.2, maxY - minY)
  const sz = Math.max(0.2, area.maxZ - area.minZ)
  // Decentraland +X is East (+X in three), +Y is Up (+Y in three), +Z is North (-Z in three)
  const cx = (area.minX + area.maxX) / 2
  const cy = (minY + maxY) / 2
  const cz = -((area.minZ + area.maxZ) / 2)
  return { center: [cx, cy, cz] as [number, number, number], size: [sx, sy, sz] as [number, number, number], bounded, minY, maxY }
}

function computeSceneBounds(
  buildings: readonly SceneCityBuildingRecord[],
  draftArea: EditArea | null,
  sceneItems: readonly Scene3DElementPreview[],
) {
  const xs: number[] = []
  const zs: number[] = []
  const ys: number[] = [0]

  const addArea = (a: EditArea) => {
    xs.push(a.minX, a.maxX)
    zs.push(a.minZ, a.maxZ)
    const y = effectiveAreaY(a)
    ys.push(y.minY, y.maxY)
  }
  for (const b of buildings) addArea(b.area)
  if (draftArea) addArea(draftArea)
  for (const item of sceneItems) {
    xs.push(item.position.x)
    zs.push(item.position.z)
    ys.push(item.position.y, item.position.y + 4)
  }

  if (xs.length === 0) {
    return { minX: 0, maxX: 32, minZ: 0, maxZ: 32, maxY: 12 }
  }
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minZ: Math.min(...zs),
    maxZ: Math.max(...zs),
    maxY: Math.max(8, ...ys),
  }
}

export default function CityZoning3DView(props: CityZoning3DViewProps) {
  const { t } = useI18n()
  const [webgl] = useState(() => typeof document !== 'undefined' && hasWebGL())
  const [showModels, setShowModels] = useState(true)
  const [camSeq, setCamSeq] = useState(0)
  const [camPreset, setCamPreset] = useState<CameraPreset>('fit')

  const focusArea = useMemo(() => {
    if (props.draftArea) return props.draftArea
    if (props.editingId) {
      return props.buildings.find((b) => b.id === props.editingId)?.area ?? null
    }
    return props.buildings[0]?.area ?? null
  }, [props.draftArea, props.editingId, props.buildings])

  const triggerCamera = (preset: CameraPreset) => {
    setCamPreset(preset)
    setCamSeq((n) => n + 1)
  }

  if (!webgl) return <>{props.fallback2D}</>

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] text-gray-400">{t('virviCities.owner3dHint')}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          {focusArea && (
            <button
              type="button"
              onClick={() => triggerCamera('focus')}
              className="rounded border border-gray-700 bg-gray-900 px-2 py-1 text-[11px] text-gray-200 hover:bg-gray-800"
            >
              {t('virviCities.owner3dFocus')}
            </button>
          )}
          <button
            type="button"
            onClick={() => triggerCamera('fit')}
            className="rounded border border-gray-700 bg-gray-900 px-2 py-1 text-[11px] text-gray-200 hover:bg-gray-800"
          >
            {t('virviCities.owner3dFitAll')}
          </button>
          <button
            type="button"
            onClick={() => triggerCamera('top')}
            className="rounded border border-gray-700 bg-gray-900 px-2 py-1 text-[11px] text-gray-200 hover:bg-gray-800"
          >
            {t('virviCities.owner3dTopView')}
          </button>
          {props.sceneItems.length > 0 && (
            <button
              type="button"
              onClick={() => setShowModels((v) => !v)}
              className="rounded border border-gray-700 bg-gray-900 px-2 py-1 text-[11px] text-gray-200 hover:bg-gray-800"
            >
              {showModels ? t('virviCities.owner3dHideModels') : t('virviCities.owner3dShowModels')}
            </button>
          )}
        </div>
      </div>

      <div className="relative h-[380px] w-full overflow-hidden rounded-lg border border-gray-800 bg-[#070b14]">
        <ErrorBoundary fallback={props.fallback2D}>
          <Canvas dpr={[1, 2]} camera={{ fov: 45, near: 0.2, far: 2500 }}>
            <color attach="background" args={['#070b14']} />
            <hemisphereLight args={['#ffffff', '#263042', 1.25]} />
            <directionalLight position={[40, 80, 35]} intensity={1.5} />
            <directionalLight position={[-30, 50, -40]} intensity={0.55} />

            <CityGround
              buildings={props.buildings}
              draftArea={props.draftArea}
              sceneItems={props.sceneItems}
            />

            {showModels && <ScenePlacedItems items={props.sceneItems} />}

            {/* Existing city building volumes */}
            {props.buildings.map((b) => {
              const isEditingThis = props.editingId === b.id && props.draftArea !== null
              if (isEditingThis) return null
              const vis = CITY_ZONE_VISUALS[b.zone]
              return (
                <RentalVolumeBox
                  key={b.id}
                  area={b.area}
                  color={vis.stroke}
                  opacity={b.status === 'leased' ? 0.22 : 0.16}
                  highlighted={props.editingId === b.id}
                  onClick={() => props.onSelectBuilding(b)}
                />
              )
            })}

            {/* Live draft 3D volume */}
            {props.draftArea && (
              <RentalVolumeBox
                area={props.draftArea}
                color={props.draftHasOverlap ? '#f87171' : '#facc15'}
                opacity={0.26}
                highlighted
              />
            )}

            <OrbitControls makeDefault maxPolarAngle={Math.PI / 2 - 0.02} minDistance={3} maxDistance={600} />
            <CameraRig
              preset={camPreset}
              seq={camSeq}
              buildings={props.buildings}
              draftArea={props.draftArea}
              sceneItems={props.sceneItems}
              focusArea={focusArea}
            />
          </Canvas>
        </ErrorBoundary>
      </div>
    </div>
  )
}

function CityGround({
  buildings,
  draftArea,
  sceneItems,
}: {
  buildings: readonly SceneCityBuildingRecord[]
  draftArea: EditArea | null
  sceneItems: readonly Scene3DElementPreview[]
}) {
  const { minX, maxX, minZ, maxZ, gridGeo, parcelGeo } = useMemo(() => {
    const b = computeSceneBounds(buildings, draftArea, sceneItems)
    const pad = 16
    const x0 = Math.floor((b.minX - pad) / 16) * 16
    const x1 = Math.ceil((b.maxX + pad) / 16) * 16
    const z0 = Math.floor((b.minZ - pad) / 16) * 16
    const z1 = Math.ceil((b.maxZ + pad) / 16) * 16

    const fine: number[] = []
    const parcel: number[] = []
    const step = Math.max(x1 - x0, z1 - z0) > 128 ? 8 : 4
    for (let x = x0; x <= x1; x += step) {
      const target = x % 16 === 0 ? parcel : fine
      target.push(x, 0.01, -z0, x, 0.01, -z1)
    }
    for (let z = z0; z <= z1; z += step) {
      const target = z % 16 === 0 ? parcel : fine
      target.push(x0, 0.01, -z, x1, 0.01, -z)
    }

    const g1 = new THREE.BufferGeometry()
    g1.setAttribute('position', new THREE.Float32BufferAttribute(fine, 3))
    const g2 = new THREE.BufferGeometry()
    g2.setAttribute('position', new THREE.Float32BufferAttribute(parcel, 3))

    return { minX: x0, maxX: x1, minZ: z0, maxZ: z1, gridGeo: g1, parcelGeo: g2 }
  }, [buildings, draftArea, sceneItems])

  useEffect(() => () => {
    gridGeo.dispose()
    parcelGeo.dispose()
  }, [gridGeo, parcelGeo])

  const w = Math.max(32, maxX - minX)
  const d = Math.max(32, maxZ - minZ)
  const cx = (minX + maxX) / 2
  const cz = -((minZ + maxZ) / 2)

  return (
    <group>
      <mesh position={[cx, -0.02, cz]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[w, d]} />
        <meshStandardMaterial color="#111622" roughness={0.95} metalness={0.05} />
      </mesh>
      <lineSegments geometry={gridGeo}>
        <lineBasicMaterial color="#1e2638" />
      </lineSegments>
      <lineSegments geometry={parcelGeo}>
        <lineBasicMaterial color="#3b4760" />
      </lineSegments>
    </group>
  )
}

function RentalVolumeBox({
  area,
  color,
  opacity,
  highlighted = false,
  onClick,
}: {
  area: EditArea
  color: string
  opacity: number
  highlighted?: boolean
  onClick?: () => void
}) {
  const { center, size, bounded, minY } = useMemo(() => areaToBox(area), [area])

  const edgesGeo = useMemo(() => {
    const box = new THREE.BoxGeometry(size[0], size[1], size[2])
    const edges = new THREE.EdgesGeometry(box)
    box.dispose()
    return edges
  }, [size])

  useEffect(() => () => edgesGeo.dispose(), [edgesGeo])

  const floorY = minY - center[1] + 0.02

  return (
    <group position={center}>
      {/* Translucent 3D volume */}
      <mesh
        onClick={
          onClick
            ? (e) => {
                e.stopPropagation()
                onClick()
              }
            : undefined
        }
      >
        <boxGeometry args={size} />
        <meshBasicMaterial
          color={color}
          transparent
          opacity={opacity}
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>

      {/* Crisp wireframe edges */}
      <lineSegments geometry={edgesGeo}>
        <lineBasicMaterial color={color} transparent opacity={highlighted ? 1 : 0.85} />
      </lineSegments>

      {/* Solid-tinted floor pad so exact ground elevation is unmistakable */}
      <mesh position={[0, floorY, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[size[0], size[2]]} />
        <meshBasicMaterial color={color} transparent opacity={highlighted ? 0.32 : 0.2} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>

      {/* Distinct ceiling cap when vertical bounds (minY/maxY) are explicitly configured */}
      {bounded && (
        <mesh position={[0, size[1] / 2 - 0.01, 0]} rotation={[Math.PI / 2, 0, 0]}>
          <planeGeometry args={[size[0], size[2]]} />
          <meshBasicMaterial color={color} transparent opacity={highlighted ? 0.24 : 0.14} depthWrite={false} side={THREE.DoubleSide} />
        </mesh>
      )}
    </group>
  )
}

function ScenePlacedItems({ items }: { items: readonly Scene3DElementPreview[] }) {
  const matrices = useMemo(() => {
    const list = items.map((i) => ({
      id: i.id,
      parentId: i.parentInstanceId,
      position: i.position,
      rotation: i.rotation,
      scale: i.scale,
    }))
    return worldMatrices(list)
  }, [items])

  return (
    <group>
      {items.map((item) => {
        const matArr = matrices.get(item.id)
        const tr = toThreeTransform(item)
        const pos = new THREE.Vector3()
        const quat = new THREE.Quaternion()
        const scl = new THREE.Vector3()
        if (matArr) {
          const m = new THREE.Matrix4().fromArray(matArr)
          m.decompose(pos, quat, scl)
        } else {
          pos.set(...tr.position)
          quat.setFromEuler(new THREE.Euler(tr.rotation[0], tr.rotation[1], tr.rotation[2], tr.order))
          scl.set(...tr.scale)
        }

        if (item.type === 'model' && item.modelSrc) {
          return (
            <group key={item.id} position={pos} quaternion={quat} scale={scl}>
              <ErrorBoundary fallback={<ModelStandIn />}>
                <Suspense fallback={<ModelStandIn />}>
                  <GlbBuilding url={item.modelSrc} />
                </Suspense>
              </ErrorBoundary>
            </group>
          )
        }

        // Subtle stand-in for placed images/screens
        return (
          <mesh key={item.id} position={pos} quaternion={quat} scale={scl}>
            <planeGeometry args={[1, 1]} />
            <meshStandardMaterial color="#475569" transparent opacity={0.45} side={THREE.DoubleSide} />
          </mesh>
        )
      })}
    </group>
  )
}

function GlbBuilding({ url }: { url: string }) {
  const { scene, animations } = useGLTF(url)
  const cloned = useMemo(() => {
    const o = cloneSkeleton(scene)
    o.traverse((child) => {
      if (child.name.includes('_collider')) child.visible = false
    })
    return o
  }, [scene])
  useGltfAnimations(cloned, animations)
  return <primitive object={cloned} rotation-y={MODEL_TURN} />
}

function ModelStandIn() {
  return (
    <mesh position={[0, 1.5, 0]}>
      <boxGeometry args={[2, 3, 2]} />
      <meshStandardMaterial color="#334155" transparent opacity={0.35} />
    </mesh>
  )
}

function CameraRig({
  preset,
  seq,
  buildings,
  draftArea,
  sceneItems,
  focusArea,
}: {
  preset: CameraPreset
  seq: number
  buildings: readonly SceneCityBuildingRecord[]
  draftArea: EditArea | null
  sceneItems: readonly Scene3DElementPreview[]
  focusArea: EditArea | null
}) {
  const camera = useThree((s) => s.camera)
  const controls = useThree((s) => s.controls) as unknown as { target: THREE.Vector3; update: () => void } | null
  const initialized = useRef(false)
  const framedContent = useRef(false)
  const lastSeq = useRef(0)
  const latestRef = useRef({ buildings, draftArea, sceneItems, focusArea })
  latestRef.current = { buildings, draftArea, sceneItems, focusArea }
  const hasContent = buildings.length > 0 || sceneItems.length > 0

  useEffect(() => {
    const seqChanged = seq !== lastSeq.current
    const firstContentFrame = hasContent && !framedContent.current && seq === 0
    if (initialized.current && !seqChanged && !firstContentFrame) return
    initialized.current = true
    if (hasContent) framedContent.current = true
    lastSeq.current = seq

    const cur = latestRef.current
    if (preset === 'focus' && cur.focusArea) {
      const box = areaToBox(cur.focusArea)
      const [cx, cy, cz] = box.center
      const span = Math.max(box.size[0], box.size[1], box.size[2], 8)
      camera.position.set(cx + span * 1.15, cy + span * 0.85 + 3, cz + span * 1.25)
      camera.lookAt(cx, cy, cz)
      if (controls) {
        controls.target.set(cx, cy, cz)
        controls.update()
      }
      return
    }

    const b = computeSceneBounds(cur.buildings, cur.draftArea, cur.sceneItems)
    const cx = (b.minX + b.maxX) / 2
    const cz = -((b.minZ + b.maxZ) / 2)
    const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ, 24)

    if (preset === 'top') {
      camera.position.set(cx, span * 1.35 + 14, cz + 0.01)
      camera.lookAt(cx, 0, cz)
    } else {
      camera.position.set(cx + span * 0.7, span * 0.72 + 10, cz + span * 0.95 + 10)
      camera.lookAt(cx, b.maxY * 0.25, cz)
    }
    if (controls) {
      controls.target.set(cx, preset === 'top' ? 0 : b.maxY * 0.25, cz)
      controls.update()
    }
  }, [preset, seq, hasContent, camera, controls])

  return null
}
