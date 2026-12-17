'use client'

import { type ComponentRef, useCallback, useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { Canvas, useThree } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import { computeModelFraming, type ModelFraming } from '@/lib/asset-preview'
import { useI18n } from '@/lib/i18n/context'
import { useGltfAnimations } from '@/components/three/useGltfAnimations'

const CAMERA_FOV = 40

function disposeObject3D(root: THREE.Object3D) {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (mesh.geometry) mesh.geometry.dispose()
    if (mesh.material) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      for (const mat of mats) {
        for (const value of Object.values(mat)) {
          if (value instanceof THREE.Texture) value.dispose()
        }
        mat.dispose()
      }
    }
  })
}

function setSceneWireframe(root: THREE.Object3D, wireframe: boolean) {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (!mesh.isMesh || !mesh.material) return
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    for (const mat of mats) {
      if ('wireframe' in mat) {
        ;(mat as THREE.MeshStandardMaterial).wireframe = wireframe
      }
    }
  })
}

function SceneCameraSync({
  framing,
  resetTick,
  autoRotate,
  onUserInteract,
}: {
  framing: ModelFraming
  resetTick: number
  autoRotate: boolean
  onUserInteract: () => void
}) {
  const { camera } = useThree()
  const controlsRef = useRef<ComponentRef<typeof OrbitControls>>(null)

  useEffect(() => {
    const persp = camera as THREE.PerspectiveCamera
    persp.position.set(...framing.cameraPosition)
    persp.near = Math.max(0.01, framing.radius / 200)
    persp.far = framing.far
    persp.updateProjectionMatrix()
    if (controlsRef.current) {
      controlsRef.current.target.set(...framing.target)
      controlsRef.current.update()
    }
  }, [camera, framing, resetTick])

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping
      dampingFactor={0.08}
      autoRotate={autoRotate}
      autoRotateSpeed={1.6}
      minDistance={Math.max(0.15, framing.radius * 0.4)}
      maxDistance={Math.max(12, framing.radius * 10)}
      onStart={onUserInteract}
    />
  )
}

function AnimatedModel({
  object,
  animations,
}: {
  object: THREE.Object3D
  animations: readonly THREE.AnimationClip[]
}) {
  useGltfAnimations(object, animations)
  return <primitive object={object} />
}

type SnapshotCaptureFn = () => { thumbnailData: string; thumbnailContentType: string } | null

function CaptureBridge({
  captureRef,
  gridRef,
}: {
  captureRef: React.MutableRefObject<SnapshotCaptureFn | null>
  gridRef: React.MutableRefObject<THREE.GridHelper | null>
}) {
  const { gl, scene, camera } = useThree()
  useEffect(() => {
    captureRef.current = () => {
      const grid = gridRef.current
      const prevVisible = grid ? grid.visible : false
      if (grid) grid.visible = false
      gl.render(scene, camera)
      let dataUrl = gl.domElement.toDataURL('image/webp', 0.88)
      if (!dataUrl.startsWith('data:image/webp')) {
        dataUrl = gl.domElement.toDataURL('image/png')
      }
      if (grid) {
        grid.visible = prevVisible
        gl.render(scene, camera)
      }
      const comma = dataUrl.indexOf(',')
      if (comma < 0) return null
      const header = dataUrl.slice(5, comma)
      const thumbnailContentType = header.split(';')[0] || 'image/png'
      const thumbnailData = dataUrl.slice(comma + 1)
      return { thumbnailData, thumbnailContentType }
    }
    return () => {
      captureRef.current = null
    }
  }, [gl, scene, camera, captureRef, gridRef])
  return null
}

/**
 * Interactive Three.js 3D turntable viewer for GLB/GLTF assets on AssetDetail (LIV-21 Phase 2).
 * Loaded dynamically (`ssr: false`) on demand so browsing thumbnails incurs zero Three.js overhead.
 */
export default function Asset3DPreview({
  url,
  name,
  onClose,
  onCapturePreview,
  capturingPreview = false,
}: {
  url: string
  name: string
  onClose?: () => void
  onCapturePreview?: (img: { thumbnailData: string; thumbnailContentType: string }) => void | Promise<void>
  capturingPreview?: boolean
}) {
  const { t } = useI18n()
  const [sceneObj, setSceneObj] = useState<THREE.Object3D | null>(null)
  const [animations, setAnimations] = useState<THREE.AnimationClip[]>([])
  const [framing, setFraming] = useState<ModelFraming>(() =>
    computeModelFraming({ min: [-1, 0, -1], max: [1, 1, 1] }, CAMERA_FOV),
  )
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [reloadTick, setReloadTick] = useState(0)
  const [resetTick, setResetTick] = useState(0)
  const [autoRotate, setAutoRotate] = useState(true)
  const [wireframe, setWireframe] = useState(false)
  const captureRef = useRef<SnapshotCaptureFn | null>(null)
  const gridRef = useRef<THREE.GridHelper | null>(null)

  useEffect(() => {
    let cancelled = false
    let loadedRoot: THREE.Object3D | null = null
    setLoading(true)
    setError(false)
    setSceneObj(null)
    setAnimations([])

    const loader = new GLTFLoader()
    loader.setCrossOrigin('anonymous')
    loader.load(
      url,
      (gltf) => {
        if (cancelled) {
          disposeObject3D(gltf.scene)
          return
        }
        const root = gltf.scene
        root.traverse((child) => {
          // Match Decentraland / wizard preview behavior: hide invisible collider geometry.
          if (child.name.toLowerCase().includes('_collider')) {
            child.visible = false
          }
        })
        // Rotate 180° around Y so Decentraland-oriented GLBs open facing the viewer.
        root.rotation.y = Math.PI
        root.updateMatrixWorld(true)

        const box = new THREE.Box3()
        root.traverse((child) => {
          const mesh = child as THREE.Mesh
          if (mesh.isMesh && mesh.visible) {
            box.expandByObject(mesh)
          }
        })
        if (box.isEmpty()) {
          box.setFromObject(root)
        }

        const nextFraming = computeModelFraming(
          box.isEmpty()
            ? { min: [-1, 0, -1], max: [1, 1, 1] }
            : {
                min: [box.min.x, box.min.y, box.min.z],
                max: [box.max.x, box.max.y, box.max.z],
              },
          CAMERA_FOV,
        )
        root.position.set(...nextFraming.offset)
        loadedRoot = root
        setFraming(nextFraming)
        setSceneObj(root)
        setAnimations(Array.isArray(gltf.animations) ? gltf.animations : [])
        setLoading(false)
      },
      undefined,
      () => {
        if (cancelled) return
        setError(true)
        setLoading(false)
      },
    )

    return () => {
      cancelled = true
      if (loadedRoot) {
        disposeObject3D(loadedRoot)
      }
    }
  }, [url, reloadTick])

  useEffect(() => {
    if (sceneObj) {
      setSceneWireframe(sceneObj, wireframe)
    }
  }, [sceneObj, wireframe])

  const stopAutoRotate = useCallback(() => {
    setAutoRotate(false)
  }, [])

  return (
    <div
      className="relative flex aspect-square w-full flex-col overflow-hidden rounded-lg border border-gray-800 bg-gray-950"
      role="region"
      aria-label={t('assetDetail.preview3dRegion', { name })}
    >
      <div className="relative flex-1">
        {!error && (
          <Canvas
            dpr={[1, 2]}
            camera={{ fov: CAMERA_FOV, position: framing.cameraPosition, near: 0.05, far: framing.far }}
            gl={{ antialias: true, alpha: true, preserveDrawingBuffer: true, powerPreference: 'default' }}
          >
            <color attach="background" args={['#090d16']} />
            <hemisphereLight args={['#dce7ff', '#1f2937', 1.1]} />
            <directionalLight position={[6, 10, 6]} intensity={1.3} />
            <directionalLight position={[-6, 4, -6]} intensity={0.5} color="#a5b4fc" />
            <gridHelper
              ref={gridRef}
              args={[framing.gridSize, Math.min(24, Math.max(6, Math.round(framing.gridSize))), '#334155', '#1e293b']}
              position={[0, 0, 0]}
            />
            {sceneObj && <AnimatedModel object={sceneObj} animations={animations} />}
            <CaptureBridge captureRef={captureRef} gridRef={gridRef} />
            <SceneCameraSync
              framing={framing}
              resetTick={resetTick}
              autoRotate={autoRotate}
              onUserInteract={stopAutoRotate}
            />
          </Canvas>
        )}

        {loading && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-gray-950/85 text-xs text-gray-300">
            <span className="h-5 w-5 animate-spin rounded-full border-2 border-gray-600 border-t-blue-400" aria-hidden="true" />
            <span>{t('assetDetail.preview3dLoading')}</span>
          </div>
        )}

        {error && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-gray-950 p-4 text-center">
            <p className="text-xs text-gray-400">{t('assetDetail.preview3dFailed')}</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setReloadTick((n) => n + 1)}
                className="rounded-md bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700"
              >
                {t('assetDetail.preview3dRetry')}
              </button>
              {onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-md border border-gray-700 px-3 py-1.5 text-xs text-gray-300 hover:border-gray-600"
                >
                  {t('assetDetail.previewThumbnail')}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-gray-800 bg-gray-900/90 px-2.5 py-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setAutoRotate((v) => !v)}
            aria-pressed={autoRotate}
            className={`rounded px-2 py-1 transition-colors ${autoRotate ? 'bg-blue-600/25 text-blue-300' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}
          >
            {t('assetDetail.preview3dAutoRotate')}
          </button>
          <button
            type="button"
            onClick={() => setWireframe((v) => !v)}
            aria-pressed={wireframe}
            className={`rounded px-2 py-1 transition-colors ${wireframe ? 'bg-blue-600/25 text-blue-300' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}
          >
            {t('assetDetail.preview3dWireframe')}
          </button>
          <button
            type="button"
            onClick={() => setResetTick((n) => n + 1)}
            className="rounded bg-gray-800 px-2 py-1 text-gray-300 hover:bg-gray-700"
          >
            {t('assetDetail.preview3dReset')}
          </button>
          {onCapturePreview && !loading && !error && (
            <button
              type="button"
              disabled={capturingPreview}
              onClick={() => {
                const snap = captureRef.current?.()
                if (snap) void onCapturePreview(snap)
              }}
              className="rounded bg-blue-600 px-2 py-1 font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {capturingPreview ? t('assetDetail.savingPreview') : t('assetDetail.useCurrentAngle')}
            </button>
          )}
        </div>
        <span className="text-gray-500">{t('assetDetail.preview3dHint')}</span>
      </div>
    </div>
  )
}
